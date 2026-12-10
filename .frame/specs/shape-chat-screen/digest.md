---
keywords: shape screen, shaping chat, propose_parts, approve, chat view, agent session host, brief shape
related: agent-chat-sessions, frame-cloud-brief-shape, frame-cloud-roles
---
With Claude Code as the AI tool, Shape now opens a Shape screen (a center panel, `cloudShape`, lighting the Briefs row) instead of a terminal lane: a chat with the shaping agent beside the parts it proposes. The agent runs on the session layer as host `shape` (`cloudShapeChatService.js`, pure core `cloudShapeChat.js`) and proposes through the `propose_parts` host tool, which answers at once so the chat keeps taking change requests. Approve sends only the revision on screen; main writes its own stored copy through `cloudShape.shapeParts`, the same write path as the lane, then tells the agent and stops the session after that turn.

Rejected: holding the tool call until Approve (the layer refuses `send` mid-turn), an editable card (two writers), Open in terminal (splits the conversation), Claude for every tool (Codex keeps the lane, D4), and a generic session IPC (the renderer names chats by folder and number only).

The chat is host-neutral, for Discuss and the Chief later: `chat/chatTranscript.js` (pure, events → items) and `chat/chatView.js` (DOM, adapter, plain text only). The lane prompt's text is unchanged; both prompts compose `briefBlock` / `readAndDecideSteps` / `partFieldLines`. Shaping cannot write files (`SHAPE_POLICY` denies Write/Edit/NotebookEdit).

Rules: a new host of the chat view brings its own adapter and leaves `chatView` brief-free. Any Shape write goes through `shapeParts`. Approve is checked against `approveRefusal` (revision, not mid-turn).

Open follow-ups: main does not refuse a lane Shape for a brief with an open chat (that check is renderer-side), and shaped chats linger in `chats.json` until the 90-day prune.

Chain: spec.md → plan.md → tasks.md → outcome.md
