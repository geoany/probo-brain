import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const DB_PATH = process.env.AGENDA_DB || resolve(here, '../data/todo.db')
mkdirSync(dirname(DB_PATH), { recursive: true })

export const db = new Database(DB_PATH)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
CREATE TABLE IF NOT EXISTS tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id   INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  day         TEXT,                  -- 'YYYY-MM-DD', NULL = sans jour (bac Random)
  content     TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  checkbox    INTEGER NOT NULL DEFAULT 1,
  checked     INTEGER NOT NULL DEFAULT 0,
  collapsed   INTEGER NOT NULL DEFAULT 0,
  position    REAL    NOT NULL DEFAULT 0,
  moved_from  TEXT,                  -- jour d'origine si reporte automatiquement
  move_count  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  done_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tasks_day    ON tasks(day);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);

CREATE TABLE IF NOT EXISTS journal (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,          -- nature de l'entree : revue | chat | mcp | nuit | gcal | geste humain
  summary    TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  role       TEXT NOT NULL,          -- user | assistant
  content    TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL DEFAULT 'Nouvelle discussion',
  kind        TEXT NOT NULL DEFAULT 'chat',   -- chat | revue
  created_at  INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  archived    INTEGER NOT NULL DEFAULT 0
);

`)

/* ---------------------------------------------------------------- */
/* Migrations: columns added after the fact                          */
/* ---------------------------------------------------------------- */
/* Messages existed before conversations. We attach them to a                    */
/* first conversation rather than losing them: the chat's history is             */
/* part of the agent's memory.                                                   */

const cols = t => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name))
const addCol = (t, name, decl) => { if (!cols(t).has(name)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${name} ${decl}`) }

addCol('messages', 'conversation_id', 'INTEGER')
// steps = JSON of the agent's steps (tools called, results) to redisplay the
// run when an old discussion is reopened.
addCol('messages', 'steps', "TEXT NOT NULL DEFAULT ''")

addCol('tasks', 'session_id', 'TEXT')          // dictation: the tasks born of the same burst
addCol('tasks', 'ripened', 'INTEGER NOT NULL DEFAULT 0') // 1 = already rewritten after ripening
addCol('tasks', 'optional', 'INTEGER NOT NULL DEFAULT 0') // 1 = "if I have time": never postponed, the night files it under To define

/* The move log. Without it, a move left no                                        */
/* trace of its motive: we saw the result, never the friction. This is what we     */
/* reread at night to spot that the same correction comes back every              */
/* week, that a task makes a round trip, or that a project always                 */
/* takes precedence over the others.                                              */
db.exec(`
CREATE TABLE IF NOT EXISTS moves (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER,
  content     TEXT NOT NULL DEFAULT '',
  group_key   TEXT NOT NULL DEFAULT '',   -- nom normalise du groupe d'accueil
  from_day    TEXT,
  to_day      TEXT,
  from_parent INTEGER,
  to_parent   INTEGER,
  actor       TEXT NOT NULL DEFAULT 'user',  -- user | auto | agent
  reason      TEXT NOT NULL DEFAULT '',
  rule_id     INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_moves_task ON moves(task_id);
CREATE INDEX IF NOT EXISTS idx_moves_time ON moves(created_at);
`)

/* A batch of moves made in one gesture carries the same batch_id: that is what   */
/* makes a whole reorganization undoable in one word, instead of having to          */
/* undo eighteen movements one by one and forget half of them.                    */
addCol('moves', 'batch_id', 'TEXT')
db.exec('CREATE INDEX IF NOT EXISTS idx_moves_batch ON moves(batch_id)')

/* ---------------------------------------------------------------- */
/* The trash: no deletion is definitive anymore                     */
/* ---------------------------------------------------------------- */
/* A four-message conversation destroyed fourteen tasks: the agent had            */
/* moved rows without detaching their parent, they had become invisible           */
/* on both days, it believed the group empty and deleted it. ON DELETE CASCADE    */
/* took the rest. The cause is fixed elsewhere (moveTask detaches), but a         */
/* deletion must never again be the point of no return of a model                 */
/* reasoning.                                                                     */
/*                                                                                */
/* We keep a separate table rather than a deleted_at on tasks: soft-delete        */
/* would force filtering the fifteen queries of tasks.js and stats.js, and the least */
/* forgotten one would make a dead row reappear. The trash, however, touches      */
/* no existing query.                                                             */
db.exec(`
CREATE TABLE IF NOT EXISTS trash (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  root_id      INTEGER NOT NULL,            -- identifiant de la ligne supprimee
  root_content TEXT NOT NULL DEFAULT '',
  snapshot     TEXT NOT NULL,               -- JSON : la ligne ET toute sa descendance
  count        INTEGER NOT NULL DEFAULT 1,  -- combien de lignes sont tombees avec elle
  actor        TEXT NOT NULL DEFAULT 'user',
  reason       TEXT NOT NULL DEFAULT '',
  batch_id     TEXT,
  created_at   INTEGER NOT NULL,
  restored_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_trash_time  ON trash(created_at);
CREATE INDEX IF NOT EXISTS idx_trash_batch ON trash(batch_id);
`)

/* ---------------------------------------------------------------- */
/* Times: a task can occupy a slot                                   */
/* ---------------------------------------------------------------- */
/* A slot stays an ordinary task, with its group, its state and its               */
/* trash. No second, parallel data model: a meeting that can neither be           */
/* checked, nor postponed, nor filed in a group would be a foreign object         */
/* in a to-do app that can only do that.                                          */
addCol('tasks', 'start_at', 'TEXT')                 // 'HH:MM' local, NULL = no time
addCol('tasks', 'duration_min', 'INTEGER')          // duration in minutes, NULL = unspecified
db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_start ON tasks(day, start_at) WHERE start_at IS NOT NULL')

/* The Google calendar mirror (server/gcal.js). `source` is 'gcal' for an        */
/* imported appointment and NULL for everything else: the field isolates the     */
/* mirror in one test, rather than recognizing an appointment by its text.       */
/* `external_id` carries the identity of the occurrence at Google (event         */
/* identifier plus its recurrence date), and it is what allows reconciling       */
/* instead of emptying and recreating: without it, each sync                      */
/* would change the number of every appointment and the screen would blink.      */
addCol('tasks', 'source', 'TEXT')
addCol('tasks', 'external_id', 'TEXT')
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_external ON tasks(external_id) WHERE external_id IS NOT NULL')

/* WHICH .ics source a mirror row comes from (short fingerprint of the URL,
   see gcal.js). Without it, a failing source made it erase the appointments
   of the other: the sync did not know who owned a row absent from the batch,
   so it believed it deleted at Google. This field is what allows deleting
   only the keys of the sources that answered. */
addCol('tasks', 'gcal_src', 'TEXT')

/* What the user THREW AWAY from the mirror, and that must not come back.       */
/* The link to Google is read-only: deleting an appointment here does not       */
/* delete it there, so the next sync put it back fifteen                       */
/* minutes later. A deletion that does not hold is worse than a                 */
/* refused deletion: you think you have cleaned up, and it comes back saying nothing. */
/* The thrown key is therefore kept here, and the mirror skips it.              */
db.exec(`
CREATE TABLE IF NOT EXISTS gcal_masques (
  external_id TEXT PRIMARY KEY,
  content     TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);`)

{
  const orphans = db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id IS NULL').get().n
  if (orphans > 0) {
    const t = Date.now()
    const id = db.prepare('INSERT INTO conversations (title, kind, created_at, modified_at) VALUES (?,?,?,?)')
      .run('Discussion', 'chat', t, t).lastInsertRowid
    db.prepare('UPDATE messages SET conversation_id = ? WHERE conversation_id IS NULL').run(id)
  }
}

db.exec('CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id)')

/* The agent's old undo log: replaced by the shared history
   (server/history.js), which also covers the screen's gestures. */
db.exec('DROP TABLE IF EXISTS undo_log')

/* The machine's health, to make it VISIBLE.
 *
 * On September 25, the agent's model was retired: the night and the rules
 * engine returned a 410 for thirty-four hours, written to a plain
 * `console.error` that nobody reads, while the crons sent their
 * output to /dev/null. The failure existed only in a log.
 *
 * This table carries the LAST known failure per kind (`nuit`, `modele`,
 * `chat`). The screen shows it as a badge in the header, and the badge
 * clears itself on the first success: a badge that stays on after
 * repair says nothing anymore. One row per kind, overwritten each time.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS sante (
  kind       TEXT PRIMARY KEY,        -- nuit | modele | chat
  ok         INTEGER NOT NULL DEFAULT 1,
  summary    TEXT NOT NULL DEFAULT '',
  at         INTEGER NOT NULL
);
`)

export const now = () => Date.now()

/** Local date as YYYY-MM-DD (never UTC: a postpone at 00:30 must stay on the right day). */
export function today (d = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function addDays (isoDay, n) {
  const [y, m, d] = isoDay.split('-').map(Number)
  const dt = new Date(y, m - 1, d + n)
  return today(dt)
}

/** Monday of the week containing isoDay. */
export function weekStart (isoDay) {
  const [y, m, d] = isoDay.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const shift = (dt.getDay() + 6) % 7 // 0 = lundi
  return addDays(isoDay, -shift)
}

export function logJournal (kind, summary, detail = '') {
  db.prepare('INSERT INTO journal (kind, summary, detail, created_at) VALUES (?,?,?,?)')
    .run(kind, summary, detail, now())
}

/**
 * Records the health of a brick (`nuit`, `modele`, `chat`) and makes it VISIBLE.
 *
 * A single row per kind, overwritten: what matters is the last state, not
 * the history (the log keeps the detail). A success clears the failure, otherwise
 * the badge would stay on after repair and say nothing anymore.
 */
export function noterSante (kind, ok, summary = '') {
  try {
    db.prepare('INSERT INTO sante (kind, ok, summary, at) VALUES (?,?,?,?) ON CONFLICT(kind) DO UPDATE SET ok = excluded.ok, summary = excluded.summary, at = excluded.at')
      .run(kind, ok ? 1 : 0, String(summary).slice(0, 300), now())
  } catch (e) { console.error('sante :', e.message) }
}

/** What is wrong, for the header. Empty when all is well. */
export function pannes () {
  return db.prepare('SELECT kind, summary, at FROM sante WHERE ok = 0 ORDER BY at DESC').all()
}
