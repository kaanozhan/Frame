/**
 * chiefChatHost — the Chief as a conversation, one per project on a machine
 * (chief-chat-screen T03).
 *
 * It joins two machine-neutral hosts and adds no rule of its own:
 *
 *   window ─▶ chiefChatHost ─▶ agentSessionHost ─▶ claude -p   (words in and out)
 *                  └─ tool calls ─▶ leadHost                    (what a Chief may do)
 *
 * The desktop (leadManager.js) and Frame Server (server/lead.js) each build
 * one. The first message starts the Chief; nothing runs before it. A message
 * written while it works waits here, where it can be taken back, and goes out
 * when the turn ends — before any note of Frame's. Stopping pauses: cards
 * already waiting stay valid, notes wait until the user writes again.
 *
 * chief-chats.json keeps which session a project's conversation is; its
 * events are in the session layer's own log, with the decisions among them.
 */

const crypto = require('crypto');
const core = require('../shared/chiefChat');
const fsSafe = require('./fsSafe');

const FRESH_REASON = 'A new conversation was started.';
const CLOSE_REASON = 'Frame closed.';

/**
 * @param {object} o
 * @param {string} o.machine      this machine's key, as leadHost's
 * @param {object} o.sessions     the agent session host (or the desktop's service over it)
 * @param {object} o.lead         the Chief's host (leadHost)
 * @param {string} o.storeFile    chief-chats.json
 * @param {Function} o.emit       (name, payload): 'event' { projectPath, event } · 'state' { projectPath, state }
 * @param {object} [o.logger]
 */
function createChiefChatHost({ machine, sessions, lead, storeFile, emit, logger = null, now = () => Date.now() } = {}) {
  const log = (lvl, msg) => { try { logger && logger[lvl] && logger[lvl]('chief', msg); } catch (_) { /* best effort */ } };
  const tell = (name, payload) => { try { emit(name, payload); } catch (e) { log('warn', `chief ${name} not delivered: ${e.message}`); } };
  const iso = () => new Date(now()).toISOString();
  const fail = (reason, message) => ({ ok: false, reason, message });

  let store = core.normalizeStore(null);
  const rooms = new Map(); // projectPath → room
  let closed = false;

  /** One project's conversation in this run. The session itself lives in the session layer. */
  function roomOf(projectPath) {
    let room = rooms.get(projectPath);
    if (!room) {
      const chat = store.chats[projectPath] || {};
      room = {
        projectPath,
        chiefId: core.chiefIdFor(projectPath, machine),
        sessionId: chat.sessionId || null,
        startedAt: chat.startedAt || null,
        roleKey: chat.roleKey || null,
        held: chat.held || [],
        starting: false,
        stopWanted: false,  // Stop was pressed while it was starting
        paused: true,       // until the user writes in this run
        registered: false,
        error: null,        // { reason, message } of the last failure, until the next message
        requests: new Map() // requestId → the CLI's own permission or question, still open
      };
      rooms.set(projectPath, room);
    }
    return room;
  }

  function save(room) {
    store = core.withChat(store, room.projectPath, { sessionId: room.sessionId, startedAt: room.startedAt, roleKey: room.roleKey, held: room.held });
    try {
      fsSafe.writeFileAtomic(storeFile, `${JSON.stringify(store, null, 2)}\n`);
    } catch (e) {
      log('warn', `could not write ${storeFile}: ${e.message}`);
    }
  }

  /** The session behind a room, or null: none yet, or one the session layer has pruned. */
  function sessionOf(room) {
    return room.sessionId ? sessions.get(room.sessionId) : null;
  }

  function statusOf(room) {
    if (room.starting) return 'starting';
    const s = sessionOf(room);
    if (!s) return 'none';
    if (!s.running) return 'stopped';
    return s.status === 'working' ? 'working' : 'idle';
  }

  function stateOf(room) {
    return {
      status: statusOf(room),
      sessionId: room.sessionId,
      chiefId: room.chiefId,
      held: room.held,
      requests: [...room.requests.values()],
      error: room.error
    };
  }

  function changed(room) {
    tell('state', { projectPath: room.projectPath, state: stateOf(room) });
  }

  function setHeld(room, held) {
    room.held = held;
    save(room);
    changed(room);
  }

  // ─── the Chief's place in leadHost ─────────────────────────

  function register(room) {
    if (room.registered) return;
    lead.registerChat({
      chiefId: room.chiefId,
      projectPath: room.projectPath,
      inbox: {
        ready: () => !closed && !room.paused && !room.held.length && statusOf(room) === 'idle',
        deliver: (text) => {
          const r = sessions.send(room.sessionId, text, { origin: 'note' });
          return r.ok;
        }
      }
    });
    room.registered = true;
  }

  /** Its cards are cancelled with `reason`, which the conversation keeps. */
  function unregister(room, reason) {
    if (!room.registered) return;
    lead.stopChief(room.chiefId, { reason });
    room.registered = false;
  }

  /** An approval of one of these Chiefs ended: the conversation keeps a line of it (T7). */
  function approvalSettled(chief, record) {
    const room = chief && [...rooms.values()].find((r) => r.chiefId === chief.chiefId);
    if (!room || !room.sessionId) return;
    const { id, action, target, summary, payload, status, text, reason, at } = record;
    sessions.annotate(room.sessionId, 'decision', { id, action, target, summary, payload, verdict: status, askedAt: at, ...(text ? { text } : {}), ...(reason ? { reason } : {}) });
  }

  // ─── the session's events ──────────────────────────────────

  /** The room an event belongs to. A session that is just starting is known by its folder: its first message comes before `start` returns. */
  function roomOfEvent({ sessionId, type }) {
    for (const room of rooms.values()) if (room.sessionId === sessionId) return room;
    if (type !== 'user') return null;
    const s = sessions.get(sessionId);
    const room = s && rooms.get(s.folder);
    if (!room || !room.starting || room.sessionId) return null;
    adopt(room, sessionId);
    return room;
  }

  function adopt(room, sessionId) {
    room.sessionId = sessionId;
    room.startedAt = iso();
    room.roleKey = core.roleKey(roleText(room));
    save(room);
  }

  function roleText(room) {
    return lead.instructions(room.projectPath, { chat: true });
  }

  const unsubscribe = sessions.subscribe(core.HOST, (event) => {
    const room = roomOfEvent(event);
    if (!room) return; // an earlier conversation, ended by a new one
    switch (event.type) {
      case 'user':
        room.error = null;
        break;
      case 'permission':
      case 'question':
        room.requests.set(event.requestId, event);
        break;
      case 'answer':
        room.requests.delete(event.requestId);
        break;
      case 'error':
        room.error = { reason: event.reason, message: event.message };
        break;
      case 'stopped':
        room.requests.clear();
        break;
      case 'tool_call':
        runTool(room, event);
        break;
      case 'turn_end':
        // The next turn begins after everyone has seen this one end.
        if (room.held.length) setImmediate(() => sendHeld(room));
        break;
      default:
        break;
    }
    tell('event', { projectPath: room.projectPath, event: core.trimEvent(event) });
    if (['user', 'started', 'resumed', 'turn_end', 'stopped', 'error', 'permission', 'question', 'answer'].includes(event.type)) changed(room);
  });

  function runTool(room, { sessionId, requestId, name, input }) {
    const open = () => {
      const s = sessions.get(sessionId);
      return !!(s && s.pending.some((p) => p.requestId === requestId));
    };
    lead.callTool(room.chiefId, name, input, { gone: () => !open() })
      .then((r) => sessions.answerToolCall(sessionId, requestId, r.ok ? { result: r.result } : { error: r.message }))
      .catch((e) => {
        log('warn', `chief tool ${name}: ${e.message}`);
        sessions.answerToolCall(sessionId, requestId, { error: e.message });
      });
  }

  /** The turn ended with messages waiting: they are the next one. Left waiting when the session cannot take them (stopped, signed out). */
  function sendHeld(room) {
    if (closed || room.paused || room.error || statusOf(room) !== 'idle') return;
    const next = core.drain(room.held);
    if (!next) return;
    const r = sessions.send(room.sessionId, next.text, { origin: next.origin });
    if (r.ok) setHeld(room, next.held);
  }

  // ─── the API ───────────────────────────────────────────────

  function settings(projectPath, patch = {}) {
    if (patch.mode !== undefined) lead.setMode(projectPath, patch.mode);
    if (patch.notes !== undefined) lead.setNotes(projectPath, !!patch.notes);
    return { mode: lead.getMode(projectPath), notes: lead.getNotes(projectPath) };
  }

  /** The Chief at a glance: what the sidebar needs. */
  function summary(projectPath) {
    const room = roomOf(projectPath);
    return { state: stateOf(room), ...settings(projectPath), pending: lead.pending(room.chiefId) };
  }

  /** Everything a window needs to draw the conversation. */
  function open(projectPath) {
    const room = roomOf(projectPath);
    const { events, truncated } = core.trimEvents(sessionOf(room) ? sessions.events(room.sessionId) : []);
    return { ...summary(projectPath), events, truncated };
  }

  function state(projectPath) {
    return stateOf(roomOf(projectPath));
  }

  /**
   * One message. The first one starts the Chief, one after a stop or a
   * restart of Frame continues the conversation, one written while it works
   * waits (`held`). With messages still waiting in a stopped conversation
   * they go out first, together with this one; `text` may then be empty.
   */
  async function send(projectPath, text, { origin = null } = {}) {
    const message = typeof text === 'string' ? text.trim() : '';
    const room = roomOf(projectPath);
    if (!message && !room.held.length) return fail('empty', 'Write a message first.');
    if (message.length > core.MAX_MESSAGE) return fail('tooLong', 'This message is too long to send at once.');
    const status = statusOf(room);
    const item = message ? { id: crypto.randomBytes(6).toString('hex'), text: message, at: iso(), ...(origin ? { origin } : {}) } : null;
    if (status === 'working' || status === 'starting') {
      if (item) setHeld(room, core.hold(room.held, item));
      return { ok: true, held: true };
    }
    const before = room.held;
    const next = core.drain(item ? core.hold(before, item) : before);
    room.held = next.held;
    const r = await deliver(room, next.text, next.origin, status);
    if (!r.ok) {
      // Nothing went out: what waited waits on, the new message returns to the box it came from.
      setHeld(room, [...before, ...room.held.filter((m) => !before.includes(m) && m !== item)]);
      return r;
    }
    save(room);
    changed(room);
    if (room.stopWanted) await stop(projectPath);
    return { ok: true };
  }

  async function deliver(room, text, origin, status) {
    room.error = null;
    room.paused = false;
    room.stopWanted = false;
    if (status === 'idle') return sessions.send(room.sessionId, text, { origin });
    room.starting = true;
    changed(room);
    let r;
    try {
      register(room);
      r = status === 'none' ? await begin(room, text, origin) : await resume(room, text, origin);
    } catch (e) {
      log('error', `the Chief did not start for ${room.projectPath}: ${e.message}`);
      r = fail('failed', 'The Chief could not start.');
    }
    room.starting = false;
    if (!r.ok) {
      room.error = { reason: r.reason, message: r.message };
      room.paused = true;
      if (status === 'none') unregister(room, 'The Chief did not start.');
    }
    return r;
  }

  async function begin(room, text, origin) {
    room.sessionId = null;
    const r = await sessions.start({
      host: core.HOST, folder: room.projectPath, prompt: text, origin,
      tools: lead.toolDefinitions(), policy: core.POLICY, instructions: roleText(room)
    });
    if (r.ok && !room.sessionId) adopt(room, r.sessionId);
    return r;
  }

  async function resume(room, text, origin) {
    const r = await sessions.resume(room.sessionId, { tools: lead.toolDefinitions(), policy: core.POLICY });
    if (!r.ok) return r;
    const role = roleText(room);
    const sent = sessions.send(room.sessionId, text, { origin, preface: core.prefaceFor(room.roleKey, role) });
    if (sent.ok) room.roleKey = core.roleKey(role);
    return sent;
  }

  /** Take a waiting message back, to change it or not to send it: `{ ok, text }`. */
  function takeBack(projectPath, heldId) {
    const room = roomOf(projectPath);
    const { held, message } = core.takeBack(room.held, heldId);
    if (!message) return fail('sent', 'That message has already gone out.');
    setHeld(room, held);
    return { ok: true, text: message.origin ? '' : message.text };
  }

  /** End the turn. The process goes; the conversation, its cards and what waits stay. */
  async function stop(projectPath) {
    const room = roomOf(projectPath);
    room.paused = true;
    room.stopWanted = room.starting;
    if (room.starting) return { ok: true }; // it ends as soon as it runs
    const r = room.sessionId ? await sessions.stop(room.sessionId) : { ok: true };
    changed(room);
    return r;
  }

  /** Put this conversation away: the next message starts a new one. The old log stays with the session layer until it expires. */
  async function fresh(projectPath) {
    const room = roomOf(projectPath);
    if (room.starting) return fail('starting', 'The Chief is just starting. Try again in a moment.');
    room.paused = true;
    unregister(room, FRESH_REASON);
    const { sessionId } = room;
    Object.assign(room, { sessionId: null, startedAt: null, roleKey: null, error: null });
    room.requests.clear();
    save(room);
    if (sessionId) await sessions.stop(sessionId);
    changed(room);
    return { ok: true };
  }

  /** The Start queue button: the user's instruction to work the queue, started if need be. */
  function queueStart(projectPath) {
    const prompt = lead.queuePrompt(projectPath);
    if (!prompt.ok) return Promise.resolve(fail('queue', prompt.reason));
    return send(projectPath, prompt.text, { origin: 'queue' });
  }

  /** The CLI's own question or permission request: `{ allow, message? }` or `{ answers }` (null: no answer). */
  function answer(projectPath, requestId, reply = {}) {
    const room = roomOf(projectPath);
    const request = room.requests.get(requestId);
    if (!request) return fail('gone', 'This was already answered, or the Chief stopped.');
    return request.type === 'question'
      ? sessions.answerQuestion(room.sessionId, requestId, reply.answers || null)
      : sessions.answerPermission(room.sessionId, requestId, { allow: !!reply.allow, message: reply.message });
  }

  /** The project left Frame on this machine: its Chief ends. The conversation stays and continues if the project returns. */
  async function leave(projectPath) {
    const room = rooms.get(projectPath);
    if (!room) return;
    await stop(projectPath);
    unregister(room, 'The project was removed from Frame.');
  }

  /** Quit, before the session layer and leadHost close: cards end with a reason the conversation keeps. */
  function close() {
    if (closed) return;
    closed = true;
    for (const room of rooms.values()) unregister(room, CLOSE_REASON);
    unsubscribe();
  }

  {
    const { data, error } = fsSafe.readJsonWithRecovery(storeFile);
    if (error) log('warn', `could not read ${storeFile}`);
    store = core.normalizeStore(data);
  }

  return {
    summary, open, state, send, takeBack, stop, fresh, queueStart, answer, settings, leave, close, approvalSettled,
    readPrompt: (projectPath, terminalId) => lead.readPromptFor(projectPath, terminalId),
    answerPrompt: (projectPath, terminalId, reply) => lead.answerFor(projectPath, terminalId, reply)
  };
}

module.exports = { createChiefChatHost };
