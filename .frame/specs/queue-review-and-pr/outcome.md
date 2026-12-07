## T01 — Queue agents commit; the worktree records its base

Added opts.queue to src/renderer/tasks/runPrompt.js (commit on the branch, never push; Play unchanged), passed it from src/main/queueRunner.js, recorded worktree.base there (git rev-parse --abbrev-ref HEAD, null when detached, kept on reuse) and kept base in queueRules.normalizeItem. Beyond the plan's file list for this step, queueRules.js changed to keep base. Spec items need no change: spec.implement already commits per task.

_Captured: 2026-11-30 · 4 file change(s)_

---

## T02 — Pure helpers for review, PR text and cleanup

Added queueTargets, cleanupRisk and reviewCount to src/shared/queueRules.js and the task branch of composePr in src/shared/prFlow.js, with tests in test/queueRules.test.js (3) and test/prFlow.test.js (1). A test pins that queueTargets' id equals specManager's queue worktree id.

_Captured: 2026-11-30 · 4 file change(s)_

---

## T03 — PR state for queue worktrees on the desktop

Queue targets joined the workspace PR flow in src/main/workspaceGitState.js (provider, recordOf fallback, task PR text, no archive after a queue merge, merged notice) and src/main/queueManager.js (provider registration, review → done on merge). Verified against a local bare remote; gh-backed PR create/merge is exercised in T06 through the existing dialogs.

_Captured: 2026-11-30 · 2 file change(s)_

---

## T04 — Server items: PR and review on their own server

Server items route to their server: serverHomeOfTarget / serverQueueRoots in queueManager.js, the queue: branch of serverLocationOf in workspaceGitState.js, queue roots in serverPanels.js, and the server-side provider + merged → done in src/server/queue.js. Deviation: src/server/panels.js was in the plan but needed no change (review.* already accept any root). workspaceGitState exports _noteQueueMerged for tests.

_Captured: 2026-11-30 · 4 file change(s)_

---

## T05 — Review tab on a queue item

Added the queue case to src/renderer/reviewSection.js: open without selecting a workspace, queueLanes (the item's own terminal) and newQueueLane (a terminal in the worktree; refused for a server item). Verified in the app together with T06, which adds the row's Review changes button.

_Captured: 2026-11-30 · 1 file change(s)_

---

## T06 — Git and PR state, and review actions, in the queue row

Wired the PR flow into the queue row in src/renderer/queueView.js (targetOf, prActionsFor, prBadgesHtml, data-pr clicks) with styles in queue.css, and an immediate PR-state refresh on item changes in queueManager.followWorktrees. Deviation: src/renderer/workspacePr.js was in the plan but needed no change. Open PR's gh path was not run against GitHub here (the isolated instance has no signed-in gh); push and the PR text were verified in T03 against a local remote.

_Captured: 2026-11-30 · 3 file change(s)_

---

## T07 — Clean up a finished item's worktree and branch

Clean up end to end: queueWorktreeFacts / removeQueueWorktree in gitBranchesManager.js, queueRunner.cleanup, queueManager.cleanupItem with QUEUE_CLEANUP, queue.cleanup on Frame Server, and the row action with a confirm in queueView.js. Beyond the plan's file list for this step, queueRunner.js holds the shared cleanup so the desktop and the server run the same check.

_Captured: 2026-11-30 · 6 file change(s)_

---

## T08 — Tell the user when work waits for review

Added the review notice and reviewCount to src/renderer/queueView.js, the sidebar mark to projectListUI.js (style in queue.css), and the Chief bar's 'n review' to chiefLane.js / chief.css. The sandbox run also showed restart recovery at work: an item seeded as running with a terminal that did not exist came back interrupted on load.

_Captured: 2026-11-30 · 5 file change(s)_

---

## Follow-up — queue worktrees start from the project's base branch, never the current branch

The user's first Review changes on a one-commit task showed 63 files: the worktree had been created from whatever the main checkout was on (then `feat/work-queue`), so the item's branch carried 25 unrelated commits (made worse by the later history rewrite, which gave main different hashes). New items now start from the project's base branch, freshly fetched: `queueRules.pickQueueBase` (origin/HEAD → origin main/master → local main/master → the current branch only when none exists; `origin/<base>` when that ref exists) and `gitBranchesManager.queueBase` (asks the remote for its default with a read-only `ls-remote --symref` when origin/HEAD is not set, fetches it), used by `queueRunner.worktreeFor`; `createQueueWorktree` takes the start point; a resumed item keeps its worktree and base. Reproduced and verified on temp repos: feature branch with origin, without a remote, a `develop` default with no origin/HEAD (which first exposed the same fallback through a second door), a teammate's newer push, resume — 0 unrelated commits and files in every case, the main checkout untouched. Test: pickQueueBase in queueRules.test.js. Items created before this fix keep their polluted branches; they are reset or cleaned up by hand.

_Captured: 2026-12-01 · 5 file change(s)_

---

## Follow-up — Frame's own files never leak into a queue item's changes

Cleaning up the old worktrees showed each one "dirty" with three `.frame/bin` files: this repository still tracks `.frame/bin`, so the tooling Frame copies into a worktree differed from the committed copies — the agent's `git add`, the Review tab and Clean up would all see them. A reproduction showed a second leak: `.frame/implement-permissions.json`, written into the worktree for the agent's `--settings`, is committed by `git add -A` wherever `.frame/.gitignore` does not list it. Fixed in the product, not the repository (the user: changing this repo would be "my project's problem, not Frame's"): `gitBranchesManager.hideTrackedTooling` marks the tracked tooling copies skip-worktree in that worktree only, and `queueRunner.moveSettingsOut` moves the permissions file to the main checkout's `.frame/runtime/queue/<key>-permissions.json` (removed again by Clean up). Verified on temp repos: tracked `.frame/bin` with newer local copies → worktree clean after prepare, the agent's `git add -A` commit holds only its own file, Clean up sees nothing uncommitted, the main checkout's own state unchanged; for both spec and task items the flags point at the moved file.

_Captured: 2026-12-01 · 2 file change(s)_

---

