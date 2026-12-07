---
keywords: chief, single point of contact, answer agent prompts, event notes, delegate, full auto, work queue, supervisor
related: lead-agent, work-queue, queue-review-and-pr, sidebar-redesign-agent-desk, agent-dispatch
---
The Chief became the user's single point of contact for a project's agents on one machine.

What changed:
- **Answering prompts.** `terminal_answer` picks an option on an agent's permission prompt or question menu. In user-guided mode a card shows the prompt's options with the Chief's pick; in full auto the Chief answers by itself and the user gets a notice. A sign-in is never answered.
  - The options are parsed from the whole screen (`src/shared/promptAnswer.js`).
  - Arrows, then Enter, select the answer.
  - It counts as landed when the status leaves approval or the prompt on screen changes.
- **Event notes.** A per-Chief watcher (1 s poll, 3 s batch) writes one mergeable `[Frame]` note when an agent finishes, waits on the user, exits or closes. Notes are on by default; the toggle lives in `~/.frame/lead.json`, shown as a chip on the Chief terminal.
- **Delegation.** `task_delegate` creates a task with acceptance criteria, then queues it and starts it through work-queue's `launch()`. `queue_add` queues an existing task or spec. `terminal_wait` takes `ids`.
- **Review fixes.**
  - Every delivery is checked again right before the write, so text meant for an agent never reaches the shell it left.
  - A send to a plain shell always asks, full auto included.
  - `queue_start` honours `wait`.
  - The instructions no longer state the mode, and the limit test measures the session block.
- **Follow-ups after review.**
  - Notes and the Start-queue prompt wait for an empty Chief input box. Claude's placeholder is drawn dim, so reads use `dropDim`.
  - An answer that leaves a lasting permission ("always allow", "switch to auto mode") asks the user in every mode.
  - `test/leadHost.test.js` covers the host's behaviour on captured Claude screens.

Why this path:
- Reverses lead-agent's "send never answers prompts" by the user's decision, through its own action: text is still never typed into a menu.
- Rejected: cards in both modes, opening agents in shared checkouts, a wait-only design, and ptyManager events (other specs' footprint).

Result: 12 tasks plus 3 follow-ups, `npm test` passes (1,907). Verified against a real Claude Code 2.1.337: a Bash prompt answered "No", a two-question form answered through Submit, and the user's different pick delivered from a card. The renderer UI (chips, cards, notices) was not run in a live window.

Rules for later work:
- Read prompts with `readScreen(id, lines, { full: true })`: the cursor sits on the selected option.
- Check Claude's input box with `{ full: true, dropDim: true }` and `inputDraft`.
- Notes carry only Frame's own facts (`formatNote`), never terminal text.
- Answering is pinned to Claude's observed TUI. Re-capture the screens (test/promptAnswer.test.js) when Claude's prompts change.

Chain: spec.md → plan.md → tasks.md → outcome.md
