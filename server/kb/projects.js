/**
 * Filing by project: a note that talks about a project goes into its folder.
 *
 * Each project lives in `projets/<nom>/` with the same shape:
 *
 *   - `memory/`     : the project's facts and decisions;
 *   - `data/`       : the figures, the lists, the tables;
 *   - `boussole.md` : derived, never written by hand. It lists the project's
 *                     notes and points to the practical sheets (savoir,
 *                     outreach, engineering...) that these notes cite or that cite
 *                     them.
 *
 * The filing is done AT THE BIRTH of a note, never on a rewrite:
 * moving an existing note under the feet of the one completing it would make
 * it write in the wrong place on the next turn.
 *
 * A model (deepseek-v4.1-flash on OpenCode Go, reasoning off) reads the
 * title, the these and the start of the text, and returns a project or nothing. Its answer
 * is CHECKED: a project absent from the list is thrown away. The list of projects is
 * that of the folders of `projets/`: creating the folder is enough to add a project.
 *
 * Failure or gibberish from the model: the note stays at the requested path. A failed
 * filing costs a manual move, a refused write would lose the note.
 */
import { existsSync, readdirSync } from 'node:fs'
import { basename } from 'node:path'
import { GO_URL, enTetesGo } from '../agent/llm.js'
import { listerNotes, lireNote, ecrireNote, resoudre } from './store.js'
import { liensDe, indexerNote } from './index.js'

const MODEL = process.env.KB_PROJETS_MODEL || 'deepseek-v4.1-flash'
const TIMEOUT_MS = Number(process.env.KB_PROJETS_TIMEOUT || 12_000)
const SUBDIRS = ['memory', 'data']

export const boussoleDe = nom => `projets/${nom}/boussole.md`

/** The known projects: the folders of `projets/`, with their these if the compass has one. */
export function projetsConnus () {
  let names = []
  try {
    names = readdirSync(resoudre('projets'), { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name)
  } catch { return [] }
  return names.sort().map(nom => {
    const notes = listerNotes(`projets/${nom}`).filter(n => n.path !== boussoleDe(nom))
    const titres = notes.slice(0, 8).map(n => lireNote(n.path)?.title).filter(Boolean)
    return { nom, titres }
  })
}

const SYSTEM_PROMPT = `Tu ranges les notes d'une base de connaissance. On te donne une note qui va naitre et la liste des projets.

Une note appartient a un projet quand elle parle de CE projet en particulier : ses faits, ses decisions, ses chiffres, ses clients, son etat. Une note de savoir general, reutilisable ailleurs (une methode, un principe, une lecon d'ingenierie), n'appartient a aucun projet, meme si elle est nee pendant un projet.

Si elle appartient a un projet, dis aussi sa nature :
- "memory" : un fait, une decision, un contexte, une regle du projet ;
- "data" : des chiffres, une liste, un tableau, un releve.

Reponds UNIQUEMENT en JSON : {"projet": "<nom exact de la liste>" ou null, "type": "memory" ou "data"}.`

/** Asks the model which project the note belongs to. Returns { projet, type } or null. */
async function classify ({ title, these, corps }, projects) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(`${GO_URL}/chat/completions`, {
      method: 'POST',
      headers: enTetesGo('agenda-kb-projets'),
      signal: ctrl.signal,
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        reasoning_effort: 'none',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: 'Projets :\n' + projects.map(p => `- ${p.nom}${p.titres.length ? ` (notes : ${p.titres.join(' ; ')})` : ''}`).join('\n') +
              `\n\nNote :\ntitre : ${title || ''}\n${these ? `these : ${these}\n` : ''}texte : ${String(corps || '').slice(0, 1500)}`
          }
        ]
      })
    })
    if (!res.ok) return null
    const text = (await res.json())?.choices?.[0]?.message?.content || ''
    const a = text.indexOf('{'); const b = text.lastIndexOf('}')
    if (a < 0 || b <= a) return null
    const obj = JSON.parse(text.slice(a, b + 1))
    const projet = projects.find(p => p.nom === obj?.projet)?.nom
    if (!projet) return null
    return { projet, type: SUBDIRS.includes(obj?.type) ? obj.type : 'memory' }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The path where a NEW note must be born. Returns the requested path as is
 * when the note already exists, when it is already under `projets/`, or when the
 * model ties it to no project.
 */
export async function cheminRange (notePath, note) {
  if (notePath.startsWith('projets/') || existsSync(resoudre(notePath))) return notePath
  const projects = projetsConnus()
  if (!projects.length) return notePath
  const r = await classify(note, projects)
  if (!r) return notePath
  const cible = `projets/${r.projet}/${r.type}/${basename(notePath)}`
  return existsSync(resoudre(cible)) ? notePath : cible
}

/** The project of a path, or null. */
export const projetDe = notePath => /^projets\/([^/]+)\//.exec(notePath)?.[1] || null

/** Rebuilds `projets/<nom>/boussole.md`: the project's notes, then the linked practical sheets. */
export function majBoussoleProjet (nom) {
  if (!nom) return null
  const notePath = boussoleDe(nom)
  const notes = listerNotes(`projets/${nom}`).filter(n => n.path !== notePath)
    .map(n => lireNote(n.path)).filter(Boolean)
  const line = n => `- [[${n.path.replace(/\.md$/, '')}|${n.title}]]${n.these ? ` : ${n.these}` : ''}`
  const inSubdir = s => notes.filter(n => n.path.startsWith(`projets/${nom}/${s}/`))
  const others = notes.filter(n => !SUBDIRS.some(s => n.path.startsWith(`projets/${nom}/${s}/`)))

  // The practical sheets: what the project's notes cite, and what cites them,
  // outside the project. Sorted by the number of project notes leading to them.
  const weight = new Map()
  for (const n of notes) {
    const { sortants, entrants } = liensDe(n.path)
    const neighbors = [...sortants.map(l => l.cible), ...entrants.map(l => l.path)]
    for (const p of new Set(neighbors.filter(Boolean))) {
      if (p.startsWith(`projets/${nom}/`)) continue
      weight.set(p, (weight.get(p) || 0) + 1)
    }
  }
  const cards = [...weight.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => lireNote(p)).filter(Boolean)

  const blocks = [
    `Point d'entrée du projet ${nom}. Cette page se refait seule à chaque note qui entre dans le projet : ne pas l'écrire à la main.`,
    `## Memory\n\n${inSubdir('memory').map(line).join('\n') || '_Aucune note._'}`,
    `## Data\n\n${inSubdir('data').map(line).join('\n') || '_Aucune note._'}`
  ]
  if (others.length) blocks.push(`## Autres notes du projet\n\n${others.map(line).join('\n')}`)
  blocks.push(`## Fiches pratiques\n\n${cards.map(line).join('\n') || '_Aucune fiche reliée pour l’instant._'}`)

  const n = ecrireNote(notePath, {
    title: `Boussole du projet ${nom}`,
    body: `\n${blocks.join('\n\n')}\n`,
    tags: ['index', 'projet', nom],
    source: 'auto'
  })
  indexerNote(n.path)
  return n
}