## T01 — Claude headless adapter, pinned on captured lines

Added `src/shared/claudeHeadless.js` (argv, stdin line, `decodeLine` into session events, permission/question replies, `parseAuthStatus`) and pinned it on Claude Code 2.1.341 lines captured through a stand-in `frame-session` server into `test/fixtures/claudeHeadless.js` (scrubbed), tested in `test/claudeHeadless.test.js`. Deviation from plan: `system/init` comes once per *turn*, not once per process, so the adapter emits `started` for every init and the host must keep only a process's first. `rate_limit_event` and `system/thinking_tokens` decode as `unknown`, as D11 intends.

_Captured: 2026-12-10 · 3 file change(s)_

---
