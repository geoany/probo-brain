#!/usr/bin/env node
/**
 * MCP server "agenda": the user's task database, read-only, plus ONE
 * gateway to the application's agent (`agenda_message`).
 *
 * No direct write tool exists in this file, and this is not a configuration
 * flag: the write code simply is not there. An LLM wired in here can look at
 * the week, search, understand why a task is where it is; to CHANGE something,
 * it talks to the in-house agent via `agenda_message`, and the agent decides
 * (check what exists, tidy, refuse). The agenda logic lives in one place,
 * never two.
 *
 * Two transports, deliberately kept apart: the reads talk to the SAME SQLite
 * database as the web application (fast, no port), the gateway goes over HTTP
 * to the live service (`POST /api/chat`, the same path as the interface's
 * chat, so the same turn queue, the same bus, the same memory).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { db, today, weekStart } from '../server/db.js'
import { listDay, listWeek, getTask } from '../server/tasks.js'

const server = new McpServer({ name: 'agenda', version: '1.1.0' }, {
  instructions: "L'agenda (to-do de la semaine) : consulter, chercher, comprendre en lecture directe. Pour toute écriture, un seul chemin : dire ce qu'on veut en langage libre à agenda_message, l'agent de l'application se débrouille."
})

const text = s => ({ content: [{ type: 'text', text: String(s) }] })

const fmt = tasks => tasks.length
  ? tasks.map(t => `${'  '.repeat(t.depth)}[${t.checked ? 'x' : ' '}] #${t.id} ${t.content}${t.optional ? ' (optionnelle)' : ''}${t.note ? ` // ${t.note}` : ''}${t.startAt ? ` (à ${t.startAt})` : ''}`).join('\n')
  : '(rien)'

const formatStamp = ms => {
  const d = new Date(ms)
  return `${today(d)} à ${String(d.getHours()).padStart(2, '0')}h${String(d.getMinutes()).padStart(2, '0')}`
}

/* ----------------------------- the days ---------------------------- */

server.registerTool('list_day', {
  description: "Les tâches d'un jour donné, dans l'ordre de l'arbre. Sans argument, aujourd'hui.",
  inputSchema: { day: z.string().optional().describe('AAAA-MM-JJ') }
}, async ({ day }) => text(`${day || today()}\n${fmt(listDay(day || today()))}`))

server.registerTool('list_week', {
  description: "Les tâches de toute la semaine contenant le jour donné, aujourd'hui par défaut.",
  inputSchema: { day: z.string().optional().describe('AAAA-MM-JJ') }
}, async ({ day }) => {
  const week = listWeek(weekStart(day || today()))
  return text(Object.entries(week).map(([d, ts]) => `## ${d}\n${fmt(ts)}`).join('\n\n'))
})

/* ----------------------------- search ------------------------------ */

server.registerTool('search_tasks', {
  description: "Cherche des tâches par mot, tous jours confondus. Sert à retrouver un identifiant avant task_detail ou why_moved.",
  inputSchema: { query: z.string().describe('mot ou morceau de phrase') }
}, async ({ query }) => {
  const rows = db.prepare('SELECT id, content, day, checked, optional FROM tasks WHERE content LIKE ? ORDER BY day DESC LIMIT 25')
    .all(`%${String(query || '')}%`)
  return text(rows.length
    ? rows.map(r => `#${r.id} ${r.content} (${r.day || 'bac'})${r.optional ? ' (optionnelle)' : ''}${r.checked ? ' [fait]' : ''}`).join('\n')
    : `Rien qui contienne « ${query} »`)
})

server.registerTool('task_detail', {
  description: "Une tâche en détail : son jour, son état, sa note, son créneau, et tout son sous-arbre.",
  inputSchema: { id: z.number().describe('identifiant de la tâche, celui que donne search_tasks') }
}, async ({ id }) => {
  const t = getTask(Number(id))
  if (!t) return text(`Tâche #${id} introuvable`)
  const parent = t.parentId ? getTask(t.parentId) : null
  const head = [
    `#${t.id} ${t.content}`,
    `jour : ${t.day || 'le bac'}${t.startAt ? `, créneau à ${t.startAt}${t.durationMin ? ` (${t.durationMin} min)` : ''}` : ''}`,
    `état : ${t.checked ? 'cochée' : 'à faire'}${t.optional ? ' (optionnelle)' : ''}`,
    parent ? `dans : #${parent.id} ${parent.content}` : '',
    t.note ? `note : ${t.note}` : '',
    t.moveCount ? `${t.moveCount} report(s)${t.movedFrom ? `, venue du ${t.movedFrom}` : ''}` : ''
  ].filter(Boolean).join('\n')
  // The subtree is re-read from the task's day: listDay already returns the tree
  // order with depth, we only keep the line's descendants.
  const currentDay = t.day ? listDay(t.day) : []
  const start = currentDay.findIndex(x => x.id === t.id)
  const subtree = []
  if (start >= 0) {
    // Depth becomes relative to the requested task again, otherwise the subtree
    // arrives shifted by all the depth the line has in its day.
    for (let i = start + 1; i < currentDay.length && currentDay[i].depth > currentDay[start].depth; i++) {
      subtree.push({ ...currentDay[i], depth: currentDay[i].depth - currentDay[start].depth - 1 })
    }
  }
  return text(subtree.length ? `${head}\n\nsous-arbre :\n${fmt(subtree)}` : `${head}\n\n(aucune sous-tâche)`)
})

/* ----------------------------- understand -------------------------- */

server.registerTool('stats', {
  description: "Les compteurs courts de l'agenda : ce qui reste aujourd'hui, ce qui est fait, ce qui est en retard, ce qui dort.",
  inputSchema: {}
}, async () => {
  const currentDay = today()
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const remaining = db.prepare("SELECT COUNT(*) n FROM tasks WHERE day = ? AND checked = 0 AND checkbox = 1").get(currentDay).n
  const done = db.prepare('SELECT COUNT(*) n FROM tasks WHERE checked = 1 AND done_at >= ?').get(midnight.getTime()).n
  const late = db.prepare("SELECT COUNT(*) n FROM tasks WHERE day < ? AND checked = 0 AND checkbox = 1").get(currentDay).n
  const inbox = db.prepare("SELECT COUNT(*) n FROM tasks WHERE day IS NULL AND checked = 0").get().n
  return text([
    `Aujourd'hui (${currentDay}) : ${remaining} tâche(s) restante(s), ${done} faite(s).`,
    `En retard (jours passés, non cochées) : ${late}.`,
    `Dans le bac sans date : ${inbox}.`
  ].join('\n'))
})

server.registerTool('why_moved', {
  description: "Pourquoi une tâche est là où elle est : ses cinq derniers déplacements, qui les a faits et pourquoi.",
  inputSchema: { id: z.number().describe('identifiant de la tâche') }
}, async ({ id }) => {
  const t = getTask(Number(id))
  const rows = db.prepare('SELECT * FROM moves WHERE task_id = ? ORDER BY id DESC LIMIT 5').all(Number(id))
  if (!rows.length) return text(t ? `#${t.id} "${t.content}" n'a jamais bougé depuis sa création.` : `Tâche #${id} introuvable`)
  const WHO = { auto: 'la revue de nuit', user: "l'utilisateur", agent: "l'assistant" }
  const lines = rows.map(m => {
    const move = (m.from_day || 'le bac') === (m.to_day || 'le bac')
      ? `l'a rangée dans « ${m.group_key || 'la racine'} »`
      : `l'a envoyée du ${m.from_day || 'bac'} au ${m.to_day || 'bac'}`
    const why = m.reason ? `, motif : ${m.reason}` : ''
    return `- ${formatStamp(m.created_at)}, ${WHO[m.actor] || m.actor} ${move}${why}.`
  })
  return text(`#${id} "${t ? t.content : rows[0].content}", ses ${rows.length} derniers déplacements :\n${lines.join('\n')}`)
})

/* ------------------- the gateway to the agent ---------------------- */
/*
 * The message leaves by the SAME path as the interface's chat:
 * `POST /api/chat` queues the turn inside the service process (jobs.js) and
 * returns 202 straight away; the response only exists at the end of the turn,
 * written to the database as an `assistant` message. So we watch the database
 * through the API until it appears. We replay NOTHING of the loop here: a
 * second pipeline would reason on a state the service does not know about.
 */

// The service and its token: the environment first, then the .env at the repo
// root (the MCP client does not launch this server with the service's environment).
function projectEnv () {
  try {
    const txt = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8')
    return Object.fromEntries(txt.split('\n').map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean)
      .map(m => [m[1], m[2].trim().replace(/^["']|["']$/g, '')]))
  } catch { return {} }
}
const ENV = projectEnv()
const API = process.env.AGENDA_URL || ENV.AGENDA_URL ||
  `http://${process.env.HOST || ENV.HOST || '127.0.0.1'}:${process.env.PORT || ENV.PORT || 8137}`

function token () {
  return process.env.AGENDA_TOKEN || ENV.AGENDA_TOKEN || null
}

async function api (method, path, payload) {
  const r = await fetch(`${API}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  })
  if (!r.ok) throw new Error(`${method} ${path} -> HTTP ${r.status}`)
  return r.json()
}

/*
 * A single dedicated thread, "Passerelle MCP", found by its title and created
 * on the first pass. One thread per call would clutter the application's
 * discussion list; the user's current thread would mix two contexts. And a
 * stable thread gives the agent the history of what has already gone through
 * here.
 *
 * The thread carries kind = 'mcp': the interface only lists chat threads, so
 * what goes through here does not catch the user's eye in the application. The
 * conversation stays complete in the database (the agent re-reads its history
 * there), it is merely invisible to the picker.
 */
const THREAD_TITLE = 'Passerelle MCP'

async function gatewayThread () {
  const threads = await api('GET', '/conversations?kind=mcp')
  const found = threads.find(c => c.title === THREAD_TITLE)
  if (found) return found
  // The thread may have existed before the kind: we recognize it by its title
  // in the full list (archived included), mark it, and it disappears from the interface.
  try {
    const allThreads = await api('GET', '/conversations?kind=tous')
    const existing = allThreads.find(c => c.title === THREAD_TITLE)
    if (existing) {
      await api('PATCH', `/conversations/${existing.id}/kind`, { kind: 'mcp' })
      return existing
    }
  } catch {}
  return api('POST', '/conversations', { title: THREAD_TITLE, kind: 'mcp' })
}

const pause = ms => new Promise(r => setTimeout(r, ms))

server.registerTool('agenda_message', {
  description: "Dire quelque chose à l'agent de l'agenda, en langage libre (« mardi 14h réunion avec Paul », « annule le rangement de cette nuit »). Il gère seul la logique (il voit l'existant, range, crée, déplace, refuse) et sa réponse revient telle quelle. Un tour peut prendre plusieurs minutes.",
  inputSchema: { message: z.string().describe('le message, tel qu\'on le dicterait dans le chat de l\'application') }
}, async ({ message }) => {
  const cleaned = String(message || '').trim()
  if (!cleaned) return text('Message vide, rien envoyé.')
  const thread = await gatewayThread()
  // The "before" marker: any assistant message beyond this id is the response.
  const before = await api('GET', `/messages?conversationId=${thread.id}`)
  const lastId = before.length ? before[before.length - 1].id : 0
  await api('POST', '/chat', { conversationId: thread.id, message: cleaned })
  // 600 s: never less than 8x the nominal duration of a turn (a reorganization
  // easily takes a minute).
  const LIMIT = 600_000
  const start = Date.now()
  while (Date.now() - start < LIMIT) {
    await pause(2000)
    const messages = await api('GET', `/messages?conversationId=${thread.id}`)
    const reply = messages.find(m => m.id > lastId && m.role === 'assistant')
    if (reply) return text(reply.content)
    // Nothing is running any more and nothing is written: the turn fell into
    // error (loop.js saves no message in that case). The 10 s leave the
    // drain time to start, it is asynchronous behind the 202.
    if (Date.now() - start > 10_000) {
      const state = await api('GET', `/chat/etat?conversationId=${thread.id}`)
      if (!state.enCours && !state.file.length) {
        return text("L'agent a terminé sans écrire de réponse : le tour est probablement tombé en erreur. Regarde les journaux du service (journalctl -u agenda).")
      }
    }
  }
  return text(`Pas de réponse après ${LIMIT / 1000} s. Le tour tourne peut-être encore : la réponse sera dans le fil « ${THREAD_TITLE} » de l'application.`)
})

await server.connect(new StdioServerTransport())
