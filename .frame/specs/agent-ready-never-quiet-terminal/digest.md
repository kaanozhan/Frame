---
keywords: agent ready, laneStatus, agent-input, cursor position report, OSC 7501, dispatch timeout, prompt not sent, laneSignals
related: agent-dispatch, terminals-home-agents, lead-agent, audit-q3-cross-platform, resize-storm-watchdog
---
Every cold-start dispatch (spec page buttons, task ▶, Home Start) failed with "didn't become ready — prompt not sent". A lane read `agent-input` only after 1.8 s with no output. An idle Claude Code (checked on 2.1.337 and 2.1.339) asks the terminal for its cursor position several times a second, so the longest gap was about 0.2–1.6 s and readiness never fired.
- New pure `src/shared/laneSignals.js`:
  - `createLaneModel` reads Claude's own OSC 7501 report and bracketed-paste mode with the Chief's `programStatus` scanner. It only observes and never answers probes.
  - `isChatter`: a chunk with no printable text after escapes are removed is not activity.
  - `statusFrom`: the report decides at once. Ready waits until paste is on. Without a report, the content-only quiet rule applies.
  - `isAgentScreen`: the current TUI's mode line plus the old frame, never `❯` alone.
- `laneStatus` feeds every chunk to it. It forgets the report when the shell is back in the foreground, and decides at once on a process update once the program has reported.
Why: the user chose both signals. Claude's report is authoritative (the Chief has used it since lead-agent D7), and the chatter filter keeps the quiet rule working for CLIs without a report. Rejected: chatter filtering alone (the spec as first written); a screen-based ready signal; doing the work in main (server terminals take another path there).
Result: replaying a recorded 2.1.339 cold start through the real module gives ready at 1.2 s, while main's version never got there. A session reads working → input → approval → idle. `npm test`: 2,590 pass. The live app was not run.
Rules: re-record `test/fixtures/claudeStreams.js` when Claude Code's screens or reports change, scrubbed of paths and account names. Keep the renderer observe-only for OSC 7501.

Chain: spec.md → plan.md → tasks.md → outcome.md
