# Tasks — Agent chat sessions without a terminal

- T01 · Add the pure Claude headless adapter `src/shared/claudeHeadless.js` (argv, stdin encoding, stream-line decoding into session events, permission and question replies, auth-status parsing), pinned by Claude Code 2.1.341 lines captured into `test/fixtures/claudeHeadless.js` and tested in `test/claudeHeadless.test.js`
- T02 · Add the pure session core `src/shared/agentSessionCore.js` (store, 90-day prune, settle-on-load, status transitions, host-tool and policy validation, reason sentences) with `test/agentSessionCore.test.js`
- T03 · Add the stdio MCP relay `src/templates/agentSession/session-mcp.js` on `leadProtocol.js`, tested against a stub host in `test/agentSessionMcp.test.js`
- T04 · Add `src/main/agentSessionHost.js` start, stream and send (validation, `auth status` pre-check for notInstalled/signedOut, socket with short-path fallback, relay materialization, `mcp.json`, spawn, event log, subscribers, busy, unknown events logged once) with `test/fixtures/fake-claude.js` and `test/agentSessionHost.test.js`
- T05 · Add stop, resume with `--resume` and folderMissing, unexpected exit, `close()` and load-time settle and prune to `src/main/agentSessionHost.js`, extending `test/agentSessionHost.test.js`
- T06 · Route host tools, permission requests and questions through the relay in `src/main/agentSessionHost.js` (hidden permission tool, allow and deny rules in argv), extending `test/agentSessionHost.test.js`
- T07 · Add the Electron shell `src/main/agentSessionsService.js` (userData base, repaired PATH plus `MCP_TOOL_TIMEOUT`, Frame's node binary, re-exported host API) and wire its init and will-quit shutdown in `src/main/index.js`
