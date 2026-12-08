# Plan — Agent readiness when the terminal never goes quiet

## Architecture

### Resolved plan-time decisions

Business:

- **B1 · The readiness signal** (asked; new evidence since the spec was written). **Chosen:** both.
  - Claude Code's own OSC 7501 program-status report (`idle` / `working` / `blocked`) decides a Claude lane's status the moment it arrives. The Chief has relied on it since lead-agent D7.
  - For any CLI that sends no report, the existing 1.8 s quiet rule stays, but the cursor-report chatter no longer resets its clock.

  **Rejected:**
  - Only filtering the chatter, as the spec was written. That keeps a timing heuristic tied to TUI behaviour as the only signal.
  - Only the report. Other CLIs would get no fix if they start the same loop.

  This changes the spec's Goal 1 from "chatter filtering is the fix" to "chatter filtering is the fallback". Goals 2–4 stand.
- **B2 · A screen-based readiness signal** (the spec's second open question; silent). **Not adopted:** the report replaces it. Screen fingerprints stay what they are today: agent *detection* for Windows and wrapper processes (Goal 3), never readiness.
- **B3 · Flow mode.** Step by step (no `flow_mode` recorded; the user drives the phases).

Technical:

- **T1 · Where it runs** (asked). **Chosen:** in the renderer, in `laneStatus`, with every rule in a new pure module `src/shared/laneSignals.js`.
  - `TERMINAL_OUTPUT_ID` already carries each chunk's `data` for local terminals and for server terminals alike, so one place sees both.
  - **Rejected:** `ptyManager` in main, where server terminals' output takes another path and the logic would be split.
- **T2 · Reading the report** (silent). `laneStatus` keeps one `programStatus.createScanner()` per lane and only *observes*. The renderer never answers a `ESC]7501;?` probe; the PTY owner does (`ptyManager.noteProgramStatus`, the server's own ptyManager — lead-agent). The report's mapping reuses `leadRules.mapProgramState`:
  - ready → `agent-input`
  - working → `agent-working`
  - approval → `agent-approval`
- **T3 · Ready means the input box is live** (silent). A report-based `agent-input` also needs the program's bracketed-paste mode on, when the program has declared one (DEC 2004, read by the same scanner). This is the gate the Chief's deliveries use (lead-agent D14), so a prompt is never pasted before Claude's input accepts it.
- **T4 · What counts as chatter** (silent; measured). A chunk with no printable character left after removing escape sequences (CSI, OSC, other ESC sequences) and control characters. It does not move the quiet clock and does not flip a quiet lane to `agent-working`.
  - Measured on Claude Code 2.1.339 at idle through a real xterm: 39 of 41 chunks were `ESC[?6n` alone; the other 2 were cursor-move and erase-line redraws with no text.
  - A working agent always prints text: spinner glyphs, the timer, tool output.
- **T5 · A stale report** (silent). A report is dropped when the shell is back in the foreground, so a later CLI in the same lane starts clean. This is `ptyManager.agentStatus`'s rule. The `agent-dispatch` follow-up still holds: a killed CLI drops to `idle` on the next process poll.
- **T6 · Agent fingerprints** (silent). `AGENT_PATTERNS` moves into `laneSignals` and gains the current TUI's own lines: the mode line `⏵⏵`, `? for shortcuts`, `shift+tab to cycle`. It never matches `❯` alone, because shell prompts such as Starship use it. The old frame patterns stay for older CLIs.
- **T7 · Tests** (asked). Pure logic only. `test/laneSignals.test.js` replays captured Claude Code 2.1.339 streams through the lane model: idle with the cursor loop, a working turn, a permission prompt. It also checks the chatter rule and the fingerprints on captured screens.
  - Streams are captured from a real CLI in a neutral temp folder and scrubbed of user, account and path details before they are committed under `test/fixtures/`.
- **T8 · Unchanged** (silent): `agentDispatch._waitForAgentReady`, its 15 s budget and approval handling (#222), `terminalInput.js` and the reply path, and the status vocabulary and its consumers (the spec's constraints).
- **T9 · Footprint note** (silent). `src/renderer/laneStatus.js` is in the footprint of audit-q3-performance-resources, still marked `implementing`. All ten of its tasks are completed and its `laneStatus` changes (timestamp-based quiet, init-once) are already in the code. Nothing collides.

### The lane model (pure, `laneSignals`)

```
createLaneModel() → {
  feed(chunk, now)          // scanner: latest main-session report + paste mode; content clock
  forget()                  // drop the report (the shell is back in the foreground)
  snapshot() → { report, pasteMode, lastContentAt }
}
isChatter(chunk) → boolean
statusFrom({ agentMode, shellForeground, report, pasteMode, quietFor, quietMs, approvalOnScreen, active })
  → 'agent-input' | 'agent-working' | 'agent-approval' | 'running' | 'idle'
AGENT_PATTERNS, isAgentScreen(tail)
```

How `statusFrom` decides:
1. Not in agent mode: as today, `running` for a non-shell foreground, `idle` at the shell.
2. Agent mode with a report:
   - the report decides, through `mapProgramState`;
   - `agent-input` waits for paste mode when one was declared.
3. Agent mode without a report:
   - quiet for `QUIET_MS` of *content* → `agent-approval` if `APPROVAL_PATTERNS` match on screen, else `agent-input`;
   - otherwise `agent-working`.

`laneStatus` keeps its entries, timers, process data and emissions. It feeds each chunk to the lane's model, moves `lastActivityAt` only on content, and asks `statusFrom` on output, on the quiet timer and on process changes.

## Files

- `src/shared/laneSignals.js` — **New.** Chatter rule, per-lane model (report, paste mode, content clock), status decision, agent screen fingerprints. Pure.
- `src/renderer/laneStatus.js` — **Modified.** Feeds chunk data to a per-lane model; the quiet clock counts content only; a report decides at once; the report is dropped at the shell; fingerprints come from `laneSignals`.
- `test/laneSignals.test.js` — **New.** Fixture replays (idle with the cursor loop → `agent-input`, working → `agent-working`, permission → `agent-approval`), chatter rule, paste-mode gate, stale report, fingerprints old and new.
- `test/fixtures/claudeStreams.js` — **New.** Captured Claude Code 2.1.339 chunk streams and screens, scrubbed.

## Footprint

- src/shared/laneSignals.js
- src/renderer/laneStatus.js
- test/laneSignals.test.js
- test/fixtures/claudeStreams.js

## Dependencies

None.

## Sequencing

1. **Capture the fixtures.**
   - Record Claude Code 2.1.339 through a real xterm in a neutral temp folder: idle with the cursor loop, one short working turn, a permission prompt. Each is a list of `{ t, data }` chunks plus the final screen text.
   - Scrub user, account and path details; save as `test/fixtures/claudeStreams.js`.
2. **The pure rules.**
   - Add `src/shared/laneSignals.js`: `isChatter`, `createLaneModel`, `statusFrom`, `AGENT_PATTERNS` / `isAgentScreen`.
   - Add `test/laneSignals.test.js`, which replays the fixtures and pins the chatter rule, the paste-mode gate, the stale-report drop and both fingerprint generations.
3. **Wire `laneStatus`.**
   - Feed `TERMINAL_OUTPUT_ID` data to a per-lane model and count only content toward `lastActivityAt`.
   - Decide through `statusFrom` on output, on the quiet timer and on process changes.
   - Drop the report when the shell is back in the foreground.
   - Use `laneSignals`' fingerprints.
