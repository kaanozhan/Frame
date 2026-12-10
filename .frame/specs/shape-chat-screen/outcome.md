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
