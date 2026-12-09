---
keywords: full auto, spec.new, unbound session, start notice, resume full auto, flow mode, toast
related: full-auto-spec-flow, cli-spec-command-parity, new-spec-agent-handoff
---
A spec written by a `/spec.new` Frame did not start (terminal, Frame terminal, any unbound session) that switches to full auto while the window watches now gets a sticky toast: "<title> is set to full auto. Start the run?" with Start and Not now. Start calls `dispatchFullAuto`, the same launch Resume Full Auto… uses. Not now only closes the toast; the spec page keeps Resume Full Auto…. Bound specs (New spec) still auto-start, unchanged.
Rule: `specFlow.fullAutoTransitionAction(prev, next, { bound, started, offered })` → 'start' | 'offer' | null. It acts only on a live transition (previous entry not full auto, next full auto, phase specified), once per spec per session (`fullAutoOffered`), never after a start (`fullAutoStarted`). `shouldStartFullAuto` is now a wrapper around it. At the click, `canStartOfferedRun` re-checks: same project as at offer time (dispatchFullAuto reads the current one), not started, and `fullAutoResumeAction` (no live full-auto lane, work left).
Why this path: `notify` is the single toast layer, so the notice is a toast with a new `dismissLabel` option (a worded sticky dismiss). Rejected: a dedicated card component, and a general `actions[]` API. A later toast can replace the notice; that leaves the user where Not now does. full-auto-spec-flow D8 holds: a file write alone never launches a flagged agent; the click is the guard.
Hand-off: `FULL_AUTO_HANDOFF.unbound` (scripts/toolVocabulary.js) says Frame will ask, with Resume Full Auto… and `implement-launch.js <slug> --full-auto` as fallbacks.
Rules for future work: keep full-auto start decisions in specFlow (pure, tested); any new start surface must go through dispatchFullAuto and re-check canStartOfferedRun at the click. The toast DOM and the agentDispatch wiring are untested (no DOM harness).
Followup: this run was launched on main because the spec lived there; task-spec-run-in-workspace-from-main tracks giving main-resident specs a workspace before a run.

Chain: spec.md → plan.md → tasks.md → outcome.md
