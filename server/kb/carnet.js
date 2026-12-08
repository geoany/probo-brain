/**
 * The notebook: the notes the user writes by hand, like a phone's notes app.
 *
 * They live in `carnet/` of the knowledge base, one markdown file each, so
 * that a model reads them as it reads any note, with no format of its own:
 *
 * - a TEXT or a CHECKLIST: one line per line, a box is `- [ ] milk` or
 *   `- [x] bread`. Text and boxes mix freely in the same note;
 * - a MIND MAP (`type: carte`): a nested list, the centre first. The place of
 *   each bubble on screen rides at the end of its line in an HTML comment
 *   (`- Venue <!-- 270,160 -->`), invisible on screen, harmless to a model;
 * - a DRAWING (`type: dessin`): the note holds `![title](name.svg)` and the
 *   strokes live in that SVG next to it. An image a vision model can look at,
 *   and that the screen reads back stroke by stroke to keep drawing on it.
 *
 * NOTHING MOVES on its own: the list is ordered pinned first, then by birth
 * date. Editing a note never brings it up, a checked box stays where it is.
 *
 * The screen exchanges a structure (`versStructure`), never markdown: the
 * parsing and the writing of the file live here only, so the app, the MCP
 * server, the assistant and Grok Bot cannot drift apart.
 *
 * Notebook notes get no automatic card nor TLDR (card.js) and are not in the
 * reading plan (router): a shopping list is found by search, not by meaning.
 */
import { existsSync, readFileSync, writeFileSync, rmSync, renameSync } from 'node:fs'
import { basename } from 'node:path'
import { listerNotes, lireNote, ecrireNote, resoudre, slug } from './store.js'
import { indexerNote, liensDe } from './index.js'

export const DOSSIER = 'carnet'
export const estCarnet = p => String(p || '').startsWith(`${DOSSIER}/`)

/* The drawing sheet: a fixed logical size, 16/10, scaled by the screen. */
const W = 1000
const H = 625
/* Real colours in the SVG, so the image reads alone; `data-c` keeps the
   screen's colour key (text, accent, warning, done) to repaint it with the theme. */
const COULEURS = { t: '#1f2328', a: '#2f6fec', w: '#d97706', d: '#16a34a' }


/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

/** The lines of a text or checklist note. */
function lireLignes (body) {
  const out = []
  for (const l of String(body || '').split('\n')) {
    const c = l.match(/^\s*[-*]\s+\[( |x|X)\]\s?(.*)$/)
    if (c) { out.push({ t: 'c', x: c[2].trimEnd(), ok: c[1] !== ' ' }); continue }
    if (l.trim()) out.push({ t: 'p', x: l.trimEnd() })
  }
  return out
}

/** The bubbles of a mind map, from its nested list. */
function lireNoeuds (body) {
  const noeuds = []
  const pile = []
  let k = 0
  for (const l of String(body || '').split('\n')) {
    const m = l.match(/^(\s*)[-*]\s+(.*?)\s*(?:<!--\s*(-?\d+)\s*,\s*(-?\d+)\s*-->)?\s*$/)
    if (!m || !m[2]) continue
    const niveau = Math.floor(m[1].replace(/\t/g, '  ').length / 2)
    while (pile.length > niveau) pile.pop()
    const parent = pile.length ? pile[pile.length - 1] : (noeuds[0]?.id ?? null)
    const n = { id: `n${k++}`, t: m[2], p: noeuds.length ? parent : null }
    if (m[3] != null) { n.x = Number(m[3]); n.y = Number(m[4]) }
    noeuds.push(n)
    pile.push(n.id)
  }
  placerManquants(noeuds)
  return noeuds
}

/* Bubbles written without a place (a model added a line): set around their
   parent, the same way the screen places a new bubble. */
const ANGLES = [-150, -30, 150, 30, -90, 90, 180, 0].map(a => a * Math.PI / 180)
export function placerManquants (noeuds) {
  const racine = noeuds.find(n => !n.p)
  if (!racine) return noeuds
  if (racine.x == null) { racine.x = W / 2; racine.y = Math.round(H / 2) }
  for (const n of noeuds) {
    if (n.x != null || !n.p) continue
    const par = noeuds.find(x => x.id === n.p)
    const k = noeuds.filter(x => x.p === par.id && x.x != null).length
    let a, d
    if (par === racine) { a = ANGLES[k % ANGLES.length]; d = 1 } else {
      a = Math.atan2(par.y - racine.y, par.x - racine.x) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.5
      d = 0.62
    }
    n.x = Math.round(Math.max(60, Math.min(W - 60, par.x + Math.cos(a) * 250 * d)))
    n.y = Math.round(Math.max(30, Math.min(H - 30, par.y + Math.sin(a) * 160 * d)))
  }
  return noeuds
}

const svgDe = notePath => notePath.replace(/\.md$/, '.svg')

/** The strokes of a drawing, read back from its SVG. */
function lireTraits (notePath) {
  let svg = ''
  try { svg = readFileSync(resoudre(svgDe(notePath)), 'utf8') } catch { return [] }
  const out = []
  for (const m of svg.matchAll(/<polyline\b([^>]*)\/?>/g)) {
    const attr = k => (m[1].match(new RegExp(`${k}="([^"]*)"`)) || [])[1]
    const p = String(attr('points') || '').trim().split(/\s+/).map(q => q.split(',').map(Number)).filter(q => q.length === 2 && q.every(Number.isFinite))
    if (p.length) out.push({ c: attr('data-c') || 't', w: Number(attr('stroke-width')) || 4, p })
  }
  return out
}

/** The kind of a note as the screen names it. */
function genre (n) {
  if (n.type === 'dessin' || n.type === 'carte') return n.type
  return 'lignes'
}

/** A notebook note as the screen handles it. */
export function versStructure (n) {
  if (!n) return null
  const type = genre(n)
  const out = {
    path: n.path,
    titre: n.title,
    type,
    epingle: !!n.pinned,
    cree: String(n.created || '').slice(0, 10),
    creeAt: String(n.created || ''),
    maj: String(n.updated || '').slice(0, 10),
    brut: n.raw,
    // The [[links]] of the note as the index resolved them, for the screen to follow.
    liens: Object.fromEntries(liensDe(n.path).sortants.filter(l => l.kind === 'wiki' && l.cible).map(l => [l.brut, l.cible]))
  }
  if (type === 'dessin') out.traits = lireTraits(n.path)
  else if (type === 'carte') out.noeuds = lireNoeuds(n.body)
  else out.lignes = lireLignes(n.body)
  return out
}

/** Every notebook note: pinned first, then the newest; editing moves nothing. */
export function listerCarnet () {
  let notes = []
  try { notes = listerNotes(DOSSIER) } catch { return [] }
  return notes.map(x => versStructure(lireNote(x.path))).filter(Boolean)
    .sort((a, b) => (b.epingle - a.epingle) || b.creeAt.localeCompare(a.creeAt) || a.path.localeCompare(b.path))
}

/* ------------------------------------------------------------------ */
/* Writing                                                             */
/* ------------------------------------------------------------------ */

/** The markdown body of a structure. */
function corpsDe (s, notePath) {
  if (s.type === 'dessin') return `![${s.titre || 'Dessin'}](${basename(svgDe(notePath))})\n`
  if (s.type === 'carte') {
    const noeuds = placerManquants((s.noeuds || []).map(n => ({ ...n })))
    const racine = noeuds.find(n => !n.p)
    if (!racine) return ''
    const lignes = []
    const tour = (n, k) => {
      lignes.push(`${'  '.repeat(k)}- ${String(n.t || '').replace(/\s+/g, ' ').trim() || '…'} <!-- ${Math.round(n.x)},${Math.round(n.y)} -->`)
      noeuds.filter(x => x.p === n.id).forEach(e => tour(e, k + 1))
    }
    tour(racine, 0)
    return `${lignes.join('\n')}\n`
  }
  // A blank line between two text lines, except inside one markdown block (the
  // items of a list, the rows of a table, a quote, a code block): written
  // loose, a list falls apart into as many lists as items in any reader.
  const bloc = x => /^\s*([-*+•]|\d+[.)])\s/.test(x) ? 'liste' : /^\s*\|/.test(x) ? 'table' : /^\s*>/.test(x) ? 'citation' : ''
  const out = []
  let code = false
  let avant = null
  ;(s.lignes || []).forEach((l, i) => {
    const x = String(l.x || '').replace(/\n/g, ' ')
    if (l.t === 'c') { out.push(`- [${l.ok ? 'x' : ' '}] ${x}`); avant = null; return }
    const clos = /^\s*```/.test(x)
    const b = code || clos ? 'code' : bloc(x)
    if (i > 0 && out.length && !(b && b === avant)) out.push('')
    out.push(x)
    if (clos) code = !code
    avant = b
  })
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n')}\n`
}

function svgDeTraits (traits, titre) {
  const lignes = (traits || []).filter(t => Array.isArray(t.p) && t.p.length).map(t => {
    const c = COULEURS[t.c] ? t.c : 't'
    const pts = t.p.map(q => `${Math.round(q[0])},${Math.round(q[1])}`).join(' ')
    return `  <polyline data-c="${c}" points="${pts}" fill="none" stroke="${COULEURS[c]}" stroke-width="${Number(t.w) || 4}" stroke-linecap="round" stroke-linejoin="round"/>`
  })
  const t = String(titre || 'Dessin').replace(/[<&"]/g, '')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">\n  <title>${t}</title>\n  <rect width="${W}" height="${H}" fill="#ffffff"/>\n${lignes.join('\n')}\n</svg>\n`
}

/** A free path for a title: `carnet/<slug>.md`, with -2, -3 if taken. */
function cheminLibre (titre, sauf = null) {
  const base = slug(titre || 'note')
  for (let i = 1; ; i++) {
    const p = `${DOSSIER}/${base}${i > 1 ? `-${i}` : ''}.md`
    if (p === sauf || !existsSync(resoudre(p))) return p
  }
}

/**
 * Writes a notebook note from its structure and returns it as read back.
 *
 * The FILE NAME FOLLOWS THE TITLE: the screen saves while one types, so the
 * first save of « Plan du bureau » happens at « P ». Renaming on each save keeps
 * the name readable; notebook notes are not cited by [[links]], nothing breaks.
 */
export function ecrireCarnet (s) {
  const type = ['dessin', 'carte'].includes(s?.type) ? s.type : 'lignes'
  const titre = String(s?.titre || '').replace(/\s+/g, ' ').trim()
  let notePath = s?.path && estCarnet(s.path) && existsSync(resoudre(s.path)) ? s.path : null
  const voulu = cheminLibre(titre || (type === 'dessin' ? 'dessin' : type === 'carte' ? 'carte' : 'note'), notePath)
  if (!notePath) notePath = voulu
  else if (voulu !== notePath && titre) {
    renameSync(resoudre(notePath), resoudre(voulu))
    if (existsSync(resoudre(svgDe(notePath)))) renameSync(resoudre(svgDe(notePath)), resoudre(svgDe(voulu)))
    indexerNote(notePath)
    notePath = voulu
  }
  const ancienne = existsSync(resoudre(notePath)) ? lireNote(notePath) : null
  if (type === 'dessin') writeFileSync(resoudre(svgDe(notePath)), svgDeTraits(s.traits, titre), 'utf8')
  const n = ecrireNote(notePath, {
    title: titre || 'Sans titre',
    body: corpsDe({ ...s, type, titre }, notePath),
    type: type === 'lignes' ? '' : type,
    pinned: !!s.epingle,
    created: ancienne ? undefined : (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s.creeAt || '') ? s.creeAt : s.cree ? `${s.cree} 00:00:00` : undefined)
  })
  indexerNote(n.path)
  return versStructure(lireNote(n.path))
}

/** Deletes a notebook note and its drawing. */
export function supprimerCarnet (notePath) {
  if (!estCarnet(notePath)) throw new Error('pas une note du carnet')
  const abs = resoudre(notePath)
  if (!existsSync(abs)) return false
  rmSync(abs)
  const svg = resoudre(svgDe(notePath))
  if (existsSync(svg)) rmSync(svg)
  indexerNote(notePath)
  return true
}

/* ------------------------------------------------------------------ */
/* Adding a line, for the agents                                       */
/* ------------------------------------------------------------------ */

const cle = s => slug(String(s || '').replace(/\.md$/, '').replace(/^carnet\//, ''))

/** The notebook note a title or a path designates, or null. */
export function trouverCarnet (nom) {
  const k = cle(nom)
  if (!k) return null
  const toutes = listerCarnet()
  return toutes.find(n => cle(n.path) === k) || toutes.find(n => cle(n.titre) === k) ||
    toutes.find(n => cle(n.titre).includes(k) || k.includes(cle(n.titre))) || null
}

/**
 * Adds one line at the END of a notebook note, without rewriting the rest:
 * the one gesture an agent needs (« ajoute du lait à mes courses »). The note
 * is created when it does not exist. `case` makes the line a box; left out,
 * the line takes the shape of the note (a box in a checklist).
 *
 * Returns `{ note, cree, message }`. Throws on a drawing: a line of text has no
 * place on it.
 */
export function ajouterLigne ({ note, texte, case: caseVoulue } = {}) {
  const ligne = String(texte || '').replace(/\s+/g, ' ').trim()
  if (!ligne) throw new Error('rien à ajouter : la ligne est vide')
  const titre = String(note || '').replace(/\s+/g, ' ').trim()
  if (!titre) throw new Error('il faut le nom de la note')
  const n = trouverCarnet(titre)
  if (n?.type === 'dessin') throw new Error(`« ${n.titre} » est un dessin : on n'y ajoute pas de ligne`)
  if (!n) {
    const box = caseVoulue === true
    const s = ecrireCarnet({ titre: titre.charAt(0).toUpperCase() + titre.slice(1), type: 'lignes', lignes: [box ? { t: 'c', x: ligne, ok: false } : { t: 'p', x: ligne }] })
    return { note: s, cree: true, message: `Note « ${s.titre} » créée dans le carnet (${s.path}), avec ${box ? 'la case' : 'la ligne'} « ${ligne} ».` }
  }
  if (n.type === 'carte') {
    const racine = n.noeuds.find(x => !x.p)
    n.noeuds.push({ id: `n${n.noeuds.length}`, t: ligne, p: racine.id })
    const s = ecrireCarnet(n)
    return { note: s, cree: false, message: `Bulle « ${ligne} » ajoutée à la carte « ${s.titre} ».` }
  }
  const box = caseVoulue ?? n.lignes.some(l => l.t === 'c')
  n.lignes.push(box ? { t: 'c', x: ligne, ok: false } : { t: 'p', x: ligne })
  const s = ecrireCarnet(n)
  return { note: s, cree: false, message: `${box ? 'Case' : 'Ligne'} « ${ligne} » ajoutée en bas de « ${s.titre} » (${s.path}).` }
}
