// Tidying a batch: `node scripts/test-tidy.mjs`. Pure computation, no database.
import assert from 'node:assert/strict'
import { deplacerLocal, opsUtiles, opsDecalage, opsIndentation } from '../web/src/local.js'

const J = '2026-11-05'
const l = (id, depth = 0, parentId = null) => ({ id, depth, parentId, day: J })
// 1 | 2 > 3 4 5 6 | 7 | 8
const state = () => ({ week: { [J]: [l(1), l(2), l(3, 1, 2), l(4, 1, 2), l(5, 1, 2), l(6, 1, 2), l(7), l(8)] }, inbox: [] })
const play = (s, ops) => ops.reduce((n, op) => deplacerLocal(n, op.id, op), s)
const order = s => s.week[J].map(t => t.id).join(' ')

// The original regression: two lines that follow each other leave together.
const batch = [{ id: 4, day: J, parentId: 2, afterId: null }, { id: 5, day: J, parentId: 2, afterId: 4 }]
assert.equal(opsUtiles(state(), batch).length, 2)
assert.equal(order(play(state(), opsUtiles(state(), batch))), '1 2 4 5 3 6 7 8')

// A batch already in its place produces nothing, hence nothing in the history.
assert.equal(opsUtiles(state(), [{ id: 4, day: J, parentId: 2, afterId: 3 }, { id: 5, day: J, parentId: 2, afterId: 4 }]).length, 0)

const shift = (ids, dir) => order(play(state(), opsDecalage(state(), ids, dir)))
assert.equal(shift([4], -1), '1 2 4 3 5 6 7 8')
assert.equal(shift([4, 5], -1), '1 2 4 5 3 6 7 8')
assert.equal(shift([4, 5], 1), '1 2 3 6 4 5 7 8')
assert.equal(shift([7], -1), '1 7 2 3 4 5 6 8')        // skips over the branch
assert.equal(shift([2], 1), '1 7 2 3 4 5 6 8')         // takes its branch along
assert.equal(shift([3], -1), '1 3 2 4 5 6 7 8')        // comes out above the parent
assert.equal(shift([6], 1), '1 2 3 4 5 6 7 8')         // comes out below the parent
assert.equal(play(state(), opsDecalage(state(), [6], 1)).week[J].find(t => t.id === 6).parentId, null)
assert.equal(opsDecalage(state(), [1], -1).length, 0)    // already at the very top

const indent = (ids, dir) => play(state(), opsIndentation(state(), ids, dir)).week[J]
assert.deepEqual(indent([4, 5], 1).filter(t => t.parentId === 3).map(t => t.id), [4, 5])
assert.deepEqual(indent([4, 5], -1).filter(t => t.parentId === null).map(t => t.id), [1, 2, 4, 5, 7, 8])
console.log('rangement : ok')
