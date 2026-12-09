# Tasks — Full-auto start for outside-written specs

- T01 · Add `fullAutoTransitionAction(prev, next, { bound, started, offered })` to `src/shared/specFlow.js`, make `shouldStartFullAuto` delegate to it, and pin start / offer / null, once-per-session and never-after-start in `test/specFlow.test.js`
- T02 · Add `canStartOfferedRun({ entry, sameProject, started, laneAlive })` to `src/shared/specFlow.js` on top of `fullAutoResumeAction`, and pin it in `test/specFlow.test.js`
- T03 · Add a `dismissLabel` option to `src/renderer/notify.js` that renders a sticky toast's dismiss as a labelled text button, with its `.toast-dismiss` style in `src/renderer/styles/components/panels.css`
- T04 · Show the "<title> is set to full auto. Start the run?" notice for an unbound spec's live switch in `src/renderer/agentDispatch.js`: `fullAutoOffered`, `_startFullAutoOnTransition` on `fullAutoTransitionAction`, and `_offerFullAutoStart` whose Start runs `dispatchFullAuto` only when `canStartOfferedRun` allows it (else the "Nothing started" info toast) and whose Not now dismisses
- T05 · Rewrite `FULL_AUTO_HANDOFF.unbound` in `scripts/toolVocabulary.js` to say Frame will ask to start the run, keeping Resume Full Auto… and the `implement-launch.js <slug> --full-auto` fallback, and extend the #224 test in `test/spec-command-hint.test.js` to pin it
