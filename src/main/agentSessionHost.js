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
/** An idle session's CLI exits once its input ends; this long, then SIGTERM. */
const STOP_GRACE_MS = 3000;
const STDERR_TAIL = 4096;
const STOPPED_MESSAGE = 'The session stopped.';

/** The tool the CLI asks through (--permission-prompt-tool); listed for the CLI, hidden from the model. */
const PERMISSION_TOOL_DEFINITION = {
  name: claude.PERMISSION_TOOL,
  description: 'Answers Claude Code permission prompts and questions for this session.',
  inputSchema: {
    type: 'object',
    properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
    required: ['tool_name', 'input'],
  },
};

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
  const running = new Map();   // sessionId → { child, token, startedSeen, unknown: Set, stderr, stopReason?, stopping?, endedFor? }
  const resuming = new Map();  // sessionId → Promise of a resume in flight
  const tokens = new Map();    // token → sessionId
  const listeners = new Map(); // host → Set<listener>
  const seqs = new Map();      // sessionId → last seq written
  let server = null;
  let socketPath = null;

  // ─── the store ─────────────────────────────────────────

  /**
   * Read the store; drop sessions idle for 90 days with their folders; and
   * stop what the last run left running (a crash, or a quit that could not
   * write): no process survives a restart.
   */
  function load() {
    fs.mkdirSync(baseDir, { recursive: true });
    const { data, error } = fsSafe.readJsonWithRecovery(storeFile);
    if (error) log('warn', `could not read ${storeFile}`);
    const pruned = core.pruneSessions(data || core.emptyStore(), now());
    for (const name of fs.readdirSync(baseDir)) {
      if (core.isSessionId(name) && !pruned.sessions[name]) {
        try { fs.rmSync(path.join(baseDir, name), { recursive: true, force: true }); } catch (_) { /* best effort */ }
      }
    }
    const { store: settled, settled: ids } = core.settleOnLoad(pruned);
    store = settled;
    save();
    for (const id of ids) {
      removeMcpConfig(id);
      emit(id, { type: 'stopped', reason: 'quit' });
    }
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
  /**
   * The tools the relay lists: the host's own, and the permission tool. The
   * CLI calls that one through --permission-prompt-tool; --disallowedTools
   * keeps it out of the model's hands (plan D9).
   */
  function toolDefinitions(id) {
    const rec = record(id);
    const own = rec ? rec.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) : [];
    return [...own, PERMISSION_TOOL_DEFINITION];
  }

  /**
   * Hold a relay call until the host answers it: the event goes out with a
   * request id, and `answer*` resolves the call with the host message.
   */
  function waitForHost(id, kind, event, extra = {}) {
    const r = running.get(id);
    if (!r) return Promise.resolve(proto.hostError(null, 'stopped', STOPPED_MESSAGE));
    const requestId = randomUUID();
    return new Promise((resolve) => {
      r.pending.set(requestId, { kind, resolve, ...extra });
      emit(id, { ...event, requestId });
    });
  }

  async function handle(id, req) {
    if (req.type === 'hello') return proto.hostOk(req.id, { name: SERVER_NAME, version: SERVER_VERSION });
    if (req.type === 'list') return proto.hostOk(req.id, toolDefinitions(id));
    const withId = (res) => ({ ...res, id: req.id });
    if (req.tool === claude.PERMISSION_TOOL) {
      const asked = claude.permissionRequest(req.args);
      if (asked.kind === 'question') {
        return withId(await waitForHost(id, 'question', { type: 'question', toolUseId: asked.toolUseId, questions: asked.questions }, { input: req.args.input }));
      }
      if (asked.kind === 'permission') {
        return withId(await waitForHost(id, 'permission', { type: 'permission', toolUseId: asked.toolUseId, tool: asked.tool, input: asked.input }, { input: asked.input }));
      }
      return proto.hostError(req.id, 'bad-request', 'The permission prompt named no tool.');
    }
    const rec = record(id);
    if (rec && rec.tools.some((t) => t.name === req.tool)) {
      return withId(await waitForHost(id, 'tool_call', { type: 'tool_call', name: req.tool, input: req.args }));
    }
    return proto.hostError(req.id, 'unknown-tool', `No tool ${req.tool}`);
  }

  /** Answer every call still waiting on the host, so the relay is never left hanging: the session stopped. */
  function settlePending(r) {
    for (const p of r.pending.values()) {
      p.resolve(p.kind === 'tool_call'
        ? proto.hostError(null, 'stopped', STOPPED_MESSAGE)
        : proto.hostOk(null, claude.permissionReply({ allow: false, message: STOPPED_MESSAGE })));
    }
    r.pending.clear();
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

  /** A stopped session's token is dead; its config goes with it. */
  function removeMcpConfig(id) {
    try { fs.unlinkSync(path.join(sessionDir(id), 'mcp.json')); } catch (_) { /* gone */ }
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
        if (ev.reason === 'signedOut') {
          r.endedFor = 'signedOut';
          endInput(r);
        }
      } else {
        emit(id, ev);
      }
    }
  }

  function endInput(r) {
    try { r.child.stdin.end(); } catch (_) { /* gone */ }
  }

  function kill(r) {
    try { r.child.kill('SIGTERM'); } catch (_) { /* gone */ }
  }

  /** Forget a process: its token stops working and its relay config goes. */
  function detach(id, r) {
    running.delete(id);
    tokens.delete(r.token);
    clearTimeout(r.killTimer);
    settlePending(r);
    removeMcpConfig(id);
  }

  /**
   * The process ended. Asked to (stop, quit): say so. Ended after an error
   * already reported (signed out): just stopped. Otherwise it died on its
   * own: an `exited` error with a sentence, and the session stays resumable.
   */
  function onExit(id, r, code, signal) {
    if (running.get(id) !== r) return;
    detach(id, r);
    if (r.stopReason) {
      emit(id, { type: 'stopped', reason: r.stopReason });
      return;
    }
    if (!r.endedFor) {
      const message = core.messageFor('exited', signal || code);
      log('warn', `session ${id}: claude exited (${signal || code}) ${r.stderr.trim().slice(-500)}`);
      emit(id, { type: 'error', reason: 'exited', message });
      setLastError(id, 'exited', message);
    }
    emit(id, { type: 'stopped', reason: 'exited' });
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
      mode: rec.policy.mode,
      instructions: rec.instructions,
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

    const r = { child, token, startedSeen: false, unknown: new Set(), stderr: '', pending: new Map() };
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

  function writeUser(id, text, options = {}) {
    const { event, sent } = core.userMessage(text, options);
    running.get(id).child.stdin.write(claude.encodeUserMessage(sent));
    emit(id, event);
  }

  // ─── the host API ──────────────────────────────────────

  /** The folder is there and the CLI is installed and signed in → null, or the failure to return. */
  async function preflight(folder) {
    if (!isDirectory(folder)) return core.failure('folderMissing');
    const auth = await authStatus(folder, await childEnv());
    if (auth === 'notInstalled' || auth === 'signedOut') return core.failure(auth);
    return null;
  }

  /**
   * Start a session: `{ host, folder, prompt, tools?, policy?, instructions?, origin? }` →
   * `{ ok: true, sessionId }` or `{ ok: false, reason, message }`. Events
   * reach the host's `subscribe` listener from the first one on.
   */
  async function start(request) {
    const v = core.validateStart(request);
    if (!v.ok) return v;
    const { host, folder, prompt, tools, policy, instructions } = v.start;
    const refused = await preflight(folder);
    if (refused) return refused;

    const id = randomUUID();
    const at = iso();
    store = core.addSession(store, id, { host, tool: 'claude', folder, createdAt: at, updatedAt: at, status: 'idle', tools, policy, instructions, lastError: null });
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
    writeUser(id, prompt, { origin: request.origin });
    return { ok: true, sessionId: id };
  }

  /**
   * The next message, after a turn has ended. `origin` marks one the host
   * wrote itself; `preface` goes to the agent in front of the text and is not
   * logged (agentSessionCore.userMessage).
   */
  function send(id, text, options = {}) {
    const rec = record(id);
    if (!rec) return core.failure('unknownSession');
    if (typeof text !== 'string' || !text.trim()) return core.failure('badRequest', 'text', { field: 'text' });
    if (!running.has(id)) return core.failure('notRunning');
    if (rec.status === 'working') return core.failure('busy');
    writeUser(id, text, options);
    return { ok: true };
  }

  /**
   * Stop a session's process. Idle: its input ends and the CLI exits on its
   * own (SIGTERM after a grace period). Working: SIGTERM now — the CLI keeps
   * the conversation, and a resume continues it. → `{ ok: true }` once it is
   * gone.
   */
  function stop(id) {
    const rec = record(id);
    if (!rec) return Promise.resolve(core.failure('unknownSession'));
    const r = running.get(id);
    if (!r) return Promise.resolve({ ok: true });
    if (r.stopping) return r.stopping;
    r.stopReason = 'host';
    r.stopping = new Promise((resolve) => {
      r.child.once('exit', () => resolve({ ok: true }));
      if (rec.status === 'working') {
        kill(r);
      } else {
        endInput(r);
        r.killTimer = setTimeout(() => kill(r), STOP_GRACE_MS);
      }
    });
    return r.stopping;
  }

  /**
   * Continue a stopped session in a new process (`--resume`): its earlier
   * turns are the CLI's, its events Frame's. The session is idle until the
   * host sends the next message. A running session is left as it is.
   * `refresh` ({ tools?, policy? }) replaces what the session was started
   * with: Frame may have been updated since.
   */
  function resume(id, refresh = {}) {
    if (resuming.has(id)) return resuming.get(id);
    const job = (async () => {
      const rec = record(id);
      if (!rec) return core.failure('unknownSession');
      if (running.has(id)) return { ok: true };
      const v = core.validateRefresh(refresh);
      if (!v.ok) return v;
      const refused = await preflight(rec.folder);
      if (refused) return refused;
      if (Object.keys(v.patch).length) update(id, v.patch);
      let launched;
      try {
        launched = await launch(id, { resume: true });
      } catch (err) {
        launched = core.failure('exited', err.message);
      }
      if (!launched.ok) {
        setLastError(id, launched.reason, launched.message);
        return launched;
      }
      update(id, { lastError: null });
      emit(id, { type: 'resumed' });
      return { ok: true };
    })();
    resuming.set(id, job);
    job.finally(() => resuming.delete(id));
    return job;
  }

  /**
   * Log an event of the host's own (`{ type: 'host', name, data }`) among the
   * session's, so a view redraws it in its place. The agent never sees it; a
   * stopped session takes them too.
   */
  function annotate(id, name, data) {
    if (!record(id)) return core.failure('unknownSession');
    const event = core.hostEvent(name, data);
    if (!event) return core.failure('badRequest', 'name', { field: 'name' });
    emit(id, event);
    return { ok: true };
  }

  /** Every event of `host`'s sessions, as they happen. → unsubscribe. */
  function subscribe(host, listener) {
    if (!listeners.has(host)) listeners.set(host, new Set());
    listeners.get(host).add(listener);
    return () => { const set = listeners.get(host); if (set) set.delete(listener); };
  }

  /** The call waiting under `requestId`, if it is of `kind`; else the failure to return. */
  function takePending(id, requestId, kind) {
    if (!record(id)) return { failure: core.failure('unknownSession') };
    const r = running.get(id);
    const p = r && r.pending.get(requestId);
    if (!p || p.kind !== kind) return { failure: core.failure('unknownRequest') };
    r.pending.delete(requestId);
    return { pending: p };
  }

  /** Answer a host tool call: `{ result }` (a string, or a value sent as JSON) or `{ error }` (a message). */
  function answerToolCall(id, requestId, answer) {
    const { pending, failure } = takePending(id, requestId, 'tool_call');
    if (failure) return failure;
    const a = answer && typeof answer === 'object' ? answer : {};
    const isError = a.error !== undefined && a.error !== null;
    emit(id, { type: 'answer', requestId, kind: 'tool_call', isError });
    pending.resolve(isError ? proto.hostError(null, 'failed', String(a.error)) : proto.hostOk(null, a.result === undefined ? '' : a.result));
    return { ok: true };
  }

  /** Answer a permission request: allow runs the tool as the agent asked, deny tells it `message`. */
  function answerPermission(id, requestId, { allow = false, message } = {}) {
    const { pending, failure } = takePending(id, requestId, 'permission');
    if (failure) return failure;
    emit(id, { type: 'answer', requestId, kind: 'permission', allow: Boolean(allow) });
    pending.resolve(proto.hostOk(null, claude.permissionReply({ allow: Boolean(allow), message, input: pending.input })));
    return { ok: true };
  }

  /**
   * Answer a question: `{ [question text]: label | label[] }`. Null means the
   * user would not answer, and the agent goes on without.
   */
  function answerQuestion(id, requestId, answers) {
    const { pending, failure } = takePending(id, requestId, 'question');
    if (failure) return failure;
    const given = answers && typeof answers === 'object' ? answers : null;
    emit(id, { type: 'answer', requestId, kind: 'question', answers: given });
    pending.resolve(proto.hostOk(null, claude.questionReply(pending.input, given)));
    return { ok: true };
  }

  function get(id) {
    const rec = record(id);
    if (!rec) return null;
    const r = running.get(id);
    const pending = r ? [...r.pending].map(([requestId, p]) => ({ requestId, kind: p.kind })) : [];
    return { ...core.publicSession(id, rec), running: Boolean(r), pending };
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

  /**
   * Frame is quitting: end every process and record it now — the app will
   * not wait for their exits. Each session stays resumable.
   */
  function close() {
    for (const [id, r] of [...running]) {
      kill(r);
      detach(id, r);
      emit(id, { type: 'stopped', reason: 'quit' });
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
    stop,
    resume,
    answerToolCall,
    answerPermission,
    answerQuestion,
    annotate,
    subscribe,
    get,
    list,
    events,
    close,
    get socketPath() { return socketPath; },
  };
}

module.exports = { createAgentSessionHost, TOOL_WAIT_MS, SERVER_NAME };
