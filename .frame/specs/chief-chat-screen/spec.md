---
keywords: chief, chief screen, chat, conversation, approvals, waiting on you, send mode, server chief, sidebar
related: agent-chat-sessions, lead-agent, chief-single-point-of-contact, chief-delegation-without-the-queue, work-queue, sidebar-redesign-agent-desk, shape-chat-screen
---

# The Chief's own screen

## Problem
The Chief is the one place the user talks to about every agent of a project, yet it is a Claude Code terminal with Frame's controls laid over it. The approval cards cover the conversation they are about. A redraw drops an edit in progress. A decision leaves no trace once made. A rejection cannot say why. One click flips the send mode, with nothing saying what that allows. While the Chief works, the user cannot leave it a message Frame knows about. The user decided (2026-12-20) that the Chief should be a screen of Frame's own, as Shape became one, and chose direction A of the study: the conversation first.

## Goal
The Chief opens as a screen in the center, on this Mac and on each connected Frame Server:
- a conversation with the Chief;
- what waits on the user, docked above the message box, one card at a time;
- the project's agents and the queue at the side.

It is reached only from its row in the left sidebar. One spec, two stages: first this Mac, then the servers. Until the second stage, a server's Chief keeps its terminal.

## Constraints
- The Chief lives only in the left sidebar: no tab beside Home, no chip in the top strip (user, 2026-12-20).
- It runs on the session layer (`agent-chat-sessions`): the user's own signed-in `claude`, no sign-in or token handling in Frame. Shape and Discuss (PR #265) are not part of this work.
- One conversation per project and machine; nothing crosses between machines (`lead-agent` C4). The server stays the authority for its approvals, first decision wins.
- Everything the Chief may do stays decided in `leadHost`: the refusals, the two send modes, what always asks (a plain shell, a lasting permission), never a sign-in. Tools are still added through `leadHost.register()`.
- The Chief delegates and does not edit: Write, Edit and NotebookEdit are denied. Any other tool outside reading asks the user.
- Overturns `lead-agent`'s "a permanent terminal, started with one click": the first message starts the Chief.
- Agent text is drawn without ever becoming HTML. Only existing dependencies and design tokens, in both themes.

## Success Criteria
- When the user clicks the Chief row, then the center shows the Chief screen for the remembered machine; no terminal opens for it and the top strip has no Chief chip.
- When the user sends the first message, then the Chief starts and answers in the conversation, seeing the project's terminals.
- When the user sends a message while the Chief works, then it is shown as waiting, can be taken back, and goes out when the turn ends.
- When the user presses Stop, then the turn ends, and the next message continues the same conversation.
- When Frame restarts, then the conversation is there and the next message continues it.
- When the Chief asks to send, answer, delegate or start, then a card above the message box shows exactly what will happen; with several waiting, the user steps through them and an edit in one survives a change in the others.
- When the user decides, then the conversation keeps a line with what was decided and when; a rejection can carry a reason, and the Chief gets it.
- When something is cancelled before a decision, then the conversation says why.
- When the user opens the mode button, then they see what each mode asks and does by itself, and the mode changes only through an explicit button there, per machine.
- When an agent is named in the conversation or the side list, then clicking it selects its workspace and opens its terminal.
- When an agent waits on a prompt, then the side list shows its question and the user can answer it there.
- When something waits on the user, then the Chief row shows the count over every machine, also in the collapsed sidebar, and clicking the count lets the user decide without leaving the current workspace. The same prompt is not counted twice in Needs you.
- When a server runs a version with this feature, then its Chief has the same screen and keeps working while the Mac is away; after a reconnect the conversation shows what happened meanwhile.
- When a server is not connected, then its conversation stays listed as reconnecting and nothing can be sent or decided there.
- When a server runs an older version, then its Chief keeps working as a terminal and the screen says an update brings the new one.

## Out of Scope
- Moving Shape or Discuss; merging PR #265.
- Choosing the Chief's model or agent (Codex), a list of past conversations, several conversations at once.
- Attaching files or images to a message.
- New Chief tools, changes to the queue's rules or to what each mode allows.
