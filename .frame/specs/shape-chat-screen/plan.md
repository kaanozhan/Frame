# Plan — Shape in its own chat screen

## Architecture

### Resolved plan-time decisions

Business

- **D1 · Where the screen lives → a page of the Briefs view.** It is a center panel of its own (`cloudShape` in `PANEL_REGISTRY`), reached from the brief's card and detail. The sidebar's Briefs row stays lit while it shows. Rejected: *option C, a chat lane among the lanes with a status on Home*. That needs a new lane type across the terminal model, Home, lane status and session restore, and the spec only asks to come back through the brief. Home status matters once Discuss and the Chief move to sessions; that is later work. (auto-decided — full auto)
- **D2 · Changing parts before Approve → only by asking in the chat; the card is read-only.** Rejected: *editing title, spec/task and type on the card*. The agent would no longer know the set it is talking about, and the proposal would have two writers to validate. (auto-decided — full auto)
- **D3 · "Open in terminal" → not offered.** Rejected: *resuming the same session in a terminal lane*. There the host tool and Approve are gone, so the conversation would split across two surfaces that cannot write the same way. (auto-decided — full auto)
- **D4 · Default AI tool is Codex → the terminal lane as today.** Claude opens the screen. Any other tool opens a Shape lane exactly as it does now, because the session layer has only a Claude adapter (agent-chat-sessions D2). Rejected: *Claude regardless*, which silently swaps the user's chosen tool and fails for anyone without Claude Code. (auto-decided — full auto)
- **D5 · The button keeps the label Shape.** Only its hint changes to describe the screen. Rejected: *renaming it*. Nothing in the flow the user sees changes what the step is. (auto-decided — full auto)
- **D6 · The staged `shape-brief.js`, its bus and Shape lanes already open → kept as they are.** The Codex path (D4) still uses them, and a lane open when this ships keeps writing through them for its 90 days. Nothing is removed. Rejected: *removing the command and bus now*, which would break D4 and every open lane. (auto-decided — full auto)
- **D7 · A shaping session comes back after Frame restarts → yes.** The conversation is redrawn from the session layer's `events.jsonl` and the proposal from Shape's own store. The next message resumes the CLI session (`--resume`) before it is sent. Rejected: *starting over after a restart*, which throws away a discussion the user may have spent an hour on. (auto-decided — full auto)
- **D8 · End shaping.** The screen's header has End shaping, confirmed inline (no dialog). It stops the session and forgets the chat, and the brief shows Shape again. Without it, a session that failed (signed out, a crash) would hold the brief forever under "one session per brief". (silent)
- **D9 · After Approve.** The screen shows "Brief #N is shaped into K parts. Its parts are ready to run." with Open brief. Frame tells the agent in the same conversation, the agent closes on "ready to run", and Frame stops the session when that turn ends. The existing shaped toast is skipped while the Shape screen shows that brief, because it would say the same thing twice. (silent)
- **D10 · When Approve can be pressed.** It works on the latest proposal, while the agent is not working (idle or stopped). Main checks the revision the screen shows against the latest one, so a proposal replaced meanwhile is never written. While the agent works, Approve is disabled and reads why. (silent)
- **D11 · Permissions.** The chat view shows a permission request as a line with Allow and Deny. This is generic; the layer raises them under its read-plus-ask default (agent-chat-sessions D1). Shape's policy also denies `Write`, `Edit` and `NotebookEdit` outright, so shaping cannot write into the repo (C2). (silent)

Technical

- **D12 · The proposal arrives through a host tool that answers at once.** `propose_parts({ parts })` behaves like this:
  - Valid parts are stored as the chat's latest proposal (revision + 1) and pushed to the screen. The tool result tells the agent that Frame shows them and to wait for Approve or a change request.
  - Invalid parts get a tool error naming the part and field, so the agent corrects itself.

  Rejected: *holding the tool call until Approve*. The turn would never end, so the chat could not take a change request: the layer refuses `send` while a turn runs (`busy`). (auto-decided — full auto)
- **D13 · Main writes from its own stored proposal, through one write path.** The renderer sends only the brief number and the revision it shows. Main re-validates the stored parts, re-reads the brief and calls `brief.shape` once. This goes through `shapeParts`, extracted from `handleShapeRequest` so that lane and screen share every check and the refusal mapping. A per-brief in-flight guard makes a second click wait. (silent)
- **D14 · Renderer ↔ main → Shape's own channels, addressed by folder and brief number.** Main maps the brief to its session; the renderer never holds a session id. Rejected: *a generic agent-session IPC*. It would let the untrusted renderer drive any session, and it would put IPC into the layer that agent-chat-sessions D12 kept IPC-free. (auto-decided — full auto)
- **D15 · The chat view is two renderer modules that know no brief.**
  - `chat/chatTranscript.js` is pure: events → transcript items and status.
  - `chat/chatView.js` is DOM: `createChatView(el, adapter)`.

  Shape's host, `cloudShapeScreen.js`, owns the header, the proposal card, Approve, End shaping, the tool labels and the board's view of open chats. (silent)
- **D16 · The main side splits the same way as Shape today.**
  - `cloudShapeChat.js` is the pure core: chat store, tool definition, policy, session prompt, proposal handling and approve checks.
  - `cloudShapeChatService.js` is the Electron shell: session subscription, IPC and pushes.

  The shaping rules `buildShapePrompt` states (steps 1–3, the part fields) move into helpers that both prompts compose. `buildShapePrompt`'s text is unchanged, and its tests pin that. (silent)
- **D17 · Agent text is shown as escaped, pre-wrapped plain text.** It may quote repository or brief content, and the project has no HTML sanitizer for `marked` output. Markdown rendering can come later. (silent)
- **D18 · Questions in the chat.** A single single-select question sends on click. Several questions, or a multi-select, collect picks and send with one button. Each question also takes a typed answer, and Skip sends no answer (the layer's `answers: null`). (silent)
- **D19 · The transcript is derived from events alone.** The session's first `user` event is the host's prompt and is not drawn. A question or permission is live while no `answer` and no `stopped` follows it: the layer settles pending requests on stop without logging an answer. The status folds the same way as `agentSessionCore.nextStatus`. (silent)
- **D20 · Starting.** Shape on the card opens the screen at once with the brief's number and title and "Starting Claude Code…", and main runs the layer's `start`, whose pre-check can take seconds. A start failure (not installed, signed out, folder gone) shows the layer's sentence with Try again. Nothing is recorded, so the brief keeps its Shape button. (silent)
- **D21 · Session lifetime.** The process keeps running while the user is away from the screen. It is stopped by the closing turn after Approve, by End shaping, and on quit (by the layer). A message to a stopped session resumes it first. (silent)
- **D22 · The card and detail while shaping.** While a brief has an open chat and is unshaped:
  - the card shows "Shaping" with a status dot (working, waiting for you, or idle) and the detail shows Go to shaping, and both open the screen;
  - Shape on that brief opens the same chat;
  - a brief with an open terminal lane still enters the lane, as today.

  The renderer keeps the open folder's chats from `CLOUD_SHAPE_LIST` and `CLOUD_SHAPE_CHANGED` pushes, the way `agentDispatch` keeps brief lanes. (silent)
- **D23 · Footprint collisions.** `src/shared/ipcChannels.js` and `index.html` sit in the footprints of `frame-cloud-early-access` (tasks_generated since 2026-09-30) and `audit-q3-cross-platform` (planned since 2026-07-20). Both are long dormant, and this spec only adds its own commented blocks there, as frame-cloud-brief-shape did. Roles (frame-cloud-roles) are respected: start and Approve refuse without `work`. (silent)
- **D24 · Drift: a part's key is optional.** `validateShapeInput` leaves an empty key out (cloudShape.js:184–186). The card draws the key when the part has one. (silent)
- **D25 · Test posture → pure logic only.** This is the project's convention: the pure module gets tests and its Electron or DOM wrapper does not. That covers the shared shaping core, `cloudShapeChat`, `chatTranscript` and `cloudBriefsCopy`. `cloudShapeChatService`, `chatView` and `cloudShapeScreen` have no tests, as the testing record says. Rejected: *everything testable*, which would stub Electron for the service, something the project does only where it must. (auto-decided — full auto)

### Components

```
Briefs card / detail ──Shape (Claude)──▶ cloudShapeScreen (renderer host: header, proposal card, Approve, End)
        │                                   │ hosts chat/chatView ◀── chat/chatTranscript (pure)
        │ Shape (Codex) → lane as today     │ invoke / push: CLOUD_SHAPE_*
        ▼                                   ▼
cloudShapeService (lane path, unchanged)   cloudShapeChatService (Electron shell)
        │                                   │ uses cloudShapeChat (pure) + cloudShape (shared rules, shapeParts)
        └──── shapeParts → brief.shape ◀────┤
                                            ▼
                         agentSessionsService (host 'shape'): start · send · resume · stop · answer* · subscribe
```

- **`cloudShape.js`** (pure, modified):
  - `readAndDecideSteps()` and `partFieldLines()` hold the shared rules (steps 1–2, and step 3's fields and headings), and `buildShapePrompt` composes them unchanged;
  - `shapeParts({ folderPath, number, parts }, deps)` is the body of `handleShapeRequest` after the id lookup: validate, connected, `getBrief`, `shapeThrough`;
  - `isShapeable(brief)` moves here from `cloudShapeService`.
- **`cloudShapeChat.js`** (pure, new):
  - the chat store: `emptyStore`, `addChat`, `chatFor(store, folderPath, number)`, `chatBySession`, `setProposal`, `markShaped`, `setCloseAfterTurn`, `removeChat`, `pruneChats(store, knownSessionIds, now)` (90 days, or a session the layer no longer has);
  - `PROPOSE_TOOL` (name `propose_parts`, the parts schema with the shape and type enums) and `SHAPE_POLICY` (`deny: ['Write', 'Edit', 'NotebookEdit']`);
  - `buildShapeSessionPrompt({ brief, events, meId })`;
  - `receiveProposal(input)` → `{ ok, parts }` or `{ ok: false, message }`, and `proposalToolResult(count)`;
  - `approveRefusal({ chat, rev, sessionStatus })` → null or a reason, plus `approvedMessage(number, count)` (the line sent to the agent);
  - `chatSummary(chat, session)` and `chatView(chat, session, events)`;
  - `CHAT_MESSAGES` and `messageFor(reason)`.
- **`cloudShapeChatService.js`** (Electron, new): it owns `<userData>/cloud-shapes/chats.json`. `init(window)` loads and prunes against `agentSessionsService.list('shape')` and subscribes to host `shape`. Its handlers are `start`, `view`, `send`, `answer`, `approve`, `end` and `list`. It pushes `CLOUD_SHAPE_EVENT`, `CLOUD_SHAPE_CHANGED` and, on a landed shape, the existing `CLOUD_BRIEF_SHAPED`.
- **`chat/chatTranscript.js`** (pure, new): `buildTranscript(events, { describeTool })` returns `{ items, status, live }`.
  - Items: `agent` (text), `user` (text), `activity` (consecutive tool uses with their results, collapsed to one line plus a list), `question` (questions, live?, the answer given), `permission` (tool, summary, live?, allowed?), `notice` (stopped, resumed, quit), `error` (sentence).
  - `status`: `starting` (no events), `working`, `idle` or `stopped`.
  - `live`: the requests still waiting.
- **`chat/chatView.js`** (DOM, new): `createChatView(container, adapter)`.
  - The adapter is `{ send, answerQuestion, answerPermission, describeTool?, placeholder? }`.
  - The view exposes `setEvents(events)`, `addEvent(event)` (deduplicated by `seq`), `setNotice(text)` and `destroy()`.
  - The composer is enabled unless the status is `working` or `starting`. Enter sends and Shift+Enter adds a newline.
  - Failures from the adapter show as the view's notice.
- **`cloudShapeScreen.js`** (renderer, new) follows the `PANEL_REGISTRY` host contract (`show`/`hide`/`isVisible`).
  - `open({ number, title, start })` shows the panel; Back opens the brief in Briefs.
  - It draws the header (`#N`, title, status, End shaping), the chat view (left), and the proposal card (right): a placeholder, then the parts (index, title, key, shape and type chips, a collapsed escaped definition), then Approve with the refusal sentence under it, then the shaped banner.
  - For the board it provides `chatFor(number)`, `onChange(cb)`, `loadList()` and `isShowing(folderPath, number)`.

### IPC (new channels)

```
CLOUD_SHAPE_START    invoke (folderPath, number)               → { ok, view } | { ok: false, reason, message }   (an open chat is returned, not restarted)
CLOUD_SHAPE_VIEW     invoke (folderPath, number)               → { ok, view } | { ok: false, reason: 'noChat' }
CLOUD_SHAPE_SEND     invoke (folderPath, number, text)         → { ok } | { ok: false, reason, message }          (resumes a stopped session first)
CLOUD_SHAPE_ANSWER   invoke (folderPath, number, { requestId, kind: 'question'|'permission', answers?, allow? }) → { ok } | failure
CLOUD_SHAPE_APPROVE  invoke (folderPath, number, rev)          → { ok, count } | { ok: false, reason, message }
CLOUD_SHAPE_END      invoke (folderPath, number)               → { ok }
CLOUD_SHAPE_LIST     invoke (folderPath)                       → [summary]
CLOUD_SHAPE_EVENT    push   { folderPath, number, event }
CLOUD_SHAPE_CHANGED  push   { folderPath, number, summary | null, proposal?, shaped? }
```

### Data shapes

Chat store (`<userData>/cloud-shapes/chats.json`):

```
{ version: 1, chats: { <sessionId>: {
    folderPath, number, title, createdAt, updatedAt,
    proposal: { rev, at, parts: [{ title, key?, shape, type, definition }] } | null,
    shaped: { at, count } | null,
    closeAfterTurn: false } } }
```

View: `{ number, title, status, lastError, proposal: { rev, parts } | null, shaped: { count } | null, events }`.

Summary: `{ number, status, needsYou, hasProposal, shaped }`. Here `needsYou` means a live question or permission, or a proposal waiting while the agent is idle.

### Flows

1. **Start.** On Shape, with Claude as the current tool and no brief lane open: the screen opens at once and invokes `CLOUD_SHAPE_START`. Main then:
   - returns an open chat for that brief if there is one;
   - otherwise checks that the folder is connected, the role has `work`, and the brief is open, unshaped work (`isShapeable`), and that no start is already in flight for the brief;
   - builds `buildShapeSessionPrompt` and calls `agentSessionsService.start({ host: 'shape', folder, prompt, tools: [PROPOSE_TOOL], policy: SHAPE_POLICY })`;
   - on success records the chat (synchronously, before any stdout or relay event is handled) and returns the view.
2. **Converse.** Every event of host `shape` is pushed as `CLOUD_SHAPE_EVENT`, and status changes are pushed as `CLOUD_SHAPE_CHANGED`. `CLOUD_SHAPE_SEND` resumes if stopped, then `send`. `CLOUD_SHAPE_ANSWER` goes to `answerQuestion` / `answerPermission` on that chat's session only.
3. **Propose.** A `tool_call` named `propose_parts` goes through `receiveProposal`. Valid parts are stored with `setProposal`, pushed as `CHANGED` with the proposal, and answered with `proposalToolResult`. Invalid parts are answered with the error sentence. A new proposal replaces the old one on screen (S3).
4. **Approve.** The checks run in this order: role, then `approveRefusal` (no chat, already shaped, stale revision, agent working), then the in-flight guard. Then `shapeParts` runs.
   - On a refusal, the result is `{ ok: false, reason, message: replyMessage(...) }`, and nothing is written.
   - On success: `markShaped`, push `CLOUD_BRIEF_SHAPED { folderPath, number, count }` (board reload, card "N specs · M tasks") and `CHANGED`, send `approvedMessage` when the session is running and idle, and set `closeAfterTurn`. The next `turn_end` of that session stops it.
5. **End.** Stop the session, remove the chat, and push `CHANGED` with `null`.

## Files

- `src/main/cloud/cloudShape.js` — **Modified.** Shared prompt helpers (`buildShapePrompt` text unchanged), `shapeParts` extracted from `handleShapeRequest`, exported `isShapeable`.
- `src/main/cloud/cloudShapeService.js` — **Modified.** Uses `core.isShapeable` instead of its own copy.
- `src/main/cloud/cloudShapeChat.js` — **New.** Pure core of the Shape screen: chat store, `propose_parts` tool, policy, session prompt, proposal handling, approve checks, summaries and views, sentences.
- `src/main/cloud/cloudShapeChatService.js` — **New.** Electron shell: `chats.json`, the `shape` session subscription, the `CLOUD_SHAPE_*` handlers and pushes, `CLOUD_BRIEF_SHAPED` on a landed shape.
- `src/shared/ipcChannels.js` — **Modified.** The nine `CLOUD_SHAPE_*` channels in their own commented block.
- `src/main/index.js` — **Modified.** Require, `setupIPC` and `init(window)` for `cloudShapeChatService` beside `cloudShapeService`.
- `src/renderer/chat/chatTranscript.js` — **New.** Pure: session events → transcript items, status and live requests.
- `src/renderer/chat/chatView.js` — **New.** DOM chat component: messages, activity lines, clickable question options, permission Allow/Deny, composer; knows no host.
- `src/renderer/cloudShapeScreen.js` — **New.** Shape's renderer host: the panel, header, chat view mount, proposal card, Approve, End shaping, shaped banner, the folder's open chats for the board.
- `src/renderer/cloudBriefsCopy.js` — **Modified.** `shapeOpensScreen(toolId)`, the Shape screen's words (status labels, placeholder, Approve and its disabled reasons, shaped banner, End shaping, starting), `shapingChatLabel`, the new `SHAPE_HINT`.
- `src/renderer/cloudBriefsPanel.js` — **Modified.** `shape()` opens the screen for Claude and keeps the lane for other tools. The card and detail show Shaping / Go to shaping for an open chat and redraw on its changes. The shaped toast is skipped while the screen shows that brief.
- `src/renderer/multiTerminalUI.js` — **Modified.** `PANEL_REGISTRY.cloudShape`.
- `src/renderer/projectListUI.js` — **Modified.** The Briefs row also counts `panel:cloudShape` as its surface.
- `src/renderer/index.js` — **Modified.** `cloudShapeScreen.init()` beside `cloudBriefsPanel.init`.
- `index.html` — **Modified.** `#cloud-shape-panel` (header, chat column, proposal column).
- `src/renderer/styles/components/chat-view.css` — **New.** The chat view's styles.
- `src/renderer/styles/components/cloud-shape.css` — **New.** The Shape screen: panel visibility, split layout, header, proposal card, shaped banner.
- `src/renderer/styles/main.css` — **Modified.** Imports the two stylesheets.
- `test/cloudShape.test.js` — **Modified.** `shapeParts` and `isShapeable`.
- `test/cloudShapeChat.test.js` — **New.** Store, tool definition and policy, session prompt, proposals, approve checks, summaries, sentences.
- `test/chatTranscript.test.js` — **New.** Items, grouping, hidden opening prompt, live and settled requests, status.
- `test/cloudBriefsCopy.test.js` — **Modified.** `shapeOpensScreen`, `shapingChatLabel` and the screen's sentences.

## Footprint

- src/main/cloud/cloudShape.js
- src/main/cloud/cloudShapeService.js
- src/main/cloud/cloudShapeChat.js
- src/main/cloud/cloudShapeChatService.js
- src/shared/ipcChannels.js
- src/main/index.js
- src/renderer/chat/chatTranscript.js
- src/renderer/chat/chatView.js
- src/renderer/cloudShapeScreen.js
- src/renderer/cloudBriefsCopy.js
- src/renderer/cloudBriefsPanel.js
- src/renderer/multiTerminalUI.js
- src/renderer/projectListUI.js
- src/renderer/index.js
- index.html
- src/renderer/styles/components/chat-view.css
- src/renderer/styles/components/cloud-shape.css
- src/renderer/styles/main.css
- test/cloudShape.test.js
- test/cloudShapeChat.test.js
- test/chatTranscript.test.js
- test/cloudBriefsCopy.test.js

## Dependencies

None. The work builds on what is already there:
- the session layer from part `agent-chat-sessions` (`agentSessionsService`);
- the existing Shape core and its `brief.shape` call;
- the user's installed, signed-in `claude`.

## Sequencing

1. **Shared shaping core.** In `cloudShape.js`:
   - move steps 1–2 and step 3's part fields into `readAndDecideSteps()` / `partFieldLines()`, and compose `buildShapePrompt` from them with its text unchanged;
   - extract `shapeParts({ folderPath, number, parts }, deps)` from `handleShapeRequest`, which now only looks up the id;
   - export `isShapeable`, and switch `cloudShapeService.js` to it.

   Extend `test/cloudShape.test.js`:
   - `shapeParts` sends nothing for a bad part or a folder no longer connected;
   - it keeps each server refusal;
   - it re-reads the brief and sends exactly one `brief.shape` with the parts in order;
   - `isShapeable` holds for open unshaped work and fails for a proposal, a closed brief and a shaped one.

   The existing prompt and request tests pass unchanged.
2. **The Shape chat core.** Write `src/main/cloud/cloudShapeChat.js`: the chat store and pruning, `PROPOSE_TOOL`, `SHAPE_POLICY`, `buildShapeSessionPrompt`, `receiveProposal`, `proposalToolResult`, `approveRefusal`, `approvedMessage`, `chatSummary`, `chatView`, `CHAT_MESSAGES` / `messageFor`. `test/cloudShapeChat.test.js` covers:
   - the store round trip, one chat per brief, and pruning by age and by unknown session;
   - the tool schema and that the layer's `validateHostTools` accepts it, and that the policy passes `normalizePolicy`;
   - what the prompt keeps from today's rules: one part by default, propose without questioning, the definition headings, Open Questions / Notes, never rewriting the description, no file in the repo, ending on "ready to run";
   - that the prompt names `propose_parts` and AskUserQuestion and no command;
   - each proposal refusal and the revision bump;
   - each approve refusal;
   - `needsYou`.
3. **The chat service and its wiring.** Write `src/main/cloud/cloudShapeChatService.js`:
   - `init(window)`, which loads, prunes against `agentSessionsService.list('shape')` and subscribes to host `shape`;
   - the `start`, `view`, `send` (resume first), `answer`, `approve` (through `shapeParts` with `cloudProjectsService`'s `call` and the `work` refusal), `end` and `list` handlers;
   - routing `propose_parts` calls;
   - the `closeAfterTurn` stop;
   - the `CLOUD_SHAPE_EVENT`, `CLOUD_SHAPE_CHANGED` and `CLOUD_BRIEF_SHAPED` pushes.

   Add the `CLOUD_SHAPE_*` channels to `src/shared/ipcChannels.js` in their own block, and wire `setupIPC` and `init(window)` in `src/main/index.js` beside `cloudShapeService`.
4. **The transcript model.** Write `src/renderer/chat/chatTranscript.js`. `test/chatTranscript.test.js` covers:
   - the opening prompt is hidden;
   - text and user messages are kept in order;
   - tool uses and results are grouped into one activity item, with a host's `describeTool` used;
   - a question is live until answered or stopped, and shows the answer given;
   - a permission is live, allowed or denied;
   - stopped, resumed and quit notices and error sentences appear;
   - the status goes starting → working → idle → stopped.
5. **The chat view.** Write `src/renderer/chat/chatView.js` (`createChatView(container, adapter)`):
   - rendering from `buildTranscript`, deduplicating by `seq` and following the bottom;
   - clickable options, a typed answer, Skip and multi-select Send;
   - Allow / Deny;
   - the composer (Enter sends, disabled while working or starting) and the notice line.

   Write `src/renderer/styles/components/chat-view.css` and import it in `main.css`.
6. **The Shape screen.** Add `#cloud-shape-panel` to `index.html` and `PANEL_REGISTRY.cloudShape` to `multiTerminalUI.js`. Add `panel:cloudShape` to the Briefs row's surfaces in `projectListUI.js`. Write `src/renderer/cloudShapeScreen.js`:
   - `open`, `show` and `hide`, with start or view on show, Try again, and Back to the brief;
   - the header with status and inline-confirmed End shaping;
   - the chat view mounted with the Shape adapter and the `propose_parts` label;
   - the proposal card with Approve, its disabled reasons and the refusal sentence;
   - the shaped banner with Open brief;
   - the folder's open chats (`loadList`, `chatFor`, `onChange`, `isShowing`), following `CLOUD_SHAPE_CHANGED` and project changes.

   Add its words to `cloudBriefsCopy.js`, init it in `src/renderer/index.js`, and write `cloud-shape.css` (imported in `main.css`). Extend `test/cloudBriefsCopy.test.js` with the screen's sentences and status labels.
7. **Shape from the Briefs view.** In `cloudBriefsCopy.js`, add `shapeOpensScreen(toolId)` (Claude only) and `shapingChatLabel(summary)`, and reword `SHAPE_HINT`. In `cloudBriefsPanel.js`:
   - `shape(brief)` enters an open brief lane first;
   - otherwise it opens the screen when the current tool is Claude, and opens the lane as today for any other tool, after checking for an open chat;
   - the card and detail show Shaping / Go to shaping for an open chat of an unshaped brief, with its dot, and redraw on `cloudShapeScreen.onChange`;
   - `onBriefShaped` skips its toast while `cloudShapeScreen.isShowing` that brief.

   Extend `test/cloudBriefsCopy.test.js` with `shapeOpensScreen` and `shapingChatLabel`.
