---
keywords: full auto, spec.new, unbound session, start notice, resume full auto, flow mode
related: full-auto-spec-flow, cli-spec-command-parity, new-spec-agent-handoff
---

# Full-auto start for outside-written specs

## Problem

A spec written with `/spec.new` in a session Frame's New spec did not open
(a plain Claude Code terminal, a Frame terminal, this kind of chat) is not bound
to a lane. When the user picks **Full auto** at the end, Frame does nothing on
its own (full-auto-spec-flow D8) and the agent tells the user to find the spec's
page and click **Resume Full Auto…**. The user asked for "start to finish with
no further questions" and gets an errand instead: switch screens, find the spec,
open it, click. It reads as a bug ("why can't it just go on from here?").

## Goal

When Frame sees a spec it is not bound to switch to full auto while the window
is open, it shows a notice naming the spec — *"<title> is set to full auto.
Start the run?"* — with **Start** and **Not now**. Start does exactly what
Resume Full Auto… does: one new session with the autonomous flags runs plan →
tasks → implement to the end. Not now closes the notice; the spec page keeps
offering Resume Full Auto…. The `spec.new` hand-off text for this case tells
the user the notice will appear.

## Constraints

- **A file write alone never launches a flagged agent** (full-auto-spec-flow
  D8, kept): an unbound spec starts only on the user's click. Bound specs (New
  spec) keep starting automatically, unchanged.
- Only a live transition this window observes counts, as in
  `specFlow.shouldStartFullAuto`: the previous snapshot did not say full auto,
  the new one does, phase `specified`. Opening or switching a project shows no
  notice. A live transition that did not come from a local agent (a `git pull`,
  another window) shows the notice too — the click is the guard (decided with
  the user, 2026-12-07).
- At most one notice per spec per session; Start never launches a second run
  when one is already live for that spec (`fullAutoStarted`, live-lane check).
- Start reuses the existing full-auto launch (`dispatchFullAuto`) — no second
  launch path, no new permission handling.
- Full auto stays Claude Code only (full-auto-spec-flow D7).
- The hand-off text stays in `toolVocabulary.FULL_AUTO_HANDOFF.unbound` and
  keeps the bare-CLI fallback (`implement-launch.js <slug> --full-auto`) for
  when Frame is not open.
- The decision rule lives in a pure module tested with `node --test`; the
  notice's DOM is not tested.

## Success Criteria

- When `/spec.new` typed in an unbound session records `flow_mode: "full-auto"`
  while Frame has the project open, then within a few seconds Frame shows the
  notice naming the spec, with Start and Not now.
- When the user clicks Start, then a full-auto run starts in a new session,
  the same as Resume Full Auto…, and the notice closes.
- When the user clicks Not now, then nothing starts and the spec page shows
  Resume Full Auto….
- When a spec written through New spec switches to full auto, then the run
  starts on its own as today and no notice is shown.
- When a project is opened or switched to and a spec in it is already in full
  auto, then no notice is shown.
- When the same transition is pushed again in the session, then no second
  notice and no second run.
- When `spec.new` ends in full auto in an unbound session, then the agent's
  closing message says Frame will ask to start the run, with Resume Full Auto…
  and the CLI command as fallbacks.

## Out of Scope

- Continuing plan → tasks → implement in the same session that wrote the spec.
- Full auto for Codex.
- Specs of server projects (Frame Server).

