/**
 * Local mutations of the state, applied BEFORE the server's response.
 *
 * Every gesture (check, move, indent, delete) used to show after a full
 * round trip: a write call, then a reload of the whole week. A second of wait
 * on a gesture repeated fifty times a day is what made the application
 * unpleasant.
 *
 * The same computation is therefore done here, right away, on the local copy;
 * the server call goes behind it and the silent reload only serves to
 * confirm. These functions must stay **faithful to the server**: they
 * replay what `reorderTask` does in `server/tasks.js`, tree order
 * included (each child follows its parent immediately). A drift would
 * show as a flicker on reload.
 *
 * They all take a state and return a new one, never modifying the one
 * given to them: React only re-renders what changes identity.
 */

const clone = s => ({
  ...s,
  week: Object.fromEntries(Object.entries(s.week).map(([d, l]) => [d, l.map(t => ({ ...t }))])),
  inbox: (s.inbox || []).map(t => ({ ...t }))
})

const listOf = (s, day) => (day ? (s.week[day] ||= []) : s.inbox)

/** The task and everything descending from it, in their display order. */
function subtree (liste, i) {
  const base = liste[i].depth
  let end = i + 1
  while (end < liste.length && liste[end].depth > base) end++
  return liste.slice(i, end)
}

function locate (s, id) {
  for (const [day, liste] of Object.entries(s.week)) {
    const i = liste.findIndex(t => t.id === id)
    if (i >= 0) return { liste, i, day }
  }
  const i = (s.inbox || []).findIndex(t => t.id === id)
  return i >= 0 ? { liste: s.inbox, i, day: null } : null
}

/** Change a line's fields (check, text, note, collapse). */
export function patchLocal (s, id, fields) {
  const n = clone(s)
  const found = locate(n, id)
  if (!found) return s
  Object.assign(found.liste[found.i], fields)
  return n
}

/**
 * Rewire the children of a line whose temporary id has just been
 * replaced by the real one.
 *
 * A new line exists before the server, with a negative id. If it receives
 * descendants in the meantime (a pasted batch), its children still point to
 * that temporary number: the tree breaks on screen (children move up to the
 * root) and a second copy of the line loses its descendants.
 */
export function recablerEnfants (s, oldId, newId) {
  const n = clone(s)
  for (const liste of [...Object.values(n.week), n.inbox]) {
    for (const t of liste) if (t.parentId === oldId) t.parentId = newId
  }
  return n
}

/** Remove a line and all its descendants. */
export function supprimerLocal (s, id) {
  const n = clone(s)
  const found = locate(n, id)
  if (!found) return s
  const block = subtree(found.liste, found.i)
  found.liste.splice(found.i, block.length)
  return n
}

/**
 * Insert a new line, even before the server has given it an id.
 *
 * It carries a temporary negative id and a `uid` that will never change:
 * that `uid` is what React uses as the key. Without it, replacing the
 * temporary id with the real one would recreate the input field, and the
 * caret would jump to the start of another line mid-sentence.
 *
 * Faithful to `createTask`: with `afterId`, the line becomes a SIBLING of that
 * one (same day, same parent), placed right after it and all its descendants.
 */
export function insererLocal (s, { uid, day, afterId = null, parentId = null, optional = false }) {
  const n = clone(s)
  const fresh = {
    id: uid, uid, day, parentId: parentId ?? null, depth: 0,
    content: '', note: null, checkbox: true, optional, checked: false, collapsed: false,
    movedFrom: null, moveCount: 0
  }
  const after = afterId == null ? null : locate(n, afterId)
  if (after) {
    const ref = after.liste[after.i]
    fresh.day = ref.day
    fresh.parentId = ref.parentId ?? null
    fresh.depth = ref.depth
    after.liste.splice(after.i + subtree(after.liste, after.i).length, 0, fresh)
    return n
  }
  const target = listOf(n, fresh.day)
  const parent = parentId == null ? null : target.find(t => t.id === parentId)
  if (parent) {
    fresh.depth = parent.depth + 1
    target.splice(target.indexOf(parent) + subtree(target, target.indexOf(parent)).length, 0, fresh)
    return n
  }
  target.push(fresh)
  return n
}

/**
 * Move a line, with its descendants, to a day, a parent and a
 * position. This is the exact translation of `reorderTask`: a null `afterId`
 * means "at the head of the siblings", and a parent without `afterId` means
 * "right after the parent".
 */
export function deplacerLocal (s, id, { day, parentId = null, afterId = null }) {
  const n = clone(s)
  const found = locate(n, id)
  if (!found) return s
  const block = subtree(found.liste, found.i)

  // Never file into its own descendants: the server refuses, and
  // locally the branch would detach from the tree.
  if (parentId != null && block.some(t => t.id === parentId)) return s

  found.liste.splice(found.i, block.length)

  const targetDay = day === undefined ? found.day : day
  const target = listOf(n, targetDay)
  const parent = parentId == null ? null : target.find(t => t.id === parentId)
  const level = parent ? parent.depth + 1 : 0
  const delta = level - block[0].depth

  for (const t of block) {
    t.day = targetDay
    t.depth += delta
  }
  block[0].parentId = parentId ?? null

  let insertion
  if (afterId != null) {
    const j = target.findIndex(t => t.id === afterId)
    insertion = j < 0 ? target.length : j + subtree(target, j).length
  } else if (parent) {
    insertion = target.indexOf(parent) + 1
  } else {
    // At the head of the day, after nothing: it is the first root line.
    insertion = 0
  }

  target.splice(insertion, 0, ...block)
  return n
}

/* ------------------------------------------------------------------ */
/* Arranging a batch: the computation, without a screen                 */
/* ------------------------------------------------------------------ */

const siblings = (liste, parentId) => liste.filter(x => (x.parentId ?? null) === (parentId ?? null))

function inPlace (s, op) {
  const found = locate(s, op.id)
  if (!found) return true
  const t = found.liste[found.i]
  const sibs = siblings(found.liste, t.parentId)
  const prevId = sibs[sibs.indexOf(t) - 1]?.id ?? null
  return (found.day ?? null) === (op.day ?? null) &&
    (t.parentId ?? null) === (op.parentId ?? null) &&
    prevId === (op.afterId ?? null)
}

/**
 * The moves in a batch that really change something.
 *
 * Each op is judged on the state left by the PREVIOUS ones, never on the
 * starting state: in a batch A, B following each other, B must stay "after A",
 * which it already is at the start. Judged on the start, B looked motionless
 * and only A went, hence the batch where a single line moves.
 */
export function opsUtiles (s, ops) {
  const out = []
  let n = s
  for (const op of ops) {
    if (inPlace(n, op)) continue
    out.push(op)
    n = deplacerLocal(n, op.id, op)
  }
  return out
}

/**
 * One step up (dir -1) or down (dir 1) for each line in the batch.
 *
 * The step is counted between SIBLINGS, never between displayed lines: the
 * on-screen neighbour may be a child, and a collapsed branch is skipped in one
 * go. At the edge of its list, a sub-task leaves the group, just above or just
 * below its parent.
 *
 * `ids` is in display order. We start with the line at the front of the
 * march: the top one to go up, the bottom one to go down, otherwise the batch
 * would cross itself.
 */
export function opsDecalage (s, ids, dir) {
  const batch = new Set(ids)
  const ops = []
  let n = s
  for (const id of dir < 0 ? ids : [...ids].reverse()) {
    const found = locate(n, id)
    if (!found) continue
    const { liste, i, day } = found
    const t = liste[i]
    const parentId = t.parentId ?? null
    const sibs = siblings(liste, parentId)
    const k = sibs.indexOf(t)
    const neighbour = sibs[k + dir]
    let op = null
    if (neighbour) {
      // A neighbour from the batch is a line that stayed put: we stay behind it.
      if (batch.has(neighbour.id)) continue
      op = { id, day, parentId, afterId: dir < 0 ? sibs[k - 2]?.id ?? null : neighbour.id }
    } else {
      const parent = liste.find(x => x.id === parentId)
      if (!parent) continue
      const uncles = siblings(liste, parent.parentId)
      const afterId = dir < 0 ? uncles[uncles.indexOf(parent) - 1]?.id ?? null : parent.id
      op = { id, day, parentId: parent.parentId ?? null, afterId }
    }
    ops.push(op)
    n = deplacerLocal(n, id, op)
  }
  return ops
}

/**
 * Tab (dir 1) and Shift+Tab (dir -1) on a batch.
 *
 * Indenting files the line as the last child of its sibling above; outdenting
 * places it right after its parent, not at the end of the list. Outdenting
 * starts from the bottom of the batch so the lines keep their order under the
 * parent.
 */
export function opsIndentation (s, ids, dir) {
  const batch = new Set(ids)
  const ops = []
  let n = s
  for (const id of dir > 0 ? ids : [...ids].reverse()) {
    const found = locate(n, id)
    if (!found) continue
    const { liste, i, day } = found
    const t = liste[i]
    let op = null
    if (dir > 0) {
      const sibs = siblings(liste, t.parentId)
      const above = sibs[sibs.indexOf(t) - 1]
      if (!above || batch.has(above.id)) continue
      const children = siblings(liste, above.id)
      op = { id, day, parentId: above.id, afterId: children[children.length - 1]?.id ?? null }
    } else {
      const parent = liste.find(x => x.id === (t.parentId ?? null))
      if (!parent) continue
      op = { id, day, parentId: parent.parentId ?? null, afterId: parent.id }
    }
    ops.push(op)
    n = deplacerLocal(n, id, op)
  }
  return ops
}
