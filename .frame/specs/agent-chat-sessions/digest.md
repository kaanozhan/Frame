---
keywords: agent session, headless claude, stream-json, permission prompt tool, session relay, resume, no terminal
related: lead-agent, shape-chat-screen
---
Built a main-process runner for agent conversations without a terminal: the
user's own `claude -p --input-format/--output-format stream-json`, one process
per running session, in the session's folder. Host tools, permission requests
and AskUserQuestion reach Frame through one stdio MCP relay
(`session-mcp.js`, socket + per-session token, leadProtocol unchanged); the
permission tool is listed for the CLI but `--disallowedTools` hides it from
the model. Chosen over the Agent SDK (API-key auth only, CLI-embedding policy)
and over scraping a PTY; every protocol fact is pinned on captured 2.1.341
lines in `test/fixtures/claudeHeadless.js`. Resume is the CLI's `--resume` on a
Frame-assigned `--session-id`; Frame keeps its own `events.jsonl` to redraw a
session. Sign-in is only checked (`auth status --json`, verdict only) — Frame
never signs in or touches tokens. Deviation: `MCP_TOOL_TIMEOUT` (24 h) is set by
the Node host, not the Electron shell. Rules: hosts are main-process modules
calling `agentSessionsService` directly (no IPC); requests are answered by id;
any new CLI line type is decoded in `claudeHeadless.js` against a fresh capture.

Chain: spec.md → plan.md → tasks.md → outcome.md
