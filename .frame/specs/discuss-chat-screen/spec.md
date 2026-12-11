---
keywords: discuss screen, discussion chat, record discussion, host tool, chat view, agent session, brief discussion, proposal
related: shape-chat-screen, frame-cloud-brief-discussions, agent-chat-sessions
---
# Discuss chat screen

## Problem
Discuss opens a terminal lane. The proposal is talked over there, and the agent records what was settled by running a staged `record-discussion.js` that sends the summary through a file bus. That route has known weak points: the quoted heredoc assumes a POSIX shell, the command waits at most 30 seconds, and the prompt had to move to a file after a long paste was cut off (frame-cloud-brief-discussions T18). A discussion is a conversation, and a terminal is the wrong place for one. Shape now has a chat screen on headless Claude Code sessions (shape-chat-screen), and its chat view was built for Discuss to host next.

## Goal
With Claude Code as the AI tool, Discuss opens a Discuss screen instead of a terminal lane. The discussion runs in the background on the session layer (agent-chat-sessions) with today's discuss prompt. When the user agrees to record, the agent calls a host tool instead of running a command. Main validates the call, records it on the brief through the same write path the lane uses, and answers the tool with the result, so the agent tells the user what actually happened. The screen hosts the existing chat view with an adapter of its own. The brief's card and detail show that a discussion is in progress and lead back to it.

## Constraints
- The writes stay those of frame-cloud-brief-discussions: `brief.recordDiscussion`, `brief.decide`, and `brief.addAttachment` for a write-up link only. Never `brief.update`: the description is the user's (decided by the user, 2026-09-21).
- The prompt keeps today's rules. It records only on the user's yes. It keeps open only the questions that decide the proposal and leaves details as "can wait". With new comments it opens on them. Claude Code offers a claude.ai write-up at wrap-up. It never writes a local file. Only the recording instruction changes, from the command to the host tool.
- The token and the brief id stay in main. The renderer addresses a discussion by folder and brief number and never holds a session id (shape-chat-screen D14). Main validates every record as `validateRecordInput` does today (summary 1–10,000 characters, `http(s)` url only), and sets `provider` itself.
- Lane and screen share one record path, including the refusal mapping (`NOT_A_PROPOSAL`, `ALREADY_CLOSED`) and the write-up attached to Links, as `shapeParts` does for Shape.
- The chat view and the session layer stay Discuss-free. Discuss brings its own adapter, prompt and record handling (shape-chat-screen rule).
- A brief has one open session at a time, whatever its purpose (discuss or shape) and wherever it runs (lane or screen).
- Codex keeps the lane, because the session layer has only a Claude adapter (shape-chat-screen D4). The staged `record-discussion.js` and its bus stay: the Codex path uses them, and issued prompts name the command by absolute path.
- The discussion writes nothing into the user's repo. As with Shape, the session's policy denies `Write`, `Edit` and `NotebookEdit`.
- Agent text and summaries are shown as escaped plain text. Server refusals come back as sentences.

## Success Criteria
- When the user clicks Discuss on an open proposal with Claude Code as the AI tool, then the Discuss screen opens with the brief's number and title, the discussion starts in the background, and no terminal lane opens.
- When the agent asks a question with options, then the options can be clicked in the chat.
- When the user agrees to record, then exactly one `brief.recordDiscussion` is sent with the summary, the optional url and `claude` as provider. The chat then shows that it was recorded, and the brief's Discussions list shows the record without a manual refresh.
- When a record carries a write-up url, then it is also added to Links as "Discussion write-up (<date>)", as it is from a lane.
- When the server refuses a record or the input is invalid, then nothing is written and the agent receives the reason as a sentence.
- When the user leaves the screen and comes back through the brief, or Frame restarts, then the conversation is still there.
- While a discussion is open, then the brief's card and detail show it and lead back to it, and neither Discuss nor Shape starts a second session for that brief.
- When the default AI tool is Codex, then Discuss opens a lane as today. A lane opened before this ships keeps recording through its staged command.
- When the code is read, then `chatView`, `chatTranscript` and the session layer hold nothing Discuss-specific.
- The pure Discuss chat core (store, prompt, record-tool handling) and any new copy have unit tests under `node --test`.

## Out of Scope
- The Chief on the chat view.
- A Codex adapter for the session layer.
- Removing the staged `record-discussion.js` and its bus.
- Local HTML or Markdown summary files.
- Discuss on work briefs.
- Markdown rendering in the chat view.

## Open Questions
- Where the screen lives: a Discuss panel of its own beside `cloudShape`, or one brief chat screen that hosts both Shape and Discuss.
- How a record is confirmed: the agent calls the tool on the user's typed yes (as today), or the agent proposes a summary that the screen shows with a Record button, like Shape's Approve.
- What the screen shows beside the chat: the brief and the records made in this conversation, or the chat alone.
- Move to Work: offered on the screen once a record exists (and does it end the session), or only on the card and detail as today.
- Re-discuss after new comments: resume the earlier conversation, or start a new session whose prompt carries the records, as today.
- Does the claude.ai write-up still work in a headless session, that is, does the session see the user's artifact tools. If not: drop the offer on the screen, or keep the lane for it.
