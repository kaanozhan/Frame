---
keywords: queue, review, pull request, pr, push, worktree cleanup, finished work, chief
related: work-queue, workspace-review, workspace-pr-flow, lead-agent
---
A finished queue item can now be reviewed, shipped and cleaned up from Frame, always on the user's click.

- **Commits.** Queue task agents commit their work on their own branch; the prompt's `opts.queue` line says "never push". The item records the branch it started from (`worktree.base`).
- **Shared id and flows.** Each queue worktree uses the same `queue:<key>` id specManager already gives it. Through providers, the existing workspace PR flow (`workspaceGitState`, `workspacePr`) and the Review tab take that id:
  - row state: uncommitted, ahead, PR, checks;
  - Open PR uses the existing Create PR dialog, with text from the spec or the task;
  - Merge in the row (no archive); a merged PR moves the item to done.
- **Server items.** These run on their own server (the server's queue module registers the same provider; `serverPanels` and `onServer` route `queue:` ids).
- **Clean up.** Removes the worktree and the `frame/queue/` branch, using argv. A pure `cleanupRisk` asks first whenever uncommitted work, or commits that are neither merged nor pushed, would be lost.
- **Notifications.** A notice appears when an item reaches review, and "n review" shows on the sidebar Queue row and on the Chief's bar.

Why this path:
- Queue agents keep the push deny-list (work-queue D2); Frame pushes on the user's click.
- Rejected: un-denying push for agents, auto-opened PRs, committing from the PR dialog (that would overturn workspace-pr-flow's "never commit for the agent"), and registering queue worktrees as workspaces.

Result: 8 tasks, `npm test` 1858 pass.
- Verified on a temp repo with a local origin: row state, PR text, push, and the four cleanup cases.
- Verified in an isolated Frame instance: the row, the Review tab, the cleanup confirm, and the notices.
- Not run against real GitHub: `gh` PR create and merge go through the existing, already-tested dialogs.

Rules for later work:
- Add queue-target behaviour through the providers; never fork the PR or review flows.
- Only `frame/queue/` branches are ever deleted, and only after `cleanupRisk` or the user's explicit yes.

Chain: spec.md → plan.md → tasks.md → outcome.md
