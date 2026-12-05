# MCP servers

Two stdio servers connect any MCP client (Claude Code, for example) to Probo Brain:

| Server | File | What it gives |
|---|---|---|
| `agenda` | `mcp/agenda.js` | direct read access to the task database, plus `agenda_message`, the gateway to the app's own assistant |
| `kb` | `mcp/kb.js` | the markdown knowledge base, read and write |

The same tools, both servers' sets on one endpoint, are served over HTTP by the app itself for a remote client that cannot launch a local process (Grok, for example): `POST /agents/mcp` (Streamable HTTP, stateless), one token per client, `PB_MCP_TOKEN_<NAME>` in the environment or `~/.env`, re-read on every call. The tools live in `mcp/kb-tools.js` and `mcp/agenda-tools.js`; `mcp/kb.js`, `mcp/agenda.js` and `server/mcp-http.js` only register them, so a fix reaches every door at once.

A third one, the vault, is served over HTTP by the app itself at `POST /coffre-agents/mcp`, with one token per client (`COFFRE_TOKEN_<NAME>`): see "The vault" in [ARCHITECTURE.md](../ARCHITECTURE.md).

```bash
claude mcp add agenda -- node /path/to/probo-brain/mcp/agenda.js
claude mcp add kb -- node /path/to/probo-brain/mcp/kb.js
```

## The gateway to the assistant

`agenda_message` (in `mcp/agenda.js`) passes free text to the app's assistant ("mardi 14h réunion avec Paul") and returns its answer. The MCP client handles no planner logic at all: the assistant sees what exists, files, creates and refuses, exactly as in the app's chat. There is deliberately no direct write tool. The other tools of the server read SQLite directly.

### A thread the app never shows

Every message goes through ONE dedicated thread, "Passerelle MCP", found by its title and created on first use. It carries `kind = 'mcp'`: the interface only lists chat threads (`listConversations` filters on `kind = 'chat'`), so what goes through the gateway appears nowhere in the app. The conversation stays whole in the database, the assistant rereads its history there, and the thread can still be listed with `/api/conversations?kind=mcp`.

### The path of a message

1. `POST /api/chat` on the running service, with `AGENDA_TOKEN` as a Bearer token. The address and the token come from the environment, or from the `.env` file at the root of the repository (`AGENDA_URL`, otherwise `http://HOST:PORT`). It is the same path as the interface: same turn queue (`server/agent/jobs.js`), same loop (`loop.js`), same memory.
2. The `202` comes back at once; the answer only exists at the end of the turn, written to the database as an `assistant` message. The gateway polls `GET /api/messages` every 2 s until it appears (600 s limit).
3. The thread carries its full history: every turn starts from what already went through the gateway, never from the user's current chat thread.

A turn that ends without a written message is a failed turn (`loop.js` saves nothing in that case): the tool says so and points to the server log.

## The knowledge-base server's instructions

The instructions `mcp/kb.js` gives to its clients come from `data/kb-instructions.md` when that file exists, so that each installation can describe its own folders. Otherwise a generic text asks the client to request a reading plan (`kb_route`) before answering on a substantial subject.

## Testing

```bash
node mcp/agenda.js   # waits for JSON-RPC on stdin, as an MCP client would start it

# End to end: send a harmless note on a far-away day, check the answer,
# then ask for its deletion with a second message.
```

The app must be running: without it, the gateway fails over HTTP while the SQLite reads keep working.
