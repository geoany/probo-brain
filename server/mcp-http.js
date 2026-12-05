/**
 * Probo Brain over MCP for a REMOTE client (Grok, any agent that cannot launch
 * a local process): POST /agents/mcp, Streamable HTTP, stateless.
 *
 * The same tools as the two stdio servers, registered from the same files
 * (mcp/kb-tools.js, mcp/agenda-tools.js), on one server: a remote client is
 * usually configured with one URL. Nothing is reimplemented here, so a fix to
 * a tool reaches both doors at once.
 *
 * One token per client, PB_MCP_TOKEN_<NOM> in the environment or ~/.env, re-read
 * on every call (a new client = a new line, no restart). Never the app's
 * AGENDA_TOKEN, never a vault token: revoking one client touches nothing else.
 * The vault keeps its own door (/coffre-agents/mcp).
 */
import express from 'express'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { registerKbTools, KB_INSTRUCTIONS } from '../mcp/kb-tools.js'
import { registerAgendaTools, AGENDA_INSTRUCTIONS } from '../mcp/agenda-tools.js'
import { clientDe } from './vault/agents.js'

function buildServer () {
  const s = new McpServer({ name: 'probo-brain', version: '1.0.0' }, {
    instructions: `${KB_INSTRUCTIONS}\n\n${AGENDA_INSTRUCTIONS}`
  })
  registerKbTools(s)
  registerAgendaTools(s)
  return s
}

export const mcpAgents = express.Router()

mcpAgents.use((req, res, next) => {
  const client = clientDe((req.get('authorization') || '').replace(/^Bearer\s+/i, ''), 'PB_MCP_TOKEN_')
  if (!client) return res.status(401).json({ error: 'jeton MCP inconnu' })
  req.client = client
  next()
})

mcpAgents.all('/mcp', async (req, res) => {
  if (req.method !== 'POST') return res.status(405).set('allow', 'POST').json({ error: 'POST seulement (MCP sans état)' })
  const s = buildServer()
  const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on('close', () => { t.close(); s.close() })
  try {
    await s.connect(t)
    await t.handleRequest(req, res, req.body)
  } catch (e) {
    console.error(`mcp (${req.client}) :`, e.message)
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'erreur interne' }, id: null })
  }
})
