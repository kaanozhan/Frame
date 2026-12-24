## T01 — The record, ready for a server

Extended `sessionRestoreStore.js` (`place`, `awaiting` claims, observed reports, `applyResumed` / `applyRelease` / `applyDrop`, caps as options) and `sessionRestore.js` (`init` options and the calls the server's restore uses). The desktop passes no options, and a test pins that its record and plan carry none of the new fields. No deviation from the plan.

_Captured: 2026-12-24 · 3 file change(s)_

---

## T02 — Reading the sessions without a hook

Added `src/server/sessionProbe.js` and `test/sessionProbe.test.js`. Beyond the plan, the probe remembers every Codex process that shared a folder with another (outside Frame's terminals too, on Linux), so a finished neighbour's newer thread is never taken for this one's. Limit: after `/new` in a folder where two Codex ran, the earlier thread stays recorded unless Codex's hook is trusted there.

_Captured: 2026-12-24 · 2 file change(s)_

---

## T03 — The restore's rules

Added the pure `src/server/restoreRules.js` and `test/serverRestoreRules.test.js`. Three unclean ends within an hour stop the automatic resume; a clean stop, a quiet hour or another version clears the count. No deviation from the plan.

_Captured: 2026-12-24 · 2 file change(s)_

---

## T04 — Quiet notes and re-tied queue items

Added `holdNotes`, `trackQueueTerminal` and `queueTerminalLost` to `src/main/leadHost.js` and `rebindTerminals` to `src/shared/queueRules.js`, with tests. Nothing calls them on the desktop. No deviation from the plan.

_Captured: 2026-12-24 · 4 file change(s)_

---

