/**
 * The server-to-front channel: one persistent SSE stream on GET /api/events.
 *
 * This is what lets the agent reach the user WHILE they are using the app,
 * instead of waiting for them to open the chat. EventSource on the front side:
 * auth goes through the session cookie, reconnection is native, and the project
 * already has the whole SSE culture with /api/chat. No WebSocket: a dependency
 * for a bidirectional channel whose front-to-server direction already exists in REST.
 *
 * Events emitted:
 *   message      : a message appeared in a thread outside a chat response
 *   refresh      : rows moved on the server, reload if possible
 */

const clients = new Set()

// One SSE comment every 25 seconds: Cloudflare and traefik cut silent
// connections, and a frozen iOS PWA must detect the cut in order to reopen.
const HEARTBEAT_MS = 25_000
let timer = null

export function brancher (req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no',
    connection: 'keep-alive'
  })
  res.write(': ouvert\n\n')
  clients.add(res)
  // res.on('close'), never req.on('close'): req emits close as soon as its body
  // is read, which would close the stream before the first event.
  res.on('close', () => {
    clients.delete(res)
    if (!clients.size && timer) { clearInterval(timer); timer = null }
  })
  if (!timer) {
    timer = setInterval(() => {
      for (const c of clients) { try { c.write(': ping\n\n') } catch { clients.delete(c) } }
    }, HEARTBEAT_MS)
    timer.unref?.()
  }
}

export function publier (type, payload = {}) {
  if (!clients.size) return 0
  const frame = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`
  let n = 0
  for (const c of clients) {
    try { c.write(frame); n++ } catch { clients.delete(c) }
  }
  return n
}

export function nbClients () { return clients.size }
