## T01 — Extract the shared Discuss core in cloudDiscussions.js

Split `buildDiscussPrompt` into `discussPreamble(brief, events, comments)`, `discussOpener(comments)` and `discussSteps(recordStep)`, and kept the lane prompt byte-identical (12 inputs checked against the pre-change module; two pinned by sha256 in the tests). Extracted `recordSummary({ folderPath, number, summary, url, provider }, deps)` from `handleRecordRequest` as the one write path for lane and screen. Deviation from plan.md: `discussSteps` takes step 5's sentence from its caller, because the screen records through `propose_record`, not on a typed yes. The focus is a `commentLines` argument (`focusId` sets `focus`, and `briefData` marks that comment "OPENED ON"), not an opener parameter. Touched `src/main/cloud/cloudDiscussions.js` and `test/cloudDiscussions.test.js`.

_Captured: 2026-12-11 · 2 file change(s)_

---
