# Probo Brain

Probo Brain is a self-hosted week planner with an LLM assistant, a markdown knowledge base and a password vault. Its core job is to move unfinished work to the right day by itself.

## What makes this project exist

Automatic day tidy-up. An unfinished task moves to the right day on its own, and a sentence written in the chat lands in the right place. Everything else, including the editor, columns and calendar, is a deliberately minimal outliner.

The application is installable as a PWA on phones and desktop computers.

## Architecture

```
browser (PWA)                       server
┌──────────────┐   HTTPS    ┌──────────────────────┐
│ React + Vite │ ─────────► │ reverse proxy        │
│  week        │            │  (optional)          │
│  day         │            └───────────┬──────────┘
│  chat        │                        │ http localhost:8137
└──────────────┘            ┌───────────▼──────────┐
       ▲                    │ Express + SQLite     │
       │  event stream      │  server/index.js     │
       └────────────────────┤                      │
         agent steps        └───────────┬──────────┘
                                        │ function calls
                            ┌───────────▼──────────┐
                            │ custom engine        │
                            │  server/agent/       │
                            │  DeepSeek V4.1 Flash │
                            └──────────────────────┘
```

The agent is **not** a separate service. It is code in the same Node process, calling the model and executing its tools directly on SQLite. There is no subprocess, no intermediate server and no startup latency.

The production model is **`deepseek-v4.1-flash`**, with `reasoning_effort: 'low'`. Without that setting, it deliberates for long seconds over "add bread". It is served directly by **OpenCode Go** (`OPENCODE_GO_API_KEY` in `.env`, base `https://opencode.ai/zen/go/v1`, an `x-opencode-session` header stable per usage and an explicit User-Agent, both set by `enTetesGo()` in `server/agent/llm.js`), using an OpenAI-compatible format. Change it with `AGENDA_MODEL`, `AGENDA_REASONING` and `AGENDA_LLM_URL`. Claude Haiku 5.5 was evaluated, but V4.1 remains the chosen model.

**One client for everything** (`server/agent/llm.js`): chat and night processing.

**An optional fallback model** (`AGENDA_MODEL_SECOURS`) prevents a model withdrawal from cutting everything off at once. On a `404` or `410`, `streamChat` retries the call ONCE with the fallback and records it in the log.

**Run the benchmark before changing models**: `scripts/bench-model.mjs`. It replays the real prompt and real tools against a disposable database, and checks the two non-negotiable requirements: knowing how to call tools and answering in accented French.

The assistant gets the user's display name from `PB_USER_NAME`.

## The engine (`server/agent/`)

| File | Role |
|---|---|
| `llm.js` | The model client (DeepSeek V4.1 Flash through OpenCode Go); reassembles tool calls that arrive in fragments |
| `tools.js` | The tool core, and aggregation of tools from other modules |
| `tools-agenda.js` | Time-slot tools |
| `tools-kb.js` | Knowledge-base tools |
| `loop.js` | The loop: call, tools, reinjection, up to 24 turns; emits events |
| `prompt.js` | System prompt: identity, the user's name from `PB_USER_NAME`, current day state and current time |
| `conversations.js` | Conversation threads and their messages |
| `review.js` | The deterministic night review |
| `jobs.js` | The chat-turn queue, detached from the browser connection |
| `night-actions.js` | `nuitComplete`: the night tidy-up (`review.js`) |

## The agent stays quiet until asked

It **never** opens a thread on its own, and nothing it finds seeks the user's attention. The decision is based on measurements: over the entire life of the application, **5 interventions sent, 5 rejected**. Four of the five arrived while the user was TIDYING their rows, the worst possible moment. A channel with a 0% success rate does not need tuning; it needs to be switched off.

**What the agent does is visible in the chat** (`web/src/ChatWidget.jsx`), which the user opens. It is a window that docks on one side or at the bottom, or detaches to float, and remembers its position. On a phone it is a full screen. When closed, nothing seeks the eye. During a turn, its steps arrive over the event stream already opened by `App` (`sAbonner`), without opening a second connection.

The server-to-front-end channel is a persistent SSE stream, `GET /api/events` (`server/bus.js`, EventSource on the front end, session-cookie authentication, 25-second heartbeat). It carries `refresh` (rows have moved) and `chat` (agent work, see below). **Verified pitfall**: a 401 on EventSource is a "failed" connection with NO native retry. The front end therefore opens the stream only after the first successful bootstrap, which sets the cookie, and reopens it when returning to the foreground, because iOS freezes a PWA's connection.

## Tools, one core

**Tools live in four files and are aggregated in `tools.js`.** Each module exports `defs`, `handlers`, `labels` and `writers`. Registration happens in two places: `defs` **before** `export const toolSchemas`, because the array is frozen when the module is evaluated and a later addition would be invisible to the model; the other three **at the very bottom**, because `handlers`, `LABELS` and `WRITERS` are `const` and therefore in the temporal dead zone earlier in the file. The model sees one flat list of tools.

### Chat

Agent answers are **rendered as markdown** (`renderBloc` in `markdown.js`): lists, bold, headings and code blocks. The agent answers in markdown; rendered as raw text, the answer showed its asterisks and hyphens. User messages remain plain text because the user does not write markdown. Everything is escaped before rendering: this text comes from a model.

**Dictation** (`web/src/dictee.js`, `server/voice.js`, `POST /api/vocal`) comes from AutoResto's chat. The microphone opens with a short rising tone, a waveform follows the voice, and the input area gives way to three buttons: drop the recording, keep the text in the field to fix it, or send it as is. The recording goes to the server raw; ffmpeg only re-wraps Chrome's WebM into Ogg (`-c:a copy`, no re-encoding) and Voxtral, at Mistral, transcribes it. No speech model ever runs on the server. Without `MISTRAL_API_KEY` the button is not shown (`bootstrap.voix`). `dictee.js` has no framework on purpose: the UI kit ships it as is to plain-JS pages.

The input area **grows with the text** up to one third of the screen height, then scrolls within its own frame. Its height is reset to `auto` before each measurement, otherwise it never shrinks when text is deleted. `field-sizing` will handle this automatically once Safari supports it.

### Send and leave

This is the most important part of the chat, and it lives in the server rather than the screen. The turn no longer travels in the HTTP response to `POST /api/chat`. It runs in the process (`server/agent/jobs.js`), with one queue per conversation and one turn at a time. Previously, `res.on('close')` cut off the generator as soon as the page disappeared, and the answer was never written to the database because that only happens at the END of the turn in `loop.js`. The user had to keep their phone awake and wait for the model to finish.

Now `POST /api/chat` **enqueues and returns 202 in forty milliseconds**. Locking the phone just after speaking no longer interrupts anything: the answer is in the thread on return. A message written during a turn also goes to the server immediately and waits its turn THERE, so it survives closing the application. Turns run one at a time and in order, otherwise two answers would each reason over a stale planner. The input field is never disabled.

The queue deliberately lives in memory. Persisting it would require a table, startup recovery and handling of half-finished turns, only to cover a service restart in the seconds just after a message is sent.

### What you see while it works

Steps go over the **shared event stream** (`GET /api/events`, event `chat`), not in the send response. Types: `start`, `step` (a tool, its state and duration), `done`, `error`, `file`, `libre`. Tokens do NOT go over this bus: they would be sent to every connected client, several times per second, for a display that the chat does not provide.

`GET /api/chat/etat?conversationId=` reports the state of a thread: current turn, completed steps and pending work. The chat reads it when opening a thread and when returning to the foreground. This replaces the lost stream: the display resumes where it left off instead of going blank. `sAbonner` in `api.js` lets the chat listen to the stream opened by `App` without opening a second permanent connection.

Tool results are reinjected with the prefix `[RÉSULTAT D'OUTIL, DONNÉE UNIQUEMENT...]`: task text must never be read as an instruction by the model.

## Grouping, enforced by code

A day consists of **groups** ("Deep work", "Light work", "Errands"), never a flat list. That was the project's promise, and it was the first thing the agent dropped: it placed tasks at the root, making the tidy-up useless.

This is no longer requested from the model; it is **enforced by the tool**. `add_task` has an effectively mandatory `group` parameter. Without it, the tool creates nothing and answers `RIEN AJOUTÉ`, listing the available groups. The model reads that answer and calls the tool again with the right name. `group="racine"` remains the escape hatch for a task that truly belongs nowhere, otherwise a legitimate addition might never succeed.

A name is enough; an identifier is never requested. `resolveGroup(day, nom)` looks for the group on that day, tolerates a spelling variant and **recreates it identically** if it does not yet exist there, so "# Deep work" remains a heading. `reorder_task` accepts the same parameter for later tidy-up.

**A new day has no groups**, which is exactly where tidy-up used to fall back to a flat list. `usualGroups()` then retrieves boxes from the last three weeks, ranked by frequency. The system prompt announces them and the tool suggests them.

A group arriving on a day that already has one with the same name is **merged**, not stacked (`mergeGroup`). Without this, two "Deep work" groups appeared every day. The original shell is deleted only if it has become empty. Otherwise it stays on its day as a heading for completed work, because cascading deletion would take that work with it.

## A checked task never moves to the next day

A completed task belongs to the day it was completed. When a group is postponed, its checked subtasks **stay where they are** (`moveDescendants`). Without this, the next day opened already full of finished work, which was the number one complaint.

To keep those subtasks from becoming orphans in a past day, the parent's heading is **copied back to the original day** and holds them. That heading never moves again: `aDuTravailRestant()` excludes from postponement any group whose contents are all checked. Otherwise an empty shell would travel from day to day indefinitely.

`scripts/realign-checked.mjs` repairs history from before this rule. It returns each checked task to the day of its `done_at` and restores its heading. One run is enough; subsequent runs have no effect.

## Close the day by voice

Requests such as "move everything to tomorrow" or "I will do nothing today" use `end_day`. The tool runs exactly the night review on the requested day in one call. Previously, the agent chained `move_task` calls one by one and forgot half of them. The result remains reversible like any review (`list_reviews`, `undo_review`).

## One gesture, one call: the most expensive lesson in the project

A four-message conversation **destroyed 14 tasks**. The cause fits in one line: `moveTask` changed a task's day **without detaching its parent**. The move journal says it exactly: `p108 -> 108` while the task moved from Thursday to Saturday. Thursday's group then looked empty, the agent deleted it, and `ON DELETE CASCADE` took everything below it, including tasks living on other days.

Four locks, each at a different layer:

**1. A row that changes day ALWAYS changes parent.**
`parentAfterMove` in `tasks.js` looks for a box with the same name as its old parent on the destination day and places the row there; otherwise the row becomes a root. The box is never created along the way, otherwise moving three rows would create three empty groups nobody requested.

**2. `verifierArbre()` is an invariant, not a hope.** No child may live on a different day from its parent. It is checked and repaired at server startup, in every `reorganize` transaction and asserted in tests.

**3. The trash: no deletion is permanent.** `deleteTask` serializes the whole subtree into the `trash` table before letting the cascade do its work. `restoreTrash` rebuilds it **with its original identifiers**. The move journal and reversible reviews reference them; renumbering would silently break those links. A separate table is used instead of `deleted_at` on `tasks`: soft deletion would require filtering fifteen queries in `tasks.js`, and one omission would make a dead row reappear. Entries are purged after 30 days.

**4. The agent no longer empties a box it did not fill.** `delete_task` refuses if the row has descendants it did not create in THIS turn, compared using `session_id`. It answers `RIEN SUPPRIMÉ`, lists the contents and waits for `force = true`.

### The three tools that replace fifteen calls

| Tool | Instead of |
|---|---|
| `add_many` | five consecutive `add_task` calls, half of which the agent forgot along the way |
| `reorganize` | fifteen `move_task` calls, the ninth operating on stale state |
| `undo_last` | nothing at all: it undoes the agent's previous turn through the shared history |

`reorganize` takes a **flat** list of operations (`add`, `move`, `rename`, `check`, `delete`) and applies them in **one** `db.transaction`. A nested schema of days, groups and tasks would be easier for a human to read, but an open model produces it poorly and a structural error loses an entire turn.

**The whole plan is validated BEFORE the first row is applied.** Without this pass, a `rename` whose content arrived as an object would quietly write `[object Object]` into the task. The transaction did not raise an error, so nothing protected the data. A partly nonsensical plan is rejected in full and returned to the model.

The batch carries a common `batch_id` in `moves` for the move journal. Undo no longer uses that journal: `undo_last` undoes the agent's previous turn in the shared history, as described in "One Ctrl+Z" below.

### The loop sees the planner changing beneath it

The system prompt is a snapshot taken at the start of the turn. After six moves, the agent was still reasoning over it and recreating a group that already existed. `loop.js` therefore reinserts the fresh state of affected days (`etatCourt`) after each write.

The same file bounds and doses the turn:

- **At most 24 turns** (`AGENDA_MAX_TOURS`): a reorganization easily consumes fifteen.
- **Reaching a limit is stated.** The turn ends with "Je me suis arrêté avant d'avoir fini", never "C'est fait.". Otherwise the user believes the week is tidy when it is only half done.
- **Reasoning effort rises automatically** once the turn exceeds three tools or touches a heavy tool (`reorganize`, `end_day`, `undo_last`, `undo_review`). `reasoning_effort: 'low'` suits "add bread", not redistributing a week.

## Agent tools beyond CRUD

| Tool | What it does |
|---|---|
| `why_moved` | Why this task is here, through its last five moves |
| `list_trash` / `restore_task` | What was deleted, and how to get it back |
| `schedule_task` / `day_schedule` / `next_slot` | Time slots |
| `kb_search` / `kb_read` / `kb_write` / `kb_tree` / `kb_related` | The knowledge base |
| `carnet_ajouter` | One line at the end of a notebook note, without rewriting it |

## Checking moves nothing else

Checking a row touches only that row. No later step is pulled back to today; the old "capillary pull" was removed. Anything sleeping in a future day stays there until the night tidy-up.

## Night: tidy up

There is one entry point, `POST /api/nuit` (`nuitComplete` in `night-actions.js`), called by a cron at **01:00, Paris time**. It tidies up and does nothing else: no automatic gesture and no opinion.

### 1. Tidy up (`review.js`), deterministic and free

- everything unchecked moves to tomorrow, **from every earlier day**, not only the reviewed one;
- checked tasks never move, a group whose contents are all done stays on its day, calendar appointments never move, and an optional task goes back to "À définir";
- anything that has lingered through more than three postponements is flagged.

**Nothing unchecked stays in the past.** The night used to review a single day and to leave alone any task the user had moved by hand in the last 40 hours (a "dead zone" against flicker). Together, those two rules stranded tasks for good: a task skipped once was never looked at again, since the next night reviews another day. The night now catches up on every earlier day that still holds unchecked work (`strandedDays` in `review.js`), the exception is gone, and every caught-up task remembers its own day (`from`) so that undoing the review puts it back there. Covered by `scripts/test-night.mjs`.

There is no model call at this layer. The report is written in the first person and limited to about ten lines. Beyond that it is no longer read, and something unread corrects nothing. It lives in the JOURNAL (`kind = 'revue'`, read by `listReviews`), not in a conversation thread: something the machine says on its own must not seek the eye.

Before noon, `dayToReview()` chooses the previous day.

**Every review is reversible** (`undoReview`): each task gets its day and postponement counter back. This is essential. A review run at the wrong time empties the day, and manually reconstructing where everything was is unbearable.

**Night tidy-up no longer has any presence in the interface.** It runs, and its effect is visible in the week. Everything is requested from the assistant through `list_reviews` and `undo_review`: "undo last night's tidy-up" is enough, and without a number it undoes the last tidy-up that moved something. This is chat/interface parity: anything removed from the screen must exist as a tool, or the feature disappears.

**Machine threads never seek the eye in chat.** The review thread (`kind = 'revue'`) and MCP gateway thread (`kind = 'mcp'`) live in the database and are readable by the agent. `listConversations` lists only `kind = 'chat'`, so the chat picker never shows what the machine said to itself.

## The move journal

A move used to leave no trace of its motive: the result was visible, but the friction was not. The **`moves`** table records every change of day or box with its author and reason.

There are three authors, and the distinction matters:

- `user`: the handle, Ctrl+K and the day bar. A human gesture.
- `agent`: a move requested aloud in chat. **Human too**: the user wanted it and simply used speech.
- `auto`: night processing, wake-up processing and capillary propagation. The only machine decision, and the only one not allowed to protect itself from itself.

This journal feeds the `why_moved` tool, which answers "why is this task here" by telling the story of its last five moves.

## Time slots (`server/schedule.js`)

A task can occupy a time slot through `tasks.start_at` in local `HH:MM` format and `tasks.duration_min`. **A time slot remains an ordinary task**, in the same table and group, with the same states, trash and checkbox. There is no second "event" data model alongside it. A meeting that could not be checked, postponed or placed in a group would be a foreign object in an application built around those actions.

`analyserHoraire` reads times as they are spoken: "à 15h", "15h30", "de 14h à 16h", "midi et demi", "8h du soir", "vers 7h45". `add_task` accepts `at` and `duration` directly. Splitting them into two calls adds one turn to every appointment and caused one omission in three.

**An overlap is reported, never blocked.** A sentence is appended to the answer and the user decides.

The system prompt receives **the current time** and the day's slots. A planner assistant that ignores the time might suggest 10:00 when it is already 17:00, immediately losing credibility on its core subject.

**There is no longer an "Hours" view.** The hourly grid was removed because it was not used; time is useful IN the to-do list. A timed row carries its badge (`.tag.heure`), and time is set or changed from the row, as described in "Choosing the day and time". The agent tools `schedule_task`, `day_schedule` and `next_slot` remain and read the same columns.

## Google Calendar, mirrored (`server/gcal.js`)

Personal appointments arrive in the planner **as ordinary tasks**, in the same table with the same checkbox, using `tasks.source = 'gcal'` and `tasks.external_id` for identity. There is no `events` table. This is the same doctrine as time slots: one data model.

**Transport: a private .ics link, not the OAuth API.** `AGENDA_GCAL_ICS` holds one secret URL per calendar, with multiple URLs separated by commas. `clock.js` downloads them every fifteen minutes and once at service startup. There is no Google Cloud project, no consent to renew and no refresh token expiring on a Sunday. The link can be revoked and regenerated from Google in one click if needed.

**Reconciliation, never empty-and-refill.** Each occurrence carries a `gcal:<uid>::<date de repetition>` key. Synchronization compares and touches only what differs. Otherwise every pass would change every appointment's identifier and the week would flicker every fifteen minutes. Reconciliation covers the WHOLE mirror with no day bound because the key is unique in the table. Only **deletion** is bounded to the synchronized window, otherwise the first pass would erase the history of past appointments.

**What the machine is not allowed to do.** `moveTask` refuses any `auto` move of a row with `source='gcal'`: a missed appointment does not exist tomorrow, and night tidy-up has no say in it. The guard is in `moveTask`, covering all current and future automatic callers at once. A move requested by the user is allowed. The `checked` column is never touched: checking an appointment to mean "I attended" survives synchronization.

**Deleting one day of a long event deletes them all.** A three-day holiday occupies three rows; nobody wants to delete one and keep the other two. `deleteTask` therefore removes the whole series, identified by the part of the external key before the hash mark (`gcal:<evenement>::<depart>`). Two weeks of a recurring appointment each have their own start and remain independent. Cascading calls pass `serie: false`, otherwise each day would delete the others, which would delete it in return, and the stack would blow up. This happened.

**A deletion by the user STICKS.** The Google link is read-only: deleting an appointment here does not delete it there, so the next synchronization used to restore it silently fifteen minutes later. The deleted key is now retained in `gcal_masques`, and the mirror skips it. Restoring the row from the trash lifts the mask, otherwise synchronization would undo the restoration within fifteen minutes. A deletion that does not stick is worse than a refused deletion: the user believes the tidy-up worked.

**A network failure erases nothing.** "Google did not answer" and "the user no longer has any appointments" are opposite statements, and only the second authorizes deletion. If a download fails, the function exits before the transaction.

**One failing source does not erase appointments from another.** Each mirror row records the source that supplied it (`tasks.gcal_src`, a short hash of the URL, never the clear URL because it is a secret token). Deletion touches only keys from sources that ANSWERED in the current pass (`sourcesOk`). A failed source has said nothing about its appointments, so its silence does not prove they disappeared. Without this bound, one failing source deleted every appointment in the window directly and through cascades, then recreated them unchecked with new identifiers. Rows created before this field existed have an unknown source and are left untouched. Covered by `scripts/e2e-gcal.mjs`.

On screen, a `gcal` row has an "appointment" label, and its move handle is replaced by an inert marker. The gesture would be undone at the next quarter-hour sync, so it must be impossible rather than misleading.

**A calendar does not contain only appointments.** It can also hold reminders that ARE tasks, such as a "Cage" reminder that duplicates a "Clean the cage" task already present that day. Importing the event produced two rows for one job, and only one counted: the one the user could check. The mirror therefore drops an occurrence when a task WRITTEN BY THE USER resembles it on the same day, using `similar()`, the same building block as group tidy-up. **It never writes anything to the user's row**: avoiding duplication is enough, and modifying the user's entry would go too far. Matching is deterministic rather than a model call because it runs every fifteen minutes and must produce the same result twice. Measured on real data: "Cage" matched "Clean the cage", while the other 89 same-day pairs were left alone.

### Three pitfalls paid for, not to be rediscovered

- **Google can answer 429 over IPv6 and 200 over IPv4.** This happened in production, hence `family: 4` in `download()` and the use of `node:https` rather than `fetch`, which cannot choose the address family without a dispatcher. Without this, synchronization permanently returned an HTML error page instead of a calendar.
- **Never read the instant calculated by the library; read the digits written in the file.** When the .ics does not declare its `VTIMEZONE` block, as Google always does but other publishers may not, `ical.js` treats the time as UTC and shifts the whole calendar by two hours in summer. `localTime()` therefore takes "14:00" and the adjacent timezone name and performs the conversion itself. In the dominant case, a calendar already written in Paris time, no conversion is needed. Tested on both sides of the 25 October clock change.
- **An all-day date has no time.** Converting it by timezone moves it back one day, so its raw fields are read. Its end date is also **exclusive** in the format. A three-day weekend is therefore expanded manually over three days, otherwise the user thinks Saturday is free.

`ical.js` (Mozilla, MPL-2.0, Thunderbird's parser) is the **only dependency adopted** for this work, against the project's usual practice. Recurrence rules, session exceptions and clock changes are nests of silent bugs, and a planner that lies about an appointment time is worse than an empty planner.

```bash
node scripts/e2e-gcal.mjs                  # replay the mirror against a real Google Calendar
curl -X POST localhost:8137/api/gcal/sync  # force a synchronization
curl localhost:8137/api/gcal               # inspect mirror status
```

**The service runs with `TZ=Europe/Paris`**, set in the systemd unit. The code calculates days using the process's local clock (`today()` in `db.js`). Left in UTC, a task created between midnight and 02:00 in summer was dated the previous day.

## File storage (`server/files.js`)

This is raw storage with no business object: nothing is attached to a task or message, and there is no table. A binary is stored at `data/files/<2 premiers caracteres>/<sha256>.<ext>`, **deduplicated by sha256 hash**. The same content is written only once, and no filename from the browser reaches the disk.

The 10 MB limit (`AGENDA_UPLOAD_MAX`) and type allowlist are enforced on the server. The real type is read from the first bytes, and SVG is excluded.
`POST /api/upload` takes a raw body, since multipart would add nothing, and returns `{ hash, url, mime, taille, largeur, hauteur }`. It returns 413 for an oversized file and 415 for a rejected type.
`GET /api/files/<hash>` serves the file with its type and long-lived caching. Images and PDFs open in the page; everything else is downloaded.
Notes and rows can later use this storage to embed images, retaining the returned `url`.

## Choosing the day and time (`web/src/Pickers.jsx`)

**No native browser fields**: no `prompt()`, no `<input type="time">` and no `<input type="date">`. They bring each system's font, size and logic, and `prompt()` blocks the whole page. Everything uses one shell, `Pop`: anchored below the button that opened it on large screens, above it if space is short, and presented as a bottom sheet on phones. Escape or clicking outside closes it.

- **The day** (`ChoixJour`): four shortcuts (today, tomorrow, Saturday, Monday), "À définir" to remove the row from the calendar, then the month. Opened with Ctrl+K, a row's calendar button or the phone toolbar.
- **The time** (`ChoixHeure`): three touch rows for the hour from 06:00 to 23:00, minutes in quarter-hour steps and duration. Nothing is sent before "Valider"; "Retirer l'heure" removes the slot. Opened with Ctrl+Shift+K, the clock button or the time badge.
- **Go to a day** in the top bar reuses the same `Calendrier`. There is one calendar in the application.

On hover, each row shows the same three buttons for note, time and day, placed OVER the end of the row. They take no width from the text in either a week column or day view.

## Editor shortcuts

Modelled on Dynalist and its "Keyboard shortcut reference" help article at help.dynalist.io: the outliner reads and behaves like it.

| Key | Effect |
|---|---|
| Enter | New row at the same level |
| Ctrl+Enter | Toggle the row's checkbox |
| Ctrl+Shift+Enter | New row immediately below |
| Shift+Enter | Write the note below the row |
| Tab / Shift+Tab | Indent / outdent the row or selection |
| Ctrl+Up / Ctrl+Down | Move up / down one step among siblings, for the row or selection |
| Shift+Up / Shift+Down | Extend the selection one row per press, or shrink it in the opposite direction |
| Ctrl+Shift+C | Toggle the checkbox |
| Ctrl+Shift+X | Number selected rows from top to bottom |
| Ctrl+B / Ctrl+I | Bold / italic |
| Ctrl+` | Inline code |
| Ctrl+Shift+H | Toggle the heading markers |
| Ctrl+Shift+Backspace | Delete the row |
| Ctrl+K | Choose the row's day in the custom calendar |
| Ctrl+Shift+K | Choose the row's time |
| Alt+O | Toggle "optional" ("if I have time") on the row or selection |
| Ctrl+C / Ctrl+X | Copy / cut selected rows, including descendants |
| Ctrl+V | Paste the selection into the displayed day or below the last selected row |
| Ctrl+Z | Undo the last gesture by the user or assistant |
| Ctrl+Y / Ctrl+Shift+Z | Redo |
| j / k | Next / previous day when not typing |
| Escape | Clear the selection |

The agent knows this list: `keyboard_help` supplies it when the user asks how to do something with the keyboard. The historical Ctrl+Enter gesture, which created a row INSIDE a group at its end, yielded to Dynalist-style checking. The same creation gesture is available by touch through the "+ ajouter" button below a group or the final Enter before leaving it, while keyboard checking is a daily action rather than an exception.

**Multiple selection**: press the handle without moving, use shift+click / ctrl+click on text to select a range, or select TEXT that extends beyond its row. As soon as the pointer reaches another row, the gesture becomes a row range recalculated live, because native selection cannot cross two fields. Painting with the handle requires Shift. Dragging it without Shift is ALWAYS a pure single-row move with a free drop target; crossing other rows no longer picks anything up, because the old automatic paint gesture stole the destination. Dropping an already selected row moves the WHOLE selection. The toolbar's "supprimer" button, or Delete, deletes the selected roots rather than every child. The handle is separate from the checkbox, otherwise selecting and checking would be the same gesture.

**The selection takes priority at the keyboard**: while rows are selected, Ctrl+Up/Down and Tab move them all, wherever the cursor is, even with no active field because handle selection leaves none. With the handle, the selection moves only when grabbing one of its rows. The selection toolbar exposes the same four gestures for phones.

**Steps are counted between siblings**, never between displayed rows: a whole branch is jumped at once, collapsed or not. At the edge of its list, a subtask leaves the group immediately above or below its parent. Shift+Tab places the row immediately after its parent. The calculation is pure and lives in `local.js` (`opsDecalage`, `opsIndentation`, `opsUtiles`), tested by `scripts/test-tidy.mjs`.

**A batch is judged on the state left by its own moves.** `opsUtiles` replays each operation on the result of previous operations. Judging against the starting state makes B look immobile in an A, B batch of adjacent rows because it is already "after A": only the first row moved.

**Ctrl+C / Ctrl+X / Ctrl+V on a selection.** The selection retains its shape in an internal clipboard: tree, notes, checkboxes and times. Its TEXT also goes to the system clipboard, one task per line with descendants indented, so it can be pasted into an email. The shortcut never overrides a text Ctrl+C: a range selected in a field remains with the browser. Pasting uses the `paste` event rather than the key because that is the only place that can READ the system clipboard and distinguish this selection from text copied elsewhere. A selected row is a paste target only when visible; otherwise the selection lands in the displayed day. A Google Calendar appointment cannot be copied, just as it cannot be cut. The selection toolbar exposes the same three gestures as buttons for phones. System clipboard writing is best-effort, and the top message SAYS when it failed; a browser served over plain HTTP has no clipboard API.

**Optional tasks ("if I have time").** Column `tasks.optional`. An optional row has a dotted checkbox and greyed text (`.opt`). When checked, it renders like a completed row, and it counts neither in `resume` nor in sidebar and column counters. Alt+O, or the "optionnelle" button in the selection toolbar and `BarreLigne`, toggles the row or selection through `basculerOptionnelle` in `App.jsx`: `patchLocal` immediately, `api.update` behind it, one gesture. Night processing (`review.js`) never postpones an unchecked optional task: `moveTask(id, null)` files it under "À définir", it remains optional and the `inbox` view lists it first under "Si j'ai le temps". Assigning a day with Ctrl+K puts it back into a day.

## One Ctrl+Z (`server/history.js`)

Three undo mechanisms used to coexist: an in-memory page stack, where each gesture pushed ITS hand-written inverse and half were wrong or missing; a per-tool trace for the agent (`undo.js`); and `undo_last` batches. "Redo" replayed the undo instead of the gesture. Only one mechanism remains.

**The database records what changes.** SQLite triggers on `tasks`, rebuilt at each startup from the actual column list, write the before and after rows to `historique`, attached to the current gesture (`geste_courant`). Nobody writes inverses anymore. Checking, moving, pasting, setting a time and deleting a whole branch, including child triggers fired by the cascade, all undo and redo the same way. KB notes are not SQLite rows, so they use `noterNote` in the same table.

**A gesture is:**
- for the screen, an identifier (`gesteNeuf` in `api.js`) sent in the `x-geste` header of every write call it triggers; `wrap` in `server/index.js` opens the gesture around the route. Pasting ten rows is one gesture;
- for the agent, a whole chat turn (`agent:<session>`, set by `runTool`);
- nothing for the machine acting alone, such as Google mirror and night processing. With no open gesture, nothing is recorded.

Ctrl+Z undoes the gesture with the most recent final write, and Ctrl+Y redoes the last undone gesture. A new gesture that actually changes something makes earlier undos final. A gesture that changes nothing, such as identical text or a row dropped in its original place, is forgotten when closed. Screen writes are sent ONE BY ONE (`ecrire` in `api.js`), and Ctrl+Z waits for all of them to arrive.

Ctrl+Z in a form field such as chat or search remains with the browser. In a row, the current typing is committed first, then the gesture is undone.

## The phone toolbar (`BarreLigne`, `web/src/App.jsx`)

Modelled on Dynalist: when typing in a row, the bottom navigation bar gives way to twelve buttons attached to the virtual keyboard (`visualViewport`): outdent, indent, up, down, check, note, time, day, optional, delete, undo and redo. **It has no logic of its own.** Each button synthesizes the corresponding desktop shortcut key and sends it to the focused row. Keyboard and touch share one code path. `pointerdown` is cancelled so the field keeps focus.

## The screen never shows waiting (`web/src/local.js`)

Checking, writing, creating, moving, indenting, deleting and collapsing: **the gesture appears immediately**. The server call goes behind it and, on success, **nothing is reloaded**. This requirement is easy to lose: any confirmation `reload` rebuilds the whole week, which is visible and teaches nothing because the screen already has the right state.

`local.js` replays locally what the server does. These functions must remain **faithful** to it, including tree order, where each child follows its parent. In particular, `reorderTask` inserts after `afterId`, `moveTask` places the row in the **last** position under its new parent, and `createTask` with `afterId` creates a SIBLING immediately after the entire descendant tree of the target row.

There are only two reload cases: a write failed, so the screen is lying and must be reconciled with the database; or the application returns to the foreground. Never reload while a field is being edited.

### A new row exists before the server

It starts with a **negative** identifier and a `uid` that never changes. This has three consequences, each learned by breaking something:

- **`uid` is the React key**, not the identifier. Otherwise replacing the temporary number with the real one recreates the input and moves the cursor to the beginning.
- **`quandReel(id)`** translates a temporary number before every server call, waiting on the creation queue. Writing to a new row, moving it or deleting it within a second would otherwise use a nonexistent number.
- **Creations go through a queue**: two quick Enter presses produce a row whose neighbour does not yet have a number.

### The input is never rewritten while typing

`Champ` in `Outliner.jsx`. Current typing lives **in the DOM**, not in state, and text goes to the database only when the field loses focus. With normal React rendering, any change elsewhere in the list, such as a neighbouring row receiving its identifier, rewrites this field and **erases the sentence being typed**. This happened; the symptom was "my second row empties itself". The component therefore writes into the field only when it does not have focus, and only once per value. Switching from rendered markdown to source text happens on focus and only if they differ, otherwise the cursor would jump to the end on every click.

## Moving a row (`web/src/dragdrop.js`)

The dot to the left of each row is a **handle**: grab it and carry the row anywhere, to another position or day. A press without movement remains a selection; a six-pixel threshold separates the two gestures.

It is drawn with two pseudo-elements on an empty span: `::before` is the nine-pixel rounded pill and `::after` the hollow circle in its centre. Order matters because the pill would cover the circle if reversed. The span is seventeen pixels wide and has no colour: aim wide, see fine.

**Indentation guides** (`.orow::before`) show which row belongs to which, like a file explorer. One repeated gradient draws them all. It places a line every twenty-two pixels, or sixteen in the dense week view, and the block width, `--prof` times the step, determines how many are visible. `--prof` is the depth, set inline by `Outliner.jsx`. Depth zero means width zero and no guides. They fall eight pixels from the edge, exactly below the parent's handle.

**Native browser dragging has disappeared from the project.** `draggable` and `dataTransfer` do not trigger under a finger on mobile, so they were dead code on the primary device. Everything uses `pointer` events, emitted the same way by mouse and touch, providing one path for both.

Three details that are not obvious:

- **`touch-action:none` on the handle** is mandatory, otherwise a finger placed on it scrolls the list instead of picking up the row.
- **The target is read from the DOM** with `elementFromPoint`, not React state. This lets a drag cross a week column, day view and day bar without those screens knowing one another. Targets are declared by putting `data-id` on a row and `data-day` on everything representing a day.
- **The gesture is driven by `App`**, not the outliner. Only `App` knows all seven days, which allows carrying a task from Tuesday to Saturday.

**The seven-day bar** appears during a move **in day view only**. It is the only screen displaying just one day, and therefore the only one where sending a task to Wednesday would otherwise have no target. In week view the columns already are targets, so a bar over them would be redundant. Automatic scrolling starts near the edges because the finger cannot scroll anything itself during a move.

**It never offers a past day.** The seven cells stay ordered Monday -> Sunday, but the NUMBER advances: a cell whose date has passed points to its next occurrence (`rollingDays` in `App.jsx`). On Tuesday the 29th, the Monday cell carries Monday the 5th. The anchor is the week of the day being viewed, not today's week: dropping a row from a day next week must offer THAT week. Week view keeps the real week because its columns also let the user review completed work, and rolling one day under another would hide the current week. The same floor applies to the Ctrl+K picker, whose proposed date is never before today.

**The handle is the same size everywhere**, including week view: seventeen pixels of touch area for nine visible pixels, separated by `background-clip`. Aim wide, see fine.

**Where the row lands**: the upper half inserts before, the lower half inserts after, and crossing **the middle of the TEXT**, never the middle of the row, makes it a subtask. A row occupies the whole column. At 934 pixels wide, the switch fell at 467 pixels, forcing the user to aim at blank space on the right. It now falls around 98 pixels, just after the first words. A 35-pixel floor preserves a usable insertion zone on very short words. See `zone()` in `dragdrop.js`.

**The lower half of an expanded parent targets its first subtask**: the guide appears between the parent and its first child, so the drop belongs there. When collapsed, the row goes after the branch. **Above the first row of a day**, the drop takes first place rather than going to the bottom like a drop on the day itself.

**A row dropped on itself does not move.** Previously, the carried row was ignored under the pointer and the drop landed on its containing day, sending it to the bottom. `targetUnder` now returns `self`, and a selection dropped in its exact original place leaves nothing in history.

One server call does everything: `reorderTask` accepts day, parent and position, and carries descendants with the row.

**Collapsing a row**: a chevron appears on every row with subtasks and hides its descendants. State lives in the `collapsed` column and filtering happens at display time. A collapsed row is never modified in the database.

**Batch formatting**: as soon as several rows are selected, a toolbar applies bold, italic or numbering to the whole selection at once, and Ctrl+Z restores the whole batch. It first removes the same marker within the text, otherwise a word already in bold would remain regular in the middle of a phrase converted to bold.

**Markdown**: a row displays formatted text when not being edited and becomes raw text on click. Supported forms are bold, italic, code, strikethrough, links shortened to their domain, hash headings and hash tags. The note below the row (Shift+Enter) remains plain text; only its addresses become links (`noteHtml`), clickable while not being edited.

## Sessions and access

One token. It arrives once through `?t=...`, then:

- the front end stores it in local storage and cleans the address bar;
- the server also sets an `agenda_session` **HttpOnly** cookie, renewed on every call. This recognizes a laptop that has slept for a month: a server-set cookie survives automatic browser purges, unlike local storage alone.

**400 days is the ceiling imposed by browsers**, both Chrome and Safari. More cannot be requested, but every visit pushes the expiry out by the same amount.

### Moving to a new address

`PB_PUBLIC_ORIGIN` names the public address. A page opened on any other host name (an old domain, a bookmark, an app installed from the old address) is redirected there with a `302` marked `no-store`. A device already signed in arrives signed in: its session cookie is read on the old name and travels as the `?t=` of the invitation link, which the front stores and removes from the address bar. Only page loads move. The API, the agents' door (`/coffre-agents`), the passkey file (`/.well-known/webauthn`) and static files keep answering on every name, so an open tab, a remote agent configured with the old address and the passkeys keep working.

The vault's passkeys are bound to `COFFRE_RP_ID` forever, so it never changes. `COFFRE_ORIGIN` lists the origins allowed to use them, the public one first (it is the address put in Telegram links). An origin whose host is not the RP ID relies on WebAuthn **Related Origin Requests**: the RP ID host serves `/.well-known/webauthn` with `{"origins": [...]}`, and the browser accepts the passkey, PRF included. The old host must therefore stay routed to the app. Verified with Chromium and a virtual authenticator: registration, assertion and a 32-byte PRF output from the new origin, and a `SecurityError` for a host that does not list it. A device whose passkey has no PRF keeps its half of the key in the IndexedDB of the old origin: on the new one it joins again through "Ouvrir avec mon téléphone".

## Scrollbars

**No browser element is left as supplied**, including scrollbars. They are redrawn throughout the application: thin, without arrows and in theme colours. System scrollbars bring their own width and grey, different on every machine, and arrows nobody uses. Firefox accepts only `scrollbar-width` and `scrollbar-color`; Chromium browsers accept the rest (`::-webkit-scrollbar-*`, including `-button`, which removes the arrows).

## Screen widths

There are three layouts. **The opening screen is today**, on both phone and desktop: the first question is "what do I have today", while the week remains the tidy-up view. The logo in the sidebar always returns to today, and j / k change day without leaving the screen. Between 861 and 1279 pixels, such as half of a 16:9 display, the left panel shrinks to icons and chat becomes an overlay. Below 861 pixels, the phone layout has a bottom navigation bar with **six entries**: day, week, unscheduled, KB, vault and chat. Because the sidebar is hidden on phones, any screen without an entry here becomes unreachable.

**The week enlarges the current day and keeps the other six at equal width**, empty or full. The old narrow strip for empty days, called "silent watch", was removed: columns that change size according to content can no longer be read at a glance. If all seven do not fit, the week scrolls and opens centred on today. In a week column, chevron space is reserved only on rows that have one, and indentation is 12 px. This prevents chopped words.

**Between 861 and 1279 pixels, the sidebar is reduced to icons**: labels are hidden and `innerText` returns an empty string. A capture script looking for a button by text must therefore read its `title`.

**Navigation lives in ONE state: the day being viewed** (`cursor`). The displayed week is derived from it rather than being a second state to synchronize. That disagreement used to display an empty day after changing weeks. The server ALWAYS returns the current week together with the viewed week (`seenDays`): today and its counter remain correct whichever week is displayed, and a response arriving after another week change is discarded.

## Operations

```bash
node server/index.js                         # start the server
cd web && npm run build                      # after changing the front end
sudo systemctl status agenda                 # example systemd service
sudo journalctl -u agenda -f                 # logs
sudo systemctl restart agenda
node scripts/realign-checked.mjs             # dry run (--appliquer to write)
```

**A failure is visible on screen, never only in a log.** On 25 September 2026, model `deepseek-v4-flash:0731` was withdrawn. Night processing returned `410` for thirty-four hours, written only through `console.error`, while cron output went to `/dev/null`. Four locks were added, each at its own layer:

- the `sante` table, one row per nature such as `nuit` and `chat`, fed by `noterSante` in `db.js`. A failure lights the `agent en panne` badge in the header (`bootstrap.pannes`), and success switches it off. An alert that stays lit after repair says nothing;
- a failed chat turn writes "Je n'ai pas pu répondre : …" IN the thread, in the same place as an answer, plus a log entry. Previously, the question remained unanswered and nothing said so;
- a tool refusal (`RIEN AJOUTÉ`, `RIEN CHANGÉ`, `RIEN SUPPRIMÉ`, unreadable arguments) becomes `ok: false` through `runTool`, so chat shows it in red and the anti-loop guard counts it;
- the night cron uses `curl -fsS`, because without `-f` a 500 succeeded silently, and writes to a persistent log file rather than only `/dev/null`.

**Backing up a SQLite database in WAL mode**: `cp data/todo.db` is not enough. The write journal lives beside it, and a naive copy loses everything not yet merged. This was observed with 112 KB copied against 172 KB of real data. Use the API:
`require('better-sqlite3')('data/todo.db',{readonly:true}).backup('cible.db')`.

**Back up `todo.db` and `coffre.db` through `backup()`, never `cp`.** A backup failure must be recorded in the backup manifest and log rather than silently dropping either database. Back up the markdown KB with the data. Never include the vault master key in `~/.config/coffre/` in the ordinary data backup.

Change the model with `AGENDA_MODEL` and reasoning effort with `AGENDA_REASONING`. Sensitive configuration comes from `.env` or environment variables.

## Pitfalls encountered, not to be rediscovered

- **`res.on('close')`, never `req.on('close')`** to monitor a streaming disconnection: `req` emits `close` as soon as its body has been read, which cut off the response before the first word.
- **Freeze the last-click reference before `setSelection`**: React runs the updater later, after the reference has already been overwritten. The symptom was shift+click adding one row instead of a range.
- **An input imposes its own width**, about twenty characters, on the whole flexible column containing it. Without `min-width:0` on that column, the assistant drawer overflowed by twenty pixels and the send button left the screen. The same pitfall applies wherever an `input` lives in a `flex`.
- **Express 5** rejects `app.get('*')`. Use a final middleware.
- **Dates are local**, never UTC: postponing at 00:30 UTC would move tasks on the wrong day.
- **`ON DELETE CASCADE` on `tasks.parent_id`**: deleting a heading takes all its descendants. Delete a group shell only after checking it is empty, otherwise merging same-name groups destroys completed work beneath them. This cascade destroyed 14 tasks; everything now goes through the trash.
- **A child must NEVER live on a different day from its parent.** `sortTree` hides the problem on screen by treating a parent absent from the day as a root, so nothing looks wrong. The disaster comes later, when someone deletes the apparently empty group. `verifierArbre()` exists for this.
- **Find the "most recent" item by timestamp, never alphabetical identifier order.** `r1786…` and `s12-1786…` do not sort in time order.
- **A SQLite transaction does not protect against absurd data.** `String({})` is `"[object Object]"`, a perfectly valid value. Validating the plan BEFORE execution provides protection, not the surrounding `try`.
- **The development sandbox isolates networking between shell invocations**: a server started in the background by one call and queried from another answered `{}` to everything. End-to-end tests therefore start and query the server **in the same Node process**, as in `scripts/e2e-gcal.mjs`.
- **`process.exit()` in a `try` bypasses `finally`**: test servers survived the script, retained the port, and the next run unknowingly talked to the old server and its old database.
- **Every text sent to the model must be ACCENTED FRENCH** (`prompt.js`, tool descriptions and tool result text). A model imitates its prompt's style: fed French without accents, it answers without accents. This was observed with "4 taches pas faites".
- **An open model gets argument shapes wrong**: already-decoded objects, JSON inside a code block and single quotes. `parseArgs` handles all three, otherwise the agent loses a whole turn over a comma.

## The vault (`server/vault/`, `web/src/Vault.jsx`, `web/src/Settings.jsx`)

The vault holds the user's accounts: **a name, a URL, a login and a password, nothing else**. **A passkey touch opens it without a master password**, avoiding a long master-password prompt. It uses a separate database, `data/coffre.db`, so no reader of `todo.db` can stumble onto it.

- **The accounts** (`elements`) are encrypted IN THE BROWSER with AES-GCM (`web/src/vault-crypto.js`) under the vault key. The database holds only ciphertext, names included. The vault key is stored wrapped (`enveloppes`): by a passkey's PRF output (a WebAuthn extension calculated by the passkey on each touch and never stored), by the recovery key (8 groups of 4 letters, held in server escrow as described below), or for a device whose passkey does not support PRF, by a non-exportable IndexedDB key XORed with a half that the server returns only after a passkey touch.
- **The server keeps its own copy of the vault key** (`cle_serveur` setting, `server/vault/comptes.js`), sealed under the master key `~/.config/coffre/cle-maitre` (0600, outside the workspace, outside `~/.env`, **outside ordinary backups**). The page hands it over once, after an opening, and the server checks it against an existing account. With it, **every agent can use every account** without the user: no account is private, nothing is shared one by one, nothing waits for an approval. The envelopes stay because the master key is never backed up: a `coffre.db` restored on a new server still opens with a passkey, and the page hands the key over again. The trade-off is the same as for the escrow below: anyone with a privileged shell on the server reads every account.

**What protects what.** Opening requires a passkey with user verification. Once open, the vault **stays open** until "Fermer", a reload or a service restart: the key lives in page memory only, and the server session (in memory) has no idle limit. Adding or removing a passkey or recovery key additionally requires a TOTP code from the authenticator app. Five wrong codes within 15 minutes close the door for 15 minutes.

**The screens.** The vault screen is the list of accounts and the lock screens. What is not used every day (passkeys, this device, the recovery key, the Passky import, the extension) lives in the vault's section of the settings window, `Settings.jsx`, opened from the top bar. Both read one shared state, `web/src/vault-state.jsx` (key, open or closed, accounts), so the key survives a change of screen.

**Site icons** come from the server, never from a third party that would learn the list of accounts: `GET /api/coffre/icone/:host` (`server/vault/icones.js`) reads the site's home page, picks the best `<link rel="icon">` or `apple-touch-icon` (else `/favicon.ico`), and keeps it in `data/icones/` for a month (a miss for a week). Every connection resolves the name itself and refuses private, loopback and link-local addresses at connect time, on every redirect, https only; pages are cut at 400 KB, icons refused over 200 KB, and an SVG is served with a `sandbox` CSP.

**The recovery key is kept on the server** (`sequestre` setting, sealed under the master key), deliberately avoiding a requirement to write it down. It goes to escrow as soon as it is created, and a vault without one receives a new key on first opening. It is released only through `POST /api/coffre/recuperation/*`: TOTP code, then `COFFRE_DELAI_RECUP_H` hours of waiting (24), a Telegram alert at the start and end, then another TOTP code. **Any passkey touch during the wait cancels the request**: someone with a passkey has lost nothing, while a phone thief is stopped by the delay. The accepted trade-off is that anyone with a privileged shell on the server can read the key and open the vault. Such an attacker could already serve a compromised page at the next unlock. Isolating the key under another system user would not help while the attacker has root. The written key is still accepted through "J'ai la clé écrite". If escrow rejects the key, it is shown on screen as a last resort.

**A PC without the phone's passkey** can use "Pas de passkey ici ? Ouvrir avec mon téléphone" (`ajouts` table, `/api/coffre/ajouts*` routes). Brave does not synchronize Google Password Manager, and a PC without Bluetooth cannot ask the phone; Windows opened an empty window in testing. The PC creates an ECDH P-256 pair, with the private key in the page, and displays a code derived from its public key. The phone, with the vault open, sees the request at the top of the screen and calculates the code ITSELF from the public key: a server substituting its own key would change the code. The phone approves with a new passkey touch and encrypts the vault key for the PC. The PC decrypts it and creates its own passkey with Windows Hello; if it lacks PRF, the device half takes over. A request lives for ten minutes, at most three can be pending, and every request sends a Telegram alert.

**Agents USE accounts; they never READ them**, like `op run` in 1Password. A value returned to a model would be sent to an external model provider. An agent names an account by its slug (`ovh`, the name in lower case; a second "OVH" is `ovh-2`, by order of creation) and a field, `identifiant` or `mdp`. An account's values only travel to **the domain of its URL**, subdomains included (`www.ovh.com/manager` allows `eu.api.ovh.com`); suffixes owned by many people (`github.io`, `co.uk`, `vercel.app`…) keep the full host. An account without a URL cannot leave through `coffre_http`.

| Door | For whom | What it does |
|---|---|---|
| MCP `POST /coffre-agents/mcp` | Claude Code (user config `coffre`) and any other MCP client | `coffre_lister`, `coffre_http` |
| `coffre_http` | Both | Replaces `{{coffre:<account>.<field>}}` on the server, HTTPS only, only to the account's domain; a reference in the site name is rejected, redirects are not followed, and the response is masked in clear, URL-encoded and base64 forms |
| `POST /coffre-agents/valeur` | A local CLI | Returns the value to a command on the server: client in `COFFRE_CLIENTS_LOCAUX` (claude), direct connection without `X-Forwarded-For`; always refused through a reverse proxy |

One client means one `COFFRE_TOKEN_<NOM>` token in `~/.env`, reread on every call. The `journal` log records every use and never a value; it has no screen. Even the local CLI's `coffre run` command is masked there; a test caught a leak once.

**The browser extension** (`extension/`, `server/vault/extension.js`, door `/coffre-ext/*` behind its own device token) fills logins, generates passwords and offers to save new accounts. It makes the passkey touch itself: Chrome lets an extension claim the RP ID of a site it has host permissions on, and the touch then carries `chrome-extension://<id>`. Pairing needs a touch and the TOTP code and sends a Telegram alert; the extension's origin is recorded and required on every later touch, and only the token's fingerprint is kept. Listing a site's accounts (names and logins) needs the token; filling a password needs a touch every time, for that account, on a page of its domain (the background reads the host from the tab, never from the page); saving a new account needs the token; changing a password needs a touch. The content script draws in a closed shadow root, loads nothing by URL (a page's Content-Security-Policy would refuse it) and never sees the token. What must outlive a page change (the touch, the offer to save, offered once no password field is left on screen) happens in an extension page shown as a panel at the top right of the site, in an iframe inside the closed shadow root; a pending offer returns on the next page until answered. The passkey dialog then belongs to the whole tab. A site that forbids passkeys to frames, or already has a conditional passkey request pending, gets the same panel in a tab of its own, which closes back to the site. The signed `topOrigin` of a framed touch must match the site being filled. The toolbar button opens a mini vault: the site's accounts first, every account searchable, fill, login copy, password copy after a touch (through an offscreen clipboard document), site opening and the generator. The settings list the paired extensions and remove one at once.

Passky import (in the settings) reads the clear JSON Export (`encrypted: false`, not the Backup), keeps the site, login and password, encrypts them in the browser and removes duplicates by site plus login.

```bash
node scripts/e2e-vault.mjs   # headless Chromium, virtual passkeys (PRF phone, non-PRF PC), disposable database
node scripts/e2e-extension.mjs  # headless Chromium loading extension/, passkeys copied into its panels
coffre lister                 # on the server
coffre run --env OVH_KEY=coffre://ovh.mdp -- python3 script.py
```

## Knowledge base (`server/kb/`, `web/src/Kb.jsx`)

**A component separate from the to-do list**, deliberately: its own screen, tools and index database (`data/kb.db`, never the task database). The planner consults it; it does not contain it.

**The source of truth is a folder of real markdown files**, `data/kb/`, with frontmatter. An LLM knows how to read a folder, not how to query a database. This makes the component usable by Claude Code, the planner agent or anything else without an API. The SQLite FTS5 index is only a view. It can be rebuilt entirely from disk and resynchronizes at startup.

**Keep the KB in one folder.** `data/kb/` may be a symlink to that folder. Any mass deletion must first create a backup that follows the link. Without `-h`, tar archives only the link and no notes:
`tar czhf data/backups/kb-avant-<motif>-$(date +%F).tgz data/kb`.

**Two kinds of notes, never mixed.** GENERAL TRUTHS (`savoir/`, organized by subject, and `outreach/`, study figures) must remain true in six months. They never describe a person, current businesses, their state or their decisions. Anything that CHANGES lives in `projets/<nom>/` and `memory/`.

**A new note about a project starts in that project's folder** (`cheminRange`, same file): `projets/<nom>/memory/` for a fact or decision, `projets/<nom>/data/` for figures or a table. The project list is the list of directories under `projets/`; creating the directory is enough. An existing note is never moved. Each project has a `boussole.md`, derived and rebuilt whenever a note enters or a link changes: its memory and data notes, then linked practical cards outside the project. It is the only note generated by code (`estGeneree` in `store.js`). The tree and `kb_route` are enough to navigate the base.

```bash
node scripts/router-report.mjs 30          # what the router chose over 30 days
```

### The reminder: the MCP server header

A base that the model must REMEMBER to consult is useless: it does not remember. The reminder therefore lives in the MCP `kb` server header. `mcp/kb.js` loads its `instructions` from `data/kb-instructions.md` when that file exists, otherwise it uses generic text. The instructions request a reading plan (`kb_route`) at the start of a task or before answering a substantive question; the agent decides when that is appropriate. This is **deliberate fail-open**: a missed reminder costs an average answer, which can be improved later. A mechanism that claims to remind but cannot do so costs more because it makes the safety net appear to exist.

### Finding a note: engine, plan and cards

Three pieces, measured together by `scripts/kb-bench.mjs`. The 40 questions and their expected notes live in `data/kb-bench.json`, with an example format in `scripts/kb-bench.example.json`; update the questions when a note moves.

```bash
node scripts/kb-bench.mjs                                   # engine only, free
node --env-file=.env scripts/kb-bench.mjs moteur routeur --detail
```

**The engine** (`chercher` in `server/kb/index.js`, tool `kb_search`) uses FTS5 over the title (weight 6), CARD (4: `these`, `sert_a`, `contre`, `tags`), subheadings (2) and body (1). Query words are joined with OR, with light French stemming on the query, so "revendre" becomes `revend*`. Each note is also split into parts at ## and ### subheadings (`parties` in `store.js`): for a note over 8 KB, the result says which part to open. Measured on 30/11/2026: the right note ranked first 29 times out of 40, compared with 21 before cards entered the index.

**The reading plan** (`server/kb/router.js`, tool `kb_route`) accepts either a statement of intended work, such as "redo the home page then write the copy", or a question. A model reads cards for the WHOLE base (6,000 tokens for 61 notes, plus parts of notes over 12 KB) and returns, subject by subject, the notes to open in order, the relevant part when only one is needed, or a whole folder. It cites by number, so it cannot invent a path. Measured result: the right note ranked first 40 times out of 40, in about 5 seconds. Above `MAX_NOTES` (250), search filters candidates before planning. The model is `deepseek-v4.1-flash` through OpenCode Go with reasoning disabled. When Go does not answer, the tool falls back to search and SAYS so.

The agent then reads freely: `kb_read` reads a note, one part (`partie`: number or part of a heading) or a folder, returning each note's card; `kb_search` searches for a precise word.

**Cards fill themselves in** (`server/kb/card.js`): a note saved without `these` or `sert_a`, in the app or through `kb_write`, receives its EMPTY fields from the same small model 20 seconds after the last save, once. Filled fields are never touched, so a manually corrected card remains unchanged. This never happens for `boussole.md` files, `savoir/sources/` or the notebook (`carnet/`). If the note changed during the call, nothing is written.

**So does the TLDR of a knowledge note** (`ecrireTldr` in `card.js`): a note of `savoir/` or `outreach/` without one gets it from the same model, reasoning on, in the same pass. It is what the user reads first, in under a minute, before asking a model for more. **Its shape follows the source**, that is the whole brief of the prompt: a talk, an essay or a rule fits on a post-it (two to four sentences); a whole book or a course gets one idea per chapter, in a table or in cards, then its limit or its trick in a quote. It is plain markdown at the TOP of the body, between `<!-- tldr -->` and `<!-- /tldr -->` (`separerTldr` / `avecTldr` in `store.js`): several lines with a table cannot live in the flat frontmatter, and a model opening the file reads it first. A rewrite that drops it loses nothing, the job writes it again. `node --env-file=.env scripts/kb-tldr.mjs` fills the notes that predate the job (`--redo <path>` rewrites one).

**A rewrite keeps what it does not understand.** `ecrireNote` carries over, verbatim, every frontmatter line whose key it does not know (`lignesInconnues`): dropping them would erase, in silence, what a human or another tool wrote there.

**The journal**: every plan leaves a line in `data/kb/routeur-journal.jsonl` containing the request, returned notes, subjects and duration. `node scripts/router-report.mjs [jours]` reports real behaviour without calling a model again.

`carnet/` (the notebook) is excluded from the plan's candidates but not from search: a shopping list is found by a word, never by meaning, and it would only dilute the plan.

`savoir/sources/`, containing raw transcripts, is excluded from both search and plan candidates. These are raw materials whose knowledge has already been extracted. They remain on disk and can be opened with `kb_read` and through the tree. `chercher(q, { tout: true })` puts them back into results on explicit request.

**The KB screen refreshes itself**, like the planner: the tree and current note reload when entering the screen and returning to the foreground, and the notebook also reloads on the `kb` event of the shared stream, sent by every notebook write (a line added by an agent shows up at once). A screen ignores the echo of its own saves (`ECRAN` in `api.js`), and a note being typed in is never replaced under the caret. There is no regular polling, and nothing moves while reading. Without this, the application had to be closed and reopened to see a note written by the agent or Claude Code, exactly the defect the rest of the project forbids.

**Directory traversal is rejected**: the resolved path must remain under the root, `..` and absolute paths are rejected, and a null byte is rejected. An LLM write must never escape `data/kb/`.

**The KB screen has two tabs, Carnet and Savoir, one search for both, and the note on the right.** The link graph is never drawn there: the user does not read it, and thirty notes organized by subject can be read at once in the tree. Links live in files for the model; `server/kb/graph.js` derives a note's neighbours for `kb_related`. On a phone, opening a note switches to the note and the arrow returns to the tree.

**A folder is recognized by its coloured icon, not a badge.** The icon replaces the chevron and conveys three things at once: family through hue, depth through shade and state through a closed or lifted flap. These are two drawings, not a rotation; a folder does not open by rotating. Hue comes from the FIRST-LEVEL folder name, never its list position, otherwise adding a folder would repaint all the others and destroy visual memory. Subfolders retain its hue and darken one step per level, so orange becomes progressively darker orange. **Saturation rises as lightness falls**, and this is not decoration: on an almost black background, a darkened but unsaturated colour turns grey, and three subfolders from different families would end up identical. Both scales stop at four levels. A note uses its folder colour at half ink, otherwise a list of twenty notes becomes a Christmas tree.

Nothing was taken from GitHub for these pieces: `gray-matter` pulled in three dependencies for six flat keys, and `[[wiki]]` parsers are `markdown-it` plugins abandoned for six years. These building blocks are hand-written.

**A note reads top to bottom in one column**: title, the TLDR in colour, the "see also" with the reason of each link, then **the whole note folded in one block**. The screen gives the TLDR its shape: a table's first column is coloured row by row, a list whose lines open on `**Name** :` becomes cards, a quote becomes a callout, and a long table stacks into cards when the column is narrow (a container query on `.kbbody`). The "see also" come from `server/kb/voir.js`: the woven block, a `## Voir aussi` section or the lines `kb_link` appends, each resolved to a real path by the index. A note without a TLDR shows its `these`, then its text, open. The card fields (`these`, `contre`, `sert_a`, `exception`) and tags stay in the file for the models and are NOT displayed: the user asked not to see the index. Rendering has its own engine (`web/src/note-md.js`, separate from chat): paragraphs split over several lines, tables, quotes, nested lists and four heading levels. It removes every HTML comment from display, including the `<!-- tisse -->` block, "Voir aussi" sections and lines, and the leading title when it repeats the note title.

The Savoir tab is for **reading**; knowledge notes are written through the agent's tools. The notebook is the one place one writes by hand.

### The notebook (`server/kb/carnet.js`, `web/src/carnet.js`)

**The one place where the user writes by hand**, like a phone's notes app: shopping lists, ideas, a contact's email, a sketch. The notes live in `carnet/` of the base, one markdown file each, so that any model reads them with no format of its own:

- **text and checklists** mixed: one line per line, a box is `- [ ] milk` or `- [x] bread`;
- **a mind map** (`type: carte`): a nested list, the centre first; each bubble's place on screen rides at the end of its line in an HTML comment (`- Venue <!-- 270,160 -->`), and a line written without one is placed around its parent;
- **a drawing** (`type: dessin`): the note holds `![title](name.svg)` and the strokes live in that SVG beside it, real colours on a white sheet, so a vision model can look at it; the screen reads the polylines back to keep drawing.

**Nothing moves on its own**: pinned first (`pinned: true`), then by birth (`created`); editing a note never brings it up, and a checked box is struck through and STAYS IN PLACE. The file name follows the title (the screen saves while one types, so the first save of "Office plan" happens at "O"); notebook notes are not cited by `[[links]]`, nothing breaks.

**The screen exchanges a structure, never markdown** (`GET/PUT/DELETE /api/kb/carnet`): parsing and writing live in `carnet.js` only, so the app, the MCP server, the assistant and Grok Bot cannot drift apart. **An agent adds one line** through `carnet_ajouter` (`POST /api/kb/carnet/ajouter`): the note is found by its name, created when missing, and the line takes the note's shape unless `case` says otherwise. It is the gesture `kb_write` could not do without rewriting, and once erasing, a whole note.

**The editor is plain DOM, not React** (`web/src/carnet.js`, mounted by `Kb.jsx`): every line is a `contentEditable`, and a React render while typing rewrites the field and throws the caret back (the trap of "the input is never rewritten while typing"). The model changes, the DOM being typed in is kept, only a structural gesture redraws. A brand-new note asks its kind (text, checklist, drawing, mind map); Enter in a line makes the next one of the same kind; Backspace at the start of a box turns it to text; dictation is the chat's (`dictee.js`, Voxtral). Saves are debounced and flushed when leaving a note, the tab or the page. Deleting shows "Annuler", which saves the note again.

**A line is markdown, formatted at rest** (`ligneMd` in `web/src/note-md.js`): headings, bullets and numbers nested by indentation, quotes, rules, tables, code blocks, bold, italics, code, links and `[[links]]`. Under the caret the line shows its source, as in the outliner, and the row keeps its shape (a heading stays large). A press on a line at rest is handled by the editor, not the browser: Chrome places the caret after giving the focus, in the formatted text it then loses. The place of the press is read on the formatted line and found again in the source, which holds because the rendered text is always the source minus its marks, never a character added (the bullet, the quote bar and the rule are drawn by CSS). Enter goes on with a list (`2.` after `1.`), Enter on an empty item ends it. A `[[link]]` opens the note the index resolved (the structure carries `liens`), or else the notebook note of that exact title. In the file, the lines of one block (a list, a table, a quote, a code block) stay together; other text lines are separated by a blank line, otherwise a list written by an agent fell apart into one list per item.

`node scripts/e2e-carnet.mjs` drives all of it in a headless Chromium on a throwaway base, mouse and keyboard, and checks each gesture on disk.

Two stdio MCP servers, registered in Claude Code's user configuration, connect any LLM to the project with two authorization levels: `mcp/kb.js` (server `kb`, read-write knowledge base) and `mcp/agenda.js` (server `agenda`, direct read access to the task database plus `agenda_message`, which carries a free-form instruction to the application agent; no direct-write tool exists in the code). A remote client reaches the same tools, both sets on one endpoint, at `POST /agents/mcp` (`server/mcp-http.js`, one `PB_MCP_TOKEN_<NAME>` per client); the tools are written once, in `mcp/kb-tools.js` and `mcp/agenda-tools.js`.
