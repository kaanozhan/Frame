## T01 — Session layer for a long-lived host

Extended the session layer for a host whose conversation lives for weeks: `instructions` at start (`--append-system-prompt`), `resume(id, { tools, policy })`, `send(id, text, { origin, preface })` and `annotate(id, name, data)`, logged as `{ type: 'host' }` events. A live check on Claude Code 2.1.353 showed that a resumed conversation ignores new instructions (the appended prompt and MCP instructions alike) and only lists tools anew, so the layer refuses to pretend otherwise: a changed role travels as a `preface`, which reaches the agent and stays out of the log.

_Captured: 2026-12-20 · 7 file change(s)_

---
## T02 — The Chief's host without a terminal

`leadHost` now also serves a Chief that is a conversation: `registerChat` with an inbox, `callTool`, `instructions(projectPath, { chat })`, `queuePrompt`, and the user's own `readPromptFor` / `answerFor`. Refusals, modes and approvals are the same code for both kinds. A rejection carries a reason into the tool result; when the call had already returned `pending_approval`, the reason goes into the session as a message. `onApprovalSettled` reports every end of an approval, cancellations with why. Added beyond the plan: a tool call can be abandoned (`gone()`), so `terminal_wait` ends when the user presses Stop instead of keeping its terminals out of the notes for up to five minutes.

_Captured: 2026-12-20 · 5 file change(s)_

---
## T03 — The Chief's conversation host

Added `src/shared/chiefChat.js` (stable Chief id, messages that wait, trimming for a window, role key, store shape) and `src/main/chiefChatHost.js`, which joins the session layer and `leadHost` and adds no rule of its own. The first message starts the Chief, later ones continue it, ones written mid-turn wait and go out together at the turn's end, before any note. Decisions are logged among the session's events. Two things the plan left open: messages that wait are kept in `chief-chats.json` across a restart, and after Stop they stay waiting and go out with the next message (an empty send releases them) rather than being lost. `agentSessionHost.start` also takes an `origin`, so a Chief started by Start queue does not show Frame's prompt as the user's words.

_Captured: 2026-12-20 · 5 file change(s)_

---
## T04 — Desktop wiring

`leadManager` builds the conversation host beside its `leadHost`, over the agent sessions service, with `chief-chats.json` in userData; `onApprovalSettled` feeds it and a rejection's reason passes through `LEAD_DECIDE`, to a server too. Deviation from the plan's one-channel-per-action: a single `CHIEF_CALL { method, … }` with the method table in `shared/chiefChat` (`METHODS`, `callChief`), because Frame Server needs the same list as `chief.*` methods in T11, so both sides validate once. Besides it there are `CHIEF_MACHINES`, `CHIEF_EVENT` and `CHIEF_STATE`. On quit the cards end with a line in the conversation before the sessions close; removing a project from Frame ends its Chief's session and keeps the conversation.

_Captured: 2026-12-20 · 5 file change(s)_

---
## T05 — What the screen shows, as pure data

Added `chief/chiefModel.js` (the conversation as rows, decisions as sentences, waiting decisions ready to draw, terminal names as links, the modes' table, agent groups) and `chat/richText.js` (marked's tokens to a tree to DOM nodes, never an HTML string). `chatTranscript` can show the opening message and keeps `origin`, the time, and `host` events; its callers' items are otherwise unchanged. An action and the decision it needed are one line, and an approved action that then failed says why. A permission card shows every field of the tool, not a shortened one. `toolDetail` moved to its own file so the pure model does not load the DOM module.

_Captured: 2026-12-20 · 7 file change(s)_

---
## T06 — The chat view learns what the Chief needs

`chatView` takes new options, each off by default: the opening message, the host's own rows and nodes, rich text for the agent, a Stop button with writing allowed while the agent works, messages that wait (with Take back) and the host's word on the session's status. It also gives the host two empty places, above the message box and in place of an empty conversation. A refused message comes back to the box. The message box no longer shows a scrollbar for text that fits.

_Captured: 2026-12-20 · 2 file change(s)_

---
## T07 — The Chief screen opens from its row

The Chief row now opens `#chief-panel`: a bar (machine, what the Chief does now, its mode, a menu), the start state and the conversation with its message box. The mode changes only through a button under the table that says what each mode asks; a new conversation is confirmed first, since the old one cannot be opened again. `chiefChats.js` holds the window's Chiefs per project and machine; two small helpers were added beside the planned files, `chiefDom.js` and `chiefTerminals.js` (the Chief's terminal ids to this window's). Drafts are kept per project and machine while Frame runs. This Mac's Chief terminal still opens in the background until T10.

_Captured: 2026-12-20 · 10 file change(s)_

---
## T08 — What waits on the user is docked above the message box

`chief/decisionCard.js` draws one waiting decision of any kind: a message or command (editable), an answer with its options, a start with its facts, and the CLI's own permission and question requests. The dock shows one at a time, the oldest first, with ‹ ›; edits are kept by decision, so deciding or stepping loses nothing. Reject can carry a reason, which reaches the Chief. After a decision the focus goes to the next card, not to its button. The chat view's question form moved to `chat/questionForm.js` and its two DOM helpers to `chat/chatDom.js`, so the dock and the chat view share them; a conversation read at its end stays at its end when the dock grows.

_Captured: 2026-12-20 · 11 file change(s)_

---
## T09 — Agents and the queue beside the conversation

`chief/chiefRail.js` lists the terminals of the Chief's machine by Needs you, Working, Running and Ready. A name opens its workspace and terminal. An agent that waits on a prompt shows its question in place; the answer is typed into its terminal only if the same prompt is still there, a form's next question follows, and an answer that lasts says so. Under it is the machine's queue with Start queue and the parallel limit. When the panel is narrower than 860 px the list folds behind an Agents button that carries the number of waiting agents, and opens over the conversation. The option list is shared with the decision card (`chiefDom.optionList`).

_Captured: 2026-12-20 · 8 file change(s)_

---
## T10 — The Chief leaves the terminals on this Mac

`chiefLane.js` now keeps the row, the machine menu and the terminal Chief of servers; this Mac never gets a lead terminal and the manager no longer starts one. The row shows what the selected Chief does, lights while the Chief is on screen, and carries the number waiting over every machine. The number, the same one under the crown in the collapsed strip, and the notice's Decide open `chief/chiefPeek.js`: the dock's own cards beside the sidebar, with edits shared between the two. The notice goes away by itself once its card is decided (`notify` now returns a function that takes a toast away). Needs you leaves out the cards that answer an agent's prompt, since that agent is listed itself. The Queue view links to the Chief; guide and README say how it works now. `ptyManager` still knows a local lead terminal; nothing asks for one, and the server side of the same code is in use.

_Captured: 2026-12-20 · 19 file change(s)_

---
## T11 — The Chief's conversation on Frame Server

`src/server/lead.js` builds the conversation host beside its leadHost and serves every method of `shared/chiefChat` as `chief.<method>`, with `chief.event` and `chief.state` sent to every connected desktop. Sessions, their logs and `chief-chats.json` are in the server's home, so the conversation goes on without a desktop and is there after a restart. Cards of both kinds of Chief go through `lead.approvals` and `lead.decide`, which now takes the reason for a rejection. The first message of a server run marks queue items whose terminal is gone as interrupted, as `lead.start` does. The server stops the conversation before its leadHost, so cards that end then still leave their line.

_Captured: 2026-12-20 · 3 file change(s)_

---
## T12 — A server's Chief in the window

`leadManager.js` routes CHIEF_CALL by server, turns `chief.*` events and the approvals of a conversation into this Mac's project path, and asks each server once per connect whether it has the conversation. Terminal ids stay the server's own; the window already maps them. Servers stay listed while they are away: the segment, the row and the message box say whether Frame is reconnecting or the server is disconnected, cards stay readable and cannot be decided. `chiefChats.js` remembers the last event seen of each server's Chief, also over a restart of Frame, and the conversation marks the rest with 'While you were away'. A terminal is opened only on servers without the conversation; its Start card and the segment's tooltip say that an update brings the screen.

_Captured: 2026-12-20 · 9 file change(s)_

---
## Follow-up — The Chief runs in auto mode

The Chief stopped to ask the user before it looked at files outside the project. A terminal Chief ran in the permission mode the user's Claude Code starts in (mostly auto), while the session layer pins every session to `--permission-mode default`. A session policy now carries a `mode`, `default` or `auto` and nothing looser, and the Chief's policy (`chiefChat.POLICY`) is `auto`, on the desktop and on Frame Server.

This overturns `agent-chat-sessions` D1 and D9 for the Chief only: a tool the CLI would prompt for is judged by the CLI and no longer reaches the host. Other hosts keep `default`. Write, Edit and NotebookEdit stay denied, and what the Chief's own tools ask for is still `leadHost`'s in both send modes. Accepted with it: the Chief can write files through Bash without asking, held back only by its role text, as it was in a terminal.

Checked live on Claude Code 2.1.353: a read outside the folder asks in `default` and runs in `auto`; AskUserQuestion still reaches the host in `auto`; a conversation begun in `default` continues in `auto` on `--resume`. Not checked: whether a command that auto mode blocks raises a card or is only refused to the Chief.

_Captured: 2026-12-20 · 9 file change(s)_

---
