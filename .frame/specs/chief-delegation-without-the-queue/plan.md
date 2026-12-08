# Plan — Chief delegation without the queue

## Architecture

### Resolved plan-time decisions

Business:

- **B1 · Where the Chief's work runs** (asked). **Chosen:** a new Frame workspace for each piece of work, opened by the Chief as New workspace would: a worktree and branch, registered, with its own sidebar row. **Rejected:** an unregistered worktree under `.frame/worktrees/` without a queue item. It would need its own sidebar place and review path built from scratch. Why: the workspace row, terminals-under-the-row, Review, Push, PR, Merge and Archive already exist. This reverses chief-single-point-of-contact B3's rejection of workspaces (user, 2026-12-08, issue #256).
- **B2 · `task_delegate` writes a task** (asked). **Chosen:** always, as today. **Rejected:** only when asked. Why: the work stays traceable in Tasks, the agent closes it, and the PR text comes from it.
- **B3 · Names** (asked). **Chosen:** the workspace is named after the work, and its branch is `<branchPrefix>/<name>`. Examples: `fix-login-redirect` and `ws/fix-login-redirect`, or the spec slug. A clash becomes `-2`, `-3`, and so on. **Rejected:** a color name like other workspaces. Why: the user sees at a glance what runs where; that visibility is a goal of this spec.
- **B4 · An existing spec already in a workspace** (silent). It runs in that workspace, as the queue does (work-queue D18). Otherwise a new workspace is opened and the spec folder is copied in, as spec-in-workspace and the queue do.
- **B5 · How many at once** (silent). Only the machine's free terminal slots limit it, as for any lane the user opens. The queue's parallel limit belongs to the queue.
- **B6 · `task_delegate { start: false }`** (silent, follows from B2). It writes the task and nothing else: no workspace, no card. It used to "only queue it".
- **B7 · The project's workspace setup script** (silent). It runs in the agent's terminal before the CLI, and the agent starts once the shell is back at its prompt (cap 15 min). This mirrors New workspace's "setup, then agent" (`newWorkspaceModal.runSetupThenAgent`).
- **B8 · When the work ends** (silent). There is no state to record. The Chief follows with `terminal_wait` / `terminal_read` and the `[Frame]` notes, and reports. The task prompt has the agent close its task, as Play does. `queue_update` stays for queue items.
- **B9 · Flow mode.** Step by step (user, at spec time).

Technical:

- **T1 · One run preparation for the queue and the Chief** (silent).
  - **Chosen:** the checkout-agnostic half of `queueRunner` moves into a new `src/main/agentRunPrep.js`. `queueRunner` keeps choosing and reusing its worktree and calls into it. The delegation path calls the same functions. The half that moves:
    - stage a task prompt or a spec command;
    - provision tooling and hide tracked copies;
    - move the permissions file out;
    - the launch flags.
  - **Rejected:** calling `queueRunner.prepare` with a synthetic queue item, which would tie delegation to the queue item's shape again.
  - Why: the spec's "same code, not a copy" (C5).
- **T2 · Base branch** (silent; drift found). `workspaceManager.create`'s default base (`gitBranchesManager.defaultRemoteBranch`) lacks the `ls-remote --symref` fallback the queue got (2eda677). It can still fall back to the current branch. The host therefore passes `base` from `gitBranchesManager.queueBase` (the hardened choice), and create fetches it and starts from `origin/<base>`. New workspace's own default is left as it is (out of scope).
- **T3 · Creating a workspace by name** (silent).
  - `workspaceManager.create` gains `nameHint` on its non-`branch` path: the name and branch come from the hint, made unique against record names, folders and local branches, the way the color loop does.
  - It also gains an optional `task` id, which `workspaceRegistry.createRecord` keeps on the record.
  - A new export `createQueued` runs it behind the per-project `serialize`, like `archiveQueued`.
  - `workspaceNames.nameFromWork(title)` makes the hint: slug, at most 40 characters.
- **T4 · PR text** (silent). `workspaceGitState.queueTask` becomes `taskOf`. It reads a queue target's task, as today, or a workspace record's `task`, so a delegated workspace's PR is titled and described from its task (queue-review-and-pr D10). A spec in the workspace still wins.
- **T5 · Terminal placement** (silent).
  - `adapter.createTerminal` takes `workspaceId`.
  - **Desktop:** `leadManager.openTerminal` passes it in `LEAD_OPEN_TERMINAL_REQUEST`, and `terminalManager`'s handler creates the lane in that workspace; queue items keep `'main'`. The terminal takes focus only if nothing else has it, as today.
  - **Server:** `terminals.createQueueTerminal` takes `workspaceId`.
  - **Desktop adoption of server terminals:** `ptyManager.adoptFrom` used to put every Chief-opened server terminal (`queue`) under main. It now adopts one opened in a server workspace under that workspace's row, since server rows keep the server's ids. Queue terminals and the server Chief stay under main. This was found during T05 and added to the plan with the user's approval (2026-12-08).
  - Footprint note: `src/renderer/terminalManager.js` and `src/main/ptyManager.js` are in the in-flight footprints of audit-q3-cross-platform and audit-q3-performance-resources. The changes are limited to the `LEAD_OPEN_TERMINAL_REQUEST` handler and `adoptFrom`'s mapping of Chief-opened terminals, which neither spec touches.
- **T6 · The tool for existing work** (silent).
  - **Chosen:** one new tool, `work_start { kind: 'task'|'spec', ref, flowMode?: 'step-by-step'|'full-auto', wait? }`, shaped like `queue_add`. With `approval: true` it gets a card.
  - **Rejected:** separate `task_start` and `spec_start`, because two tools cost twice the `CHIEF.md` budget (C10).
  - `flowMode` defaults to the spec's recorded `flow_mode`, else step by step.
- **T7 · Registration** (silent). `task_delegate` and `work_start` are registered whatever the adapter has; today the delegation tools exist only when `adapter.queue` does. `queue_*` keeps needing a queue.
- **T8 · Permissions file and tooling** (silent).
  - A delegated workspace gets `hideTrackedTooling` and its permissions file moved to `<checkout>/.frame/runtime/agents/<workspace-id>-permissions.json`. `workspaceManager.archive` removes that file.
  - The queue's path (`runtime/queue/<key>`) is unchanged.
  - Known edge: a delegated task meant to change Frame's own tooling copies (`.frame/bin`) would see them hidden. The source of those copies is `src/templates/bin`.
- **T9 · Trust question** (silent). `startAgent`'s `trustedRoot` is set for a queue worktree, as today, and for the workspace this start created. It is never set for one the user made, and only for a project Claude already trusts, as today (C6).
- **T10 · Cards** (silent). The `task_delegate` card says "new workspace `<name>`". A `work_start` card names the task or spec, its flow mode and the workspace, new or existing. `chiefLane` renders the `work_start` detail.
- **T11 · Tests** (asked). Pure logic only, the project's convention (lead-agent D6):
  - the new pure helpers (`nameFromWork`, the registry's `task` field, `leadRules.workSummary`);
  - host behaviour with a fake adapter (`test/leadHost.test.js`), as chief-single-point-of-contact did;
  - the `CHIEF.md` tool names and length.

### How a start runs (both tools, after any approval)

1. **Resolve the work.**
   - `task_delegate`: `adapter.createTask` (as today).
   - `work_start`: read the task or spec, the way `sourceOf` already does.
   - Refuse when no terminal slot is free.
2. **Choose the place.**
   - A spec that lives in a workspace (`specManager.specLocation`, not a queue worktree) runs there.
   - Otherwise: `queueBase` → `adapter.createWorkspace(projectPath, { nameHint, base, task })` → `{ workspace, setupScript }`.
3. **Prepare.** `adapter.prepareRun(projectPath, { kind, ref, flowMode, cwd, key: workspace.id, hideTooling: created })` → `{ command, launchFlags, prompt }`. This is agentRunPrep:
   - copy the spec in;
   - for full auto, record `flow_mode` and `implement_mode`;
   - stage the command or the task prompt with the queue's commit-and-never-push sentence (`buildTaskPrompt`'s `queue: true` option, reused as it is);
   - provision tooling, hide tracked copies, move the permissions file out.
4. **Open the terminal.** `adapter.createTerminal({ projectPath, workspaceId: workspace.id, cwd, name, assignment })`.
5. **Run setup** (B7), then the agent: `startAgent(chief, terminalId, { command, prompt, trustedRoot })`. For a task, `setTaskStatus(in_progress)`.
6. **Report.** `{ outcome: 'started'|'started-waiting'|'failed', terminal, workspace: { id, name, branch }, task? }`. Nothing touches the queue.

On failure, a workspace already created stays and is named in the result; the user archives it. The task stays `pending`.

### Data shapes

- Workspace record: `+ task: string|null` (a task id; only Chief-created workspaces carry it).
- `adapter.createWorkspace(projectPath, { nameHint, base, task }) → { workspace, setupScript } | { error }`. Desktop and server bind it to `workspaceManager.createQueued`.
- `adapter.prepareRun(projectPath, { kind, ref, flowMode, cwd, key, hideTooling }) → { command, launchFlags, prompt, phase? }`. Both bind it to `agentRunPrep.prepareIn`.
- `adapter.createTerminal({ projectPath, workspaceId = 'main', cwd, name, assignment })`.

## Files

- `src/main/agentRunPrep.js` — **New.** Stages a task prompt or a spec command in a given checkout, provisions tooling and hides tracked copies, moves the permissions file out. `prepareIn()` and the helpers moved out of queueRunner.
- `src/main/queueRunner.js` — **Modified.** Keeps worktree choice and reuse; calls agentRunPrep. Behaviour unchanged.
- `src/shared/workspaceNames.js` — **Modified.** `nameFromWork(title)`.
- `src/shared/workspaceRegistry.js` — **Modified.** `createRecord` keeps an optional `task`.
- `src/main/workspaceManager.js` — **Modified.** `create({ nameHint, task })`, export `createQueued`; `archive` removes the workspace's relocated permissions file.
- `src/main/workspaceGitState.js` — **Modified.** `queueTask` → `taskOf`, which also reads a workspace's `task`.
- `src/main/leadHost.js` — **Modified.**
  - `task_delegate` no longer queues;
  - new `work_start`;
  - shared `startInWorkspace()` (place, prepare, terminal, setup, agent);
  - tools registered without a queue;
  - trust root for the created workspace.
- `src/shared/leadRules.js` — **Modified.** `workSummary()`: the card and result wording for a start.
- `src/main/leadManager.js` — **Modified.** Desktop adapter: `createWorkspace`, `prepareRun`, and `workspaceId` passed to `openTerminal`.
- `src/server/lead.js` — **Modified.** Server adapter: `createWorkspace`, `prepareRun`, and `workspaceId` to the terminal.
- `src/server/terminals.js` — **Modified.** `createQueueTerminal` takes `workspaceId`.
- `src/renderer/terminalManager.js` — **Modified.** The `LEAD_OPEN_TERMINAL_REQUEST` handler opens the lane in the requested workspace.
- `src/main/ptyManager.js` — **Modified.** `adoptFrom` adopts a Chief-opened server terminal under its server workspace's row, not main.
- `src/renderer/chiefLane.js` — **Modified.** The `work_start` card detail; the `task_delegate` card names the workspace.
- `src/templates/lead/CHIEF.md` — **Modified.** Delegation runs in a workspace and never touches the queue; `work_start`; the queue is the user's list.
- `test/workspaceNames.test.js` — **Modified.** `nameFromWork`.
- `test/workspaceRegistry.test.js` — **Modified.** The `task` field kept and absent.
- `test/leadRules.test.js` — **Modified.** `workSummary`.
- `test/leadHost.test.js` — **Modified.**
  - delegation leaves the queue untouched and opens a workspace and a terminal in it;
  - `start: false` only writes the task;
  - `work_start` for a task and a spec;
  - a spec already in a workspace runs there;
  - the user-guided card;
  - no free slot refuses;
  - tools exist without a queue adapter.
- `test/leadMcp.test.js` — **Modified.** `work_start` in `CHIEF.md`'s tool names.

## Footprint

- src/main/agentRunPrep.js
- src/main/queueRunner.js
- src/shared/workspaceNames.js
- src/shared/workspaceRegistry.js
- src/main/workspaceManager.js
- src/main/workspaceGitState.js
- src/main/leadHost.js
- src/shared/leadRules.js
- src/main/leadManager.js
- src/server/lead.js
- src/server/terminals.js
- src/renderer/terminalManager.js
- src/main/ptyManager.js
- src/renderer/chiefLane.js
- src/templates/lead/CHIEF.md
- test/workspaceNames.test.js
- test/workspaceRegistry.test.js
- test/leadRules.test.js
- test/leadHost.test.js
- test/leadMcp.test.js

## Dependencies

None.

## Sequencing

1. **Run preparation out of the queue.**
   - Create `agentRunPrep.js` with `prepareIn(checkout, { kind, ref, flowMode, cwd, key, hideTooling, confirm, settingsDir })` and the moved helpers:
     - `copySpecIn`;
     - provision and hide;
     - `moveSettingsOut` with a target directory;
     - task and spec staging.
   - `queueRunner.prepare` keeps `worktreeFor` and calls `prepareIn` with `settingsDir: runtime/queue`; `cleanup` is unchanged.
   - Queue behaviour must not change.
2. **Workspaces by name, with a task.**
   - Add `workspaceNames.nameFromWork` and `workspaceRegistry.createRecord`'s `task`, with tests.
   - In `workspaceManager.create`, add `nameHint` (unique name, folder and branch) and `task`.
   - Export `createQueued`.
   - `archive` removes `runtime/agents/<id>-permissions.json`.
3. **PR text from a workspace's task.** `workspaceGitState.taskOf` for queue targets and for workspace records with `task`.
4. **Terminals in the work's workspace.**
   - `adapter.createTerminal` takes `workspaceId` on the desktop (`leadManager.openTerminal` → `terminalManager` handler) and the server (`server/lead.js` → `terminals.createQueueTerminal`).
   - The desktop adopts a Chief-opened server terminal under its server workspace's row (`ptyManager.adoptFrom`).
   - Queue launches keep `'main'`.
5. **Delegation without the queue.**
   - Add `leadRules.workSummary`, with tests.
   - In `leadHost`, add `startInWorkspace()` (place → `queueBase` → `createWorkspace` → `prepareRun` → terminal → setup script (B7) → `startAgent` with the created workspace as trust root → `setTaskStatus`).
   - `task_delegate` creates the task and calls it, or only writes the task with `start: false`; nothing calls `addToQueue`. Its card names the workspace.
   - Register the tool without a queue adapter.
   - Add `createWorkspace` and `prepareRun` to both adapters.
   - Host tests: queue untouched, workspace and terminal placement, `start: false`, card, no free slot, no queue adapter.
6. **`work_start` for an existing task or spec.**
   - The tool, with a card (`work_start`).
   - A spec already in a workspace runs there; otherwise a new workspace gets the spec copied in. `flowMode` defaults from `status.json`.
   - `chiefLane` renders the card detail.
   - Host tests: task, spec step by step, spec full auto, spec in an existing workspace.
7. **The Chief's role.**
   - Rewrite `CHIEF.md` within the limit:
     - step 5: delegation and `work_start` run in their own workspace;
     - commands: `work_start`;
     - the queue section: only when the user says so; `queue_add` only when asked to queue.
   - Add `work_start` to `test/leadMcp.test.js`'s tool names.
