#!/usr/bin/env node
/**
 * The bench for the agenda's models.
 *
 * It replays the REAL system prompt and the REAL tools on a throwaway database
 * (`AGENDA_DB` points into a temporary folder: the user's database is never
 * touched, no tool is executed). It measures the two non-negotiable
 * requirements of a candidate model: knowing how to call the expected tool on a
 * real request, and answering in ACCENTED French.
 *
 * Usage: node scripts/bench-model.mjs [model ...]
 * Without an argument it measures the model in service, the one from `llm.js`.
 *
 * Example: AGENDA_MODEL=claude-sonnet-5-5 node scripts/bench-model.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-agenda-'))
process.env.AGENDA_DB = path.join(tmp, 'bench.db')
process.env.TZ = 'Europe/Paris'

const { systemPrompt } = await import(path.join(ROOT, 'server/agent/prompt.js'))
const { toolSchemas } = await import(path.join(ROOT, 'server/agent/tools.js'))
const { streamChat, MODEL } = await import(path.join(ROOT, 'server/agent/llm.js'))
const { createTask } = await import(path.join(ROOT, 'server/tasks.js'))

/* Two lines in place: the read tools have something to return, and a move has
   a real identifier to aim at. */
const dayKey = new Date().toISOString().slice(0, 10)
createTask({ content: 'appeler le comptable', day: dayKey })
createTask({ content: 'acheter du pain', day: dayKey })

/* What the user really says, and the tool a usable model must call. */
const CASES = [
  { dit: "faut que j'achète des tomates et du pain", attendu: /^add_/ },
  { dit: "qu'est-ce que j'ai aujourd'hui ?", attendu: /^(list_|search_)/ },
  { dit: 'décale la tâche 2 à jeudi', attendu: /^(move_|search_|list_)/ },
  { dit: "j'ai fini la tâche 1", attendu: /^(check|update_)/ },
  { dit: 'range « voir le dentiste » dans la semaine', attendu: /^add_/ }
]

const REPETITIONS = Number(process.env.BENCH_REPETITIONS || 2)
const models = process.argv.slice(2)
if (!models.length) models.push(MODEL)

const report = []
for (const modele of models) {
  let bons = 0
  let total = 0
  let accentues = 0
  let textes = 0
  let erreurs = 0
  const misses = []
  const t0 = Date.now()

  for (let round = 0; round < REPETITIONS; round++) {
    for (const testCase of CASES) {
      total++
      let r
      try {
        r = await streamChat({
          messages: [{ role: 'system', content: systemPrompt() }, { role: 'user', content: testCase.dit }],
          tools: toolSchemas,
          reasoning: 'low'
        })
      } catch (e) {
        erreurs++
        misses.push(`${testCase.dit} -> erreur ${e.message}`)
        continue
      }
      const names = r.toolCalls.map(c => c.name)
      if (names.some(n => testCase.attendu.test(n))) bons++
      else misses.push(`${testCase.dit} -> ${names.join(', ') || `aucun outil (${JSON.stringify(r.content.slice(0, 40))})`}`)
      // A turn with only tool calls has no text to judge: only count the turns
      // where the model actually wrote something.
      if (r.content) {
        textes++
        if (/[éèêàôûçî]/.test(r.content)) accentues++
      }
    }
  }

  for (const r of misses.slice(0, 6)) console.log(`  rate : ${r}`)
  report.push({ modele, bons, total, accentues, textes, erreurs, s: ((Date.now() - t0) / 1000).toFixed(0) })
}

console.log('')
for (const b of report) {
  const accents = b.textes ? `${b.accentues}/${b.textes}` : 'aucun texte a juger'
  console.log(`${b.modele.padEnd(26)} outils attendus ${b.bons}/${b.total}   reponses accentuees ${accents}   erreurs ${b.erreurs}   ${b.s}s`)
}

fs.rmSync(tmp, { recursive: true, force: true })
process.exit(0)
