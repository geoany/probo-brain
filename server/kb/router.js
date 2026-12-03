/**
 * The documentary router: an LLM says WHAT to read, subject by subject.
 *
 * We give it what we are about to do ("I'm redoing the home page then
 * I write the texts") or a question, and the base's catalog: each note's
 * card (what it asserts, when to use it), the parts of the
 * long notes and the list of folders. It returns a READING PLAN: for
 * each subject, the notes to open in order, the part when only one serves,
 * or a whole folder when the whole folder serves. The one who asked then reads
 * freely with kb_read and kb_search.
 *
 * Why the whole catalog and not 25 candidates: the word-based search
 * chose the candidates, and a note absent from its first 25 results
 * was invisible to the router ("how much cash to keep" did not bring up
 * "the subtle art of staying alive"). The 61 cards make 6,000 tokens, about
 * 3 s and a tenth of a cent at OpenCode Go: we can show everything. Beyond
 * MAX_NOTES, the search resumes its role as a filter.
 *
 * The model cites notes by NUMBER, never by path: it cannot
 * invent a path, and its answer is short. The old instruction had it
 * rank every note into four levels; on 61 notes, the answer exceeded
 * the time limit. A plan cites only what serves.
 *
 * It writes nothing and reads no note body. When Go is unreachable or
 * returns gibberish, we return `null` and the caller falls back on the word-based
 * search: a failing router must never prevent finding a document.
 *
 * Each call leaves a line in `data/kb/routeur-journal.jsonl`, read by
 * scripts/router-report.mjs.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GO_URL, enTetesGo } from '../agent/llm.js'

const here = dirname(fileURLToPath(import.meta.url))
export const JOURNAL = process.env.KB_ROUTEUR_JOURNAL || resolve(here, '../../data/kb/routeur-journal.jsonl')
try { mkdirSync(dirname(JOURNAL), { recursive: true }) } catch {}

const BASE = process.env.KB_ROUTEUR_URL || GO_URL
const MODEL = process.env.KB_ROUTEUR_MODEL || 'deepseek-v4.1-flash'
const TIMEOUT_MS = Number(process.env.KB_ROUTEUR_TIMEOUT || 20_000)

/** Beyond this, the full catalog no longer fits in a cheap call. */
export const MAX_NOTES = Number(process.env.KB_ROUTEUR_MAX_NOTES || 250)

/** The parts are shown only for long notes, where reading just one makes sense. */
const LONG_SIZE = 12_000

const SYSTEM_PROMPT = `Tu es le bibliothecaire d'une base de notes. On te dit ce que l'utilisateur s'apprete a faire, ou on te pose une question. Tu rends un PLAN DE LECTURE : pour chaque sujet, ce qu'il faut ouvrir, dans l'ordre.

Le catalogue donne chaque note avec un numero, son chemin, ce qu'elle affirme et quand s'en servir. Les longues notes listent leurs parties numerotees.

Reponds UNIQUEMENT par un objet JSON, sans texte autour :
{"etapes": [{"sujet": "...", "lire": [{"n": 12, "pourquoi": "..."}, {"n": 4, "partie": 3, "pourquoi": "..."}, {"dossier": "savoir/offre/", "pourquoi": "..."}]}]}

Regles :
- Une etape par sujet distinct. Une question simple = une seule etape. Trois etapes au plus.
- Dans chaque etape, 1 a 4 elements, le plus utile en premier. Ne cite que ce qui sert vraiment : mieux vaut deux notes justes que quatre approximatives.
- Juge sur ce que la note AFFIRME et sur quand elle sert, pas sur les mots communs avec la demande. Une note sur la negociation sert a « le client trouve que c'est trop cher » meme sans mot commun.
- "partie" : seulement pour une note qui liste ses parties, quand une seule partie sert. Sinon omets-la.
- "dossier" : seulement quand presque tout le dossier sert le sujet. C'est rare.
- "pourquoi" : ce que l'element apporte au sujet, en une phrase courte.
- Si rien dans le catalogue ne sert un sujet, mets "lire": [] pour ce sujet.`

/**
 * The catalog as the model reads it: one line per note, its parts
 * below if it is long, the folders at the top.
 *
 * `notes`: `{ path, title, these, sert_a, size, parties: [{numero, titre}] }`.
 */
function catalog (notes) {
  const folders = new Map()
  for (const n of notes) {
    const d = n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/') + 1) : ''
    if (d) folders.set(d, (folders.get(d) || 0) + 1)
  }
  const lines = [`Dossiers : ${[...folders].map(([d, k]) => `${d} (${k})`).join(', ')}`, '', 'Notes :']
  notes.forEach((n, i) => {
    const says = (n.these || n.title || '').slice(0, 160)
    const whenStr = n.sert_a ? ` (sert à : ${n.sert_a.slice(0, 120)})` : ''
    lines.push(`${i + 1}. ${n.path} :: ${says}${whenStr}`)
    if (n.size >= LONG_SIZE && n.parties?.length > 1) {
      lines.push(`    parties : ${n.parties.slice(0, 16).map(p => `${p.numero}. ${p.titre.slice(0, 50)}`).join(' · ')}`)
    }
  })
  return lines.join('\n')
}

/**
 * The reading plan. Returns `{ etapes: [{ sujet, lire: [...] }], ordre }` or
 * `null`. Each element of `lire` is `{ path, partie?, pourquoi }` or
 * `{ dossier, pourquoi }`. `ordre` flattens the notes in reading order.
 * Never throws: a router that fails is not an error, it is a fallback.
 */
export async function planifier (request, notes) {
  const q = String(request || '').trim()
  if (!q || !Array.isArray(notes) || !notes.length) return null
  const list = notes.slice(0, MAX_NOTES)
  const knownFolders = new Set(list.map(n => n.path.slice(0, n.path.lastIndexOf('/') + 1)).filter(Boolean))

  const payload = {
    model: MODEL,
    temperature: 0,
    reasoning_effort: 'none',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `Ce que fait l'utilisateur : ${q}\n\n${catalog(list)}` }
    ]
  }

  const t0 = Date.now()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  let text
  try {
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: enTetesGo('agenda-kb-routeur'),
      signal: ctrl.signal,
      body: JSON.stringify(payload)
    })
    if (!res.ok) return null
    text = (await res.json())?.choices?.[0]?.message?.content
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
  if (!text) return null

  // The model sometimes wraps its JSON in text or backticks: we take
  // the first balanced object rather than refusing a good answer badly wrapped.
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first < 0 || last <= first) return null
  let obj
  try { obj = JSON.parse(text.slice(first, last + 1)) } catch { return null }
  if (!Array.isArray(obj.etapes)) return null

  const etapes = []
  for (const e of obj.etapes.slice(0, 3)) {
    const lire = []
    const seen = new Set()
    for (const el of (Array.isArray(e?.lire) ? e.lire : []).slice(0, 4)) {
      const pourquoi = String(el?.pourquoi || '').trim().slice(0, 200)
      if (el?.dossier) {
        // A folder that does not exist is thrown away, like a number outside the catalog.
        const d = String(el.dossier).replace(/^\/+/, '').replace(/\/?$/, '/')
        if (knownFolders.has(d) && !seen.has(d)) { seen.add(d); lire.push({ dossier: d, pourquoi }) }
        continue
      }
      const note = list[Number(el?.n) - 1]
      if (!note || seen.has(note.path)) continue
      seen.add(note.path)
      const p = Number(el.partie)
      const partie = p && note.parties?.find(x => x.numero === p && !x.parent)
      lire.push({ path: note.path, title: note.title, partie: partie ? partie.titre : undefined, numero: partie ? p : undefined, pourquoi })
    }
    etapes.push({ sujet: String(e?.sujet || '').trim().slice(0, 120), lire })
  }
  if (!etapes.length) return null

  const ordre = [...new Set(etapes.flatMap(e => e.lire.filter(x => x.path).map(x => x.path)))]
  try {
    appendFileSync(JOURNAL, JSON.stringify({
      t: new Date().toISOString().slice(0, 19).replace('T', ' '),
      q,
      n: ordre.length,
      candidats: list.length,
      lire: ordre,
      etapes: etapes.map(e => ({ sujet: e.sujet, n: e.lire.length })),
      ms: Date.now() - t0
    }) + '\n', 'utf8')
  } catch {}

  return { etapes, ordre, modele: MODEL }
}

/** For tests and measurement. */
export const config = { BASE, MODEL, MAX_NOTES, JOURNAL }