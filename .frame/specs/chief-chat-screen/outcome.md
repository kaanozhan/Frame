## T01 — Session layer for a long-lived host

Extended the session layer for a host whose conversation lives for weeks: `instructions` at start (`--append-system-prompt`), `resume(id, { tools, policy })`, `send(id, text, { origin, preface })` and `annotate(id, name, data)`, logged as `{ type: 'host' }` events. A live check on Claude Code 2.1.353 showed that a resumed conversation ignores new instructions (the appended prompt and MCP instructions alike) and only lists tools anew, so the layer refuses to pretend otherwise: a changed role travels as a `preface`, which reaches the agent and stays out of the log.

_Captured: 2026-12-20 · 7 file change(s)_

---
