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
