/**
 * cloudShapeChatService — the Electron shell around the Shape screen
 * (shape-chat-screen).
 *
 * Holds no prompt, validation or rule (that is cloudShapeChat.js and
 * cloudShape.js). It owns `<userData>/cloud-shapes/chats.json` — which
 * session of the session layer shapes which brief, its latest proposal, and
 * whether the brief was shaped — and is the session layer's host `shape`:
 *
 *   renderer ─CLOUD_SHAPE_*─▶ this ─▶ agentSessionsService (host 'shape')
 *            ◀─EVENT/CHANGED─      ◀─ subscribe('shape')
 *
 * The renderer addresses a chat by folder and brief number only; the session
 * id never leaves main. The agent's `propose_parts` calls are answered here at
 * once, and Approve writes the stored proposal — never what the renderer
 * sends — through cloudShape.shapeParts, the lane's write path, then pushes
 * the existing CLOUD_BRIEF_SHAPED so the board reloads as for any shape.
 *
 * Nothing is written into the user's repo. The lane path (cloudShapeService,
 * its staged command and bus) is untouched: other AI tools still use it.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { IPC } = require('../../shared/ipcChannels');
const fsSafe = require('../fsSafe');
const logger = require('../logger');
const cloudProjectsService = require('./cloudProjectsService');
const cloudBriefsService = require('./cloudBriefsService');
const sessions = require('../agentSessionsService');
const shape = require('./cloudShape');
const core = require('./cloudShapeChat');

const DIR_NAME = 'cloud-shapes';
const STORE_FILE = 'chats.json';

/** Events after which a chat's status or what it waits on may have changed: the board's dot follows them. */
const STATUS_EVENTS = new Set(['user', 'turn_end', 'stopped', 'resumed', 'question', 'permission', 'answer', 'error']);

let mainWindow = null;
let store = core.emptyStore();
let initialised = false;
// `${folderPath}\0${number}` of briefs whose session is starting, or whose shape is being written.
const starting = new Set();
const approving = new Set();

function storeFile() {
  return path.join(app.getPath('userData'), DIR_NAME, STORE_FILE);
}

function now() {
  return new Date().toISOString();
}

function keyOf(folderPath, number) {
  return `${folderPath}\0${number}`;
}

function obj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// ─── The store ────────────────────────────────────────────────

/** Read the store, dropping chats idle for 90 days and those whose session the layer no longer has. */
function load() {
  const { data, error } = fsSafe.readJsonWithRecovery(storeFile());
  if (error) logger.warn('cloudShapeChat', `could not read ${storeFile()}`);
  const known = sessions.list(core.HOST).map((s) => s.sessionId);
  store = core.pruneChats(data || core.emptyStore(), known);
  const before = data && data.chats ? Object.keys(data.chats).length : 0;
  if (before !== Object.keys(store.chats).length) save();
}

function save() {
  try {
    fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
    fsSafe.writeFileAtomic(storeFile(), JSON.stringify(store, null, 2));
  } catch (err) {
    logger.warn('cloudShapeChat', `could not write the chats store: ${err.message}`);
  }
}

// ─── Pushes ───────────────────────────────────────────────────

function push(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

/** What the screen and the board show of a chat, without its events. */
function stateOf(sessionId, chat) {
  const session = sessions.get(sessionId);
  const { events, ...state } = core.chatView(chat, session, []);
  return { summary: core.chatSummary(chat, session), state };
}

function pushChanged(sessionId) {
  const chat = core.getChat(store, sessionId);
  if (!chat) return;
  push(IPC.CLOUD_SHAPE_CHANGED, { folderPath: chat.folderPath, number: chat.number, ...stateOf(sessionId, chat) });
}

function pushGone(folderPath, number) {
  push(IPC.CLOUD_SHAPE_CHANGED, { folderPath, number, summary: null, state: null });
}

// ─── The session's events ─────────────────────────────────────

/** The agent proposed: keep a valid set as the latest revision and show it; tell the agent what was wrong otherwise. */
function onProposal(sessionId, chat, event) {
  const received = core.receiveProposal(event.input);
  if (!received.ok) {
    sessions.answerToolCall(sessionId, event.requestId, { error: received.message });
    return;
  }
  if (chat.shaped) {
    sessions.answerToolCall(sessionId, event.requestId, { error: core.messageFor('alreadyShaped') });
    return;
  }
  const { store: next, proposal } = core.setProposal(store, sessionId, received.parts, now());
  store = next;
  save();
  pushChanged(sessionId);
  sessions.answerToolCall(sessionId, event.requestId, { result: core.proposalToolResult(proposal.parts.length) });
}

/** Every event of a Shape session: to the screen, then whatever Shape does about it. */
function onSessionEvent(event) {
  const sessionId = event && event.sessionId;
  const chat = core.getChat(store, sessionId);
  if (!chat) return; // a session still starting (its first events are read from the log), or one ended
  push(IPC.CLOUD_SHAPE_EVENT, { folderPath: chat.folderPath, number: chat.number, event });
  if (event.type === 'tool_call') {
    if (event.name === core.TOOL_NAME) onProposal(sessionId, chat, event);
    else sessions.answerToolCall(sessionId, event.requestId, { error: `No tool ${event.name}.` });
    return;
  }
  if (event.type === 'turn_end' && chat.closeAfterTurn) {
    // The agent has said its last words on a shaped brief: end the process.
    store = core.setCloseAfterTurn(store, sessionId, false, now());
    save();
    sessions.stop(sessionId);
  }
  if (STATUS_EVENTS.has(event.type)) pushChanged(sessionId);
}

// ─── The handlers ─────────────────────────────────────────────

function fail(reason, message) {
  return message ? { ok: false, reason, message } : { ok: false, reason };
}

function viewOf({ sessionId, chat }) {
  return core.chatView(chat, sessions.get(sessionId), sessions.events(sessionId));
}

/**
 * Open the brief's chat, starting its session when it has none: the folder
 * connected, a role that may work, the brief open unshaped work. A cloud-side
 * refusal comes back as a reason the renderer words (as a lane's start); a
 * session that cannot start comes back with the layer's own sentence.
 * → `{ ok: true, view }` or `{ ok: false, reason, message? }`.
 */
async function start(folderPath, number) {
  if (!Number.isInteger(number) || number < 1) return fail('other');
  if (!cloudProjectsService.connectedProject(folderPath)) return fail('notConnected');
  const forbidden = cloudProjectsService.refuseUnless('work');
  if (forbidden) return forbidden;
  const open = core.chatFor(store, folderPath, number);
  if (open && !open.chat.shaped) return { ok: true, view: viewOf(open) };
  const key = keyOf(folderPath, number);
  if (starting.has(key)) return fail('starting', core.messageFor('starting'));
  starting.add(key);
  try {
    const detail = await cloudBriefsService.get(folderPath, number);
    if (!detail.ok) return fail(detail.reason);
    if (!shape.isShapeable(detail.brief)) return fail('notShapeable');
    const started = await sessions.start({
      host: core.HOST,
      folder: folderPath,
      prompt: core.buildShapeSessionPrompt({ brief: detail.brief, events: detail.events, meId: detail.meId }),
      tools: [core.PROPOSE_TOOL],
      policy: core.SHAPE_POLICY,
    });
    if (!started.ok) return fail(started.reason, started.message);
    // Recorded before any later event of the session is handled: those arrive as I/O callbacks.
    if (open) store = core.removeChat(store, open.sessionId);
    store = core.addChat(store, started.sessionId, { folderPath, number, title: detail.brief.title, at: now() });
    save();
    pushChanged(started.sessionId);
    return { ok: true, view: viewOf({ sessionId: started.sessionId, chat: core.getChat(store, started.sessionId) }) };
  } catch (err) {
    logger.warn('cloudShapeChat', `shaping could not start: ${err.message}`);
    return fail('other');
  } finally {
    starting.delete(key);
  }
}

/** The brief's chat as the screen draws it. → `{ ok: true, view }` or `{ ok: false, reason: 'noChat' }`. */
function view(folderPath, number) {
  const entry = core.chatFor(store, folderPath, number);
  return entry ? { ok: true, view: viewOf(entry) } : fail('noChat', core.messageFor('noChat'));
}

/** The user's next message. A stopped session (a restart, an exit) is resumed first, in the same conversation. */
async function send(folderPath, number, text) {
  const entry = core.chatFor(store, folderPath, number);
  const session = entry && sessions.get(entry.sessionId);
  if (!session) return fail('noChat', core.messageFor('noChat'));
  if (!session.running) {
    const resumed = await sessions.resume(entry.sessionId);
    if (!resumed.ok) return resumed;
  }
  return sessions.send(entry.sessionId, text);
}

/** The user's answer to a question (`answers`, or null to skip) or a permission (`allow`), on this brief's session only. */
function answer(folderPath, number, given) {
  const entry = core.chatFor(store, folderPath, number);
  if (!entry) return fail('noChat', core.messageFor('noChat'));
  const a = obj(given);
  if (typeof a.requestId !== 'string' || !a.requestId) return fail('badRequest', 'The answer named no request.');
  if (a.kind === 'question') return sessions.answerQuestion(entry.sessionId, a.requestId, a.answers === undefined ? null : a.answers);
  if (a.kind === 'permission') return sessions.answerPermission(entry.sessionId, a.requestId, { allow: a.allow === true });
  return fail('badRequest', 'The answer named no kind.');
}

/** `call`, refused locally without `work`, as the lane's write is. */
function workCall(fn) {
  return cloudProjectsService.refuseUnless('work') || cloudProjectsService.call(fn);
}

/**
 * Approve: write the chat's stored proposal, revision `rev`, as the brief's
 * shape — once. The renderer sends no part: what is written is main's copy,
 * validated again, after the brief is read again. On success the agent is
 * told in the same conversation and its session ends after that turn.
 * → `{ ok: true, count }` or `{ ok: false, reason, message }` (nothing written).
 */
async function approve(folderPath, number, rev) {
  const forbidden = cloudProjectsService.refuseUnless('work');
  if (forbidden) return fail(forbidden.reason, core.messageFor(forbidden.reason));
  const entry = core.chatFor(store, folderPath, number);
  const session = entry && sessions.get(entry.sessionId);
  const refusal = core.approveRefusal({ chat: entry && entry.chat, rev, sessionStatus: session && session.status });
  if (refusal) return fail(refusal, core.messageFor(refusal));
  const key = keyOf(folderPath, number);
  if (approving.has(key)) return fail('approving', core.messageFor('approving'));
  approving.add(key);
  let result;
  try {
    result = await shape.shapeParts(
      { folderPath, number, parts: entry.chat.proposal.parts },
      { connectedProject: cloudProjectsService.connectedProject, call: workCall },
    );
  } catch (err) {
    logger.warn('cloudShapeChat', `shaping failed: ${err.message}`);
    result = { ok: false, reason: 'other' };
  } finally {
    approving.delete(key);
  }
  if (!result.ok) return fail(result.reason, core.messageFor(result.reason, result));

  const { sessionId } = entry;
  store = core.markShaped(store, sessionId, { at: now(), count: result.count });
  const after = sessions.get(sessionId);
  if (after && after.running && after.status === 'idle') {
    store = core.setCloseAfterTurn(store, sessionId, true, now());
    const told = sessions.send(sessionId, core.approvedMessage(number, result.count));
    if (!told.ok) store = core.setCloseAfterTurn(store, sessionId, false, now());
  }
  save();
  push(IPC.CLOUD_BRIEF_SHAPED, { folderPath, number, count: result.count });
  pushChanged(sessionId);
  return { ok: true, count: result.count };
}

/** End shaping: the session stops and the chat is forgotten, so the brief can be shaped afresh. */
async function end(folderPath, number) {
  const entry = core.chatFor(store, folderPath, number);
  if (!entry) return { ok: true };
  store = core.removeChat(store, entry.sessionId);
  save();
  pushGone(folderPath, number);
  await sessions.stop(entry.sessionId);
  return { ok: true };
}

/** The folder's chats as the board sees them. */
function list(folderPath) {
  return core.chatsOf(store, folderPath).map(({ sessionId, chat }) => stateOf(sessionId, chat).summary);
}

function init(window) {
  mainWindow = window;
  if (initialised) return; // a re-created window keeps the subscription
  initialised = true;
  load();
  sessions.subscribe(core.HOST, onSessionEvent);
}

function setupIPC(ipcMain) {
  ipcMain.handle(IPC.CLOUD_SHAPE_START, (event, folderPath, number) => start(folderPath, number));
  ipcMain.handle(IPC.CLOUD_SHAPE_VIEW, (event, folderPath, number) => view(folderPath, number));
  ipcMain.handle(IPC.CLOUD_SHAPE_SEND, (event, folderPath, number, text) => send(folderPath, number, text));
  ipcMain.handle(IPC.CLOUD_SHAPE_ANSWER, (event, folderPath, number, given) => answer(folderPath, number, given));
  ipcMain.handle(IPC.CLOUD_SHAPE_APPROVE, (event, folderPath, number, rev) => approve(folderPath, number, rev));
  ipcMain.handle(IPC.CLOUD_SHAPE_END, (event, folderPath, number) => end(folderPath, number));
  ipcMain.handle(IPC.CLOUD_SHAPE_LIST, (event, folderPath) => list(folderPath));
}

module.exports = {
  init,
  setupIPC,
  start,
  view,
  send,
  answer,
  approve,
  end,
  list,
};
