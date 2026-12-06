# Outcome — Chief as the single point of contact

## T01 — Re-check every delivery before writing

Added `leadRules.deliveryRefusal(item, target, ctx)`: right before every write the pump now re-runs `sendRefusal` and cancels an item that was asked for an agent when the terminal has none any more, so a later-approved or queued message is never typed into the shell an exited Claude left behind. `enqueueDelivery` gained `{ expectAgent, system }`; `terminal_send` passes the agent seen at request time (the approval path delivers minutes later), and the Start-queue prompt and the queue-start prompt are `system` items (allowed into the Chief itself, still caught by the agent-gone check). Verified with a scratch host: a send queued behind a working Claude was cancelled with zero writes after the shell came back, and a later send to a ready Claude was delivered.

_Captured: 2026-12-06 · 3 file changes_

---

## T02 — Require a card for sends to plain shells in every mode

`leadRules.needsApproval(action, mode, { shellTarget })` now returns true for a shell target in every mode (an action that opts out, such as a read, still never asks). `terminal_send` treats a target with no agent as a shell target, so full auto still raises a card there; the card's summary ends with "— runs as a shell command" and its payload carries `shell: true` for the renderer. Verified with a scratch host in full auto: a send to a ready Claude was delivered at once, a send to a ready shell returned `pending_approval` with one card.

_Captured: 2026-12-06 · 3 file changes_

---

## T03 — Give queue_start a wait and drop the send mode from the session block

`queue_start` takes `wait` (default 60 s, like `terminal_send`) instead of holding the tool call for a fixed 300 s; undecided after that it returns `pending_approval` and still starts on a later approval. The session block moved into a pure, exported `sessionBlock({ projectPath, machineLabel })` that no longer states the send mode (it points to `terminals_list`), and `test/leadMcp.test.js` now measures `CHIEF.md` plus that block for a 300-character path and a long server label against 4,096. Verified with a scratch host: a user-guided `queue_start` with `wait: 1` returned `pending_approval` after ~1 s.

_Captured: 2026-12-06 · 2 file changes_

---

## T04 — Let terminal_wait follow several terminals

`terminal_wait` now takes `ids` (up to 20) as well as `id` (only `seconds` is required) and returns the first terminal that stops working as `{ id, status, kind?, timedOut }`; on a timeout with several ids it adds `all` with every status, and unknown ids come back as `notFound` instead of failing the call. Verified with a scratch host: waiting on two working terminals returned the one that turned to `approval` after ~0.7 s, a single-id timeout and a plain `id` call behaved as before.

_Captured: 2026-12-06 · 1 file change_

---

## T05 — Add the event-note rules

Added pure `statusEvents(prev, next)` and `formatNote(events, { workspaceOf, queueItemOf, maxLines })` to `src/shared/leadRules.js`. Events cover agent terminals only: finished (working → ready), waiting (→ approval), closed (ended or gone) and, beyond the plan's three, `exited` — the agent left and the terminal is back at its shell, which the Chief must know because its delegate is gone. `formatNote` uses only the terminal id, workspace, event, a whitelisted prompt kind (permission / question / auth) and a queue item's id and state, strips names to letters, digits and a few separators, keeps the last event per terminal and caps at 8 lines; tests prove injected `msg`/`screen` text and unknown kinds never appear.

_Captured: 2026-12-06 · 2 file changes_

---

## T06 — Add the event-note watcher and the notes setting

Each registered Chief now gets a watcher (started in `startChief`, stopped in `stopChief`/`close`) that snapshots its in-scope terminals once a second, runs `rules.statusEvents`, batches 3 s and writes one `[Frame]` note into the Chief as a `system` delivery item; while that item is still queued (and not being written — a new `writing` flag set by the pump) later changes merge into it, so a busy Chief gets one up-to-date note. Terminals in an active `terminal_wait` are left out and their state is taken as seen when the wait ends. `~/.frame/lead.json` now holds `notes` beside `modes` (`getNotes` defaults to on, `setNotes`). Verified with a scratch host: a waited-on terminal produced no note, a permission prompt that turned into an agent exit merged into one note delivered only once the Chief went idle, its status message never appeared, and turning notes off stopped them.

_Captured: 2026-12-06 · 1 file change_

---

## T07 — Wire the notes setting end to end

Added `LEAD_NOTES_GET` / `LEAD_NOTES_SET`; leadManager answers them from the desktop host or routes them to a server Chief's `lead.notes` method (new in `src/server/lead.js`), the same way the mode travels. On the Chief terminal a "Notes on / Notes off" chip sits beside the mode chip while the session runs. Deviation: the mode chip, the notes chip and the queue bar now share one absolutely positioned `.chief-topbar` flex row instead of each being placed with a hard-coded right offset (the queue bar's `+104px` would have overlapped a third chip). Not run in a live Frame window; covered by syntax checks and the suite.

_Captured: 2026-12-06 · 5 file changes_

---

## T08 — Capture real Claude prompt screens and add the prompt parser

Drove a real Claude Code 2.1.337 in a scratch node-pty run behind xterm-headless (answering its OSC 7501 probe like Frame) through the folder trust question, a Bash permission prompt, a single AskUserQuestion menu and a two-question form, and added `src/shared/promptAnswer.js` (`parsePrompt`, `choiceRefusal`, `answerKeys`, `samePrompt`) with `test/promptAnswer.test.js` built on those screens (scratch path shortened). Two findings change the plan: the cursor sits on the selected option, so Frame's cursor-bounded screen read (`readScreenText`, `screenMirror.text`) cuts off every option below it — T09 needs a whole-screen read in `src/renderer/terminalManager.js` and `src/server/screenMirror.js`, neither in this plan's Files; and a multi-question form sends no new status report between questions (its `msg` stays on the first), so confirmation must also accept "the prompt on screen changed". Also beyond the plan: the trust question's options are unnumbered, and "Type something." is refused as `needs-text`.

_Captured: 2026-12-06 · 2 file changes_

---

## T09 — Add the terminal_answer tool to the host

Added `leadRules.answerRefusal` (only a terminal on a prompt; never a sign-in, a conductor lane or the Chief itself) and the `terminal_answer` tool: it reads the prompt from the whole screen, raises a `terminal_answer` card in user-guided mode (the user may pick another option, sent as `edited` with its number), and `answerNow` waits for the user to stop typing, re-reads and checks `samePrompt`, sends arrows then Enter, and confirms within 5 s when the status leaves approval or the prompt changes, returning the next screen of a multi-question form. `terminal_read` now includes `prompt` for a terminal on a prompt, `terminal_send`'s refusal points at `terminal_answer`, and the watcher cancels answer cards whose prompt was answered in its terminal. Deviations, recorded in plan T12 with the user's go-ahead: whole-screen reads (`full`) in `src/renderer/terminalManager.js` and `src/server/screenMirror.js`; `LEAD_ANSWERED` and the desktop/server `onAnswered` landed here rather than in T10. Verified against a real Claude 2.1.337 driven by the real leadHost: full auto answered a Bash prompt "No" (no file created, notice emitted), a two-question form was answered screen by screen through Submit, and a user-guided card delivered the user's different pick.

_Captured: 2026-12-06 · 9 file changes_

---

## T10 — Show answer cards and full-auto answer notices

A `terminal_answer` card now shows the agent's prompt (question block) and its options as a radio list with the Chief's pick selected and tagged "Chief"; "Type something." is disabled, and Approve with another option sends `edited` with that option's number. leadManager forwards a server's `lead.answered` with desktop ids, and chiefLane shows a notice "Chief answered <terminal>: <question> → <answer>" for every full-auto answer. Beyond the plan: a shell-target send card (T02) is titled "… — runs as a shell command", and clicks/keys in the options no longer reach the terminal underneath. `LEAD_ANSWERED` itself landed in T09. Not run in a live Frame window yet.

_Captured: 2026-12-06 · 3 file changes_

---

## T11 — Add delegation: task_delegate and queue_add

`tasksManager.addTask` now keeps a non-blank `acceptanceCriteria` (tested). Both adapters gained `createTask` (desktop: the Mac's tasks.json; server: the clone's), and leadHost registers `queue_add` (an existing task by id or spec by slug, read from this machine's checkout through `frameStore.resolveSpecDir`, as the meta-path guard requires — spec slugs are validated so a path cannot escape `.frame/specs/`; never starts) and `task_delegate` (title, description and criteria required; a card in user-guided mode unless `start: false`; then create task → `queueRules.add` → the existing `launch()`, or `queued` when the parallel limit or the slots are used up). chiefLane's card for a delegated task shows the task as the agent will get it. Verified with a scratch host on a temp project: add/duplicate/spec/unknown refusals, a `start: false` delegation creating a task with criteria and a queued item, a user-guided delegation returning `pending_approval` with one card, and a full-auto start outside a git repo failing cleanly with the item marked failed.

_Captured: 2026-12-06 · 6 file changes_

---

## T12 — Rewrite the Chief's role for answering, notes and delegation

Rewrote `src/templates/lead/CHIEF.md` (3,420 characters; 3,908 with the session block for a 300-character path, under 4,096): the Chief is now the user's single point of contact, with steps and commands for `terminal_answer`, `task_delegate`, `queue_add` and multi-id `terminal_wait`, the rule that `[Frame]` lines are status updates rather than the user's instructions, "start work only when the user asked for it" (replacing "never start the queue unasked"), and answering rules: never a sign-in, and ask the user when an answer could do harm (pushing, deleting, secrets) or is unclear — a judgment rule in the role, not a hard refusal, since the user chose full-auto answers. `test/leadMcp.test.js` checks the new tool names and the `[Frame]` rule.

_Captured: 2026-12-06 · 2 file changes_

---

## Follow-up — Notes never join the user's unsent draft in the Chief

The review after T12 found that a `[Frame]` note waited only for the Chief to be ready and the user to pause 4 s, so a long message the user was still writing in the Chief could get the note appended and submitted with it. Frame's own items into the Chief (notes, the Start-queue prompt) now wait until Claude's input box is empty. The box is read from the whole screen with dim cells left out: a capture on Claude Code 2.1.337 showed that the empty box's placeholder (`Try "write a test for <filepath>"`) is drawn dim (SGR 2) and typed text is not. That is the only difference on screen. Added `bufferLineText(line, { dropDim })` and `inputDraft(screen)` to `src/shared/promptAnswer.js` (tested), a `dropDim` read option in `terminalManager.readScreenText` and `screenMirror.text` (checked through a real mirror), and the draft wait in the leadHost pump.

_Captured: 2026-12-07 · 7 file changes_

---

## Follow-up — Lasting permissions always ask the user

Claude's permission prompt also offers "Yes, and always allow access to … from this project" and "Yes, and switch to auto mode" (seen in the T08 capture). In full auto the Chief could pick these, which changes that agent's permissions for the rest of its session. Answering only the one prompt would not. `promptAnswer.isLastingOption` recognises such options (also "don't ask again" from older CLIs), and `leadRules.needsApproval(…, { lasting })` makes an answer that picks one raise a card in every mode, like a send to a plain shell. The card is titled "— a lasting permission". Tested in `test/promptAnswer.test.js` and `test/leadRules.test.js`.

_Captured: 2026-12-07 · 6 file changes_

---

## Follow-up — Host behaviour under test

Added `test/leadHost.test.js` (10 tests, about 3 s). It drives the real `createLeadHost` through tool calls against stub terminals and checks:
- the delivery-time check (no text reaches a shell an agent left behind) and the shell-target card;
- `terminal_wait` across several ids;
- event notes: merged, the waited terminal left out, the off switch, and waiting out an unsent draft;
- `terminal_answer` on the captured Claude screens: arrow keys + Enter, the notice, lasting permissions asking, refusals for sign-in, free text and no prompt, the user's own pick typed, a moot card cancelled;
- delegation on a temp project.

To make this possible:
- `createLeadHost` takes a `timing` override (defaults unchanged).
- Its "at most this long" race timers no longer keep a process alive (`expire`, unref'd).
- The captured screens moved to `test/fixtures/claudePrompts.js`, which both test files use.

The scratch checks used during T01–T11 are now these tests.

_Captured: 2026-12-07 · 4 file changes_

---

