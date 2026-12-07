---
keywords: chief, single point of contact, answer agent prompts, event notes, delegate, full auto, work queue, supervisor
related: lead-agent, work-queue, queue-review-and-pr, sidebar-redesign-agent-desk, agent-dispatch
---

# Chief as the single point of contact

## Problem

The user's goal (2026-12-06): "bir sürü agent açıkken ben chiefle muhatap
olayım, chief ne yapıldığını görsün bilsin, hatta iş delegate edebilsin." The
Chief (lead-agent, work-queue) can list, read and message terminals and work
the queue, but three gaps still pull the user back into individual terminals:

1. **Agent prompts.** When an agent stops on a permission prompt or a question
   menu (`AskUserQuestion`), every Chief send to it is refused
   (`leadRules.js:140`). The user has to find that terminal and answer there.
   An agent that ends its turn with a question in plain text is `ready` and
   can already be answered with `terminal_send`. Only menu prompts block.
2. **No news unless asked.** `terminal_wait` follows one terminal
   (`leadHost.js:474`), and nothing wakes an idle Chief. With many agents
   running, the user learns that one finished or got stuck only by asking or
   by looking.
3. **Delegation needs a queue item.** The Chief can only start items that are
   already in the queue (`queue_list` / `queue_start` / `queue_update`).
   "Have someone fix X" has no path.

A review of the lead-agent code (2026-12-06) also found these defects, which
the user accepted for this spec:

- Refusals are checked when `terminal_send` is called, not when the message
  is delivered. A message approved or queued for a Claude session can be
  typed into the shell left behind after that session exits (`leadHost.js:287`
  only checks `ready`).
- `queue_start` waits a fixed 300 s for approval (`leadHost.js:662`).
  `terminal_send` honours `wait`.
- The Chief's instructions state the send mode at session start. After a
  switch they are stale.
- The 4,096-character test measures `CHIEF.md` alone, not the session block
  appended to it.

## Goal

The user can run many agents and deal only with the Chief terminal, on the
desktop:

- **Answer prompts through the Chief.** A new action answers an agent's
  permission prompt or question menu.
  - User-guided: Frame shows a card with the agent's question, its options and
    the Chief's proposed answer. The user approves, picks another option or
    rejects.
  - Full auto: the Chief answers by itself, permission prompts included.
- **Event notes.** While the Chief session runs, Frame writes short notes into
  it when one of the project's agent terminals finishes a turn, starts waiting
  on the user, or closes. Notes are batched. An idle Chief wakes and reports.
  `terminal_wait` also accepts several terminals and returns on the first one
  that stops working.
- **Delegation.** When the user asks for some work, the Chief writes it as a
  task (title, description, acceptance criteria), adds it to this machine's
  queue and starts it. The work runs in its own worktree through the existing
  queue and review flow. The Chief can also queue an existing task or spec.
- **The four defects above are fixed.**

The host stays machine-agnostic, so a server Chief gets the same behaviour
through its adapter.

## Constraints

- **Reverses lead-agent** ("`send` never auto-answers prompts"; terminals on a
  permission or y/n prompt are refused in both modes). This is the user's
  decision of 2026-12-06. Answering is now its own action:
  - user-guided needs a card;
  - full auto answers freely;
  - `terminal_send` to a prompt is still refused, so text is never typed into
    a menu.
- **Other hard refusals stand** in both modes: conductor lanes, `unknown`,
  `ended`, the Chief itself, and terminals outside the project or machine.
- **Sign-in prompts (`kind: auth`) stay with the user** in both modes.
- **A deny rule stays a deny.** The Chief's answer cannot lift what an agent's
  settings deny, such as `git push` in queue worktrees (work-queue D2). Denied
  actions do not prompt.
- **Full-auto answers are visible.** Each one leaves a notice naming the
  terminal, the question and the answer chosen.
- **Approval is enforced by Frame, not by the agent** (lead-agent). A
  user-guided card, not the Chief's word, is what lets an answer, a send or a
  delegated start through.
- **Event notes carry Frame's facts only.** A note is typed into the Chief's
  input, so Claude reads it with the user's authority. It may hold only facts
  Frame produced itself:
  - terminal name, workspace and status;
  - queue item id and state.

  Never text from a terminal's screen, transcript or status message. That
  would let an agent's output instruct the Chief. `CHIEF.md` says that
  `[Frame]` notes report events and are not instructions. Details come from
  `terminal_read` as tool results.
- **Notes reuse the existing delivery gate**: the Chief is ready and the user
  has not typed there in the last 4 s. Nothing replays when a Chief starts.
  Its picture comes from `terminals_list` (lead-agent D20).
- **Extends work-queue D7.** The Chief may add and start items when the user
  asked for that work in the conversation. It still never starts the queue,
  or any item, unasked. `CHIEF.md`'s "Never start the queue unasked" is
  reworded to match.
- **Keeps work-queue D10.** Mechanics live in host tools (task write, queue
  add, worktree, terminal, agent start). The Chief never runs git or a CLI.
- **Keeps queue-review-and-pr.** Review, push, PR, merge and cleanup stay on
  the user's click in Frame.
- **Keeps work-queue's trust-question exception.** Frame, not the Chief,
  answers "trust this folder?" in queue worktrees.
- **Answering drives Claude Code's terminal UI** (choice lists). This
  interface is observed, not documented. It is verified against a real Claude
  (≥ 2.1.331). Anything Frame cannot read or answer reliably is left to the
  user, with a reason.
- **`CHIEF.md` plus the session block stay within 4,096 characters.**
- **Claude Code only.** Readiness and prompts come from OSC 7501 (lead-agent
  D7).
- **Tests: pure logic only** (lead-agent D6).
- **Remote access is a separate spec** (user, 2026-12-06). This spec touches
  nothing about reaching the Chief from a phone or a browser.

## Success Criteria

**Answering prompts**

- When a target agent waits on a permission prompt or a question menu and the
  mode is user-guided, then the Chief's answer raises a card with the
  question, its options and the proposed choice. Nothing reaches the target
  until the user decides. The user can approve, pick another option, or
  reject, and the Chief is told which.
- When the mode is full auto, then the Chief's answer is delivered without a
  card, and a notice names the terminal, the question and the chosen answer.
- When the target is on a sign-in prompt, or is a conductor lane, then the
  answer is refused in both modes, with a reason.
- When the target has left the prompt before delivery (the user answered in
  the terminal, or it closed), then nothing is typed and the Chief is told.
- When `terminals_list` shows an agent waiting on the user, then it says what
  kind of prompt it is.

**Event notes**

- When the Chief session runs and one of the project's agent terminals on
  this machine finishes a turn, starts waiting on the user, or closes, then
  Frame writes one short `[Frame]` note naming the terminal and its new
  status. Changes close together are batched into one note.
- When the Chief is mid-turn or the user is typing in it, then the note waits
  and is delivered once the gate opens.
- When a note is written, then it contains no text from any terminal's
  screen, transcript or status message.
- When the user turns event notes off on the Chief terminal, then no notes
  are written for that project on that machine, and the setting persists.
- When the Chief is not running, then no notes build up for it.
- When `terminal_wait` gets several ids, then it returns as soon as the first
  of them stops working, naming which.

**Delegation**

- When the user asks the Chief to have some work done, then the Chief can
  create a task with title, description and acceptance criteria, add it to
  this machine's queue and start it, in its own worktree with the existing
  review flow.
- When the mode is user-guided, then a delegated start raises one card that
  shows the task. When the mode is full auto, it starts without a card.
- When the user names an existing task or spec, then the Chief can add it to
  the queue.
- When a server Chief delegates, then the task and the queue item land in
  that server's clone.

**Fixes**

- When a queued, or approved-later, message's target no longer qualifies at
  delivery time (its agent exited, it is on a prompt, it closed), then the
  message is cancelled with a reason and nothing is typed. In particular,
  nothing is typed into the shell an agent left behind.
- When `queue_start` or a delegated start waits for approval, then it
  honours a `wait` (default 60 s) and returns `pending_approval` after it.
- When the user switches the send mode mid-session, then nothing in the
  Chief's instructions contradicts the new mode.
- When `CHIEF.md` with its session block exceeds 4,096 characters, then a
  test fails.

## Out of Scope

- Remote access to the Chief (phone or browser, Remote Control, push
  notifications)
- Review, push, PR, merge and cleanup of finished work from the Chief
- Local ↔ server Chief link
- The Chief writing new specs
- Answering prompts in CLIs other than Claude Code
- Retiring the conductor
- Live test of a server Chief over SSH (lead-agent follow-up)

## Open Questions

- **Sends to plain shells.** In full auto the Chief can type commands into any
  project shell at its prompt. lead-agent allows this; `CHIEF.md` only asks
  the Chief not to run builds or tests. Options:
  - keep it as it is;
  - require a card for shell targets even in full auto;
  - refuse shell targets and let the Chief address only agents.
