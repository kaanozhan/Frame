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
