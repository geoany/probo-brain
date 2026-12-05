#!/usr/bin/env node
/**
 * Writes the TLDR of the knowledge notes that have none (see card.js).
 *
 * The card job does it on its own for every note saved from now on; this
 * script is for the notes that were already there. One note at a time, a few
 * seconds each, only API calls: safe to run on the server.
 *
 *   node --env-file=.env scripts/kb-tldr.mjs                 # every savoir/ and outreach/ note without a TLDR
 *   node --env-file=.env scripts/kb-tldr.mjs --redo <path>   # rewrite the TLDR of these notes
 *   node --env-file=.env scripts/kb-tldr.mjs --dry            # say which notes, write nothing
 */
import { listerNotes, lireNote, separerTldr, avecTldr, ecrireNote } from '../server/kb/store.js'
import { genererTldr } from '../server/kb/card.js'
import { indexerNote } from '../server/kb/index.js'

const args = process.argv.slice(2)
const redo = args.includes('--redo')
const dry = args.includes('--dry')
const named = args.filter(a => !a.startsWith('--'))

const knowledge = p => /^(savoir|outreach)\//.test(p) && !p.startsWith('savoir/sources/')
const targets = (named.length ? named : listerNotes().map(n => n.path).filter(knowledge))
  .map(p => lireNote(p)).filter(Boolean)
  .filter(n => redo || !separerTldr(n.body).tldr)
  .filter(n => separerTldr(n.body).reste.trim().length >= 300)

console.log(`${targets.length} note(s) à traiter`)
let ok = 0
for (const n of targets) {
  if (dry) { console.log(`  ${n.path}`); continue }
  const t0 = Date.now()
  const md = await genererTldr(n.title, separerTldr(n.body).reste)
  if (!md) { console.log(`ÉCHEC  ${n.path}`); continue }
  const out = ecrireNote(n.path, { title: n.title, body: avecTldr(n.body, md), tags: n.tags })
  indexerNote(out.path)
  ok++
  console.log(`ok     ${n.path} (${md.split(/\s+/).length} mots, ${Math.round((Date.now() - t0) / 1000)} s)`)
}
if (!dry) console.log(`${ok}/${targets.length} TLDR écrits`)
