## T01 — Add fullAutoTransitionAction and make shouldStartFullAuto delegate to it

Added fullAutoTransitionAction(prev, next, { bound, started, offered }) → 'start' | 'offer' | null with the FULL_AUTO_START / FULL_AUTO_OFFER constants to src/shared/specFlow.js. shouldStartFullAuto now wraps it (=== 'start'), so its existing tests hold unchanged. Three tests in test/specFlow.test.js cover start vs offer, once per session and never after a start, and no live transition.

_Captured: 2026-12-09 · 2 file change(s)_

---

