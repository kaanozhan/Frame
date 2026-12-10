## T01 — Extract the shared shaping core in cloudShape.js

Split `buildShapePrompt` into `briefBlock`, `readAndDecideSteps` and `partFieldLines`, which the Shape screen's prompt will reuse; the lane prompt's text is byte-identical (checked against a snapshot). Extracted `shapeParts({ folderPath, number, parts }, deps)` from `handleShapeRequest` as the one write path for lane and screen. Moved `isShapeable` into `src/main/cloud/cloudShape.js`, where `cloudShapeService.js` now reads it, and exported `fieldMessage` for the screen's proposal errors. Tests added to `test/cloudShape.test.js`.

_Captured: 2026-12-10 · 3 file change(s)_

---
## T02 — Pure Shape chat core

Wrote `src/main/cloud/cloudShapeChat.js` covering:
- the `chats.json` store: one chat per brief, proposals by revision, shaped, close-after-turn, and pruning by age and by sessions the layer no longer has;
- `PROPOSE_TOOL` and `SHAPE_POLICY`, which the layer's own `validateHostTools`, `normalizePolicy` and `validateStart` accept;
- `buildShapeSessionPrompt`, composed from T01's shared lines;
- `receiveProposal` / `proposalToolResult`, `approveRefusal` / `approvedMessage`, `chatSummary` / `chatView` and the sentences.

Beyond the plan's list: `chatsOf` (a folder's chats, for the board) and the `HOST` constant. A proposal refusal reuses `fieldMessage` reworded "Not shown: …". Tests are in `test/cloudShapeChat.test.js`.

_Captured: 2026-12-10 · 2 file change(s)_

---
## T03 — Shape chat service, channels and wiring

Wrote `src/main/cloud/cloudShapeChatService.js`, the session layer's `shape` host. It owns `<userData>/cloud-shapes/chats.json` (pruned on load) and does the following:
- answers `propose_parts` at once;
- stops the session on the `turn_end` after an Approve;
- starts a chat only for a connected folder, a role with `work`, and open unshaped work, with one start per brief in flight;
- resumes a stopped session on the next message;
- approves by writing main's stored proposal through `shapeParts` with a local role check, then pushes `CLOUD_BRIEF_SHAPED`.

Added the `CLOUD_SHAPE_*` block to `src/shared/ipcChannels.js` (7 invoke, 2 push) and wired `setupIPC` and `init` in `src/main/index.js` after `agentSessionsService.init()`. No unit test, per the plan's posture for Electron shells. Instead a smoke run against a stubbed `electron` and a fake session layer drove start, proposal (valid and refused), a stale Approve, a successful Approve (one `brief.getByNumber` + one `brief.shape`, the agent told, the stop after its turn), a second Approve refused, and End.

_Captured: 2026-12-10 · 3 file change(s)_

---
## T04 — Pure chat transcript

Wrote `src/renderer/chat/chatTranscript.js`. It takes a session's events, counts each once by seq, and gives back items (user, agent, activity, question, permission, notice, error), the status, whether the agent is working, and the request ids still live.
- The opening prompt is hidden.
- AskUserQuestion's own tool use is not drawn.
- An activity settles on its result, or on a stop.
- A stop settles live requests without an answer.
- The status folds through `agentSessionCore.nextStatus`.

Added `questionAnswers`, `answersOnClick` and `answerLines` for the view's question UI (D18). Tests are in `test/chatTranscript.test.js`.

_Captured: 2026-12-10 · 2 file change(s)_

---
## T05 — Host-neutral chat view

Wrote `src/renderer/chat/chatView.js`. `createChatView(container, adapter)` draws `chatTranscript` items, keyed by seq, so an event that arrives twice is drawn once and only a changed item is redrawn. Agent and user text go in through `textContent`, never as HTML. It covers:
- questions as clickable options (one click for a single single-select question, otherwise picks plus "Send answers"), a typed answer, and Skip;
- Allow/Deny for permissions;
- a composer: Enter sends, Shift+Enter adds a line, and Send is blocked while the agent works;
- a notice for refusals, and `setLocked` for a closed chat.

Added `src/renderer/styles/components/chat-view.css`, imported in `main.css`. No unit test, as the project has no DOM harness. Instead a smoke run in a hidden Electron window checked the escaping, the de-duplication, a refused answer, Allow, Send and the lock.

_Captured: 2026-12-10 · 3 file change(s)_

---
## T06 — Mount the Shape screen

Added `#cloud-shape-panel` to `index.html`, `PANEL_REGISTRY.cloudShape` to `multiTerminalUI.js`, and `panel:cloudShape` to the Briefs row's surfaces so the row stays lit. Wrote `src/renderer/cloudShapeScreen.js`:
- `open({ number, title, start })`, `show` and `hide`;
- on show it starts or views the chat, keeping events pushed before the start answered;
- a failed start shows the layer's sentence with Try again and Back to the brief;
- the header shows "Shape brief #N", the title and a status;
- End shaping is confirmed inline, then returns to the brief;
- an end pushed from main shows "ended";
- a project switch leaves for Briefs;
- the chat view is mounted with Shape's adapter (`propose_parts` reads "Proposed N parts").

Also initialised it in `src/renderer/index.js`, wrote `cloud-shape.css` (imported in `main.css`), and added the screen's words to `cloudBriefsCopy.js` with tests. Beyond the plan: a bare `showPanel('cloudShape')` without `open` routes to Briefs instead of drawing an empty page. A smoke run in a hidden Electron window with the real markup and CSS covered the failed start, Try again, the early event, Send's refusal, End and its confirm, the ended state, re-show viewing, and the project switch.

_Captured: 2026-12-10 · 9 file change(s)_

---
## T07 — Proposal card, Approve and open chats

`src/renderer/cloudShapeScreen.js` now draws the proposal column:
- a placeholder until the agent proposes;
- the parts with their index, title, shape and type chips, the key when there is one, and a collapsed, escaped definition, redrawn only when the revision or the shape changes so open definitions stay open;
- Approve, which is disabled with the reason while the agent works, sends only the revision, and shows main's refusal sentence;
- once shaped: the banner with Open brief, the chat locked, and End shaping hidden.

It also keeps the open folder's chats from `CLOUD_SHAPE_LIST` and `CLOUD_SHAPE_CHANGED`, through `chatFor`, `onChange`, `isShowing` and `loadList`, and reloads them on a project change. The card's styles are in `cloud-shape.css`, and its words, with tests, in `cloudBriefsCopy.js`. A smoke run in a hidden Electron window covered the listed chat, the placeholder, the escaped definition, Approve held then open (with a definition kept open), a stale refusal, a successful Approve with banner and lock, Open brief, and the list after an end.

_Captured: 2026-12-10 · 4 file change(s)_

---
## T08 — Route Shape from the Briefs view

`src/renderer/cloudBriefsPanel.js` now routes Shape:
- an open brief lane is entered first;
- with Claude Code (`copy.shapeOpensScreen`), Shape opens the Shape screen and main starts the session or returns the open one;
- with another tool, an open chat opens the screen, and otherwise a lane starts as before.

While a brief is open, unshaped work with an open chat, the card shows "Shaping" with its status dot and the detail shows Go to shaping. Both open the screen and redraw on `cloudShapeScreen.onChange`. The shaped toast is skipped while the screen shows that brief. In `cloudBriefsCopy.js`, added `shapeOpensScreen` and `shapingChatLabel` and reworded `SHAPE_HINT`, with tests. A smoke run of the real panel in a hidden Electron window, with stubbed neighbours, covered each route, the Shaping link and its dot, the card after a shaped chat, the lane precedence, and the toast skip.

_Captured: 2026-12-10 · 3 file change(s)_

---
