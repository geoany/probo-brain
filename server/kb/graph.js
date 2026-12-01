import { kb } from './index.js'

/*
 * The graph of the base's [[wiki]] links, seen from one note. It is no longer
 * drawn anywhere: it serves the model's kb_related tool, to bounce
 * from a note to its neighbors without going back through the search.
 */

/** A note's neighbors: what it cites, what cites it, and its folder siblings. */
export function voisines (notePath, { limit = 10 } = {}) {
  const sortants = kb.prepare(`
    SELECT n.path, n.title FROM kb_links l JOIN kb_notes n ON n.path = l.cible
    WHERE l.src = ? AND l.kind = 'wiki' AND l.cible IS NOT NULL AND l.cible <> l.src`).all(notePath)
  const entrants = kb.prepare(`
    SELECT n.path, n.title FROM kb_links l JOIN kb_notes n ON n.path = l.src
    WHERE l.cible = ? AND l.kind = 'wiki' AND l.src <> l.cible`).all(notePath)

  // A note can have no link and still stay very close to its folder
  // neighbors: without this fallback, kb_related would answer nothing on a whole
  // imported base, where almost nobody has written a link by hand yet.
  const same = kb.prepare(`
    SELECT path, title FROM kb_notes
    WHERE folder = (SELECT folder FROM kb_notes WHERE path = ?) AND path <> ?
    ORDER BY path LIMIT ?`).all(notePath, notePath, limit)

  return { sortants, entrants, dossier: same }
}