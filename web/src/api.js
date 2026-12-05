/**
 * The access token appears in the URL only on the very first opening
 * (link ?t=...). It is stored at once in local storage and the address bar is
 * cleaned, so that it remains neither in the browser history, nor in
 * synced bookmarks, nor in the server logs.
 */
const KEY = 'agenda.token'

export function bootToken () {
  const url = new URL(location.href)
  const fromUrl = url.searchParams.get('t')
  if (fromUrl) {
    localStorage.setItem(KEY, fromUrl)
    url.searchParams.delete('t')
    history.replaceState(null, '', url.pathname + (url.search || '') + url.hash)
  }
  return localStorage.getItem(KEY) || ''
}

/** This screen's name on the event bus (see kbSaveCarnet). */
export const ECRAN = Math.random().toString(36).slice(2, 10)

export const getToken = () => localStorage.getItem(KEY) || ''
export const setToken = t => localStorage.setItem(KEY, t)

/**
 * A gesture from the user: an id shared by all the write calls it triggers
 * (pasting ten lines = one gesture). The server files everything those calls
 * change under that id, and Ctrl+Z undoes the whole gesture
 * (server/history.js). The label is what the "Annulé : …" message will say.
 */
export const gesteNeuf = label => ({
  id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  label: String(label || '').slice(0, 100)
})

async function req (method, path, body, gesture) {
  const res = await fetch(`/api${path}`, {
    method,
    // The long-lived session travels in a cookie: it is always sent, it is
    // what recognises a device whose local storage has been cleared.
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      ...(gesture ? { 'x-geste': gesture.id, 'x-geste-label': encodeURIComponent(gesture.label || '') } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (res.status === 401) throw new Error('unauthorized')
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText)
  return res.json()
}

/**
 * Writes leave ONE by ONE, in the order the screen made them.
 * Two quick gestures can no longer reach the server out of order, and
 * Ctrl+Z waits for everything that left to arrive before undoing any
 * of it (`ecrituresFinies`).
 */
let writeQueue = Promise.resolve()
function write (method, path, body, gesture) {
  const p = writeQueue.then(() => req(method, path, body, gesture))
  writeQueue = p.catch(() => {})
  return p
}
export const ecrituresFinies = () => writeQueue

export const api = {
  bootstrap: day => req('GET', `/bootstrap${day ? `?day=${day}` : ''}`),
  week: monday => req('GET', `/week/${monday}`),
  day: d => req('GET', `/day/${d}`),
  create: (payload, g) => write('POST', '/tasks', payload, g),
  update: (id, patch, g) => write('PATCH', `/tasks/${id}`, patch, g),
  remove: (id, g) => write('DELETE', `/tasks/${id}`, undefined, g),
  move: (id, day, parentId, g) => write('POST', `/tasks/${id}/move`, { day, parentId }, g),
  reorder: (id, opts, g) => write('POST', `/tasks/${id}/reorder`, opts, g),
  number: (ids, start, g) => write('POST', '/tasks/number', { ids, start }, g),
  reviewPreview: day => req('GET', `/review/preview${day ? `?day=${day}` : ''}`),
  review: day => req('POST', '/review', { day }),
  reviews: () => req('GET', '/reviews'),
  undoReview: id => req('POST', `/review/${id}/undo`, {}),
  journal: () => req('GET', '/journal'),

  // The knowledge base, a separate brick: its routes never touch tasks.
  kbTree: () => req('GET', '/kb/tree'),
  kbNote: path => req('GET', `/kb/note?path=${encodeURIComponent(path)}`),
  kbSaveNote: (path, { title, content, tags }, g) => write('PUT', '/kb/note', { path, title, content, tags }, g),
  kbDeleteNote: (path, g) => write('DELETE', `/kb/note?path=${encodeURIComponent(path)}`, undefined, g),
  kbMoveNote: (from, to, g) => write('POST', '/kb/move', { from, to }, g),
  // Sorting by the negative: the pile of notes to judge, and the verdict on one.
  kbSearch: q => req('GET', `/kb/search?q=${encodeURIComponent(q)}`),
  // The notebook: the screen sends a structure, the server writes the markdown.
  // `ECRAN` names this screen, so that it ignores the echo of its own saves.
  kbCarnet: () => req('GET', '/kb/carnet'),
  kbSaveCarnet: note => req('PUT', '/kb/carnet', { ...note, _de: ECRAN }),
  kbDeleteCarnet: path => req('DELETE', `/kb/carnet?path=${encodeURIComponent(path)}&de=${ECRAN}`),
  kbReindex: () => req('POST', '/kb/reindex', {}),

  // The trash: no deletion is final any more.
  trash: () => req('GET', '/trash'),
  restoreTrash: (id, g) => write('POST', `/trash/${id}/restore`, {}, g),

  // Ctrl+Z / Ctrl+Y: a single history, screen gestures and agent turns
  // alike (server/history.js).
  historique: () => req('GET', '/historique'),
  annuler: () => write('POST', '/historique/annuler', {}),
  refaire: () => write('POST', '/historique/refaire', {}),

  // Dictation: the raw recording goes up, the text comes back (server/voice.js).
  vocal: async (blob, type) => {
    const res = await fetch('/api/vocal', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': type, ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
      body: blob
    })
    const d = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(d.error || "La dictée n'a pas pu être transcrite. Réessaie.")
    return d.texte
  },
  conversations: () => req('GET', '/conversations'),
  newConversation: title => req('POST', '/conversations', { title }),
  conversation: id => req('GET', `/conversations/${id}`),
  renameConversation: (id, title) => req('PATCH', `/conversations/${id}`, { title }),
  delConversation: id => req('DELETE', `/conversations/${id}`),
  messages: conversationId => req('GET', `/messages${conversationId ? `?conversationId=${conversationId}` : ''}`),

  // Sending no longer returns the response: it puts the message in the server
  // queue and returns at once. The work is followed through the event stream,
  // and the response ends up in the database even if the application is closed
  // in the meantime.
  chat: (message, { conversationId } = {}) => req('POST', '/chat', { message, conversationId }),
  chatEtat: conversationId => req('GET', `/chat/etat${conversationId ? `?conversationId=${conversationId}` : ''}`),

}

/**
 * A single event stream for the whole application, and several screens that
 * want to listen to it. `App` opens the connection and rebroadcasts here; the
 * chat subscribes to it. Opening a second EventSource from the chat would
 * work, but it would be a second permanent connection for the same bytes.
 */
const subscribers = new Set()
export function sAbonner (fn) {
  subscribers.add(fn)
  return () => subscribers.delete(fn)
}
export function diffuser (type, data) {
  for (const fn of subscribers) { try { fn(type, data) } catch {} }
}

/**
 * The server event stream. It carries what the server decides on its own
 * (`refresh`: some lines moved) AND the agent's current work
 * (`chat`: a step, a finished response, an error), since the turn no longer
 * travels in the response of `POST /api/chat`.
 *
 * Each event also goes to the local subscribers (`sAbonner`): that is
 * how the chat follows a turn without opening its own connection.
 *
 * EventSource carries no header: auth goes through the session cookie,
 * set by the server on every API call. If the cookie is missing (fresh storage),
 * we fall back on `?t=` after two failures, as on the very first opening.
 * Reconnection is native; `reveiller()` in addition forces a reopen on
 * returning to the foreground, because iOS freezes a PWA's connection in the background.
 */
export function ouvrirEvenements (onEvent) {
  let es = null
  let failures = 0
  let closed = false

  const open = (withToken) => {
    if (closed) return
    const url = withToken && getToken() ? `/api/events?t=${getToken()}` : '/api/events'
    es = new EventSource(url)
    es.onopen = () => { failures = 0 }
    es.onerror = () => {
      // A 401 does NOT trigger EventSource's native retry: the connection is
      // "failed", readyState CLOSED, and nothing ever restarts. We therefore
      // reopen ourselves, with the token in the query as a fallback to the cookie,
      // and stop after five attempts so as not to hammer a server in trouble
      // (reveiller() will restart it on returning to the foreground).
      if (es.readyState !== EventSource.CLOSED) return
      failures++
      if (failures > 5) return
      setTimeout(() => { if (!closed && es.readyState === EventSource.CLOSED) open(!!getToken()) }, 1000 * failures)
    }
    for (const type of ['message', 'refresh', 'chat', 'kb']) {
      es.addEventListener(type, e => {
        let data = {}
        try { data = JSON.parse(e.data) } catch {}
        onEvent(type, data)
        diffuser(type, data)
      })
    }
  }

  open(false)
  return {
    reveiller () {
      if (closed || (es && es.readyState !== EventSource.CLOSED)) return
      failures = 0
      open(false)
    },
    fermer () { closed = true; es?.close() }
  }
}
