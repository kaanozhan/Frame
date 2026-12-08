# Outcome — Chief delegation without the queue

## T01 — Move run preparation out of the queue into agentRunPrep

Moved the checkout-agnostic half of `src/main/queueRunner.js` (spec copy-in, tooling provision and tracked-copy hiding, permissions-file move, task prompt and spec command staging) into the new `src/main/agentRunPrep.js` as `prepareIn()`; `moveSettingsOut` now takes its target directory. `queueRunner` keeps worktree choice, resume and cleanup, and calls `prepareIn` with `settingsDir: runtime/queue`. It still checks a task exists before opening a worktree, which the plan did not mention. Verified on a temp repo with a bare origin: task, step-by-step spec and full-auto spec prepare identically before and after (clean task worktree, permissions under `runtime/queue`, `spec.auto` for full auto).

_Captured: 2026-12-08 · 2 file change(s)_

---

## T02 — Name a workspace after its work and keep its task

Added `workspaceNames.nameFromWork(title)`: a slug of the task title or spec slug that keeps the base letter of accented and Turkish letters (`ı` → `i`, `é` → `e`) instead of dropping them as `toSlug` does, and cuts a long title at a word boundary within 40 characters; '' lets the caller fall back to a color. `workspaceRegistry.createRecord` keeps an optional `task` id, set only when given; records are stored as-is, so it persists. Tests in `test/workspaceNames.test.js` and `test/workspaceRegistry.test.js`.

_Captured: 2026-12-08 · 4 file change(s)_

---

## T03 — Create a workspace by name, with its task

`workspaceManager.create` takes `nameHint` and `task`: with a hint (and no explicit branch) the name is the hint, then `-2`, `-3`… until the folder, record and `<branchPrefix>/<name>` branch are all free; without one the color loop runs as before. Exported `createQueued` (create behind the per-project serialize, like `archiveQueued`), and `archive` now removes `.frame/runtime/agents/<id>-permissions.json` (`agentRunPrep.AGENTS_DIR`). Verified on a temp repo whose main checkout sat on an unrelated branch: `fix-login-redirect` then `fix-login-redirect-2`, task kept, started from `origin/main` with no unrelated commits, archive removed the permissions file.

_Captured: 2026-12-08 · 2 file change(s)_

---

## T04 — PR text from a workspace's task

Replaced `workspaceGitState.queueTask` with `taskOf`, which reads a queue target's task as before or the `task` a Chief-opened workspace records, and feeds it to `prFlow.composePr` (a held spec still wins). A workspace whose task no longer exists falls back to commit subjects instead of an empty task title. Verified with `prDraft` on a temp repo: with a task the PR is titled and described from it, with a gone or no task it reads the commits, as before.

_Captured: 2026-12-08 · 1 file change(s)_

---

## T05 — Open the Chief's terminal in the work's workspace

`adapter.createTerminal` now takes `workspaceId`: on the desktop `leadManager.openTerminal` sends it in `LEAD_OPEN_TERMINAL_REQUEST` and the `terminalManager` handler opens the lane there; on the server `server/lead.js` passes it to `terminals.createQueueTerminal`. Queue launches keep `'main'`. Deviation, approved by the user and added to plan.md: `ptyManager.adoptFrom` put every Chief-opened server terminal under main, so it now adopts one opened in a server workspace under that workspace's row; checked with a fake server link (server Chief and queue terminal under main, Chief workspace terminal under its row, another project's not adopted). The renderer handler was not run in a live window.

_Captured: 2026-12-08 · 6 file change(s)_

---

## T06 — Adapters for a Chief start, and the card's words

Added `createWorkspace` (→ `workspaceManager.createQueued` with only `nameHint`, `base` and `task`, so the Chief can only make a new local workspace) and `prepareRun` (→ `agentRunPrep.prepareIn`) to the desktop adapter in `leadManager.js` and the server adapter in `src/server/lead.js`; on the server the workspace reaches desktops through the existing `workspaces.updated` broadcast. Deviation from plan.md's data shape: `prepareRun` takes `created` instead of `hideTooling`, and that one flag drives spec copy-in, tooling hiding and the permissions move to `runtime/agents/`, so a workspace the user made is provisioned as workspaces always are. Added `leadRules.workSummary()` for the start card's summary, with tests in `test/leadRules.test.js`.

_Captured: 2026-12-08 · 4 file change(s)_

---

## T07 — Delegation in its own workspace, never the queue

Added `startInWorkspace()` to `leadHost.js` (workspace named by `nameFromWork` with its task, `prepareRun`, a terminal under that workspace, the setup script with a 15-minute cap, `setTaskStatus(in_progress)`, `startAgent` trusting only the created workspace; a later failure names the workspace it made), and moved `task_delegate` into an always-registered `registerWorkTools()` without `addToQueue` — `start: false` returns `created`, the card uses `leadRules.workSummary`. Deviations: `queueBase` picks the base inside both adapters' `createWorkspace` rather than in the host, keeping the host git-free for its tests, and an optional `adapter.agentCommand` seam lets host tests start an agent without probing the real CLI. `test/leadHost.test.js`: the old delegation test is split (`queue_add` keeps its own), plus four tests for the workspace start with the queue untouched, `start: false` and the user-guided card, no queue adapter with a setup script, and a failed preparation; a temp repo confirmed the adapter's workspace starts from `origin/main` while the main checkout sits on another branch.

_Captured: 2026-12-08 · 4 file change(s)_

---

## T08 — work_start for an existing task or spec

Added the `work_start { kind, ref, flowMode?, wait? }` tool to `registerWorkTools()`: it refuses a completed task, a malformed or unknown spec, a spec a running queue item holds, a full workspace (`freeSlots` now counts per workspace) and a duplicate pending card; a spec runs in the workspace it already lives in (new `adapter.specWorkspace` on both machines, from `specManager.specLocation`) or in a new one, with `flowMode` defaulting to the spec's `flow_mode`, else step by step. `chiefLane.approvalDetail` renders the `work_start` card (work, mode, new or existing workspace) and the `task_delegate` card now names its new workspace instead of "own worktree". Three host tests cover task, step-by-step and recorded full-auto spec starts, a spec in its workspace with the queue-held and full-workspace refusals, and the user-guided card; the cards were not rendered in a live window.

_Captured: 2026-12-08 · 5 file change(s)_

---

## T09 — The Chief's role says the queue is the user's

Rewrote `src/templates/lead/CHIEF.md`: step 5 sends new work to `task_delegate` and an existing task or spec to `work_start`, each in its own workspace and never the queue, with no `queue_update` for them; the commands list `work_start` and call the queue "the user's work queue; add only when asked to". Dropped "and queue" from "the truth lives in…" to stay within the limit: CHIEF.md plus the worst-case session block is 4,078 of 4,096 characters. `test/leadMcp.test.js` now checks `work_start` and "never the queue".

_Captured: 2026-12-08 · 2 file change(s)_

---
