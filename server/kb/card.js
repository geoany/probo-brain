/**
 * The automatic card: a note saved without a card receives one.
 *
 * The card (these, sert_a, contre in the note's frontmatter) is what the
 * router and the search read to know what a note is about without opening it.
 * Without it, a note is almost invisible. An LLM that writes a note provides its
 * card; the user writing in the app does not fill it in. This module fills the
 * gap: after saving, a small model (deepseek-v4.1-flash on
 * OpenCode Go, a fraction of a cent) reads the note and writes the EMPTY fields,
 * once. What is already filled is never touched: a card
 * corrected by hand stays as is.
 *
 * The filling waits for the note to go quiet (DELAY after the last
 * save): the app saves while typing, and a card drawn from a
 * half-written note would be wrong. If the note moved again by the time
 * of writing the card, we give up: the next save will start it again.
 *
 * Never for the notes made by the code (compasses) nor for the
 * raw materials (savoir/sources/). Never throws: without Go, the note stays
 * without a card, nothing else.
 */
import { lireNote, ecrireNote, estGeneree } from './store.js'
import { indexerNote } from './index.js'
import { GO_URL, enTetesGo } from '../agent/llm.js'

const MODEL = process.env.KB_FICHE_MODEL || 'deepseek-v4.1-flash'
const DELAY_MS = Number(process.env.KB_FICHE_DELAI || 20_000)
const TIMEOUT_MS = 30_000

const SYSTEM_PROMPT = `Tu écris la fiche d'une note : trois champs qui disent de quoi elle parle, pour qu'on la retrouve sans l'ouvrir. Français accentué, une phrase par champ, pas de guillemets à l'intérieur.

- these : ce que la note affirme ou contient, avec ses mots-clés et ses chiffres. Pour une note de faits (un prix, un contact, un compte rendu), résume les faits.
- sert_a : quand l'ouvrir, la situation concrète où elle sert. Commence par un verbe (« Arbitrer… », « Préparer… », « Retrouver… »).
- contre : le réflexe ordinaire que la note contredit. Laisse vide si c'est une note de faits sans prise de position.

Exemple :
{"these": "La négociation se gagne avant la table, par découverte et écoute active, en cherchant le non plutôt que le oui, et en acceptant de partir sans accord plutôt que de couper la poire en deux.", "sert_a": "Préparer une négociation de prix ou de contrat, ou débloquer une discussion enlisée.", "contre": "Le réflexe ordinaire veut qu'on prépare ses arguments et qu'on finisse par couper la poire en deux ; la note oppose que le compromis fait deux perdants."}

Réponds UNIQUEMENT par l'objet JSON.`

const pending = new Map()

const needsCard = n => n && !estGeneree(n.path) && !n.path.startsWith('savoir/sources/') &&
  (!n.these || !n.sert_a) && n.body.trim().length >= 40

/** Schedules the filling, pushing the delay back on each new save. */
export function completerPlusTard (notePath) {
  let n
  try { n = lireNote(notePath) } catch { return }
  if (!needsCard(n)) return
  clearTimeout(pending.get(n.path))
  const t = setTimeout(() => { pending.delete(n.path); completerFiche(n.path).catch(() => {}) }, DELAY_MS)
  t.unref?.()
  pending.set(n.path, t)
}

/** Fills the empty fields of the card. Returns the updated note, or `null`. */
export async function completerFiche (notePath) {
  const n = lireNote(notePath)
  if (!needsCard(n)) return null

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  let text
  try {
    const res = await fetch(`${GO_URL}/chat/completions`, {
      method: 'POST',
      headers: enTetesGo('agenda-kb-fiche'),
      signal: ctrl.signal,
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        reasoning_effort: 'none',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Titre : ${n.title}\nChemin : ${n.path}\n\n${n.body.slice(0, 14_000)}` }
        ]
      })
    })
    if (!res.ok) return null
    text = (await res.json())?.choices?.[0]?.message?.content
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
  if (!text) return null
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  let f
  try { f = JSON.parse(text.slice(a, b + 1)) } catch { return null }
  const clean = v => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 400)

  // The note moved during the call: the card would describe a stale version.
  const current = lireNote(notePath)
  if (!current || current.mtime !== n.mtime || current.size !== n.size) return null

  const out = ecrireNote(n.path, {
    title: n.title,
    body: n.body,
    tags: n.tags,
    these: n.these || clean(f.these) || undefined,
    sert_a: n.sert_a || clean(f.sert_a) || undefined,
    contre: n.contre || clean(f.contre) || undefined
  })
  indexerNote(out.path)
  return out
}