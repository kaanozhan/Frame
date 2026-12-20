# Plan — The Chief's own screen

## Architecture

### Resolved plan-time decisions

Business (all settled with the user on 2026-12-20, on the study's prototype)

- **B1 · Where it lives → the left sidebar only.** The Chief row opens the screen; the collapsed strip gets the crown with the count. No tab beside Home, no chip in the top strip. Rejected: a Chief tab beside Home.
- **B2 · Layout → direction A, conversation first.** Conversation in the middle, what waits docked above the message box, agents and queue at the right. Rejected: the board first (B) and the inbox first (C).
- **B3 · Conversations → one per project and machine.** Rejected: one shared conversation, which would let a Chief act across machines (`lead-agent` C4).
- **B4 · Stages → one spec, this Mac first, then the servers.** A server's Chief keeps its terminal until stage 2, and afterwards on servers that run an older version.
- **B5 · Waiting decisions → one card at a time** with ‹ › between them.
- **B6 · Start → the first message starts the Chief.** This overturns `lead-agent`'s Start button. Opening Frame never starts a session by itself.
- **B7 · File edits → denied** (Write, Edit, NotebookEdit), as on the Shape screen. Other tools outside reading ask, through the same docked card.
- **B8 · Stop pauses.** Stopping ends the turn; cards already waiting stay valid, and Frame's notes wait until the user writes again. (silent)
- **B9 · The terminal Chief on this Mac goes away** rather than staying as a second way in: two ways into one Chief would split the conversation, the reason Shape rejected "Open in terminal". (silent)

Technical

- **T1 · Runtime → the session layer**, as host `chief`. Its 9 commits come in by merge, so they are the same commits as in PR #265, and the chat view's 2 commits by cherry-pick. Rejected: waiting for #265, or scraping the Chief's terminal.
- **T2 · The Chief's tools → host tools of the session**, answered by `leadHost.callTool`. Rejected: adding `lead-mcp.js` as a second MCP server; the session layer runs with exactly one, and the token and socket would be duplicated. `lead-mcp.js` stays for terminal Chiefs on older setups.
- **T3 · The role text → `--append-system-prompt`, pinned when the conversation starts.** Verified live on 2.1.353: on `--resume` the CLI ignores a new appended prompt and new MCP instructions alike, but takes the new tool list. So a conversation remembers the hash of its role text, and when Frame's text has changed, the next message carries the new text in front of it, sent to the CLI and kept out of the log's `user` event.
- **T4 · `leadHost` keeps every rule; a chat Chief is a registration with an `inbox`** (`{ status(), deliver(text) }`) in place of a terminal. Status reads, the delivery pump and the note watcher go through it. Rejected: a second host for chats, which would fork the refusals and approvals.
- **T5 · A registration outlives a turn.** The Chief registers on its first message in an app run and stays until a new conversation, quit or project removal. So Stop does not cancel cards that wait.
- **T6 · Messages while it works → an outbox in main**, not in the CLI: Frame can show and take back a waiting message. At `turn_end` the waiting user messages go out together as one turn, before any note. The layer's `busy` refusal (its D5) stands.
- **T7 · Decision history → `host` events in the session's own log** (`annotate`). The conversation redraws with its decisions after a restart, and no second history file exists.
- **T8 · One machine-neutral module, `chiefChatHost.js`**, used by the desktop and by Frame Server, as `leadHost` is. IPC carries a `serverKey` from the first stage, so stage 2 adds a route and no new renderer API.
- **T9 · Trimmed events.** Tool results sent to a window are cut to 2,000 characters and an opened conversation to its last 1,500 events; the log keeps all. (silent)
- **T10 · Rich text → `marked.lexer` tokens turned into DOM nodes with `textContent`.** `marked` is already a dependency. No HTML string is ever made from the agent's text; raw HTML tokens show as text, links open outside. Rejected: `innerHTML` with a sanitizer.
- **T11 · Chat view → extended, still host-neutral**, through adapter options. Its present callers' behavior is the default.
- **T12 · Screen hosting → `PANEL_REGISTRY` entry `chief`** (surface `panel:chief`), as Sessions and Briefs. (silent)
- **T13 · An agent waiting on a prompt and the Chief's card for that prompt count once in Needs you**: `terminal_answer` cards are left out of the Chief's number there, since the agent itself is counted. The Chief row counts every card. (silent)
- **T14 · Older servers → the method answers "Unknown method"** and the window keeps the terminal Chief for that server. No protocol bump. (silent)
- **T15 · Tests → everything testable**, the project's convention: shared modules, the Node hosts against `fake-claude.js`, and pure renderer models. DOM modules have no harness in this project; they are checked in a running window instead. (silent)

### Components

```
renderer                         main (desktop)                     shared host modules
 chiefLane (row, strip, peek) ┐
 chiefScreen (the screen)     ├─ chiefChats ─IPC─ leadManager ─┬─ chiefChatHost ─ agentSessionHost ─ claude -p
   chatView · decisionCard    │   (state)       (+ server route)│        │  tool_call / decisions
   chiefRail                  ┘                                 │        └─ leadHost (rules, approvals, tools, notes)
                                                                └─ Frame Server: the same two, behind chief.* methods
```

- **`agentSessionHost` / `agentSessionCore` / `claudeHeadless`** gain, for any host: `start({ …, instructions })`; `resume(id, { tools, policy })`, which refreshes what the CLI does refresh; `send(id, text, { origin, preface })`, where `origin` is stored on the `user` event and `preface` reaches only the CLI; `annotate(id, name, data)`, which logs `{ type: 'host', name, data }`.
- **`leadHost`** gains:
  - `registerChat({ chiefId, projectPath, inbox })`, `callTool(chiefId, name, args)`, `instructions(projectPath, { chat })`;
  - `decide(id, { decision, text, reason })`: the reason reaches the Chief in the tool result;
  - `adapter.onApprovalSettled(chief, record)` for every end of an approval, cancellations with their reason included;
  - `queuePrompt(projectPath)`, the Start-queue text or why not;
  - `readPromptFor(projectPath, terminalId)` and `answerFor(projectPath, terminalId, { prompt, choice })`: the user's own answer, with the same checks as `answerNow`, a sign-in refused.
- **`chiefChat.js`** (pure): `chiefIdFor(projectPath, machine)`, the outbox (`hold`, `takeBack`, `drain`), `trimEvent` / `trimEvents`, the store's shape, `roleKey(text)`, `prefaceFor(record, text)`.
- **`chiefChatHost.js`** (Node): `createChiefChatHost({ machine, sessions, lead, storeFile, emit, logger })`:

```
open(projectPath)                      → { state, events, truncated, mode, notes, pending }
send(projectPath, text)                → { ok, held? } | { ok: false, reason, message }
takeBack(projectPath, heldId) · stop(projectPath) · fresh(projectPath) · queueStart(projectPath)
answer(projectPath, requestId, { allow } | { answers })
settings(projectPath, { mode?, notes? }) → { mode, notes }
readPrompt(projectPath, terminalId) · answerPrompt(projectPath, terminalId, { prompt, choice })
close()
emits: 'event' { projectPath, event } · 'state' { projectPath, state }
state: { status: 'none'|'starting'|'working'|'idle'|'stopped', sessionId, held: [{ id, text, at }], error }
```

- **Store** `chief-chats.json` (userData, or the server's home): `{ version: 1, chats: { [projectPath]: { sessionId, startedAt, roleKey } } }`.
- **`chiefChats.js`** (renderer): the current project's machines, each `{ key, label, kind: 'chat'|'terminal', connected, state, events, mode, notes, pending }`, kept from `CHIEF_*` and `LEAD_APPROVALS`; `onChange`.
- **`chiefModel.js`** (pure): `timeline(transcript, terminals)` (folds runs of tool use into one line, notes, decision lines, the "While you were away" divider), `toolLine(item, terminals)`, `agents(terminals, statuses)` grouped Needs you / Working / Running / Ready, `decision(record | request, terminals)` (verb, target, body, buttons, warning), `waiting(machines)`, `matrix()` for the two modes, `linkTerminals(text, terminals)`.
- **`chiefScreen.js`**: bar (machine segments, status, mode panel, ⋯), start state, conversation, dock, composer. **`decisionCard.js`** draws one decision for the dock and the sidebar's popover; it keeps an edit by decision id. **`chiefRail.js`** draws agents and queue.
- **`chiefLane.js`** keeps the row, the machine menu and the terminal Chief of servers without the chat; opening this Mac's Chief goes to the screen.

### Flow of a turn

1. `send` while nothing runs: `lead.registerChat`, then `sessions.start` (or `resume` + `send`). While it works: the message is held.
2. `tool_call` → `lead.callTool` → the result goes back through `answerToolCall`. An approval raises `LEAD_APPROVALS`, the card docks, and `decide` settles it; `onApprovalSettled` annotates the log.
3. A `permission` or `question` of the CLI docks in the same place and is answered through `answer`.
4. `turn_end`: held messages drain into the next turn; with none, the watcher's note may go in.

## Files

- `src/shared/claudeHeadless.js` — **Modified.** `instructions` in the argv.
- `src/shared/agentSessionCore.js` — **Modified.** Validate and store `instructions`.
- `src/main/agentSessionHost.js` — **Modified.** Refresh on resume, `origin` / `preface`, `annotate`.
- `src/main/agentSessionsService.js` — **Modified.** Expose `annotate` and the new arguments.
- `src/shared/leadRules.js` — **Modified.** A reason on a decision and on a cancellation.
- `src/main/leadHost.js` — **Modified.** Chat Chiefs, `callTool`, settled approvals, the user's own answers.
- `src/templates/lead/CHIEF.md` — **Modified.** The role reads for a screen as for a terminal.
- `src/shared/chiefChat.js` — **New.** The pure core: outbox, trimming, store shape, role key.
- `src/main/chiefChatHost.js` — **New.** One Chief conversation per project on this machine.
- `src/main/leadManager.js` — **Modified.** Build the chat host on the desktop, `CHIEF_*` IPC, the route to a server.
- `src/main/index.js` — **Modified.** Start order and quit.
- `src/shared/ipcChannels.js` — **Modified.** `CHIEF_*` channels.
- `src/server/lead.js` — **Modified.** The same host on Frame Server: `chief.*` methods and events.
- `src/server/index.js` — **Modified.** Hand the server's home to `lead.js`.
- `src/renderer/chat/chatTranscript.js` — **Modified.** Show the first message, `origin`, `host` events.
- `src/renderer/chat/chatView.js` — **Modified.** Adapter options: rich text, custom items, docked requests, held messages, Stop.
- `src/renderer/chat/richText.js` — **New.** Markdown tokens to safe nodes, with clickable terminal names.
- `src/renderer/chief/chiefModel.js` — **New.** What the screen shows, from plain data.
- `src/renderer/chief/chiefChats.js` — **New.** The project's Chiefs by machine, in the window.
- `src/renderer/chief/chiefScreen.js` — **New.** The screen.
- `src/renderer/chief/decisionCard.js` — **New.** One decision.
- `src/renderer/chief/chiefRail.js` — **New.** Agents and queue.
- `src/renderer/chiefLane.js` — **Modified.** Row, popover, strip; terminals only for older servers.
- `src/renderer/workspaceSection.js` — **Modified.** The Chief in the collapsed strip.
- `src/renderer/needsYou.js` — **Modified.** One count per prompt.
- `src/renderer/projectListUI.js` — **Modified.** The Chief row lights with the screen.
- `src/renderer/multiTerminalUI.js` — **Modified.** The `chief` panel.
- `src/renderer/terminalManager.js` — **Modified.** Local lead terminals are no longer made or restored.
- `src/renderer/queueView.js` — **Modified.** Wording, and a link to the Chief screen.
- `src/renderer/agentDispatch.js` — **Modified.** Starting on a Chief terminal only concerns servers.
- `src/renderer/index.js` — **Modified.** Init and palette commands.
- `src/renderer/guide/guideContent.js`, `src/renderer/guide/guideSketches.js` — **Modified.** The Chief's page.
- `src/renderer/styles/components/chief-screen.css` — **New.** The screen's styles.
- `src/renderer/styles/components/chat-view.css`, `chief.css`, `sidebar-desk.css`, `src/renderer/styles/main.css` — **Modified.**
- `index.html` — **Modified.** `#chief-panel`, the strip's slot.
- `README.md` — **Modified.** The Chief's paragraph.
- `test/chiefChat.test.js`, `test/chiefChatHost.test.js`, `test/chiefModel.test.js`, `test/richText.test.js`, `test/serverChief.test.js` — **New.**
- `test/agentSessionHost.test.js`, `test/agentSessionCore.test.js`, `test/claudeHeadless.test.js`, `test/leadHost.test.js`, `test/leadRules.test.js`, `test/leadMcp.test.js`, `test/chatTranscript.test.js`, `test/fixtures/fake-claude.js` — **Modified.**

## Footprint

- src/shared/claudeHeadless.js
- src/shared/agentSessionCore.js
- src/shared/leadRules.js
- src/shared/chiefChat.js
- src/shared/ipcChannels.js
- src/main/agentSessionHost.js
- src/main/agentSessionsService.js
- src/main/leadHost.js
- src/main/leadManager.js
- src/main/chiefChatHost.js
- src/main/index.js
- src/server/lead.js
- src/server/index.js
- src/templates/lead/CHIEF.md
- src/renderer/chat/chatTranscript.js
- src/renderer/chat/chatView.js
- src/renderer/chat/richText.js
- src/renderer/chief/chiefModel.js
- src/renderer/chief/chiefChats.js
- src/renderer/chief/chiefScreen.js
- src/renderer/chief/decisionCard.js
- src/renderer/chief/chiefRail.js
- src/renderer/chiefLane.js
- src/renderer/workspaceSection.js
- src/renderer/needsYou.js
- src/renderer/projectListUI.js
- src/renderer/multiTerminalUI.js
- src/renderer/terminalManager.js
- src/renderer/queueView.js
- src/renderer/agentDispatch.js
- src/renderer/index.js
- src/renderer/guide/guideContent.js
- src/renderer/guide/guideSketches.js
- src/renderer/styles/components/chief-screen.css
- src/renderer/styles/components/chat-view.css
- src/renderer/styles/components/chief.css
- src/renderer/styles/components/sidebar-desk.css
- src/renderer/styles/main.css
- index.html
- README.md
- test/agentSessionCore.test.js
- test/agentSessionHost.test.js
- test/claudeHeadless.test.js
- test/leadHost.test.js
- test/leadRules.test.js
- test/leadMcp.test.js
- test/chatTranscript.test.js
- test/chiefChat.test.js
- test/chiefChatHost.test.js
- test/chiefModel.test.js
- test/richText.test.js
- test/serverChief.test.js
- test/fixtures/fake-claude.js

## Dependencies

None. `marked` is already in `package.json`; the user's installed `claude` is used as the session layer uses it.

## Sequencing

Stage 1, this Mac:

1. **Session layer for a long-lived host.** `instructions` at start, tools and policy refreshed on resume, `origin` and `preface` on `send`, `annotate`. Tests beside the existing ones, `fake-claude.js` reporting the argv it got.
2. **`leadHost` for a Chief without a terminal.** `registerChat` with an inbox, `callTool`, role text for a screen, the reason on reject, `onApprovalSettled`, `queuePrompt`, `readPromptFor` / `answerFor`. Terminal Chiefs behave as before. Tests in `leadHost` and `leadRules`.
3. **The conversation host.** `chiefChat.js` and `chiefChatHost.js`: start, resume with a changed role, hold / take back / drain, stop and notes, new conversation, tool calls through the real `leadHost`, decisions annotated, restart. Tests against `fake-claude.js`.
4. **Desktop wiring.** `leadManager` builds it, `CHIEF_*` channels, start and quit order, `LEAD_PENDING` including chat Chiefs.
5. **What the screen shows, as pure data.** `chiefModel.js`, the transcript's new items, `richText.js`, with tests.
6. **The chat view's new options**: rich text, custom items, held messages with "Take back", Stop, docked requests, with the styles.
7. **The screen.** `#chief-panel`, `chiefChats.js`, `chiefScreen.js`: bar with the mode panel and ⋯ menu, start state, conversation, composer. The Chief row opens it, `openChief` leaves the workspace, the row lights.
8. **The dock.** `decisionCard.js` for every kind of decision, one at a time, edits kept, reject with a reason, the CLI's own permission and question cards.
9. **Agents and queue.** `chiefRail.js`: groups, open an agent in its workspace, answer its prompt there, Start queue with the parallel limit, folded in a narrow window.
10. **The Chief leaves the terminals.** No local lead terminal, no chip in the top strip, the sidebar popover over all machines, the collapsed strip, one count in Needs you, notices, guide and README.

Stage 2, servers:

11. **The Chief's conversation on Frame Server.** The session host in the server's home, `chief.*` methods and events, terminal Chiefs still served for older desktops. Tests against the server's method table.
12. **The server's Chief in the window.** `leadManager` routes by `serverKey` and maps ids, machine segments with reconnecting, what happened meanwhile after a reconnect, the terminal kept for older servers with a line on updating.
