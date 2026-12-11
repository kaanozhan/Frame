---
keywords: discuss screen, discussion chat, record discussion, propose_record, timeline, re-discuss, chat view, agent session
related: shape-chat-screen, frame-cloud-brief-discussions, agent-chat-sessions
---
With Claude Code as the AI tool, Discuss and Re-discuss now open the Discuss screen instead of a terminal lane. It is a center panel, `cloudDiscuss`, which keeps the Briefs row lit. Codex keeps the lane.
- The agent runs on the session layer as host `discuss`: `cloudDiscussChatService.js` over the pure core `cloudDiscussChat.js`.
- The agent proposes a summary through the `propose_record` host tool, which is answered at once. The summary shows on a record card, and Record sends only its revision.
- Main writes its own stored copy through `cloudDiscussions.recordSummary`, the lane's write path, then pushes `CLOUD_BRIEF_DISCUSSION_RECORDED` and tells the agent.

Beside the chat is a timeline of the brief's records and comments, newest first, read from `CLOUD_BRIEF_GET` via `copy.discussTimeline`. A new comment carries "Ask about this" while the discussion is open; main frames it as data. Once the discussion has ended, the comment carries "Re-discuss from this", which starts a new discussion with the prompt opening on that comment.

End keeps the conversation readable with its composer locked; the next discussion folds it above itself.

Rejected alternatives:
- the agent recording on a typed "yes";
- timeline B (chapters) and C (one endless conversation);
- always a new session for a new comment;
- Move to Work in the screen header;
- a shared screen shell with Shape;
- the claude.ai write-up on the screen. That would need the user's MCP servers; the session stays Frame-tools-only.

Rules:
- A brief holds one open session whatever its purpose. The lane refuses `discussionOpen`, and the panel ends the open discussion after Move to Work and before Shape (`endDiscussion`).
- Lane and screen prompts share `discussPreamble` / `discussOpener` / `discussSteps`. The lane prompt's text is pinned by hash.
- Every record goes through `recordSummary`.

Deviations:
- Move to Work stays beside "Discussing" once something is recorded.
- "Re-discuss from this" is hidden when the brief is no longer an open proposal.
- The screen and the panel (T06–T09) were not run in the app.

Chain: spec.md → plan.md → tasks.md → outcome.md
