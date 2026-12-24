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

