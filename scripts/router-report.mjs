#!/usr/bin/env node
/**
 * What the router chose, over the requested period.
 *
 *   node scripts/router-report.mjs [days]
 *
 * Why this script exists: the router had throttled ITSELF to three notes for two
 * days, and nothing would have shown it without relaunching a measurement bench
 * by hand. Every call now leaves a line in `data/kb/routeur-journal.jsonl`; this
 * script reads it and returns the real behaviour: how many notes per question,
 * which ones come back, and on which questions it could not choose.
 *
 * It relaunches NO model: it reads what has already happened. That is the
 * difference between measuring and replaying.
 *
 * What to look at when opening it:
 *   - the average number of notes per question: too low (close to 1), the router
 *     throttles itself; too high, it dilutes;
 *   - the notes that come out most: the pillars of the base, and what the router
 *     believes is useful;
 *   - the questions where it returned ZERO notes: the holes in the base, or a
 *     missing candidate;
 *   - the questions where it returned the MAXIMUM: either a broad subject, or a
 *     choice that is too broad.
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const JOURNAL = process.env.KB_ROUTEUR_JOURNAL || resolve(here, '../data/kb/routeur-journal.jsonl')
const days = Number(process.argv[2] || 30)

if (!existsSync(JOURNAL)) {
  console.log(`Pas encore de journal (${JOURNAL}).`)
  console.log("Il se remplit tout seul : chaque kb_route y laisse une ligne.")
  process.exit(0)
}

const since = Date.now() - days * 86400_000
const rows = readFileSync(JOURNAL, 'utf8').split('\n').filter(Boolean)
  .map(l => { try { return JSON.parse(l) } catch { return null } })
  .filter(Boolean)
  .filter(e => new Date(e.t.replace(' ', 'T')).getTime() >= since)

if (!rows.length) {
  console.log(`Rien dans le journal sur les ${days} derniers jours.`)
  process.exit(0)
}

const total = rows.length
const notes = rows.reduce((s, e) => s + (e.n || 0), 0)
const zero = rows.filter(e => !e.n)
const byCount = {}
for (const e of rows) byCount[e.n] = (byCount[e.n] || 0) + 1

/*
 * The distribution by LEVEL, which is the real measurement since the router
 * ranks: how many notes answer directly, how many complete, how many are set
 * aside. Level 1 is the one that decides whether routing is worth anything: an
 * empty level 1 over many calls means the base does not cover the questions put
 * to it.
 *
 * WARNING: we look ONLY at entries in the ranked format. The journal also holds
 * calls from the old format (a flat list, no levels); counting them as "empty
 * level 1" would make the report say the base covers nothing when in fact it is
 * the measurement that is missing. That is exactly the kind of false figure that
 * leads to a bad decision.
 */
const withLevels = rows.filter(e => Array.isArray(e.classes))
const byLevel = [1, 2, 3, 4].map(n => {
  const appels = withLevels.filter(e => (e.classes || []).some(c => c.niveau === n && c.n > 0))
  const notes = withLevels.reduce((s, e) => s + ((e.classes || []).find(c => c.niveau === n)?.n || 0), 0)
  return { niveau: n, appels: appels.length, notes }
})

/* the notes that come out most, and those that come out only once */
const outputs = new Map()
for (const e of rows) for (const p of e.lire || []) outputs.set(p, (outputs.get(p) || 0) + 1)
const ranking = [...outputs.entries()].sort((a, b) => b[1] - a[1])

const nb = n => String(n).padStart(4)
console.log(`=== le routeur sur ${days} jours ===\n`)
console.log(`  appels                : ${total}`)
console.log(`  notes rendues au total: ${notes}`)
console.log(`  moyenne par question  : ${(notes / total).toFixed(1)}`)
console.log(`  candidats (moyenne)   : ${Math.round(rows.reduce((s, e) => s + (e.candidats || 0), 0) / total)}`)
console.log()

console.log('  combien de notes par question')
for (const n of Object.keys(byCount).map(Number).sort((a, b) => a - b)) {
  const bar = '#'.repeat(Math.max(1, Math.round(byCount[n] / total * 40)))
  console.log(`   ${String(n).padStart(2)} note(s) ${nb(byCount[n])} appels  ${bar}`)
}
console.log()

if (withLevels.length) {
  /* The ranking by level: what tells whether the router puts the right note at
     the very top, and what share of the corpus is rightly set aside. */
  console.log(`  ou tombent les notes, par niveau (sur ${withLevels.length} appels classes)`)
  const LABEL = { 1: 'repondent directement', 2: 'completent ou eclairent', 3: 'contexte utile', 4: 'ecartees' }
  const totalLevels = byLevel.reduce((s, n) => s + n.notes, 0) || 1
  for (const n of byLevel) {
    const avg = (n.notes / withLevels.length).toFixed(1)
    const bar = '#'.repeat(Math.max(1, Math.round(n.notes / totalLevels * 30)))
    console.log(`   ${n.niveau}. ${LABEL[n.niveau].padEnd(24)} ${String(n.notes).padStart(4)} notes (${avg}/appel)  ${bar}`)
  }
  const withoutTop1 = withLevels.filter(e => !(e.classes || []).some(c => c.niveau === 1 && c.n > 0)).length
  console.log()
  console.log(`  appels SANS note de niveau 1 : ${withoutTop1}/${withLevels.length}` +
    (withoutTop1 > withLevels.length * 0.2 ? '  <- la base ne couvre pas ces questions, ou les candidats sont mauvais' : ''))
  console.log()
}

if (zero.length) {
  console.log(`  questions SANS aucune note (${zero.length}) : la base n'avait rien, ou les candidats manquaient`)
  zero.slice(0, 12).forEach(e => console.log(`   ${e.t}  ${e.q.slice(0, 68)}`))
  console.log()
}

console.log(`  les notes qui sortent le plus (${ranking.length} differentes au total)`)
ranking.slice(0, 15).forEach(([p, n]) => console.log(`   ${nb(n)} fois  ${p}`))
console.log()

const onlyOnce = ranking.filter(([, n]) => n === 1).length
console.log(`  notes sorties une seule fois : ${onlyOnce}`)
console.log('  (beaucoup de notes vues une fois = le routeur ratisse large ;')
console.log('   peu de notes vues souvent = les memes piliers portent tout)')
