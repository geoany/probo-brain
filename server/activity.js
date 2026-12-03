/*
 * What the agents did, for the Journal in the settings. Three sources live
 * here, read where they already are (nothing is copied into a new table):
 *
 * - agenda: the assistant's turns, from the messages. The in-app chat, and the
 *   "Passerelle MCP" thread where outside agents speak through agenda_message.
 *   One entry per answer: what was asked, the tools it called, what it said.
 * - knowledge: the reading plans agents asked the knowledge base for
 *   (kb_route, data/kb/routeur-journal.jsonl).
 * - nuit: the night's tidying (journal, kind 'revue').
 *
 * The vault's journal is served by the vault itself (GET /api/coffre/journal),
 * behind its own session: the screen merges both with the same `fusion`.
 *
 * Paged by date, never truncated: each page says where the next one starts
 * (`suite`), and the screen asks for more as it scrolls.
 */
import { existsSync, readFileSync } from 'node:fs'
import { db } from './db.js'
import { JOURNAL as KB_LOG } from './kb/router.js'

export const PAGE = 40
export const SOURCES = ['agenda', 'knowledge', 'nuit']

/**
 * Merges pages of several sources, each sorted newest first and each holding
 * at most `n` entries older than the cursor (plus every entry sharing the
 * oldest one's time). A full page may have more behind it, so the merge only
 * keeps what is newer than the most recent of those frontiers: past it, a
 * source not yet read could still slip in between. The next page starts there.
 */
export function fusion (pages) {
  const fronts = pages.filter(p => p.suite != null).map(p => p.suite)
  const suite = fronts.length ? Math.max(...fronts) : null
  const items = pages.flatMap(p => p.items)
    .filter(i => suite == null || i.ts >= suite)
    .sort((a, b) => b.ts - a.ts)
  return { items, suite }
}

/** A page of one source: n rows, plus the ones tied with the last. */
function page (rows, n) {
  if (rows.length <= n) return { items: rows, suite: null }
  const last = rows[n - 1].ts
  const items = rows.filter((r, i) => i < n || r.ts === last)
  return { items, suite: items.length < rows.length ? last : null }
}

const safeParse = s => { try { return JSON.parse(s) } catch { return null } }

function agenda (avant, n) {
  // n + 50 rows: enough for the ties `page` keeps, without reading the table.
  const rows = db.prepare(`
    SELECT m.id, m.content, m.steps, m.created_at AS ts, c.kind, c.title,
      (SELECT u.content FROM messages u WHERE u.conversation_id = m.conversation_id AND u.role = 'user' AND u.id < m.id ORDER BY u.id DESC LIMIT 1) AS prompt,
      (SELECT u.created_at FROM messages u WHERE u.conversation_id = m.conversation_id AND u.role = 'user' AND u.id < m.id ORDER BY u.id DESC LIMIT 1) AS asked
    FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.role = 'assistant' AND c.kind IN ('chat', 'mcp') AND m.created_at < ?
    ORDER BY m.created_at DESC, m.id DESC LIMIT ?`).all(avant, n + 50)
  return page(rows.map(r => {
    const steps = (r.steps && safeParse(r.steps)) || []
    return {
      id: `a${r.id}`,
      ts: r.ts,
      source: 'agenda',
      qui: r.kind === 'mcp' ? 'Agent MCP' : 'Assistant',
      titre: r.prompt || r.title,
      texte: r.content,
      duree: r.asked ? r.ts - r.asked : null,
      ok: !steps.some(s => s.status === 'error'),
      // The same shape as the chat's steps: the screen draws them with its Steps.
      steps: steps.map(s => ({ id: s.id, name: s.name, label: s.label || s.name, args: s.args, status: s.status, ms: s.ms }))
    }
  }), n)
}

function nuit (avant, n) {
  // Before 3 December 2026 every review was written twice in a row: the first copy is
  // skipped, the second carries the thread.
  const rows = db.prepare(`SELECT id, summary, detail, created_at AS ts FROM journal j
    WHERE kind = 'revue' AND created_at < ?
      AND NOT EXISTS (SELECT 1 FROM journal k WHERE k.id = j.id + 1 AND k.kind = 'revue' AND k.summary = j.summary)
    ORDER BY created_at DESC, id DESC LIMIT ?`).all(avant, n + 50)
  return page(rows.map(r => {
    const d = safeParse(r.detail) || {}
    const [titre, ...rest] = r.summary.split('\n')
    const count = k => Array.isArray(d[k]) ? d[k].length : 0
    return {
      id: `n${r.id}`,
      ts: r.ts,
      source: 'nuit',
      qui: 'Nuit',
      titre,
      resume: [
        count('fait') && `${count('fait')} cochée${count('fait') > 1 ? 's' : ''}`,
        count('reporte') && `${count('reporte')} repoussée${count('reporte') > 1 ? 's' : ''}`,
        d.undone && 'annulée'
      ].filter(Boolean).join(' · '),
      texte: rest.join('\n'),
      ok: true
    }
  }), n)
}

function knowledge (avant, n) {
  if (!existsSync(KB_LOG)) return { items: [], suite: null }
  const rows = []
  const lines = readFileSync(KB_LOG, 'utf8').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = safeParse(lines[i])
    if (!l || !l.t) continue
    // t is UTC, written as toISOString() without its T and Z.
    const ts = Date.parse(`${l.t.replace(' ', 'T')}Z`)
    if (!(ts < avant)) continue
    rows.push({
      id: `k${i}`,
      ts,
      source: 'knowledge',
      qui: 'Agent MCP',
      titre: l.q || '',
      resume: Array.isArray(l.lire) ? `${l.lire.length} note${l.lire.length > 1 ? 's' : ''} à lire` : 'aucun plan',
      notes: Array.isArray(l.lire) ? l.lire : [],
      ok: Array.isArray(l.lire)
    })
  }
  return page(rows.sort((a, b) => b.ts - a.ts), n)
}

const READERS = { agenda, knowledge, nuit }

/** A page of the journal, all sources or one, older than `avant`. */
export function activite ({ avant = Date.now() + 1, source = '', n = PAGE } = {}) {
  const which = SOURCES.includes(source) ? [source] : SOURCES
  return fusion(which.map(s => READERS[s](avant, n)))
}
