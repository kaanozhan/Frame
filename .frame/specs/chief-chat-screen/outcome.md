## T01 — Session layer for a long-lived host

Extended the session layer for a host whose conversation lives for weeks: `instructions` at start (`--append-system-prompt`), `resume(id, { tools, policy })`, `send(id, text, { origin, preface })` and `annotate(id, name, data)`, logged as `{ type: 'host' }` events. A live check on Claude Code 2.1.353 showed that a resumed conversation ignores new instructions (the appended prompt and MCP instructions alike) and only lists tools anew, so the layer refuses to pretend otherwise: a changed role travels as a `preface`, which reaches the agent and stays out of the log.

_Captured: 2026-12-20 · 7 file change(s)_

---
## T02 — The Chief's host without a terminal

`leadHost` now also serves a Chief that is a conversation: `registerChat` with an inbox, `callTool`, `instructions(projectPath, { chat })`, `queuePrompt`, and the user's own `readPromptFor` / `answerFor`. Refusals, modes and approvals are the same code for both kinds. A rejection carries a reason into the tool result; when the call had already returned `pending_approval`, the reason goes into the session as a message. `onApprovalSettled` reports every end of an approval, cancellations with why. Added beyond the plan: a tool call can be abandoned (`gone()`), so `terminal_wait` ends when the user presses Stop instead of keeping its terminals out of the notes for up to five minutes.

_Captured: 2026-12-20 · 5 file change(s)_

---
