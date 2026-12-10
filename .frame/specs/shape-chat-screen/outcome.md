## T01 — Extract the shared shaping core in cloudShape.js

Split `buildShapePrompt` into `briefBlock`, `readAndDecideSteps` and `partFieldLines`, which the Shape screen's prompt will reuse; the lane prompt's text is byte-identical (checked against a snapshot). Extracted `shapeParts({ folderPath, number, parts }, deps)` from `handleShapeRequest` as the one write path for lane and screen. Moved `isShapeable` into `src/main/cloud/cloudShape.js`, where `cloudShapeService.js` now reads it, and exported `fieldMessage` for the screen's proposal errors. Tests added to `test/cloudShape.test.js`.

_Captured: 2026-12-10 · 3 file change(s)_

---
