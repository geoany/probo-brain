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
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { registerAgendaTools, AGENDA_INSTRUCTIONS } from './agenda-tools.js'

const server = new McpServer({ name: 'agenda', version: '1.1.0' }, { instructions: AGENDA_INSTRUCTIONS })
registerAgendaTools(server)

await server.connect(new StdioServerTransport())
