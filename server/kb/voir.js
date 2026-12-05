/**
 * The "see also" of a note, as the reading screen shows it: the notes it
 * points to and WHY, in one line each.
 *
 * They are written in three ways in the files, all kept: the woven block
 * (`<!-- tisse --> ... <!-- /tisse -->`), a `## Voir aussi` section written by
 * hand, and the `Voir aussi [[Title]] : why` lines that kb_link appends. Each
 * link is resolved to a real path by the index (the same resolution as the
 * graph), so a link written with a title opens the right note.
 */
import { liensDe } from './index.js'
import { lireNote } from './store.js'

const LIEN = /\[\[([^\][|#]+)(?:#[^\][|]*)?(?:\|([^\][]*))?\]\]\s*:?\s*(.*)$/

/** `[{ path, titre, pourquoi }]`, in the order of the file, without duplicates. */
export function voirAussi (n) {
  const lines = String(n?.body || '').replace(/\r\n/g, '\n').split('\n')
  const kept = []
  let inWeave = false
  let sectionLevel = 0
  for (const l of lines) {
    if (/<!--\s*tisse\s*-->/.test(l)) { inWeave = true; continue }
    if (/<!--\s*\/tisse\s*-->/.test(l)) { inWeave = false; continue }
    const h = l.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      if (sectionLevel && h[1].length <= sectionLevel) sectionLevel = 0
      if (/^voir aussi\b/i.test(h[2].trim())) sectionLevel = h[1].length
      continue
    }
    if (inWeave || sectionLevel || /^\s*voir aussi\b/i.test(l)) kept.push(l)
  }

  let cibles = new Map()
  try {
    cibles = new Map(liensDe(n.path).sortants.filter(x => x.cible).map(x => [x.brut.toLowerCase(), x.cible]))
  } catch {}

  const out = []
  const seen = new Set()
  for (const l of kept) {
    const m = l.match(LIEN)
    if (!m) continue
    const brut = m[1].trim()
    const path = cibles.get(brut.toLowerCase()) || null
    const key = path || brut.toLowerCase()
    if (seen.has(key) || path === n.path) continue
    seen.add(key)
    let titre = (m[2] || '').trim()
    if (!titre && path) { try { titre = lireNote(path)?.title || '' } catch {} }
    out.push({ path, titre: titre || brut.split('/').pop().replace(/-/g, ' '), pourquoi: m[3].trim() })
  }
  return out
}
