#!/usr/bin/env node
/**
 * Bench of the KB search: measures what each path returns on the questions of
 * data/kb-bench.json (example: scripts/kb-bench.example.json).
 *
 *   node scripts/kb-bench.mjs                 engine alone (free, instant)
 *   node --env-file=.env scripts/kb-bench.mjs moteur routeur   with the router (OpenCode Go)
 *   node scripts/kb-bench.mjs --detail        every failed question, with what came out
 *
 * The modes:
 *   moteur   the full-text search as kb_search calls it
 *   routeur  the reading plan as kb_route returns it (reads all the cards)
 *
 * Measured on 30 November 2026 (63 notes, 40 questions):
 *   moteur before (card out of the index, shifted weights)  top1 21  top3 30  recall5 68 %
 *   moteur after                                            top1 29  top3 35  recall5 70 %
 *   old router (30 engine candidates, 4 levels)              top1 38  top3 39  recall5 88 %
 *     (~9 s per question; over all the cards, its answer exceeded the timeout)
 *
 * Three figures per mode: top1 (the first note is expected), top3 (an expected
 * one in the first three), recall5 (share of the expected ones in the first
 * five). The router's journal is diverted to a throwaway file so as not to mix
 * the bench with the real calls.
 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
process.env.KB_ROUTEUR_JOURNAL ||= resolve(tmpdir(), 'kb-banc-router.jsonl')

const { chercher, reindexer } = await import('../server/kb/index.js')
const { handlers } = await import('../server/agent/tools-kb.js')

const args = process.argv.slice(2)
const detail = args.includes('--detail')
const modes = args.filter(a => !a.startsWith('--'))
if (!modes.length) modes.push('moteur')

// The bench is specific to each base: data/kb-bench.json (outside the repo), otherwise the example.
const benchFile = [resolve(here, '../data/kb-bench.json'), resolve(here, 'kb-bench.example.json')].find(f => existsSync(f))
const bench = JSON.parse(readFileSync(benchFile, 'utf8')).questions
reindexer()

/** The paths in the order a reader would open them. */
const ORDER = {
  moteur: async q => chercher(q, { limit: 10 }).map(r => r.path),
  routeur: async q => {
    const plan = await handlers.kb_route({ question: q, brut: true })
    return plan ? plan.ordre : null
  }
}

async function inParallel (items, n, f) {
  const out = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await f(items[k], k) }
  }))
  return out
}

for (const mode of modes) {
  const f = ORDER[mode]
  if (!f) { console.error(`mode inconnu : ${mode}`); process.exit(1) }
  const t0 = Date.now()
  const res = await inParallel(bench, mode === 'moteur' ? 1 : 4, async item => {
    const ordre = await f(item.q)
    if (!ordre) return { item, echec: true, ordre: [] }
    const expected = new Set(item.attendu)
    const top1 = expected.has(ordre[0])
    const top3 = ordre.slice(0, 3).some(p => expected.has(p))
    const rappel5 = ordre.slice(0, 5).filter(p => expected.has(p)).length / Math.min(expected.size, 5)
    return { item, ordre, top1, top3, rappel5 }
  })
  const n = res.length
  const sum = k => res.reduce((s, r) => s + (r[k] ? Number(r[k]) : 0), 0)
  const failures = res.filter(r => r.echec).length
  console.log(`\n${mode.padEnd(8)} top1 ${sum('top1')}/${n}   top3 ${sum('top3')}/${n}   rappel5 ${(100 * sum('rappel5') / n).toFixed(0)} %` +
    (failures ? `   pannes ${failures}` : '') + `   (${((Date.now() - t0) / 1000).toFixed(1)} s)`)
  const plans = res.filter(r => r.item.plan)
  if (plans.length) {
    console.log(`         plans : rappel5 ${(100 * plans.reduce((s, r) => s + (r.rappel5 || 0), 0) / plans.length).toFixed(0)} % sur ${plans.length}`)
  }
  if (detail) {
    for (const r of res) {
      if (r.top1 && r.rappel5 === 1) continue
      console.log(`  ${r.top1 ? '1' : r.top3 ? '3' : '✗'} ${r.item.q.slice(0, 80)}`)
      console.log(`      sorti : ${r.ordre.slice(0, 4).map(p => p.replace(/^savoir\//, '')).join(' | ')}`)
      const missing = r.item.attendu.filter(p => !r.ordre.slice(0, 5).includes(p))
      if (missing.length) console.log(`      manque : ${missing.map(p => p.replace(/^savoir\//, '')).join(' | ')}`)
    }
  }
}
process.exit(0)
