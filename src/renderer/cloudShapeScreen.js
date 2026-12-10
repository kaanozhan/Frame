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
 *   open({ number, title, start }) — show the brief's chat; `start` asks main
 *   to start one (it returns the open one when there is).
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const state = require('./state');
const copy = require('./cloudBriefsCopy');
const { createChatView } = require('./chat/chatView');

let panelElement = null;
let titleElement = null;
let briefTitleElement = null;
let statusElement = null;
let actionsElement = null;
let chatElement = null;
let proposalElement = null;

let visible = false;
// The chat on screen: { folderPath, number, title, start }.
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

  const back = document.getElementById('cloud-shape-back');
  if (back) back.addEventListener('click', backToBrief);
  actionsElement.addEventListener('click', onActionClick);
  chatElement.addEventListener('click', onChatClick);

  ipcRenderer.on(IPC.CLOUD_SHAPE_EVENT, (event, payload) => onEvent(payload));
  ipcRenderer.on(IPC.CLOUD_SHAPE_CHANGED, (event, payload) => onChanged(payload));
  // Another folder opened: this chat belongs to the one before.
  state.onProjectChange(onProjectChange);
}

function isOn(folderPath, number) {
  return Boolean(target) && target.folderPath === folderPath && target.number === number;
}

// ─── Opening and closing ──────────────────────────────────────

/** Show brief `number`'s chat; `start` asks main to start one when it has none. */
function open({ number, title, start = false } = {}) {
  const folderPath = state.getProjectPath();
  if (!folderPath || !Number.isInteger(number) || number < 1) return;
  const same = isOn(folderPath, number);
  target = { folderPath, number, title: title || (same ? target.title : ''), start };
  const ui = require('./terminal').getMultiTerminalUI();
  if (visible) {
    if (ui) ui.showPanel('cloudShape');
    if (!same || phase !== 'open') load();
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

/** Back to the brief in Briefs: its detail, with Shape, Go to shaping or Start Work. */
function backToBrief() {
  if (!target) return;
  require('./cloudBriefsPanel').openBrief(target.number);
}

function onProjectChange() {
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
    onState: () => renderStatus(),
    placeholder: copy.SHAPE_CHAT_PLACEHOLDER,
    emptyText: copy.SHAPE_CHAT_EMPTY,
  });
  chat.setEvents([...(Array.isArray(events) ? events : []), ...early]);
  early = [];
  renderStatus();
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

/** A chat's status, proposal or end changed in main. */
function onChanged(payload) {
  const { folderPath, number, summary, state: next } = payload || {};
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
  view = { ...view, ...next };
  render();
}

// ─── Drawing ──────────────────────────────────────────────────

function render() {
  if (!panelElement || !target) return;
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
  if (phase !== 'open') return;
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
  if (phase === 'failed' || phase === 'ended') box.append(actionButton('back', copy.BACK_TO_BRIEF_LABEL, 'cloud-briefs-web-btn'));
  chatElement.replaceChildren(box);
}

/** The proposal column (shape-chat-screen T07 draws the parts). */
function renderProposal() {
  proposalElement.replaceChildren();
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
  if (b.dataset.action === 'back') backToBrief();
}

module.exports = {
  init,
  open,
  show,
  hide,
  isVisible,
};
