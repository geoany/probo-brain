# Probo Brain: notes for coding agents

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing the server or the agent, and [DESIGN.md](DESIGN.md) before changing anything on screen. A new setting is a row in the settings screen, built from its two blocks: DESIGN.md, "Settings". A private `CLAUDE.local.md`, ignored by git, may describe one particular installation.

## Conventions

- **Languages.** Code, comments and docs are in English. The interface and everything sent to the model (system prompt, tool descriptions, tool results) are in French, **with accents**: a model imitates its prompt and answers without accents if it is fed French without them.
- **Commits.** Small and frequent, one verified gesture per commit, `feat:`, `fix:`, `refactor:`, `docs:`, `chore:`, lower case. Never commit `.env`, `data/` or `CLAUDE.local.md`.
- **No arbitrary limit.** Nothing is capped at a count (14 lines animated, 8 sub-lines, 28 items): the app must behave the same with three items and with three hundred. A cascade of animations is spread over a fixed time, a list is never truncated to look tidy.
- **No new dependency** without a strong reason: most building blocks are hand-written on purpose (see ARCHITECTURE.md).
- **The screen never waits**: a gesture is applied locally first (`web/src/local.js`), then sent. Do not add a reload after a successful write.
- **Every write by the agent goes through a tool** in `server/agent/tools*.js`. Anything removed from the interface must stay reachable as a tool.

## Check before committing

```bash
node scripts/test-tidy.mjs
node scripts/test-night.mjs
node scripts/e2e-gcal.mjs
(cd web && npm run build)
node scripts/e2e-vault.mjs     # after any change to the vault
node scripts/e2e-extension.mjs # after any change to the vault or to extension/
```
