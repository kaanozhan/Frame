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

## T03 — Discuss chat service, channels and wiring

Wrote `src/main/cloud/cloudDiscussChatService.js`. It owns `<userData>/cloud-discuss-chats/chats.json`, subscribes to host `discuss`, and answers `propose_record` at once. It has the start/view/send/answer/record/ask/end/list handlers and `hasOpen`. It pushes `CLOUD_DISCUSS_EVENT` / `CLOUD_DISCUSS_CHANGED`, and `CLOUD_BRIEF_DISCUSSION_RECORDED` on a landed record.

Added the ten `CLOUD_DISCUSS_*` channels to `src/shared/ipcChannels.js` and wired the service in `src/main/index.js` after the Shape screen's.

Record writes through `recordSummary` with the Claude tool's display name as provider. It tells an idle, running agent the outcome, including a refusal, and the discussion carries on.

`CHANGED` carries the brief's summary plus the view without events (`state`). There are no unit tests, by D10. Instead, a scripted run against stubbed Electron, session layer and Cloud covered: start, a second start reusing the open chat, bad and good proposals, stale/working/duplicate Record, a landed record, ask, end, and Re-discuss from one comment.

_Captured: 2026-12-11 · 3 file change(s)_

---

## T04 — Lane refuses beside an open screen discussion

`discuss()` in `src/main/cloud/cloudDiscussionsService.js` now returns `{ ok: false, reason: 'discussionOpen' }` when `cloudDiscussChatService.hasOpen` reports an open screen discussion for the brief. The check comes after the tool check and before the brief is read, so no prompt or discussion id is issued. The renderer's sentence for the reason lands with the copy in T05; until then it reads as the generic "could not start".

_Captured: 2026-12-11 · 1 file change(s)_

---

## T05 — The Discuss screen's copy and timeline model

Added the Discuss screen section to `src/renderer/cloudBriefsCopy.js`:
- `discussOpensScreen`, `discussingChatLabel`, and `discussTimeline`, which merges records (any provider) and comments newest first, with New marks from `newCommentIds`;
- `discussScreenStatus`, which adds "Record waiting";
- the heading, Back, status and start-error helpers, the record card and timeline words, `timelineByline` and `earlierDiscussionLine`;
- the `discussionOpen` and `noComment` sentences in `discussErrorMessage`.

`discussBackLabel` reuses `shapeBackLabel` rather than copying it. Added the tests to `test/cloudBriefsCopy.test.js`.

_Captured: 2026-12-11 · 2 file change(s)_

---

## T06 — Mount the Discuss screen

Added the `#cloud-discuss-panel` markup to `index.html`; its header reuses the Shape screen's classes. Registered it in PANEL_REGISTRY as `cloudDiscuss`. Added it to the Briefs row's surfaces in `projectListUI`, so the row stays lit while it shows.

`src/renderer/cloudDiscussScreen.js` has:
- open/show/hide and Back to where the screen was opened from;
- start or view through `CLOUD_DISCUSS_START`/`VIEW`, with `commentId` passed for Re-discuss from one comment;
- the starting, loading and failed states, plus a "none" state (no discussion kept), with Try again and Back;
- End discussion with an inline confirm;
- the current chat through `chatView`; an ended discussion is mounted read-only and locked with `DISCUSS_CHAT_ENDED`;
- earlier discussions as folded lines (`earlierDiscussionLine`) that unfold into read-only, locked chat views.

`renderer/index.js` calls `init()`. `cloud-discuss.css` is imported from `main.css`.

Deviations:
- A CHANGED push whose current key or earlier count differs reloads the view, because a new discussion folds the old one. Any other push merges the state but keeps the loaded message count, since pushes carry no events.
- The side column is an empty stub until T07.
- Not run in the app: checked with `node --check` and a copy-name check only.

_Captured: 2026-12-11 · 7 file change(s)_

---

## T07 — The record card, the timeline and the board's discussions

`src/renderer/cloudDiscussScreen.js` now draws the side column while a discussion shows.

Record card (open discussion only):
- shows a placeholder until the agent proposes, then the proposed summary as escaped plain text with "To change it, ask in the chat.";
- Record is disabled while recording or while the agent works;
- under Record sits its hint, the wait sentence, or main's refusal sentence. A new revision clears the refusal;
- Record sends only the revision number.

Timeline:
- built from `CLOUD_BRIEF_GET` through `copy.discussTimeline`;
- reloaded after a load and on `CLOUD_BRIEF_DISCUSSION_RECORDED` for this brief;
- records and comments newest first, with New and "Opened on" chips;
- a new comment carries "Ask about this" while the discussion is open (`CLOUD_DISCUSS_ASK`, its refusal shown under the comment). Once the discussion has ended and the brief is still an open proposal, it carries "Re-discuss from this" (a start with `commentId`).

Board API: `loadList`, `chatFor` (open discussions only), `hasKept`, `onChange` and `isShowing`. These follow `CLOUD_DISCUSS_LIST` and `CLOUD_DISCUSS_CHANGED`, and the list reloads on a project change.

Styles were added to `cloud-discuss.css`.

Deviations:
- "Re-discuss from this" is hidden when the brief is no longer an open proposal, so a press never hits main's `notAnOpenProposal` and replaces the readable conversation with a failure.
- Not run in the app: checked with `node --check` and a review only.

_Captured: 2026-12-11 · 2 file change(s)_

---

## T08 — Route Discuss from the Briefs view

`src/renderer/cloudBriefsPanel.js` now requires `cloudDiscussScreen` and redraws the lane slots on its `onChange`.

`discuss(brief, from)` runs these checks in order:
1. An open brief lane is entered.
2. An open screen discussion is opened (viewed, not started again).
3. With Claude Code, the screen opens and main starts a discussion. With no `commentId`, the prompt opens on all new comments, which is the brief page's Re-discuss.
4. Any other tool starts the lane as before.

`discussingChat(brief)` returns the open screen discussion of a brief that is still an open proposal.

While a discussion is open:
- the card shows "Discussing" with its status dot (`go-to-discussion-card`);
- the detail shows "Go to discussion" with the dot (`go-to-discussion`);
- the Re-discuss row above the comments is not drawn.

The card's "N new comments" opens the Discuss screen when the brief has a kept screen discussion. Otherwise it opens the Comments tab, as before.

Deviation: while a discussion is open, Move to Work stays beside "Discussing" / "Go to discussion" once something is recorded. D3 says Move to Work, wherever it is done, ends the open discussion, so it has to be reachable while one is open. Without this, T09's Move to Work half would have no way to happen.

Not run in the app: checked with `node --check` and a review only.

_Captured: 2026-12-11 · 1 file change(s)_

---

## T09 — End the open discussion after Move to Work and before Shape

`src/renderer/cloudBriefsPanel.js` gains `endDiscussion(number)`, which calls `CLOUD_DISCUSS_END` for the open folder. Main answers ok when the brief has no open discussion, so the renderer's list, which may lag, is not consulted. A failure is logged and does not stop the caller.

It is called in two places:
- after `CLOUD_BRIEF_DECIDE` succeeds (Move to Work);
- at the start of `shape()`, after an open lane is entered and before the Shape screen or lane opens. `shape()` is now async; its callers ignore its value.

The ended conversation stays on the Discuss screen to read. If the screen is showing it, the CHANGED push locks it.

Not run in the app: checked with `node --check` and a review only. All targeted test files pass (261/261): cloudDiscussions, cloudDiscussChat, cloudBriefsCopy, recordDiscussion, cloudShape, cloudShapeChat.

_Captured: 2026-12-11 · 1 file change(s)_

---
