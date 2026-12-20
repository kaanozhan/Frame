/**
 * chiefChats — the Chiefs this window knows, per project and machine
 * (chief-chat-screen). The one place the screen, the sidebar row and Needs
 * you read from; the truth stays in the main process (chiefChatHost).
 *
 * A machine: { key, serverKey, label, kind: 'chat'|'terminal', connected, link,
 *   state, mode, notes, pending, events, truncated, opened, away, gap }
 * `key` is 'local' for this Mac, else the server's key. `events` fills once
 * the conversation is opened; until then only the state and what waits are kept.
 *
 * A server's Chief goes on while this window has no connection to it. `away`
 * is the last event seen before that; once the conversation is read again,
 * `gap` is the event after which the rest happened meanwhile.
 *
 * onChange(fn): fn({ projectPath, key, what, event? }), `what` one of
 * 'machines' · 'opened' · 'state' · 'event' · 'pending' · 'selected'.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../../shared/ipcChannels');
const state = require('../state');

const LOCAL = 'local';
const SELECTED_KEY = 'frame-chief-location'; // { [projectPath]: 'local' | serverKey }
const SEEN_KEY = 'frame-chief-seen'; // { [projectPath#serverKey]: { sessionId, seq } }: the last event of a server's Chief seen here
const SERVER_SETTLE_MS = 2000; // a server that just connected lists its workspaces a moment later

const projects = new Map(); // projectPath → Map(key → machine)
const listeners = new Set();
let serverTimer = null;
let initialized = false;

const keyOf = (serverKey) => serverKey || LOCAL;

function emit(change) {
  for (const fn of listeners) {
    try { fn(change); } catch (err) { console.error('chiefChats: listener failed', err); }
  }
}

function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function blank(key) {
  return {
    key, serverKey: key === LOCAL ? null : key, label: key === LOCAL ? 'This Mac' : key, kind: 'chat', connected: true,
    state: { status: 'none', sessionId: null, held: [], requests: [], error: null }, mode: 'user-guided', notes: true, pending: [],
    link: 'connected', events: [], truncated: false, opened: false, away: null, gap: null,
  };
}

function readSeen() {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; } catch (_) { return {}; }
}

function markSeen(projectPath, m, { sessionId, seq }) {
  if (!m.serverKey || !sessionId) return;
  try { localStorage.setItem(SEEN_KEY, JSON.stringify({ ...readSeen(), [`${projectPath}#${m.key}`]: { sessionId, seq } })); } catch (_) { /* a convenience only */ }
}

/** This window cannot hear the server from here on (or could not until now). */
function leave(projectPath, m) {
  m.connected = false;
  m.away = m.away || readSeen()[`${projectPath}#${m.key}`] || null;
}

function machinesOf(projectPath) {
  if (!projects.has(projectPath)) projects.set(projectPath, new Map([[LOCAL, blank(LOCAL)]]));
  return projects.get(projectPath);
}

function ensure(projectPath, key) {
  const map = machinesOf(projectPath);
  if (!map.has(key)) {
    map.set(key, blank(key));
    if (key !== LOCAL) leave(projectPath, map.get(key)); // until it is found connected
  }
  return map.get(key);
}

const machines = (projectPath) => (projectPath ? [...machinesOf(projectPath).values()] : []);
const machine = (projectPath, key) => (projectPath ? machinesOf(projectPath).get(key) || null : null);

// ─── which one the user looks at ────────────────────────────

function readSelected() {
  try { return JSON.parse(localStorage.getItem(SELECTED_KEY) || '{}') || {}; } catch (_) { return {}; }
}

/** The remembered machine, this Mac when that one is not there. */
function selected(projectPath) {
  const key = readSelected()[projectPath];
  return key && machine(projectPath, key) ? key : LOCAL;
}

function select(projectPath, key) {
  try { localStorage.setItem(SELECTED_KEY, JSON.stringify({ ...readSelected(), [projectPath]: key })); } catch (_) { /* a convenience only */ }
  emit({ projectPath, key, what: 'selected' });
}

// ─── talking to a Chief ─────────────────────────────────────

/** One request to a machine's Chief; a failure always comes back as `{ ok: false, message }`. */
async function call(projectPath, key, method, args = {}) {
  const m = machine(projectPath, key);
  try {
    const r = await ipcRenderer.invoke(IPC.CHIEF_CALL, { ...args, method, projectPath, serverKey: m ? m.serverKey : null });
    return r === undefined || r === null ? { ok: false, message: 'Frame did not answer. Try again.' } : r;
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

/** The user's word on one thing that waits: an approval, or the CLI's own request. */
async function decide(projectPath, key, d, { decision, text = null, reason = null, answers }) {
  if (d.request) {
    const reply = d.kind === 'question' ? { answers } : { allow: decision === 'approved', ...(reason ? { message: reason } : {}) };
    return call(projectPath, key, 'answer', { requestId: d.id, reply });
  }
  const m = machine(projectPath, key);
  try {
    const r = await ipcRenderer.invoke(IPC.LEAD_DECIDE, { approvalId: d.id, decision, text, reason, serverKey: m ? m.serverKey : null });
    return r && r.ok ? r : { ok: false, message: (r && (r.message || r.error)) || 'This was already decided, or no longer waits.' };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

/** Take in what the Chief's host says of itself; only the fields that are there. */
function take(m, { state: next, mode, notes, pending } = {}) {
  if (next) {
    if (next.sessionId !== m.state.sessionId && m.events.length && m.events[0].sessionId !== next.sessionId) { m.events = []; m.gap = null; }
    m.state = { held: [], requests: [], error: null, ...next };
  }
  if (mode) m.mode = mode;
  if (notes !== undefined) m.notes = notes !== false;
  if (Array.isArray(pending)) m.pending = pending;
}

/** The conversation itself, from now on kept up to date. */
async function open(projectPath, key) {
  const m = machine(projectPath, key);
  if (!m || m.kind !== 'chat' || !m.connected || m.opening) return;
  m.opening = true;
  const r = await call(projectPath, key, 'open');
  m.opening = false;
  if (!r.state) return; // refused: not connected, or a server without it
  const sessionId = r.state.sessionId;
  const events = r.events || [];
  const last = events.length ? events[events.length - 1].seq : 0;
  const since = m.events.filter((e) => e.sessionId === sessionId && e.seq > last); // pushed while this was on its way
  take(m, r);
  m.events = [...events, ...since];
  m.truncated = !!r.truncated;
  m.opened = true;
  if (m.away) m.gap = m.away.sessionId === sessionId && m.away.seq < last ? m.away.seq : null;
  m.away = null;
  if (m.events.length) markSeen(projectPath, m, m.events[m.events.length - 1]);
  emit({ projectPath, key, what: 'opened' });
}

/** Mode and notes; the host answers with what they are now. */
async function settings(projectPath, key, patch) {
  const r = await call(projectPath, key, 'settings', { patch });
  const m = machine(projectPath, key);
  if (m && r.mode) {
    take(m, r);
    emit({ projectPath, key, what: 'state' });
  }
  return r;
}

/** Where this project has a Chief now, and each one's state. */
async function refresh(projectPath) {
  if (!projectPath) return;
  let found = null;
  try { found = await ipcRenderer.invoke(IPC.CHIEF_MACHINES, { projectPath }); } catch (_) { /* keep what is known */ }
  if (!Array.isArray(found)) return;
  const map = machinesOf(projectPath);
  const seen = new Set();
  for (const f of found) {
    const key = keyOf(f.serverKey);
    seen.add(key);
    const m = Object.assign(ensure(projectPath, key), { label: f.label, kind: f.kind, link: f.link || 'connected' });
    if (f.connected === false) leave(projectPath, m);
    else m.connected = true;
  }
  for (const key of [...map.keys()]) if (key !== LOCAL && !seen.has(key)) map.delete(key);
  emit({ projectPath, key: null, what: 'machines' });
  await Promise.all(machines(projectPath).filter((m) => m.kind === 'chat' && m.connected).map(async (m) => {
    if (m.opened) { await open(projectPath, m.key); return; }
    const r = await call(projectPath, m.key, 'summary');
    if (!r.state) return;
    take(m, r);
    emit({ projectPath, key: m.key, what: 'state' });
  }));
}

// ─── what waits ─────────────────────────────────────────────

/** Things waiting on the user at one machine's Chief. */
function waiting(m) {
  return m.kind === 'chat' ? m.pending.length + (m.state.requests || []).length : 0;
}

/**
 * Over every machine of a project. `besidesAgents`: without the cards that
 * answer an agent's prompt, for a list that already counts the agent (T13).
 */
function waitingCount(projectPath, { besidesAgents = false } = {}) {
  return machines(projectPath).reduce((n, m) => n + waiting(m) - (besidesAgents && m.kind === 'chat' ? m.pending.filter((r) => r.action === 'terminal_answer').length : 0), 0);
}

function init() {
  if (initialized) return;
  initialized = true;
  ipcRenderer.on(IPC.CHIEF_STATE, (_event, { projectPath, serverKey, state: next } = {}) => {
    if (!projectPath || !next) return;
    const m = ensure(projectPath, keyOf(serverKey));
    take(m, { state: next });
    emit({ projectPath, key: m.key, what: 'state' });
  });
  ipcRenderer.on(IPC.CHIEF_EVENT, (_event, { projectPath, serverKey, event } = {}) => {
    if (!projectPath || !event) return;
    const m = ensure(projectPath, keyOf(serverKey));
    if (m.events.length && m.events[0].sessionId !== event.sessionId) { m.events = []; m.gap = null; } // a new conversation
    if (m.away && (m.away.sessionId !== event.sessionId || event.seq === m.away.seq + 1)) m.away = null; // nothing was missed
    markSeen(projectPath, m, event);
    if (m.opened || m.opening) m.events.push(event);
    if (m.opened) emit({ projectPath, key: m.key, what: 'event', event });
  });
  ipcRenderer.on(IPC.LEAD_APPROVALS, (_event, payload = {}) => {
    if (!payload.chat || !payload.projectPath) return; // a terminal Chief's: chiefLane shows it there
    const m = ensure(payload.projectPath, keyOf(payload.serverKey));
    const before = new Set(m.pending.map((r) => r.id));
    m.pending = Array.isArray(payload.pending) ? payload.pending : [];
    emit({ projectPath: payload.projectPath, key: m.key, what: 'pending', fresh: m.pending.filter((r) => !before.has(r.id)) });
  });
  ipcRenderer.on(IPC.SERVER_STATUS_CHANGED, (_event, { servers = [] } = {}) => {
    for (const [projectPath, map] of projects) {
      for (const m of map.values()) {
        const entry = m.serverKey && servers.find((s) => s.key === m.serverKey);
        const link = entry && entry.status ? entry.status.state : 'off';
        if (!m.serverKey || link === 'connected' || (!m.connected && m.link === link)) continue;
        m.link = link;
        leave(projectPath, m);
        emit({ projectPath, key: m.key, what: 'machines' });
      }
    }
    clearTimeout(serverTimer); // one that came back is asked what happened, below
    serverTimer = setTimeout(() => refresh(state.getProjectPath()), SERVER_SETTLE_MS);
  });
  state.onProjectChange((projectPath) => refresh(projectPath));
  refresh(state.getProjectPath());
}

module.exports = {
  LOCAL, init, onChange, machines, machine, selected, select, open, call, decide, settings, refresh, waiting, waitingCount,
};
