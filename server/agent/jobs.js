/**
 * The agent's work no longer depends on the user's connection.
 *
 * Before, `POST /api/chat` ran the loop WHILE ANSWERING: the HTTP response
 * carried the stream, and `res.on('close')` cut the turn. Locking the phone,
 * switching apps or closing the tab therefore killed the work in progress, and
 * the answer was never written to the database (it is only saved at the end of
 * the turn, in loop.js). You had to stay in front of the screen waiting, which
 * is exactly the opposite of what you ask an assistant for.
 *
 * Here the turn runs inside the process, for itself. It pushes what it does onto
 * the SSE bus (whether anyone listens or not), and it writes its answer to the
 * database at the end, as before. The browser is now only a spectator: present,
 * it sees the steps live; absent, it finds the written answer again on return.
 *
 * One queue per conversation, one turn at a time: two messages sent back to back
 * leave one after the other, and the second sees what the first did. In parallel
 * they would each reason on a stale agenda.
 *
 * The queue lives in memory, deliberately. Persisting it would require a table,
 * a resume on startup and handling of half-done turns; what it would protect is
 * the case where the service restarts in the seconds following a send.
 * `etatChat` can say that a turn was interrupted, which is enough not to leave a
 * message without an answer in silence.
 */
import { runAgent } from './loop.js'
import { publier } from '../bus.js'

/** conversationId -> { file, enCours, steps, depuis } */
const jobs = new Map()

function stateOf (conversationId) {
  let e = jobs.get(conversationId)
  if (!e) {
    e = { file: [], enCours: null, steps: [], depuis: null }
    jobs.set(conversationId, e)
  }
  return e
}

/**
 * Puts a message in the queue and hands control back right away.
 *
 * The return says where the turn stands, not what the agent will answer: the
 * answer arrives over the bus, or from the database for whoever comes back later.
 */
export function enfiler (conversationId, message) {
  const e = stateOf(conversationId)
  e.file.push(message)
  publier('chat', { conversationId, ev: { type: 'file', taille: e.file.length } })
  // Starts the turn without waiting for it: that is the whole point of the file.
  // The `catch` is a belt, `drainer` already swallows its errors turn by turn.
  if (!e.enCours) drain(conversationId).catch(err => console.error('[chat] drain', err))
  return { enFile: e.file.length, enCours: !!e.enCours }
}

/**
 * What you need to know on arrival (opening the application, returning to the
 * foreground, changing thread): is a turn running for this thread, with which
 * steps already done, and what is waiting behind.
 *
 * This is what replaces the lost stream: a client coming back in the middle of a
 * turn resumes the display where it stands instead of seeing a blank.
 */
export function etatChat (conversationId) {
  const e = jobs.get(conversationId)
  if (!e) return { enCours: null, steps: [], file: [], depuis: null }
  return { enCours: e.enCours, steps: e.steps, file: [...e.file], depuis: e.depuis }
}

/** True if the agent is working somewhere, for the home screen. */
export function filsOccupes () {
  const ids = []
  for (const [id, e] of jobs) if (e.enCours || e.file.length) ids.push(id)
  return ids
}

async function drain (conversationId) {
  const e = stateOf(conversationId)
  while (e.file.length) {
    const message = e.file.shift()
    e.enCours = message
    e.steps = []
    e.depuis = Date.now()
    pushEvent(conversationId, { type: 'start', message })
    try {
      for await (const ev of runAgent({ conversationId, message })) {
        // Tokens do not go out on the bus: they would go to every connected
        // client, several per second, for a display the chat does not do. The
        // steps, on the other hand, are exactly what we watch.
        if (ev.type === 'token') continue
        if (ev.type === 'step') {
          const i = e.steps.findIndex(s => s.id === ev.id)
          if (i < 0) e.steps.push(ev)
          else e.steps[i] = ev
        }
        pushEvent(conversationId, ev)
      }
    } catch (err) {
      console.error('[chat]', err)
      pushEvent(conversationId, { type: 'error', message: String(err?.message || err) })
    } finally {
      e.enCours = null
      e.steps = []
      e.depuis = null
    }
  }
  pushEvent(conversationId, { type: 'libre' })
}

function pushEvent (conversationId, ev) {
  try { publier('chat', { conversationId, ev }) } catch {}
}
