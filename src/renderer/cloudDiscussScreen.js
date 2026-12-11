/**
 * cloudDiscussScreen — the Discuss screen (discuss-chat-screen spec).
 *
 * Discuss on an open proposal, with Claude Code as the AI tool, opens this
 * page of the Briefs view instead of a terminal lane: a chat with the
 * discussing agent (chat/chatView.js), the brief's earlier discussions folded
 * above it, and beside it the record the agent proposes and the brief's
 * timeline of records and comments. Main runs the agent on the session layer
 * and keeps the discussions (cloudDiscussChatService.js); this module only
 * shows them and carries the user's words, answers and Record back. It names
 * a discussion by folder and brief number; the session id stays in main.
 *
 * A center panel of PANEL_REGISTRY (`cloudDiscuss`): show() and hide() are
 * the host's contract, and dropping `.visible` routes the host back to the
 * terminals. The sidebar's Briefs row stays lit while it shows.
 *
 *   open({ number, title, start, commentId, from }) — show the brief's
 *   discussions; `start` asks main to start one (it returns the open one when
 *   there is), opening on `commentId` when given (Re-discuss from one
 *   comment); `from` is where the user came from ('board' or 'brief'), where
 *   Back returns.
 *
 * An ended discussion stays on screen to read, its composer locked; a new
 * one folds it above itself.
 *
 * It also keeps the open folder's discussions, as main reports them, for the
 * Briefs board: `chatFor(number)` (the open one), `hasKept(number)`,
 * `onChange(fn)`, `isShowing(folderPath, number)`, `loadList()`.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const state = require('./state');
const copy = require('./cloudBriefsCopy');
const { escapeHtml } = require('./htmlUtils');
const { createChatView } = require('./chat/chatView');

let panelElement = null;
let backElement = null;
let titleElement = null;
let briefTitleElement = null;
let statusElement = null;
let actionsElement = null;
let earlierElement = null;
let currentElement = null;
let sideElement = null;

let visible = false;
// The brief on screen: { folderPath, number, title, start, commentId, from }.
let target = null;
// 'starting' | 'loading' | 'failed' | 'none' | 'ended' | 'open'
let phase = 'loading';
let failure = '';
// Main's view of the brief's discussions: { number, title, current, earlier }.
let view = null;
let chat = null;
// Earlier discussions unfolded to read: key → chat view.
const unfolded = new Map();
// Events pushed before the chat view is mounted (a push can beat the start's answer).
let early = [];
let confirmingEnd = false;
let loadSeq = 0;
// Record: in flight, and the last refusal's sentence (cleared by a new proposal).
let recording = false;
let recordError = '';
// What the record card was last drawn for, so a status change redraws only its button row.
let drawnRecord = null;
// The brief behind the timeline: { brief, events, meId }, read through CLOUD_BRIEF_GET.
let briefData = null;
let briefSeq = 0;
// Ask about this: the comments in flight, and the last refusal per comment.
const asking = new Set();
const askErrors = new Map();

// The open folder's discussions: number → { number, open, status, needsYou, hasProposal, kept }.
let chats = new Map();
let listPath = null;
let listSeq = 0;
const listeners = new Set();

function init() {
  panelElement = document.getElementById('cloud-discuss-panel');
  if (!panelElement) {
    console.error('cloudDiscussScreen: #cloud-discuss-panel not found — the Discuss screen will not open');
    return;
  }
  titleElement = document.getElementById('cloud-discuss-title');
  briefTitleElement = document.getElementById('cloud-discuss-brief-title');
  statusElement = document.getElementById('cloud-discuss-status');
  actionsElement = document.getElementById('cloud-discuss-actions');
  earlierElement = document.getElementById('cloud-discuss-earlier');
  currentElement = document.getElementById('cloud-discuss-current');
  sideElement = document.getElementById('cloud-discuss-side');

  backElement = document.getElementById('cloud-discuss-back');
  if (backElement) backElement.addEventListener('click', goBack);
  actionsElement.addEventListener('click', onActionClick);
  currentElement.addEventListener('click', onStateClick);
  earlierElement.addEventListener('click', onEarlierClick);
  sideElement.addEventListener('click', onSideClick);

  ipcRenderer.on(IPC.CLOUD_DISCUSS_EVENT, (event, payload) => onEvent(payload));
  ipcRenderer.on(IPC.CLOUD_DISCUSS_CHANGED, (event, payload) => onChanged(payload));
  // A record landed (here, in a lane, or another Frame): the timeline reads the brief again.
  ipcRenderer.on(IPC.CLOUD_BRIEF_DISCUSSION_RECORDED, (event, payload) => onRecorded(payload));
  // Another folder opened: this discussion belongs to the one before, and the list is the new folder's.
  state.onProjectChange(onProjectChange);
  loadList();
}

function isOn(folderPath, number) {
  return Boolean(target) && target.folderPath === folderPath && target.number === number;
}

// ─── Opening and closing ──────────────────────────────────────

/**
 * Show brief `number`'s discussions; `start` asks main to start one when none
 * is open, on `commentId` when given. `from` ('board' or 'brief') is the page
 * Back returns to.
 */
function open({ number, title, start = false, commentId = null, from = 'brief' } = {}) {
  const folderPath = state.getProjectPath();
  if (!folderPath || !Number.isInteger(number) || number < 1) return;
  const same = isOn(folderPath, number);
  target = {
    folderPath,
    number,
    title: title || (same ? target.title : ''),
    start,
    commentId: typeof commentId === 'string' && commentId ? commentId : null,
    from: from === 'board' ? 'board' : 'brief',
  };
  const ui = require('./terminal').getMultiTerminalUI();
  if (visible) {
    if (ui) ui.showPanel('cloudDiscuss');
    if (!same || start || phase !== 'open') load();
    else render(); // the same discussion, perhaps reached from elsewhere: Back's label follows
    return;
  }
  if (ui) ui.showPanel('cloudDiscuss');
}

function show() {
  if (!panelElement) return;
  panelElement.classList.add('visible');
  visible = true;
  if (!target) {
    // Reached without a brief (showPanel without open): the Briefs board, once the host is done mounting.
    setTimeout(() => {
      if (target) return;
      const ui = require('./terminal').getMultiTerminalUI();
      if (ui && require('./cloudBriefsPanel').isAvailable()) ui.showPanel('cloudBriefs');
      else panelElement.classList.remove('visible');
    }, 0);
    return;
  }
  load();
}

function hide() {
  if (!panelElement) return;
  panelElement.classList.remove('visible');
  visible = false;
  loadSeq += 1; // an answer still in flight lands nowhere
  confirmingEnd = false;
  unmountAll();
}

function isVisible() {
  return visible;
}

/** The brief's detail in Briefs. */
function backToBrief() {
  if (!target) return;
  require('./cloudBriefsPanel').openBrief(target.number);
}

/** Back where the user came from: the Briefs board, or the brief's detail. */
function goBack() {
  if (!target) return;
  if (target.from !== 'board') {
    backToBrief();
    return;
  }
  const ui = require('./terminal').getMultiTerminalUI();
  if (ui) ui.showPanel('cloudBriefs');
}

function onProjectChange() {
  loadList();
  if (!visible || !target || target.folderPath === state.getProjectPath()) return;
  const briefs = require('./cloudBriefsPanel');
  const ui = require('./terminal').getMultiTerminalUI();
  if (briefs.isAvailable() && ui) ui.showPanel('cloudBriefs');
  else panelElement.classList.remove('visible'); // the host routes back to the terminals
}

// ─── Loading ──────────────────────────────────────────────────

async function load() {
  const seq = ++loadSeq;
  const { folderPath, number, start, commentId } = target;
  unmountAll();
  view = null;
  confirmingEnd = false;
  recording = false;
  recordError = '';
  drawnRecord = null;
  asking.clear();
  askErrors.clear();
  if (!isBriefOf(briefData, folderPath, number)) briefData = null;
  phase = start ? 'starting' : 'loading';
  render();
  let result;
  try {
    result = start
      ? await ipcRenderer.invoke(IPC.CLOUD_DISCUSS_START, folderPath, number, commentId ? { commentId } : {})
      : await ipcRenderer.invoke(IPC.CLOUD_DISCUSS_VIEW, folderPath, number);
  } catch (err) {
    console.error('cloudDiscussScreen: could not open the discussion', err);
    result = { ok: false, reason: 'other' };
  }
  if (seq !== loadSeq || !isOn(folderPath, number)) return;
  if (!result || !result.ok) {
    phase = !start && result && result.reason === 'noChat' ? 'none' : 'failed';
    failure = phase === 'none' ? (result.message || '') : copy.discussStartError(result);
    early = [];
    render();
    return;
  }
  // The discussion exists now: showing it again only views it.
  target.start = false;
  target.commentId = null;
  view = result.view;
  if (view.title) target.title = view.title;
  phase = view.current.open ? 'open' : 'ended';
  render();
  mountCurrent(view.current.events);
  loadBrief();
}

function isBriefOf(data, folderPath, number) {
  return Boolean(data) && data.folderPath === folderPath && data.number === number;
}

function retry() {
  if (!target) return;
  target.start = true;
  load();
}

// ─── The chat ─────────────────────────────────────────────────

function invoke(channel, ...args) {
  const { folderPath, number } = target;
  return ipcRenderer.invoke(channel, folderPath, number, ...args).catch((err) => {
    console.error(`cloudDiscussScreen: ${channel} failed`, err);
    return { ok: false, message: 'Frame could not reach the session. Try again.' };
  });
}

function toolLabel(item) {
  return item.hostTool && item.name === 'propose_record' ? copy.recordToolLabel(item.input) : null;
}

/** A read-only chat: an ended discussion's, current or folded. */
function readOnlyAdapter() {
  const closed = () => Promise.resolve({ ok: false, message: copy.DISCUSS_CHAT_ENDED });
  return { send: closed, answerQuestion: closed, answerPermission: closed, toolLabel };
}

function mountCurrent(events) {
  currentElement.replaceChildren();
  const live = phase === 'open';
  chat = createChatView(currentElement, live ? {
    send: (text) => invoke(IPC.CLOUD_DISCUSS_SEND, text),
    answerQuestion: (requestId, answers) => invoke(IPC.CLOUD_DISCUSS_ANSWER, { requestId, kind: 'question', answers }),
    answerPermission: (requestId, allow) => invoke(IPC.CLOUD_DISCUSS_ANSWER, { requestId, kind: 'permission', allow }),
    toolLabel,
    onState: () => {
      renderStatus();
      renderRecordRow();
    },
    placeholder: copy.DISCUSS_CHAT_PLACEHOLDER,
    emptyText: copy.DISCUSS_CHAT_EMPTY,
  } : readOnlyAdapter());
  chat.setEvents([...(Array.isArray(events) ? events : []), ...early]);
  early = [];
  if (!live) chat.setLocked(copy.DISCUSS_CHAT_ENDED);
  renderStatus();
  if (live) chat.focus();
}

function unmountCurrent() {
  if (chat) chat.destroy();
  chat = null;
}

function unmountAll() {
  unmountCurrent();
  for (const v of unfolded.values()) v.destroy();
  unfolded.clear();
  if (earlierElement) {
    earlierElement.replaceChildren();
    delete earlierElement.dataset.keys;
  }
}

/** The current discussion ended (here, after Move to Work, or before Shape): keep it to read. */
function lockCurrent() {
  phase = 'ended';
  confirmingEnd = false;
  if (chat) chat.setLocked(copy.DISCUSS_CHAT_ENDED);
}

/** One event of a Discuss session: to the current chat when it is this brief's. */
function onEvent(payload) {
  const { folderPath, number, event } = payload || {};
  if (!isOn(folderPath, number) || !visible) return;
  if (chat) chat.addEvent(event);
  else early.push(event);
}

/**
 * A brief's discussions changed in main: the folder's list, then the screen
 * when it shows this brief. On screen: a new discussion, or one gone,
 * reloads; the current one ending locks it; anything else (status, proposal)
 * redraws.
 */
function onChanged(payload) {
  const { folderPath, number, summary, state: next } = payload || {};
  if (folderPath && folderPath === listPath && Number.isInteger(number)) {
    if (summary) chats.set(number, summary);
    else chats.delete(number);
    emit(number);
  }
  if (!isOn(folderPath, number) || !visible) return;
  if (phase !== 'open' && phase !== 'ended') return;
  if (!next || !view || next.current.key !== view.current.key || next.earlier.length !== view.earlier.length) {
    target.start = false;
    load();
    return;
  }
  const wasOpen = view.current.open;
  // A push carries no events, so its message count is not the chat's: keep what the load counted.
  const fresh = { ...next.current };
  delete fresh.messageCount;
  view = { ...view, title: next.title || view.title, current: { ...view.current, ...fresh } };
  if (wasOpen && !view.current.open) lockCurrent();
  render();
}

// ─── Drawing ──────────────────────────────────────────────────

function render() {
  if (!panelElement || !target) return;
  const back = copy.discussBackLabel(target.from);
  if (backElement) {
    const label = backElement.querySelector('span');
    if (label) label.textContent = back.text;
    backElement.title = back.title;
    backElement.setAttribute('aria-label', back.title);
  }
  titleElement.textContent = copy.discussScreenHeading(target.number);
  briefTitleElement.textContent = target.title || '';
  briefTitleElement.title = target.title || '';
  renderStatus();
  renderActions();
  renderEarlier();
  if (phase !== 'open' && phase !== 'ended') renderChatState();
  renderSide();
}

function renderStatus() {
  if (!statusElement) return;
  const live = chat && phase === 'open' ? chat.state() : { status: view && view.current.status, working: false, live: [] };
  const { text, tone } = copy.discussScreenStatus({
    phase: phase === 'none' ? 'ended' : phase,
    status: live.status,
    working: live.working,
    live: live.live.length,
    hasProposal: Boolean(view && view.current.proposal),
  });
  statusElement.className = `cloud-shape-status${tone ? ` cloud-shape-status-${tone}` : ''}`;
  statusElement.replaceChildren();
  if (!text) return;
  if (tone === 'working' || tone === 'input') {
    const dot = document.createElement('span');
    dot.className = `spec-activity-dot ${tone}`;
    statusElement.append(dot);
  }
  statusElement.append(document.createTextNode(text));
}

function renderActions() {
  actionsElement.replaceChildren();
  if (phase !== 'open') return;
  if (confirmingEnd) {
    const line = document.createElement('span');
    line.className = 'cloud-shape-confirm';
    line.textContent = copy.END_DISCUSSION_CONFIRM;
    actionsElement.append(line, actionButton('end-yes', copy.END_DISCUSSION_YES, 'cloud-shape-danger-btn'), actionButton('end-no', copy.CANCEL_LABEL, 'cloud-briefs-web-btn'));
    return;
  }
  actionsElement.append(actionButton('end', copy.END_DISCUSSION_LABEL, 'cloud-briefs-web-btn'));
}

function actionButton(action, label, className) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.dataset.action = action;
  b.tabIndex = -1;
  b.textContent = label;
  return b;
}

/** Everything the chat column shows before a chat is mounted: starting, loading, a failure, no discussion. */
function renderChatState() {
  const box = document.createElement('div');
  box.className = 'cloud-shape-state';
  const line = document.createElement('p');
  if (phase === 'starting') line.textContent = copy.DISCUSS_STARTING;
  else if (phase === 'loading') line.textContent = copy.DISCUSS_LOADING;
  else line.textContent = failure || copy.DISCUSS_CHAT_ENDED;
  box.append(line);
  if (phase === 'starting' || phase === 'loading') box.classList.add('cloud-shape-state-busy');
  if (phase === 'failed') {
    box.classList.add('cloud-shape-state-failed');
    box.append(actionButton('retry', copy.TRY_AGAIN_LABEL, 'cloud-briefs-primary-btn'));
  }
  if (phase === 'failed' || phase === 'none') box.append(actionButton('back', copy.discussBackLabel(target.from).title, 'cloud-briefs-web-btn'));
  currentElement.replaceChildren(box);
}

/**
 * The brief's earlier discussions, oldest first, each one line that unfolds
 * into its conversation, read only. Folds the user opened stay open across
 * redraws of the same discussions.
 */
function renderEarlier() {
  const list = view && (phase === 'open' || phase === 'ended') ? view.earlier : [];
  const want = list.map((e) => String(e.key)).join(',');
  if (earlierElement.dataset.keys === want) return;
  for (const v of unfolded.values()) v.destroy();
  unfolded.clear();
  earlierElement.dataset.keys = want;
  earlierElement.replaceChildren(...list.map((entry) => {
    const fold = document.createElement('div');
    fold.className = 'cloud-discuss-fold';
    fold.dataset.key = String(entry.key);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'cloud-discuss-fold-toggle';
    toggle.dataset.action = 'fold';
    toggle.tabIndex = -1;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = copy.earlierDiscussionLine(entry);
    fold.append(toggle);
    return fold;
  }));
}

/** Unfold an earlier discussion into a read-only chat, or fold it again. */
function toggleFold(fold) {
  const key = Number(fold.dataset.key);
  const entry = view && view.earlier.find((e) => e.key === key);
  const toggle = fold.querySelector('.cloud-discuss-fold-toggle');
  if (unfolded.has(key)) {
    unfolded.get(key).destroy();
    unfolded.delete(key);
    const body = fold.querySelector('.cloud-discuss-fold-body');
    if (body) body.remove();
    fold.classList.remove('open');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    return;
  }
  if (!entry) return;
  const body = document.createElement('div');
  body.className = 'cloud-discuss-fold-body';
  fold.append(body);
  const v = createChatView(body, readOnlyAdapter());
  v.setEvents(entry.events);
  v.setLocked(copy.DISCUSS_CHAT_ENDED);
  unfolded.set(key, v);
  fold.classList.add('open');
  if (toggle) toggle.setAttribute('aria-expanded', 'true');
}

// ─── The side column: the proposed record and the timeline ───

/**
 * The record card while the discussion is open, and the brief's timeline
 * under it while a discussion shows. Each part redraws only when what it
 * shows changed; Record's row follows the agent's status on its own.
 */
function renderSide() {
  if (!sideElement) return;
  if (phase !== 'open' && phase !== 'ended') {
    drawnRecord = null;
    sideElement.replaceChildren();
    return;
  }
  if (!sideElement.querySelector('.cloud-discuss-record-box')) {
    const recordBox = document.createElement('div');
    recordBox.className = 'cloud-discuss-record-box';
    const timelineBox = document.createElement('section');
    timelineBox.className = 'cloud-discuss-timeline-box';
    timelineBox.setAttribute('aria-label', copy.TIMELINE_TITLE);
    sideElement.replaceChildren(recordBox, timelineBox);
    drawnRecord = null;
  }
  renderRecord();
  renderTimeline();
}

/** The proposed record: a placeholder until the agent proposes, then the summary with Record. */
function renderRecord() {
  const box = sideElement && sideElement.querySelector('.cloud-discuss-record-box');
  if (!box) return;
  if (phase !== 'open' || !view) {
    drawnRecord = null;
    box.replaceChildren();
    return;
  }
  const p = view.current.proposal;
  const key = p ? String(p.rev) : '0';
  if (key === drawnRecord) {
    renderRecordRow();
    return;
  }
  if (drawnRecord !== null) recordError = '';
  drawnRecord = key;
  if (!p) {
    box.innerHTML = `<div class="cloud-discuss-record">
      <div class="cloud-discuss-side-head">${escapeHtml(copy.RECORD_CARD_TITLE)}</div>
      <p class="cloud-discuss-record-empty">${escapeHtml(copy.RECORD_EMPTY)}</p>
    </div>`;
    return;
  }
  box.innerHTML = `<div class="cloud-discuss-record cloud-discuss-record-waiting">
      <div class="cloud-discuss-side-head">${escapeHtml(copy.RECORD_CARD_TITLE)}</div>
      <p class="cloud-discuss-record-text">${escapeHtml(p.summary)}</p>
      <p class="cloud-discuss-record-hint">${escapeHtml(copy.RECORD_CHANGE_HINT)}</p>
      <div class="cloud-discuss-record-row"></div>
    </div>`;
  renderRecordRow();
}

/** Record and the line under it: what it does, why it waits, or why it was refused. */
function renderRecordRow() {
  const row = sideElement && sideElement.querySelector('.cloud-discuss-record-row');
  if (!row || !view || !view.current.proposal || phase !== 'open') return;
  const working = (chat ? chat.state().status : view.current.status) === 'working';
  const disabled = recording || working;
  const line = recordError || (working ? copy.RECORD_WAIT_WORKING : copy.recordHint(target.number));
  row.innerHTML = `
    <button type="button" class="cloud-briefs-primary-btn cloud-discuss-record-btn" data-action="record" tabindex="-1"${disabled ? ' disabled' : ''}>${escapeHtml(recording ? copy.RECORDING_LABEL : copy.RECORD_LABEL)}</button>
    <p class="cloud-discuss-record-line${recordError ? ' cloud-discuss-record-error' : ''}">${escapeHtml(line)}</p>`;
}

/** Record: main writes its own copy of revision `rev`, once; the screen sends no summary. */
async function record() {
  if (recording || phase !== 'open' || !view || !view.current.proposal) return;
  const { folderPath, number } = target;
  const rev = view.current.proposal.rev;
  recording = true;
  recordError = '';
  renderRecordRow();
  let result;
  try {
    result = await ipcRenderer.invoke(IPC.CLOUD_DISCUSS_RECORD, folderPath, number, rev);
  } catch (err) {
    console.error('cloudDiscussScreen: record failed', err);
    result = { ok: false, message: copy.discussErrorMessage('other') };
  }
  recording = false;
  if (!isOn(folderPath, number) || !view) return;
  if (result && result.ok) {
    // The CHANGED push carries the same; drawing now does not wait for it.
    if (view.current.proposal && view.current.proposal.rev === rev) {
      view = { ...view, current: { ...view.current, proposal: null, recordedCount: (view.current.recordedCount || 0) + 1 } };
    }
    render();
    return;
  }
  recordError = (result && result.message) || copy.discussErrorMessage(result && result.reason);
  renderRecordRow();
}

/** Read the brief behind the timeline: its records and comments. A failure leaves the last one drawn. */
async function loadBrief() {
  if (!target) return;
  const seq = ++briefSeq;
  const { folderPath, number } = target;
  let result;
  try {
    result = await ipcRenderer.invoke(IPC.CLOUD_BRIEF_GET, folderPath, number);
  } catch (err) {
    console.error('cloudDiscussScreen: could not read the brief', err);
    result = null;
  }
  if (seq !== briefSeq || !isOn(folderPath, number)) return;
  if (!result || !result.ok) return;
  briefData = { folderPath, number, brief: result.brief, events: result.events, meId: result.meId };
  if (result.brief && result.brief.title) target.title = result.brief.title;
  renderTimeline();
}

function onRecorded(payload) {
  const { folderPath, number } = payload || {};
  if (visible && isOn(folderPath, number) && (phase === 'open' || phase === 'ended')) loadBrief();
}

/**
 * The brief's records and comments, newest first. A new comment carries
 * Ask about this while the discussion is open, and Re-discuss from this once
 * it has ended and the brief is still an open proposal.
 */
function renderTimeline() {
  const box = sideElement && sideElement.querySelector('.cloud-discuss-timeline-box');
  if (!box) return;
  if (!isBriefOf(briefData, target.folderPath, target.number)) {
    box.innerHTML = `<div class="cloud-discuss-side-head">${escapeHtml(copy.TIMELINE_TITLE)}</div>
      <p class="cloud-discuss-timeline-empty">${escapeHtml(copy.DISCUSS_LOADING)}</p>`;
    return;
  }
  const { brief, events, meId } = briefData;
  const items = copy.discussTimeline(brief, events, meId);
  const openProposal = Boolean(brief) && brief.kind === 'proposal' && brief.status !== 'closed';
  const openedOn = view && view.current.openedOn;
  const action = phase === 'open'
    ? { name: 'ask', label: copy.ASK_ABOUT_LABEL, hint: copy.ASK_ABOUT_HINT }
    : (openProposal ? { name: 'rediscuss-from', label: copy.REDISCUSS_FROM_LABEL, hint: copy.REDISCUSS_FROM_HINT } : null);
  const entry = (item) => {
    const chips = [
      item.isNew ? `<span class="cloud-discuss-chip cloud-discuss-chip-new">${escapeHtml(copy.TIMELINE_NEW)}</span>` : '',
      item.kind === 'comment' && openedOn && item.id === openedOn ? `<span class="cloud-discuss-chip">${escapeHtml(copy.TIMELINE_OPENED_ON)}</span>` : '',
    ].join('');
    const canAct = action && item.kind === 'comment' && item.isNew;
    const busy = asking.has(item.id);
    const error = askErrors.get(item.id);
    return `<li class="cloud-discuss-item cloud-discuss-item-${item.kind}${item.isNew ? ' cloud-discuss-item-new' : ''}">
        <div class="cloud-discuss-item-head">
          <span class="cloud-discuss-item-kind">${escapeHtml(item.kind === 'record' ? copy.TIMELINE_RECORD : copy.TIMELINE_COMMENT)}</span>
          ${chips}
          <span class="cloud-discuss-item-byline">${escapeHtml(copy.timelineByline(item))}</span>
        </div>
        <p class="cloud-discuss-item-text">${escapeHtml(item.text)}</p>
        ${canAct ? `<div class="cloud-discuss-item-actions">
          <button type="button" class="cloud-briefs-web-btn" data-action="${action.name}" data-comment="${escapeHtml(String(item.id))}" title="${escapeHtml(action.hint)}" tabindex="-1"${busy ? ' disabled' : ''}>${escapeHtml(action.label)}</button>
        </div>` : ''}
        ${error ? `<p class="cloud-discuss-item-error">${escapeHtml(error)}</p>` : ''}
      </li>`;
  };
  box.innerHTML = `<div class="cloud-discuss-side-head">${escapeHtml(copy.TIMELINE_TITLE)}</div>
    ${items.length
    ? `<ol class="cloud-discuss-timeline">${items.map(entry).join('')}</ol>`
    : `<p class="cloud-discuss-timeline-empty">${escapeHtml(copy.TIMELINE_EMPTY)}</p>`}`;
}

/** Ask about this: main frames the comment as data and sends it into the open discussion. */
async function ask(commentId) {
  if (!commentId || asking.has(commentId) || phase !== 'open') return;
  const { folderPath, number } = target;
  asking.add(commentId);
  askErrors.delete(commentId);
  renderTimeline();
  const result = await invoke(IPC.CLOUD_DISCUSS_ASK, commentId);
  asking.delete(commentId);
  if (!isOn(folderPath, number)) return;
  if (!result || !result.ok) askErrors.set(commentId, (result && result.message) || copy.discussErrorMessage(result && result.reason));
  renderTimeline();
}

/** Re-discuss from this: a new discussion of this brief that opens on one comment. */
function rediscussFrom(commentId) {
  if (!commentId || phase !== 'ended' || !target) return;
  open({ number: target.number, title: target.title, start: true, commentId, from: target.from });
}

function onSideClick(e) {
  const b = e.target.closest('button[data-action]');
  if (!b || !target) return;
  if (b.dataset.action === 'record') record();
  else if (b.dataset.action === 'ask') ask(b.dataset.comment);
  else if (b.dataset.action === 'rediscuss-from') rediscussFrom(b.dataset.comment);
}

// ─── The open folder's discussions, for the Briefs board ─────

function emit(number) {
  for (const fn of listeners) {
    try { fn(number); } catch (err) { console.error('cloudDiscussScreen: a listener threw', err); }
  }
}

/** Read the open folder's discussions from main; listeners hear `null` (any brief). */
async function loadList() {
  const seq = ++listSeq;
  const path = state.getProjectPath();
  listPath = path || null;
  chats = new Map();
  if (!path) {
    emit(null);
    return;
  }
  let list;
  try {
    list = await ipcRenderer.invoke(IPC.CLOUD_DISCUSS_LIST, path);
  } catch (err) {
    console.error('cloudDiscussScreen: could not list the discussions', err);
    list = [];
  }
  if (seq !== listSeq) return;
  chats = new Map((Array.isArray(list) ? list : []).filter((c) => c && Number.isInteger(c.number)).map((c) => [c.number, c]));
  emit(null);
}

/** The open folder's open discussion of brief `number`, as main reported it, or null. */
function chatFor(number) {
  const c = chats.get(number);
  return c && c.open ? c : null;
}

/** Brief `number` of the open folder has a discussion kept on the screen, open or ended. */
function hasKept(number) {
  return chats.has(number);
}

/** Call `fn(number)` when a discussion of the open folder changes (`null`: the whole list). → unsubscribe. */
function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The screen shows brief `number` of `folderPath`. */
function isShowing(folderPath, number) {
  return visible && isOn(folderPath, number);
}

// ─── Actions ──────────────────────────────────────────────────

async function onActionClick(e) {
  const b = e.target.closest('button[data-action]');
  if (!b || !target) return;
  const action = b.dataset.action;
  if (action === 'end') {
    confirmingEnd = true;
    renderActions();
  } else if (action === 'end-no') {
    confirmingEnd = false;
    renderActions();
  } else if (action === 'end-yes') {
    b.disabled = true;
    const { folderPath, number } = target;
    await invoke(IPC.CLOUD_DISCUSS_END);
    // The CHANGED push carries the same; the conversation stays to read.
    if (!isOn(folderPath, number) || phase !== 'open') return;
    lockCurrent();
    if (view) view = { ...view, current: { ...view.current, open: false, status: 'ended', proposal: null } };
    render();
  }
}

function onStateClick(e) {
  const b = e.target.closest('.cloud-shape-state button[data-action]');
  if (!b) return;
  if (b.dataset.action === 'retry') retry();
  if (b.dataset.action === 'back') goBack();
}

function onEarlierClick(e) {
  const b = e.target.closest('button[data-action="fold"]');
  if (!b) return;
  const fold = b.closest('.cloud-discuss-fold');
  if (fold) toggleFold(fold);
}

module.exports = {
  init,
  open,
  show,
  hide,
  isVisible,
  isShowing,
  chatFor,
  hasKept,
  onChange,
  loadList,
};
