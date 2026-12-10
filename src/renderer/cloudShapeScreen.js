/**
 * cloudShapeScreen — the Shape screen (shape-chat-screen spec).
 *
 * Shape on a work brief, with Claude Code as the AI tool, opens this page of
 * the Briefs view instead of a terminal lane: a chat with the shaping agent
 * (chat/chatView.js) beside the parts it proposes. Main runs the agent on the
 * session layer and keeps the proposal (cloudShapeChatService.js); this
 * module only shows them and carries the user's words and answers back. It
 * names a chat by folder and brief number; the session id stays in main.
 *
 * A center panel of PANEL_REGISTRY (`cloudShape`): show() and hide() are the
 * host's contract, and dropping `.visible` routes the host back to the
 * terminals. The sidebar's Briefs row stays lit while it shows.
 *
 *   open({ number, title, start, from }) — show the brief's chat; `start` asks
 *   main to start one (it returns the open one when there is); `from` is where
 *   the user came from ('board' or 'brief'), where Back returns.
 *
 * It also keeps the open folder's chats, as main reports them, for the
 * Briefs board: `chatFor(number)`, `onChange(fn)`, `isShowing(folderPath,
 * number)`, `loadList()`.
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
let chatElement = null;
let proposalElement = null;

let visible = false;
// The chat on screen: { folderPath, number, title, start, from }.
let target = null;
// 'starting' | 'loading' | 'failed' | 'ended' | 'open'
let phase = 'loading';
let failure = '';
// Main's view of the open chat: { number, title, status, lastError, proposal, shaped }.
let view = null;
let chat = null;
// Events pushed before the chat view is mounted (a push can beat the start's answer).
let early = [];
let confirmingEnd = false;
let loadSeq = 0;
// Approve: in flight, and the last refusal's sentence (cleared by a new proposal).
let approving = false;
let approveError = '';
// What the parts list was last drawn for, so a status change keeps open definitions open.
let drawnProposal = null;

// The open folder's chats: number → { number, status, needsYou, hasProposal, shaped }.
let chats = new Map();
let listPath = null;
let listSeq = 0;
const listeners = new Set();

function init() {
  panelElement = document.getElementById('cloud-shape-panel');
  if (!panelElement) {
    console.error('cloudShapeScreen: #cloud-shape-panel not found — the Shape screen will not open');
    return;
  }
  titleElement = document.getElementById('cloud-shape-title');
  briefTitleElement = document.getElementById('cloud-shape-brief-title');
  statusElement = document.getElementById('cloud-shape-status');
  actionsElement = document.getElementById('cloud-shape-actions');
  chatElement = document.getElementById('cloud-shape-chat');
  proposalElement = document.getElementById('cloud-shape-proposal');

  backElement = document.getElementById('cloud-shape-back');
  if (backElement) backElement.addEventListener('click', goBack);
  actionsElement.addEventListener('click', onActionClick);
  chatElement.addEventListener('click', onChatClick);

  ipcRenderer.on(IPC.CLOUD_SHAPE_EVENT, (event, payload) => onEvent(payload));
  ipcRenderer.on(IPC.CLOUD_SHAPE_CHANGED, (event, payload) => onChanged(payload));
  proposalElement.addEventListener('click', onProposalClick);
  // Another folder opened: this chat belongs to the one before, and the list is the new folder's.
  state.onProjectChange(onProjectChange);
  loadList();
}

function isOn(folderPath, number) {
  return Boolean(target) && target.folderPath === folderPath && target.number === number;
}

// ─── Opening and closing ──────────────────────────────────────

/**
 * Show brief `number`'s chat; `start` asks main to start one when it has
 * none. `from` ('board' or 'brief') is the page Back returns to.
 */
function open({ number, title, start = false, from = 'brief' } = {}) {
  const folderPath = state.getProjectPath();
  if (!folderPath || !Number.isInteger(number) || number < 1) return;
  const same = isOn(folderPath, number);
  target = { folderPath, number, title: title || (same ? target.title : ''), start, from: from === 'board' ? 'board' : 'brief' };
  const ui = require('./terminal').getMultiTerminalUI();
  if (visible) {
    if (ui) ui.showPanel('cloudShape');
    if (!same || phase !== 'open') load();
    else render(); // the same chat, perhaps reached from elsewhere: Back's label follows
    return;
  }
  if (ui) ui.showPanel('cloudShape');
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
  unmountChat();
}

function isVisible() {
  return visible;
}

/** The brief's detail in Briefs, with Shape, Go to shaping or Start Work. */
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
  const { folderPath, number, start } = target;
  unmountChat();
  view = null;
  confirmingEnd = false;
  approving = false;
  approveError = '';
  drawnProposal = null;
  phase = start ? 'starting' : 'loading';
  render();
  let result;
  try {
    result = await ipcRenderer.invoke(start ? IPC.CLOUD_SHAPE_START : IPC.CLOUD_SHAPE_VIEW, folderPath, number);
  } catch (err) {
    console.error('cloudShapeScreen: could not open the chat', err);
    result = { ok: false, reason: 'other' };
  }
  if (seq !== loadSeq || !isOn(folderPath, number)) return;
  if (!result || !result.ok) {
    if (!start && result && result.reason === 'noChat') {
      phase = 'ended';
    } else {
      phase = 'failed';
      failure = copy.shapeStartError(result);
    }
    early = [];
    render();
    return;
  }
  target.start = false; // the chat exists now: showing it again only views it
  view = result.view;
  if (view.title) target.title = view.title;
  phase = 'open';
  render();
  mountChat(result.view.events);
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
    console.error(`cloudShapeScreen: ${channel} failed`, err);
    return { ok: false, message: 'Frame could not reach the session. Try again.' };
  });
}

function mountChat(events) {
  chatElement.replaceChildren();
  chat = createChatView(chatElement, {
    send: (text) => invoke(IPC.CLOUD_SHAPE_SEND, text),
    answerQuestion: (requestId, answers) => invoke(IPC.CLOUD_SHAPE_ANSWER, { requestId, kind: 'question', answers }),
    answerPermission: (requestId, allow) => invoke(IPC.CLOUD_SHAPE_ANSWER, { requestId, kind: 'permission', allow }),
    toolLabel: (item) => (item.hostTool && item.name === 'propose_parts' ? copy.proposeToolLabel(item.input) : null),
    onState: () => {
      renderStatus();
      renderApprove();
    },
    placeholder: copy.SHAPE_CHAT_PLACEHOLDER,
    emptyText: copy.SHAPE_CHAT_EMPTY,
  });
  chat.setEvents([...(Array.isArray(events) ? events : []), ...early]);
  early = [];
  if (view && view.shaped) chat.setLocked(copy.SHAPED_CHAT_LOCKED);
  renderStatus();
  renderApprove();
  chat.focus();
}

function unmountChat() {
  if (chat) chat.destroy();
  chat = null;
}

/** One event of a Shape session: to the chat when it is this one. */
function onEvent(payload) {
  const { folderPath, number, event } = payload || {};
  if (!isOn(folderPath, number) || !visible) return;
  if (chat) chat.addEvent(event);
  else early.push(event);
}

/** A chat's status, proposal or end changed in main: the folder's list, then the screen when it is this chat. */
function onChanged(payload) {
  const { folderPath, number, summary, state: next } = payload || {};
  if (folderPath && folderPath === listPath && Number.isInteger(number)) {
    if (summary) chats.set(number, summary);
    else chats.delete(number);
    emit(number);
  }
  if (!isOn(folderPath, number) || !visible) return;
  if (!summary) {
    // Ended (here or elsewhere): nothing is left to show.
    unmountChat();
    view = null;
    phase = 'ended';
    render();
    return;
  }
  if (phase !== 'open' || !view || !next) return;
  const wasShaped = Boolean(view.shaped);
  view = { ...view, ...next };
  if (!wasShaped && view.shaped && chat) chat.setLocked(copy.SHAPED_CHAT_LOCKED);
  render();
}

// ─── Drawing ──────────────────────────────────────────────────

function render() {
  if (!panelElement || !target) return;
  const back = copy.shapeBackLabel(target.from);
  if (backElement) {
    const label = backElement.querySelector('span');
    if (label) label.textContent = back.text;
    backElement.title = back.title;
    backElement.setAttribute('aria-label', back.title);
  }
  titleElement.textContent = copy.shapeScreenHeading(target.number);
  briefTitleElement.textContent = target.title || '';
  briefTitleElement.title = target.title || '';
  renderStatus();
  renderActions();
  if (phase !== 'open') renderChatState();
  renderProposal();
}

function renderStatus() {
  if (!statusElement) return;
  const live = chat ? chat.state() : { status: view && view.status, working: false, live: [] };
  const { text, tone } = copy.shapeScreenStatus({
    phase,
    status: live.status || (view && view.status),
    working: live.working,
    live: live.live.length,
    shaped: Boolean(view && view.shaped),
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
  // A shaped brief's session closes itself after the agent's last turn (D9): nothing to end.
  if (phase !== 'open' || (view && view.shaped)) return;
  if (confirmingEnd) {
    const line = document.createElement('span');
    line.className = 'cloud-shape-confirm';
    line.textContent = copy.END_SHAPING_CONFIRM;
    actionsElement.append(line, actionButton('end-yes', copy.END_SHAPING_YES, 'cloud-shape-danger-btn'), actionButton('end-no', copy.CANCEL_LABEL, 'cloud-briefs-web-btn'));
    return;
  }
  actionsElement.append(actionButton('end', copy.END_SHAPING_LABEL, 'cloud-briefs-web-btn'));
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

/** Everything the chat column shows before a chat is mounted: starting, loading, a failure, an end. */
function renderChatState() {
  const box = document.createElement('div');
  box.className = 'cloud-shape-state';
  const line = document.createElement('p');
  if (phase === 'starting') line.textContent = copy.SHAPE_STARTING;
  else if (phase === 'loading') line.textContent = copy.SHAPE_LOADING;
  else if (phase === 'failed') line.textContent = failure;
  else line.textContent = copy.SHAPE_CHAT_ENDED;
  box.append(line);
  if (phase === 'starting' || phase === 'loading') box.classList.add('cloud-shape-state-busy');
  if (phase === 'failed') {
    box.classList.add('cloud-shape-state-failed');
    box.append(actionButton('retry', copy.TRY_AGAIN_LABEL, 'cloud-briefs-primary-btn'));
  }
  if (phase === 'failed' || phase === 'ended') box.append(actionButton('back', copy.shapeBackLabel(target.from).title, 'cloud-briefs-web-btn'));
  chatElement.replaceChildren(box);
}

/**
 * The proposal column: a placeholder until the agent proposes, then the
 * parts (read-only: changes are asked for in the chat) with Approve, then
 * the shaped banner. Redrawn only when the proposal or the shape changes;
 * Approve's row follows the agent's status on its own.
 */
function renderProposal() {
  if (phase !== 'open' || !view) {
    drawnProposal = null;
    proposalElement.replaceChildren();
    return;
  }
  const p = view.proposal;
  const key = `${p ? p.rev : 0}:${view.shaped ? view.shaped.count : ''}`;
  if (key === drawnProposal) {
    renderApprove();
    return;
  }
  if (drawnProposal !== null && !drawnProposal.startsWith(`${p ? p.rev : 0}:`)) approveError = '';
  drawnProposal = key;
  const banner = view.shaped ? `
    <div class="cloud-shape-shaped" role="status">
      <p>${escapeHtml(copy.shapedBanner(target.number, view.shaped.count))}</p>
      <button type="button" class="cloud-briefs-primary-btn" data-action="open-brief" tabindex="-1">${escapeHtml(copy.OPEN_BRIEF_LABEL)}</button>
    </div>` : '';
  if (!p) {
    proposalElement.innerHTML = `${banner}<div class="cloud-shape-proposal-empty">${escapeHtml(copy.PROPOSAL_EMPTY)}</div>`;
    return;
  }
  proposalElement.innerHTML = `${banner}
    <div class="cloud-shape-proposal-head">${escapeHtml(copy.proposalHeading(p.parts.length))}</div>
    <ol class="cloud-shape-parts">${p.parts.map((part, i) => `
      <li class="cloud-shape-part">
        <div class="cloud-shape-part-head">
          <span class="cloud-shape-part-index">${i + 1}</span>
          <span class="cloud-shape-part-title">${escapeHtml(part.title)}</span>
        </div>
        <div class="cloud-shape-part-meta">
          <span class="cloud-briefs-chip">${escapeHtml(part.shape)}</span>
          <span class="cloud-briefs-chip">${escapeHtml(part.type)}</span>
          ${part.key ? `<span class="cloud-shape-part-key">${escapeHtml(part.key)}</span>` : ''}
        </div>
        ${part.definition ? `<details class="cloud-briefs-part-definition">
          <summary>${escapeHtml(copy.PART_DEFINITION_LABEL)}</summary>
          <p class="cloud-briefs-text">${escapeHtml(part.definition)}</p>
        </details>` : ''}
      </li>`).join('')}
    </ol>
    ${view.shaped ? '' : '<div class="cloud-shape-approve"></div>'}`;
  renderApprove();
}

/** Approve and the line under it: what it does, why it waits, or why it was refused. */
function renderApprove() {
  const row = proposalElement && proposalElement.querySelector('.cloud-shape-approve');
  if (!row || !view || !view.proposal || view.shaped) return;
  const working = (chat ? chat.state().status : view.status) === 'working';
  const disabled = approving || working;
  const line = approveError || (working ? copy.APPROVE_WAIT_WORKING : copy.approveHint(target.number, view.proposal.parts.length));
  row.innerHTML = `
    <button type="button" class="cloud-briefs-primary-btn cloud-shape-approve-btn" data-action="approve" tabindex="-1"${disabled ? ' disabled' : ''}>${escapeHtml(approving ? copy.APPROVING_LABEL : copy.APPROVE_LABEL)}</button>
    <p class="cloud-shape-approve-line${approveError ? ' cloud-shape-approve-error' : ''}">${escapeHtml(line)}</p>`;
}

/** Approve: main writes its own copy of revision `rev`, once; the screen sends no part. */
async function approve() {
  if (approving || !view || !view.proposal || view.shaped) return;
  const { folderPath, number } = target;
  const rev = view.proposal.rev;
  approving = true;
  approveError = '';
  renderApprove();
  let result;
  try {
    result = await ipcRenderer.invoke(IPC.CLOUD_SHAPE_APPROVE, folderPath, number, rev);
  } catch (err) {
    console.error('cloudShapeScreen: approve failed', err);
    result = { ok: false, message: copy.shapeErrorMessage('other') };
  }
  approving = false;
  if (!isOn(folderPath, number) || !view) return;
  if (result && result.ok) {
    // The CHANGED push carries the same; drawing now does not wait for it.
    view = { ...view, shaped: { count: result.count } };
    if (chat) chat.setLocked(copy.SHAPED_CHAT_LOCKED);
    render();
    return;
  }
  approveError = (result && result.message) || copy.shapeErrorMessage(result && result.reason);
  renderApprove();
}

function onProposalClick(e) {
  const b = e.target.closest('button[data-action]');
  if (!b || !target) return;
  if (b.dataset.action === 'approve') approve();
  if (b.dataset.action === 'open-brief') backToBrief();
}

// ─── The open folder's chats, for the Briefs board ───────────

function emit(number) {
  for (const fn of listeners) {
    try { fn(number); } catch (err) { console.error('cloudShapeScreen: a listener threw', err); }
  }
}

/** Read the open folder's chats from main; listeners hear `null` (any brief). */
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
    list = await ipcRenderer.invoke(IPC.CLOUD_SHAPE_LIST, path);
  } catch (err) {
    console.error('cloudShapeScreen: could not list the chats', err);
    list = [];
  }
  if (seq !== listSeq) return;
  chats = new Map((Array.isArray(list) ? list : []).filter((c) => c && Number.isInteger(c.number)).map((c) => [c.number, c]));
  emit(null);
}

/** The open folder's chat for brief `number`, as main reported it, or null. */
function chatFor(number) {
  return chats.get(number) || null;
}

/** Call `fn(number)` when a chat of the open folder changes (`null`: the whole list). → unsubscribe. */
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
    const { number } = target;
    await invoke(IPC.CLOUD_SHAPE_END);
    confirmingEnd = false;
    // The chat is gone; its brief shows Shape again.
    if (target && target.number === number) require('./cloudBriefsPanel').openBrief(number);
  }
}

function onChatClick(e) {
  const b = e.target.closest('.cloud-shape-state button[data-action]');
  if (!b) return;
  if (b.dataset.action === 'retry') retry();
  if (b.dataset.action === 'back') goBack();
}

module.exports = {
  init,
  open,
  show,
  hide,
  isVisible,
  isShowing,
  chatFor,
  onChange,
  loadList,
};
