/**
 * The night tidy-up, on a throwaway database.
 *
 * What it proves:
 *  1. unchecked work of the reviewed day goes to tomorrow, even if the user
 *     placed it there by hand a moment ago;
 *  2. unchecked work stranded on ANY earlier day is caught up too;
 *  3. checked lines, fully checked groups and calendar appointments stay;
 *  4. an optional line goes back to "À définir";
 *  5. undoing the review puts every line back on its own day.
 *
 * Run: node scripts/test-night.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'pb-night-'))
process.env.AGENDA_DB = join(tmp, 'test.db')

const { db, addDays } = await import('../server/db.js')
const { createTask, updateTask, moveTask, getTask } = await import('../server/tasks.js')
const { runReview, undoReview } = await import('../server/agent/review.js')

let fails = 0
const ok = (cond, label) => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${label}`); if (!cond) fails++ }

try {
  const reviewed = '2026-03-10'
  const tomorrow = addDays(reviewed, 1)
  const old = addDays(reviewed, -5)

  const plain = createTask({ day: reviewed, content: 'Plain task' })
  const byHand = createTask({ day: addDays(reviewed, 2), content: 'Placed by hand' })
  moveTask(byHand.id, reviewed, { actor: 'user', reason: 'by hand' })
  const done = createTask({ day: reviewed, content: 'Done' })
  updateTask(done.id, { checked: true })
  const group = createTask({ day: reviewed, content: '# Group, all done' })
  const child = createTask({ day: reviewed, parentId: group.id, content: 'Child' })
  updateTask(child.id, { checked: true })
  const opt = createTask({ day: reviewed, content: 'If I have time', optional: true })
  const stranded = createTask({ day: old, content: 'Stranded five days ago' })
  const strandedDone = createTask({ day: old, content: 'Done five days ago' })
  updateTask(strandedDone.id, { checked: true })
  const appointment = createTask({ day: old, content: 'Dentist' })
  db.prepare("UPDATE tasks SET source = 'gcal', external_id = 'gcal:x::1' WHERE id = ?").run(appointment.id)

  console.log('\n1-4. the review')
  const plan = runReview({ day: reviewed })
  ok(getTask(plain.id).day === tomorrow, 'an unchecked line goes to tomorrow')
  ok(getTask(byHand.id).day === tomorrow, 'a line placed by hand goes too: no exception')
  ok(getTask(stranded.id).day === tomorrow, 'a line stranded on an earlier day is caught up')
  ok(getTask(done.id).day === reviewed, 'a checked line stays')
  ok(getTask(group.id).day === reviewed && getTask(child.id).day === reviewed, 'a fully checked group stays')
  ok(getTask(strandedDone.id).day === old, 'a checked line of an earlier day stays')
  ok(getTask(appointment.id).day === old, 'a calendar appointment never moves')
  ok(getTask(opt.id).day === null, 'an optional line goes back to "À définir"')
  ok(/lignes? restée/.test(plan.summary), 'the report says what was caught up')
  ok(db.prepare("SELECT count(*) AS n FROM journal WHERE kind = 'revue'").get().n === 1, 'one review, one journal line')

  console.log('\n5. undo')
  const id = db.prepare("SELECT id FROM journal WHERE kind = 'revue' ORDER BY id DESC LIMIT 1").get().id
  const r = undoReview(id)
  ok(r.ok, 'the review can be undone')
  ok(getTask(plain.id).day === reviewed && getTask(byHand.id).day === reviewed, 'lines of the reviewed day are back')
  ok(getTask(stranded.id).day === old, 'a caught-up line goes back to ITS day, not the reviewed one')
  ok(getTask(opt.id).day === reviewed, 'the optional line is back on its day')
} finally {
  db.close?.()
  rmSync(tmp, { recursive: true, force: true })
}

assert.equal(fails, 0, `${fails} check(s) failed`)
console.log('\nnight: ok')
