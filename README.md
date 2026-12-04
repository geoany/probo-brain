<p align="center">
  <img src="web/public/icon.svg" width="88" alt="Probo Brain logo, a baby elephant drawn in one line">
</p>

<h1 align="center">Probo Brain</h1>

<p align="center">A self-hosted week planner with a memory, shared by you and your LLMs.</p>

<p align="center">
  <img src="docs/readme-dark.png" width="760" alt="The day view in the dark theme: groups of tasks, a progress bar made of segments, an optional line in a dashed frame">
</p>

---

Probo Brain started as a to-do list for one person's week, and grew into a small second brain: a planner, a markdown knowledge base and a password vault. Your own LLM assistant can use all three, and so can any MCP client such as Claude Code.

It is built around one promise: **unfinished work moves to the right day by itself.** You write a line, check it when it is done, and every night anything left over is carried to tomorrow, without you sorting anything.

The interface is in French for now. The code and the docs are in English.

## What it does

- **Today, Week, To decide.** An outliner made for the keyboard and the thumb: groups, sub-tasks, notes, times, and drag and drop across days. Shortcuts follow Dynalist.
- **The night tidies up.** At 01:00 a deterministic pass moves unchecked lines to the next day. Checked lines stay where they were done, and nothing unchecked is ever left behind on an earlier day. Optional lines ("if I have time") go back to *To decide* instead of piling up. The pass makes no LLM call, and every run can be undone.
- **One Ctrl+Z for everything.** SQLite triggers record every change, whether it comes from you, from the assistant or from a paste of ten lines. Undo and redo work the same way for all of them.
- **An assistant that keeps quiet until asked.** A chat (any OpenAI-compatible model) with tools to add, move, reorganise and schedule tasks. It never interrupts you. You can send a message and close the app, and the answer will be there when you come back.
- **Google Calendar, mirrored.** Your appointments come in through private `.ics` links and show up as ordinary lines that you can check.
- **A knowledge base in plain markdown files.** Full-text search (SQLite FTS5), a reading planner that tells an LLM which notes to open, and index cards that fill themselves.
- **A vault your agents can use without reading it.** Passwords are encrypted in the browser and unlocked with a passkey. Agents call websites through the server with `{{coffre:secret.field}}` references and never see the values.
- **MCP servers** expose the planner, the knowledge base and the vault to Claude Code or any other MCP client.
- **An installable PWA** for phones and desktops.

<p align="center">
  <img src="docs/readme-week.png" width="520" alt="The week view in the light theme">
  <img src="docs/readme-phone.png" width="200" alt="The day view on a phone">
</p>

## Stack

Node 22, Express 5 and `better-sqlite3` on the server; React 19 and Vite on the client. The project has very few dependencies on purpose: the markdown rendering, the drag and drop, the pickers and the outliner are written by hand. The design rules live in [DESIGN.md](DESIGN.md) and the architecture decisions in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

```bash
git clone https://github.com/geoany/probo-brain.git
cd probo-brain
npm install
(cd web && npm install && npm run build)
cp .env.example .env          # then fill in at least AGENDA_TOKEN
node server/index.js          # http://127.0.0.1:8137/?t=<your AGENDA_TOKEN>
```

Open the address once with `?t=<token>`. The server then sets a long-lived session cookie, so you only do it once per device.

To make the night tidy-up run, call it from cron:

```cron
0 1 * * * curl -fsS -X POST -H "Authorization: Bearer $AGENDA_TOKEN" http://127.0.0.1:8137/api/nuit
```

The assistant needs an OpenAI-compatible endpoint: set `AGENDA_LLM_URL`, `AGENDA_MODEL` and the key. All settings are listed in [.env.example](.env.example).

Dictation in the chat is optional: with `MISTRAL_API_KEY` set (and `ffmpeg` installed), a microphone button appears next to the input and the recording is transcribed by Mistral's Voxtral.

## Connect an MCP client

```bash
claude mcp add agenda -- node /path/to/probo-brain/mcp/agenda.js
claude mcp add kb -- node /path/to/probo-brain/mcp/kb.js
```

The vault is served over HTTP at `/coffre-agents/mcp`, with one token per client (`COFFRE_TOKEN_<NAME>`). See [mcp/README.md](mcp/README.md).

## Tests

```bash
node scripts/test-tidy.mjs        # outliner moves and indentation (pure functions)
node scripts/test-night.mjs       # the night tidy-up, on a throwaway database
node scripts/e2e-gcal.mjs         # calendar mirror, end to end, on a throwaway database
node scripts/e2e-vault.mjs        # vault, end to end, in headless Chromium with virtual passkeys
node scripts/kb-bench.mjs         # knowledge-base search quality on your own questions
```

## License

Probo Brain is free software under the [GNU Affero General Public License v3.0](LICENSE). You can use, study, modify and share it. If you run a modified version as a service for other people, you must publish your changes under the same license.

The name **Probo Brain** and the elephant logo are not covered by that license: see [TRADEMARK.md](TRADEMARK.md).
