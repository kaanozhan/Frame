# Agent chat sessions without a terminal

## Problem
Every agent Frame runs today is an interactive CLI (Claude Code or Codex) in a node-pty terminal lane. Frame knows what the agent is doing only by reading its screen; the Chief's prompt answering, for one, is pinned to Claude Code's observed TUI and breaks when the TUI changes. Brief #2 asks for Shape to become a screen of Frame's own (the agent's proposal shown as parts, and a chat to discuss them) and for the same mechanism to carry Discuss and the Chief later. That needs the agent's turns as structured events and a way to send it messages and answer its tool calls. Nothing in Frame does this yet: there is no `claude -p` or stream-json use anywhere.

## Goal
A session layer that runs one agent conversation without a terminal, for any feature that hosts it. The host starts a session with a prompt, the working folder, its own tools and a permission policy. It receives the conversation as events (assistant text, tool use and results, questions with options, end of turn, errors) and can send the next user message, answer its own tools' calls, stop the session and resume it later. Shape (part `shape-chat-screen`) is the first host; Discuss and the Chief come later.

## Constraints
- Frame runs the user's own installed, unmodified `claude` binary, signed in by the user. Frame never shows a sign-in of its own and never reads, stores or passes on tokens. Not the Agent SDK: its documentation covers API-key auth only, so it is not covered by the "unmodified binary with your own subscription" allowance.
- The layer knows nothing about Shape, Discuss or the Chief. Prompt, tools, permission policy and folder come from the host.
- Keep the session logic in a pure core with a thin Electron shell (as `cloudShape.js` / `cloudShapeService.js`), so a Frame Server could run sessions later without the desktop.
- The CLI's headless protocol is pinned by tests on captured transcripts, the way `test/promptAnswer.test.js` pins captured screens. Re-capture when the CLI changes.
- Nothing is written into the user's repo; per-session files live under userData.
- Existing terminal lanes, the Chief and the queue keep working as they are.

## Success Criteria
- When a host starts a session with a prompt in a project folder, then Frame runs the installed `claude` in that folder with no terminal, and the host receives the agent's text, tool use and end of turn as events while it works.
- When the host sends a user message after a turn ends, then it arrives in the same conversation as the next turn.
- When the agent calls a tool the host defined, then the host receives the call and its input, and the agent receives the host's answer as the tool result.
- When the agent asks a question with options, then the host receives the question and its options as one event, and the user's pick goes back as the answer.
- When the agent tries a tool outside the session's permission policy, then it does not run unless the host allows it.
- When a session is stopped, or Frame quits, and the host resumes it, then the conversation continues with its earlier turns.
- When `claude` is missing or not signed in, then starting fails with a sentence the host can show, and Frame offers no sign-in of its own.
- When the CLI emits an event the adapter does not know, then the session keeps running and the event is logged, not shown.

## Out of Scope
- Any screen. The Shape screen and the chat view are part `shape-chat-screen`.
- Moving Discuss or the Chief onto sessions (later work).
- Running sessions for other people on a hosted server (needs Anthropic's commercial terms).

## Open Questions
- The headless route: `claude -p --input-format stream-json --output-format stream-json` has documented flags but no documented stdin message schema. Confirm it against the installed version, or pick another route that keeps the unmodified binary.
- How host tools reach the CLI: a per-session MCP server passed with `--mcp-config`, or another way.
- How questions and permission requests surface in headless mode (for example `--permission-prompt-tool`), and what happens to Claude's own AskUserQuestion there.
- The default permission policy: read and search only, read plus ask for anything else, or the CLI's own settings (question 4 of the "Brief Arayüzleri" artifact).
- Codex: in the first version with Claude, or later (question 6 of the artifact). If later, keep the adapter boundary shaped so it fits.
- Resume: rely on the CLI's session id and `--resume`, or also keep Frame's own event log so the view can redraw without the CLI.
- In remote mode, do sessions run on the connected Frame Server like terminals do, or on the desktop only.
