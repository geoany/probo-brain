#!/usr/bin/env node
/**
 * MCP server "kb": the user's knowledge base, READ-WRITE.
 *
 * It carries no logic of its own: search, reading, writing and the graph live
 * in server/kb/* and the agent's actions in server/agent/tools-kb.js. This file
 * only exposes them over MCP stdio, exactly as mcp/agenda.js exposes the task
 * database. Duplicating the logic here would let the two paths drift apart at
 * the first fix.
 *
 * Two separate servers on purpose: this one may write into data/kb, the other
 * (mcp/agenda.js) is strictly read-only on the tasks. Permissions are granted
 * per server, never per tool.
 *
 * After every write, reindexer(): the FTS index and the graph are a VIEW of the
 * files, and a stale view returns wrong results on the next call.
 *
 * `kb_route` is the only tool of this server that calls a model (OpenCode Go,
 * see server/kb/router.js): it reads the cards of the whole base and returns a
 * reading plan per subject. Measured on 30 November 2026 over 40 questions
 * (scripts/kb-bench.mjs): the right note first 40 times with the plan, 29 with
 * search alone, for about 5 s. When Go does not answer, the tool falls back on
 * search and SAYS so.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { lireNote, deplacerNote, supprimerNote } from '../server/kb/store.js'
import { reindexer } from '../server/kb/index.js'
import { handlers } from '../server/agent/tools-kb.js'

// The instruction given to MCP clients: data/kb-instructions.md when it exists
// (specific to each installation), otherwise a generic instruction.
const INSTRUCTIONS = (() => {
  try { return readFileSync(fileURLToPath(new URL('../data/kb-instructions.md', import.meta.url)), 'utf8').trim() } catch {}
  return "La base de connaissance : notes markdown, recherche plein texte, graphe [[wiki]]. En début de tâche ou sur un sujet de fond, demander un plan de lecture à kb_route AVANT de répondre."
})()

// The service and its token, for carnet_ajouter: the environment first, then
// the .env at the repo root (same reading as mcp/agenda.js).
function projectEnv () {
  try {
    const txt = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8')
    return Object.fromEntries(txt.split('\n').map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean)
      .map(m => [m[1], m[2].trim().replace(/^["']|["']$/g, '')]))
  } catch { return {} }
}

const server = new McpServer({ name: 'kb', version: '1.0.0' }, {
  instructions: INSTRUCTIONS
})

const text = s => ({ content: [{ type: 'text', text: String(s) }] })

/* ----------------------------- reading ---------------------------- */

server.registerTool('kb_search', {
  description: "Cherche par mots dans la base de connaissance (titres, fiches, intertitres, texte). Renvoie le chemin de chaque note, ce qu'elle affirme et, pour une longue note, la partie la plus proche. Pour un mot précis ; pour une tâche ou une question entière, kb_route.",
  inputSchema: {
    query: z.string().describe('les mots à chercher'),
    folder: z.string().optional().describe("ne chercher que dans ce dossier de premier niveau, par exemple « savoir » ou « projets »"),
    limit: z.number().optional().describe('combien de résultats, 8 par défaut')
  }
}, async (args) => text(handlers.kb_search(args)))

server.registerTool('kb_route', {
  description: "Le plan de lecture : dis ce que tu t'apprêtes à faire (« refaire la page d'accueil puis écrire les textes ») ou pose ta question en entier. Rend, sujet par sujet, les notes à ouvrir dans l'ordre, la partie à lire quand une seule sert, ou un dossier entier. À appeler en début de tâche ou sur une question de fond : il lit les fiches de toute la base, là où kb_search ne compte que des mots. Ensuite, lis avec kb_read et cherche librement avec kb_search. Environ 5 secondes.",
  inputSchema: {
    question: z.string().describe("ce que tu vas faire, ou la question, en langage naturel")
  }
}, async (args) => text(await handlers.kb_route(args)))

server.registerTool('kb_read', {
  description: "Lit une note par son chemin (donné par kb_route, kb_search ou kb_tree). Avec `partie`, ne lit que cette partie d'une longue note : son numéro ou un bout de son titre. Sur un dossier (chemin finissant par /), rend la fiche de chacune de ses notes.",
  inputSchema: {
    path: z.string().describe("le chemin de la note, ou d'un dossier"),
    partie: z.string().optional().describe("le numéro ou un bout du titre de la partie à lire, pour une longue note")
  }
}, async (args) => text(handlers.kb_read(args)))

server.registerTool('kb_tree', {
  description: "L'arborescence de la base : dossiers, nombre de notes, notes du dossier demandé. Quand on ne sait pas où c'est rangé.",
  inputSchema: {
    folder: z.string().optional().describe("un dossier précis, sinon toute l'arborescence"),
    depth: z.number().optional().describe('profondeur affichée, 2 par défaut')
  }
}, async (args) => text(handlers.kb_tree(args)))

server.registerTool('kb_related', {
  description: "Les voisines d'une note dans le graphe : celles qu'elle cite, celles qui la citent, ses sœurs de dossier. Pour rebondir sans repasser par kb_search.",
  inputSchema: {
    path: z.string().describe('le chemin de la note'),
    limit: z.number().optional().describe('combien de voisines par catégorie, 6 par défaut')
  }
}, async (args) => text(handlers.kb_related(args)))

/* ----------------------------- writing ---------------------------- */

server.registerTool('kb_write', {
  description: "Écrit ou réécrit une note. Le chemin décide où elle vit : ranger dans un dossier existant, pas en inventer. Sur un chemin existant, REMPLACE la note : la relire avec kb_read avant de la compléter. Une note de savoir/ ou d'outreach/ est une vérité générale : elle ne parle jamais de l'utilisateur ni de ses business (refusée sinon) ; une note neuve sur un projet est rangée seule dans projets/<nom>/.",
  inputSchema: {
    path: z.string().describe("chemin de la note, par exemple « savoir/negociation.md »"),
    content: z.string().describe('le contenu de la note, en markdown'),
    title: z.string().optional().describe('le titre lisible de la note, avec ses accents'),
    tags: z.array(z.string()).optional().describe('quelques étiquettes, un mot chacune'),
    these: z.string().optional().describe("la fiche : ce que la note affirme, en une phrase (remplie seule si tu l'omets)"),
    sert_a: z.string().optional().describe("la fiche : quand l'ouvrir, en une phrase qui commence par un verbe"),
    contre: z.string().optional().describe('la fiche : le réflexe ordinaire que la note contredit, vide pour une note de faits')
  }
}, async (args) => {
  const out = await handlers.kb_write(args)
  reindexer()
  return text(out)
})

server.registerTool('kb_link', {
  description: "Ajoute un lien [[wiki]] entre deux notes, à la fin de la note de départ. C'est ce qui construit le graphe : une note reliée à rien est invisible.",
  inputSchema: {
    from: z.string().describe('chemin de la note qui reçoit le lien'),
    to: z.string().describe('chemin de la note vers laquelle pointer'),
    why: z.string().optional().describe('une phrase courte qui dit pourquoi les deux se ressemblent')
  }
}, async (args) => {
  const out = handlers.kb_link(args)
  reindexer()
  return text(out)
})

server.registerTool('carnet_ajouter', {
  description: "Ajoute UNE ligne en bas d'une note du carnet de l'utilisateur (carnet/ : courses, idées, contacts, livres à lire), sans réécrire le reste ; crée la note si elle n'existe pas. Pour « ajoute du lait à mes courses », « note l'idée … », « garde le mail de … ». Une ligne par appel. Jamais kb_write sur une note du carnet.",
  inputSchema: {
    note: z.string().describe("le nom de la note, tel que l'utilisateur le dit : « Courses », « Idées de posts »"),
    texte: z.string().describe('la ligne à ajouter, telle quelle'),
    case: z.boolean().optional().describe("vrai pour une case à cocher, faux pour une ligne de texte ; sans valeur, la ligne prend la forme de la note")
  }
}, async (args) => {
  /* Through the running app when it answers, so its screens refresh at once;
     straight to the files otherwise, so the line is never lost. */
  const env = projectEnv()
  const base = process.env.AGENDA_URL || env.AGENDA_URL
  const tok = process.env.AGENDA_TOKEN || env.AGENDA_TOKEN
  if (base && tok) {
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/api/kb/carnet/ajouter`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify(args), signal: AbortSignal.timeout(8000) })
      const d = await res.json()
      if (res.ok) return text(d.message)
      if (res.status === 400) return text(`RIEN AJOUTÉ. ${d.error}.`)
    } catch {}
  }
  const out = handlers.carnet_ajouter(args)
  reindexer()
  return text(out)
})

server.registerTool('kb_move', {
  description: "Déplace ou renomme une note, contenu intact, dossiers manquants créés au passage. Refuse d'écraser une note existante à l'arrivée.",
  inputSchema: {
    from: z.string().describe('le chemin actuel de la note'),
    to: z.string().describe("le nouveau chemin, par exemple « archives/vieux-projet.md »")
  }
}, async ({ from, to }) => {
  const fromPath = String(from || '').trim()
  let n
  try { n = deplacerNote(fromPath, String(to || '').trim()) } catch (e) { return text(`RIEN DÉPLACÉ. ${e.message}`) }
  if (!n) return text(`Aucune note à « ${fromPath} », rien de déplacé.`)
  reindexer()
  return text(`Note « ${n.title} » déplacée vers ${n.path}. Les liens [[wiki]] qui la citent par son titre la suivent, ceux qui citent l'ancien chemin sont cassés : vérifie avec kb_related.`)
})

server.registerTool('kb_delete', {
  description: "Supprime une note définitivement, sans corbeille. La relire avant, et préférer kb_move vers « archives/ » si le contenu peut resservir.",
  inputSchema: { path: z.string().describe('le chemin de la note à supprimer') }
}, async ({ path }) => {
  const notePath = String(path || '').trim()
  let n
  try { n = lireNote(notePath) } catch (e) { return text(`RIEN SUPPRIMÉ. ${e.message}`) }
  if (!n) return text(`Aucune note à « ${notePath} », rien de supprimé.`)
  supprimerNote(n.path)
  reindexer()
  return text(`Note « ${n.title} » (${n.path}) supprimée définitivement.`)
})

await server.connect(new StdioServerTransport())
