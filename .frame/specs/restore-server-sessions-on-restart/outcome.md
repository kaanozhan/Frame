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

## T05 — The restore run

Added `src/server/restore.js` (open every terminal at once, then resume one at a time, Chiefs first), its hooks in `terminals.js` and `lead.js`, and `test/serverRestore.test.js`. Beyond the plan, closing the terminal of a Chief that is still to come back counts as a no to it (`sessionRestore.settleChief`). A terminal the system refuses to open is logged and its session is not kept.

_Captured: 2026-12-24 · 5 file change(s)_

---

## T06 — In the running server

Wired the restore into `src/server/index.js` (it opens the terminals in the tick the socket is won, before any desktop is served) and added `restoresSessions` to `server.info`. `test/serverRestoreProcess.test.js` starts, stops, kills and restarts a real server in a temporary home with stand-in CLIs: clean stop, SIGKILL with a client connecting at once, and the crash hold. The restore's waits are real there, so it takes about 45 s, beside the other test files.

_Captured: 2026-12-24 · 2 file change(s)_

---

## T07 — The update dialog says it

`serverLink.js` keeps `restoresSessions` and returns it with the consent question; `consentText` says that running agents are interrupted and come back, for an update of a server that restores. Older servers and rollbacks keep the text they had. No deviation from the plan.

_Captured: 2026-12-24 · 4 file change(s)_

---

