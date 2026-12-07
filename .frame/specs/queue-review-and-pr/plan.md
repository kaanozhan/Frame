# Plan — Queue review and PRs

## Architecture

### Resolved plan-time decisions

Business (asked):
- **D1. Who commits.** The agent commits; Frame never does. A queued task's prompt ends with "commit your finished work on this branch; never push". Spec items already commit per task in `spec.implement`. Open PR then only pushes and creates the PR. Rationale: this keeps workspace-pr-flow's rule "Frame does not commit on the agent's behalf" (`workspaceGitState.js:278`), and the implement permissions already allow `git add` / `git commit`. Rejected: committing from the PR dialog.
- **D2. Merge.** Reuse workspace-pr-flow's Merge in the queue row. It shows once the PR is open and ready. Merging on GitHub works too, because the state is read either way. Rejected: GitHub only.
- **D3. Tests.** Pure logic only, matching the testing record.

Technical (silent: one defensible answer, recorded):
- **D4. One id for a queue worktree everywhere.** The id is `queue:<key>`, where `<key>` is the worktree folder minus `queue-`. specManager already gives this id to queue worktrees (work-queue T09), so `heldSpec` (`workspaceGitState.js:339`) finds a spec item's spec with no change.
  - A queue target is `{ id, name: branch, path, branch, base, queue: true, itemId, terminalId }`.
  - `base` is the checkout's branch when the worktree was made. `queueRunner` records it on the item as `worktree.base`. A worktree made before this spec falls back to `defaultRemoteBranch`, else `main`.
- **D5. The PR flow learns queue targets through a provider.** Same pattern as specManager's queue-roots provider.
  - `workspaceGitState.setQueueTargetsProvider(fn)`. `collect` (`:95`) reads `activeWorkspaces` plus the queue targets. `recordOf` (`:280`) falls back to the queue targets.
  - The desktop registers it from `queueManager` (Mac items). Frame Server registers it from `src/server/queue.js` (the clone's items). The server's `pr.*` methods therefore work unchanged.
  - Row state for a target arrives in the existing `WORKSPACE_GIT_STATE` payload under its id. No new poller.
- **D6. Routing a server item's PR action.** `onServer` (`:210`) resolves `queue:` ids through `queueManager.serverHomeOfTarget(projectPath, id)`, which uses the cached server queues. A key found in the Mac's queue stays local.
- **D7. After merge.**
  - For a queue target, `merge` skips `archiveOnMerge` (that is for workspaces only). It still fast-forwards the base (`:419`).
  - `queueManager` sees a target's PR become merged, through the state push or after its own Merge, and moves the item from review to done. The row then offers Clean up.
- **D8. Clean up.**
  - `gitBranchesManager.removeQueueWorktree(checkout, { path, branch, base }, { force })` runs `git worktree remove --force`, then `git branch -D` on the queue branch. It uses argv `execGitArgs`, not the string-based `deleteBranch`.
  - Before that, a pure `cleanupRisk({ dirty, aheadOfBase, pushedTip, prMerged })` in `queueRules` decides whether work would be lost:
    - uncommitted changes, or
    - commits that are neither merged nor pushed.
  - If work would be lost and the call is not forced, it returns `{ confirm, reason }`. The row then asks, and nothing is deleted on Cancel.
  - Removing a done item's worktree clears `item.worktree`. That also drops it from the spec and PR providers.
  - Frame Server gets `queue.cleanup`. The rules are the same; it runs on the server.
- **D9. Review tab on a queue target.**
  - `reviewSection.open(target)` takes the queue target. For `queue: true` it skips `workspaceSection.select` (no workspace exists) and keeps the viewed-file scope `${projectPath}#queue:<key>`.
  - Lanes: the item's terminal if it is still alive, else "new lane", which opens in the worktree.
  - Reads (`REVIEW_FILES` / `REVIEW_FILE_DIFF`) already take a path. A server item routes through `serverPanels.resolve` with a queue-aware lookup. The server's `review.*` accept the queue worktree path (D16 of work-queue already lets `specs.js` accept them; `panels.js` gets the same check).
- **D10. A task item's PR text.** `composePr` gets an optional `task: { title, description }`. With no spec, the title is the task title and the body is the description plus the commit subjects. A spec item keeps its spec-based text.
- **D11. Telling the user.**
  - `queueView` remembers each item's last state and shows one notice when an item reaches review.
  - The sidebar Queue row shows a small "n review" mark.
  - The Chief's queue bar gains "n review", which opens the Queue view.
- **D12. Row.**
  - For an item with a worktree, the queue row reads `workspacePr.rowState('queue:<key>')`: uncommitted and ahead counts, the PR chip (`#n`, state, checks dot, link).
  - Review actions: Review changes, Open PR (disabled with the reason when `gh` is missing or not signed in), Merge (when ready), Done, Remove. Once the item is done: Clean up.
  - Open PR and Merge call `workspacePr`'s existing dialogs with the target id. Every action is a focusable button.

### Data shapes

```text
item.worktree = { path, branch, base }          // base: new, recorded at creation
queue target  = { id: 'queue:<key>', name, path, branch, base, queue: true, itemId, terminalId }
cleanupRisk(f) → null | { reason: 'uncommitted' | 'unpushed', count }
```

## Files

- `src/shared/queueRules.js`: **Modified.** `queueTargets(items)`, `cleanupRisk(facts)`, `reviewCount(items)`.
- `src/shared/prFlow.js`: **Modified.** `composePr` takes an optional `task`.
- `src/renderer/tasks/runPrompt.js`: **Modified.** `opts.queue` adds the "commit on this branch, never push" line.
- `src/main/queueRunner.js`: **Modified.** Records `worktree.base`; passes `queue: true` to the task prompt.
- `src/main/workspaceGitState.js`: **Modified.** Queue-targets provider in `collect` and `recordOf`, `queue:` routing in `onServer`, no archive after a queue merge, `task` in `prDraft`.
- `src/main/queueManager.js`: **Modified.** Registers the targets provider, `serverHomeOfTarget`, merged → done, `QUEUE_CLEANUP`.
- `src/main/gitBranchesManager.js`: **Modified.** `removeQueueWorktree`, `queueWorktreeFacts` (dirty, ahead, pushed tip).
- `src/main/serverPanels.js`: **Modified.** `resolve` finds a server queue worktree.
- `src/server/queue.js`: **Modified.** Registers the server's targets provider; adds `queue.cleanup`.
- `src/server/panels.js`: **Modified.** `review.*` accept a queue worktree root.
- `src/shared/ipcChannels.js`: **Modified.** `QUEUE_CLEANUP`.
- `src/renderer/queueView.js`: **Modified.** Row git/PR state and actions, review notice, `reviewCount`.
- `src/renderer/reviewSection.js`: **Modified.** Opens a queue target without selecting a workspace; lane choice.
- `src/renderer/workspacePr.js`: **Modified.** Open PR / Merge accept a queue target id.
- `src/renderer/projectListUI.js`: **Modified.** Review mark on the Queue row.
- `src/renderer/chiefLane.js`: **Modified.** "n review" in the queue bar.
- `src/renderer/styles/components/queue.css`: **Modified.** Row git/PR chips, review mark.
- `src/renderer/styles/components/chief.css`: **Modified.** Review link in the queue bar.
- `test/queueRules.test.js`: **Modified.** `queueTargets`, `cleanupRisk`, `reviewCount`.
- `test/prFlow.test.js`: **Modified.** `composePr` with a task.
- `test/taskRunPrompt.test.js`: **Modified.** The queue commit line.

## Footprint

- src/shared/queueRules.js
- src/shared/prFlow.js
- src/renderer/tasks/runPrompt.js
- src/main/queueRunner.js
- src/main/workspaceGitState.js
- src/main/queueManager.js
- src/main/gitBranchesManager.js
- src/main/serverPanels.js
- src/server/queue.js
- src/server/panels.js
- src/shared/ipcChannels.js
- src/renderer/queueView.js
- src/renderer/reviewSection.js
- src/renderer/workspacePr.js
- src/renderer/projectListUI.js
- src/renderer/chiefLane.js
- src/renderer/styles/components/queue.css
- src/renderer/styles/components/chief.css
- test/queueRules.test.js
- test/prFlow.test.js
- test/taskRunPrompt.test.js

## Dependencies

None.

## Sequencing

1. **Agent commits; the worktree records its base.**
   - `runPrompt` `opts.queue` commit line, with its tests.
   - `queueRunner` passes it and records `worktree.base`.
2. **Pure helpers.** `queueTargets`, `cleanupRisk`, `reviewCount` in `queueRules`, and `composePr` with a task, all with tests.
3. **PR state for queue targets.**
   - In `workspaceGitState`: the provider in `collect` and `recordOf`, `task` in `prDraft`, no archive after a queue merge.
   - `queueManager` registers the provider and moves a merged item to done.
4. **Server items.**
   - `src/server/queue.js` registers the server's provider.
   - `onServer` routes `queue:` ids through `queueManager.serverHomeOfTarget`.
   - `serverPanels.resolve` and the server's `review.*` accept a queue worktree.
5. **Review changes.** `reviewSection` opens a queue target without selecting a workspace, with the lane chosen as in D9.
6. **Queue row.**
   - Git/PR chips and the review actions (Review changes, Open PR, Merge) via `workspacePr` with the target id.
   - Disabled reasons for no `gh` and offline.
   - `queue.css`.
7. **Clean up.**
   - `gitBranchesManager.removeQueueWorktree` and the facts it needs.
   - `QUEUE_CLEANUP` in `queueManager`, and `queue.cleanup` on Frame Server.
   - A confirm-on-risk row action.
8. **Telling the user.**
   - The review notice in `queueView`.
   - The sidebar review mark (`projectListUI`).
   - "n review" in the Chief's queue bar (`chiefLane`, `chief.css`).
