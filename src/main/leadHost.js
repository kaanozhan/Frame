/**
 * leadHost — the Chief's host, one per machine (lead-agent spec, T07).
 *
 * Runs unchanged in the desktop main process and in Frame Server; everything
 * machine-specific comes in through an adapter (src/main/leadManager.js on
 * the desktop, src/server/lead.js on a server). It owns all Chief state —
 * tokens, delivery queues, approvals, modes — so the Chief's Claude session
 * holds nothing and can be cleared or restarted at any time (plan D20).
 *
 *   Claude ─stdio─ lead-mcp.js ─socket+token─ leadHost ─adapter─ PTYs
 *
 * A Chief is either a terminal (the line above) or a conversation on Frame's
 * own screen (chief-chat-screen): then it is registered with an `inbox`
 * instead of a token, its tools come in through `callTool`, and what Frame
 * writes into a Chief goes to the inbox, not to a terminal. Every rule below
 * is the same for both.
 *
 * Tools are a registry (`name → { description, inputSchema, approval, run }`)
 * so the work-queue spec adds tools without touching dispatch (D19).
 * Approvals are generic records shown as one "Chief wants to …" card.
 *
 * adapter = {
 *   listTerminals(projectPath)  → [{ id, projectPath, workspace, cwd, home?, lead?, name? }]   (name: the one Frame's window shows)
 *   workspaceName?(projectPath, workspaceId) → string|null             (as the sidebar shows it; main is rules.MAIN_WORKSPACE_NAME)
 *   status(id)                  → { status, agent, kind?, msg? }       (ptyManager.agentStatus)
 *   pasteMode(id)               → boolean
 *   lastUserInputAt(id)         → epoch ms | null
 *   readScreen(id, lines, { full, dropDim }) → Promise<string|null>   (full: the whole screen, not up to the cursor; dropDim: without dim cells)
 *   transcriptFor(id)           → Promise<string|null>                (a .jsonl path)
 *   write(id, data)
 *   orchestrationIds(projectPath) → Iterable<id>                       (conductor lanes, read-only)
 *   createTerminal?(opts)       → Promise<id>      { projectPath, cwd, name, assignment } — visible to the user (work-queue)
 *   onApprovalsChanged?(chief, pending[])                              (UI: show / clear cards)
 *   queue?                      → { load(projectPath), change(projectPath, fn) }  this machine's work queue (work-queue)
 *   setTaskStatus?(projectPath, taskId, status)                        (work-queue: a started task goes in_progress)
 *   onAnswered?(chief, { target, question, answer })                   (a full-auto answer: tell the user)
 *   onApprovalSettled?(chief, record)                                  (an approval ended: decided, or cancelled with its `reason`)
 *   createTask?(projectPath, task) → task | Promise<task>              (delegation: a task in this machine's tasks.json)
 * }
 */

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const rules = require('../shared/leadRules');
const { LINK } = require('../shared/chiefLink');
const proto = require('../shared/leadProtocol');
const programStatus = require('../shared/programStatus');
const transcript = require('../shared/leadTranscript');
const promptAnswer = require('../shared/promptAnswer');

const SERVER_NAME = 'frame-lead';
const SERVER_VERSION = '1.0.0';
const MCP_SERVER_KEY = 'frame-lead';
const ALLOWED_TOOLS = `mcp__${MCP_SERVER_KEY}__*`;
const INSTRUCTIONS_LIMIT = 4096;

const PASTE_SETTLE_MS = 350;   // paste → Enter: proven against Claude's TUI
const NEXT_SEND_MAX_MS = 2000; // after a delivery, wait for the status to leave ready, at most this long
const POLL_MS = 500;
const DEFAULT_READ_LINES = 60;
const MAX_READ_LINES = 400;
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const DEFAULT_SEND_WAIT_S = 60;
const MAX_WAIT_S = 300;
const SOCKET_PATH_MAX = 100;
const TERMINAL_CAP = 9;            // per workspace; the Chief is outside it
const SHELL_READY_MAX_MS = 6000;   // a new terminal's shell, before the CLI is typed
const AGENT_READY_MAX_MS = 120000; // the CLI, before the prompt is pasted
const WAITING_START_MAX_MS = 30 * 60 * 1000; // a start question the user has not answered yet
const SETUP_MAX_MS = 15 * 60 * 1000; // a new workspace's setup script, before the agent starts
const SETUP_START_MS = 3000;          // …and how long it may take to show as running
const NOTE_POLL_MS = 1000;   // event notes: how often a running Chief's terminals are looked at
const NOTE_BATCH_MS = 3000;  // changes this close together go out as one note
const ANSWER_CONFIRM_MS = 5000; // after the keys: the status leaves approval, or the prompt changes
const ANSWER_QUIET_MAX_MS = 60000; // how long an answer waits for the user to stop typing there
const KEY_GAP_MS = 150;            // between arrow keys
const ENTER_GAP_MS = 300;          // before Enter
const DRAFT_RECHECK_MS = 1500;     // a note waiting on the user's unsent draft in the Chief looks again this often

const TEMPLATE_DIR = path.join(__dirname, '../templates/lead');
const PROTOCOL_FILE = path.join(__dirname, '../shared/leadProtocol.js');

function shellQuote(s, platform = process.platform) {
  if (platform === 'win32') return `"${String(s).replace(/"/g, '\\"')}"`;
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function readTail(file, bytes = TRANSCRIPT_TAIL_BYTES) {
  let fd = null;
  try {
    const st = fs.statSync(file);
    const n = Math.min(st.size, bytes);
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, st.size - n);
    return { text: buf.toString('utf8'), fromMiddle: st.size > n };
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch (_) { /* closed */ }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Resolves null after `ms` without keeping the process alive — the "at most this long" side of a race. */
const expire = (ms) => new Promise((r) => { const t = setTimeout(() => r(null), ms); if (t.unref) t.unref(); });

/**
 * The live context appended to CHIEF.md in the Chief's instructions. It names
 * no send mode: instructions are read once at start, and the mode can change
 * mid-session — terminals_list reports the current one
 * (chief-single-point-of-contact T03).
 */
function sessionBlock({ projectPath, machineLabel, chat = false }) {
  return `\n\n## This session\n\n- Project: ${projectPath}\n- Machine: ${machineLabel}\n- Send mode: terminals_list reports it; it can change during the session.\n${chat ? CHAT_BLOCK : ''}`;
}

/** What is different for a Chief the user talks to on Frame's own screen (chief-chat-screen). */
const CHAT_BLOCK = `- The user reads you on Frame's Chief screen, not in a terminal. Your replies are drawn as Markdown: short paragraphs and lists, no tables wider than three columns.
- Each tool call already shows there as one line, and each action that waits on the user as a card with every detail. Do not announce or repeat them.
- A terminal written as \`workspaceName · name\` becomes a link the user can click; write it exactly so.
- File edits are off in this conversation, and any other tool that is not read-only asks the user. Delegate instead.
- The user can write while you work; those messages arrive together as your next turn. A rejection may say what they want instead: do that.
`;

/**
 * @param {object} o
 * @param {string} o.machine      this machine's key: 'desktop' or a server key
 * @param {string} [o.machineLabel]
 * @param {object} o.adapter
 * @param {string} [o.homeDir]    where ~/.frame lives (tests, Frame Server's own home)
 * @param {string} [o.nodePath]   binary that runs lead-mcp.js (FRAME_NODE)
 * @param {object} [o.logger]
 * @param {object} [o.timing]   pacing overrides (tests): pollMs, notePollMs, noteBatchMs, …
 */
function createLeadHost({ machine, machineLabel = null, adapter, homeDir = os.homedir(), nodePath = process.execPath, logger = null, timing = {} } = {}) {
  if (!adapter) throw new Error('leadHost needs an adapter');
  // Pacing; tests shorten it (test/leadHost.test.js), Frame uses the defaults.
  const T = {
    pasteSettleMs: PASTE_SETTLE_MS, nextSendMaxMs: NEXT_SEND_MAX_MS, pollMs: POLL_MS,
    notePollMs: NOTE_POLL_MS, noteBatchMs: NOTE_BATCH_MS, answerConfirmMs: ANSWER_CONFIRM_MS,
    keyGapMs: KEY_GAP_MS, enterGapMs: ENTER_GAP_MS, draftRecheckMs: DRAFT_RECHECK_MS,
    setupMaxMs: SETUP_MAX_MS, setupStartMs: SETUP_START_MS,
    ...timing
  };
  const log = (lvl, msg) => { try { logger && logger[lvl] && logger[lvl]('lead', msg); } catch (_) { /* logging is best effort */ } };

  const frameDir = path.join(homeDir, '.frame');
  const runDir = path.join(frameDir, 'run');
  const modesFile = path.join(frameDir, 'lead.json');

  const chiefs = new Map();          // token → chief { token, chiefId, projectPath }
  const byChiefId = new Map();       // chiefId → chief
  let queues = new Map();            // targetId → [item]
  const pumping = new Set();         // targetIds with a pump running
  let approvals = rules.createApprovals();
  const approvalWaiters = new Map(); // approval id → [resolve]
  let server = null;
  let socketPath = null;
  let stopped = false;

  // ─── modes (D10) ───────────────────────────────────────

  // ~/.frame/lead.json: { modes: { [projectPath]: mode }, notes: { [projectPath]: false } }
  function readStore() {
    try {
      const d = JSON.parse(fs.readFileSync(modesFile, 'utf8')) || {};
      const obj = (v) => (v && typeof v === 'object' ? v : {});
      return { modes: obj(d.modes), notes: obj(d.notes) };
    } catch (_) {
      return { modes: {}, notes: {} };
    }
  }

  function writeStore(store) {
    fs.mkdirSync(frameDir, { recursive: true });
    const tmp = `${modesFile}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`);
    fs.renameSync(tmp, modesFile);
  }

  function getMode(projectPath) {
    return rules.normalizeMode(readStore().modes[projectPath]);
  }

  function setMode(projectPath, mode) {
    const store = readStore();
    store.modes[projectPath] = rules.normalizeMode(mode);
    writeStore(store);
    return store.modes[projectPath];
  }

  /** Event notes into the Chief: on unless turned off for the project on this machine (chief-single-point-of-contact T06). */
  function getNotes(projectPath) {
    return readStore().notes[projectPath] !== false;
  }

  function setNotes(projectPath, on) {
    const store = readStore();
    if (on) delete store.notes[projectPath]; else store.notes[projectPath] = false;
    writeStore(store);
    return !!on;
  }

  // ─── socket (D8) ───────────────────────────────────────

  function ensureServer() {
    if (server) return Promise.resolve(socketPath);
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(runDir, 0o700); } catch (_) { /* Windows */ }
    const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    if (process.platform === 'win32') {
      socketPath = `\\\\.\\pipe\\frame-lead-${tag}`;
    } else {
      socketPath = path.join(runDir, `lead-${tag}.sock`);
      // sun_path is ~104 bytes on macOS (108 on Linux); a long home (Frame
      // Server, tests) would be silently truncated. Fall back to a short,
      // private directory under the system temp dir.
      if (Buffer.byteLength(socketPath) > SOCKET_PATH_MAX) {
        const short = path.join(os.tmpdir(), `frame-lead-${typeof process.getuid === 'function' ? process.getuid() : 'u'}`);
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

  function chiefForToken(tok) {
    for (const [t, chief] of chiefs) if (proto.tokensEqual(tok, t)) return chief;
    return null;
  }

  function onConnection(conn) {
    conn.setEncoding('utf8');
    let linked = null; // the Chief whose session is on this connection
    const link = (chief) => {
      if (linked === chief) return;
      if (linked) linked.conns -= 1;
      linked = chief;
      if (chief) { chief.conns += 1; chief.linkedOnce = true; }
    };
    const reader = proto.createLineReader((msg) => {
      const chief = chiefForToken(msg && msg.token);
      const v = proto.validateHostRequest(msg, chief ? chief.token : null);
      if (!v.ok) return conn.write(proto.encode(proto.hostError(msg && msg.id, v.error.code, v.error.message)));
      link(chief);
      handle(chief, v.request)
        .then((res) => { if (!conn.destroyed) conn.write(proto.encode(res)); })
        .catch((e) => { if (!conn.destroyed) conn.write(proto.encode(proto.hostError(v.request.id, 'internal', e.message))); });
    });
    conn.on('data', (d) => reader.feed(d));
    conn.on('error', () => {});
    conn.on('close', () => link(null));
  }

  async function handle(chief, req) {
    if (req.type === 'hello') return proto.hostOk(req.id, { name: SERVER_NAME, version: SERVER_VERSION, instructions: instructionsFor(chief) });
    if (req.type === 'list') return proto.hostOk(req.id, toolDefinitions());
    const tool = registry.get(req.tool);
    if (!tool) return proto.hostError(req.id, 'unknown-tool', `No tool ${req.tool}`);
    const result = await tool.run(chief, req.args || {}, toolContext(chief));
    return proto.hostOk(req.id, result);
  }

  function instructionsFor(chief) {
    const out = instructions(chief.projectPath);
    return out.length <= INSTRUCTIONS_LIMIT ? out : out.slice(0, INSTRUCTIONS_LIMIT);
  }

  /** The Chief's role text: CHIEF.md and this session's facts. Only a terminal Chief's travels as MCP instructions, which are cut at a limit. */
  function instructions(projectPath, { chat = false } = {}) {
    let role = '';
    try { role = fs.readFileSync(path.join(TEMPLATE_DIR, 'CHIEF.md'), 'utf8'); } catch (_) { role = '# Role: Chief\n'; }
    return role + sessionBlock({ projectPath, machineLabel: machineLabel || machine, chat });
  }

  // ─── terminals ─────────────────────────────────────────

  function inScope(chief) {
    const all = (adapter.listTerminals(chief.projectPath) || []).map((t) => ({ machine, ...t }));
    return rules.scopeFilter(all, { projectPath: chief.projectPath, machine, chiefId: chief.chiefId });
  }

  function findInScope(chief, id) {
    return inScope(chief).find((t) => t.id === id) || null;
  }

  function orchestrationSet(projectPath) {
    try { return new Set(adapter.orchestrationIds ? adapter.orchestrationIds(projectPath) || [] : []); } catch (_) { return new Set(); }
  }

  /** The inbox of a Chief that is a conversation, or null for a terminal (chief-chat-screen). */
  function inboxOf(id) {
    const chief = byChiefId.get(id);
    return (chief && chief.inbox) || null;
  }

  function statusOf(id) {
    const inbox = inboxOf(id);
    if (inbox) return { status: inbox.ready() ? rules.STATUS.READY : rules.STATUS.WORKING, agent: 'claude' };
    try { return adapter.status(id) || { status: rules.STATUS.UNKNOWN, agent: null }; } catch (_) { return { status: rules.STATUS.UNKNOWN, agent: null }; }
  }

  /** A workspace's name as Frame shows it, or null when unknown. */
  function workspaceNameOf(projectPath, workspaceId) {
    const ws = workspaceId || 'main';
    if (ws === 'main') return rules.MAIN_WORKSPACE_NAME;
    try { return (adapter.workspaceName && adapter.workspaceName(projectPath, ws)) || null; } catch (_) { return null; }
  }

  /**
   * One terminal as the Chief sees it: `id` is the handle every tool takes;
   * `name` and `workspaceName` are what the user sees on screen ("2nd
   * Terminal" in "violet"), so the Chief can say which terminal it means.
   */
  function describe(t, orch) {
    const s = statusOf(t.id);
    const workspace = t.workspace || 'main';
    const out = { id: t.id, name: t.name || null, workspace, workspaceName: workspaceNameOf(t.projectPath, workspace), cwd: t.cwd || null, agent: s.agent || null, process: s.foreground || null, status: s.status };
    if (s.kind) out.kind = s.kind;
    if (s.error) out.error = s.error;
    if (orch.has(t.id)) out.conductor = true;
    const q = queues.get(t.id);
    if (q && q.length) out.queued = q.length;
    return out;
  }

  async function activityOf(id) {
    let file = null;
    try { file = await adapter.transcriptFor(id); } catch (_) { file = null; }
    if (!file) return null;
    const tail = readTail(file);
    if (!tail) return null;
    return transcript.summarize(transcript.parseLines(tail.text, { fromMiddle: tail.fromMiddle }));
  }

  // ─── delivery (D14 / D15) ──────────────────────────────

  function settle(item, outcome) {
    if (item.settled) return;
    item.settled = true;
    item.outcome = outcome;
    for (const fn of item.waiters) fn(outcome);
    item.waiters = [];
  }

  /**
   * Queue one write for a target. `expectAgent` says the target ran an agent
   * when this was asked for — pass it from the request when delivery can come
   * much later (an approval), so a target whose agent exited meanwhile is
   * caught at delivery (T01). `system` marks Frame's own items.
   */
  function enqueueDelivery(chief, targetId, text, { expectAgent = undefined, system = false } = {}) {
    const agentNow = expectAgent === undefined ? !!statusOf(targetId).agent : !!expectAgent;
    const item = { chiefId: chief.chiefId, targetId, text, expectAgent: agentNow, system: !!system, settled: false, outcome: null, waiters: [] };
    item.done = new Promise((resolve) => item.waiters.push(resolve));
    queues = rules.enqueue(queues, targetId, item);
    pump(targetId);
    return item;
  }

  /** Whether Claude's input box in a terminal holds text the user typed (its dim placeholder does not count). Unreadable → false. */
  async function hasDraft(id) {
    if (inboxOf(id)) return false; // the message box on the screen is not where this lands
    let text = null;
    try { text = await adapter.readScreen(id, 40, { full: true, dropDim: true }); } catch (_) { text = null; }
    const box = promptAnswer.inputDraft(text);
    return !!(box && box.draft);
  }

  /** The delivery-time check (rules.deliveryRefusal) with this host's facts. */
  function recheck(item, s = statusOf(item.targetId)) {
    const chief = byChiefId.get(item.chiefId);
    if (!chief) return { code: 'cancelled', reason: 'The Chief that asked for this has stopped.' };
    const target = { id: item.targetId, ...s, pasteMode: !!inboxOf(item.targetId) || !!adapter.pasteMode(item.targetId) };
    return rules.deliveryRefusal(item, target, {
      chiefId: chief.chiefId,
      inScope: item.system || !!findInScope(chief, item.targetId),
      orchestrationIds: orchestrationSet(chief.projectPath)
    });
  }

  /** Write one item. False when a conversation could not take it just now; it is tried again. */
  async function deliver(item) {
    const inbox = inboxOf(item.targetId);
    if (inbox) return (await inbox.deliver(item.text)) !== false;
    const paste = !!adapter.pasteMode(item.targetId);
    adapter.write(item.targetId, paste ? programStatus.bracketedPaste(item.text) : item.text.replace(/[\r\n]+$/, ''));
    await sleep(T.pasteSettleMs);
    adapter.write(item.targetId, '\r');
    return true;
  }

  async function pump(targetId) {
    if (pumping.has(targetId)) return;
    pumping.add(targetId);
    try {
      while (!stopped) {
        const item = rules.head(queues, targetId);
        if (!item) break;
        const s = statusOf(targetId);
        if (s.status === rules.STATUS.ENDED) {
          const d = rules.dropTarget(queues, targetId);
          queues = d.queues;
          for (const it of d.dropped) settle(it, { outcome: 'cancelled', reason: 'The terminal closed before the message could be delivered.' });
          break;
        }
        const gate = rules.deliveryGate({ status: s.status, lastUserInputAt: inboxOf(targetId) ? null : adapter.lastUserInputAt(targetId), now: Date.now() });
        if (!gate.ok) {
          await sleep(gate.waitMs ? Math.min(gate.waitMs + 50, rules.USER_QUIET_MS) : T.pollMs);
          continue;
        }
        // The target may have changed since this was asked for (T01).
        const refusal = recheck(item, s);
        if (refusal) {
          settle(item, { outcome: 'cancelled', code: refusal.code, reason: refusal.reason });
          queues = rules.dequeue(queues, targetId);
          continue;
        }
        // Frame's own items into the Chief (notes, Start queue) never join a
        // message the user is still writing there, however long they pause.
        if (item.system && targetId === item.chiefId && await hasDraft(targetId)) {
          await sleep(T.draftRecheckMs);
          continue;
        }
        try {
          item.writing = true; // a note may no longer merge into it
          if (!await deliver(item)) {
            item.writing = false;
            await sleep(T.pollMs);
            continue;
          }
          settle(item, { outcome: 'delivered' });
        } catch (e) {
          settle(item, { outcome: 'cancelled', reason: `Delivery failed: ${e.message}` });
        }
        queues = rules.dequeue(queues, targetId);
        // Let the target pick it up before the next one goes in.
        const until = Date.now() + T.nextSendMaxMs;
        while (Date.now() < until && statusOf(targetId).status === rules.STATUS.READY) await sleep(100);
      }
    } finally {
      pumping.delete(targetId);
    }
  }

  // ─── approvals (D17) ───────────────────────────────────

  function notifyApprovals(chief) {
    if (!adapter.onApprovalsChanged || !chief) return;
    try {
      adapter.onApprovalsChanged(publicChief(chief), rules.pendingApprovals(approvals).filter((r) => r.chiefId === chief.chiefId));
    } catch (e) {
      log('warn', `approval notify failed: ${e.message}`);
    }
  }

  /** An approval ended, however it did: the adapter may keep a trace of it (chief-chat-screen T7). */
  function settled(chief, record) {
    if (!adapter.onApprovalSettled || !chief) return;
    try { adapter.onApprovalSettled(publicChief(chief), record); } catch (e) { log('warn', `approval trace failed: ${e.message}`); }
  }

  function requestApproval(chief, { action, target, summary, payload }) {
    const r = rules.requestApproval(approvals, { id: `ap-${crypto.randomBytes(6).toString('hex')}`, action, target, summary, payload, chiefId: chief.chiefId, at: Date.now() });
    approvals = rules.pruneApprovals(r.state);
    const record = r.record;
    const decided = new Promise((resolve) => approvalWaiters.set(record.id, [resolve]));
    notifyApprovals(chief);
    return { record, decided };
  }

  /** The user (or a second desktop) decided. First decision wins. */
  function decide(approvalId, { decision, text = null, reason = null } = {}) {
    const r = rules.decideApproval(approvals, approvalId, { decision, text, reason, at: Date.now() });
    if (!r.changed) return { ok: false, record: r.record || null };
    approvals = r.state;
    const waiters = approvalWaiters.get(approvalId) || [];
    approvalWaiters.delete(approvalId);
    for (const fn of waiters) fn(r.record);
    notifyApprovals(byChiefId.get(r.record.chiefId));
    settled(byChiefId.get(r.record.chiefId), r.record);
    return { ok: true, record: r.record };
  }

  /** A rejection as the Chief reads it, with what the user wrote. */
  function rejection(what, rec) {
    return { outcome: 'rejected', reason: rec.reason ? `${what} They say: ${rec.reason}` : what };
  }

  /**
   * The tool call returned `pending_approval` before the user decided: act on
   * the decision when it comes. A reason given with a late rejection has no
   * tool result left to travel in, so it goes into the Chief's session.
   */
  function whenDecided(chief, record, decided, go) {
    decided.then((r) => {
      if (r.status === 'approved' || r.status === 'edited') return go(r);
      if (r.status === 'rejected' && r.reason) enqueueDelivery(chief, chief.chiefId, `I rejected "${record.summary}": ${r.reason}`, { system: true });
      return null;
    }).catch(() => {});
  }

  function cancelWhere(pred, reason) {
    const c = rules.cancelApprovals(approvals, pred, { at: Date.now(), reason });
    if (!c.changed) return;
    approvals = c.state;
    const touched = new Set();
    for (const rec of c.cancelled) {
      const waiters = approvalWaiters.get(rec.id) || [];
      approvalWaiters.delete(rec.id);
      for (const fn of waiters) fn(rec);
      touched.add(rec.chiefId);
    }
    for (const id of touched) notifyApprovals(byChiefId.get(id));
    for (const rec of c.cancelled) settled(byChiefId.get(rec.chiefId), rec);
  }

  function pending(chiefId = null) {
    return rules.pendingApprovals(approvals).filter((r) => !chiefId || r.chiefId === chiefId);
  }

  // ─── event notes (chief-single-point-of-contact T06) ─────
  //
  // While a Chief is registered, its project's terminals on this machine are
  // looked at once a second. A change worth hearing about (rules.statusEvents)
  // is batched for a few seconds and goes into the Chief's session as one
  // `[Frame]` note through the normal delivery path — so it waits while the
  // Chief works or the user types there, and never lands in a shell. While a
  // note is still queued, new changes merge into it: a busy Chief gets one
  // note, not a backlog. Terminals the Chief is following in terminal_wait are
  // left out; the wait result already tells it.

  const watchers = new Map(); // chiefId → { timer, snapshot, pending, batchTimer, note, waiting, workspaces, names }

  function snapshotOf(chief) {
    const snap = new Map();
    for (const t of inScope(chief)) {
      const s = statusOf(t.id);
      snap.set(t.id, { status: s.status, agent: s.agent || null, kind: s.kind || null, workspace: t.workspace || 'main', name: t.name || null });
    }
    return snap;
  }

  function queueItemOf(projectPath, terminalId) {
    const rec = queueTerminals.get(terminalId);
    if (!rec || !adapter.queue) return null;
    try {
      const it = require('../shared/queueRules').find(queueOf(projectPath), rec.itemId);
      return it ? { id: it.id, state: it.state } : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * A note names each terminal as the user sees it (workspace · on-screen
   * name, id in parentheses), as of the last look — a closed terminal keeps
   * the name it had. Workspace names are looked up only when a note is
   * written, not on every look.
   */
  function noteText(w, chief, events) {
    return rules.formatNote(events, {
      workspaceOf: (id) => (w.workspaces.get(id) || null),
      workspaceNameOf: (id) => (w.workspaces.has(id) ? workspaceNameOf(chief.projectPath, w.workspaces.get(id)) : null),
      nameOf: (id) => (w.names.get(id) || null),
      queueItemOf: (id) => queueItemOf(chief.projectPath, id)
    });
  }

  function flushNote(chiefId) {
    const w = watchers.get(chiefId);
    const chief = byChiefId.get(chiefId);
    if (!w || !chief) return;
    w.batchTimer = null;
    const events = w.pending;
    w.pending = [];
    if (!events.length || !getNotes(chief.projectPath)) return;
    if (w.note && !w.note.settled && !w.note.writing) {
      // Still waiting for the Chief: one note, brought up to date.
      w.note.events.push(...events);
      w.note.text = noteText(w, chief, w.note.events);
      return;
    }
    const text = noteText(w, chief, events);
    if (!text) return;
    w.note = enqueueDelivery(chief, chief.chiefId, text, { system: true });
    w.note.events = events;
  }

  function watchTick(chiefId) {
    const w = watchers.get(chiefId);
    const chief = byChiefId.get(chiefId);
    if (!w || !chief || stopped) return;
    let next;
    try { next = snapshotOf(chief); } catch (e) { log('warn', `note watcher: ${e.message}`); return; }
    for (const [id, v] of next) {
      w.workspaces.set(id, v.workspace);
      if (v.name) w.names.set(id, v.name);
    }
    // An answer card whose prompt was answered or closed in its terminal is moot (T09).
    const moot = pending(chief.chiefId).filter((r) => r.action === 'terminal_answer' && statusOf(r.target).status !== rules.STATUS.APPROVAL);
    if (moot.length) cancelWhere((r) => moot.some((m) => m.id === r.id), 'The prompt was answered or closed in its terminal.');
    const events = w.snapshot ? rules.statusEvents(w.snapshot, next).filter((e) => !w.waiting.has(e.id)) : [];
    w.snapshot = next;
    if (!events.length || !getNotes(chief.projectPath)) return;
    w.pending.push(...events);
    if (!w.batchTimer) {
      w.batchTimer = setTimeout(() => flushNote(chiefId), T.noteBatchMs);
      if (w.batchTimer.unref) w.batchTimer.unref();
    }
  }

  function startWatcher(chief) {
    stopWatcher(chief.chiefId);
    const w = { timer: null, snapshot: null, pending: [], batchTimer: null, note: null, waiting: new Map(), workspaces: new Map(), names: new Map() };
    watchers.set(chief.chiefId, w);
    watchTick(chief.chiefId); // the starting picture; nothing is news yet
    w.timer = setInterval(() => watchTick(chief.chiefId), T.notePollMs);
    if (w.timer.unref) w.timer.unref();
  }

  function stopWatcher(chiefId) {
    const w = watchers.get(chiefId);
    if (!w) return;
    clearInterval(w.timer);
    clearTimeout(w.batchTimer);
    watchers.delete(chiefId);
  }

  /** terminal_wait is following these ids: keep them out of notes, then take their state as seen. */
  function waitBegin(chief, ids) {
    const w = watchers.get(chief.chiefId);
    if (!w) return () => {};
    for (const id of ids) w.waiting.set(id, (w.waiting.get(id) || 0) + 1);
    return () => {
      for (const id of ids) {
        const n = (w.waiting.get(id) || 1) - 1;
        if (n > 0) w.waiting.set(id, n); else w.waiting.delete(id);
        if (w.snapshot && w.snapshot.has(id)) {
          const s = statusOf(id);
          w.snapshot.set(id, { ...w.snapshot.get(id), status: s.status, agent: s.agent || null, kind: s.kind || null });
        }
      }
    };
  }

  // ─── tools ─────────────────────────────────────────────

  const registry = new Map();

  function register(name, def) {
    registry.set(name, { approval: true, ...def });
  }

  /**
   * What a registered tool gets as its third argument (work-queue D13):
   * the generic approval card, and whether its own action needs one now.
   */
  function toolContext(chief, { gone = () => false } = {}) {
    return {
      gone, // the call nobody waits for any more: the conversation was stopped
      mode: getMode(chief.projectPath),
      needsApproval: (toolName) => rules.needsApproval(registry.get(toolName), getMode(chief.projectPath)),
      requestApproval: (rec) => requestApproval(chief, rec)
    };
  }

  /** The approval payload's naming fields: the target as the user sees it. */
  function targetNames(t) {
    const ws = t.workspace || 'main';
    return { workspace: ws, workspaceName: workspaceNameOf(t.projectPath, ws), name: t.name || null };
  }

  function toolDefinitions() {
    return [...registry.entries()].map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema }));
  }

  register('terminals_list', {
    approval: false,
    description: 'List every terminal of this project on this machine (main and all workspaces) with its agent and status: ready, working, approval, busy, unknown or ended. `id` is the handle the other tools take; `name` and `workspaceName` are what the user sees on screen (e.g. "2nd Terminal" in "violet") — name terminals to the user that way. Names change when terminals close or are renamed: use the latest list. `name` is null while no Frame window shows the terminal.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(chief) {
      const orch = orchestrationSet(chief.projectPath);
      return { machine: machineLabel || machine, mode: getMode(chief.projectPath), terminals: inScope(chief).map((t) => describe(t, orch)) };
    }
  });

  register('terminal_read', {
    approval: false,
    description: 'Read one terminal: its visible screen as plain text and, for a Claude session, a short summary of recent activity (prompts, replies, tools, files). Compact by default.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Terminal id from terminals_list' },
        lines: { type: 'integer', minimum: 1, maximum: MAX_READ_LINES, description: `Screen lines from the bottom (default ${DEFAULT_READ_LINES})` },
        mode: { type: 'string', enum: ['screen', 'activity', 'both'], description: 'What to return (default both)' }
      },
      required: ['id'],
      additionalProperties: false
    },
    async run(chief, args) {
      const t = findInScope(chief, args.id);
      if (!t) return { error: 'not-found', reason: 'No such terminal in this project on this machine.' };
      const mode = ['screen', 'activity', 'both'].includes(args.mode) ? args.mode : 'both';
      const lines = Math.max(1, Math.min(MAX_READ_LINES, Number(args.lines) || DEFAULT_READ_LINES));
      const out = describe(t, orchestrationSet(chief.projectPath));
      if (mode !== 'activity') {
        let screen = null;
        try { screen = await adapter.readScreen(t.id, lines); } catch (_) { screen = null; }
        out.screen = screen;
      }
      if (mode !== 'screen') out.activity = await activityOf(t.id);
      // On a prompt: its options, read from the whole screen (T09).
      if (out.status === rules.STATUS.APPROVAL) {
        const prompt = await readPrompt(t.id);
        if (prompt) out.prompt = promptView(prompt);
      }
      return out;
    }
  });

  // ─── answering prompts (chief-single-point-of-contact T09) ──

  /** The choice prompt on a terminal's whole screen, or null. */
  async function readPrompt(id) {
    let text = null;
    try { text = await adapter.readScreen(id, 80, { full: true }); } catch (_) { text = null; }
    return promptAnswer.parsePrompt(text);
  }

  function promptView(p) {
    return { question: p.question, options: p.options, selected: p.selected };
  }

  const answering = new Set(); // targetIds with an answer being typed

  /**
   * Type the answer once the user is not typing there, after checking the
   * same prompt is still on screen; then confirm it landed: the status left
   * approval, or the prompt changed (a multi-question form moves on without a
   * new status report). `{ outcome: answered|unconfirmed|cancelled, … }`.
   * No `chief` = the user answers it themselves, from the Chief screen.
   */
  async function answerNow(chief, targetId, prompt, choice, { notify = false } = {}) {
    if (answering.has(targetId)) return { outcome: 'cancelled', reason: 'Another answer is being typed there.' };
    answering.add(targetId);
    try {
      const quietUntil = Date.now() + ANSWER_QUIET_MAX_MS;
      for (;;) {
        const last = adapter.lastUserInputAt(targetId);
        if (!last || Date.now() - last >= rules.USER_QUIET_MS) break;
        if (Date.now() > quietUntil) return { outcome: 'cancelled', reason: 'The user kept typing in that terminal.' };
        await sleep(Math.min(rules.USER_QUIET_MS, rules.USER_QUIET_MS - (Date.now() - last) + 50));
      }
      if (chief && !byChiefId.has(chief.chiefId)) return { outcome: 'cancelled', reason: 'The Chief stopped.' };
      if (statusOf(targetId).status !== rules.STATUS.APPROVAL) return { outcome: 'cancelled', reason: 'The prompt is gone — it was answered or closed in its terminal.' };
      const now = await readPrompt(targetId);
      if (!promptAnswer.samePrompt(prompt, now)) return { outcome: 'cancelled', reason: 'A different prompt is on screen now; read the terminal again.' };
      const bad = promptAnswer.choiceRefusal(now, choice);
      if (bad) return { outcome: 'refused', code: bad.code, reason: bad.reason };
      const label = now.options[choice - 1].label;
      const keys = promptAnswer.answerKeys(now.selected, choice);
      for (let i = 0; i < keys.length; i++) {
        if (i > 0) await sleep(keys[i] === promptAnswer.KEY_ENTER ? T.enterGapMs : T.keyGapMs);
        adapter.write(targetId, keys[i]);
      }
      const until = Date.now() + T.answerConfirmMs;
      let after = null;
      let landed = false;
      while (Date.now() < until) {
        await sleep(T.pollMs);
        if (statusOf(targetId).status !== rules.STATUS.APPROVAL) { landed = true; after = null; break; }
        after = await readPrompt(targetId);
        if (!promptAnswer.samePrompt(prompt, after)) { landed = true; break; }
      }
      if (notify && adapter.onAnswered) {
        try { adapter.onAnswered(publicChief(chief), { target: targetId, question: prompt.question, answer: label }); } catch (e) { log('warn', `answer notice failed: ${e.message}`); }
      }
      if (!landed) return { outcome: 'unconfirmed', answer: label, reason: 'The keys went in but the prompt is still on screen; read the terminal.' };
      return { outcome: 'answered', answer: label, ...(after ? { next: promptView(after) } : {}) };
    } finally {
      answering.delete(targetId);
    }
  }

  register('terminal_answer', {
    approval: true,
    description: 'Answer a prompt an agent is waiting on (a permission prompt, a question menu, a review screen) by picking one of its listed options. terminal_read shows the options of a terminal on a prompt. In user-guided mode the user approves (and may pick another option); in full auto it goes at once and the user gets a notice — except an option that leaves a lasting permission (always allow, switch to auto mode), which always asks the user. Never a sign-in. A form with several questions is answered one screen at a time: the result carries the next one.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Terminal id from terminals_list' },
        choice: { type: 'integer', minimum: 1, description: 'The option number shown on the prompt' },
        wait: { type: 'integer', minimum: 0, maximum: MAX_WAIT_S, description: `Seconds to wait for the user's approval before returning pending_approval (default ${DEFAULT_SEND_WAIT_S}); it is still answered if approved later` }
      },
      required: ['id', 'choice'],
      additionalProperties: false
    },
    async run(chief, args) {
      const t = findInScope(chief, args.id);
      const target = t ? { id: t.id, ...statusOf(t.id) } : (args.id === chief.chiefId ? { id: chief.chiefId } : null);
      const refusal = rules.answerRefusal(target, { chiefId: chief.chiefId, inScope: !!t, orchestrationIds: orchestrationSet(chief.projectPath) });
      if (refusal) return { outcome: 'refused', code: refusal.code, reason: refusal.reason };
      const prompt = await readPrompt(t.id);
      const bad = promptAnswer.choiceRefusal(prompt, args.choice);
      if (bad) return { outcome: 'refused', code: bad.code, reason: bad.reason, ...(prompt ? { prompt: promptView(prompt) } : {}) };
      let choice = Number(args.choice);
      // "Always allow" / "switch to auto mode" change the agent's permissions
      // beyond this one prompt: the user's call, full auto included.
      const lasting = promptAnswer.isLastingOption(prompt.options[choice - 1]);

      if (rules.needsApproval(registry.get('terminal_answer'), getMode(chief.projectPath), { lasting })) {
        const { record, decided } = requestApproval(chief, {
          action: 'terminal_answer',
          target: t.id,
          summary: rules.targetSummary({ action: 'terminal_answer', id: t.id, ...targetNames(t), answer: prompt.options[choice - 1].label, lasting }),
          payload: { question: prompt.question, options: prompt.options, choice, kind: target.kind || null, ...targetNames(t), ...(lasting ? { lasting: true } : {}) }
        });
        const picked = (r) => (r.status === 'edited' ? Number(r.text) : choice);
        const waitS = Math.max(0, Math.min(MAX_WAIT_S, args.wait === undefined ? DEFAULT_SEND_WAIT_S : Number(args.wait) || 0));
        const rec = await Promise.race([decided, expire(waitS * 1000)]);
        if (!rec) {
          whenDecided(chief, record, decided, (r) => answerNow(chief, t.id, prompt, picked(r)));
          return { outcome: 'pending_approval', approval: record.id, reason: 'Waiting for the user to approve in Frame. Do not answer again.' };
        }
        if (rec.status === 'rejected') return rejection('The user rejected this answer.', rec);
        if (rec.status === 'cancelled') return { outcome: 'cancelled', reason: rec.reason || 'The approval was cancelled.' };
        choice = picked(rec);
        if (promptAnswer.choiceRefusal(prompt, choice)) return { outcome: 'rejected', reason: 'The user picked no valid option.' };
        const res = await answerNow(chief, t.id, prompt, choice);
        return { ...res, ...(rec.status === 'edited' ? { userPicked: choice } : {}) };
      }
      return answerNow(chief, t.id, prompt, choice, { notify: true });
    }
  });

  register('terminal_send', {
    approval: true,
    description: 'Send one message to a terminal as if the user typed it there. It is delivered when the agent there is ready (queued while it works). In user-guided mode the user approves it first; a plain shell (no agent: the text runs as a command) always needs the user\'s approval. Refused for a conductor lane, a terminal waiting on the user, an unknown status, or a program that is not waiting for input.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Terminal id from terminals_list' },
        text: { type: 'string', description: 'The message, written for the agent in that terminal' },
        wait: { type: 'integer', minimum: 0, maximum: MAX_WAIT_S, description: `Seconds to wait for approval and delivery before returning (default ${DEFAULT_SEND_WAIT_S})` }
      },
      required: ['id', 'text'],
      additionalProperties: false
    },
    async run(chief, args) {
      const t = findInScope(chief, args.id);
      const text = typeof args.text === 'string' ? args.text : '';
      const target = t ? { id: t.id, ...statusOf(t.id), pasteMode: !!adapter.pasteMode(t.id) } : (args.id === chief.chiefId ? { id: chief.chiefId } : null);
      const refusal = rules.sendRefusal(target, { chiefId: chief.chiefId, inScope: !!t, orchestrationIds: orchestrationSet(chief.projectPath), text });
      if (refusal) return { outcome: 'refused', code: refusal.code, reason: refusal.reason };

      const waitMs = Math.max(0, Math.min(MAX_WAIT_S, args.wait === undefined ? DEFAULT_SEND_WAIT_S : Number(args.wait) || 0)) * 1000;
      const deadline = Date.now() + waitMs;
      const timeLeft = () => Math.max(0, deadline - Date.now());
      const within = (p, ms) => Promise.race([p, expire(ms)]);

      let finalText = text;
      // No agent there: the text would run as a shell command — always the user's call (T02).
      const shellTarget = !target.agent;
      if (rules.needsApproval(registry.get('terminal_send'), getMode(chief.projectPath), { shellTarget })) {
        const { record, decided } = requestApproval(chief, {
          action: 'terminal_send',
          target: t.id,
          summary: rules.targetSummary({ action: 'terminal_send', id: t.id, ...targetNames(t), shell: shellTarget }),
          payload: { text, ...targetNames(t), ...(shellTarget ? { shell: true } : {}) }
        });
        const rec = await within(decided, timeLeft());
        if (!rec) {
          // Still undecided: deliver later if approved, but tell the Chief now.
          whenDecided(chief, record, decided, (r) => { enqueueDelivery(chief, t.id, r.status === 'edited' ? r.text : text, { expectAgent: !!target.agent }); });
          return { outcome: 'pending_approval', approval: record.id, reason: 'Waiting for the user to approve in Frame. Do not resend.' };
        }
        if (rec.status === 'rejected') return rejection('The user rejected this message.', rec);
        if (rec.status === 'cancelled') return { outcome: 'cancelled', reason: rec.reason || 'The approval was cancelled.' };
        if (rec.status === 'edited') finalText = rec.text;
        if (!finalText || !finalText.trim()) return { outcome: 'rejected', reason: 'The user cleared the message.' };
      }

      const item = enqueueDelivery(chief, t.id, finalText, { expectAgent: !!target.agent });
      const res = await within(item.done, timeLeft());
      if (!res) return { outcome: 'queued', reason: 'The terminal is busy; it goes out when the agent there is ready.', ...(finalText !== text ? { deliveredText: finalText } : {}) };
      return { ...res, ...(finalText !== text ? { deliveredText: finalText } : {}) };
    }
  });

  register('terminal_wait', {
    approval: false,
    description: 'Wait until a terminal stops working (its agent is ready, waiting on the user, or it ended), or until the timeout. Give `ids` to follow several at once: it returns as soon as the first of them stops, naming which.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Terminal id from terminals_list' },
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20, description: 'Several terminal ids; returns on the first that stops working' },
        seconds: { type: 'integer', minimum: 1, maximum: MAX_WAIT_S, description: `Timeout in seconds (max ${MAX_WAIT_S})` }
      },
      required: ['seconds'],
      additionalProperties: false
    },
    async run(chief, args, ctx) {
      // `id` or `ids` (chief-single-point-of-contact T04), deduplicated, in the order given.
      const asked = [...new Set([...(Array.isArray(args.ids) ? args.ids : []), ...(typeof args.id === 'string' ? [args.id] : [])])];
      const found = asked.map((id) => findInScope(chief, id)).filter(Boolean).map((t) => t.id);
      if (!found.length) return { error: 'not-found', reason: 'No such terminal in this project on this machine.' };
      const notFound = asked.filter((id) => !found.includes(id));
      const until = Date.now() + Math.max(1, Math.min(MAX_WAIT_S, Number(args.seconds) || 30)) * 1000;
      const busy = (st) => st === rules.STATUS.WORKING || st === rules.STATUS.BUSY;
      const view = (id, s) => ({ id, status: s.status, ...(s.kind ? { kind: s.kind } : {}) });
      const waitEnd = waitBegin(chief, found); // no note for what this wait reports (T06)
      try {
        for (;;) {
          const now = found.map((id) => [id, statusOf(id)]);
          const done = now.find(([, s]) => !busy(s.status));
          if (done) return { ...view(done[0], done[1]), timedOut: false, ...(notFound.length ? { notFound } : {}) };
          if (Date.now() >= until || stopped || ctx.gone()) {
            return { ...view(now[0][0], now[0][1]), timedOut: true, ...(found.length > 1 ? { all: now.map(([id, s]) => view(id, s)) } : {}), ...(notFound.length ? { notFound } : {}) };
          }
          await sleep(T.pollMs);
        }
      } finally {
        waitEnd();
      }
    }
  });

  // ─── work queue (work-queue spec, T10) ────────────────────
  //
  // The Chief chooses and judges; everything mechanical happens here (D10):
  // the worktree, provisioning, the staged prompt (queueRunner), the terminal
  // (adapter.createTerminal — visible to the user on every machine), the CLI
  // and the prompt (startAgent). State lives in the queue file, never in the
  // Chief's session, so a fresh Chief can pick up where the last one stopped.

  const queueTerminals = new Map(); // terminalId → { projectPath, itemId }

  function queueOf(projectPath) {
    return adapter.queue.load(projectPath);
  }

  function queueChange(projectPath, fn) {
    return adapter.queue.change(projectPath, fn);
  }

  /** Free terminal slots in a workspace (main by default) on this machine for the project (the Chief and home terminals do not count). */
  function freeSlots(chief, workspaceId = 'main') {
    const used = (adapter.listTerminals(chief.projectPath) || [])
      .filter((t) => t && !t.lead && !t.home && (t.workspace || t.workspaceId || 'main') === workspaceId && t.projectPath === chief.projectPath).length;
    return Math.max(0, TERMINAL_CAP - used);
  }

  function itemView(it) {
    const out = { id: it.id, kind: it.kind, ref: it.ref, title: it.title, state: it.state };
    if (it.kind === 'spec') out.flowMode = it.flowMode;
    if (it.worktree) out.worktree = it.worktree;
    if (it.terminalId) out.terminal = it.terminalId;
    if (it.note) out.note = it.note;
    return out;
  }

  async function waitFor(pred, maxMs) {
    const until = Date.now() + maxMs;
    while (!stopped && Date.now() < until) {
      if (pred()) return true;
      await sleep(T.pollMs);
    }
    return pred();
  }

  /**
   * Start an agent in a fresh terminal: type the CLI once the shell is at its
   * prompt, wait for Claude's OSC 7501 ready report, then paste the prompt
   * through the same gated, bracketed delivery terminal_send uses.
   * `{ ok, status }` or `{ ok:false, reason }`.
   */
  async function startAgent(chief, terminalId, { command, prompt, trustedRoot = null }) {
    await waitFor(() => !!adapter.pasteMode(terminalId), SHELL_READY_MAX_MS);
    adapter.write(terminalId, `${command}\r`);
    const settled = () => {
      const x = statusOf(terminalId);
      return (x.status === rules.STATUS.READY && !!x.agent) || x.status === rules.STATUS.APPROVAL || x.status === rules.STATUS.ENDED;
    };
    let ready = await waitFor(settled, AGENT_READY_MAX_MS);
    // Claude asks "trust this folder?" in every new worktree. For a queue
    // worktree of a project the user already trusts in Claude, Frame answers
    // Yes (user's decision, 2026-11-25) — this question only, at start, never
    // another agent's prompt. The choice list opens on "No, exit": ↓ then ⏎.
    const first = statusOf(terminalId);
    if (ready && trustedRoot && first.status === rules.STATUS.APPROVAL && /trust this folder/i.test(first.msg || '') && claudeTrusts(trustedRoot)) {
      adapter.write(terminalId, '\x1b[B');
      await sleep(400);
      adapter.write(terminalId, '\r');
      await waitFor(() => statusOf(terminalId).status !== rules.STATUS.APPROVAL, 10000);
      ready = await waitFor(settled, AGENT_READY_MAX_MS);
    }
    const s = statusOf(terminalId);
    if (!ready || s.status === rules.STATUS.ENDED) return { ok: false, reason: s.status === rules.STATUS.ENDED ? 'The terminal closed before the agent started.' : 'The agent did not become ready in time.' };
    if (s.status === rules.STATUS.APPROVAL) {
      // Claude asks before it starts (trust this folder, sign in). The user
      // answers in that terminal; the prompt follows as soon as it is ready.
      waitFor(() => { const x = statusOf(terminalId); return (x.status === rules.STATUS.READY && !!x.agent) || x.status === rules.STATUS.ENDED; }, WAITING_START_MAX_MS)
        .then(() => { if (statusOf(terminalId).status === rules.STATUS.READY) enqueueDelivery(chief, terminalId, prompt, { expectAgent: true, system: true }); })
        .catch(() => {});
      return { ok: false, reason: `The agent asks the user first (${s.msg || s.kind || 'a question'}) — answer it in its terminal; the item's prompt follows on its own.`, waiting: true };
    }
    const item = enqueueDelivery(chief, terminalId, prompt, { expectAgent: true, system: true });
    const res = await Promise.race([item.done, expire(AGENT_READY_MAX_MS)]);
    if (!res) return { ok: false, reason: 'The prompt is still waiting to be delivered.', waiting: true };
    if (res.outcome !== 'delivered') return { ok: false, reason: res.reason || `Prompt ${res.outcome}.` };
    return { ok: true, status: statusOf(terminalId).status };
  }

  /**
   * Whether Claude already trusts `dir` or a folder above it — read-only, from
   * Claude's own ~/.claude.json (or $CLAUDE_CONFIG_DIR/.claude.json).
   */
  function claudeTrusts(dir) {
    let projects = {};
    try {
      const base = process.env.CLAUDE_CONFIG_DIR || os.homedir();
      projects = (JSON.parse(fs.readFileSync(path.join(base, '.claude.json'), 'utf8')) || {}).projects || {};
    } catch (_) {
      return false;
    }
    let cur = path.resolve(dir);
    for (;;) {
      if (projects[cur] && projects[cur].hasTrustDialogAccepted === true) return true;
      const up = path.dirname(cur);
      if (up === cur) return false;
      cur = up;
    }
  }

  /** The CLI line for Claude Code with these launch flags (the same resolver Play uses). */
  async function agentCommand(projectPath, launchFlags) {
    // A host may resolve the CLI itself (tests do); Frame uses Play's resolver.
    if (adapter.agentCommand) return adapter.agentCommand(projectPath, launchFlags);
    const check = await require('./aiToolManager').checkToolAvailable({ toolId: 'claude', projectPath, launchFlags });
    if (!check || !check.available) throw new Error('Claude Code is not installed or not on PATH on this machine.');
    return check.resolvedCommand;
  }

  /** What queueRules.add needs to know about a task or a spec, read from this machine's checkout. */
  function sourceOf(projectPath, kind, ref) {
    if (kind === 'task') {
      let task = null;
      try {
        const data = require('./tasksManager').loadTasks(projectPath);
        task = data && Array.isArray(data.tasks) ? data.tasks.find((t) => t && t.id === ref) : null;
      } catch (_) { task = null; }
      return task ? { kind: 'task', ref, title: task.title, status: task.status, source: task.source || null } : null;
    }
    if (kind === 'spec') {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(String(ref || ''))) return null;
      try {
        const st = JSON.parse(fs.readFileSync(path.join(require('./frameStore').resolveSpecDir(projectPath, ref), 'status.json'), 'utf8'));
        return { kind: 'spec', ref, title: st.title || ref, phase: st.phase || null, malformed: !st.title || !st.phase, flowMode: typeof st.flow_mode === 'string' ? st.flow_mode : null };
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function registerQueueTools() {
    const qrules = require('../shared/queueRules');

    register('queue_list', {
      approval: false,
      description: 'List this machine\'s work queue for the project, in order: each item (a task or a spec) with its state (queued, running, needs-you, review, done, failed, interrupted), worktree and terminal, plus the parallel limit, free terminal slots and the ids to start next.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(chief) {
        const q = queueOf(chief.projectPath);
        const slots = freeSlots(chief);
        const next = qrules.nextRunnable(q.items, { parallel: q.parallel, freeSlots: slots }).map((it) => it.id);
        return { machine: machineLabel || machine, parallel: q.parallel, running: qrules.activeCount(q.items), freeSlots: slots, next, items: q.items.map(itemView) };
      }
    });

    register('queue_start', {
      approval: true,
      description: 'Start one queued (or interrupted) item: Frame creates its git worktree, opens a terminal there, starts Claude Code and gives it the item (a task prompt, or the spec\'s next phase / full-auto run). In user-guided mode the user approves first. Returns the terminal to follow with terminal_wait / terminal_read.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Item id from queue_list' },
          wait: { type: 'integer', minimum: 0, maximum: MAX_WAIT_S, description: `Seconds to wait for the user's approval before returning pending_approval (default ${DEFAULT_SEND_WAIT_S}); it still starts if approved later` }
        },
        required: ['id'],
        additionalProperties: false
      },
      async run(chief, args, ctx) {
        const q = queueOf(chief.projectPath);
        const it = qrules.find(q, args.id);
        if (!it) return { outcome: 'refused', reason: 'No such item in this machine\'s queue.' };
        if (!['queued', 'interrupted'].includes(it.state)) return { outcome: 'refused', reason: `It is ${it.state}; only a queued or interrupted item can start.` };
        if (qrules.activeCount(q.items) >= q.parallel) return { outcome: 'refused', reason: `The parallel limit (${q.parallel}) is reached; wait for a running item to finish.` };
        if (freeSlots(chief) <= 0) return { outcome: 'refused', reason: 'No free terminal slot on this machine (the limit is 9).' };
        if (pending(chief.chiefId).some((r) => r.action === 'queue_start' && r.target === it.id)) return { outcome: 'refused', reason: 'Its start is already waiting for the user\'s approval.' };

        let where = it.worktree ? it.worktree.branch || it.worktree.path : null;
        if (!where) {
          try {
            const taken = await require('./gitBranchesManager').queueBranches(chief.projectPath);
            where = qrules.queueBranch(qrules.worktreeKey(it, taken));
          } catch (_) { where = 'a new worktree'; }
        }
        if (ctx.needsApproval('queue_start')) {
          const what = it.kind === 'spec' ? `spec ${it.ref} (${it.flowMode === 'step-by-step' ? 'next phase' : 'full auto'})` : `task "${it.title}"`;
          const { record, decided } = ctx.requestApproval({
            action: 'queue_start',
            target: it.id,
            summary: `Start ${what} in ${where} — opens a terminal`,
            payload: { kind: it.kind, ref: it.ref, title: it.title, worktree: where, flowMode: it.flowMode || null }
          });
          const waitS = Math.max(0, Math.min(MAX_WAIT_S, args.wait === undefined ? DEFAULT_SEND_WAIT_S : Number(args.wait) || 0));
          const rec = await Promise.race([decided, expire(waitS * 1000)]);
          if (!rec) {
            // Still undecided: start it if approved later, but answer the Chief now.
            whenDecided(chief, record, decided, () => launch(chief, it));
            return { outcome: 'pending_approval', reason: 'Waiting for the user to approve in Frame. It starts on approval; check queue_list later. Do not start it again.' };
          }
          if (rec.status === 'rejected') return rejection('The user rejected starting it.', rec);
          if (rec.status === 'cancelled') return { outcome: 'cancelled', reason: rec.reason || 'The approval was cancelled.' };
        }
        return launch(chief, it);
      }
    });

    /** Prepare, open, start — after any approval. Records the outcome in the queue. */
    async function launch(chief, item) {
      {
        // Re-read: it may have started (or been removed) while waiting for approval.
        const it = qrules.find(queueOf(chief.projectPath), item.id);
        if (!it || !['queued', 'interrupted'].includes(it.state)) return { outcome: 'refused', reason: `It is ${it ? it.state : 'gone'} now.` };
        let prepared;
        try {
          prepared = await require('./queueRunner').prepare(chief.projectPath, it);
        } catch (e) {
          queueChange(chief.projectPath, (cur) => qrules.setState(cur, it.id, 'failed', { note: e.message }, { now: new Date().toISOString() }));
          return { outcome: 'failed', reason: e.message };
        }
        let terminalId = null;
        try {
          const command = await agentCommand(chief.projectPath, prepared.launchFlags);
          if (!adapter.createTerminal) throw new Error('This machine cannot open terminals for the Chief.');
          terminalId = await adapter.createTerminal({
            projectPath: chief.projectPath,
            cwd: prepared.cwd,
            name: `${it.kind === 'spec' ? 'Spec' : 'Task'} · ${String(it.title || it.ref).slice(0, 40)}`,
            assignment: { kind: it.kind, label: `${it.kind}: ${it.kind === 'spec' ? it.ref : it.title}`, ref: it.ref }
          });
          if (!terminalId) throw new Error('No terminal could be opened.');
          queueTerminals.set(terminalId, { projectPath: chief.projectPath, itemId: it.id });
          queueChange(chief.projectPath, (cur) => qrules.setState(cur, it.id, 'running', { worktree: prepared.worktree || it.worktree || null, terminalId, note: null }, { now: new Date().toISOString() }));
          if (it.kind === 'task' && adapter.setTaskStatus) {
            try { adapter.setTaskStatus(chief.projectPath, it.ref, 'in_progress'); } catch (_) { /* the agent closes it anyway */ }
          }
          // Only a queue worktree (inside .frame/worktrees/) gets Claude's trust question answered.
          const inWorktree = !!prepared.worktree && path.resolve(prepared.cwd).startsWith(path.resolve(chief.projectPath, '.frame', 'worktrees') + path.sep);
          const started = await startAgent(chief, terminalId, { command, prompt: prepared.prompt, trustedRoot: inWorktree ? chief.projectPath : null });
          if (!started.ok && !started.waiting) {
            queueChange(chief.projectPath, (cur) => qrules.setState(cur, it.id, 'failed', { note: started.reason, terminalId }, { now: new Date().toISOString() }));
            return { outcome: 'failed', terminal: terminalId, reason: started.reason };
          }
          return {
            outcome: started.ok ? 'started' : 'started-waiting',
            terminal: terminalId,
            worktree: prepared.worktree || null,
            cwd: prepared.cwd,
            ...(prepared.command ? { command: prepared.command } : {}),
            ...(started.reason ? { note: started.reason } : {})
          };
        } catch (e) {
          queueChange(chief.projectPath, (cur) => qrules.setState(cur, it.id, 'failed', { note: e.message, ...(terminalId ? { terminalId } : {}) }, { now: new Date().toISOString() }));
          return { outcome: 'failed', ...(terminalId ? { terminal: terminalId } : {}), reason: e.message };
        }
      }
    }

    register('queue_update', {
      approval: false,
      description: 'Record how a running item ended, after you checked its terminal: review (finished — the user reviews its branch), needs-you (a step-by-step phase ended, or it waits on the user), or failed. Add a one-line note for the user.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Item id from queue_list' },
          state: { type: 'string', enum: ['review', 'needs-you', 'failed'] },
          note: { type: 'string', description: 'One line for the user (what was done, or why it stopped)' }
        },
        required: ['id', 'state'],
        additionalProperties: false
      },
      async run(chief, args) {
        const note = typeof args.note === 'string' ? args.note.slice(0, 300) : null;
        const res = queueChange(chief.projectPath, (cur) => qrules.setState(cur, args.id, args.state, { note }, { now: new Date().toISOString() }));
        if (res.refused) return { outcome: 'refused', reason: qrules.REFUSAL_TEXT[res.refused] || res.refused };
        for (const [tid, rec] of queueTerminals) if (rec.itemId === args.id) queueTerminals.delete(tid);
        return { outcome: 'updated', item: itemView(res.item) };
      }
    });

    function addToQueue(projectPath, source) {
      const res = queueChange(projectPath, (cur) => qrules.add(cur, source, { id: `q_${crypto.randomBytes(4).toString('hex')}`, now: new Date().toISOString() }));
      return res.refused ? { refused: res.refused, reason: qrules.REFUSAL_TEXT[res.refused] || res.refused } : { item: res.item };
    }

    register('queue_add', {
      approval: false,
      description: 'Add an existing task (by id) or spec (by slug) to this machine\'s work queue. Adding never starts it; start it with queue_start when the user asked for it.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['task', 'spec'] },
          ref: { type: 'string', description: 'The task id or the spec slug' }
        },
        required: ['kind', 'ref'],
        additionalProperties: false
      },
      async run(chief, args) {
        const source = sourceOf(chief.projectPath, args.kind, args.ref);
        if (!source) return { outcome: 'refused', reason: `No ${args.kind === 'spec' ? 'spec' : 'task'} "${args.ref}" in this project on this machine.` };
        const res = addToQueue(chief.projectPath, source);
        if (res.refused) return { outcome: 'refused', code: res.refused, reason: res.reason };
        return { outcome: 'added', item: itemView(res.item) };
      }
    });
  }

  // ─── the Chief's own starts (chief-delegation-without-the-queue) ─────
  //
  // Work the user asks the Chief for runs outside the queue (issue #256): it
  // gets its own Frame workspace, named after it (B1, B3) — its own sidebar
  // row, branch and review/PR flow — a terminal under that row, and an agent
  // prepared by the same code as a queue item (agentRunPrep): commits, never
  // pushes, starts from the project's base branch, Frame's tooling and the
  // permissions file never in its changes. The queue is never written; it is
  // the user's list (work-queue D7). The Chief writes words; Frame does the
  // mechanics (work-queue D10).

  /** A new workspace's setup script in the agent's terminal, before the CLI (B7). `{ ok, reason? }`. */
  async function runSetup(terminalId, script) {
    const text = String(script || '').trim();
    if (!text) return { ok: true };
    await waitFor(() => !!adapter.pasteMode(terminalId), SHELL_READY_MAX_MS);
    adapter.write(terminalId, `${text}\r`);
    // It shows as running — or ends before a poll sees it — then the shell is back.
    await waitFor(() => statusOf(terminalId).status !== rules.STATUS.READY, T.setupStartMs);
    const back = await waitFor(() => {
      const s = statusOf(terminalId);
      return (s.status === rules.STATUS.READY && !s.agent) || s.status === rules.STATUS.ENDED;
    }, T.setupMaxMs);
    if (statusOf(terminalId).status === rules.STATUS.ENDED) return { ok: false, reason: 'The terminal closed during the workspace setup script.' };
    if (!back) return { ok: false, reason: `The workspace setup script did not finish within ${Math.round(T.setupMaxMs / 60000)} minutes — see its terminal.` };
    return { ok: true };
  }

  /**
   * Start one piece of work in its own workspace, after any approval:
   * `work` = { kind: 'task'|'spec', ref, title, flowMode?, place? } where
   * `place` is a workspace the work already lives in ({ id, name, path,
   * branch }); otherwise a new one is created, named after the work. A
   * workspace that was created stays when a later step fails — the result
   * names it, the user archives it.
   */
  async function startInWorkspace(chief, work) {
    if (!adapter.createWorkspace || !adapter.prepareRun || !adapter.createTerminal) {
      return { outcome: 'refused', reason: 'This machine cannot open workspaces or terminals for the Chief.' };
    }
    const { nameFromWork } = require('../shared/workspaceNames');
    let ws = work.place || null;
    let created = false;
    let setupScript = null;
    if (!ws) {
      let made;
      try {
        made = await adapter.createWorkspace(chief.projectPath, {
          nameHint: nameFromWork(work.kind === 'spec' ? work.ref : work.title),
          task: work.kind === 'task' ? work.ref : null
        });
      } catch (e) {
        made = { error: e.message };
      }
      if (!made || made.error || !made.workspace) return { outcome: 'failed', reason: `The workspace could not be created: ${(made && made.error) || 'unknown error'}` };
      ws = made.workspace;
      created = true;
      setupScript = made.setupScript || null;
    }
    const where = { id: ws.id, name: ws.name, branch: ws.branch || null, ...(created ? { created: true } : {}) };
    let prepared;
    try {
      prepared = await adapter.prepareRun(chief.projectPath, { kind: work.kind, ref: work.ref, flowMode: work.flowMode || null, cwd: ws.path, key: ws.id, created });
    } catch (e) {
      return { outcome: 'failed', workspace: where, reason: e.message };
    }
    let terminalId = null;
    try {
      const command = await agentCommand(chief.projectPath, prepared.launchFlags);
      terminalId = await adapter.createTerminal({
        projectPath: chief.projectPath,
        workspaceId: ws.id,
        cwd: ws.path,
        name: `${work.kind === 'spec' ? 'Spec' : 'Task'} · ${String(work.title || work.ref).slice(0, 40)}`,
        assignment: { kind: work.kind, label: `${work.kind}: ${work.kind === 'spec' ? work.ref : work.title}`, ref: work.ref }
      });
      if (!terminalId) throw new Error('No terminal could be opened.');
      const setup = await runSetup(terminalId, setupScript);
      if (!setup.ok) return { outcome: 'failed', terminal: terminalId, workspace: where, reason: setup.reason };
      if (work.kind === 'task' && adapter.setTaskStatus) {
        try { adapter.setTaskStatus(chief.projectPath, work.ref, 'in_progress'); } catch (_) { /* the agent closes it anyway */ }
      }
      // Frame answers "trust this folder?" only in the workspace it just made (C6).
      const started = await startAgent(chief, terminalId, { command, prompt: prepared.prompt, trustedRoot: created ? chief.projectPath : null });
      if (!started.ok && !started.waiting) return { outcome: 'failed', terminal: terminalId, workspace: where, reason: started.reason };
      return {
        outcome: started.ok ? 'started' : 'started-waiting',
        terminal: terminalId,
        workspace: where,
        ...(prepared.command ? { command: prepared.command } : {}),
        ...(started.reason ? { note: started.reason } : {})
      };
    } catch (e) {
      return { outcome: 'failed', ...(terminalId ? { terminal: terminalId } : {}), workspace: where, reason: e.message };
    }
  }

  function registerWorkTools() {
    /** Write the task, then — unless asked not to — start it in its own workspace. */
    async function delegate(chief, { title, description, acceptanceCriteria, start }) {
      if (!adapter.createTask) return { outcome: 'refused', reason: 'This machine cannot create tasks for the Chief.' };
      let task = null;
      try {
        task = await adapter.createTask(chief.projectPath, { title, description, acceptanceCriteria, category: 'feature', context: `Delegated by the Chief (${machineLabel || machine}), ${new Date().toISOString().slice(0, 10)}` });
      } catch (e) {
        return { outcome: 'failed', reason: `The task could not be created: ${e.message}` };
      }
      if (!task || !task.id) return { outcome: 'failed', reason: 'The task could not be created.' };
      const taskView = { id: task.id, title: task.title };
      if (!start) return { outcome: 'created', task: taskView, reason: 'Written as a task, not started (start: false).' };
      const res = await startInWorkspace(chief, { kind: 'task', ref: task.id, title: task.title });
      return { ...res, task: taskView };
    }

    register('task_delegate', {
      approval: true,
      description: 'Have work done that the user asked for: Frame writes it as a task (title, description, acceptance criteria), opens a new workspace named after it and starts Claude Code there in its own terminal. The queue is not touched. In user-guided mode the user approves first. start: false only writes the task. Follow it with terminal_wait / terminal_read.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short, action-oriented title' },
          description: { type: 'string', description: 'What to do and where, for the agent that will do it' },
          acceptanceCriteria: { type: 'string', description: 'When it is done: concrete, checkable points' },
          start: { type: 'boolean', description: 'Start it now (default true); false only writes the task' },
          wait: { type: 'integer', minimum: 0, maximum: MAX_WAIT_S, description: `Seconds to wait for the user's approval before returning pending_approval (default ${DEFAULT_SEND_WAIT_S}); it still starts if approved later` }
        },
        required: ['title', 'description', 'acceptanceCriteria'],
        additionalProperties: false
      },
      async run(chief, args, ctx) {
        const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
        const work = { title: text(args.title, 120), description: text(args.description, 4000), acceptanceCriteria: text(args.acceptanceCriteria, 2000), start: args.start !== false };
        if (!work.title || !work.description || !work.acceptanceCriteria) return { outcome: 'refused', reason: 'A delegated task needs a title, a description and acceptance criteria.' };
        if (!work.start || !ctx.needsApproval('task_delegate')) return delegate(chief, work);
        const { nameFromWork } = require('../shared/workspaceNames');
        const workspace = nameFromWork(work.title) || null;
        const { record, decided } = ctx.requestApproval({
          action: 'task_delegate',
          target: null,
          summary: rules.workSummary({ action: 'task_delegate', title: work.title, workspace: { name: workspace } }),
          payload: { title: work.title, description: work.description, acceptanceCriteria: work.acceptanceCriteria, workspace }
        });
        const waitS = Math.max(0, Math.min(MAX_WAIT_S, args.wait === undefined ? DEFAULT_SEND_WAIT_S : Number(args.wait) || 0));
        const rec = await Promise.race([decided, expire(waitS * 1000)]);
        if (!rec) {
          whenDecided(chief, record, decided, () => delegate(chief, work));
          return { outcome: 'pending_approval', reason: 'Waiting for the user to approve in Frame. It is written and started on approval; check terminals_list later. Do not delegate it again.' };
        }
        if (rec.status === 'rejected') return rejection('The user rejected this task.', rec);
        if (rec.status === 'cancelled') return { outcome: 'cancelled', reason: rec.reason || 'The approval was cancelled.' };
        return delegate(chief, work);
      }
    });

    /**
     * The workspace a spec already lives in (B4), else null — or `queued`
     * when a running queue item holds it, which only the queue may start.
     */
    function specPlace(projectPath, slug) {
      try {
        const place = adapter.specWorkspace ? adapter.specWorkspace(projectPath, slug) : null;
        return place || null;
      } catch (_) {
        return null;
      }
    }

    register('work_start', {
      approval: true,
      description: 'Start an existing task (by id) or spec (by slug) the user asked to run, outside the queue: in a new workspace named after it, or in the workspace the spec already lives in, with its own terminal and Claude Code. A spec runs its next phase (step-by-step) or to the end (full-auto); the default is the spec\'s recorded flow mode, else step-by-step. In user-guided mode the user approves first. Follow it with terminal_wait / terminal_read.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['task', 'spec'] },
          ref: { type: 'string', description: 'The task id or the spec slug' },
          flowMode: { type: 'string', enum: ['step-by-step', 'full-auto'], description: 'Spec only: next phase, or the whole spec' },
          wait: { type: 'integer', minimum: 0, maximum: MAX_WAIT_S, description: `Seconds to wait for the user's approval before returning pending_approval (default ${DEFAULT_SEND_WAIT_S}); it still starts if approved later` }
        },
        required: ['kind', 'ref'],
        additionalProperties: false
      },
      async run(chief, args, ctx) {
        const source = sourceOf(chief.projectPath, args.kind, args.ref);
        if (!source) return { outcome: 'refused', reason: `No ${args.kind === 'spec' ? 'spec' : 'task'} "${args.ref}" in this project on this machine.` };
        if (source.kind === 'task' && source.status === 'completed') return { outcome: 'refused', reason: 'That task is already completed — the user reopens it first.' };
        if (source.kind === 'spec' && source.malformed) return { outcome: 'refused', reason: 'That spec\'s status.json needs attention first.' };
        const flowMode = source.kind === 'spec'
          ? (['step-by-step', 'full-auto'].includes(args.flowMode) ? args.flowMode : (source.flowMode === 'full-auto' ? 'full-auto' : 'step-by-step'))
          : null;
        const place = source.kind === 'spec' ? specPlace(chief.projectPath, source.ref) : null;
        if (place && place.queue) return { outcome: 'refused', reason: 'A queue item runs that spec in its own worktree; start it from the queue.' };
        if (place && freeSlots(chief, place.id) <= 0) return { outcome: 'refused', reason: `No free terminal slot in workspace ${place.name} (the limit is ${TERMINAL_CAP}).` };
        if (pending(chief.chiefId).some((r) => r.action === 'work_start' && r.target === `${source.kind}:${source.ref}`)) return { outcome: 'refused', reason: 'Its start is already waiting for the user\'s approval.' };
        const work = { kind: source.kind, ref: source.ref, title: source.title, flowMode, place };
        if (!ctx.needsApproval('work_start')) return startInWorkspace(chief, work);
        const { nameFromWork } = require('../shared/workspaceNames');
        const workspace = place ? place.name : (nameFromWork(source.kind === 'spec' ? source.ref : source.title) || null);
        const { record, decided } = ctx.requestApproval({
          action: 'work_start',
          target: `${source.kind}:${source.ref}`,
          summary: rules.workSummary({ action: 'work_start', kind: source.kind, title: source.title, ref: source.ref, flowMode, workspace: { name: workspace, existing: !!place } }),
          payload: { kind: source.kind, ref: source.ref, title: source.title, flowMode, workspace, existing: !!place }
        });
        const waitS = Math.max(0, Math.min(MAX_WAIT_S, args.wait === undefined ? DEFAULT_SEND_WAIT_S : Number(args.wait) || 0));
        const rec = await Promise.race([decided, expire(waitS * 1000)]);
        if (!rec) {
          whenDecided(chief, record, decided, () => startInWorkspace(chief, work));
          return { outcome: 'pending_approval', reason: 'Waiting for the user to approve in Frame. It starts on approval; check terminals_list later. Do not start it again.' };
        }
        if (rec.status === 'rejected') return rejection('The user rejected starting it.', rec);
        if (rec.status === 'cancelled') return { outcome: 'cancelled', reason: rec.reason || 'The approval was cancelled.' };
        return startInWorkspace(chief, work);
      }
    });
  }

  if (adapter.queue) registerQueueTools();
  registerWorkTools();

  // What the Chief's Start queue button types into the Chief's own session
  // (work-queue T12). The user pressed it, so this is the user's instruction.
  const QUEUE_START_PROMPT = 'Work the queue now: call queue_list, start the items listed in `next` with queue_start, follow each with terminal_wait and terminal_read, record how each ended with queue_update, start the next ones as slots free up, and stop when nothing is left to start. Then report briefly: what ran, what is in review, what needs me.';

  /** What the Start queue button says to the Chief, or why there is nothing to say: `{ ok, text }` | `{ ok: false, reason }`. */
  function queuePrompt(projectPath) {
    if (!adapter.queue) return { ok: false, reason: 'This machine has no queue.' };
    const q = queueOf(projectPath);
    if (!q.items.some((it) => ['queued', 'interrupted', 'running'].includes(it.state))) return { ok: false, reason: 'Nothing in this machine\'s queue to start.' };
    return { ok: true, text: QUEUE_START_PROMPT };
  }

  /** The Start queue button: one message into the Chief's session (`{ ok, reason? }`). */
  function queueStart(chiefId) {
    const chief = byChiefId.get(chiefId);
    if (!chief) return { ok: false, reason: 'The Chief is not running — start it first.' };
    const prompt = queuePrompt(chief.projectPath);
    if (!prompt.ok) return prompt;
    enqueueDelivery(chief, chiefId, prompt.text, { system: true });
    return { ok: true };
  }

  /** A queue item's terminal went away while it ran: interrupted (D19), unless the Chief already recorded the end. */
  function queueTerminalGone(terminalId) {
    const rec = queueTerminals.get(terminalId);
    if (!rec) return;
    queueTerminals.delete(terminalId);
    try {
      const qrules = require('../shared/queueRules');
      const it = qrules.find(queueOf(rec.projectPath), rec.itemId);
      if (it && it.state === 'running' && it.terminalId === terminalId) {
        queueChange(rec.projectPath, (cur) => qrules.setState(cur, rec.itemId, 'interrupted', { note: 'Its terminal closed.' }, { now: new Date().toISOString() }));
      }
    } catch (e) {
      log('warn', `queue interrupt failed: ${e.message}`);
    }
  }

  // ─── Chief lifecycle ───────────────────────────────────

  function publicChief(chief) {
    return { chiefId: chief.chiefId, projectPath: chief.projectPath, machine, ...(chief.inbox ? { chat: true } : {}) };
  }

  /**
   * Register a Chief that is a conversation on Frame's own screen
   * (chief-chat-screen): no token and no socket, its tools come in through
   * `callTool`. `inbox` = { ready() → boolean, deliver(text) → false to try
   * again } takes what Frame writes to it; while it is not ready, notes wait
   * and merge, as they do for a terminal Chief at work.
   */
  function registerChat({ chiefId, projectPath, inbox } = {}) {
    if (!chiefId || !projectPath || !inbox) throw new Error('registerChat needs chiefId, projectPath and inbox');
    stopChief(chiefId, { reason: 'The Chief restarted.' });
    const chief = { token: null, chiefId, projectPath, inbox, conns: 0, linkedOnce: true };
    byChiefId.set(chiefId, chief);
    startWatcher(chief);
    log('info', `Chief conversation ${chiefId} registered for ${projectPath} on ${machine}`);
    return publicChief(chief);
  }

  /** One tool call of a registered Chief → `{ ok, result }` | `{ ok: false, code, message }`. `gone()` turns true when nobody waits for it any more. */
  async function callTool(chiefId, name, args, { gone } = {}) {
    const chief = byChiefId.get(chiefId);
    if (!chief) return { ok: false, code: 'stopped', message: 'The Chief stopped.' };
    const tool = registry.get(name);
    if (!tool) return { ok: false, code: 'unknown-tool', message: `No tool ${name}` };
    try {
      return { ok: true, result: await tool.run(chief, args || {}, toolContext(chief, { gone })) };
    } catch (e) {
      return { ok: false, code: 'internal', message: e.message };
    }
  }

  /** A terminal the user points at on the Chief screen, checked as the Chief's are; `refusal` when its prompt cannot be answered from there. */
  function promptTarget(projectPath, terminalId) {
    const all = (adapter.listTerminals(projectPath) || []).map((t) => ({ machine, ...t }));
    const t = rules.scopeFilter(all, { projectPath, machine }).find((x) => x.id === terminalId) || null;
    return { t, refusal: rules.answerRefusal(t ? { id: t.id, ...statusOf(t.id) } : null, {}) };
  }

  /** The prompt an agent waits on, for the user to answer on the Chief screen: `{ ok, prompt }` | `{ ok: false, code, reason }`. */
  async function readPromptFor(projectPath, terminalId) {
    const { refusal } = promptTarget(projectPath, terminalId);
    if (refusal) return { ok: false, ...refusal };
    const prompt = await readPrompt(terminalId);
    return prompt ? { ok: true, prompt: promptView(prompt) } : { ok: false, code: 'unreadable', reason: 'Frame cannot read this prompt; answer it in its terminal.' };
  }

  /** The user's own answer to it, typed as the Chief's answers are: only if the same prompt is still there. Any listed option is theirs to pick. */
  async function answerFor(projectPath, terminalId, { prompt, choice } = {}) {
    const { refusal } = promptTarget(projectPath, terminalId);
    if (refusal) return { outcome: 'refused', ...refusal };
    const bad = promptAnswer.choiceRefusal(prompt, choice);
    if (bad) return { outcome: 'refused', code: bad.code, reason: bad.reason };
    return answerNow(null, terminalId, prompt, Number(choice));
  }

  /** Copy lead-mcp.js + leadProtocol.js out of the app (asar) so a plain node can run them. */
  function materialize() {
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const mcp = path.join(runDir, 'lead-mcp.js');
    fs.writeFileSync(mcp, fs.readFileSync(path.join(TEMPLATE_DIR, 'lead-mcp.js')));
    fs.writeFileSync(path.join(runDir, 'leadProtocol.js'), fs.readFileSync(PROTOCOL_FILE));
    return mcp;
  }

  /**
   * Register a Chief terminal and return the command that starts its Claude
   * session: `claude --mcp-config <file> --allowedTools 'mcp__frame-lead__*'`.
   * A Chief already registered for the terminal gets a fresh token (a restart).
   */
  async function startChief({ chiefId, projectPath, platform = process.platform } = {}) {
    if (!chiefId || !projectPath) throw new Error('startChief needs chiefId and projectPath');
    stopChief(chiefId, { reason: 'The Chief restarted.' });
    const sock = await ensureServer();
    const mcp = materialize();
    const token = proto.generateToken();
    const chief = { token, chiefId, projectPath, conns: 0, linkedOnce: false };
    chiefs.set(token, chief);
    byChiefId.set(chiefId, chief);
    const config = {
      mcpServers: {
        [MCP_SERVER_KEY]: {
          type: 'stdio',
          command: nodePath,
          args: [mcp],
          env: { ELECTRON_RUN_AS_NODE: '1', FRAME_LEAD_SOCKET: sock, FRAME_LEAD_TOKEN: token }
        }
      }
    };
    const configFile = path.join(runDir, `lead-${String(chiefId).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
    fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    try { fs.chmodSync(configFile, 0o600); } catch (_) { /* Windows */ }
    const command = `claude --mcp-config ${shellQuote(configFile, platform)} --allowedTools ${shellQuote(ALLOWED_TOOLS, platform)}`;
    startWatcher(chief);
    log('info', `Chief ${chiefId} registered for ${projectPath} on ${machine}`);
    return { command, configFile, mode: getMode(projectPath) };
  }

  /** Forget a Chief: its token stops working, its approvals and queued sends are cancelled. */
  function stopChief(chiefId, { reason = 'The Chief stopped.' } = {}) {
    const chief = byChiefId.get(chiefId);
    if (!chief) return false;
    cancelWhere((r) => r.chiefId === chiefId, reason); // still registered: the window and the trace hear of it
    if (chief.token) chiefs.delete(chief.token);
    byChiefId.delete(chiefId);
    stopWatcher(chiefId);
    for (const [targetId, items] of queues) {
      const keep = items.filter((it) => it.chiefId !== chiefId);
      for (const it of items) if (it.chiefId === chiefId) settle(it, { outcome: 'cancelled', reason });
      if (keep.length) queues.set(targetId, keep); else queues.delete(targetId);
    }
    try { fs.unlinkSync(path.join(runDir, `lead-${String(chiefId).replace(/[^A-Za-z0-9._-]/g, '_')}.json`)); } catch (_) { /* gone */ }
    return true;
  }

  /** A terminal went away: drop its queue and cancel approvals aimed at it (or made by it, if it was a Chief). */
  function terminalGone(terminalId) {
    if (byChiefId.has(terminalId)) stopChief(terminalId, { reason: 'The Chief terminal closed.' });
    if (adapter.queue) queueTerminalGone(terminalId);
    cancelWhere((r) => r.target === terminalId, 'The target terminal closed.');
    const d = rules.dropTarget(queues, terminalId);
    queues = d.queues;
    for (const it of d.dropped) settle(it, { outcome: 'cancelled', reason: 'The terminal closed.' });
  }

  /** Whether a registered Chief's session is on the socket: its MCP server connects at startup and stays (shared/chiefLink). */
  function linkOf(chief) {
    if (chief.inbox) return LINK.CONNECTED; // no socket to lose
    if (chief.conns > 0) return LINK.CONNECTED;
    return chief.linkedOnce ? LINK.LOST : LINK.STARTING;
  }

  /** The registered Chiefs (of a project, or all), each with its session's link. */
  function chiefsFor(projectPath) {
    return [...byChiefId.values()].filter((c) => !projectPath || c.projectPath === projectPath).map((c) => ({ ...publicChief(c), link: linkOf(c) }));
  }

  function close() {
    stopped = true;
    for (const id of [...byChiefId.keys()]) stopChief(id, { reason: 'Frame is shutting down.' });
    if (server) {
      try { server.close(); } catch (_) { /* closed */ }
      server = null;
    }
    if (socketPath && process.platform !== 'win32') try { fs.unlinkSync(socketPath); } catch (_) { /* gone */ }
  }

  return {
    startChief,
    stopChief,
    terminalGone,
    chiefsFor,
    decide,
    pending,
    getMode,
    setMode,
    getNotes,
    setNotes,
    register, // the work-queue spec adds tools here (D19)
    startAgent: (chiefId, terminalId, opts) => startAgent(byChiefId.get(chiefId), terminalId, opts),
    queueStart,
    queuePrompt,
    registerChat,
    callTool,
    instructions,
    readPromptFor,
    answerFor,
    toolDefinitions,
    close,
    get socketPath() { return socketPath; },
    // tests / diagnostics
    _handle: handle,
    _chiefForToken: chiefForToken
  };
}

module.exports = { createLeadHost, shellQuote, sessionBlock, ALLOWED_TOOLS, MCP_SERVER_KEY, INSTRUCTIONS_LIMIT };
