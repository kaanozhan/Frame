# Outcome — Agent readiness when the terminal never goes quiet

## T01 — Capture Claude Code 2.1.339 streams

Recorded Claude Code 2.1.339 through `xterm-headless` + `node-pty` (queries answered as Frame's renderer does, OSC 7501 probes as ptyManager does) in a new temp folder with `--permission-mode default`: a cold start whose "trust this folder?" dialog reports `blocked:kind=permission` and turns `idle` at ~0.7 s, 12 s of idle loop, a one-word working turn (`working` → `done`) and a `mkdir` permission prompt (`blocked:kind=permission`, cut before it was answered). Saved as `test/fixtures/claudeStreams.js` (19.5 KB) with the folder scrubbed to `/tmp/demo-project` and the plan name to "Claude Plan"; a scan found no user name, home path, host, e-mail or temp path. In the idle tail all 56 chunks are text-free (54 `ESC[?6n`) and the longest raw gap is 1.63 s, so today's 1.8 s rule never fires; the recording script stayed in the scratchpad, not the repo.

_Captured: 2026-12-08 · 1 file change(s)_

---
