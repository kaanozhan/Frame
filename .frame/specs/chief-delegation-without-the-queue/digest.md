---
keywords: chief, delegation, task_delegate, work_start, workspace, work queue, issue 256
related: chief-single-point-of-contact, lead-agent, work-queue, queue-review-and-pr, workspaces
---
Issue #256: the Chief could start work only through the work queue, so "have someone do X" filled the user's queue and its terminal opened under main while the work ran in a hidden worktree. Now the Chief's work runs outside the queue, in a Frame workspace named after it.
- `task_delegate` writes the task, opens a workspace (`ws/<name-from-title>`, from the project's base branch via `queueBase`), runs the workspace setup script, and starts Claude Code in a terminal under that workspace's row. `start: false` only writes the task.
- `work_start { kind, ref, flowMode? }` does the same for an existing task or spec. A spec that already lives in a workspace runs there. A spec held by a queue item is refused.
- The queue is the user's list. `queue_add` / `queue_start` are used only when the user asks. The delegation tools exist on machines without a queue.
- `agentRunPrep.prepareIn` is the queue's run preparation, shared, so Chief work gets the same guarantees: it commits and never pushes, Frame's tooling copies are hidden, and the permissions file moves to `.frame/runtime/agents/<ws-id>-permissions.json` and is removed on archive.
- Workspace records carry `task`. PR text comes from it (`workspaceGitState.taskOf`).
- The desktop adopts a server Chief's workspace terminal under that workspace's row (`ptyManager.adoptFrom`). This was found during implementation and added to the plan.
Why this path: workspaces already have a sidebar row, terminals under it, and Review/PR/Merge/Archive. Rejected: an unregistered worktree without a queue item, and calling queueRunner with a synthetic item. This reverses chief-single-point-of-contact B3.
Result: 9 tasks, `npm test` 2,576 pass. Host tests use a fake adapter. Workspace creation, PR text and the server adapter were checked on temp repos. Chief cards and the renderer terminal handler were not run in a live window.
Rules: the host never touches git; the adapters do (createWorkspace, prepareRun, specWorkspace). Keep CHIEF.md within the limit (18 characters to spare).

Chain: spec.md → plan.md → tasks.md → outcome.md
