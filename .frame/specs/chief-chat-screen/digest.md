---
keywords: chief, chief screen, conversation, approvals, decision card, server chief, sidebar count, no terminal
related: lead-agent, agent-chat-sessions, shape-chat-screen, chief-single-point-of-contact, chief-delegation-without-the-queue, work-queue
---
Moved the Chief out of a terminal onto its own screen, one conversation per
project and machine, opened only from its sidebar row. `chiefChatHost.js` joins
two machine-neutral hosts, the agent session layer (words) and `leadHost` (what
a Chief may do), and adds no rule; the desktop and Frame Server each build one.
Overturns lead-agent's "a permanent terminal, started with one click": the first
message starts it. Waiting decisions are not history: they sit docked above the
message box, one card at a time, and the conversation keeps one line per
decision. The sidebar count opens the same cards in place (`chiefPeek.js`).
A server is reached as `chief.<method>`; one that answers "Unknown method" keeps
its terminal Chief, so `lead.*` and `chiefLane.js` stay for those. Terminal ids
in a conversation are the machine's own; `chiefTerminals.js` maps them.
Rules: the role text is fixed when a session starts, so a changed one goes in
front of the next message; Write, Edit and NotebookEdit are denied. The Chief
runs in Claude Code's auto mode (overturns agent-chat-sessions D1/D9 for it only).

Chain: spec.md → plan.md → tasks.md → outcome.md
