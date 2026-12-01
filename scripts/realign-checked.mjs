/**
 * Realigns ticked tasks onto the day they were really done.
 *
 * Before the carry-over stopped taking the ticked boxes along, a finished task
 * followed its day group day after day: the next day's page opened already full
 * of finished work. This script repairs that past, once. It only touches the
 * ticked lines that carry a completion timestamp (`done_at`) earlier than the
 * day where they are displayed; without a timestamp, we guess nothing and leave
 * them in place.
 *
 *   node scripts/realign-checked.mjs            # shows what would move
 *   node scripts/realign-checked.mjs --appliquer
 */
import { db } from '../server/db.js'
import { getTask, createTask, groupKey, dayGroups } from '../server/tasks.js'

const apply = process.argv.includes('--appliquer')

const rows = db.prepare(`
  SELECT id, day, content, done_at,
         date(done_at / 1000, 'unixepoch', 'localtime') AS vrai
  FROM tasks
  WHERE checked = 1 AND day IS NOT NULL AND done_at IS NOT NULL
    AND day > date(done_at / 1000, 'unixepoch', 'localtime')
  ORDER BY day, id`).all()

if (!rows.length) {
  console.log('Rien a recaler : aucune tache cochee n\'est affichee apres le jour ou elle a ete faite.')
  process.exit(0)
}

for (const l of rows) console.log(`#${l.id} "${l.content.slice(0, 50)}" : ${l.day} -> ${l.vrai}`)
console.log(`\n${rows.length} tache(s) cochee(s) a recaler.`)

if (!apply) {
  console.log('Essai a blanc. Relancer avec --appliquer pour ecrire.')
  process.exit(0)
}

const moveStmt = db.prepare('UPDATE tasks SET day = ? WHERE id = ?')
const attachStmt = db.prepare('UPDATE tasks SET parent_id = ? WHERE id = ?')

/**
 * A line sent back leaves its parent on the day it comes from: with nothing
 * more, the past page becomes a flat list where you no longer know what each
 * ticked box refers to. So we copy the parent's title onto the arrival day,
 * once per title and per day.
 */
const shelters = new Map()
function shelterFor (parentId, onDay) {
  const cacheKey = `${onDay}|${parentId}`
  if (shelters.has(cacheKey)) return shelters.get(cacheKey)
  const parent = getTask(parentId)
  if (!parent) return null
  const existing = dayGroups(onDay).find(g => g.key === groupKey(parent.content))
  const id = existing ? existing.id : createTask({ day: onDay, content: parent.content, note: parent.note, checkbox: parent.checkbox }).id
  shelters.set(cacheKey, id)
  return id
}

db.transaction(() => {
  for (const l of rows) {
    moveStmt.run(l.vrai, l.id)
    const t = getTask(l.id)
    if (!t.parentId) continue
    const parent = getTask(t.parentId)
    if (!parent || parent.day === l.vrai) continue
    const shelter = shelterFor(t.parentId, l.vrai)
    if (shelter) attachStmt.run(shelter, l.id)
  }
})()
console.log(`${rows.length} tache(s) recalee(s)${shelters.size ? `, ${shelters.size} titre(s) rendu(s) a leur journee` : ''}.`)
