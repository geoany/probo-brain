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
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { registerKbTools, KB_INSTRUCTIONS } from './kb-tools.js'

const server = new McpServer({ name: 'kb', version: '1.0.0' }, { instructions: KB_INSTRUCTIONS })
registerKbTools(server)

await server.connect(new StdioServerTransport())
