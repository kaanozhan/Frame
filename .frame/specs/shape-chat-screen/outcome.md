## T01 — Extract the shared shaping core in cloudShape.js

Split `buildShapePrompt` into `briefBlock`, `readAndDecideSteps` and `partFieldLines`, and kept the lane prompt byte-identical (checked against a pre-change snapshot). Extracted `shapeParts({ folderPath, number, parts }, deps)` from `handleShapeRequest` as the one write path for lane and screen. Moved `isShapeable` into `src/main/cloud/cloudShape.js` (`cloudShapeService.js` now reads it) and exported `fieldMessage`. Added the tests to `test/cloudShape.test.js`.

_Captured: 2026-12-10 · 3 file change(s)_

---

## T02 — Pure Shape chat core

Wrote `src/main/cloud/cloudShapeChat.js`: the `chats.json` store (one chat per brief, proposal revisions, shaped, close-after-turn, pruning by age and by session), `PROPOSE_TOOL` / `SHAPE_POLICY` (the layer's own validators accept both), `buildShapeSessionPrompt` from T01's lines, and the proposal, Approve, summary and sentence helpers. Deviation from plan.md: `chatBySession` was not needed (`getChat` serves); `chatsOf` and the `HOST` constant were added. A proposal refusal reuses `fieldMessage`, reworded "Not shown: …". Added the tests in `test/cloudShapeChat.test.js`.

_Captured: 2026-12-10 · 2 file change(s)_

---

## T03 — Shape chat service, channels and wiring

Wrote `src/main/cloud/cloudShapeChatService.js`, the layer's `shape` host. It answers `propose_parts` at once, starts one chat per brief (connected folder, `work` role, open unshaped work), resumes a stopped session on the next message, and approves by writing main's stored proposal through `shapeParts`, then pushes `CLOUD_BRIEF_SHAPED` and stops the session after the agent's closing turn. Added the `CLOUD_SHAPE_*` block to `ipcChannels.js` and wired `src/main/index.js` after `agentSessionsService.init()`. No unit test (Electron shell); a smoke run against a stubbed `electron` and a fake layer drove start, valid and refused proposals, a stale and a successful Approve (one `brief.shape`), a repeat Approve, and End.

_Captured: 2026-12-10 · 3 file change(s)_

---

## T04 — Pure chat transcript

Wrote `src/renderer/chat/chatTranscript.js`. It folds a session's events (once each, by seq) into items, the status, a working flag and the live request ids: the opening prompt is hidden, AskUserQuestion's own use is not drawn, and a stop settles live requests without an answer. Deviations from plan.md: the function is `transcript(events)` (not `buildTranscript`), tool labels are the view adapter's `toolLabel` (not `describeTool`), and there is no `starting` status, because the screen shows its own starting state. Added `questionAnswers` / `answersOnClick` / `answerLines` for D18, with the tests in `test/chatTranscript.test.js`.

_Captured: 2026-12-10 · 2 file change(s)_

---

## T05 — Host-neutral chat view

Wrote `src/renderer/chat/chatView.js`. `createChatView(container, adapter)` draws transcript items keyed by seq, as plain text through `textContent`, with question cards (one click, picks + Send answers, typed answer, Skip), Allow/Deny, a composer blocked mid-turn, a notice and `setLocked`. Added `chat-view.css`, imported in `main.css`. No unit test (no DOM harness); a smoke run in a hidden Electron window checked escaping, de-duplication, a refused answer, Allow, Send and the lock.

_Captured: 2026-12-10 · 3 file change(s)_

---

## T06 — Mount the Shape screen

Added `#cloud-shape-panel`, `PANEL_REGISTRY.cloudShape` and `panel:cloudShape` on the Briefs row, and wrote `src/renderer/cloudShapeScreen.js` with:
- open, show and hide, starting or viewing on show, and keeping events pushed before the start answered;
- Try again and Back to the brief on a failed start;
- the header status, End shaping with an inline confirm, and the chat view with Shape's adapter.

Initialised it in `src/renderer/index.js`, styled it in `cloud-shape.css`, and added its words, with tests, to `cloudBriefsCopy.js`. Beyond plan.md: a bare `showPanel('cloudShape')` without `open` routes to Briefs rather than drawing an empty page. A smoke run with the real markup and CSS covered the failed start, Try again, an early event, a refused Send, End, the ended state, re-show and a project switch.

_Captured: 2026-12-10 · 9 file change(s)_

---

## T07 — Proposal card, Approve and open chats

The screen now draws:
- the proposal column: a placeholder, then the parts with chips, the key when present and an escaped, collapsed definition, redrawn only when the revision or the shape changes;
- Approve: held with its reason while the agent works, sending only the revision, and showing main's refusal sentence;
- once shaped: the banner with Open brief, the chat locked and End shaping hidden.

It keeps the open folder's chats (`chatFor`, `onChange`, `isShowing`, `loadList`) from `CLOUD_SHAPE_LIST`, `CLOUD_SHAPE_CHANGED` and project changes. Added the styles to `cloud-shape.css` and the words, with tests, to `cloudBriefsCopy.js`; a smoke run and a screenshot checked each state.

_Captured: 2026-12-10 · 4 file change(s)_

---

## T08 — Route Shape from the Briefs view

In `src/renderer/cloudBriefsPanel.js`, Shape now:
- enters an open lane first;
- opens the screen with Claude Code (main starts the session or returns the open one);
- with another tool, opens an open chat, and otherwise starts a lane as before.

An open chat of unshaped work shows "Shaping" with its dot on the card and Go to shaping in the detail. Both redraw on `cloudShapeScreen.onChange`, and the shaped toast is skipped while the screen shows that brief. Added `shapeOpensScreen` and `shapingChatLabel` and reworded `SHAPE_HINT`, with tests; a smoke run of the real panel with stubbed neighbours covered every route.
Followup: the one-session-per-brief check for a non-Claude Shape is renderer-side only; main's lane start does not refuse a brief with an open Shape chat.
Followup: a shaped chat stays in `chats.json`, unreachable from the board, until the 90-day prune; main could forget it once its session stops.

_Captured: 2026-12-10 · 3 file change(s)_

---
