import { db, now, today, addDays, logJournal } from './db.js'
import { similar } from './text.js'

/* ------------------------------------------------------------------ */
/* Reading                                                            */
/* ------------------------------------------------------------------ */

const rowToTask = r => ({
  id: r.id,
  parentId: r.parent_id,
  day: r.day,
  content: r.content,
  note: r.note,
  checkbox: !!r.checkbox,
  checked: !!r.checked,
  collapsed: !!r.collapsed,
  position: r.position,
  movedFrom: r.moved_from,
  moveCount: r.move_count,
  createdAt: r.created_at,
  modifiedAt: r.modified_at,
  doneAt: r.done_at,
  sessionId: r.session_id,
  ripened: !!r.ripened,
  optional: !!r.optional,
  // Times travel with the task in ALL the existing endpoints: without that,
  // the time grid would have to make a request per shown day while
  // bootstrap has already loaded everything.
  startAt: r.start_at || null,
  durationMin: r.duration_min ?? null,
  // 'gcal' = mirror appointment from the Google calendar. The field travels up to
  // the front, which must render it differently (no handle: carrying it elsewhere
  // would be undone at the next sync).
  source: r.source || null
})

/** All the tasks of a day, flat, sorted by (tree depth, position). */
export function listDay (day) {
  const rows = db.prepare('SELECT * FROM tasks WHERE day = ? ORDER BY position ASC').all(day)
  return sortTree(rows.map(rowToTask))
}

/** The tasks without an assigned day: the "Random" bin where you throw what has no date. */
export function listInbox () {
  const rows = db.prepare('SELECT * FROM tasks WHERE day IS NULL ORDER BY position ASC').all()
  return sortTree(rows.map(rowToTask))
}

/**
 * Puts the flat list back into tree order: each child follows immediately
 * its parent. The front then only has to display in sequence with an indent per level.
 */
function sortTree (tasks) {
  const byParent = new Map()
  for (const t of tasks) {
    const k = t.parentId ?? 0
    if (!byParent.has(k)) byParent.set(k, [])
    byParent.get(k).push(t)
  }
  for (const list of byParent.values()) list.sort((a, b) => a.position - b.position)
  const out = []
  const walk = (parentKey, depth) => {
    for (const t of byParent.get(parentKey) || []) {
      out.push({ ...t, depth })
      walk(t.id, depth + 1)
    }
  }
  // A child whose parent is on another day is treated as a root here.
  const ids = new Set(tasks.map(t => t.id))
  for (const t of tasks) if (t.parentId && !ids.has(t.parentId)) t.parentId = null
  byParent.clear()
  for (const t of tasks) {
    const k = t.parentId ?? 0
    if (!byParent.has(k)) byParent.set(k, [])
    byParent.get(k).push(t)
  }
  for (const list of byParent.values()) list.sort((a, b) => a.position - b.position)
  walk(0, 0)
  return out
}

export function listWeek (mondayIso) {
  const days = {}
  for (let i = 0; i < 7; i++) {
    const d = addDays(mondayIso, i)
    days[d] = listDay(d)
  }
  return days
}

export function getTask (id) {
  const r = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
  return r ? rowToTask(r) : null
}

/* ------------------------------------------------------------------ */
/* Writing                                                            */
/* ------------------------------------------------------------------ */

function nextPosition (day, parentId) {
  const r = db.prepare(
    'SELECT COALESCE(MAX(position), 0) AS p FROM tasks WHERE day IS ? AND parent_id IS ?'
  ).get(day, parentId ?? null)
  return (r?.p ?? 0) + 1000
}

export function createTask ({ day = null, parentId = null, content = '', note = '', checkbox = true, optional = false, position = null, afterId = null, sessionId = null }) {
  let pos = position
  if (pos == null && afterId != null) {
    const after = getTask(afterId)
    if (after) {
      const nextRow = db.prepare(
        'SELECT MIN(position) AS p FROM tasks WHERE day IS ? AND parent_id IS ? AND position > ?'
      ).get(after.day, after.parentId ?? null, after.position)
      pos = nextRow?.p != null ? (after.position + nextRow.p) / 2 : after.position + 1000
      day = after.day
      parentId = after.parentId
    }
  }
  if (pos == null) pos = nextPosition(day, parentId)
  const t = now()
  // sessionId marks the tasks born of the same dictation burst. Nine rows at once
  // look like a victory in the statistics while it is often a
  // discharge: we want to be able to look later at whether these sessions end up
  // checked or abandoned. It blocks nothing, it just makes the signal readable.
  const info = db.prepare(`
    INSERT INTO tasks (parent_id, day, content, note, checkbox, optional, position, session_id, created_at, modified_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run(parentId ?? null, day, content, note, checkbox ? 1 : 0, optional ? 1 : 0, pos, sessionId, t, t)
  return getTask(info.lastInsertRowid)
}

const FIELDS = {
  content: 'content', note: 'note', day: 'day', parentId: 'parent_id',
  checkbox: 'checkbox', optional: 'optional', checked: 'checked', collapsed: 'collapsed', position: 'position'
}

export function updateTask (id, patch) {
  const cur = getTask(id)
  if (!cur) return null
  const sets = []
  const vals = []
  for (const [k, col] of Object.entries(FIELDS)) {
    if (!(k in patch)) continue
    let v = patch[k]
    if (typeof v === 'boolean') v = v ? 1 : 0
    sets.push(`${col} = ?`)
    vals.push(v)
  }
  if ('checked' in patch) {
    sets.push('done_at = ?')
    vals.push(patch.checked ? now() : null)
  }
  if (!sets.length) return cur
  sets.push('modified_at = ?')
  vals.push(now())
  vals.push(id)
  db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
  return getTask(id)
}

/**
 * Deletes the task and all its subtree, AFTER putting it in the trash.
 *
 * A four-message conversation destroyed fourteen tasks: two calls to
 * this place, and nothing to catch them. The original cause is fixed
 * (`parentAfterMove`), but a deletion must never again be the
 * point of no return of a model reasoning. So we serialize the row AND
 * everything hanging below it before letting `ON DELETE CASCADE` do its work.
 *
 * `corbeille: false` serves deletions known to be empty (the empty group
 * shell after a merge): trashing them would bring nothing and
 * would drown the real losses in noise.
 */
export function deleteTask (id, { corbeille = true, actor = 'user', reason = '', batchId = null, serie = true } = {}) {
  // A calendar event lasting several days occupies a row PER
  // DAY ("a three-day holiday" from the 8th to the 16th makes nine). Nobody wants to
  // throw away just one and keep the eight others: deleting one row takes away
  // the whole series, that is the occurrences born of the same event at the same
  // start. Two different weeks of a repeating appointment stay
  // independent, they each have their own start.
  //
  // `serie: false` on the cascade calls, otherwise each day would want
  // to delete the others which would want to delete it in return: stack full.
  if (serie) {
    for (const other of seriesCompanions(id)) {
      deleteTask(other, { corbeille, actor, reason, batchId, serie: false })
    }
  }

  const tree = corbeille ? subtree(id) : []
  if (tree.length) {
    db.prepare(`INSERT INTO trash (root_id, root_content, snapshot, count, actor, reason, batch_id, created_at)
                VALUES (?,?,?,?,?,?,?,?)`)
      .run(id, String(tree[0].content || '').slice(0, 200), JSON.stringify(tree), tree.length,
        actor, reason, batchId, now())
  }
  // What comes from the Google calendar would put itself back the next quarter of an
  // hour: the link to Google is read-only, so the deletion is
  // purely local and the sync only asks to recreate what is missing.
  // We keep the thrown keys so the mirror skips them. A deletion that
  // does not hold is worse than a refused deletion: the user believes they cleaned up,
  // and it comes back saying nothing.
  for (const r of tree) {
    if (r.source === 'gcal' && r.external_id) {
      db.prepare('INSERT OR REPLACE INTO gcal_masques (external_id, content, created_at) VALUES (?,?,?)')
        .run(r.external_id, String(r.content || '').slice(0, 120), now())
    }
  }
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
  return tree.length
}

/**
 * The OTHER days of the same calendar event, if any.
 *
 * An external key is written `gcal:<event>::<start>` for the first day and
 * `gcal:<event>::<start>#<day>` for each following day. The series is
 * therefore everything sharing the part before the crosshatch. An appointment that
 * repeats every week has a different start per week: its weeks do not
 * delete each other, which is exactly what we want.
 */
function seriesCompanions (id) {
  const t = db.prepare('SELECT source, external_id FROM tasks WHERE id = ?').get(id)
  if (!t || t.source !== 'gcal' || !t.external_id) return []
  const base = String(t.external_id).split('#')[0]
  return db.prepare(
    "SELECT id FROM tasks WHERE source = 'gcal' AND id <> ? AND (external_id = ? OR external_id LIKE ?)"
  ).all(id, base, `${base}#%`).map(r => r.id)
}

/** The row and all its subtree, as raw rows, parent first. */
function subtree (id) {
  const out = []
  const seen = new Set()
  const queue = [id]
  while (queue.length) {
    const cur = queue.shift()
    if (seen.has(cur)) continue
    seen.add(cur)
    const r = db.prepare('SELECT * FROM tasks WHERE id = ?').get(cur)
    if (!r) continue
    out.push(r)
    for (const k of db.prepare('SELECT id FROM tasks WHERE parent_id = ?').all(cur)) queue.push(k.id)
  }
  return out
}

/**
 * Brings back from the trash a row and all its subtree, with its identifiers.
 *
 * We rewrite the original identifiers rather than creating new ones: all the
 * rest of the product refers to them (the move log, the undoable reviews),
 * and a restoration that renumbers would break these
 * links silently. An identifier taken in the meantime by another row is the
 * only case where we renumber, carrying the correction over to the children.
 */
export function restoreTrash (trashId) {
  const row = db.prepare('SELECT * FROM trash WHERE id = ?').get(trashId)
  if (!row) return { ok: false, error: 'Rien sous ce numéro dans la corbeille.' }
  if (row.restored_at) return { ok: false, error: 'Déjà restaurée.' }

  const tree = JSON.parse(row.snapshot)
  const remap = new Map()
  const rendues = []
  const cols = Object.keys(tree[0])

  const tx = db.transaction(() => {
    for (const t of tree) {
      const taken = db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(t.id)
      const vals = cols.map(c => {
        if (c === 'id') return taken ? null : t.id
        if (c === 'parent_id') return t.parent_id == null ? null : (remap.get(t.parent_id) ?? t.parent_id)
        return t[c]
      })
      const info = db.prepare(`INSERT INTO tasks (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals)
      remap.set(t.id, Number(info.lastInsertRowid))
      rendues.push({ id: Number(info.lastInsertRowid), content: t.content, day: t.day })
      // Restoring a calendar row means reversing the decision to
      // throw it away: the mask drops, otherwise the sync would take it back in
      // the quarter of an hour and the restoration would serve nothing.
      if (t.source === 'gcal' && t.external_id) {
        db.prepare('DELETE FROM gcal_masques WHERE external_id = ?').run(t.external_id)
      }
    }
    db.prepare('UPDATE trash SET restored_at = ? WHERE id = ?').run(now(), trashId)
  })
  tx()
  // A parent restored while its day changed in the meantime would again leave
  // a row hanging in the void: we run the tree check afterwards.
  verifierArbre({ reparer: true })
  return { ok: true, rendues, count: rendues.length }
}

/** What fell into the trash and has not been brought back yet. */
export function listTrash ({ limit = 20, tout = false } = {}) {
  return db.prepare(`SELECT id, root_id, root_content, count, actor, reason, batch_id, created_at, restored_at
                     FROM trash ${tout ? '' : 'WHERE restored_at IS NULL'} ORDER BY id DESC LIMIT ?`).all(limit)
}

/** Beyond a month, a deletion is no longer a fresh mistake to recover from. */
export function purgerCorbeille ({ jours = 30 } = {}) {
  return db.prepare('DELETE FROM trash WHERE created_at < ?').run(now() - jours * 86400000).changes
}

/**
 * The tree invariant: no child lives on another day than its parent.
 *
 * This was not checked, and it is the exact state in which the to-do app found itself
 * before losing fourteen tasks. A tree inconsistency is a bug, not a possible
 * state: we detect it at server startup and repair it, rather than
 * discovering it the day a cascade deletion uses it.
 */
export function verifierArbre ({ reparer = false } = {}) {
  const broken = db.prepare(`
    SELECT c.id, c.day AS jour_enfant, c.content, p.id AS parent, p.day AS jour_parent
    FROM tasks c JOIN tasks p ON p.id = c.parent_id
    WHERE (c.day IS NULL) <> (p.day IS NULL) OR c.day <> p.day`).all()
  if (!reparer || !broken.length) return broken

  for (const c of broken) {
    const t = getTask(c.id)
    if (!t) continue
    const target = parentAfterMove({ ...t, day: c.jour_parent }, t.day)
    updateTask(c.id, { parentId: target, position: nextPosition(t.day, target) })
  }
  logJournal('arbre', `${broken.length} ligne(s) rattachées au bon jour`,
    broken.map(c => `#${c.id} ${c.content} (${c.jour_enfant}) sous #${c.parent} (${c.jour_parent})`).join('\n'))
  return broken
}

/**
 * Moves a task to another day, with its children.
 * `auto` marks the move as made by the machine (night review, wake-up,
 * capillarity) and increments the postpone counter: it is this counter that
 * lets us say "you've been pushing this back for 4 days".
 */
export function moveTask (id, day, { auto = false, parentId = undefined, actor, reason = '', batchId = null } = {}) {
  const t = getTask(id)
  if (!t) return null
  // An appointment imported from the Google calendar is not postponed: its date is
  // decided at Google, and a missed appointment no longer exists tomorrow. The guard
  // is here to cover at once ALL the automatic callers, those of
  // today as well as those we will write later.
  if (t.source === 'gcal' && (auto || actor === 'auto')) return t
  const target = parentId === undefined ? parentAfterMove(t, day) : parentId
  logMove(t, { toDay: day, toParent: target, actor: actor || (auto ? 'auto' : 'user'), reason, batchId })
  const merged = mergeGroup(t, day, parentId)
  if (merged) return merged
  updateTask(id, { day, parentId: target, position: nextPosition(day, target) })
  if (auto) {
    db.prepare('UPDATE tasks SET moved_from = ?, move_count = move_count + 1 WHERE id = ?')
      .run(t.day, id)
  } else {
    db.prepare('UPDATE tasks SET moved_from = NULL WHERE id = ?').run(id)
  }
  moveDescendants(id, day, t.day)
  clearMoveCount(id, day, t.day)
  return getTask(id)
}

/**
 * Where a row lands when it changes day without its parent following.
 *
 * This is THE bug that destroyed fourteen tasks in one conversation. `moveTask`
 * changed the day and kept the `parent_id`: the row left for Saturday while
 * remaining, in the database, a child of a group left on Thursday. The display saw nothing
 * (`sortTree` treats a parent absent from the day as a root), but the group of
 * Thursday now looked empty. The agent did what anyone would have
 * done before an empty box: it deleted it. `ON DELETE CASCADE` took away
 * all the rows that lived elsewhere but still belonged to it.
 *
 * A row that changes day therefore ALWAYS changes parent. If the arrival day
 * already has a box of the same name as its old parent, it enters it: this is the meaning
 * of "push this to Friday" when a "Deep work" group already exists on Friday. Otherwise it
 * becomes a root of its new day. We never create the box along the way:
 * moving three rows would create three empty groups nobody asked for.
 */
function parentAfterMove (t, day) {
  if (t.parentId == null) return null
  if ((t.day ?? null) === (day ?? null)) return t.parentId
  const parent = getTask(t.parentId)
  if (!parent) return null
  if ((parent.day ?? null) === (day ?? null)) return parent.id
  if (!day) return null
  const gkey = groupKey(parent.content)
  if (!gkey) return null
  const localGroups = dayGroups(day)
  const twin = localGroups.find(g => g.key === gkey) || localGroups.find(g => similar(g.key, gkey))
  return twin ? twin.id : null
}

/**
 * Two of the same group on the same day, it is a bug visible right away.
 *
 * It happens as soon as the arrival day already has its own box of the same name: you
 * reopen "Deep work" in the morning, in the evening the closing pushes yesterday's
 * onto it, and the user ends up with two identical titles. So we pour the
 * content into the box that already exists instead of stacking a second.
 *
 * The original shell is only deleted if it became empty: when it
 * keeps checked tasks, it stays on its day and serves as their title. Without
 * this precaution, the cascade deletion would take away the work done.
 */
function mergeGroup (t, day, parentId) {
  if (!day || t.day === day) return null
  if (t.parentId != null || (parentId !== undefined && parentId != null)) return null
  const gkey = groupKey(t.content)
  if (!gkey) return null
  const twin = dayGroups(day).find(g => g.id !== t.id && g.key === gkey)
  if (!twin) return null

  for (const k of db.prepare('SELECT id FROM tasks WHERE parent_id = ? AND checked = 0').all(t.id)) {
    updateTask(k.id, { parentId: twin.id, day, position: nextPosition(day, twin.id) })
    moveDescendants(k.id, day, t.day)
  }
  const left = db.prepare('SELECT COUNT(*) n FROM tasks WHERE parent_id = ?').get(t.id).n
  // Empty shell by construction: trashing it would drown the real
  // losses under dozens of titles without content.
  if (!left) deleteTask(t.id, { corbeille: false })
  return getTask(twin.id)
}

/**
 * Takes the children along with their parent, EXCEPT what is already checked.
 *
 * A done task belongs to the day it was done: dragging it from day to
 * day behind its group cluttered the next day with finished
 * work, and that was complaint number one. So it stays in place, its parent
 * leaves without it. We do not descend into its own children either: under
 * a checked row, the whole subtree is considered finished with it.
 *
 * When a parent leaves while leaving done work behind, we copy its
 * title onto the origin day and attach these rows there: without this shelter, the
 * past day became a flat list where you no longer knew what each checked box
 * related to.
 */
function moveDescendants (id, day, origin = null) {
  const kids = db.prepare('SELECT id, checked FROM tasks WHERE parent_id = ?').all(id)
  for (const k of kids) {
    if (k.checked) continue
    db.prepare('UPDATE tasks SET day = ?, modified_at = ? WHERE id = ?').run(day, now(), k.id)
    moveDescendants(k.id, day, origin)
  }

  const leftovers = kids.filter(k => k.checked)
  if (!leftovers.length || !origin || origin === day) return
  const t = getTask(id)
  const shelter = createTask({ day: origin, content: t.content, note: t.note, checkbox: t.checkbox })
  const attach = db.prepare('UPDATE tasks SET parent_id = ? WHERE id = ?')
  for (const k of leftovers) attach.run(shelter.id, k.id)
}

/**
 * Is there still something to do in there?
 *
 * A group where everything is checked has nothing left to postpone: without this question,
 * the evening closing would push empty titles back from one day to
 * the next indefinitely, and each shelter left behind would leave again the next day.
 */
export function aDuTravailRestant (id) {
  const t = getTask(id)
  if (!t) return false
  // An optional one is never work to postpone: the night files it under To define.
  if (t.optional) return false
  const kids = db.prepare('SELECT id, checked FROM tasks WHERE parent_id = ?').all(id)
  if (!kids.length) return !t.checked
  return kids.some(k => !k.checked && aDuTravailRestant(k.id))
}

/* ------------------------------------------------------------------ */
/* Groups: the big boxes of a day                                     */
/* ------------------------------------------------------------------ */

/** Comparable name of a group: without the "# " of the title, without accents or punctuation. */
export function groupKey (content) {
  return String(content || '').replace(/^\s*#+\s*/, '').replace(/\*/g, '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').trim().replace(/\s+/g, ' ')
}

/**
 * The groups of a day: the root rows that serve as a box.
 *
 * A root is a group if it carries children or if it is written as a
 * title ("# Deep work"). A simple task placed at the root is not one, so we will
 * never offer to file something under it.
 */
export function dayGroups (day = today()) {
  return db.prepare(`
    SELECT t.id, t.content, (SELECT COUNT(*) FROM tasks c WHERE c.parent_id = t.id) AS kids
    FROM tasks t WHERE t.day IS ? AND t.parent_id IS NULL AND t.content <> ''
    ORDER BY t.position ASC`).all(day)
    .filter(r => r.kids > 0 || /^\s*#/.test(r.content))
    .map(r => ({ id: r.id, content: r.content, key: groupKey(r.content) }))
}

/**
 * The usual groups of the to-do app, even when the requested day is still empty.
 *
 * A new day has no group: this is precisely where the arranging fell into a
 * flat list, since there was nothing to offer. So we look at the recent
 * days and the days already prepared, we deduplicate by name and sort by
 * frequency: these are the boxes the user reopens every day.
 */
export function usualGroups ({ from = today(), jours = 21, limite = 6 } = {}) {
  const startDay = addDays(from, -jours)
  const endDay = addDays(from, 14)
  const rows = db.prepare(`
    SELECT t.content, t.day, (SELECT COUNT(*) FROM tasks c WHERE c.parent_id = t.id) AS kids
    FROM tasks t WHERE t.parent_id IS NULL AND t.content <> '' AND t.day BETWEEN ? AND ?`).all(startDay, endDay)
  const seen = new Map()
  for (const r of rows) {
    if (!r.kids && !/^\s*#/.test(r.content)) continue
    const key = groupKey(r.content)
    if (!key) continue
    const e = seen.get(key) || { key, content: r.content, jours: new Set() }
    e.jours.add(r.day)
    // We keep the richest spelling: "# Deep work" rather than "deep work".
    if (r.content.length > e.content.length) e.content = r.content
    seen.set(key, e)
  }
  return [...seen.values()]
    .sort((a, b) => b.jours.size - a.jours.size)
    .slice(0, limite)
    .map(e => ({ content: e.content, key: e.key, jours: e.jours.size }))
}

/**
 * Finds a day's group from its NAME, and creates it if missing.
 *
 * The agent knows the names ("deep work") but never the identifiers, which
 * change every day since a group is recreated each day. So we resolve
 * by name, first exactly, then tolerating a variant. If the
 * group does not exist yet that day but exists elsewhere in the to-do app, we
 * recreate it with exactly its original spelling ("# Deep work" stays a title):
 * without that, each day would end with two spellings of the same group.
 */
export function resolveGroup (day, name) {
  const target = groupKey(name)
  if (!target) return null
  const localGroups = dayGroups(day)
  const hit = localGroups.find(g => g.key === target) || localGroups.find(g => similar(g.key, target))
  if (hit) return hit.id

  const elsewhere = db.prepare(`
    SELECT content FROM tasks WHERE parent_id IS NULL AND content <> ''
    ORDER BY modified_at DESC LIMIT 300`).all()
  const model = elsewhere.find(r => groupKey(r.content) === target) ||
                 elsewhere.find(r => similar(groupKey(r.content), target))
  return createTask({ day, content: model ? model.content : `# ${String(name).trim()}` }).id
}

/* ------------------------------------------------------------------ */
/* Arranging: reorder, reparent, number                               */
/* ------------------------------------------------------------------ */

/**
 * Places `id` just after `afterId` (or at the top if afterId is null) in the list
 * of the children of `parentId`, on the day `day`.
 *
 * We compute a fractional position between the two neighbors rather than
 * renumbering the whole list: a single UPDATE, and the order stays stable even if
 * two moves cross.
 */
export function reorderTask (id, { parentId = null, afterId = null, day, actor = 'user', reason = '', batchId = null } = {}) {
  const t = getTask(id)
  if (!t) return null
  if (afterId === id) return t
  // Forbidden to file itself under its own descendant, otherwise the branch detaches.
  if (parentId != null && isDescendant(parentId, id)) return t

  const targetDay = day !== undefined ? day : (parentId != null ? getTask(parentId)?.day ?? t.day : t.day)
  const siblings = db.prepare(
    'SELECT id, position FROM tasks WHERE day IS ? AND parent_id IS ? AND id != ? ORDER BY position ASC'
  ).all(targetDay, parentId ?? null, id)

  let pos
  if (!siblings.length) pos = 1000
  else if (afterId == null) pos = siblings[0].position - 1000
  else {
    const i = siblings.findIndex(s => s.id === afterId)
    if (i < 0) pos = siblings[siblings.length - 1].position + 1000
    else if (i === siblings.length - 1) pos = siblings[i].position + 1000
    else pos = (siblings[i].position + siblings[i + 1].position) / 2
  }

  // A manual arranging is the richest correction of the product: it is
  // the user who undoes what the night or the agent had decided. We keep it only
  // if it really changes day or box, a simple reordering within
  // the same list teaches nothing.
  if (targetDay !== t.day || (parentId ?? null) !== (t.parentId ?? null)) {
    logMove(t, { toDay: targetDay, toParent: parentId ?? null, actor, reason, batchId })
  }
  updateTask(id, { parentId: parentId ?? null, position: pos, day: targetDay })
  moveDescendants(id, targetDay, t.day)
  clearMoveCount(id, targetDay, t.day)
  return getTask(id)
}

/**
 * Placing a row in the "One day" bin erases its past of postponements.
 *
 * A task that dragged on for three weeks arrives there with "postponed ×7" on its
 * back. But putting it without a date is a DECISION, not one more suffered postpone: taking it
 * out again must be done clean, as if it had always been from the day we
 * give it. Nothing is lost for all that, the `moves` table keeps the full
 * history of the moves, it is only the displayed counter that starts over.
 */
function clearMoveCount (id, afterDay, beforeDay) {
  if (afterDay != null || beforeDay == null) return
  db.prepare('UPDATE tasks SET move_count = 0, moved_from = NULL WHERE id = ?').run(id)
}

function isDescendant (id, ancestorId) {
  let cur = getTask(id)
  let guard = 0
  while (cur?.parentId && guard++ < 50) {
    if (cur.parentId === ancestorId) return true
    cur = getTask(cur.parentId)
  }
  return false
}

/**
 * Numbers tasks in the given order: "1. ", "2. "… at the head of the text.
 * An existing numbering is replaced, not stacked, so renumbering
 * an already numbered list stays clean.
 */
export function numberTasks (ids, { start = 1, strip = false } = {}) {
  const out = []
  let n = start
  for (const id of ids) {
    const t = getTask(id)
    if (!t) continue
    const bare = t.content.replace(/^\s*\d+[.)]\s+/, '')
    const content = strip ? bare : `${n}. ${bare}`
    out.push(updateTask(id, { content }))
    n++
  }
  return out
}

/** The tasks that drag on: those postponed the most often. */
export function stalest (limit = 5) {
  return db.prepare(`
    SELECT id, content, day, move_count, moved_from FROM tasks
    WHERE checked = 0 AND move_count > 0
    ORDER BY move_count DESC, modified_at ASC LIMIT ?
  `).all(limit)
}

/* ------------------------------------------------------------------ */
/* Move log                                                           */
/* ------------------------------------------------------------------ */

/**
 * Records who moved what, from where to where, and why.
 *
 * This is what lets us answer "why did this task move?" and
 * protect what the user just placed back by hand.
 */
export function logMove (task, { toDay = null, toParent = null, actor = 'user', reason = '', batchId = null } = {}) {
  if (!task) return
  const sameDay = (task.day ?? null) === (toDay ?? null)
  const sameParent = (task.parentId ?? null) === (toParent ?? null)
  if (sameDay && sameParent) return
  const group = toParent ? groupKey(getTask(toParent)?.content || '') : ''
  db.prepare(`INSERT INTO moves (task_id, content, group_key, from_day, to_day, from_parent, to_parent, actor, reason, batch_id, created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(task.id, String(task.content || '').slice(0, 200), group, task.day ?? null, toDay ?? null,
      task.parentId ?? null, toParent ?? null, actor, reason, batchId, now())
}

/** The recent moves, from freshest to oldest. */
export function recentMoves ({ jours = 30, actor = null, limit = 400 } = {}) {
  const since = now() - jours * 86400000
  return actor
    ? db.prepare('SELECT * FROM moves WHERE created_at >= ? AND actor = ? ORDER BY id DESC LIMIT ?').all(since, actor, limit)
    : db.prepare('SELECT * FROM moves WHERE created_at >= ? ORDER BY id DESC LIMIT ?').all(since, limit)
}

/**
 * A task the user brought back themselves, by hand, recently.
 *
 * This is the dead zone: the night just sent it to tomorrow, they bring it back in the
 * morning, and without this memory it left again the same evening. So we do not move
 * again what they just placed back, for two days.
 */
export function repositionedByUser (taskId, { heures = 40 } = {}) {
  const since = now() - heures * 3600000
  // 'agent' counts as much as 'user': a task placed by the assistant was so
  // because the user asked it out loud. Only 'auto' is a machine
  // decision, and it is the only one that may not protect itself from itself.
  return db.prepare("SELECT * FROM moves WHERE task_id = ? AND actor IN ('user','agent') AND created_at >= ? ORDER BY id DESC LIMIT 1")
    .get(taskId, since) || null
}