import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listerNotes, lireNote, extraireLiens, slug, parties } from './store.js'

/**
 * The knowledge base index: a VIEW, never the source of truth.
 *
 * Three things justify having a database here, while the files suffice
 * for everything else: the full-text search (FTS5, which no folder walk
 * can replace), the link graph (which requires crossing all the notes), and
 * the list of notes without rereading five hundred files on each display.
 *
 * It has ITS OWN database, data/kb.db, and not the tasks one. The knowledge base
 * is a separate brick: we must be able to delete it, rebuild it or
 * copy it elsewhere without ever approaching the database that holds the to-do app.
 *
 * `reconstruire()` wipes everything and starts again from the files. It is the exit door
 * of any disagreement: the disk is always right, and nothing that lives here
 * exists anywhere else than in a .md.
 */

const here = dirname(fileURLToPath(import.meta.url))
export const KB_DB_PATH = process.env.AGENDA_KB_DB || resolve(here, '../../data/kb.db')
mkdirSync(dirname(KB_DB_PATH), { recursive: true })

export const kb = new Database(KB_DB_PATH)
kb.pragma('journal_mode = WAL')

kb.exec(`
CREATE TABLE IF NOT EXISTS kb_notes (
  path     TEXT PRIMARY KEY,      -- chemin relatif dans data/kb, la cle de la note
  title    TEXT NOT NULL DEFAULT '',
  folder   TEXT NOT NULL DEFAULT '',  -- dossier de premier niveau, sert de communaute au graphe
  tags     TEXT NOT NULL DEFAULT '',  -- separes par des virgules, suffisant pour filtrer
  source   TEXT NOT NULL DEFAULT '',
  created  TEXT NOT NULL DEFAULT '',
  updated  TEXT NOT NULL DEFAULT '',
  mtime    INTEGER NOT NULL DEFAULT 0,
  size     INTEGER NOT NULL DEFAULT 0,
  body     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_kb_folder ON kb_notes(folder);


-- Un lien sortant. La colonne cible reste NULL tant que la note visee n'existe
-- pas : un lien casse est une information, pas une erreur, et il doit se voir.
CREATE TABLE IF NOT EXISTS kb_links (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  src    TEXT NOT NULL,
  brut   TEXT NOT NULL DEFAULT '',   -- ce qui etait ecrit entre les crochets
  cible  TEXT,                       -- le chemin resolu, NULL si le lien pointe dans le vide
  kind   TEXT NOT NULL DEFAULT 'wiki' -- wiki | http
);
CREATE INDEX IF NOT EXISTS idx_kb_links_src   ON kb_links(src);
CREATE INDEX IF NOT EXISTS idx_kb_links_cible ON kb_links(cible);
`)

/*
 * FTS5 with `remove_diacritics 2`: without it, searching "resume" does not find
 * "résumé", which is exactly what the user types when dictating or typing
 * fast. Mode 2 is the only one that handles composed characters correctly.
 * The table is standalone (it carries its own text) rather than attached to the
 * content of kb_notes: it rebuilds in one command and cannot silently
 * desynchronize an external table.
 *
 * Four searched columns, from densest to most diluted, with their weights in
 * `bm25`: the title (6), the CARD (4: these, sert_a, contre, tags), the
 * subheadings (2) and the body (1). The card is what counts: it says in one
 * sentence what the note is about, with words the question often reuses
 * ("deciding whether a SaaS can be resold") while the body talks about a sale,
 * churn and multiples. Measured November 30, 2026 on 40 questions
 * (scripts/kb-bench.mjs): the card out of the index left 19 questions without the
 * right note at the top.
 *
 * `kb_sections` searches part by part, to say WHICH part of a long
 * note to open (see `parties` in store.js).
 */
function createFts () {
  kb.exec(`
CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(
  path UNINDEXED, title, fiche, titres, body,
  tokenize = "unicode61 remove_diacritics 2"
);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_sections USING fts5(
  path UNINDEXED, numero UNINDEXED, titre, corps,
  tokenize = "unicode61 remove_diacritics 2"
);
`)
}

/*
 * The old table had only (path, title, body). An FTS5 table cannot be modified:
 * we drop it, and empty kb_notes so that the reindexing that follows at
 * startup places each note into the new schema.
 */
let oldSchema = false
try { kb.prepare('SELECT fiche FROM kb_fts LIMIT 0').all() } catch { oldSchema = true }
if (oldSchema) kb.exec('DROP TABLE IF EXISTS kb_fts')
createFts()

/*
 * The three orientation columns, added after the fact on a database that already
 * existed. Same pattern as the rest of the project: we attempt the add, an already
 * present column throws and the error has no consequence. They carry what an LLM reads
 * BEFORE deciding to open a note.
 */
for (const col of ['these TEXT NOT NULL DEFAULT \'\'', 'contre TEXT NOT NULL DEFAULT \'\'', 'sert_a TEXT NOT NULL DEFAULT \'\'']) {
  try { kb.exec(`ALTER TABLE kb_notes ADD COLUMN ${col}`) } catch {}
}
if (oldSchema) kb.exec('DELETE FROM kb_notes; DELETE FROM kb_links; DELETE FROM kb_sections;')

const folderOf = notePath => (notePath.includes('/') ? notePath.split('/')[0] : '')

/* ------------------------------------------------------------------ */
/* Indexing                                                           */
/* ------------------------------------------------------------------ */

const forget = kb.transaction(notePath => {
  kb.prepare('DELETE FROM kb_notes WHERE path = ?').run(notePath)
  kb.prepare('DELETE FROM kb_fts   WHERE path = ?').run(notePath)
  kb.prepare('DELETE FROM kb_sections WHERE path = ?').run(notePath)
  kb.prepare('DELETE FROM kb_links WHERE src  = ?').run(notePath)
})

const place = kb.transaction((n) => {
  kb.prepare(`INSERT INTO kb_notes (path, title, folder, tags, source, created, updated, mtime, size, body, these, contre, sert_a)
              VALUES (@path, @title, @folder, @tags, @source, @created, @updated, @mtime, @size, @body, @these, @contre, @sert_a)`)
    .run({
      path: n.path,
      title: n.title,
      folder: folderOf(n.path),
      tags: n.tags.join(', '),
      source: n.source,
      created: n.created,
      updated: n.updated,
      mtime: n.mtime,
      size: n.size,
      body: n.body,
      these: n.these || '',
      contre: n.contre || '',
      sert_a: n.sert_a || ''
    })
  const splitParts = parties(n.body)
  const card = [n.these, n.sert_a, n.contre, n.tags.join(' ')].filter(Boolean).join('\n')
  kb.prepare('INSERT INTO kb_fts (path, title, fiche, titres, body) VALUES (?,?,?,?,?)')
    .run(n.path, n.title, card, splitParts.map(p => p.titre).join('\n'), n.body)
  const insP = kb.prepare('INSERT INTO kb_sections (path, numero, titre, corps) VALUES (?,?,?,?)')
  for (const p of splitParts) insP.run(n.path, p.numero, p.parent ? `${p.parent} › ${p.titre}` : p.titre, p.corps)

  const { wiki, http } = extraireLiens(n.body)
  const ins = kb.prepare('INSERT INTO kb_links (src, brut, cible, kind) VALUES (?,?,?,?)')
  for (const l of wiki) ins.run(n.path, l.brut, null, 'wiki')
  for (const url of http) ins.run(n.path, url, null, 'http')
})

/** Indexes (or reindexes) a single note from the disk. */
export function indexerNote (notePath) {
  const n = lireNote(notePath)
  forget(notePath)
  if (!n) return null
  place(n)
  resoudreLiens()
  return n
}

/**
 * The resolution of the [[wiki]] links, done AFTER indexing everyone.
 *
 * A link cannot be resolved at the moment we read the note that carries it: the
 * target note may not have passed into the index yet. So we do a separate
 * pass over the whole set.
 *
 * Three ways to aim at the same note, in this order: the full path, the file
 * name, then the title. This is indispensable here because the vault import
 * puts the paths into slugs while the links written by hand cite the full French
 * title: without the third pass, [[Resume actionable]] would
 * never find projets/polymarket/resume-actionable.md and the graph
 * would have almost no edge.
 */
export function resoudreLiens () {
  const notes = kb.prepare('SELECT path, title FROM kb_notes').all()
  const byPath = new Map()
  const byName = new Map()
  const byTitle = new Map()
  for (const n of notes) {
    byPath.set(slug(n.path.replace(/\.md$/, '').replace(/\//g, ' ')), n.path)
    const stem = slug(basename(n.path, '.md'))
    // An ambiguous file name (two "readme") must designate nobody:
    // linking at random would manufacture a false edge that nothing signals.
    byName.set(stem, byName.has(stem) ? null : n.path)
    const t = slug(n.title)
    byTitle.set(t, byTitle.has(t) ? null : n.path)
  }
  const resolveLink = brut => {
    const bare = String(brut).replace(/\.md$/i, '')
    const pathSlug = slug(bare.replace(/\//g, ' '))
    if (byPath.has(pathSlug)) return byPath.get(pathSlug)
    const last = slug(bare.split('/').pop())
    return byName.get(last) || byTitle.get(last) || null
  }
  const updateStmt = kb.prepare('UPDATE kb_links SET cible = ? WHERE id = ?')
  kb.transaction(() => {
    for (const l of kb.prepare("SELECT id, brut FROM kb_links WHERE kind = 'wiki'").all()) {
      updateStmt.run(resolveLink(l.brut), l.id)
    }
  })()
}

/**
 * Incremental reindexing: we reread only what moved.
 *
 * The comparison covers the modification date AND the size. The date alone
 * is not enough when a file is rewritten in the same millisecond by an import
 * script, which really happens on an import of two hundred notes.
 */
export function reindexer () {
  const onDisk = listerNotes()
  const known = new Map(kb.prepare('SELECT path, mtime, size FROM kb_notes').all().map(r => [r.path, r]))
  let ajoutees = 0
  let modifiees = 0
  let supprimees = 0

  for (const f of onDisk) {
    const c = known.get(f.path)
    known.delete(f.path)
    if (c && c.mtime === f.mtime && c.size === f.size) continue
    const n = lireNote(f.path)
    if (!n) continue
    forget(f.path)
    place(n)
    if (c) modifiees++; else ajoutees++
  }
  // What remains in `known` is no longer on disk: the note was
  // deleted or moved by hand, the index must follow without being asked.
  for (const notePath of known.keys()) { forget(notePath); supprimees++ }

  if (ajoutees || modifiees || supprimees) resoudreLiens()
  return { total: onDisk.length, ajoutees, modifiees, supprimees }
}

/** Wipes the index and rebuilds it entirely from the files. */
export function reconstruire () {
  kb.exec('DELETE FROM kb_notes; DELETE FROM kb_fts; DELETE FROM kb_links; DELETE FROM kb_sections;')
  const r = reindexer()
  return { ...r, ajoutees: r.total, modifiees: 0, supprimees: 0 }
}

/* ------------------------------------------------------------------ */
/* Reading the index                                                  */
/* ------------------------------------------------------------------ */

export const compter = () => kb.prepare('SELECT COUNT(*) n FROM kb_notes').get().n

export const listerIndex = () => kb.prepare(
  'SELECT path, title, folder, tags, updated, size FROM kb_notes ORDER BY path'
).all()

/**
 * The words a French question carries without saying anything about the subject.
 *
 * They are removed from the query for two reasons that multiply. In AND they
 * are present in almost all the notes, so they filter nothing and
 * lengthen the query; in OR they bring back all the notes that contain them,
 * which drowns the result. "comment", "est", "dans", "pour" never designate
 * a document.
 */
const stripAccent = m => m.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

const STOP_WORDS = new Set(`comment pourquoi quand quel quelle quels quelles est sont etait etaient
dans pour avec sans sur sous vers chez entre les des une uns mon ma mes ton ta tes son sa ses
notre nos votre vos leur leurs que qui quoi dont donc alors aussi plus moins tres bien tout
tous toute toutes faire fait fais faut peux peut dois doit veux veut suis cela ceci cet cette
lui elle ils elles nous vous moi toi mais ou car afin ainsi deja encore meme seulement
je tu il on me te se ce de du la le un et en au aux ne pas qu ai as avoir etre quoi comme
est-ce chose choses truc vraiment`.split(/\s+/))

/*
 * A LIGHT French stemming, applied to the query only.
 *
 * The index keeps the words as is (we must be able to draw a readable
 * excerpt from it); it is the query we shorten, then the prefix star does
 * the rest. "revendre" becomes "revend*" and finds "revendu", "acheteur"
 * becomes "achet*" and finds "acheter", "tresorerie" becomes "tresor*".
 * A real stemmer (Snowball) would cut more finely, but it would require
 * stemming the index too, hence losing the excerpts; at 63 notes, the light
 * stemming is enough and the measurement says so.
 *
 * The root keeps at least 4 letters: below that, "cher" would become "che*"
 * and bring back "chercher".
 */
const SUFFIXES = `issements issement atrices atrice ateurs ateur ations ation ements ement
erie eries ances ance ences ence ismes isme istes iste iques ique euses euse eurs eur
ables able ites ite ives ive ions ion eux ifs if ees ee es er ez re e s x`.split(/\s+/)
  .sort((a, b) => b.length - a.length)

export function racine (word) {
  const m = stripAccent(word)
  for (const suf of SUFFIXES) {
    if (m.endsWith(suf) && m.length - suf.length >= 4) return m.slice(0, -suf.length)
  }
  return m
}

/**
 * The folders that are NOT candidates for the search and the routing.
 *
 * `savoir/sources/` carries the podcast and live transcripts: 23 notes,
 * 115,196 tokens, 37% of the corpus. They are RAW MATERIALS, not digested
 * knowledge: the knowledge has already been extracted from them, which is what the notes of
 * `savoir/` and the `syntheses/` produce. Keeping them among the candidates had two
 * costs measured on September 22, 2026: the search brought up a podcast when
 * the question was about a working rule, and the router diluted itself in
 * this material (8 right notes out of 16 with them, 10 without).
 *
 * They stay on the disk, readable by `kb_read` and visible in
 * the tree: we change what is SEARCHED, never what is KEPT. An
 * answer that relies on a precise source remains possible, it just requires
 * opening it by its path.
 *
 * The list is here, in a single place: copied into each caller, it
 * would end up diverging at the first oversight.
 */
/*
 * `carnet/` (the notebook: shopping lists, contacts, ideas) is not knowledge
 * either: the router reasons on meaning, a list of groceries would only
 * dilute it. Search still finds the notebook, it is not in this list's use.
 */
const EXCLUDED_DIRS = ['savoir/sources/', 'carnet/']

export const estCandidat = notePath =>
  !EXCLUDED_DIRS.some(prefix => String(notePath).startsWith(prefix))

/**
 * An FTS5 query built from a human sentence.
 *
 * The text arrives from a search field or from a model, so with
 * apostrophes, quotes and sometimes a misplaced OR: passed as is to
 * MATCH, it brings back a SQLite syntax error instead of a result.
 * So we split it into words and quote them one by one.
 *
 * **The words are joined by OR, never by a space.** A space, in FTS5,
 * means an AND: a ten-word question searches for a note that contains all ten.
 * Measured September 22, 2026 on 16 real questions: two words absent from the
 * corpus were enough to drop the result to ZERO in 16 cases out of 26, while
 * the relevant note existed. OR brings back each note that carries at least one
 * word of the question, and it is the BM25 ranking that puts the best back at
 * the top.
 *
 * Each word receives its star (prefix): the search must start from the
 * first letters typed, otherwise "negoci" does not find "negociation".
 */
function ftsQuery (q) {
  const brut = String(q ?? '').split(/[^\p{L}\p{N}_]+/u).filter(m => m.length > 1)
  if (!brut.length) return null
  const carriers = brut.filter(m => !STOP_WORDS.has(stripAccent(m)))
  // A question made only of stop words ("comment est-ce que") keeps
  // its words rather than returning an empty query: better a broad
  // result than no result.
  const words = carriers.length ? carriers : brut
  return [...new Set(words.map(racine))].map(m => `"${m}"*`).join(' OR ')
}

/**
 * The full-text search. It returns EXCERPTS with their path.
 *
 * The excerpt is what counts: a model that receives a list of paths must
 * open each note to know which one to read, that is six tool calls instead of
 * one. With the excerpt, it decides on the first try.
 */
export function chercher (q, { limit = 12, dossier = null, tout = false } = {}) {
  const match = ftsQuery(q)
  if (!match) return []
  /*
   * The filter of the raw materials, unless explicitly requested (`tout: true`).
   * It applies ALSO to the search, not only to the router: it is the
   * same defect, a transcript coming out in place of a knowledge note.
   */
  const notSources = tout ? '' : `AND n.path NOT LIKE 'savoir/sources/%'`
  const extraClause = dossier ? 'AND n.folder = ?' : ''
  const args = dossier ? [match, dossier, limit] : [match, limit]
  let rows
  try {
    /*
     * The bm25 weights follow the order of the columns, the unindexed `path`
     * column included. Until November 30, 2026 the call wrote
     * `bm25(kb_fts, 6.0, 1.0)` over (path, title, body): the 6 fell on the
     * path and the title weighed 1, like the body.
     */
    rows = kb.prepare(`
      SELECT f.path, n.title, n.folder, n.tags, n.these, n.sert_a, n.size,
             snippet(kb_fts, 4, '', '', ' … ', 14) AS extrait,
             bm25(kb_fts, 0, 6.0, 4.0, 2.0, 1.0) AS score
      FROM kb_fts f JOIN kb_notes n ON n.path = f.path
      WHERE kb_fts MATCH ? ${extraClause} ${notSources}
      ORDER BY score LIMIT ?`).all(...args)
  } catch {
    // A refused FTS syntax must not break the call: we fall back on a
    // LIKE, less good but which always answers something.
    const word = `%${String(q).trim()}%`
    return kb.prepare(`
      SELECT path, title, folder, tags, these, sert_a, substr(body, 1, 160) AS extrait, 0 AS score
      FROM kb_notes WHERE (body LIKE ? OR title LIKE ?) ${tout ? '' : "AND path NOT LIKE 'savoir/sources/%'"}
      ORDER BY path LIMIT ?`)
      .all(word, word, limit)
  }
  /*
   * The part to open, for the long notes only: below
   * 8 KB, a note is read in one go and naming a part would make it miss the
   * rest. Above, the 137 KB masterclass becomes "read part 03.4".
   */
  const partie = kb.prepare(`
    SELECT numero, titre FROM kb_sections
    WHERE kb_sections MATCH ? AND path = ?
    ORDER BY bm25(kb_sections, 0, 0, 3.0, 1.0) LIMIT 1`)
  for (const r of rows) {
    if (r.size < 8000) continue
    try {
      const p = partie.get(match, r.path)
      if (p) r.partie = p.titre
    } catch {}
  }
  return rows
}

/** The outgoing and incoming links of a note. */
export function liensDe (notePath) {
  return {
    sortants: kb.prepare("SELECT brut, cible, kind FROM kb_links WHERE src = ? ORDER BY kind, brut").all(notePath),
    entrants: kb.prepare(`
      SELECT l.src AS path, n.title FROM kb_links l LEFT JOIN kb_notes n ON n.path = l.src
      WHERE l.cible = ? ORDER BY l.src`).all(notePath)
  }
}

/** Reindexing at startup, silent if nothing moved. */
export function demarrer () {
  const r = reindexer()
  if (r.ajoutees || r.modifiees || r.supprimees) {
    console.log(`kb : ${r.total} note(s), ${r.ajoutees} ajoutée(s), ${r.modifiees} modifiée(s), ${r.supprimees} disparue(s)`)
  }
  return r
}