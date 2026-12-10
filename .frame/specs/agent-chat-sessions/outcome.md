## T01 — Claude headless adapter, pinned on captured lines

Added `src/shared/claudeHeadless.js` (argv, stdin line, `decodeLine` into session events, permission/question replies, `parseAuthStatus`) and pinned it on Claude Code 2.1.341 lines captured through a stand-in `frame-session` server into `test/fixtures/claudeHeadless.js` (scrubbed), tested in `test/claudeHeadless.test.js`. Deviation from plan: `system/init` comes once per *turn*, not once per process, so the adapter emits `started` for every init and the host must keep only a process's first. `rate_limit_event` and `system/thinking_tokens` decode as `unknown`, as D11 intends.

_Captured: 2026-12-10 · 3 file change(s)_

---
## T02 — Pure session core

Added `src/shared/agentSessionCore.js`: start validation, host-tool and policy checks, the `sessions.json` store with 90-day pruning and `settleOnLoad`, `nextStatus`, `parseEventLog` and the reason sentences, tested in `test/agentSessionCore.test.js`. Beyond the plan's list it adds `unknownRequest` (an answer to a request already settled), `publicSession`, and refuses policy rules starting with `-` so a rule can never become a CLI flag.

_Captured: 2026-12-10 · 2 file change(s)_

---
## T03 — Session MCP relay

Added `src/templates/agentSession/session-mcp.js`, `lead-mcp.js`'s shape with `FRAME_SESSION_SOCKET`/`FRAME_SESSION_TOKEN`, server name `frame-session` and a host-neutral unreachable message, on `leadProtocol.js` unchanged; tested in `test/agentSessionMcp.test.js` against a stub host, including a slow answer and the materialized copy. No deviation from plan.

_Captured: 2026-12-10 · 2 file change(s)_

---
## T04 — Session host: start, stream, send

Added `src/main/agentSessionHost.js` with start (validation, folder check, `auth status` pre-check, socket, materialized relay, 0600 `mcp.json`, spawn with `--session-id`), stream decoding into `events.jsonl` and host listeners, `send` (badRequest → notRunning → busy), `get`/`list`/`events`, plus `test/fixtures/fake-claude.js` and `test/agentSessionHost.test.js`. Deviations: `MCP_TOOL_TIMEOUT` is set by the host, not the Electron shell, so a server-run host has it too; a minimal `close()` landed here because the tests must end their processes (T05 adds the quit semantics); the relay's `call` answers unknown-tool until T06.

_Captured: 2026-12-10 · 3 file change(s)_

---
## T05 — Session host: stop, resume, exit, quit

Added `stop`, `resume` (preflight again, `--resume`, one launch for concurrent calls), exit handling (an unrequested exit gives an `exited` error and stays resumable; one after an in-stream sign-out just stops) and the quit semantics of `close()` to `src/main/agentSessionHost.js`, plus load-time pruning (folders included), settling and dead-token cleanup; six tests added to `test/agentSessionHost.test.js`. Beyond the plan: `resume` re-runs the folder and auth preflight, so a resume fails with the same sentences a start does.

_Captured: 2026-12-10 · 2 file change(s)_

---
## T06 — Session host: host tools, permissions, questions

Routed relay calls in `src/main/agentSessionHost.js`: host tools raise `tool_call` (answered by `answerToolCall`), `permission_prompt` raises `permission` or one `question` event (answered by `answerPermission` / `answerQuestion`), answers are logged, `get()` lists waiting requests, and a stop settles them so the relay never hangs. Tests in `test/agentSessionHost.test.js` cover S3–S5 through the real relay and a real file write that happens only when allowed. No deviation from plan; the policy rules in argv were already built by T01's `args()`.

_Captured: 2026-12-10 · 2 file change(s)_

---
## T07 — Electron shell and app wiring

Added `src/main/agentSessionsService.js` (userData base, Frame's binary for the relay, `envPath.childEnv()` for the CLI, re-exported host API that answers `unavailable` before init or after quit) and wired `src/main/index.js`: `init()` beside the window-independent services, `shutdown()` in `will-quit`. Deviations: `MCP_TOOL_TIMEOUT` comes from the host (see T04), not this shell; the `unavailable` answer is the shell's own, outside the core's reasons. Verified by syntax checks, a smoke load under a stubbed `electron`, and the session tests; the app itself was not launched.

_Captured: 2026-12-10 · 2 file change(s)_

---
