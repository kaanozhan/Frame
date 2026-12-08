---
keywords: chief, delegation, task_delegate, work queue, workspace, worktree, sidebar visibility, issue 256
related: chief-single-point-of-contact, lead-agent, work-queue, queue-review-and-pr, workspaces
---

# Chief delegation without the queue

## Problem

GitHub issue #256. The Chief can start work only through the work queue:

- `task_delegate` writes a task, adds it to this machine's queue and starts it
  from there (`leadHost.js` `delegate()` → `queueRules.add` → `launch()`).
- To start an existing task or spec, the Chief has only `queue_add` +
  `queue_start`.
- No other tool starts work (`terminals_*`, `queue_*`, `task_delegate`).

So every "have someone do X" fills a list the user never touched. The Queue
view and the Chief's queue bar show it as if the user had queued it. It takes
one of the queue's parallel slots.

Where the work runs is also hidden. The Chief's terminal opens under the
sidebar's **main** row: `terminalManager.js` `LEAD_OPEN_TERMINAL_REQUEST`
always passes `workspaceId: 'main'`. The worktree has no row of its own, and
the branch label, file tree and git panel all show main. The work looks as if
it runs in main; the user needed `git worktree list` to find it.

The user's view (2026-12-08): the Chief, terminals and a spec's full-auto run
must work on their own. The queue is a separate thing.

## Goal

- **The Chief starts work without the queue:**
  - new work the user asks for (`task_delegate`);
  - an existing task;
  - an existing spec, step by step or full auto.

  Each runs isolated, never in the main checkout, in its own terminal and
  agent. Nothing is added to the queue.
- **The queue stays the user's list.** The Chief adds to it only when the user
  asks for exactly that ("put this in the queue"): `queue_add`. It works the
  queue only when told to: `queue_start`, `queue_update`.
- **The sidebar shows where delegated work runs.** Its terminal sits under the
  place it runs, with that place's branch, files and git state, never under
  main.
- **Delegated work can be reviewed and shipped from Frame.** Review changes,
  push, open the PR, merge and clean up, on the user's click, as queue items
  can today.
- **`CHIEF.md` says so.** Delegation does not touch the queue; the queue is the
  user's list.

## Constraints

- **Reverses chief-single-point-of-contact B3** ("Delegation: task, then
  queue, then its own worktree"). User's decision of 2026-12-08, issue #256.
  The rest of that spec stands: answering prompts, event notes, approvals,
  delivery checks.
- **Keeps work-queue D7.** The Chief never starts the queue, or any item, on
  its own initiative. "Start only work the user asked for" applies to every
  start path.
- **Keeps work-queue D10.** Mechanics live in host tools: task write,
  worktree or workspace, terminal, agent start. The Chief never runs git or a
  CLI.
- **Approval is enforced by Frame.** In user-guided mode every start, whatever
  the path, waits for the user's card (lead-agent; chief-single-point-of-contact).
- **What queue items get, delegated work gets too, from the same code, not a
  copy** (queue-review-and-pr and its follow-ups):
  - the agent commits and never pushes (implement-permissions deny list);
  - its branch starts from the project's base branch, freshly fetched;
  - Frame's tooling copies and the permissions file never show as its changes;
  - review, push, PR, merge and cleanup stay on the user's click.
- **Frame answers "trust this folder?" only in places Frame created itself**
  (work-queue's exception), and only for a project the user already trusts.
- **Readiness comes from Claude's OSC 7501 report** (lead-agent D7), as
  `leadHost.startAgent` does today. Claude Code only.
- **Machine-agnostic host.** A server Chief does the same on its server, with
  its work shown there (server workspaces).
- **Existing queue items and their worktrees keep working.** Nothing already
  in a queue is migrated or lost.
- **`CHIEF.md` plus the session block stay within 4,096 characters.**
- **Tests: pure logic only** (lead-agent D6).

## Success Criteria

- When the user asks the Chief for work without mentioning the queue, then
  `.frame/runtime/queue.json` gets no item. The Queue view and the Chief's
  queue bar show nothing new, and the queue's parallel slots are untouched.
- When that work starts, then it runs outside the main checkout, on its own
  branch. The sidebar shows its terminal under that place's row, with its
  branch, files and git state, not under main.
- When the user asks the Chief to run an existing task, or an existing spec
  step by step or in full auto, then it starts the same way, without the
  queue.
- When the Chief is in user-guided mode, then every start shows a card first,
  and nothing runs until the user approves.
- When the delegated agent finishes, then the user can review its changes,
  open a PR, merge and clean up from Frame. Its commits hold only its own
  files, and its branch starts from the project's base branch.
- When the user says "put this in the queue", then the Chief uses
  `queue_add`, and nothing starts until the user asks the queue to run.
- When an item is already in the queue from before, then it can still be
  started, reviewed and cleaned up as today.
- When a server Chief delegates, then the work runs on that server and shows
  under that server's place in the sidebar.
- When `CHIEF.md` is read, then it tells the Chief that delegation does not
  use the queue and that the queue is the user's list. The length test passes.

## Out of Scope

- One start mechanism for the spec page, task ▶ and Home
  (agent-ready-never-quiet-terminal).
- Remote access to the Chief.
- Changes to how the queue itself runs, reviews or cleans up.

## Open Questions

- **Where delegated work runs.**
  1. A Frame workspace: its own sidebar row, branch and terminals, and the
     workspace review and PR flow it already has. This fixes the visibility
     problem too. B3 rejected it.
  2. Its own worktree as today, without a queue item. It needs its own place
     in the sidebar and its own review path.
- **Does `task_delegate` still write a task to `tasks.json`?**
  1. Always, so the work is traceable in Tasks, as today.
  2. Only when the user asks for one.
