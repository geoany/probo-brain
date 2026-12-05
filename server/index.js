import express from 'express'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { db, today, weekStart, addDays, logJournal, noterSante, pannes } from './db.js'
import {
  listDay, listWeek, listInbox, getTask, createTask, updateTask, deleteTask,
  moveTask, reorderTask, numberTasks, stalest,
  verifierArbre, listTrash, restoreTrash, purgerCorbeille
} from './tasks.js'
import {
  listConversations, getConversation, createConversation, renameConversation,
  archiveConversation, currentConversation, listMessages
} from './agent/conversations.js'
import { MODEL } from './agent/loop.js'
import { enfiler, etatChat } from './agent/jobs.js'
import { avecGeste, annuler as annulerGeste, refaire as refaireGeste, apercu as apercuHistorique } from './history.js'
import { runReview, planReview, lastReviewDay, listReviews, undoReview, dayToReview } from './agent/review.js'
import { nuitComplete } from './agent/night-actions.js'
import { RACCOURCIS } from './agent/tools.js'
import {
  appliquerHoraire, creneauxDuJour, trierJournee, chevauchements, trous,
  prochainCreneau, maintenant
} from './schedule.js'
import { monterFichiers } from './files.js'
import { transcrire, voixActive, PLAFOND_VOCAL } from './voice.js'
import { brancher, publier } from './bus.js'
import { syncGcal, etatGcal, gcalActif } from './gcal.js'
import { demarrerHorloge } from './clock.js'
import { arborescence, listerNotes, lireNote, ecrireNote, supprimerNote, deplacerNote, separerTldr } from './kb/store.js'
import { completerPlusTard } from './kb/card.js'
import { listerCarnet, ecrireCarnet, supprimerCarnet, ajouterLigne, estCarnet } from './kb/carnet.js'
import { voirAussi } from './kb/voir.js'
import { chercher as kbChercher, indexerNote, reconstruire as kbReconstruire, demarrer as kbDemarrer } from './kb/index.js'
import { noterNote, etatNote } from './history.js'
import { coffre, ORIGINES as VAULT_ORIGINS, RP_ID as VAULT_RP_ID } from './vault/human.js'
import { agents as coffreAgents } from './vault/agents.js'
import { extension as coffreExt } from './vault/extension.js'
import { mcpAgents } from './mcp-http.js'

const here = dirname(fileURLToPath(import.meta.url))
const WEB_DIST = resolve(here, '../web/dist')
const PORT = Number(process.env.PORT || 8137)

/* ---------------------------------------------------------------- */
/* Auth: a single token, a single carrier                            */
/* ---------------------------------------------------------------- */
/* The token arrives ONCE in the URL (?t=...), the front stores it in         */
/* localStorage then cleans the address bar. After that each API call         */
/* sends it in a header. It therefore remains neither in the browser's        */
/* history nor in the server logs beyond the first opening.                   */

const TOKEN = process.env.AGENDA_TOKEN
if (!TOKEN) {
  console.error('AGENDA_TOKEN manquant. Ajoute-le au .env du projet puis relance.')
  process.exit(1)
}

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '2mb' }))

/* WebAuthn Related Origin Requests: the passkey host (VAULT_RP_ID) declares the
   other origins allowed to use its passkeys. Served without auth, on any host:
   it only lists public addresses. */
app.get('/.well-known/webauthn', (req, res) => {
  const origins = VAULT_ORIGINS.filter(o => o !== `https://${VAULT_RP_ID}`)
  if (!origins.length) return res.status(404).end()
  res.json({ origins })
})

/* The public address (PB_PUBLIC_ORIGIN). A page opened on any other name (an
   old domain, a bookmark, an installed app) is sent there. A device already
   signed in arrives signed in: its session travels as the `?t=` of the
   invitation link, which the front stores and removes from the address bar.
   Only page loads move: the API, the agents' door, the passkey file and the
   static files keep answering on every name, so an old tab, a remote agent
   and the passkeys bound to the old name keep working. */
const PUBLIC_ORIGIN = (process.env.PB_PUBLIC_ORIGIN || '').replace(/\/+$/, '')
const PUBLIC_HOST = PUBLIC_ORIGIN ? new URL(PUBLIC_ORIGIN).host : ''
app.use((req, res, next) => {
  if (!PUBLIC_HOST || req.method !== 'GET') return next()
  const host = req.get('host') || ''
  if (host === PUBLIC_HOST || /^(localhost|\[?[\d.:]+\]?)(:\d+)?$/.test(host)) return next()
  if (/^\/(api|coffre-agents|coffre-ext|\.well-known|health)(\/|$)/.test(req.path) || /\.[a-z0-9]+$/i.test(req.path)) return next()
  const url = new URL(req.originalUrl, PUBLIC_ORIGIN)
  if (readCookie(req, COOKIE) === TOKEN && !url.searchParams.has('t')) url.searchParams.set('t', TOKEN)
  // Never cached: the address may carry the session.
  res.set('cache-control', 'no-store').redirect(302, url.href)
})

/* Ten years. The laptop can sleep for a month without the session falling: a   */
/* cookie set by the server (and not by JavaScript) survives the browsers'      */
/* automatic purges, unlike local storage alone.                                */
const COOKIE = 'agenda_session'
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 10

function readCookie (req, name) {
  const raw = req.get('cookie') || ''
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return null
}

function setSessionCookie (res) {
  res.append('set-cookie',
    `${COOKIE}=${encodeURIComponent(TOKEN)}; Max-Age=${COOKIE_MAX_AGE}; Path=/; HttpOnly; Secure; SameSite=Lax`)
}

function auth (req, res, next) {
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '')
  const given = bearer || req.get('x-todo-token') || req.query.t || readCookie(req, COOKIE)
  if (given !== TOKEN) return res.status(401).json({ error: 'unauthorized' })
  // Each valid call pushes the deadline back: as long as the device is used from
  // time to time, it never asks for the token again.
  setSessionCookie(res)
  next()
}

const api = express.Router()
api.use(auth)
/* Each route goes through `wrap`. A write call coming from the screen carries
   the `x-geste` header (one identifier per gesture of the user, shared by all the
   calls of the same gesture): everything it writes then enters the history, and
   a Ctrl+Z undoes it as one block. See server/history.js. */
const wrap = fn => (req, res) => {
  try {
    const id = req.get('x-geste')
    const label = (() => { try { return decodeURIComponent(req.get('x-geste-label') || '') } catch { return '' } })()
    avecGeste({ id, label, auteur: 'user' }, () => fn(req, res))
  } catch (e) { console.error(e); res.status(500).json({ error: String(e.message || e) }) }
}

/* ------------------------------ events ---------------------------- */

/* The persistent SSE stream. The agent no longer uses it to take the floor: it
 * only carries `refresh`, when the database changed without the screen knowing
 * (a calendar sync, a gesture of the night). EventSource cannot set
 * headers, the auth goes through the session cookie (or ?t= as a fallback). */
api.get('/events', (req, res) => brancher(req, res))

/* ------------------------------ read ------------------------------ */

/**
 * The days sent to the screen: the viewed week AND the current week.
 *
 * The screen only knew the shown week. Switching to the next week
 * therefore emptied "today": the current day, its counter in the side
 * bar and the day's column no longer corresponded to anything, and came back
 * on the next reload. The current week now always travels with
 * the other; today is therefore always up to date, whatever the week
 * being viewed.
 */
const seenDays = weekMonday => ({ ...listWeek(weekStart(today())), ...listWeek(weekMonday) })

api.get('/bootstrap', wrap((req, res) => {
  const d = req.query.day || today()
  const weekMonday = weekStart(d)
  const conv = currentConversation()
  res.json({
    today: today(),
    weekStart: weekMonday,
    days: Array.from({ length: 7 }, (_, i) => addDays(weekMonday, i)),
    week: seenDays(weekMonday),
    inbox: listInbox(),
    conversations: listConversations(),
    conversationId: conv.id,
    messages: listMessages(conv.id),
    model: MODEL,
    // Dictation is offered only when a transcription key is configured.
    voix: voixActive(),
    shortcuts: RACCOURCIS,
    // What is wrong: the night that failed, the retired model. The screen lights
    // a badge in the header when this list is not empty.
    pannes: pannes(),
    reviewDone: lastReviewDay() === dayToReview(),
    reviews: listReviews(15),
    stale: stalest(5)
  })
}))

api.get('/day/:day', wrap((req, res) => res.json({ day: req.params.day, tasks: listDay(req.params.day) })))
api.get('/week/:monday', wrap((req, res) => res.json({ weekStart: req.params.monday, today: today(), week: seenDays(req.params.monday) })))

/**
 * The day seen as a schedule: the sorted slots, what
 * overlaps, the gaps, and the next slot. Everything is computed in SQL and in
 * code: a figure coming out of here cannot be invented.
 */
api.get('/agenda/:day', wrap((req, res) => {
  const c = creneauxDuJour(req.params.day)
  res.json({
    day: req.params.day,
    creneaux: trierJournee(c),
    chevauchements: chevauchements(c).map(([a, b]) => [a.id, b.id]),
    trous: trous(c),
    prochain: prochainCreneau(c, { a: req.query.a || maintenant() })
  })
}))

/* ------------------------------ write ----------------------------- */

api.post('/tasks', wrap((req, res) => {
  const t = createTask(req.body || {})
  res.json(t)
}))
/**
 * Modifying a row: text, note, checkbox, time.
 */
api.patch('/tasks/:id', wrap((req, res) => {
  const id = Number(req.params.id)
  const patch = req.body || {}
  // Setting or removing a time from the grid. `updateTask` has a closed list
  // of fields that does not know the two time columns, and `startAt: null` must
  // be able to REMOVE the time: it is the same gesture as taking a block off the grid,
  // it does not deserve a second route.
  if (patch.startAt !== undefined || patch.durationMin !== undefined) {
    appliquerHoraire(id, { at: patch.startAt, duration: patch.durationMin })
  }
  const t = updateTask(id, patch)
  if (!t) return res.status(404).json({ error: 'not found' })
  res.json(t)
}))
// A manual deletion also goes to the trash: the front's Ctrl+Z only
// covers the current session, and closing the tab after a slip
// left the row lost for good.
api.delete('/tasks/:id', wrap((req, res) => {
  const id = Number(req.params.id)
  const n = deleteTask(id, { actor: 'user', reason: "supprimée depuis l'écran" })
  res.json({ ok: true, corbeille: n })
}))
api.get('/trash', wrap((req, res) => res.json(listTrash({ limit: Number(req.query.limit) || 20 }))))
api.post('/trash/:id/restore', wrap((req, res) => res.json(restoreTrash(Number(req.params.id)))))
api.post('/tasks/:id/move', wrap((req, res) => {
  const { day, parentId } = req.body || {}
  const previous = getTask(Number(req.params.id))
  const t = moveTask(Number(req.params.id), day, parentId === undefined ? {} : { parentId })
  if (!t) return res.status(404).json({ error: 'not found' })
  res.json(t)
}))

api.get('/journal', wrap((req, res) => {
  res.json(db.prepare('SELECT * FROM journal ORDER BY id DESC LIMIT 100').all())
}))

/* ------------------------- Google calendar ------------------------ */

/* The mirror runs on its own every fifteen minutes (clock.js). These two
   routes serve to force it and to know where it stands: "my appointments this
   afternoon are not there" must have an answer in one call. */
api.get('/gcal', wrap((req, res) => res.json(etatGcal())))
api.post('/gcal/sync', async (req, res) => {
  try {
    const r = await syncGcal({ dryRun: !!req.body?.dryRun })
    if (r.ok && (r.crees || r.majs || r.supprimes)) publier('refresh', { raison: 'gcal' })
    res.json(r)
  } catch (e) { res.status(500).json({ ok: false, raison: e.message }) }
})

/* ------------------------------ arranging ------------------------- */

api.post('/tasks/:id/reorder', wrap((req, res) => {
  const { parentId, afterId, day } = req.body || {}
  const previous = getTask(Number(req.params.id))
  const t = reorderTask(Number(req.params.id), {
    parentId: parentId === undefined || parentId === null ? null : Number(parentId),
    afterId: afterId == null ? null : Number(afterId),
    day
  })
  if (!t) return res.status(404).json({ error: 'not found' })
  res.json(t)
}))

api.post('/tasks/number', wrap((req, res) => {
  const ids = (req.body?.ids || []).map(Number).filter(Boolean)
  res.json(numberTasks(ids, { start: Number(req.body?.start) || 1, strip: !!req.body?.strip }))
}))

/* ------------------------------ undo ------------------------------ */

/* The screen's Ctrl+Z and Ctrl+Y: one single history for the hand's gestures
   and for the agent's turns (server/history.js). The response says what
   was undone and which days moved; the other open screens
   reload through the stream. */
const afterHistory = r => {
  if (!r.ok) return
  publier('refresh', { raison: 'historique' })
  if (r.notes?.length) {
    try { for (const n of r.notes) indexerNote(n) } catch {}
  }
}
api.get('/historique', wrap((req, res) => res.json(apercuHistorique())))
api.post('/historique/annuler', wrap((req, res) => {
  const r = annulerGeste()
  afterHistory(r)
  res.json({ ...r, ...apercuHistorique() })
}))
api.post('/historique/refaire', wrap((req, res) => {
  const r = refaireGeste()
  afterHistory(r)
  res.json({ ...r, ...apercuHistorique() })
}))

/* ------------------------------ review ---------------------------- */

api.get('/review/preview', wrap((req, res) => res.json(planReview({ day: req.query.day || dayToReview() }))))
api.get('/reviews', wrap((req, res) => res.json(listReviews())))
api.post('/review', wrap((req, res) => res.json(runReview({
  day: req.body?.day || dayToReview(), dryRun: !!req.body?.dryRun
}))))
api.post('/review/:id/undo', wrap((req, res) => res.json(undoReview(Number(req.params.id)))))

/* ------------------------------ the night ------------------------- */

/**
 * The full night: arranging. This is what the 01:00 UTC cron
 * calls, and the only place from which the chain triggers.
 *
 * It is not in `wrap`: the response is asynchronous. The cron does not read the
 * body, but we return it anyway so it can be triggered by hand and
 * read what it did.
 */
api.post('/nuit', async (req, res) => {
  try {
    // A night already played today answers { deja: true } without redoing anything:
    // force replays it anyway, for the user's hand or a test.
    const r = await nuitComplete({ day: req.body?.day || null, dryRun: !!req.body?.dryRun, force: !!req.body?.force })
    noterSante('nuit', true)
    res.json(r)
  } catch (e) {
    console.error('nuit :', e.message)
    // A failing night writes into `sante`: the screen lights a badge in
    // the header. Without it, the failure existed only in a log nobody
    // reads (this is exactly what happened on September 26 and 27).
    noterSante('nuit', false, e.message)
    res.status(500).json({ error: String(e.message || e) })
  }
})

/* ------------------------------ discussions ----------------------- */

/* `kind` filters: the interface lists only the chat threads, the machine threads
   (night review, MCP gateway) remain readable here for whoever asks for them
   explicitly. `tous` returns everything, archive included. */
api.get('/conversations', wrap((req, res) => {
  const kind = String(req.query.kind || '')
  if (kind === 'tous') return res.json(db.prepare('SELECT * FROM conversations WHERE archived = 0 ORDER BY modified_at DESC LIMIT 50').all())
  if (kind === 'mcp') {
    return res.json(db.prepare("SELECT * FROM conversations WHERE archived = 0 AND kind = 'mcp' ORDER BY modified_at DESC LIMIT 20").all())
  }
  res.json(listConversations())
}))
api.post('/conversations', wrap((req, res) => res.json(createConversation({ title: req.body?.title, kind: req.body?.kind === 'mcp' ? 'mcp' : 'chat' }))))
api.get('/conversations/:id', wrap((req, res) => {
  const c = getConversation(Number(req.params.id))
  if (!c) return res.status(404).json({ error: 'not found' })
  res.json({ ...c, messages: listMessages(c.id) })
}))
api.patch('/conversations/:id', wrap((req, res) => res.json(renameConversation(Number(req.params.id), String(req.body?.title || '').slice(0, 60)))))
/* The kind change serves to mark a machine thread after the fact: the MCP
   gateway recognizes its existing thread by its title and sets kind = 'mcp' on it,
   which takes it out of the chat list. */
api.patch('/conversations/:id/kind', wrap((req, res) => {
  const kind = req.body?.kind === 'mcp' ? 'mcp' : 'chat'
  const r = db.prepare('UPDATE conversations SET kind = ? WHERE id = ?').run(kind, Number(req.params.id))
  if (!r.changes) return res.status(404).json({ error: 'not found' })
  res.json({ ok: true, kind })
}))
api.delete('/conversations/:id', wrap((req, res) => res.json(archiveConversation(Number(req.params.id)))))

/* ------------------------------ files ----------------------------- */
/* Raw storage of the binaries (data/files), raw body like the dictation. */
monterFichiers(api, express)

/* ------------------------------ knowledge base -------------------- */
/* Separate brick: these routes hit data/kb and data/kb.db, never the
   tasks database. The source of truth remains the markdown files on disk,
   the index is only a reconstructible view. */

api.get('/kb/tree', wrap((req, res) => {
  const notes = listerNotes().map(n => {
    const note = lireNote(n.path)
    // mtime leaves with each note: it is what feeds the "Recents" block
    // of the screen, without a second call.
    return { path: n.path, title: note?.title || '', size: n.size, mtime: n.mtime }
  })
  const arbre = arborescence(notes)
  res.json({ arbre, total: notes.length, dossiers: arbre.dossiers.length })
}))

api.get('/kb/note', wrap((req, res) => {
  const notePath = String(req.query.path || '')
  const n = lireNote(notePath)
  if (!n) return res.status(404).json({ error: 'not found' })
  // What the reading screen shows apart: the TLDR at the top, the "see also"
  // with the reason of each link. The body stays whole for whoever wants the file.
  const { tldr, reste } = separerTldr(n.body)
  res.json({ ...n, tldr, corps: reste, voir: voirAussi(n) })
}))

/* The notebook (server/kb/carnet.js): the screen sends a structure, the
   server writes the markdown. `kb` on the event bus tells the other screens. */
api.get('/kb/carnet', wrap((req, res) => {
  res.json({ notes: listerCarnet() })
}))

api.put('/kb/carnet', wrap((req, res) => {
  const s = ecrireCarnet(req.body || {})
  // `_de` names the screen that saved: it ignores its own echo on the bus.
  publier('kb', { carnet: s.path, de: String(req.body?._de || '') })
  res.json(s)
}))

api.delete('/kb/carnet', wrap((req, res) => {
  const notePath = String(req.query.path || '')
  if (!estCarnet(notePath)) return res.status(400).json({ error: 'pas une note du carnet' })
  const ok = supprimerCarnet(notePath)
  publier('kb', { carnet: notePath, de: String(req.query.de || '') })
  res.json({ ok })
}))

api.post('/kb/carnet/ajouter', wrap((req, res) => {
  const { note, texte, case: box } = req.body || {}
  try {
    const r = ajouterLigne({ note, texte, case: typeof box === 'boolean' ? box : undefined })
    publier('kb', { carnet: r.note.path })
    res.json({ ok: true, message: r.message, note: r.note })
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message })
  }
}))

api.put('/kb/note', wrap((req, res) => {
  const { path, title, content, tags } = req.body || {}
  const previous = etatNote(String(path || ''))
  const n = ecrireNote(String(path || ''), { title, body: String(content ?? ''), tags })
  noterNote(n.path, previous, etatNote(n.path))
  indexerNote(n.path)
  completerPlusTard(n.path)
  res.json(n)
}))

api.delete('/kb/note', wrap((req, res) => {
  const notePath = String(req.query.path || '')
  const previous = etatNote(notePath)
  const ok = supprimerNote(notePath)
  if (ok) noterNote(notePath, previous, null)
  if (ok) indexerNote(notePath)
  res.json({ ok })
}))

api.post('/kb/move', wrap((req, res) => {
  const { from, to } = req.body || {}
  const n = deplacerNote(String(from || ''), String(to || ''))
  if (!n) return res.status(404).json({ error: 'not found' })
  indexerNote(String(from))
  indexerNote(n.path)
  res.json(n)
}))

api.get('/kb/search', wrap((req, res) => {
  res.json({
    q: String(req.query.q || ''),
    resultats: kbChercher(String(req.query.q || ''), {
      limit: Math.min(40, Number(req.query.limit) || 20),
      dossier: req.query.folder || null
    })
  })
}))

api.post('/kb/reindex', wrap((req, res) => {
  const r = kbReconstruire()
  res.json(r)
}))

/* ------------------------------ chat ------------------------------ */

api.get('/messages', wrap((req, res) => res.json(listMessages(Number(req.query.conversationId) || currentConversation().id))))

/**
 * Sending a message: we put it in the queue and hand back control IMMEDIATELY.
 *
 * The turn no longer travels in this HTTP response. It runs in the process
 * (`agent/jobs.js`), pushes its steps onto the shared event stream
 * (`/api/events`, `chat` event) and writes its response to the database at the end. Asking
 * a question then locking your phone therefore works: the response is there
 * when you come back. It is the event stream that carries the live feed, not this call.
 */
api.post('/chat', wrap((req, res) => {
  const message = String(req.body?.message || '').trim()
  if (!message) return res.status(400).json({ error: 'message vide' })
  const conversationId = Number(req.body?.conversationId) || currentConversation().id
  res.status(202).json({ conversationId, ...enfiler(conversationId, message) })
}))

/* Dictation: the raw recording in the body, the text back (server/voice.js).
   Not wrapped in a gesture: it writes nothing. */
api.post('/vocal', express.raw({ type: () => true, limit: PLAFOND_VOCAL }), async (req, res) => {
  try {
    if (!voixActive()) return res.status(404).json({ error: 'dictée non configurée' })
    const texte = await transcrire(req.body, req.get('content-type') || '')
    res.json({ texte })
  } catch (e) {
    console.error('dictee :', e.message)
    res.status(502).json({ error: 'La dictée n’a pas pu être transcrite. Réessaie.' })
  }
})

/** Where the agent stands on this thread: to reread on arrival and on return to the foreground. */
api.get('/chat/etat', wrap((req, res) => {
  const conversationId = Number(req.query.conversationId) || currentConversation().id
  res.json({ conversationId, ...etatChat(conversationId) })
}))

/* The vault: behind the to-do app's token, then its own session opened by
   passkey (server/vault/human.js). */
api.use('/coffre', coffre)

app.use('/api', api)

/* The agents (Claude Code, any other MCP client): their own token, never the app's.
   MCP on /coffre-agents/mcp (server/vault/agents.js). */
app.use('/coffre-agents', coffreAgents)

/* Probo Brain itself (KB and agenda) for a remote MCP client such as Grok: its own
   token per client, PB_MCP_TOKEN_<NOM> (server/mcp-http.js). */
app.use('/agents', mcpAgents)

/* The browser extension: its own device token, paired with a passkey touch and
   the app code; every fill asks for a touch again (server/vault/extension.js). */
app.use('/coffre-ext', coffreExt)

/* ------------------------------ static ---------------------------- */

/**
 * The name of the served bundle, reread on each call.
 *
 * Vite signs each build with a fingerprint in the filename. A tab stays open
 * for days: without this spotting, it keeps running the code from before a fix
 * and the bug looks unfixed. The front compares this value to the script it runs
 * and reloads if it has changed. Reread on each call (not at startup) so that a
 * deployment without restarting the service is seen too.
 */
function currentBuild () {
  try {
    const html = readFileSync(join(WEB_DIST, 'index.html'), 'utf8')
    return html.match(/assets\/[^"']*\.js/)?.[0] || null
  } catch { return null }
}

app.get('/health', (req, res) => res.json({ ok: true, today: today(), build: currentBuild() }))

if (existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST, { index: false, maxAge: '1h' }))
  const indexHtml = () => readFileSync(join(WEB_DIST, 'index.html'), 'utf8')
  // Express 5: no app.get('*'), we fall back on a final middleware.
  app.use((req, res) => {
    if (req.path.startsWith('/api')) return res.status(404).json({ error: 'not found' })
    // A missing file (an icon, a script) is a 404, never the page itself:
    // a browser asking for /favicon.ico must not receive HTML.
    if (/\.[a-z0-9]+$/i.test(req.path)) return res.status(404).end()
    // Opening the invitation link sets the long-lived session right away,
    // before the page even starts: the device is recognized afterwards.
    if (req.query.t === TOKEN) setSessionCookie(res)
    res.type('html').send(indexHtml())
  })
}

// HOST defaults to 127.0.0.1. Behind a reverse proxy running in docker, listen on
// the docker gateway address instead: the proxy reaches it there, the outside does
// not, and the port is never published on the public interface.
const HOST = process.env.HOST || '127.0.0.1'

app.listen(PORT, HOST, () => {
  console.log(`agenda sur http://${HOST}:${PORT}`)
  // The tree invariant runs first of all: a row attached to a parent
  // on another day is the exact state in which the to-do app lost fourteen tasks,
  // and the arranging that follows would lean on it.
  const broken = verifierArbre({ reparer: true })
  if (broken.length) console.log(`arbre : ${broken.length} ligne(s) rattachees au bon jour`)
  const purged = purgerCorbeille()
  if (purged) console.log(`corbeille : ${purged} suppression(s) de plus de 30 jours oubliees`)
  // The knowledge base resynchronizes at startup: its files may have been
  // edited by hand, by an LLM or by a script while the service was asleep,
  // and the index must always start again from what the disk says.
  try { kbDemarrer() } catch (e) { console.error('kb :', e.message) }
  // The internal clock: the Google mirror every fifteen minutes and the light
  // cleanup. The external cron keeps the night.
  try { demarrerHorloge() } catch (e) { console.error('horloge :', e.message) }
  // The calendar right away, without waiting for the first quarter of an hour: a
  // service restart must not leave the day without its appointments.
  if (gcalActif()) {
    syncGcal()
      .then(r => console.log('calendrier Google :', r.ok ? r.resume : `echec, ${r.raison}`))
      .catch(e => console.error('calendrier Google :', e.message))
  }
})
