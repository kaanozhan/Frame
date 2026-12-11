## T01 — Extract the shared Discuss core in cloudDiscussions.js

Split `buildDiscussPrompt` into `discussPreamble(brief, events, comments)`, `discussOpener(comments)` and `discussSteps(recordStep)`, and kept the lane prompt byte-identical (12 inputs checked against the pre-change module; two pinned by sha256 in the tests). Extracted `recordSummary({ folderPath, number, summary, url, provider }, deps)` from `handleRecordRequest` as the one write path for lane and screen. Deviation from plan.md: `discussSteps` takes step 5's sentence from its caller, because the screen records through `propose_record`, not on a typed yes. The focus is a `commentLines` argument (`focusId` sets `focus`, and `briefData` marks that comment "OPENED ON"), not an opener parameter. Touched `src/main/cloud/cloudDiscussions.js` and `test/cloudDiscussions.test.js`.

_Captured: 2026-12-11 · 2 file change(s)_

---

## T02 — Pure Discuss chat core

Wrote `src/main/cloud/cloudDiscussChat.js`:
- the `chats.json` store, with at most one open chat per brief (`addChat` refuses a second), ended chats kept by `endChat`, proposal revisions continuing past records, and pruning by age and by session;
- `RECORD_TOOL` (summary only, no url) and `DISCUSS_POLICY`;
- `buildDiscussSessionPrompt`, built from T01's shared lines;
- the proposal and Record checks, the user-voice messages to the agent, and `findComment` / `commentMessage`;
- the board and screen views.

Deviations from plan.md:
- `chatSummary(chat, session)` became `briefSummary` / `summariesOf`, because a brief has several chats.
- `chatView` takes the store and `{ sessionOf, eventsOf }`, and returns `current` (open, or the latest ended one) plus `earlier`.
- `messageCount` is computed in main.
- The sentences split into `messageFor` (the screen's) and `recordMessage` (Record's own wording for `unauthorized` and `network`, then `replyMessage`).
- The summary is not checked against the bus delimiter, which only matters to the heredoc.

Added `test/cloudDiscussChat.test.js`.

_Captured: 2026-12-11 · 2 file change(s)_

---
