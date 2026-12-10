/**
 * agentSessionHost — runs agent sessions without a terminal (agent-chat-sessions).
 *
 * A host (a Frame feature in the main process — Shape first) starts a session
 * with a prompt, a folder, its own tools and a permission policy, and gets
 * the conversation back as events. This module runs the user's own,
 * unmodified `claude` headless in that folder, one process per running
 * session, and owns everything around it:
 *
 *   host ─API─▶ agentSessionHost ─spawn─▶ claude -p (stream-json both ways)
 *                     ▲                         │ --mcp-config
 *                     └──socket + token── session-mcp.js (stdio MCP relay)
 *
 * Node only, no Electron: everything machine-specific comes in through the
 * options, so a Frame Server could run it unchanged (plan D3, as leadHost).
 * The Claude protocol is claudeHeadless.js; records, validation and
 * sentences are agentSessionCore.js.
 *
 * Files, all under `baseDir` (userData/agent-sessions on the desktop) and
 * never in the user's repo (plan D15):
 *   sessions.json         every session's record
 *   <id>/events.jsonl     the session's events, so a view can redraw it
 *   <id>/mcp.json         the relay's config with this run's token (0600)
 *   relay/                session-mcp.js + leadProtocol.js, copied out of the app
 *   run/                  the socket (a short temp dir when the path is too long)
 */

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const proto = require('../shared/leadProtocol');
const core = require('../shared/agentSessionCore');
const claude = require('../shared/claudeHeadless');
const fsSafe = require('./fsSafe');

const SERVER_NAME = 'frame-session';
const SERVER_VERSION = '1.0.0';
const STORE_FILE = 'sessions.json';
const RELAY_FILE = 'session-mcp.js';
const RELAY_TEMPLATE = path.join(__dirname, '../templates/agentSession', RELAY_FILE);
const PROTOCOL_FILE = path.join(__dirname, '../shared/leadProtocol.js');
const SOCKET_PATH_MAX = 100;
/** A permission, a question or a host tool waits on a person: the CLI may wait this long for the relay (plan D14). */
const TOOL_WAIT_MS = 24 * 60 * 60 * 1000;
/** A stdout line may carry a whole file a tool read. */
const MAX_STDOUT_LINE = 64 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 15000;
const STDERR_TAIL = 4096;

function isDirectory(folder) {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {object} o
 * @param {string} o.baseDir                 where sessions live (userData/agent-sessions)
 * @param {string} [o.nodePath]              binary that runs the relay, with ELECTRON_RUN_AS_NODE=1
 * @param {{file: string, args: string[]}} [o.command]  the CLI; tests point it at a fake
 * @param {() => Promise<object>|object} [o.env]  the environment for the CLI (Frame: the repaired login PATH)
 * @param {Function} [o.spawn]
 * @param {object} [o.logger]                { info, warn, error }(scope, msg)
 * @param {Function} [o.randomUUID]
 * @param {Function} [o.now]                 epoch ms
 */
function createAgentSessionHost({
  baseDir,
  nodePath = process.execPath,
  command = { file: 'claude', args: [] },
  env = () => process.env,
  spawn = childProcess.spawn,
  logger = null,
  randomUUID = crypto.randomUUID,
  now = () => Date.now(),
} = {}) {
  if (!baseDir) throw new Error('agentSessionHost needs a baseDir');
  const log = (lvl, msg) => { try { logger && logger[lvl] && logger[lvl]('agentSessions', msg); } catch (_) { /* best effort */ } };
  const iso = () => new Date(now()).toISOString();

  const storeFile = path.join(baseDir, STORE_FILE);
  const relayDir = path.join(baseDir, 'relay');
  const runDir = path.join(baseDir, 'run');

  let store = core.emptyStore();
  const running = new Map();   // sessionId → { child, token, startedSeen, unknown: Set, stderr }
  const tokens = new Map();    // token → sessionId
  const listeners = new Map(); // host → Set<listener>
  const seqs = new Map();      // sessionId → last seq written
  let server = null;
  let socketPath = null;

  // ─── the store ─────────────────────────────────────────

  function load() {
    fs.mkdirSync(baseDir, { recursive: true });
    const { data, error } = fsSafe.readJsonWithRecovery(storeFile);
    if (error) log('warn', `could not read ${storeFile}`);
    store = core.pruneSessions(data || core.emptyStore(), now(), Infinity);
  }

  function save() {
    try {
      fsSafe.writeFileAtomic(storeFile, `${JSON.stringify(store, null, 2)}\n`);
    } catch (err) {
      log('warn', `could not write the sessions store: ${err.message}`);
    }
  }

  function record(id) {
    return core.getSession(store, id);
  }

  function update(id, patch) {
    store = core.updateSession(store, id, { ...patch, updatedAt: iso() });
    save();
  }

  function sessionDir(id) {
    return path.join(baseDir, id);
  }

  // ─── events ────────────────────────────────────────────

  function nextSeq(id) {
    if (!seqs.has(id)) {
      let last = 0;
      try {
        const events = core.parseEventLog(fs.readFileSync(path.join(sessionDir(id), 'events.jsonl'), 'utf8'));
        if (events.length) last = Number(events[events.length - 1].seq) || events.length;
      } catch { /* no log yet */ }
      seqs.set(id, last);
    }
    seqs.set(id, seqs.get(id) + 1);
    return seqs.get(id);
  }

  /** Log an event, fold it into the status, and hand it to the session's host. */
  function emit(id, event) {
    const rec = record(id);
    if (!rec) return null;
    const full = { seq: nextSeq(id), at: iso(), sessionId: id, ...event };
    try {
      fs.mkdirSync(sessionDir(id), { recursive: true });
      fs.appendFileSync(path.join(sessionDir(id), 'events.jsonl'), `${JSON.stringify(full)}\n`);
    } catch (err) {
      log('warn', `could not log an event of ${id}: ${err.message}`);
    }
    const status = core.nextStatus(rec.status, event);
    if (status !== rec.status) update(id, { status });
    for (const fn of listeners.get(rec.host) || []) {
      try { fn(full); } catch (err) { log('warn', `a ${rec.host} listener threw: ${err.message}`); }
    }
    return full;
  }

  function setLastError(id, reason, message) {
    update(id, { lastError: { reason, message } });
  }

  // ─── the socket and the relay (plan D8) ────────────────

  function ensureServer() {
    if (server) return Promise.resolve(socketPath);
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(runDir, 0o700); } catch (_) { /* Windows */ }
    const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    if (process.platform === 'win32') {
      socketPath = `\\\\.\\pipe\\frame-session-${tag}`;
    } else {
      socketPath = path.join(runDir, `s-${tag}.sock`);
      // sun_path is ~104 bytes on macOS: a long userData path would be cut.
      if (Buffer.byteLength(socketPath) > SOCKET_PATH_MAX) {
        const short = path.join(os.tmpdir(), `frame-session-${typeof process.getuid === 'function' ? process.getuid() : 'u'}`);
        fs.mkdirSync(short, { recursive: true, mode: 0o700 });
        try { fs.chmodSync(short, 0o700); } catch (_) { /* best effort */ }
        socketPath = path.join(short, `${tag}.sock`);
      }
      try { fs.unlinkSync(socketPath); } catch (_) { /* no stale socket */ }
    }
    return new Promise((resolve, reject) => {
      const s = net.createServer(onConnection);
      s.once('error', reject);
      s.listen(socketPath, () => {
        try { if (process.platform !== 'win32') fs.chmodSync(socketPath, 0o600); } catch (_) { /* best effort */ }
        server = s;
        resolve(socketPath);
      });
    });
  }

  function sessionForToken(tok) {
    for (const [t, id] of tokens) if (proto.tokensEqual(tok, t)) return id;
    return null;
  }

  function onConnection(conn) {
    conn.setEncoding('utf8');
    const reader = proto.createLineReader((msg) => {
      const id = sessionForToken(msg && msg.token);
      const v = proto.validateHostRequest(msg, id ? running.get(id).token : null);
      if (!v.ok) return conn.write(proto.encode(proto.hostError(msg && msg.id, v.error.code, v.error.message)));
      handle(id, v.request)
        .then((res) => { if (!conn.destroyed) conn.write(proto.encode(res)); })
        .catch((e) => { if (!conn.destroyed) conn.write(proto.encode(proto.hostError(v.request.id, 'internal', e.message))); });
    });
    conn.on('data', (d) => reader.feed(d));
    conn.on('error', () => {});
  }

  /** The tools the relay lists: the host's own. */
  function toolDefinitions(id) {
    const rec = record(id);
    return rec ? rec.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) : [];
  }

  async function handle(id, req) {
    if (req.type === 'hello') return proto.hostOk(req.id, { name: SERVER_NAME, version: SERVER_VERSION });
    if (req.type === 'list') return proto.hostOk(req.id, toolDefinitions(id));
    return proto.hostError(req.id, 'unknown-tool', `No tool ${req.tool}`);
  }

  /** Copy the relay and its protocol out of the app (asar) so Frame's node can run them; only when changed. */
  function materialize() {
    fs.mkdirSync(relayDir, { recursive: true, mode: 0o700 });
    for (const [from, name] of [[RELAY_TEMPLATE, RELAY_FILE], [PROTOCOL_FILE, 'leadProtocol.js']]) {
      const source = fs.readFileSync(from, 'utf8');
      const target = path.join(relayDir, name);
      let current = null;
      try { current = fs.readFileSync(target, 'utf8'); } catch { /* not there yet */ }
      if (current !== source) fsSafe.writeFileAtomic(target, source);
    }
    return path.join(relayDir, RELAY_FILE);
  }

  /** This run's relay config: only the session's token in it, readable by the user alone. */
  function writeMcpConfig(id, token) {
    const file = path.join(sessionDir(id), 'mcp.json');
    const config = {
      mcpServers: {
        [claude.SERVER_KEY]: {
          type: 'stdio',
          command: nodePath,
          args: [materialize()],
          env: { ELECTRON_RUN_AS_NODE: '1', FRAME_SESSION_SOCKET: socketPath, FRAME_SESSION_TOKEN: token },
        },
      },
    };
    fs.mkdirSync(sessionDir(id), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch (_) { /* Windows */ }
    return file;
  }

  // ─── the CLI ───────────────────────────────────────────

  async function childEnv() {
    return { ...(await env()), MCP_TOOL_TIMEOUT: String(TOOL_WAIT_MS) };
  }

  /**
   * Whether the CLI is there and signed in, by its own `auth status`:
   * 'notInstalled' | 'signedOut' | 'signedIn' | 'unknown'. Only the parsed
   * verdict leaves this function; the output itself is never logged.
   */
  function authStatus(folder, envVars) {
    return new Promise((resolve) => {
      let child;
      let stdout = '';
      let settled = false;
      const finish = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
      const timer = setTimeout(() => { try { child && child.kill('SIGKILL'); } catch (_) { /* gone */ } finish('unknown'); }, AUTH_TIMEOUT_MS);
      try {
        child = spawn(command.file, [...command.args, ...claude.AUTH_STATUS_ARGS], { cwd: folder, env: envVars, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch (err) {
        finish(err && err.code === 'ENOENT' ? 'notInstalled' : 'unknown');
        return;
      }
      child.on('error', (err) => finish(err && err.code === 'ENOENT' ? 'notInstalled' : 'unknown'));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => { stdout += d; });
      child.on('close', () => finish(claude.parseAuthStatus(stdout)));
    });
  }

  function handleLine(id, line) {
    const r = running.get(id);
    if (!r) return;
    for (const ev of claude.decodeLine(line)) {
      if (ev.type === 'unknown') {
        if (!r.unknown.has(ev.key)) {
          r.unknown.add(ev.key);
          log('info', `session ${id}: the CLI sent a line Frame does not read (${ev.key}); ignored`);
        }
      } else if (ev.type === 'started') {
        if (!r.startedSeen) {
          r.startedSeen = true;
          emit(id, { type: 'started', model: ev.model });
        }
      } else if (ev.type === 'error') {
        const message = core.messageFor(ev.reason, ev.message);
        emit(id, { type: 'error', reason: ev.reason, message });
        setLastError(id, ev.reason, message);
        // Signed out: nothing more can happen in this process.
        if (ev.reason === 'signedOut') endInput(r);
      } else {
        emit(id, ev);
      }
    }
  }

  function endInput(r) {
    try { r.child.stdin.end(); } catch (_) { /* gone */ }
  }

  function onExit(id, r, code, signal) {
    if (running.get(id) !== r) return;
    running.delete(id);
    tokens.delete(r.token);
    if (code !== 0) log('warn', `session ${id}: claude exited (${signal || code}) ${r.stderr.trim().slice(-500)}`);
    if (record(id) && record(id).status !== 'stopped') emit(id, { type: 'stopped', reason: 'exited' });
  }

  /** Spawn the session's process. → `{ ok: true }` or a failure; the first stdin line is the caller's. */
  async function launch(id, { resume }) {
    const rec = record(id);
    const envVars = await childEnv();
    await ensureServer();
    const token = proto.generateToken();
    const mcpConfigPath = writeMcpConfig(id, token);
    const argv = [...command.args, ...claude.args({
      sessionId: id,
      resume,
      mcpConfigPath,
      hostTools: rec.tools.map((t) => t.name),
      allow: rec.policy.allow,
      deny: rec.policy.deny,
    })];
    let child;
    try {
      child = spawn(command.file, argv, { cwd: rec.folder, env: envVars, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return core.failure(err && err.code === 'ENOENT' ? 'notInstalled' : 'exited', err && err.message);
    }
    const spawned = await new Promise((resolve) => {
      child.once('spawn', () => resolve(null));
      child.once('error', (err) => resolve(err));
    });
    if (spawned) return core.failure(spawned.code === 'ENOENT' ? 'notInstalled' : 'exited', spawned.message);

    const r = { child, token, startedSeen: false, unknown: new Set(), stderr: '' };
    running.set(id, r);
    tokens.set(token, id);
    const reader = proto.createLineReader((line) => handleLine(id, line), {
      maxLine: MAX_STDOUT_LINE,
      onError: (e) => log('warn', `session ${id}: unreadable CLI output (${e.message})`),
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => reader.feed(d));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { r.stderr = (r.stderr + d).slice(-STDERR_TAIL); });
    child.stdin.on('error', () => {}); // the CLI went away mid-write; its exit says so
    child.on('exit', (code, signal) => onExit(id, r, code, signal));
    return { ok: true };
  }

  function writeUser(id, text) {
    running.get(id).child.stdin.write(claude.encodeUserMessage(text));
    emit(id, { type: 'user', text });
  }

  // ─── the host API ──────────────────────────────────────

  /**
   * Start a session: `{ host, folder, prompt, tools?, policy? }` →
   * `{ ok: true, sessionId }` or `{ ok: false, reason, message }`. Events
   * reach the host's `subscribe` listener from the first one on.
   */
  async function start(request) {
    const v = core.validateStart(request);
    if (!v.ok) return v;
    const { host, folder, prompt, tools, policy } = v.start;
    if (!isDirectory(folder)) return core.failure('folderMissing');
    const auth = await authStatus(folder, await childEnv());
    if (auth === 'notInstalled' || auth === 'signedOut') return core.failure(auth);

    const id = randomUUID();
    const at = iso();
    store = core.addSession(store, id, { host, tool: 'claude', folder, createdAt: at, updatedAt: at, status: 'idle', tools, policy, lastError: null });
    save();
    let launched;
    try {
      launched = await launch(id, { resume: false });
    } catch (err) {
      launched = core.failure('exited', err.message);
    }
    if (!launched.ok) {
      update(id, { status: 'stopped', lastError: { reason: launched.reason, message: launched.message } });
      return launched;
    }
    writeUser(id, prompt);
    return { ok: true, sessionId: id };
  }

  /** The next user message, after a turn has ended. */
  function send(id, text) {
    const rec = record(id);
    if (!rec) return core.failure('unknownSession');
    if (typeof text !== 'string' || !text.trim()) return core.failure('badRequest', 'text', { field: 'text' });
    if (!running.has(id)) return core.failure('notRunning');
    if (rec.status === 'working') return core.failure('busy');
    writeUser(id, text);
    return { ok: true };
  }

  /** Every event of `host`'s sessions, as they happen. → unsubscribe. */
  function subscribe(host, listener) {
    if (!listeners.has(host)) listeners.set(host, new Set());
    listeners.get(host).add(listener);
    return () => { const set = listeners.get(host); if (set) set.delete(listener); };
  }

  function get(id) {
    const rec = record(id);
    return rec ? { ...core.publicSession(id, rec), running: running.has(id) } : null;
  }

  /** A host's sessions (every session without a host), most recently active first. */
  function list(host) {
    return Object.keys(store.sessions)
      .map((id) => get(id))
      .filter((s) => s && (!host || s.host === host))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  /** A session's events, from its log, to redraw it without the CLI. */
  function events(id) {
    if (!record(id)) return [];
    try {
      return core.parseEventLog(fs.readFileSync(path.join(sessionDir(id), 'events.jsonl'), 'utf8'));
    } catch {
      return [];
    }
  }

  /** End every session process and the socket. */
  function close() {
    for (const r of running.values()) {
      try { r.child.kill('SIGTERM'); } catch (_) { /* gone */ }
    }
    if (server) {
      try { server.close(); } catch (_) { /* closed */ }
      server = null;
    }
    if (socketPath && process.platform !== 'win32') try { fs.unlinkSync(socketPath); } catch (_) { /* gone */ }
  }

  load();

  return {
    start,
    send,
    subscribe,
    get,
    list,
    events,
    close,
    get socketPath() { return socketPath; },
  };
}

module.exports = { createAgentSessionHost, TOOL_WAIT_MS, SERVER_NAME };
