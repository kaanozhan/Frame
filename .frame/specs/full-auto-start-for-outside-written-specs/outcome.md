## T01 — Add fullAutoTransitionAction and make shouldStartFullAuto delegate to it

Added fullAutoTransitionAction(prev, next, { bound, started, offered }) → 'start' | 'offer' | null with the FULL_AUTO_START / FULL_AUTO_OFFER constants to src/shared/specFlow.js. shouldStartFullAuto now wraps it (=== 'start'), so its existing tests hold unchanged. Three tests in test/specFlow.test.js cover start vs offer, once per session and never after a start, and no live transition.

_Captured: 2026-12-09 · 2 file change(s)_

---

## T02 — Add canStartOfferedRun on top of fullAutoResumeAction

Added canStartOfferedRun({ entry, sameProject, started, laneAlive }) to src/shared/specFlow.js. It refuses a switched project or a run already started, and otherwise defers to fullAutoResumeAction, so Start and Resume Full Auto… share one rule. Two tests in test/specFlow.test.js pin what it allows (specified and later phases) and what it refuses.

_Captured: 2026-12-09 · 2 file change(s)_

---

## T03 — Add notify's dismissLabel option and the .toast-dismiss style

Added a dismissLabel option to src/renderer/notify.js. On a sticky toast it renders the dismiss as a worded text button (class toast-dismiss) instead of the ×. The matching borderless, muted style went into src/renderer/styles/components/panels.css. Existing callers are unchanged; DOM order stays message · action · dismiss, as planned.

_Captured: 2026-12-09 · 2 file change(s)_

---

## T04 — Show the Start / Not now notice for an unbound spec's switch to full auto

Switched _startFullAutoOnTransition in src/renderer/agentDispatch.js to fullAutoTransitionAction. 'start' dispatches as before. 'offer' marks the new fullAutoOffered set and shows _offerFullAutoStart's sticky toast, with Start and a 'Not now' dismissLabel. Start re-checks canStartOfferedRun against the project captured at offer time, then calls dispatchFullAuto or tells the user nothing started. No deviation from plan.md; Start and Not now still need a manual check in the running app (no DOM harness).

_Captured: 2026-12-09 · 1 file change(s)_

---

## T05 — Say in the unbound spec.new hand-off that Frame will ask to start the run

Rewrote FULL_AUTO_HANDOFF.unbound in scripts/toolVocabulary.js to say a notice with Start and Not now will appear, keeping Resume Full Auto… and the implement-launch.js --full-auto fallback; its docblock updated. Deviation: the plan said to extend the #224 test; a new test beside it in test/spec-command-hint.test.js pins the wording instead, leaving #224's own assertions as they were. The .frame/bin copy was not touched (Frame restages it, plan D11).

_Captured: 2026-12-09 · 2 file change(s)_

---

