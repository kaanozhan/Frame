/**
 * cloudDiscussChatService — the Electron shell around the Discuss screen
 * (discuss-chat-screen).
 *
 * Holds no prompt, validation or rule (that is cloudDiscussChat.js and
 * cloudDiscussions.js). It owns `<userData>/cloud-discuss-chats/chats.json` —
 * which sessions of the session layer discussed which brief, the open one's
 * proposed record, what each recorded, and when each ended — and is the
 * session layer's host `discuss`:
 *
 *   renderer ─CLOUD_DISCUSS_*─▶ this ─▶ agentSessionsService (host 'discuss')
 *            ◀─EVENT/CHANGED─        ◀─ subscribe('discuss')
 *
 * The renderer addresses a discussion by folder and brief number only; the
 * session id never leaves main. The agent's `propose_record` calls are
 * answered here at once, and Record writes the stored summary — never what
 * the renderer sends — through cloudDiscussions.recordSummary, the lane's
 * write path, then pushes the existing CLOUD_BRIEF_DISCUSSION_RECORDED so
 * the board and the brief reload as for any record. Ended discussions stay
 * readable until the layer forgets their sessions.
 *
 * Nothing is written into the user's repo. The lane path
 * (cloudDiscussionsService, its staged command and bus) is untouched but for
 * `hasOpen`, which it asks before opening a lane: other AI tools still use it.
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { IPC } = require('../../shared/ipcChannels');
const fsSafe = require('../fsSafe');
const logger = require('../logger');
const aiToolManager = require('../aiToolManager');
const cloudProjectsService = require('./cloudProjectsService');
const cloudBriefsService = require('./cloudBriefsService');
const sessions = require('../agentSessionsService');
const discussions = require('./cloudDiscussions');
const core = require('./cloudDiscussChat');

const DIR_NAME = 'cloud-discuss-chats';
const STORE_FILE = 'chats.json';

/** Events after which a discussion's status or what it waits on may have changed: the board's dot follows them. */
const STATUS_EVENTS = new Set(['user', 'turn_end', 'stopped', 'resumed', 'question', 'permission', 'answer', 'error']);

let mainWindow = null;
let store = core.emptyStore();
let initialised = false;
// `${folderPath}\0${number}` of briefs whose session is starting, or whose record is being written.
const starting = new Set();
const recording = new Set();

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

/** The provider a screen record carries: the Claude tool's display name, as a Claude lane records it. */
function provider() {
  const tool = aiToolManager.getAvailableTools().claude;
  return (tool && tool.name) || 'Claude Code';
}

// ─── The store ────────────────────────────────────────────────

/** Read the store, dropping chats idle for 90 days and those whose session the layer no longer has. */
function load() {
  const { data, error } = fsSafe.readJsonWithRecovery(storeFile());
  if (error) logger.warn('cloudDiscussChat', `could not read ${storeFile()}`);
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
    logger.warn('cloudDiscussChat', `could not write the chats store: ${err.message}`);
  }
}

// ─── Pushes ───────────────────────────────────────────────────

function push(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function viewOf(folderPath, number) {
  return core.chatView(store, folderPath, number, { sessionOf: sessions.get, eventsOf: sessions.events });
}

/** What the board and the screen show of a brief's discussions, without their events. */
function stateOf(folderPath, number) {
  const view = core.chatView(store, folderPath, number, { sessionOf: sessions.get, eventsOf: () => [] });
  if (!view) return null;
  const bare = ({ events, ...rest }) => rest;
  return { ...view, current: bare(view.current), earlier: view.earlier.map(bare) };
}

function pushChanged(folderPath, number) {
  push(IPC.CLOUD_DISCUSS_CHANGED, {
    folderPath,
    number,
    summary: core.briefSummary(store, folderPath, number, sessions.get),
    state: stateOf(folderPath, number),
  });
}

// ─── The session's events ─────────────────────────────────────

/** The agent proposed a record: keep a valid one as the latest revision and show it; tell the agent what was wrong otherwise. */
function onProposal(sessionId, chat, event) {
  const received = core.receiveRecordProposal(event.input);
  if (!received.ok) {
    sessions.answerToolCall(sessionId, event.requestId, { error: received.message });
    return;
  }
  const { store: next, proposal } = core.setProposal(store, sessionId, received.summary, now());
  if (!proposal) {
    sessions.answerToolCall(sessionId, event.requestId, { error: core.messageFor('ended') });
    return;
  }
  store = next;
  save();
  pushChanged(chat.folderPath, chat.number);
  sessions.answerToolCall(sessionId, event.requestId, { result: core.proposalToolResult() });
}

/** Every event of a Discuss session: to the screen, then whatever Discuss does about it. */
function onSessionEvent(event) {
  const sessionId = event && event.sessionId;
  const chat = core.getChat(store, sessionId);
  if (!chat) return; // a session still starting (its first events are read from the log), or one forgotten
  push(IPC.CLOUD_DISCUSS_EVENT, { folderPath: chat.folderPath, number: chat.number, event });
  if (event.type === 'tool_call') {
    if (event.name === core.TOOL_NAME && !chat.endedAt) onProposal(sessionId, chat, event);
    else sessions.answerToolCall(sessionId, event.requestId, { error: `No tool ${event.name}.` });
    return;
  }
  if (STATUS_EVENTS.has(event.type)) pushChanged(chat.folderPath, chat.number);
}

// ─── The handlers ─────────────────────────────────────────────

function fail(reason, message) {
  return message ? { ok: false, reason, message } : { ok: false, reason };
}

/** A message to the open discussion's agent, resuming its session first when it stopped (a restart, an exit). */
async function sendTo(sessionId, text) {
  const session = sessions.get(sessionId);
  if (!session) return fail('noChat', core.messageFor('noChat'));
  if (!session.running) {
    const resumed = await sessions.resume(sessionId);
    if (!resumed.ok) return resumed;
  }
  return sessions.send(sessionId, text);
}

/** Tell the agent, as the user, what Record did — only when it is there and listening. */
function tellIfIdle(sessionId, text) {
  const session = sessions.get(sessionId);
  if (session && session.running && session.status === 'idle') sessions.send(sessionId, text);
}

/**
 * Open the brief's discussion, starting a session when none is open: the
 * folder connected, a role that may work, the brief an open proposal, and a
 * named comment (Re-discuss from one) still on it. A cloud-side refusal comes
 * back as a reason the renderer words (as a lane's start); a session that
 * cannot start comes back with the layer's own sentence.
 * → `{ ok: true, view }` or `{ ok: false, reason, message? }`.
 */
async function start(folderPath, number, options) {
  if (!Number.isInteger(number) || number < 1) return fail('other');
  if (!cloudProjectsService.connectedProject(folderPath)) return fail('notConnected');
  const forbidden = cloudProjectsService.refuseUnless('work');
  if (forbidden) return forbidden;
  if (core.chatFor(store, folderPath, number)) return { ok: true, view: viewOf(folderPath, number) };
  const commentId = typeof obj(options).commentId === 'string' ? options.commentId : '';
  const key = keyOf(folderPath, number);
  if (starting.has(key)) return fail('starting', core.messageFor('starting'));
  starting.add(key);
  try {
    const detail = await cloudBriefsService.get(folderPath, number);
    if (!detail.ok) return fail(detail.reason);
    if (detail.brief.kind !== 'proposal' || detail.brief.status === 'closed') return fail('notAnOpenProposal');
    if (commentId && !core.findComment(detail.brief, detail.events, detail.meId, commentId)) {
      return fail('noComment', core.messageFor('noComment'));
    }
    const started = await sessions.start({
      host: core.HOST,
      folder: folderPath,
      prompt: core.buildDiscussSessionPrompt({ brief: detail.brief, events: detail.events, meId: detail.meId, focusCommentId: commentId }),
      tools: [core.RECORD_TOOL],
      policy: core.DISCUSS_POLICY,
    });
    if (!started.ok) return fail(started.reason, started.message);
    // Recorded before any later event of the session is handled: those arrive as I/O callbacks.
    store = core.addChat(store, started.sessionId, { folderPath, number, title: detail.brief.title, openedOn: commentId || null, at: now() });
    save();
    pushChanged(folderPath, number);
    return { ok: true, view: viewOf(folderPath, number) };
  } catch (err) {
    logger.warn('cloudDiscussChat', `the discussion could not start: ${err.message}`);
    return fail('other');
  } finally {
    starting.delete(key);
  }
}

/** The brief's discussions as the screen draws them, none started. → `{ ok: true, view }` or `{ ok: false, reason: 'noChat' }`. */
function view(folderPath, number) {
  const v = viewOf(folderPath, number);
  return v ? { ok: true, view: v } : fail('noChat', core.messageFor('noChat'));
}

/** The user's next message to the open discussion. */
async function send(folderPath, number, text) {
  const entry = core.chatFor(store, folderPath, number);
  if (!entry) return fail('noChat', core.messageFor('noChat'));
  return sendTo(entry.sessionId, text);
}

/** The user's answer to a question (`answers`, or null to skip) or a permission (`allow`), on this brief's open session only. */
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
 * Record: write the open discussion's stored proposal, revision `rev`, on the
 * brief — once. The renderer sends no summary: what is written is main's
 * copy, validated again, after the brief is read again. Either way the agent
 * is told in the same conversation when it is listening, and the discussion
 * carries on. → `{ ok: true }` or `{ ok: false, reason, message }` (nothing written).
 */
async function record(folderPath, number, rev) {
  const forbidden = cloudProjectsService.refuseUnless('work');
  if (forbidden) return fail(forbidden.reason, core.recordMessage(forbidden.reason));
  const entry = core.chatFor(store, folderPath, number);
  const session = entry && sessions.get(entry.sessionId);
  const refusal = core.recordRefusal({ chat: entry && entry.chat, rev, sessionStatus: session && session.status });
  if (refusal) return fail(refusal, core.recordMessage(refusal));
  const key = keyOf(folderPath, number);
  if (recording.has(key)) return fail('recording', core.recordMessage('recording'));
  recording.add(key);
  let result;
  try {
    result = await discussions.recordSummary(
      { folderPath, number, summary: entry.chat.proposal.summary, provider: provider() },
      { connectedProject: cloudProjectsService.connectedProject, call: workCall },
    );
  } catch (err) {
    logger.warn('cloudDiscussChat', `recording failed: ${err.message}`);
    result = { ok: false, reason: 'other' };
  } finally {
    recording.delete(key);
  }
  const { sessionId } = entry;
  if (!result.ok) {
    const message = core.recordMessage(result.reason, result);
    tellIfIdle(sessionId, core.refusedMessage(message));
    return fail(result.reason, message);
  }
  store = core.markRecorded(store, sessionId, { rev, at: now() });
  save();
  push(IPC.CLOUD_BRIEF_DISCUSSION_RECORDED, { folderPath, number });
  pushChanged(folderPath, number);
  tellIfIdle(sessionId, core.recordedMessage(number));
  return { ok: true };
}

/** Bring a comment of the brief into the open discussion, as the user's message with the comment fenced as data. */
async function ask(folderPath, number, commentId) {
  const entry = core.chatFor(store, folderPath, number);
  if (!entry) return fail('noChat', core.messageFor('noChat'));
  const detail = await cloudBriefsService.get(folderPath, number);
  if (!detail.ok) return fail(detail.reason, core.messageFor(detail.reason));
  const comment = core.findComment(detail.brief, detail.events, detail.meId, commentId);
  if (!comment) return fail('noComment', core.messageFor('noComment'));
  return sendTo(entry.sessionId, core.commentMessage(comment));
}

/** End the open discussion: the session stops and the conversation stays to read. Also after Move to Work and before Shape. */
async function end(folderPath, number) {
  const entry = core.chatFor(store, folderPath, number);
  if (!entry) return { ok: true };
  store = core.endChat(store, entry.sessionId, now());
  save();
  pushChanged(folderPath, number);
  await sessions.stop(entry.sessionId);
  return { ok: true };
}

/** The folder's briefs with discussions, as the board sees them. */
function list(folderPath) {
  return core.summariesOf(store, folderPath, sessions.get);
}

/** Whether the brief has an open discussion on the screen: the lane path refuses to open beside it. */
function hasOpen(folderPath, number) {
  return Boolean(core.chatFor(store, folderPath, number));
}

function init(window) {
  mainWindow = window;
  if (initialised) return; // a re-created window keeps the subscription
  initialised = true;
  load();
  sessions.subscribe(core.HOST, onSessionEvent);
}

function setupIPC(ipcMain) {
  ipcMain.handle(IPC.CLOUD_DISCUSS_START, (event, folderPath, number, options) => start(folderPath, number, options));
  ipcMain.handle(IPC.CLOUD_DISCUSS_VIEW, (event, folderPath, number) => view(folderPath, number));
  ipcMain.handle(IPC.CLOUD_DISCUSS_SEND, (event, folderPath, number, text) => send(folderPath, number, text));
  ipcMain.handle(IPC.CLOUD_DISCUSS_ANSWER, (event, folderPath, number, given) => answer(folderPath, number, given));
  ipcMain.handle(IPC.CLOUD_DISCUSS_RECORD, (event, folderPath, number, rev) => record(folderPath, number, rev));
  ipcMain.handle(IPC.CLOUD_DISCUSS_ASK, (event, folderPath, number, commentId) => ask(folderPath, number, commentId));
  ipcMain.handle(IPC.CLOUD_DISCUSS_END, (event, folderPath, number) => end(folderPath, number));
  ipcMain.handle(IPC.CLOUD_DISCUSS_LIST, (event, folderPath) => list(folderPath));
}

module.exports = {
  init,
  setupIPC,
  start,
  view,
  send,
  answer,
  record,
  ask,
  end,
  list,
  hasOpen,
};
