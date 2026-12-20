/**
 * agentSessionCore — the pure core of agent sessions (agent-chat-sessions).
 *
 * A session is one agent conversation that runs without a terminal, for any
 * feature that hosts it. This module knows no CLI and no host: it keeps the
 * session records, folds events into a status, checks what a host asks to
 * start, and words the reasons a host can show. The Claude protocol is
 * claudeHeadless.js; processes, files and the socket are agentSessionHost.js.
 *
 * Pure: the store is a plain object that each operation returns anew, and
 * time comes in as an argument, so `node --test` runs every branch.
 *
 * Record (sessions.json → `{ version: 1, sessions: { <uuid>: record } }`):
 *   { host, tool, folder, createdAt, updatedAt,
 *     status: 'working' | 'idle' | 'stopped',
 *     tools: [{ name, description, inputSchema }], policy: { allow, deny, mode },
 *     instructions, lastError: { reason, message } | null }
 */

const path = require('path');

/** Records and event logs not touched for this long are pruned on load (as cloudShape's ids). */
const MAX_IDLE_MS = 90 * 24 * 60 * 60 * 1000;

const STATUSES = ['working', 'idle', 'stopped'];
const TOOLS = ['claude'];

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A host tool's name: what an MCP tool name may hold, short enough to read. */
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,40}$/;

/** Tool names the session's relay keeps for itself. */
const RESERVED_TOOL_NAMES = ['permission_prompt'];

/**
 * Who decides what the rules leave open: `default` asks the host, `auto`
 * leaves it to the CLI's own judgement. Nothing that skips both is offered.
 */
const PERMISSION_MODES = ['default', 'auto'];

const MAX_PROMPT = 200000;
const MAX_RULE = 500;
/** A role text travels as one argv entry: far below any platform's limit (Windows' command line is ~32,000). */
const MAX_INSTRUCTIONS = 16000;
/** A host event's name (`annotate`): what a view switches on. */
const HOST_EVENT_PATTERN = /^[a-z][a-zA-Z0-9-]{0,40}$/;
/** Who a message is from when it is not the user: a short word the host chose. */
const ORIGIN_PATTERN = /^[a-z][a-z0-9-]{0,20}$/;

function obj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function hasOwn(o, key) {
  return Object.prototype.hasOwnProperty.call(o, key);
}

function isSessionId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

// ─── Reasons ──────────────────────────────────────────────────

const REASON_MESSAGES = {
  notInstalled: 'Claude Code is not installed, or Frame cannot find `claude` on your PATH. Install it, then try again.',
  signedOut: 'Claude Code is not signed in. Run `claude` in a terminal, sign in there, then try again.',
  folderMissing: "The session's folder is not there any more.",
  busy: 'The agent is still working on the last message.',
  notRunning: 'The session is stopped. Resume it first.',
  unknownSession: 'Frame does not know this session.',
  unknownRequest: 'This request was already answered, or the session stopped.',
};

/** The sentence for a reason. `detail` is the field (badRequest), the exit code (exited) or the CLI's own text (cliError). */
function messageFor(reason, detail) {
  if (hasOwn(REASON_MESSAGES, reason)) return REASON_MESSAGES[reason];
  if (reason === 'badRequest') return `The session could not start: ${detail ? `${detail} is not valid` : 'the request was not valid'}.`;
  if (reason === 'exited') return `Claude Code stopped unexpectedly (exit ${detail === undefined || detail === null ? 'unknown' : detail}). Resume the session to continue.`;
  if (reason === 'cliError') return str(detail) || 'Claude Code reported an error.';
  return 'Something went wrong with the session.';
}

/** `{ ok: false, reason, message }`, plus the field or index when there is one. */
function failure(reason, detail, extra = {}) {
  return { ok: false, reason, message: messageFor(reason, detail), ...extra };
}

// ─── What a host asks to start ────────────────────────────────

/** The host's tools as MCP definitions. The first bad one refuses them all, naming its index. */
function validateHostTools(tools) {
  if (tools === undefined || tools === null) return { ok: true, tools: [] };
  if (!Array.isArray(tools)) return failure('badRequest', 'tools', { field: 'tools' });
  const out = [];
  const seen = new Set();
  for (let index = 0; index < tools.length; index += 1) {
    const t = obj(tools[index]);
    const name = str(t.name);
    const schema = t.inputSchema;
    const bad = !TOOL_NAME_PATTERN.test(name) || RESERVED_TOOL_NAMES.includes(name) || seen.has(name)
      || !str(t.description).trim()
      || !schema || typeof schema !== 'object' || Array.isArray(schema) || schema.type !== 'object';
    if (bad) return failure('badRequest', 'tools', { field: 'tools', index });
    seen.add(name);
    out.push({ name, description: t.description, inputSchema: schema });
  }
  return { ok: true, tools: out };
}

function rules(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const rule of list) {
    if (typeof rule !== 'string' || !rule.trim() || rule.length > MAX_RULE || /[\r\n]/.test(rule) || rule.startsWith('-')) return null;
    out.push(rule.trim());
  }
  return out;
}

/** `{ allow, deny, mode }`: rules in Claude Code's syntax (`Edit`, `Bash(git *)`) and a permission mode, all optional. */
function normalizePolicy(policy) {
  if (policy !== undefined && policy !== null && (typeof policy !== 'object' || Array.isArray(policy))) return failure('badRequest', 'policy', { field: 'policy' });
  const p = obj(policy);
  const allow = rules(p.allow);
  const deny = rules(p.deny);
  const mode = p.mode === undefined ? 'default' : p.mode;
  if (!allow || !deny || !PERMISSION_MODES.includes(mode)) return failure('badRequest', 'policy', { field: 'policy' });
  return { ok: true, policy: { allow, deny, mode } };
}

/**
 * What a host passed to start → `{ ok: true, start }` or a badRequest naming
 * the field. Whether the folder exists is the host's check (it needs a file).
 */
function validateStart(request) {
  const r = obj(request);
  const host = str(r.host).trim();
  if (!host) return failure('badRequest', 'host', { field: 'host' });
  const folder = str(r.folder);
  if (!folder || !path.isAbsolute(folder)) return failure('badRequest', 'folder', { field: 'folder' });
  const prompt = str(r.prompt);
  if (!prompt.trim() || prompt.length > MAX_PROMPT) return failure('badRequest', 'prompt', { field: 'prompt' });
  const tools = validateHostTools(r.tools);
  if (!tools.ok) return tools;
  const policy = normalizePolicy(r.policy);
  if (!policy.ok) return policy;
  if (r.instructions !== undefined && r.instructions !== null && typeof r.instructions !== 'string') return failure('badRequest', 'instructions', { field: 'instructions' });
  const instructions = str(r.instructions);
  if (instructions.length > MAX_INSTRUCTIONS) return failure('badRequest', 'instructions', { field: 'instructions' });
  return { ok: true, start: { host, folder, prompt, tools: tools.tools, policy: policy.policy, instructions } };
}

/**
 * What a host wants changed when it resumes a session: `{ tools?, policy? }`,
 * each left as it was when absent. → `{ ok: true, patch }` or a badRequest.
 * The instructions are not here: the CLI keeps the ones a conversation began
 * with, so a host that changed its own says so in its next message (`preface`).
 */
function validateRefresh(request) {
  const r = obj(request);
  const patch = {};
  if (r.tools !== undefined) {
    const tools = validateHostTools(r.tools);
    if (!tools.ok) return tools;
    patch.tools = tools.tools;
  }
  if (r.policy !== undefined) {
    const policy = normalizePolicy(r.policy);
    if (!policy.ok) return policy;
    patch.policy = policy.policy;
  }
  return { ok: true, patch };
}

/**
 * The `user` event and the CLI's text for one message. `origin` marks a
 * message the host wrote itself (a status note), kept on the event so a view
 * never shows it as the user's words. `preface` is for the agent alone: it
 * goes in front of the text to the CLI and stays out of the event.
 */
function userMessage(text, { origin = null, preface = '' } = {}) {
  const o = ORIGIN_PATTERN.test(str(origin)) && origin !== 'user' ? origin : null;
  return {
    event: { type: 'user', text, ...(o ? { origin: o } : {}) },
    sent: str(preface).trim() ? `${preface.trim()}\n\n${text}` : text,
  };
}

/** A host's own event for the log, or null when the name is not one. */
function hostEvent(name, data) {
  return HOST_EVENT_PATTERN.test(str(name)) ? { type: 'host', name, data: obj(data) } : null;
}

// ─── The store ────────────────────────────────────────────────

function emptyStore() {
  return { version: 1, sessions: {} };
}

/** A stored record, or null when anything is missing or malformed. */
function normalizeRecord(raw) {
  const r = obj(raw);
  const host = str(r.host);
  const folder = str(r.folder);
  const createdAt = str(r.createdAt);
  const updatedAt = str(r.updatedAt);
  if (!host || !folder || !TOOLS.includes(r.tool) || !STATUSES.includes(r.status)) return null;
  if (Number.isNaN(Date.parse(createdAt)) || Number.isNaN(Date.parse(updatedAt))) return null;
  const tools = validateHostTools(r.tools);
  const policy = normalizePolicy(r.policy);
  if (!tools.ok || !policy.ok) return null;
  const e = r.lastError && typeof r.lastError === 'object' ? r.lastError : null;
  const lastError = e && str(e.reason) ? { reason: e.reason, message: str(e.message) || messageFor(e.reason) } : null;
  return { host, tool: r.tool, folder, createdAt, updatedAt, status: r.status, tools: tools.tools, policy: policy.policy, instructions: str(r.instructions), lastError };
}

/** The record for an id, or null. */
function getSession(store, id) {
  if (!isSessionId(id)) return null;
  const sessions = obj(obj(store).sessions);
  return hasOwn(sessions, id) ? normalizeRecord(sessions[id]) : null;
}

/** The store with one more session; a bad id or record leaves it as it was. */
function addSession(store, id, record) {
  const sessions = { ...obj(obj(store).sessions) };
  const r = normalizeRecord(record);
  if (isSessionId(id) && r) sessions[id] = r;
  return { version: 1, sessions };
}

/** The store with `patch` merged into one record; an unknown id or a bad result leaves it as it was. */
function updateSession(store, id, patch) {
  const current = getSession(store, id);
  if (!current) return { version: 1, sessions: { ...obj(obj(store).sessions) } };
  return addSession(store, id, { ...current, ...obj(patch) });
}

/** Without records idle past `maxIdleMs`, malformed ones or bad ids. Any shape in → a valid store out. */
function pruneSessions(store, now = Date.now(), maxIdleMs = MAX_IDLE_MS) {
  const out = emptyStore();
  const sessions = obj(obj(store).sessions);
  for (const id of Object.keys(sessions)) {
    const r = isSessionId(id) ? normalizeRecord(sessions[id]) : null;
    if (r && now - Date.parse(r.updatedAt) <= maxIdleMs) out.sessions[id] = r;
  }
  return out;
}

/**
 * At load no process survives from the last run, so a record still
 * `working` or `idle` (Frame crashed, or quit before writing) is stopped.
 * → `{ store, settled: [ids] }`.
 */
function settleOnLoad(store) {
  const out = { version: 1, sessions: { ...obj(obj(store).sessions) } };
  const settled = [];
  for (const id of Object.keys(out.sessions)) {
    const r = normalizeRecord(out.sessions[id]);
    if (r && r.status !== 'stopped') {
      out.sessions[id] = { ...r, status: 'stopped' };
      settled.push(id);
    }
  }
  return { store: out, settled };
}

/** A record as hosts see it: its id with it, tools and policy included. */
function publicSession(id, record) {
  return record ? { sessionId: id, ...record } : null;
}

// ─── Status and the event log ─────────────────────────────────

/** The status after an event: a message starts a turn, its end makes the session idle. */
function nextStatus(status, event) {
  switch (obj(event).type) {
    case 'user': return 'working';
    case 'turn_end': return 'idle';
    case 'resumed': return 'idle';
    case 'stopped': return 'stopped';
    default: return status;
  }
}

/** events.jsonl → its events, in order; a torn or bad line is skipped. */
function parseEventLog(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === 'object' && !Array.isArray(e) && typeof e.type === 'string') out.push(e);
    } catch { /* a line torn by a crash */ }
  }
  return out;
}

module.exports = {
  MAX_IDLE_MS,
  MAX_INSTRUCTIONS,
  STATUSES,
  RESERVED_TOOL_NAMES,
  REASON_MESSAGES,
  isSessionId,
  messageFor,
  failure,
  validateHostTools,
  normalizePolicy,
  validateStart,
  validateRefresh,
  userMessage,
  hostEvent,
  emptyStore,
  normalizeRecord,
  getSession,
  addSession,
  updateSession,
  pruneSessions,
  settleOnLoad,
  publicSession,
  nextStatus,
  parseEventLog,
};
