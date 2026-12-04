---
keywords: queue, review, pull request, pr, push, worktree cleanup, chief, finished work
related: work-queue, workspace-review, workspace-pr-flow, lead-agent, server-workspace-panels
---
# Queue review and PRs

## Problem

A queue item ends in **review**: its work sits in a plain git worktree on `frame/queue/<key>`, usually uncommitted. Frame gives no way to look at that work or ship it.

In the first real run, the user asked the item's agent to open a PR. The agent could not, because queue agents start with the implement permissions, and those deny `git push` on purpose. The agent guessed the wrong cause. The user had to run `git push` and `gh pr create` by hand with `!`.

Finished worktrees and branches also pile up, with nothing to clean them away. The work-queue spec deferred merging and cleanup to the Chief's next step.

## Goal

A finished queue item can be reviewed, sent as a PR and cleaned up from Frame, by the user's click. Its agent and the Chief never do these steps.

- **Queue row, for an item in review:**
  - its worktree state: uncommitted changes, commits ahead of its base;
  - the actions **Review changes**, **Open PR**, **Done**, **Remove**.
- **Review changes** opens Frame's existing Review tab (workspace-review) on the item's worktree: changed files, diffs, line comments that can be sent to the item's agent.
- **Open PR** runs Frame's existing PR flow (workspace-pr-flow) for the item's branch:
  - commit what is uncommitted (as decided in the plan);
  - push the branch;
  - open a dialog prefilled from the item: title, the spec summary or the task text, and the agent's note;
  - create the PR through the user's `gh`, as a draft if the user chooses.
- **After the PR exists**, the row shows its number, its state (draft / open / merged / closed) and checks, plus a link to it.
- **When the PR is merged**, the item becomes Done. **Clean up** removes its worktree and its `frame/queue/<key>` branch, and Frame offers to run it.
- **The user notices finished work:**
  - the sidebar Queue row marks items waiting in review;
  - the Chief's queue bar shows "n review", which opens the Queue view;
  - a short notice appears when an item reaches review.
- **The same works for a server's queue items**, on their own server, as server workspaces' PRs do.

## Constraints

- Agents stay unable to push. The implement permissions' deny list (push, `reset --hard`, rebase, history rewrites) is unchanged (work-queue D2). Frame, not an agent, pushes and creates PRs, and only on the user's action.
- The Chief never opens, merges or closes a PR and never cleans up. It may report that items wait for review.
- Reuse; don't fork:
  - the Review tab and `gitDiffManager`'s review reads (workspace-review);
  - the PR flow, `workspaceGitState` and the `runGh` / `execGitArgs` helpers (workspace-pr-flow).
  - Their rules hold: argv only, free text on stdin, never `--force`, never push the base, `gh` only for pushed branches.
- A queue worktree is not a Frame workspace and does not become one (work-queue D8). The existing flows learn to take a queue worktree as their target.
- PR state refresh rides the existing gated poller. No new polling loop.
- One writer per queue file. A server item's push, PR and cleanup run on its server and are refused while that server is offline, with its host named.
- Clean up never deletes a branch whose work is not merged or pushed without asking the user first, and never touches `main` or the main checkout.
- Tokens, both themes, keyboard reachable: row actions and palette commands.

## Success Criteria

- When an item reaches review, its row shows its uncommitted and ahead counts with Review changes and Open PR, the sidebar Queue row is marked, and a notice names the item.
- When the user clicks Review changes, the Review tab opens on the item's worktree and lists every file it changed since its base.
- When the user sends review comments from that tab, they reach the item's agent if its terminal is still open. Otherwise the user is told the session has ended.
- When the user clicks Open PR on an item with uncommitted work, the work is committed as decided in the plan, the branch is pushed, and a prefilled PR dialog opens. Nothing is pushed or created before the user confirms.
- When the PR is created, the row shows `#n`, its state and its checks, with a link that opens it.
- When the PR is merged (on GitHub or through Frame), the item becomes Done and Clean up is offered.
- When the user runs Clean up, the worktree folder and its `frame/queue/<key>` branch are gone, and `git worktree list` no longer shows it.
- When Clean up would delete unmerged, unpushed work, it asks first, and nothing is deleted on Cancel.
- When the item lives on a server, every step above runs on that server. While the server is offline, the actions are disabled with the host named.
- When the queue agent itself tries to push, it is still refused (deny list unchanged).
- When `gh` is missing or not signed in, Open PR is disabled with the reason, and Review changes still works.

## Out of Scope

- Letting agents or the Chief push, open PRs or merge
- Opening PRs automatically when an item finishes (a later setting, draft only)
- Merging several queue branches into one PR or integration branch
- Cleaning up worktrees that Frame did not create (e.g. an agent's own temporary worktree)
- Retiring the conductor

## Open Questions

- **Who commits an item's uncommitted work.** (a) The queue prompt tells the agent to commit its finished work on its own branch, which the implement permissions allow, so Open PR only pushes. (b) Open PR offers a commit in its dialog, which overturns workspace-pr-flow's "never commit for the agent".
- **Merging.** (a) Reuse workspace-pr-flow's Merge action in the row once checks pass. (b) Merge on GitHub only; Frame just reflects the merged state.
