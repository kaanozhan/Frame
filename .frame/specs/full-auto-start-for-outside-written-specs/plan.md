# Plan — Full-auto start for outside-written specs

## Architecture

### Resolved plan-time decisions

- **D1 · Where the notice lives (business).** Chosen: the renderer's toast
  layer (`notify`), as a sticky info toast — message, a **Start** button
  (`action`) and a **Not now** button (the sticky dismiss, labelled). Rejected:
  a dedicated card component like the analytics notice. Why: `notify` is the
  renderer's single toast layer by rule ("do not add per-panel showToast
  copies"), and it already carries action toasts for things the user acts on
  from wherever they are (Open brief). Trade-off accepted: a later toast
  replaces it, which leaves the user exactly where Not now does — the spec
  page's Resume Full Auto…. (auto-decided — full auto)
- **D2 · Notice wording (business, silent).** `"<title> is set to full auto.
  Start the run?"`, buttons `Start` and `Not now` — the spec's own text.
  `<title>` is the SPEC_DATA entry's `title`, falling back to the slug.
- **D3 · Start when the run can no longer start (business, silent).** When
  Start is clicked but a full-auto run is already live for the spec, the spec
  has left full auto or has nothing left (`done`), or the window has switched
  project since the notice appeared, nothing is launched and an info toast
  says `Nothing started — <title> is already running, or no longer waiting to
  start.` Why: C3 forbids a second run, and `dispatchFullAuto` reads the
  *current* project, so a click after a switch must not launch into the wrong
  one.
- **D4 · Several unbound specs switching at once (business, silent).** Each
  gets its own notice; the toast layer shows one at a time, so a newer notice
  replaces an older one, whose spec keeps Resume Full Auto…. Why: follows
  from D1; simultaneous outside full-auto switches are rare.
- **D5 · New-spec runs whose binding failed (business, silent).** A spec
  written by New spec whose lane did not get bound (the single-live-lane rule
  refused: two concurrent creations) is unbound, so it now gets the notice
  instead of nothing. Why: falls out of "not bound"; it is strictly better
  than the silent case it replaces.
- **D6 · Shape of the decision rule (technical).** Chosen: a new pure
  `fullAutoTransitionAction(prevEntry, nextEntry, { bound, started, offered })`
  in `src/shared/specFlow.js` returning `'start' | 'offer' | null`, so the whole
  rule — live transition, bound vs not, once per session, never after a start
  — is one tested function. `shouldStartFullAuto` stays, as a thin wrapper
  (`=== 'start'`), so its meaning and its pinned tests hold. Rejected: a second
  `shouldOfferFullAuto` that repeats the transition test, with once-per-session
  left untested in `agentDispatch`. (auto-decided — full auto)
- **D7 · Click-time guard (technical, silent).** A pure
  `canStartOfferedRun({ entry, sameProject, started, laneAlive })` in
  `specFlow.js`: false when the project changed, a run was started this
  session, or `fullAutoResumeAction(entry, laneAlive)` is null (not full auto,
  no work left, live full-auto lane). `laneAlive` is
  `getSpecLaneInfo(slug).fullAuto`, the same signal the spec page's locked bar
  uses, so Start and Resume Full Auto… agree on "already running".
- **D8 · How `notify` gets a "Not now" button (technical).** Chosen: a new
  `dismissLabel` option — with `sticky`, the dismiss control renders as a text
  button carrying that label instead of the `×`. Rejected: a general
  `actions: [...]` array. Why: smallest change; every existing caller is
  untouched, and dismissing is what Not now does. (auto-decided — full auto)
- **D9 · Test posture (technical).** Chosen: pure logic and data transforms
  only — `test/specFlow.test.js` pins the two new rules, and
  `test/spec-command-hint.test.js` pins the new hand-off text a terminal-typed
  `/spec.new` receives. The toast DOM and the `agentDispatch` wiring are not
  tested. Why: matches the testing record (pure modules covered, DOM-coupled
  renderer code not covered — re-verified: still no DOM harness) and the spec's
  own constraint. (auto-decided — full auto)
- **D10 · IN-FLIGHT collision on `agentDispatch.js` (technical, silent).**
  `audit-q3-cross-platform` (planned since 2026-07-20) lists
  `src/renderer/agentDispatch.js` in its footprint, but its plan marks that
  entry over-declared and its edit dropped. Proceed; no overlap in the
  full-auto code.
- **D11 · The `.frame/bin/` copies (technical, silent).** Only
  `scripts/toolVocabulary.js` changes; `.frame/bin/toolVocabulary.js` is the
  copy Frame.app stages on project open. Why: the earlier hand-off fix
  (`f39161fd`, #224) changed `scripts/` only, and `.frame/` is outside the
  footprint by rule.
- **D12 · Claude Code only (technical, silent).** No change: the notice's
  Start goes through `dispatchFullAuto`, which stages `spec.auto` for
  `claude-code` and nothing else, exactly like Resume Full Auto….

### Data

No new persisted data. Two session-scoped sets in `agentDispatch`:

- `fullAutoStarted` (exists) — slugs a run was started for this session.
- `fullAutoOffered` (**New**, `Set<slug>`) — slugs a notice was shown for this
  session. Never cleared, like `fullAutoStarted`: at most one notice per spec
  per session.

### Components

- **`specFlow.js` (pure).**
  - `fullAutoTransitionAction(prevEntry, nextEntry, { bound, started, offered })`
    → `null` when `started`; `null` unless the live transition holds (previous
    entry present and not full auto, next entry full auto, phase `specified`);
    `'start'` when `bound`; otherwise `'offer'` unless `offered`.
  - `shouldStartFullAuto(prev, next, isBound)` → `fullAutoTransitionAction(prev,
    next, { bound: isBound }) === 'start'` (behaviour unchanged).
  - `canStartOfferedRun({ entry, sameProject, started, laneAlive })` → see D7.
- **`notify.js`.** `show(message, type, { sticky, action, visibleMs,
  dismissLabel })`: with `sticky` and a `dismissLabel`, the dismiss button gets
  class `toast-dismiss` and the label as its text; otherwise the `×` as today.
  DOM order stays message · action · dismiss.
- **`agentDispatch.js`.** `_startFullAutoOnTransition` asks
  `fullAutoTransitionAction` per slug with `bound = !!_assignedLane(slug)`,
  `started = fullAutoStarted.has(slug)`, `offered = fullAutoOffered.has(slug)`:
  - `'start'` → today's `dispatchFullAuto` call, unchanged.
  - `'offer'` → `fullAutoOffered.add(slug)` and `_offerFullAutoStart({ slug,
    title, projectPath })`: a sticky `notify.info` with `action: { label:
    'Start', onClick }` and `dismissLabel: 'Not now'`.
  - Start's `onClick` → `canStartOfferedRun({ entry:
    knownSpecEntries.get(slug), sameProject: state.getProjectPath() ===
    projectPath && knownSpecProject === projectPath, started:
    fullAutoStarted.has(slug), laneAlive: !!(getSpecLaneInfo(slug) ||
    {}).fullAuto })`; true → `dispatchFullAuto({ slug, title })` (errors are
    already toasted by `_fail`); false → the D3 info toast.
  - Not now → the toast's own dismiss; nothing else. The spec page already
    offers Resume Full Auto… for a full-auto spec with no live run
    (`specNextAction.js:46`).
  - Project open/switch: `_onSpecData` already passes no `previousEntries` on
    the first push for a project, so no transition and no notice.
- **Hand-off text.** `FULL_AUTO_HANDOFF.unbound` says Frame will ask: *"Frame
  will ask to start the run: a notice naming this spec appears in Frame with
  **Start** and **Not now**. If it does not — Frame is not open on this
  project, or you chose Not now — open the spec's page in Frame and click
  **Resume Full Auto…**, or run `node .frame/bin/implement-launch.js <slug>
  --full-auto` in a fresh terminal."* `spec-command-hint.js` already hands
  `unbound` over verbatim; no change there.

## Files

- `src/shared/specFlow.js` — **Modified** — add `fullAutoTransitionAction` and `canStartOfferedRun`; `shouldStartFullAuto` delegates to the former.
- `test/specFlow.test.js` — **Modified** — pin the start/offer/null outcomes, once-per-session, never-after-start, and the click-time guard.
- `src/renderer/notify.js` — **Modified** — `dismissLabel` option: a labelled dismiss button for sticky toasts.
- `src/renderer/styles/components/panels.css` — **Modified** — `.app-toast .toast-dismiss` text-button style.
- `src/renderer/agentDispatch.js` — **Modified** — `fullAutoOffered`, the offer branch in `_startFullAutoOnTransition`, `_offerFullAutoStart` with the Start guard; `dispatchFullAuto`'s docstring names the notice as a caller.
- `scripts/toolVocabulary.js` — **Modified** — `FULL_AUTO_HANDOFF.unbound` names the notice, keeps Resume Full Auto… and the CLI fallback; docblock updated.
- `test/spec-command-hint.test.js` — **Modified** — the #224 test also pins that a terminal-typed `/spec.new` says Frame will ask, with both fallbacks.

## Footprint

- src/shared/specFlow.js
- test/specFlow.test.js
- src/renderer/notify.js
- src/renderer/styles/components/panels.css
- src/renderer/agentDispatch.js
- scripts/toolVocabulary.js
- test/spec-command-hint.test.js

## Dependencies

None.

## Sequencing

1. **Decision rule.** In `src/shared/specFlow.js` add
   `fullAutoTransitionAction` and `canStartOfferedRun` (exported), and make
   `shouldStartFullAuto` delegate to `fullAutoTransitionAction`. In
   `test/specFlow.test.js` add tests: bound live transition → `'start'`;
   unbound → `'offer'`; unbound and already offered → `null`; started → `null`
   for both; first sight / already full auto / past `specified` / not full auto
   → `null`; `canStartOfferedRun` true only for the same project, not started,
   no live full-auto lane, full auto with work left. Existing
   `shouldStartFullAuto` tests stay green unchanged.
2. **Labelled dismiss.** In `src/renderer/notify.js` add the `dismissLabel`
   option (sticky only) and document it in the header comment; in
   `src/renderer/styles/components/panels.css` add the `.toast-dismiss` style
   beside `.toast-close` and `.toast-action`.
3. **The notice.** In `src/renderer/agentDispatch.js` add `fullAutoOffered`,
   switch `_startFullAutoOnTransition` to `fullAutoTransitionAction`, add
   `_offerFullAutoStart` (sticky info toast, Start → `canStartOfferedRun` →
   `dispatchFullAuto` or the D3 info toast; Not now dismisses), and update the
   `dispatchFullAuto` and `_startFullAutoOnTransition` docstrings.
4. **Hand-off text.** Rewrite `FULL_AUTO_HANDOFF.unbound` and its docblock in
   `scripts/toolVocabulary.js`; extend the #224 test in
   `test/spec-command-hint.test.js` to assert the "Frame will ask to start the
   run" wording, Start / Not now, Resume Full Auto… and the
   `implement-launch.js <slug> --full-auto` fallback, and still never "Frame
   starts the full-auto run".
