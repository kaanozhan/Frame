/**
 * chiefChat — the pure core of the Chief's conversation (chief-chat-screen T03).
 *
 * No I/O and no clocks: the conversation host (src/main/chiefChatHost.js)
 * runs on the desktop and on a Frame Server with the same decisions from
 * here — which id a project's Chief has, what happens to messages written
 * while it works, what a window is sent, and when the Chief has to be told
 * that its role text changed.
 */

const crypto = require('crypto');

/** The host name of these sessions in the session layer. */
const HOST = 'chief';
/** A tool result in the window is a preview; the log keeps all of it. */
const MAX_RESULT = 2000;
/** An opened conversation starts this many events back. */
const MAX_EVENTS = 1500;
/** One message, or several sent together. */
const MAX_MESSAGE = 100000;
const CHAT_PREFIX = 'chat-';

/**
 * What the Chief may do besides its own tools: Claude Code's auto mode
 * decides, so looking something up does not stop to ask the user, and the
 * file edit tools are off (it delegates). What its own tools ask for is
 * leadHost's, in either send mode.
 */
const POLICY = Object.freeze({ allow: Object.freeze([]), deny: Object.freeze(['Write', 'Edit', 'NotebookEdit']), mode: 'auto' });

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : '');

/** A project's Chief on a machine, the same id in every run. */
function chiefIdFor(projectPath, machine) {
  return `${CHAT_PREFIX}${crypto.createHash('sha1').update(`${machine}\0${projectPath}`).digest('hex').slice(0, 12)}`;
}

// ─── messages that wait (T6) ────────────────────────────────
//
// `held` is a plain list, oldest first: { id, text, at, origin? }. A message
// with an origin is not the user's own words (the Start queue prompt), so it
// is never merged into one that is.

function hold(held, message) {
  return [...held, message];
}

/** → { held, message } — `message` is null when it already went out. */
function takeBack(held, id) {
  const message = held.find((m) => m.id === id) || null;
  return { held: message ? held.filter((m) => m !== message) : held, message };
}

/** The next turn out of what waits: every message up to one of another origin, as one text. → { held, text, origin } | null */
function drain(held) {
  if (!held.length) return null;
  const origin = held[0].origin || null;
  let n = 0;
  while (n < held.length && (held[n].origin || null) === origin) n += 1;
  return { held: held.slice(n), text: held.slice(0, n).map((m) => m.text).join('\n\n'), origin };
}

// ─── what a window is sent (T9) ─────────────────────────────

function cut(text, max) {
  return text.length > max ? { text: text.slice(0, max), cut: text.length - max } : { text };
}

/** One event for a window: a long tool result becomes its beginning, `cut` the characters left out. */
function trimEvent(event) {
  const e = obj(event);
  return (e.type === 'tool_result' || e.type === 'turn_end') && str(e.text).length > MAX_RESULT ? { ...e, ...cut(e.text, MAX_RESULT) } : event;
}

/** A conversation for a window: its last events. → { events, truncated } */
function trimEvents(events, max = MAX_EVENTS) {
  const all = Array.isArray(events) ? events : [];
  return { events: all.slice(-max).map(trimEvent), truncated: all.length > max };
}

// ─── the role text (T3) ─────────────────────────────────────

function roleKey(role) {
  return crypto.createHash('sha1').update(str(role)).digest('hex').slice(0, 12);
}

/**
 * The CLI keeps the role a conversation began with. When Frame's text has
 * changed since, the next message brings the new one; '' when it has not.
 */
function prefaceFor(knownKey, role) {
  if (!str(role).trim() || knownKey === roleKey(role)) return '';
  return `[Frame] Frame was updated since this conversation began, and your role text with it. This replaces the earlier one:\n\n${role.trim()}\n\n[Frame] End of the role text. The user's message follows.`;
}

// ─── the store ──────────────────────────────────────────────
//
// { version: 1, chats: { [projectPath]: { sessionId, startedAt, roleKey, held? } } }

function normalizeChat(value) {
  const c = obj(value);
  const held = (Array.isArray(c.held) ? c.held : []).map(obj)
    .filter((m) => str(m.id) && str(m.text))
    .map((m) => ({ id: m.id, text: m.text, at: str(m.at), ...(str(m.origin) ? { origin: m.origin } : {}) }));
  const sessionId = str(c.sessionId) || null;
  if (!sessionId && !held.length) return null;
  return { sessionId, startedAt: str(c.startedAt) || null, roleKey: str(c.roleKey) || null, ...(held.length ? { held } : {}) };
}

function normalizeStore(data) {
  const chats = {};
  for (const [projectPath, value] of Object.entries(obj(obj(data).chats))) {
    const chat = normalizeChat(value);
    if (chat) chats[projectPath] = chat;
  }
  return { version: 1, chats };
}

/** The store with one project's chat changed, or removed (null, or nothing left to keep). */
function withChat(store, projectPath, chat) {
  const { [projectPath]: _, ...rest } = store.chats;
  const kept = normalizeChat(chat);
  return { version: 1, chats: kept ? { ...rest, [projectPath]: kept } : rest };
}

// ─── calls from a window ────────────────────────────────────

/**
 * What a window may ask of a conversation host, the same list over IPC (this
 * machine) and over the server protocol (`chief.<method>`). Each takes its
 * arguments from the request by name.
 */
const METHODS = Object.freeze({
  summary: (h, p) => h.summary(p),
  open: (h, p) => h.open(p),
  send: (h, p, r) => h.send(p, r.text),
  takeBack: (h, p, r) => h.takeBack(p, r.heldId),
  stop: (h, p) => h.stop(p),
  fresh: (h, p) => h.fresh(p),
  queueStart: (h, p) => h.queueStart(p),
  answer: (h, p, r) => h.answer(p, r.requestId, obj(r.reply)),
  settings: (h, p, r) => h.settings(p, obj(r.patch)),
  readPrompt: (h, p, r) => h.readPrompt(p, r.terminalId),
  answerPrompt: (h, p, r) => h.answerPrompt(p, r.terminalId, obj(r.reply))
});

/** Run one request `{ method, projectPath, … }` against a host. Never throws: a failure is an answer. */
async function callChief(host, request) {
  const r = obj(request);
  const run = Object.prototype.hasOwnProperty.call(METHODS, str(r.method)) ? METHODS[r.method] : null;
  if (!host || !run || !str(r.projectPath)) return { ok: false, reason: 'badRequest', message: 'Frame could not do that with the Chief.' };
  try {
    return await run(host, r.projectPath, r);
  } catch (e) {
    return { ok: false, reason: 'failed', message: e.message };
  }
}

module.exports = { HOST, METHODS, callChief, POLICY, MAX_MESSAGE, MAX_RESULT, MAX_EVENTS, chiefIdFor, hold, takeBack, drain, trimEvent, trimEvents, roleKey, prefaceFor, normalizeStore, withChat };
