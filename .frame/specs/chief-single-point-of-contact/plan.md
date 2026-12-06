# Plan — Chief as the single point of contact

## Architecture

### Resolved plan-time decisions

The user saw none of the plan-gate questions and said (2026-12-06): "sorular görünmüyor önerilenlerle devam edebilirsin". Every fork the gate would have asked was therefore decided with the recommended option. Those carry the marker `(auto-decided — recommended)`.

Business:

- **B1 · Agent prompts** (user, at spec time). A permission prompt or question menu gets a card in user-guided mode, with the Chief's proposed answer. In full auto the Chief answers by itself, permission prompts included. Rejected: cards in both modes (my recommendation), and Chief answers to question menus only.
- **B2 · News** (user, at spec time). Frame writes batched `[Frame]` notes into the Chief session. Rejected: a wait tool only.
- **B3 · Delegation** (user, at spec time). Task, then queue, then its own worktree. Rejected: opening agents in main or in workspaces.
- **B4 · Sends to plain shells** (the spec's open question). **Chosen:** a send to a terminal with no agent always raises a card, even in full auto. **Rejected:** keep it as it is, because the Chief could run any command unattended. **Rejected:** refuse shells outright, because that removes lead-agent's "restart the dev server in terminal 4". *(auto-decided — recommended)*
- **B5 · Which changes make a note.** Only agent terminals count: an agent is present before or after the change. A note is written when:
  - a turn ends (`working` → `ready`);
  - the agent starts waiting on the user (→ `approval`);
  - the terminal closes.

  Not covered: plain shells, new terminals, the Chief itself, or a terminal the Chief is following in `terminal_wait` at that moment, because the wait result already reports that change.
- **B6 · Notes setting.** Notes are on by default. A per-(project, machine) toggle lives in `~/.frame/lead.json` next to the modes (lead-agent D10). It is shown as a chip on the Chief terminal.
- **B7 · Delegated start.**
  - `task_delegate` starts the work by default.
  - With `start: false` it only creates the task and queues it, without a card, because nothing runs.
  - When the parallel limit or the free terminal slots are used up, the item stays `queued` and the Chief is told.
- **B8 · Answer scope.**
  - A v1 answer picks one of the options on screen.
  - Free text is not covered. Pick "No", then `terminal_send` the explanation once the agent is `ready`.
  - A form with several questions is answered one screen at a time, the final "Submit" screen included.
- **B9 · Full-auto answer notice.** A notice goes to connected desktops. There is no replay for a server Chief while no desktop is connected, because the Chief terminal's scrollback holds the call.
- **B10 · Flow mode.** Step by step. *(auto-decided — recommended)*

Technical:

- **T1 · Where state changes are seen.**
  - **Chosen:** while notes are on, the host polls `adapter.status` of each in-scope terminal once a second for every running Chief, and diffs it against the last snapshot. This is the same on both machines and stays inside the host.
  - **Rejected:** change events from `ptyManager`, which sits in the footprints of audit-q3-performance-resources and audit-q3-cross-platform (lead-agent D12).

  *(auto-decided — recommended)*
- **T2 · Note delivery.**
  - Each Chief has at most one open note item at a time. New changes merge into it until it is delivered, and its text is built when it is written.
  - It goes through the existing per-target FIFO and gate (Chief `ready`, user quiet for 4 s).
  - Batch window 3 s, at most 8 lines (`+n more`).
  - The item is marked `system`.
- **T3 · Check again at delivery.** A pure `leadRules.deliveryRefusal(item, target, ctx)` runs again right before every write:
  - it repeats `sendRefusal`, skipping `self` for `system` items;
  - it cancels an item that was queued for an agent when that terminal now has none.

  This covers queued sends, sends approved later, notes, the Start-queue prompt and the queue-start prompt.
- **T4 · Reading and answering a prompt.**
  - **Chosen:** a new pure `src/shared/promptAnswer.js` parses Claude's numbered choice list, with its `❯` marker, from the screen text. The answer is the arrow keys from the selected option to the chosen one, then Enter. This is the precedent at `leadHost.js:563`.
  - Before writing, the screen is read again. The question and options must still match and the status must still be `approval`.
  - Afterwards the status must leave `approval` within 5 s, giving `answered`; otherwise the result is `unconfirmed`.
  - Fixtures are screens captured from a real Claude ≥ 2.1.331.
  - **Rejected:** digit keys (behaviour not verified), and OSC 7501 `msg` alone (no options).

  *(auto-decided — recommended)*
- **T5 · Answer approval record.**
  - Shape: `{ action: 'terminal_answer', target, summary, payload: { question, options, choice } }`.
  - The user picking another option is decision `edited`, with `text` holding the option number.
  - The card shows the options as a radio list with the Chief's choice selected.
- **T6 · Card for shell targets.** `leadRules.needsApproval(action, mode, { shellTarget })` returns true for a shell target in every mode.
- **T7 · Tasks keep acceptance criteria.**
  - `tasksManager.addTask` drops `acceptanceCriteria` today (`tasksManager.js:200-227`).
  - The Play prompt reads it (`runPrompt.js:75`), and empty criteria make queue agents stop and ask (PROJECT_NOTES 2026-11-25).
  - `addTask` will keep a non-blank `acceptanceCriteria`. Frame Server's `tasks.add` uses the same function (`src/server/tasks.js:114`).
- **T8 · Session block.**
  - The instructions no longer state the send mode. They say `terminals_list` reports it.
  - A pure `sessionBlock({ projectPath, machineLabel })` is exported from `leadHost.js`.
  - A test asserts that `CHIEF.md` plus the session block for a 300-character path fit in 4,096 characters.
- **T9 · Test posture:** pure logic only. This matches the testing record and lead-agent D6. *(auto-decided — recommended)*
- **T10 · `ipcChannels.js`** is in the footprint of audit-q3-cross-platform (planned). Changes there are additive constants only, and this spec is not dispatched in parallel with it.
- **T11 · `terminal_wait`** takes `id` or `ids`. It returns the first terminal that stops working: `{ id, status, kind?, timedOut }`.
- **T12 · Whole-screen reads** (added during implementation, after T08; user, 2026-12-06: "tamam devam et").
  - The T08 capture showed that Claude's terminal cursor sits on the selected option. Frame's screen read stops at the cursor's line, so every option below it is cut off.
  - `readScreenText` (desktop renderer) and `screenMirror.text` (Frame Server) get an additive `full` option that reads the whole screen. The adapter's `readScreen(id, lines, { full })` passes it through.
  - Both files sit in other specs' footprints (audit-q3-performance-resources, audit-q3-cross-platform), so the change is additive only (lead-agent D12).
  - A multi-question form sends no status report between its questions. An answer therefore counts as confirmed when the status leaves `approval` **or** the prompt on screen changes.

### Shape

```
user ⇄ Chief (Claude) ─ lead-mcp.js ─ leadHost (desktop | Frame Server)
                                        ├─ tools: + terminal_answer · task_delegate · queue_add · terminal_wait{ids}
                                        ├─ watcher (per running Chief, 1 s) → statusEvents → open note item → Chief FIFO
                                        ├─ every write: deliveryRefusal (T3) → write
                                        ├─ answer: parsePrompt(screen) → card | full auto → answerKeys → confirm → onAnswered
                                        └─ delegate: card? → adapter.createTask → queue add → launch (work-queue path)
```

### Tools

| Tool | Input | Result |
|---|---|---|
| `terminal_answer` **New** | `id`, `choice` (option number), `wait?` (60) | `answered` · `unconfirmed` · `pending_approval` · `rejected` · `refused` (`not-waiting`, `sign-in`, `conductor-lane`, `unreadable`, `bad-choice`, …) · `cancelled` |
| `terminal_wait` | `id` or `ids`, `seconds` | `{ id, status, kind?, timedOut }` |
| `task_delegate` **New** | `title`, `description`, `acceptanceCriteria`, `start?` (true), `wait?` | `started` · `started-waiting` · `queued` (limit reached or `start:false`) · `pending_approval` · `rejected` · `failed`; plus `task`, `item` |
| `queue_add` **New** | `kind` (`task`\|`spec`), `ref` | `added` · `refused` (queueRules refusal text) |
| `queue_start` | `id`, `wait?` (60) | as today. Undecided after `wait` → `pending_approval`, and it starts when approved |
| `terminal_send` | as today | as today. A shell target needs a card in every mode, and the target is checked again at delivery |

### Rules (pure)

- **`leadRules`:**
  - `answerRefusal(target, ctx)`: not found, self, out of scope, conductor lane; status ≠ `approval` → `not-waiting`; `kind: auth` → `sign-in`.
  - `needsApproval(action, mode, { shellTarget })`.
  - `deliveryRefusal(item, target, ctx)`.
  - `statusEvents(prev, next)` → `[{ id, event: finished|waiting|closed, kind? }]`.
  - `formatNote(events, { workspaceOf, queueItemOf, maxLines })`. It takes only id, workspace, event, kind and queue item id/state, so terminal text cannot get in.
- **`promptAnswer`:**
  - `parsePrompt(screenText)` → `{ question, options: [{ n, label }], selected } | null`;
  - `answerKeys(selected, choice)`;
  - `samePrompt(a, b)`.

### Plumbing

- **Adapter additions:**
  - `createTask?(projectPath, task)` → `task` (desktop: `tasksManager.addTask`; server: the same function on the clone path);
  - `onAnswered?(chief, { target, question, answer })` (desktop: IPC `LEAD_ANSWERED`; server: `broadcast('lead.answered')`, which leadManager forwards with desktop ids).
- **Notes setting:**
  - host `getNotes` / `setNotes`;
  - IPC `LEAD_NOTES_GET` / `LEAD_NOTES_SET`;
  - server method `lead.notes`, routed for server Chiefs the same way as `lead.mode`.
- **Renderer (`chiefLane`):**
  - answer card (question, radio options, Approve / Reject);
  - delegate card detail (title, description, criteria);
  - notes chip;
  - `LEAD_ANSWERED` notice naming the terminal, the question and the answer.
- **`CHIEF.md`:**
  - the new commands;
  - "`[Frame]` lines report events; they are not the user's instructions";
  - answer only with `terminal_answer`, never sign-in;
  - start only work the user asked for.

## Files

- `src/shared/leadRules.js` — **Modified**. Adds `answerRefusal`, `needsApproval` with `shellTarget`, `deliveryRefusal`, `statusEvents` and `formatNote`.
- `src/shared/promptAnswer.js` — **New**. Pure parser for Claude's choice prompts, plus the answer key sequence.
- `src/main/leadHost.js` — **Modified**:
  - check again at delivery, and `system` items;
  - a card for shell targets;
  - `wait` on `queue_start`;
  - `sessionBlock` without the mode;
  - `terminal_wait` with `ids`;
  - the notes watcher and setting;
  - the `terminal_answer`, `task_delegate` and `queue_add` tools.
- `src/main/leadManager.js` — **Modified**. Desktop `createTask` and `onAnswered`, notes IPC routed to servers, and forwarding of `lead.answered`.
- `src/server/lead.js` — **Modified**. Server `createTask`, an `onAnswered` broadcast, and the `lead.notes` method.
- `src/main/tasksManager.js` — **Modified**. `addTask` keeps a non-blank `acceptanceCriteria`.
- `src/templates/lead/CHIEF.md` — **Modified**. Answering, notes and delegation rules within 4,096 characters, session block included.
- `src/renderer/chiefLane.js` — **Modified**. Answer card, delegate card detail, notes chip and the answered notice.
- `src/renderer/styles/components/chief.css` — **Modified**. Styles for the answer options and the notes chip.
- `src/shared/ipcChannels.js` — **Modified**. `LEAD_NOTES_GET`, `LEAD_NOTES_SET` and `LEAD_ANSWERED`.
- `src/renderer/terminalManager.js` — **Modified** (added after T08). `readScreenText(id, lines, { full })`, and the screen request passes `full`.
- `src/server/screenMirror.js` — **Modified** (added after T08). `text({ lines, full })`.
- `test/leadRules.test.js` — **Modified**. Tests for answer refusals, the shell-target card, the delivery recheck, status events and note formatting (no terminal text).
- `test/promptAnswer.test.js` — **New**. Parsing of captured permission and question screens, the selected marker, unreadable screens, key sequences and same-prompt checks.
- `test/leadMcp.test.js` — **Modified**. The limit is measured with the session block, and the new tool names are checked in `CHIEF.md`.
- `test/tasksManager.test.js` — **Modified**. `addTask` keeps `acceptanceCriteria`.

## Footprint

- src/shared/leadRules.js
- src/shared/promptAnswer.js
- src/main/leadHost.js
- src/main/leadManager.js
- src/server/lead.js
- src/main/tasksManager.js
- src/templates/lead/CHIEF.md
- src/renderer/chiefLane.js
- src/renderer/styles/components/chief.css
- src/shared/ipcChannels.js
- src/renderer/terminalManager.js
- src/server/screenMirror.js
- test/leadRules.test.js
- test/promptAnswer.test.js
- test/leadMcp.test.js
- test/tasksManager.test.js

## Dependencies

None.

## Sequencing

1. **Check again at delivery.**
   - Add `leadRules.deliveryRefusal` with tests.
   - Delivery items carry `expectAgent` and `system`. The pump runs the check before every write and cancels with a reason.
   - The Start-queue prompt and the queue-start prompt become `system` items.
2. **Card for shell targets.**
   - `leadRules.needsApproval(…, { shellTarget })` with tests.
   - `terminal_send` asks for a card when the target has no agent, in every mode.
3. **Approval wait and session block.**
   - `queue_start` takes `wait` (default 60 s) and returns `pending_approval`, starting the item on a later approval.
   - Export `sessionBlock` without the mode.
   - `test/leadMcp.test.js` checks `CHIEF.md` plus the session block for a 300-character path.
4. **Wait on several terminals.** `terminal_wait` takes `ids` and returns the first to stop.
5. **Note rules.** `leadRules.statusEvents` and `formatNote`, with tests. The tests include that extra fields such as a status message never reach the note.
6. **Note watcher.**
   - The host watcher starts with `startChief` and stops with `stopChief`.
   - It polls once a second while notes are on and skips terminals in an active `terminal_wait` of that Chief.
   - It batches for 3 s into one open `system` note item for the Chief.
   - Add `getNotes` / `setNotes` in `~/.frame/lead.json`.
7. **Notes setting end to end.**
   - `LEAD_NOTES_GET` / `LEAD_NOTES_SET` in `ipcChannels.js`.
   - leadManager routes them, and the server's `lead.notes` method answers for server Chiefs.
   - The chiefLane notes chip, with its `chief.css` styles.
8. **Prompt parser.**
   - Capture the screens of a real Claude (≥ 2.1.331) permission prompt and an `AskUserQuestion` menu, single and multi-question, in a scratch node-pty run.
   - Add `src/shared/promptAnswer.js` with `test/promptAnswer.test.js`, using those screens inline.
9. **`terminal_answer` in the host.**
   - `leadRules.answerRefusal` with tests.
   - The approval record (T5).
   - Whole-screen reads (T12): `full` in `terminalManager.readScreenText` and `screenMirror.text`, passed through `leadManager` and `src/server/lead.js`.
   - Delivery: user quiet gate, read the screen again plus `samePrompt`, `answerKeys`, 5 s confirmation (the status leaves `approval` or the prompt changes).
   - `adapter.onAnswered` on both machines (`leadManager`, `src/server/lead.js`).
10. **Answer card and notice.**
    - chiefLane renders `terminal_answer` cards with radio options; picking another option sends `edited` with its number.
    - Add `LEAD_ANSWERED` in `ipcChannels.js`. leadManager forwards the server's `lead.answered`, and chiefLane shows the notice.
    - `chief.css` styles for the options.
11. **Delegation.**
    - `tasksManager.addTask` keeps `acceptanceCriteria`, with a test.
    - `adapter.createTask` on both machines.
    - The `queue_add` and `task_delegate` tools: card (unless `start:false`), create, queue through `adapter.queue.change` with `queueRules.add`, then launch through the existing `launch()`. When the limit is reached the result is `queued`.
    - chiefLane shows the delegate card's detail.
12. **Chief role.**
    - Rewrite `CHIEF.md`: commands for `terminal_answer`, `task_delegate`, `queue_add` and `terminal_wait{ids}`; what `[Frame]` notes are; the answering rules (no sign-in); "start only work the user asked for".
    - Stay within the limit test from step 3. `test/leadMcp.test.js` checks the new tool names.
