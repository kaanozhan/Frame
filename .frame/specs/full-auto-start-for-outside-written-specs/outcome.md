## T01 — Add fullAutoTransitionAction and make shouldStartFullAuto delegate to it

Added fullAutoTransitionAction(prev, next, { bound, started, offered }) → 'start' | 'offer' | null with the FULL_AUTO_START / FULL_AUTO_OFFER constants to src/shared/specFlow.js. shouldStartFullAuto now wraps it (=== 'start'), so its existing tests hold unchanged. Three tests in test/specFlow.test.js cover start vs offer, once per session and never after a start, and no live transition.

_Captured: 2026-12-09 · 2 file change(s)_

---

## T02 — Add canStartOfferedRun on top of fullAutoResumeAction

Added canStartOfferedRun({ entry, sameProject, started, laneAlive }) to src/shared/specFlow.js. It refuses a switched project or a run already started, and otherwise defers to fullAutoResumeAction, so Start and Resume Full Auto… share one rule. Two tests in test/specFlow.test.js pin what it allows (specified and later phases) and what it refuses.

_Captured: 2026-12-09 · 2 file change(s)_

---

