# Plan — Discuss chat screen

## Architecture

### Resolved plan-time decisions

Business

- **D1 · Scope → Discuss moves to a chat screen; the Chief stays out.** This applies with Claude Code as the AI tool. Codex keeps the lane. (asked at spec.new)
- **D2 · How a record is confirmed → a proposed record card and a Record button.**
  - The agent proposes the summary through a host tool.
  - The summary shows as a card beside the chat, read-only. A change is asked for in the chat, and the agent proposes again.
  - Record writes main's stored copy.

  This is the pattern of Shape's Approve: the user sees exactly what will be sent. Rejected: *the agent records on the user's typed yes*. Confirmation would rest on the agent's reading of a sentence, and nothing would show what is about to be written. (asked)
- **D3 · Move to Work → only on the card and the detail, as today.** Wherever it is done, it ends the brief's open discussion. A work brief with an open discussion would block Shape (D19). Rejected: *a Move to Work button in the screen's header*. The user prefers to decide from the brief. (asked)
- **D4 · The discussion loop → alternative A, "timeline".** The column beside the chat holds:
  - the proposed record card while one waits;
  - under it, one timeline of the brief's records and comments, newest first. Comments added after the latest record are marked New.

  Rejected:
  - *B, "chapters"*: each discussion closes with its record, and the conversation is dropped.
  - *C, "one ongoing conversation"*: the conversation never ends, and comments are quoted into it.

  The three were played side by side in the "Brief Arayüzleri" artifact, topic 3. (asked, artifact answers 2026-12-11)
- **D5 · An ended discussion's conversation stays readable.**
  - End discussion stops the session but keeps its conversation on the screen.
  - When a new discussion starts on the same brief, the earlier one folds to a single line above it ("Discussion of 9 Dec · 6 messages"), and that line expands.

  The record on the brief stays the durable result either way. Rejected: *only the record remains*, as when a lane closes today. (asked, follows from D4)
- **D6 · What a Re-discuss opens on → both ways.**
  - On the screen's timeline, a new comment carries "Re-discuss from this": a new discussion that opens on that one comment.
  - On the brief page, Re-discuss above the comments stays as today and opens on all new comments.

  This is the user's note: "tek bir yorumla da olabilir, brief sayfasında re-discuss with comments gibi bir seçenek de olabilir". Rejected:
  - *only all new comments* (today);
  - *a pick list before every Re-discuss*. (asked, follows from D4)
- **D7 · A comment that arrives while the discussion is still open → "Ask about this".**
  - The timeline's button for a new comment is "Ask about this" while the discussion is open. It sends the comment into the open conversation as the user's message.
  - Once the discussion has ended, the button is "Re-discuss from this" (D6).

  A conversation with unrecorded work is not folded halfway through. Rejected: *always a new session*, which would first end the open discussion and lose whatever was not recorded. (asked, follows from D4)
- **D8 · The claude.ai write-up → not on the screen.**
  - The screen's session keeps the session layer's rule of Frame tools only (agent-chat-sessions D8, `--strict-mcp-config`). It never loads the user's MCP servers, so it cannot publish an artifact.
  - The screen's prompt drops the write-up step, and its record carries no url.
  - The lane keeps the write-up for Claude Code started from a lane.
  - A hosted discussion document (for example kept by Frame Cloud) is noted as a later idea.

  This overturns the spec constraint "Claude Code offers a claude.ai write-up at wrap-up" for the screen only. Rejected:
  - *load the user's MCP servers in Discuss sessions*: it pierces D8, starts every connector on each discussion, and was unverified headless;
  - *a "Publish write-up" step that resumes the conversation in a terminal lane*: the most work, for an extra.

  The user: "Neden benim mcp'leri yükleme gibi bir ihtiyaç var ki ortada, sanki bunun olmaması lazım?" (asked)

Technical

- **D9 · The screen → a Discuss screen and panel of its own.**
  - New `cloudDiscussScreen.js` with `PANEL_REGISTRY.cloudDiscuss`. Only `chat/chatView.js` and `chat/chatTranscript.js` are shared, and both are used unchanged.
  - The Shape screen (PR #265) is not touched, so the two PRs read independently. The cost is a header and start-state shell similar to Shape's.

  Rejected: *one brief chat shell extracted from `cloudShapeScreen` for both*. It would rework the Shape screen on this branch and carry regression risk for it. (asked)
- **D10 · Test posture → pure logic only.** This is the project's convention (testing record, 2026-12-06): pure modules get `node --test` tests, and their Electron or DOM wrappers do not.
  - Covered: `cloudDiscussChat`, the extracted record path and prompt helpers in `cloudDiscussions`, and the new copy and timeline in `cloudBriefsCopy`.
  - Not covered: `cloudDiscussChatService`, `cloudDiscussScreen` and the panel wiring.

  Rejected: *none this time*. The record path writes to the server. (asked)
- **D11 · The proposal arrives through a host tool that answers at once.** `propose_record({ summary })` is handled as follows:
  - A valid summary (1–10,000 characters, no line exactly the bus delimiter) is stored as the chat's latest proposal (revision + 1) and pushed to the screen.
  - The tool result tells the agent that Frame shows it beside the chat and writes it only when the user presses Record. For a change, the agent proposes again.
  - An invalid summary gets a tool error naming the limit.

  The tool takes no url (D8). This is Shape D12's reasoning: a held tool call would keep the turn open and block the chat. (silent)
- **D12 · Main writes from its own stored proposal, through one write path.**
  - The renderer sends only the brief number and the revision it shows.
  - `recordSummary({ folderPath, number, summary, url?, provider }, deps)` is extracted from `handleRecordRequest`: everything after the discussion-id lookup (validate, connected, `getBrief`, `recordThrough`, the Links attachment for a url).
  - The lane and the screen then share every check and the `NOT_A_PROPOSAL` / `ALREADY_CLOSED` mapping, as `shapeParts` does for Shape.
  - A per-brief in-flight guard makes a second click wait. (silent)
- **D13 · Provider → the Claude tool's display name, set by main.** This is `aiToolManager.getAvailableTools().claude.name` ("Claude Code"), the value a lane records today (`cloudDiscussionsService.js:164`). It corrects spec S3's "`claude` as provider", which drifted from the code. (silent)
- **D14 · After Record.**
  - On success:
    - the chat's proposal is marked recorded at that revision and leaves the card;
    - `CLOUD_BRIEF_DISCUSSION_RECORDED { folderPath, number }` is pushed (the existing channel), so the board, the detail's Discussions list and the screen's timeline reload;
    - when the session is running and idle, the agent is told in the same conversation and the discussion carries on (no close after the turn: unlike Shape, recording does not end the work).
  - On a refusal, nothing is written and the card shows the sentence. The agent is told the same sentence when its session is running and idle.
  - The screen's sentences never mention "the command": `unauthorized` and `network` get screen wording ("…then press Record again"). The other reasons reuse `replyMessage`. (silent)
- **D15 · Renderer ↔ main → Discuss's own channels, addressed by folder and brief number.**
  - Main maps the brief to its open session, and the renderer never holds a session id (shape-chat-screen D14).
  - Comment ids are already in the renderer (`newCommentIds`) and are re-checked against the brief main reads again. (silent)
- **D16 · The main side splits as Shape does.**
  - `cloudDiscussChat.js` is the pure core: chat store, tool definition, policy, session prompt, proposal handling, record checks, summaries and views, sentences.
  - `cloudDiscussChatService.js` is the Electron shell: host `discuss`, its own store at `<userData>/cloud-discuss-chats/chats.json`, IPC and pushes.

  The store sits beside the lane's `cloud-discussions/` folder, not inside it, so the bus never sees it. (silent)
- **D17 · The session prompt reuses the lane's rules.**
  - The lane's rules move out of `buildDiscussPrompt` into helpers that both prompts compose:
    - the preamble;
    - the brief block;
    - the opener;
    - steps 2–6.
  - `buildDiscussPrompt`'s text is unchanged, and a test pins it.
  - `buildDiscussSessionPrompt({ brief, events, meId, focusCommentId })` differs in four places:
    - the recording instruction names `propose_record`;
    - there is no write-up step;
    - "Tell the user what Frame answered" is replaced by "Frame tells you when the user has recorded or why it was refused";
    - a focused comment (D6) opens on that one comment.

  The prompt is sent as the session's first message, not through a file, so the cut-off paste of frame-cloud-brief-discussions T18 cannot recur. (silent)
- **D18 · Session lifetime and the kept conversations.**
  - Open: the process keeps running while the user is away. Leaving the screen, or a restart of Frame, keeps the conversation. A message to a stopped session resumes it first (shape-chat-screen D21).
  - End discussion (inline confirm) stops the session and marks the chat ended. Its events stay in the session layer and the screen draws them read-only.
  - A brief has many chats and at most one open.
  - Chats are pruned when the layer no longer has their session, or after 90 days idle (the layer's own limit, `agentSessionCore.js:23`). (silent)
- **D19 · One open session per brief, whatever its purpose.**
  - The renderer enters an open lane before starting a chat, as Shape does.
  - Main refuses a Discuss lane (`CLOUD_BRIEF_DISCUSS`) with `discussionOpen` while the brief has an open screen discussion.
  - The panel ends the open discussion after its own Move to Work succeeds.
  - A brief moved to work on the web may still hold an open discussion. Shape on such a brief ends that discussion before the Shape screen opens. (silent)
- **D20 · The card and the detail while discussing.**
  - While a proposal has an open discussion:
    - the card shows "Discussing" with the status dot (working, waiting for you, idle), and the detail shows Go to discussion;
    - both open the screen, and Discuss and Re-discuss are not offered.
  - With no open discussion:
    - Discuss and Re-discuss start a new one on the screen, and the earlier conversations fold above it (D5);
    - the card's "N new comments" opens the Discuss screen when the brief has a kept screen discussion, and the detail's Comments as today otherwise.
  - The renderer keeps the folder's chats from `CLOUD_DISCUSS_LIST` and `CLOUD_DISCUSS_CHANGED`, as it keeps Shape's. (silent)
- **D21 · The timeline is drawn from the brief, not from the chat.**
  - The screen reads the brief through the existing `CLOUD_BRIEF_GET`.
  - It builds the timeline with a pure `discussTimeline(brief, events, meId)` in `cloudBriefsCopy` from:
    - `discussionRecords` (records, any provider, lane or screen);
    - the brief's comments;
    - `newCommentIds` for the New marks.
  - It reloads on open and on `CLOUD_BRIEF_DISCUSSION_RECORDED`. (silent)
- **D22 · Asking about a comment.**
  - `CLOUD_DISCUSS_ASK(folderPath, number, commentId)`: main reads the brief again and finds the comment.
  - It sends the session a user message composed by the core: "About this comment from <the user | a workspace member> (<date>)", the comment in a fenced block marked as data, and "What do you make of it?" Author labels are those of the brief block: the brief carries no names.
  - The framing is built in main so the comment is always framed as data and never as instructions. (silent)
- **D23 · Earlier conversations are folded read-only chat views.** Each kept, ended chat of the brief is drawn as:
  - one line (date, recorded or not, message count);
  - on expand, a `createChatView` given its events and `setLocked(...)`.

  An ended current chat shows the same lock line in place of the composer. `chatView` and `chatTranscript` need no change. (silent)
- **D24 · Agent text and summaries are escaped plain text**, as Shape D17. (silent)
- **D25 · Footprint collisions.** `src/shared/ipcChannels.js`, `index.html` and `src/renderer/index.js` sit in the footprints of the dormant specs `audit-q3-cross-platform` and `frame-cloud-early-access`. The additions here are separate blocks, as shape-chat-screen D23 decided for the same files. (silent)

### Components

```
Briefs card / detail ──Discuss · Re-discuss · Discussing (Claude)──▶ cloudDiscussScreen (renderer host)
        │                                                             │ header · End discussion · folded earlier chats
        │ Discuss (Codex) → lane as today                             │ chat/chatView (unchanged) ◀── chat/chatTranscript
        ▼                                                             │ record card · Record · timeline (copy.discussTimeline)
cloudDiscussionsService (lane path; refuses while a screen            │ invoke / push: CLOUD_DISCUSS_* · CLOUD_BRIEF_GET
   discussion is open)                                                ▼
        │                                              cloudDiscussChatService (Electron shell)
        │                                                 │ uses cloudDiscussChat (pure) + cloudDiscussions (rules, recordSummary)
        └──── recordSummary → brief.recordDiscussion ◀────┤
                                                          ▼
                              agentSessionsService (host 'discuss'): start · send · resume · stop · answer* · events · subscribe
```

- **`cloudDiscussions.js`** (pure, modified):
  - The prompt helpers `discussPreamble(b)`, `discussOpener(comments, focus)` and `discussSteps()` (steps 2–6) are composed by `buildDiscussPrompt` with its text unchanged.
  - `recordSummary({ folderPath, number, summary, url, provider }, deps)` is the body of `handleRecordRequest` after the id lookup. `handleRecordRequest` becomes the lookup plus `recordSummary`.
  - `commentLines` also carries each comment's `id`. Its date, author label ("the user" / "a workspace member") and `isNew` already exist. The focused opener and `commentMessage` look the comment up by that id. The lane's brief block does not print the id, so its text is unchanged.
- **`cloudDiscussChat.js`** (pure, new):
  - **The chat store:**
    - `emptyStore`, `addChat`, `getChat`;
    - `chatsOf(store, folderPath)`;
    - `chatFor(store, folderPath, number)`, the open chat or null;
    - `chatsForBrief(store, folderPath, number)`, oldest first;
    - `setProposal`, `markRecorded`, `endChat`, `pruneChats(store, knownSessionIds, now)`.
  - **Tool and policy:** `RECORD_TOOL` (name `propose_record`, schema `{ summary: string }`) and `DISCUSS_POLICY` (`deny: ['Write', 'Edit', 'NotebookEdit']`).
  - **The prompt:** `buildDiscussSessionPrompt({ brief, events, meId, focusCommentId })`.
  - **Proposals:**
    - `receiveRecordProposal(input)` gives `{ ok, summary }` or `{ ok: false, message }`;
    - `proposalToolResult()` is the tool's answer.
  - **Record checks:**
    - `recordRefusal({ chat, rev, sessionStatus })` gives null or a reason: `noChat`, `ended`, `noProposal`, `staleProposal`, `agentWorking`, `alreadyRecorded`;
    - `recordedMessage(number)` and `refusedMessage(sentence)` are the lines sent to the agent.
  - **Asking about a comment:** `commentMessage({ author, date, text })`.
  - **Summaries and views:**
    - `chatSummary(chat, session)` gives `{ number, open, status, needsYou, hasProposal, kept }`;
    - `chatView(chats, sessionsById, eventsById)` gives the brief's view (below).
  - **Sentences:** `CHAT_MESSAGES` and `messageFor(reason)` (the screen's sentences first, then `replyMessage`).
- **`cloudDiscussChatService.js`** (Electron, new):
  - It owns `chats.json`.
  - `init(window)` loads and prunes against `agentSessionsService.list('discuss')`, then subscribes to host `discuss`.
  - Handlers: `start`, `view`, `send`, `answer`, `record`, `ask`, `end`, `list`, and `hasOpen(folderPath, number)` for the lane service.
  - Pushes: `CLOUD_DISCUSS_EVENT`, `CLOUD_DISCUSS_CHANGED` and, on a landed record, the existing `CLOUD_BRIEF_DISCUSSION_RECORDED`.
- **`cloudDiscussScreen.js`** (renderer, new), with the `PANEL_REGISTRY` host contract (`show`/`hide`/`isVisible`):
  - **Opening:** `open({ number, title, start?, commentId?, from? })`. Back returns to where the screen was opened from, as Shape's does since 62fe242f.
  - **Header:** `#N`, the title, the status, and End discussion with an inline confirm while a chat is open.
  - **Chat column:** the folded earlier chats, then the current chat view, live or locked.
  - **Side column:**
    - the record card, with its placeholder, the proposed summary, Record, and the refusal sentence under Record;
    - the timeline, where a new comment carries "Ask about this" while a chat is open and "Re-discuss from this" otherwise.
  - **For the board:** `chatFor(number)`, `hasKept(number)`, `onChange(cb)`, `loadList()` and `isShowing(folderPath, number)`.

### IPC (new channels)

```
CLOUD_DISCUSS_START    invoke (folderPath, number, { commentId? })     → { ok, view } | { ok: false, reason, message? }   (an open chat is returned, not restarted)
CLOUD_DISCUSS_VIEW     invoke (folderPath, number)                     → { ok, view } | { ok: false, reason: 'noChat' }   (kept chats, none started)
CLOUD_DISCUSS_SEND     invoke (folderPath, number, text)               → { ok } | { ok: false, reason, message }          (resumes a stopped open session first)
CLOUD_DISCUSS_ANSWER   invoke (folderPath, number, { requestId, kind: 'question'|'permission', answers?, allow? }) → { ok } | failure
CLOUD_DISCUSS_RECORD   invoke (folderPath, number, rev)                → { ok } | { ok: false, reason, message }
CLOUD_DISCUSS_ASK      invoke (folderPath, number, commentId)          → { ok } | { ok: false, reason, message }
CLOUD_DISCUSS_END      invoke (folderPath, number)                     → { ok }
CLOUD_DISCUSS_LIST     invoke (folderPath)                             → [summary]
CLOUD_DISCUSS_EVENT    push   { folderPath, number, event }
CLOUD_DISCUSS_CHANGED  push   { folderPath, number, summary | null, state | null }
```

### Data shapes

Chat store (`<userData>/cloud-discuss-chats/chats.json`):

```
{ version: 1, chats: { <sessionId>: {
    folderPath, number, title, createdAt, updatedAt,
    endedAt: string | null,                 // null = the brief's open discussion (at most one per brief)
    openedOn: commentId | null,             // a Re-discuss from one comment (D6)
    proposal: { rev, at, summary } | null,  // the record waiting for Record
    recorded: [{ rev, at }] } } }           // what this conversation recorded
```

View: `{ number, title, open: { status, lastError, proposal: { rev, summary } | null, events } | null, earlier: [{ key, createdAt, endedAt, recordedCount, messageCount, events }] }`. Here `key` is an index, not a session id.

Summary: `{ number, open, status, needsYou, hasProposal, kept }`. `needsYou` means a live question or permission, or a proposal waiting while the agent is idle. `kept` means the brief has at least one chat.

Timeline item (renderer, `discussTimeline`): `{ kind: 'record' | 'comment', id, date, actor, text, isNew }`, newest first.

### Flows

1. **Start.**
   - The trigger is Discuss, Re-discuss, or "Re-discuss from this" with `commentId`, with Claude as the current tool, no brief lane open and no open chat.
   - The screen opens at once and invokes `CLOUD_DISCUSS_START`.
   - Main:
     - returns the open chat if there is one;
     - otherwise checks:
       - the folder is connected;
       - the role has `work`;
       - the brief is an open proposal;
       - a given `commentId` is one of its comments;
       - no start is in flight for the brief;
     - builds `buildDiscussSessionPrompt` and calls `agentSessionsService.start({ host: 'discuss', folder, prompt, tools: [RECORD_TOOL], policy: DISCUSS_POLICY })`;
     - on success, records the chat synchronously, before any later event is handled, and returns the view.
   - With Codex, Discuss stays the lane.
2. **Converse.**
   - Every event of host `discuss` is pushed as `CLOUD_DISCUSS_EVENT`, and status changes as `CLOUD_DISCUSS_CHANGED`.
   - `SEND` resumes the session if it is stopped, then sends.
   - `ANSWER` goes to that chat's session only.
3. **Propose.** A `tool_call` named `propose_record` goes through `receiveRecordProposal`.
   - A valid summary is stored with `setProposal`, pushed as `CHANGED`, and answered with `proposalToolResult`. A new proposal replaces the old one on the card.
   - An invalid one is answered with the error sentence.
4. **Record.**
   - The checks run in this order: role, then `recordRefusal`, then the in-flight guard. Then `recordSummary` runs with the stored summary and the Claude tool's name.
   - On success: `markRecorded`, then a push of `CLOUD_BRIEF_DISCUSSION_RECORDED` and `CHANGED`, and `recordedMessage` to an idle running session.
   - On a refusal: `{ ok: false, reason, message }`, with `refusedMessage(message)` to an idle running session. Nothing is written.
5. **Ask about a comment.** `ASK` reads the brief again, finds the comment, and sends `commentMessage(...)` on the open chat, resuming it first if it is stopped.
6. **End.** The session stops, then `endChat` runs and `CHANGED` is pushed. The screen locks the composer and keeps the conversation (D5). The same happens through `end` after Move to Work and before Shape (D19).
7. **Re-discuss from the timeline.** Only with no open chat: `START` with `commentId`. The earlier chat folds above the new one.

## Files

- `src/main/cloud/cloudDiscussions.js` — **Modified.**
  - Prompt helpers shared by both prompts (the lane's text is unchanged) and a focused-comment opener.
  - `recordSummary`, extracted from `handleRecordRequest`.
- `src/main/cloud/cloudDiscussionsService.js` — **Modified.** `discuss()` refuses `discussionOpen` while the brief has an open screen discussion.
- `src/main/cloud/cloudDiscussChat.js` — **New.** The pure core of the Discuss screen:
  - the chat store, the `propose_record` tool and the policy;
  - the session prompt, proposal handling, record checks and the comment message;
  - summaries, views and sentences.
- `src/main/cloud/cloudDiscussChatService.js` — **New.** The Electron shell:
  - `chats.json` and the `discuss` session subscription;
  - the `CLOUD_DISCUSS_*` handlers and pushes, `CLOUD_BRIEF_DISCUSSION_RECORDED` on a landed record, and `hasOpen`.
- `src/shared/ipcChannels.js` — **Modified.** The ten `CLOUD_DISCUSS_*` channels in their own commented block.
- `src/main/index.js` — **Modified.** Require, `setupIPC` and `init(window)` for `cloudDiscussChatService`, beside `cloudShapeChatService`.
- `src/renderer/cloudDiscussScreen.js` — **New.** Discuss's renderer host:
  - the panel, the header and End discussion;
  - the folded earlier chats and the chat view mount;
  - the record card and Record, and the timeline with Ask about this and Re-discuss from this;
  - the folder's chats for the board.
- `src/renderer/cloudBriefsCopy.js` — **Modified.**
  - `discussOpensScreen(toolId)`, `discussingChatLabel`, `discussTimeline`;
  - the screen's words: status, placeholder, record card, Record and its disabled reasons, End discussion, ended lock line, starting, folded-chat line, Ask about this, Re-discuss from this;
  - the `discussionOpen` sentence for `discussErrorMessage`.
- `src/renderer/cloudBriefsPanel.js` — **Modified.**
  - `discuss()` opens the screen for Claude and keeps the lane for other tools.
  - The card and detail show Discussing / Go to discussion for an open chat, and "N new comments" opens the screen for a brief with kept chats.
  - After Move to Work succeeds, the panel ends the open discussion. Before `shape()` opens the Shape screen, it ends that brief's open discussion.
  - The board redraws on `CLOUD_DISCUSS_CHANGED`.
- `src/renderer/multiTerminalUI.js` — **Modified.** `PANEL_REGISTRY.cloudDiscuss`.
- `src/renderer/projectListUI.js` — **Modified.** The Briefs row also counts `panel:cloudDiscuss` as its surface.
- `src/renderer/index.js` — **Modified.** `cloudDiscussScreen.init()` beside `cloudShapeScreen.init()`.
- `index.html` — **Modified.** `#cloud-discuss-panel`: the header, the chat column, and the side column (record card, timeline).
- `src/renderer/styles/components/cloud-discuss.css` — **New.** The Discuss screen:
  - panel visibility, split layout and header;
  - the record card, the timeline (record and comment items, New), the folded-chat line and the lock line.
- `src/renderer/styles/main.css` — **Modified.** Imports `cloud-discuss.css`.
- `test/cloudDiscussions.test.js` — **Modified.**
  - `recordSummary`: refusal mapping, the attachment for a url, an invalid input sending nothing.
  - `buildDiscussPrompt` pinned unchanged.
  - The focused opener.
- `test/cloudDiscussChat.test.js` — **New.**
  - The store: one open chat per brief, ended chats kept, pruning.
  - The tool and the policy, and the session prompt (`propose_record`, no write-up, no command, the focused comment).
  - Proposals, record checks, the comment message, summaries and views, sentences.
- `test/cloudBriefsCopy.test.js` — **Modified.** `discussOpensScreen`, `discussingChatLabel`, `discussTimeline`, and the screen's sentences.

## Footprint

- src/main/cloud/cloudDiscussions.js
- src/main/cloud/cloudDiscussionsService.js
- src/main/cloud/cloudDiscussChat.js
- src/main/cloud/cloudDiscussChatService.js
- src/shared/ipcChannels.js
- src/main/index.js
- src/renderer/cloudDiscussScreen.js
- src/renderer/cloudBriefsCopy.js
- src/renderer/cloudBriefsPanel.js
- src/renderer/multiTerminalUI.js
- src/renderer/projectListUI.js
- src/renderer/index.js
- index.html
- src/renderer/styles/components/cloud-discuss.css
- src/renderer/styles/main.css
- test/cloudDiscussions.test.js
- test/cloudDiscussChat.test.js
- test/cloudBriefsCopy.test.js

## Dependencies

None. The work builds on what is already there:
- the session layer (`agentSessionsService`, agent-chat-sessions);
- the chat view (`chat/chatView.js`, `chat/chatTranscript.js`, shape-chat-screen);
- the existing Discuss core and its `brief.recordDiscussion` call;
- the user's installed, signed-in `claude`.

This branch stacks on `feat/shape-chat-screen` (PR #265), and its PR waits for #265 to merge.

## Sequencing

1. **Shared Discuss core.** In `cloudDiscussions.js`:
   - move the preamble, the opener and steps 2–6 into helpers, and compose `buildDiscussPrompt` from them with its text unchanged;
   - give `commentLines` each comment's `id`, and add the focused-comment opener;
   - extract `recordSummary` from `handleRecordRequest`.

   Tests in `test/cloudDiscussions.test.js`:
   - the lane prompt pinned unchanged;
   - the focused opener;
   - `recordSummary`'s validation, refusal mapping and url attachment.
2. **Discuss chat core.** Write `cloudDiscussChat.js`:
   - the store with one open chat per brief, kept ended chats and pruning;
   - `RECORD_TOOL` and `DISCUSS_POLICY`;
   - `buildDiscussSessionPrompt`;
   - `receiveRecordProposal`, `proposalToolResult` and `recordRefusal`;
   - `recordedMessage`, `refusedMessage` and `commentMessage`;
   - `chatSummary`, `chatView`, `CHAT_MESSAGES` and `messageFor`.

   Tests in `test/cloudDiscussChat.test.js`.
3. **Main service and IPC.**
   - Add the `CLOUD_DISCUSS_*` block to `ipcChannels.js`.
   - Write `cloudDiscussChatService.js`:
     - load and prune, and the `discuss` subscription;
     - the handlers `start`, `view`, `send`, `answer`, `record`, `ask`, `end` and `list`, and `hasOpen`;
     - the pushes.
   - Wire it in `src/main/index.js`.
   - `cloudDiscussionsService.discuss()` refuses `discussionOpen`.
4. **Copy.** In `cloudBriefsCopy.js`:
   - `discussOpensScreen`, `discussingChatLabel` and `discussTimeline`;
   - the screen's words and the `discussionOpen` sentence.

   Tests in `test/cloudBriefsCopy.test.js`.
5. **The Discuss screen.**
   - `#cloud-discuss-panel` in `index.html`.
   - `cloud-discuss.css` and its import in `main.css`.
   - `cloudDiscussScreen.js`: open/show/hide, Back, the header and End discussion, the chat view mount with the adapter, and the folded earlier chats with the lock line.
   - `PANEL_REGISTRY.cloudDiscuss`, the Briefs row surface in `projectListUI.js`, and `init()` in `src/renderer/index.js`.
6. **Record card and timeline on the screen.**
   - The card: placeholder, summary, and Record with its disabled reasons and refusal sentence.
   - The timeline from `CLOUD_BRIEF_GET` with `discussTimeline`, reloaded on `CLOUD_BRIEF_DISCUSSION_RECORDED`.
   - Ask about this and Re-discuss from this on new comments.
7. **The board.** In `cloudBriefsPanel.js`:
   - `discuss()` routes Claude to the screen; Re-discuss passes no comment, so the prompt opens on all new comments.
   - Discussing / Go to discussion with the status dot; "N new comments" opens the screen when the brief has kept chats.
   - End the open discussion after Move to Work and before Shape.
   - Redraw on `CLOUD_DISCUSS_CHANGED`.
