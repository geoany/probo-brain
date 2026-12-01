import { db, now } from './db.js'
import { verifierArbre } from './tasks.js'
import { ecrireNote, supprimerNote, lireNote, existe } from './kb/store.js'

/**
 * The history: ONE single undo mechanism for everything that writes.
 *
 * Before, three mechanisms lived side by side: an in-memory stack in the
 * page (each gesture pushed ITS inverse function, written by hand, and half
 * of them were wrong or missing), a per-tool trace for the agent
 * (`undo.js`), and the batches of `undo_last`. A gesture forgotten by one did
 * not exist for either of the other two, and "redo" replayed the undo instead
 * of the gesture.
 *
 * From now on it is the DATABASE that records what changes, through SQLite
 * triggers on `tasks`: each insert, update or delete writes the before row
 * and the after row into `historique`, attached to the current gesture.
 * Nobody has to write an inverse anymore: check, move, paste, delete
 * a whole branch (the cascade fires the children's triggers), set
 * a time, everything is undone the same way, and redone the same way.
 *
 * A gesture is:
 *  - for the screen, an identifier the browser sends in the `x-geste`
 *    header of each write call (pasting ten rows = one gesture);
 *  - for the agent, one whole chat turn (`agent:<session>`);
 *  - nothing at all for what the machine does alone (Google mirror, night):
 *    with no gesture open, the triggers record nothing.
 *
 * Ctrl+Z undoes the most recent gesture, Ctrl+Y redoes the last undone one. A
 * new gesture after an undo makes the previous undos
 * final, as in any editor.
 *
 * KB notes are not SQLite rows: their writes go through
 * `noterNote`, which files the before and after in the same table. One single
 * history, two kinds of target.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS historique (
  seq    INTEGER PRIMARY KEY AUTOINCREMENT,
  geste  TEXT NOT NULL,
  cible  TEXT NOT NULL DEFAULT 'tache',   -- tache | note
  cle    TEXT NOT NULL,                   -- id de tache ou chemin de note
  op     TEXT NOT NULL,                   -- I (creee) | U (modifiee) | D (supprimee)
  avant  TEXT,
  apres  TEXT
);
CREATE INDEX IF NOT EXISTS idx_historique_geste ON historique(geste, seq);
CREATE TABLE IF NOT EXISTS gestes_hist (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL DEFAULT '',
  auteur     TEXT NOT NULL DEFAULT 'user',    -- user | agent
  etat       TEXT NOT NULL DEFAULT 'fait',    -- fait | annule | perime
  cree_at    INTEGER NOT NULL,
  annule_seq INTEGER
);
CREATE TABLE IF NOT EXISTS geste_courant (
  k  INTEGER PRIMARY KEY CHECK (k = 1),
  id TEXT
);
INSERT OR IGNORE INTO geste_courant (k, id) VALUES (1, NULL);
UPDATE geste_courant SET id = NULL;
`)

/* The triggers are rebuilt on each startup from the REAL list of
   columns: a column added tomorrow by a migration enters the history
   automatically, without anyone thinking to update this file. */
const COLUMNS = db.prepare('PRAGMA table_info(tasks)').all().map(c => c.name)
const jsonOf = alias => `json_object(${COLUMNS.map(c => `'${c}', ${alias}.${c}`).join(', ')})`
const CURRENT = '(SELECT id FROM geste_courant WHERE k = 1)'
db.exec(`
DROP TRIGGER IF EXISTS hist_tasks_i;
DROP TRIGGER IF EXISTS hist_tasks_u;
DROP TRIGGER IF EXISTS hist_tasks_d;
CREATE TRIGGER hist_tasks_i AFTER INSERT ON tasks WHEN ${CURRENT} IS NOT NULL
BEGIN
  INSERT INTO historique (geste, cible, cle, op, avant, apres) VALUES (${CURRENT}, 'tache', NEW.id, 'I', NULL, ${jsonOf('NEW')});
END;
CREATE TRIGGER hist_tasks_u AFTER UPDATE ON tasks WHEN ${CURRENT} IS NOT NULL
BEGIN
  INSERT INTO historique (geste, cible, cle, op, avant, apres) VALUES (${CURRENT}, 'tache', NEW.id, 'U', ${jsonOf('OLD')}, ${jsonOf('NEW')});
END;
CREATE TRIGGER hist_tasks_d AFTER DELETE ON tasks WHEN ${CURRENT} IS NOT NULL
BEGIN
  INSERT INTO historique (geste, cible, cle, op, avant, apres) VALUES (${CURRENT}, 'tache', OLD.id, 'D', ${jsonOf('OLD')}, NULL);
END;
`)

const readCurrent = db.prepare('SELECT id FROM geste_courant WHERE k = 1')
const setCurrent = db.prepare('UPDATE geste_courant SET id = ? WHERE k = 1')

/** A modification that changes nothing but the timestamp is not a
    gesture: keeping it would make a Ctrl+Z with no visible effect. */
const same = (a, b) => {
  if (!a || !b) return false
  const x = JSON.parse(a)
  const y = JSON.parse(b)
  delete x.modified_at; delete y.modified_at
  return JSON.stringify(x) === JSON.stringify(y)
}

function closeGesture (id) {
  for (const r of db.prepare("SELECT seq, avant, apres FROM historique WHERE geste = ? AND op = 'U'").all(id)) {
    if (same(r.avant, r.apres)) db.prepare('DELETE FROM historique WHERE seq = ?').run(r.seq)
  }
  const n = db.prepare('SELECT COUNT(*) n FROM historique WHERE geste = ?').get(id).n
  if (!n) { db.prepare('DELETE FROM gestes_hist WHERE id = ?').run(id); return }
  // A new gesture that really changed something makes the previous
  // undos final: we do not redo one gesture on top of another.
  db.prepare("UPDATE gestes_hist SET etat = 'perime' WHERE etat = 'annule' AND id <> ?").run(id)
  // The last 400 gestures are more than enough for a Ctrl+Z.
  const old = db.prepare('SELECT id FROM gestes_hist ORDER BY rowid DESC LIMIT -1 OFFSET 400').all()
  for (const v of old) {
    db.prepare('DELETE FROM historique WHERE geste = ?').run(v.id)
    db.prepare('DELETE FROM gestes_hist WHERE id = ?').run(v.id)
  }
}

/**
 * Runs `fn` inside a gesture: everything it writes into `tasks`
 * (and into the KB through `noterNote`) will be undone as one block.
 *
 * `fn` is synchronous in the common case (HTTP routes, the agent's
 * tools). If it returns a promise, the gesture stays open until it finishes.
 */
export function avecGeste ({ id, label = '', auteur = 'user' }, fn) {
  if (!id) return fn()
  db.prepare('INSERT OR IGNORE INTO gestes_hist (id, label, auteur, etat, cree_at) VALUES (?,?,?,?,?)')
    .run(String(id).slice(0, 80), String(label).slice(0, 120), auteur, 'fait', now())
  const previous = readCurrent.get()?.id ?? null
  setCurrent.run(String(id).slice(0, 80))
  const finish = () => {
    setCurrent.run(previous)
    try { closeGesture(String(id).slice(0, 80)) } catch (e) { console.error('historique :', e.message) }
  }
  let r
  try { r = fn() } catch (e) { finish(); throw e }
  if (r && typeof r.then === 'function') return r.finally(finish)
  finish()
  return r
}

/** A KB note write, recorded in the current gesture if there is one. */
export function noterNote (path, avant, apres) {
  const g = readCurrent.get()?.id
  if (!g) return
  const op = !avant ? 'I' : !apres ? 'D' : 'U'
  db.prepare("INSERT INTO historique (geste, cible, cle, op, avant, apres) VALUES (?, 'note', ?, ?, ?, ?)")
    .run(g, path, op, avant ? JSON.stringify(avant) : null, apres ? JSON.stringify(apres) : null)
}

/** A note's state as we hand it back to `ecrireNote`. */
export const etatNote = path => {
  if (!existe(path)) return null
  const n = lireNote(path)
  if (!n) return null
  const { title, body, tags, source, created, these, contre, sert_a, exception } = n
  return { title, body, tags, source, created, these, contre, sert_a, exception }
}

/* ------------------------------------------------------------------ */
/* Undo and redo                                                      */
/* ------------------------------------------------------------------ */

const writeRow = row => {
  const cols = COLUMNS.filter(c => c in row)
  db.prepare(`INSERT OR REPLACE INTO tasks (${cols.join(', ')}) VALUES (${cols.map(c => `@${c}`).join(', ')})`).run(row)
}
const updateRow = row => {
  const cols = COLUMNS.filter(c => c in row && c !== 'id')
  db.prepare(`UPDATE tasks SET ${cols.map(c => `${c} = @${c}`).join(', ')} WHERE id = @id`).run(row)
}
/** Removes a row without taking away a subtree that is not part of the
    gesture: its remaining children move up one level instead of disappearing. */
const removeRow = id => {
  const t = db.prepare('SELECT parent_id FROM tasks WHERE id = ?').get(id)
  if (!t) return
  db.prepare('UPDATE tasks SET parent_id = ? WHERE parent_id = ?').run(t.parent_id, id)
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
}

function putNote (path, state) {
  if (state) ecrireNote(path, state)
  else supprimerNote(path)
}

/**
 * Replays a gesture in one direction or the other. `direction = 'avant'` undoes
 * (we walk the entries from the most recent to the oldest and put back the
 * before), `direction = 'apres'` redoes (in order, we put back the after).
 */
function replay (g, direction) {
  const rows = db.prepare(`SELECT * FROM historique WHERE geste = ? ORDER BY seq ${direction === 'avant' ? 'DESC' : 'ASC'}`).all(g.id)
  const jours = new Set()
  const notes = []
  const previous = readCurrent.get()?.id ?? null
  setCurrent.run(null)
  try {
    db.transaction(() => {
      // Parents and children come back in any order: we check the links
      // only at the end of the transaction.
      db.pragma('defer_foreign_keys = ON')
      for (const l of rows) {
        const state = l[direction] ? JSON.parse(l[direction]) : null
        if (l.cible === 'note') { notes.push([l.cle, state]); continue }
        const id = Number(l.cle)
        const currentRow = db.prepare('SELECT day FROM tasks WHERE id = ?').get(id)
        if (currentRow) jours.add(currentRow.day)
        if (state) {
          jours.add(state.day)
          if (currentRow) updateRow(state)
          else writeRow(state)
          // A row that comes back is no longer in the trash, nor masked from the mirror.
          db.prepare('UPDATE trash SET restored_at = ? WHERE root_id = ? AND restored_at IS NULL').run(now(), id)
          if (state.external_id) db.prepare('DELETE FROM gcal_masques WHERE external_id = ?').run(state.external_id)
        } else if (currentRow) {
          removeRow(id)
        }
      }
      verifierArbre({ reparer: true })
    })()
  } finally {
    setCurrent.run(previous)
  }
  // Notes live on the disk, outside the SQLite transaction: we place them
  // afterwards, in the same order.
  for (const [path, state] of notes) {
    try { putNote(path, state) } catch (e) { console.error('historique note :', e.message) }
  }
  return { jours: [...jours].filter(Boolean), notes: notes.map(n => n[0]), sansJour: [...jours].includes(null) }
}

/** The gesture to undo: the one whose last write is the most recent. */
const lastDone = () => db.prepare(`
  SELECT g.*, MAX(h.seq) m FROM gestes_hist g JOIN historique h ON h.geste = g.id
  WHERE g.etat = 'fait' GROUP BY g.id ORDER BY m DESC LIMIT 1`).get()

const lastUndone = () => db.prepare(
  "SELECT * FROM gestes_hist WHERE etat = 'annule' ORDER BY annule_seq DESC LIMIT 1").get()

export function apercu () {
  const a = lastDone()
  const r = lastUndone()
  return {
    annuler: a ? { id: a.id, label: a.label, auteur: a.auteur } : null,
    refaire: r ? { id: r.id, label: r.label, auteur: r.auteur } : null
  }
}

/** Ctrl+Z. `filtre.auteur` bounds the search (the agent's undo_last tool only
    undoes the agent's gestures, and never the current turn). */
export function annuler ({ auteur = null, sauf = null } = {}) {
  let g = lastDone()
  if (auteur || sauf) {
    g = db.prepare(`
      SELECT g.*, MAX(h.seq) m FROM gestes_hist g JOIN historique h ON h.geste = g.id
      WHERE g.etat = 'fait' ${auteur ? 'AND g.auteur = @auteur' : ''} ${sauf ? 'AND g.id <> @sauf' : ''}
      GROUP BY g.id ORDER BY m DESC LIMIT 1`).get({ auteur, sauf })
  }
  if (!g) return { ok: false, raison: 'Rien à annuler' }
  const effet = replay(g, 'avant')
  const n = (db.prepare('SELECT MAX(annule_seq) n FROM gestes_hist').get().n || 0) + 1
  db.prepare("UPDATE gestes_hist SET etat = 'annule', annule_seq = ? WHERE id = ?").run(n, g.id)
  return { ok: true, geste: { id: g.id, label: g.label, auteur: g.auteur }, ...effet }
}

/** Ctrl+Y: redoes the last undone gesture. */
export function refaire () {
  const g = lastUndone()
  if (!g) return { ok: false, raison: 'Rien à rétablir' }
  const effet = replay(g, 'apres')
  db.prepare("UPDATE gestes_hist SET etat = 'fait', annule_seq = NULL WHERE id = ?").run(g.id)
  return { ok: true, geste: { id: g.id, label: g.label, auteur: g.auteur }, ...effet }
}