# Outcome — Agent readiness when the terminal never goes quiet

## T01 — Capture Claude Code 2.1.339 streams

Recorded Claude Code 2.1.339 through `xterm-headless` + `node-pty` (queries answered as Frame's renderer does, OSC 7501 probes as ptyManager does) in a new temp folder with `--permission-mode default`: a cold start whose "trust this folder?" dialog reports `blocked:kind=permission` and turns `idle` at ~0.7 s, 12 s of idle loop, a one-word working turn (`working` → `done`) and a `mkdir` permission prompt (`blocked:kind=permission`, cut before it was answered). Saved as `test/fixtures/claudeStreams.js` (19.5 KB) with the folder scrubbed to `/tmp/demo-project` and the plan name to "Claude Plan"; a scan found no user name, home path, host, e-mail or temp path. In the idle tail all 56 chunks are text-free (54 `ESC[?6n`) and the longest raw gap is 1.63 s, so today's 1.8 s rule never fires; the recording script stayed in the scratchpad, not the repo.

_Captured: 2026-12-08 · 1 file change(s)_

---

## T02 — Chatter rule and lane model

Added `src/shared/laneSignals.js` with `isChatter` (no printable character left once CSI, OSC, DCS/SOS/PM/APC and two-byte escapes and C0 controls are removed) and `createLaneModel()`, which feeds `programStatus`'s scanner (observe only) for the last main-session report and bracketed-paste mode, keeps a content-only `lastContentAt`, and holds back an escape split across chunks so its tail never reads as text; `forget()` clears the report, paste mode and carry. Seven tests in `test/laneSignals.test.js` run on the T01 recordings: every idle chunk after readiness is chatter, the cold start ends `idle` with paste on, the working turn reports `working` → `done`, the permission prompt `blocked/permission`, plus the split-escape and subtask-report cases.

_Captured: 2026-12-08 · 2 file change(s)_

---

## T03 — The status decision

Added `laneSignals.statusFrom()` and `QUIET_MS`: outside agent mode `running`/`idle` as before; with a report, `mapProgramState` decides at once (blocked → approval, working → working, ready → input unless the program declared bracketed paste off); without a usable report, `QUIET_MS` of no *content* → input, or approval with a prompt on screen. Replaying the 2.1.339 cold start every 50 ms: working at 92 ms, approval for the trust dialog at 142 ms, input at 692 ms (Claude turns paste off at 609 ms with `clear` and on again at 685 ms, so the gate holds readiness until the input box is live), and it stays input through the loop; with the reports stripped, the quiet rule alone reaches input at 2.5 s. A lane with no content yet counts as quiet since it was created — laneStatus passes that time (T05). Five more tests in `test/laneSignals.test.js`.

_Captured: 2026-12-08 · 2 file change(s)_

---

## T04 — Agent fingerprints for the current TUI

Moved `AGENT_PATTERNS` from `laneStatus.js` into `laneSignals` with `isAgentScreen(tail)`, and added the current Claude Code TUI's mode line: `? for shortcuts`, `(⏵⏵|⏸) <name> mode on` and `shift+tab to cycle`; the old frame patterns stay. `laneStatus` imports both (its `AGENT_PATTERNS` export is unchanged) and uses `isAgentScreen` in the Windows/wrapper detection paths. Tests: all three recorded 2.1.339 screens are agents — a fresh idle one matches none of the old patterns — an old-frame screen still is, and Starship-style `❯` prompts and plain shell prompts are not.

_Captured: 2026-12-09 · 3 file change(s)_

---

## T05 — Wire laneStatus to the lane rules

`laneStatus` now feeds each `TERMINAL_OUTPUT_ID` chunk's data to a per-lane `createLaneModel()`: a chunk carrying a report is decided at once, chatter returns without touching `lastActivityAt` or the quiet timer, and content keeps the throttled re-check and the timer; `_classifyQuiet` and these paths all go through one `_decide()` (`statusFrom` with the lane's age as the quiet start when no content was seen), `QUIET_MS` comes from `laneSignals`, and a shell foreground on Unix forgets the report. Two changes beyond plan.md: `statusFrom` keeps a non-agent lane `running` while output flows (as `_onOutput` did, before the process poll names the command), and a process update decides at once when the program has reported, so a ready Claude does not wait out the quiet timer (`isChatter` also treats chunks over 4 KB as content without scanning). Driving the real module with a stubbed `ipcRenderer` and the recorded cold start, the lane reaches `agent-input` with `agentName` claude at 1.2 s (the process poll), while main's `laneStatus` stays `agent-working` and the dispatch would time out; a full session read working → input → approval → idle on exit — the live app was not run.

_Captured: 2026-12-09 · 3 file change(s)_

---
