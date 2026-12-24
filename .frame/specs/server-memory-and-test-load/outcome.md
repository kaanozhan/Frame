## T01 — OOM policy in the service unit

Added `OOMPolicy=continue` to the unit `write_unit` writes in `scripts/install-frame-server.sh`, with a comment naming why and that systemd before 243 ignores it. Extended `test/installScript.test.js` with three stub-systemd cases and one line in the real-systemd case that reads the policy back from systemd. No deviation from the plan.

_Captured: 2026-12-24 · 2 file change(s)_

---

## T02 — procTable: the ps table rules

Added the pure `src/shared/procTable.js` (`parseRows`, `sessionMembers`, `treeRssKb`) and `test/procTable.test.js`. Rows with any non-integer cell are dropped, which makes the session sweep a no-op on macOS by construction. No deviation from the plan.

_Captured: 2026-12-24 · 2 file change(s)_

---

## T03 — Archive hook in workspaceManager

Added `setArchiveHook` to `src/main/workspaceManager.js`; `archive` awaits the hook after the dirty and head-off gates and before removal, and on the folder-already-gone branch. A throwing hook is logged and the archive goes on. `test/workspaceArchiveHook.test.js` proves the order against a real repo. No deviation from the plan.

_Captured: 2026-12-24 · 2 file change(s)_

---

## T04 — closeWorkspace on the server, with the leftover sweep

Added `getShellPid` to `src/main/ptyManager.js`, and to `src/server/terminals.js` a shared `destroy`, `closeWorkspace` and the exported `sweepSessions` (Linux: poll `ps` up to 2 s, then SIGKILL what is left in the closed sessions). `setup` takes an optional `sweep` so `test/serverTerminalsClose.test.js` injects it; that parameter is the one addition to the plan. `closeWorkspace` never targets `main` or a home terminal.

_Captured: 2026-12-24 · 3 file change(s)_

---

## T05 — Frame Server sets the archive hook

Wired the hook: `src/server/projects.js` takes an optional `terminals` and sets `setArchiveHook` to `terminals.closeWorkspace`; `src/server/index.js` passes it. Added the wiring case to `test/workspaceArchiveHook.test.js` (T03's file) rather than a new test file. Otherwise as planned.

_Captured: 2026-12-24 · 3 file change(s)_

---

## T06 — machineNote: the worker rule and the note's wording

Added the pure `src/shared/machineNote.js` (`suggestWorkers`, `facts`, `startNote`, `runHeader`, `withNote`) and `test/machineNote.test.js`. The note is a single paragraph, states that it does not ask for tests before its "if you run tests, a build or a type-check" condition, and names cores, memory, the worker maximum, the command and its wait. No deviation from the plan.

_Captured: 2026-12-24 · 2 file change(s)_

---

## T07 — heavyJobRules: lock, memory verdict, wording, records

Added the pure `src/shared/heavyJobRules.js` and `test/heavyJobRules.test.js`. Beyond the plan's list it also holds `waitSeconds`, `parseLock`, `sameLock`, `noLockLine` and `summaryLine`, which the runner would otherwise carry untested. A lock is `held` while its wrapper or its job lives; the memory verdict is `confirmed` (counter went up) or `likely` (SIGKILL / 137).

_Captured: 2026-12-24 · 2 file change(s)_

---

## T08 — frame-server heavy: the heavy-job command

Added `src/server/heavyJob.js` and the `heavy` subcommand in `src/server/bin/frame-server`; `test/heavyJob.test.js` runs it for real (header, exit code, two at once, wait limit, dead and half-dead holders, SIGKILL advice, record, signals, clean `git status`, the launcher). One addition to the plan: `FRAME_HEAVY_POLL_MS`, an undocumented knob so the tests do not wait 2 s per poll. The `confirmed` memory verdict needs a real cgroup OOM kill and is covered only in the pure rules; it is a field check on a server.

_Captured: 2026-12-24 · 3 file change(s)_

---

## T09 — machine.note on Frame Server

Added `src/server/machine.js` (`current`, `note`, `heavyCommand`, method `machine.note`) and registered it in `src/server/index.js`; `test/serverMachine.test.js` runs the command the note names. The answer also carries `waitMinutes`, read from the same rule the command uses. No other deviation.

_Captured: 2026-12-24 · 3 file change(s)_

---

## T10 — Server Chief and queue starts carry the note

Added `adapter.startNote` in `src/server/lead.js` and its use in `leadHost.startAgent`; a missing, empty or throwing `startNote` leaves the prompt as it is. Deviation: `withNote` (T06) now appends the note on the same line after one space, not after a blank line, because a prompt typed outside bracketed paste would turn the line break into a key press. `test/leadHost.test.js` and `test/machineNote.test.js` cover both.

_Captured: 2026-12-24 · 5 file change(s)_

---

## T11 — Desktop prompts to a server workspace's lane carry the note

Added `WORKSPACE_MACHINE_NOTE`, `workspaceManager.machineNote` (the `provision` pattern, 3 s limit) and one block in `agentDispatch.dispatch()` that appends the note for a server terminal in a workspace. Tighter than the plan: the renderer asks only when the terminal id is a server terminal's, so local workspaces cause no IPC call at all. Cases added to `test/serverArchived.test.js` and `test/chiefStart.test.js`.

_Captured: 2026-12-24 · 5 file change(s)_

---

## T12 — README: memory and test load

Documented the four parts in `src/server/README.md`: a new "Memory and test load" section, the `heavy` row in the command table, the record file and the lock in the Files table, and the `machine.note` method. It names the hand-run `frame-server update` edge. No deviation from the plan.

_Captured: 2026-12-24 · 1 file change(s)_

---

