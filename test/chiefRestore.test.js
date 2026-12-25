/**
 * The Chief across a relaunch: the real sessionRestore, leadManager and
 * leadHost on a temporary home, with the terminals stubbed. A relaunch is a
 * freeze (teardown) and a fresh `init` from the file on disk.
 *
 * Pinned: resumed through Start Chief's launch with fresh config and token;
 * nothing saved, a missing transcript, a failed resume; the record survives
 * ordinary sessions being restored first; each project its own Chief; the
 * mode is kept and nothing is typed to any terminal; old terminal ids refused.
 */

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');
const { IPC } = require('../src/shared/ipcChannels');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-restore-'));
const savedHome = process.env.HOME;
process.env.HOME = HOME;

const A = '/work/a';
const B = '/work/b';
const S1 = 'a89de792-a745-4fbb-a9a5-df6df97cb566';
const S2 = '11111111-2222-3333-4444-555555555555';

const w = {};
const tracked = [];
const ptyStub = {
  onTerminalExit() {}, serverTerminalInfo: () => null,
  listTerminals: (p) => [...w.leads].filter(([, q]) => q === p).map(([id]) => ({ id, projectPath: p, lead: true })).concat({ id: 'term-7', projectPath: p, workspace: 'main', cwd: p }),
  agentStatus: (id) => w.status[id] || { status: 'ready', agent: null },
  pasteMode: () => true, getLastUserInputAt: () => null,
  writeToTerminal: (id, data) => w.writes.push([id, data]),
  isLeadTerminal: (id) => w.leads.has(id),
  leadTerminalOf: (p) => ([...w.leads].find(([, q]) => q === p) || [null])[0]
};
const loadOriginal = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { getPath: () => HOME, on() {} }, ipcMain: {}, BrowserWindow: { getAllWindows: () => [] } };
  if (request === './analytics') return { track: (name) => tracked.push(name) };
  if (request === './ptyManager') return ptyStub;
  if (request === './serverConnection') return { of: () => null, on() {}, all: () => [] };
  return loadOriginal.call(this, request, ...rest);
};
const sessionRestore = require('../src/main/sessionRestore');
const leadManager = require('../src/main/leadManager');
const handlers = {};
const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; }, on: (ch, fn) => { handlers[ch] = fn; } };
leadManager.setupIPC(ipcMain);
sessionRestore.setupIPC(ipcMain);
const call = (ch, payload) => handlers[ch](null, payload);
const resume = (projectPath, terminalId) => call(IPC.LEAD_START, { projectPath, terminalId, resume: true });

const storeFile = path.join(HOME, '.frame', 'session-restore.json');
const saved = () => JSON.parse(fs.readFileSync(storeFile, 'utf8')).projects;
const transcript = (id) => {
  const f = path.join(HOME, `${id}.jsonl`);
  fs.writeFileSync(f, '{}\n');
  return f;
};

/** Frame starts: main's modules read what the last run left; `projects` is the store file. */
function launch(projects) {
  sessionRestore.freeze();
  if (projects) {
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, lastActiveProject: A, projects }));
  }
  leadManager.shutdown();
  leadManager.init(null);
  // The watcher would keep the test process alive.
  const fsSafe = require('../src/main/fsSafe');
  const { safeWatch } = fsSafe;
  fsSafe.safeWatch = () => null;
  try { sessionRestore.init(); } finally { fsSafe.safeWatch = safeWatch; }
}
function openChiefTerminal(id, projectPath) {
  w.leads.set(id, projectPath);
  sessionRestore.registerTerminal(id, { projectPath, lead: true });
}
const record = (chiefId, sessions = []) => ({ savedAt: 1, activeSessionId: null, sessions, ...(chiefId ? { chief: { sessionId: chiefId, transcriptPath: transcript(chiefId) } } : {}) });

let n = 0;
const nextId = () => `term-${100 + ++n}`;

beforeEach(() => {
  Object.assign(w, { leads: new Map(), status: {}, writes: [] });
  tracked.length = 0;
  for (const id of [S1, S2]) fs.rmSync(path.join(HOME, `${id}.jsonl`), { force: true });
});
after(() => {
  leadManager.shutdown();
  Module._load = loadOriginal;
  process.env.HOME = savedHome;
  fs.rmSync(HOME, { recursive: true, force: true });
});

test('the saved Chief is resumed connected, in its saved mode, and nothing is sent anywhere', async () => {
  launch({ [A]: record(S1) });
  await call(IPC.LEAD_MODE_SET, { projectPath: A, mode: 'full-auto' });
  assert.equal(call(IPC.SESSION_RESTORE_GET_LAST_PROJECT), A, 'a Chief alone brings its project back');
  const id = nextId();
  openChiefTerminal(id, A);
  const res = await resume(A, id);
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'full-auto');
  assert.match(res.command, new RegExp(`^claude --resume ${S1} --mcp-config '([^']+)' --allowedTools 'mcp__frame-lead__\\*'$`));
  const config = JSON.parse(fs.readFileSync(/--mcp-config '([^']+)'/.exec(res.command)[1], 'utf8'));
  const { FRAME_LEAD_TOKEN: token } = config.mcpServers['frame-lead'].env;
  assert.equal(leadManager.getHost()._chiefForToken(token).chiefId, id, 'a token this run accepts');
  assert.deepEqual(leadManager.getHost().chiefsFor(A).map((c) => c.chiefId), [id]);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(w.writes, []);
  assert.deepEqual(tracked, [], 'a relaunch is not a start by the user');
  assert.equal(saved()[A].chief.sessionId, S1);
  assert.equal((await resume(A, id)).nothingToResume, true, 'only once');
});

test('nothing saved, or its transcript is gone: nothing starts, and Start Chief works', async () => {
  launch({ [A]: { ...record(null), sessions: [] }, [B]: record(S2) });
  const a = nextId();
  openChiefTerminal(a, A);
  assert.deepEqual(await resume(A, a), { ok: false, nothingToResume: true });

  fs.rmSync(path.join(HOME, `${S2}.jsonl`));
  const b = nextId();
  openChiefTerminal(b, B);
  assert.deepEqual(await resume(B, b), { ok: false, nothingToResume: true });
  assert.deepEqual(leadManager.getHost().chiefsFor(null), []);
  const res = await call(IPC.LEAD_START, { projectPath: B, terminalId: b });
  assert.equal(res.ok, true);
  assert.doesNotMatch(res.command, /--resume/);
  assert.equal(saved()[B], undefined, 'the unusable one is forgotten');
});

test('each project resumes its own Chief', async () => {
  launch({ [A]: record(S1), [B]: record(S2) });
  const [a, b] = [nextId(), nextId()];
  openChiefTerminal(a, A);
  openChiefTerminal(b, B);
  assert.match((await resume(B, b)).command, new RegExp(`--resume ${S2} `));
  assert.match((await resume(A, a)).command, new RegExp(`--resume ${S1} `));
});

test('ordinary sessions restored first do not erase the saved Chief', async () => {
  launch({ [A]: record(S1, [{ tool: 'claude', sessionId: S2, transcriptPath: transcript(S2), cwd: A, name: null, workspaceId: 'main' }]) });
  const plan = call(IPC.SESSION_RESTORE_TAKE, A);
  assert.deepEqual(plan.sessions.map((s) => s.sessionId), [S2], 'the Chief is not among them');
  const lane = nextId();
  sessionRestore.registerTerminal(lane, { projectPath: A });
  call(IPC.SESSION_RESTORE_CLAIM, { terminalId: lane, ...plan.sessions[0] });
  call(IPC.SESSION_RESTORE_DONE, A);
  sessionRestore.onClose(lane); // the record is rewritten, now without ordinary sessions
  assert.equal(saved()[A].chief.sessionId, S1);
  const id = nextId();
  openChiefTerminal(id, A);
  assert.equal((await resume(A, id)).ok, true);
});

test('a resume that exits at once is unregistered and not tried again; a running one is left alone', async () => {
  launch({ [A]: record(S1) });
  const id = nextId();
  openChiefTerminal(id, A);
  await resume(A, id);
  w.status[id] = { status: 'unknown', agent: 'claude' };
  assert.equal(await call(IPC.LEAD_RESUME_CHECK, { terminalId: id }), true);
  assert.equal(leadManager.getHost().chiefsFor(A).length, 1);
  w.status[id] = { status: 'ready', agent: null };
  assert.equal(await call(IPC.LEAD_RESUME_CHECK, { terminalId: id }), false);
  assert.deepEqual(leadManager.getHost().chiefsFor(A), []);
  assert.equal(saved()[A], undefined);
  assert.equal((await call(IPC.LEAD_START, { projectPath: A, terminalId: id })).ok, true);
});

test('quit keeps a running Chief; one the user exited is not kept', async () => {
  launch({ [A]: record(S1) });
  const id = nextId();
  openChiefTerminal(id, A);
  await resume(A, id);
  sessionRestore.onForeground(id, 'claude', 'zsh');
  sessionRestore.freeze();
  sessionRestore.onForeground(id, 'zsh', 'zsh'); // dying on the way out
  sessionRestore.onClose(id);
  assert.equal(saved()[A].chief.sessionId, S1);

  launch();
  const again = nextId();
  w.leads.clear();
  openChiefTerminal(again, A);
  assert.equal((await resume(A, again)).ok, true);
  sessionRestore.onForeground(again, 'claude', 'zsh');
  sessionRestore.onForeground(again, 'zsh', 'zsh');
  assert.equal(saved()[A], undefined);
});

test('a resumed Chief must list the terminals before it uses an id; a fresh one need not', async () => {
  launch({ [A]: record(S1) });
  const id = nextId();
  openChiefTerminal(id, A);
  await resume(A, id);
  const host = leadManager.getHost();
  const chiefNow = () => {
    const file = path.join(HOME, '.frame', 'run', `lead-${id}.json`);
    return host._chiefForToken(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers['frame-lead'].env.FRAME_LEAD_TOKEN);
  };
  const tool = async (chief, name, args = {}) => (await host._handle(chief, { id: 1, type: 'call', tool: name, args })).result;
  const chief = chiefNow();
  assert.equal((await tool(chief, 'terminal_send', { id: 'term-7', text: 'go on', wait: 0 })).code, 'stale-ids');
  assert.deepEqual((await tool(chief, 'terminals_list')).terminals.map((t) => t.id), ['term-7']);
  assert.equal((await tool(chief, 'terminal_read', { id: 'term-7', mode: 'activity' })).id, 'term-7');

  await call(IPC.LEAD_START, { projectPath: A, terminalId: id });
  assert.equal((await tool(chiefNow(), 'terminal_read', { id: 'term-7', mode: 'activity' })).id, 'term-7');
});

test('startChief refuses a session id that is not a UUID', async () => {
  launch({});
  await assert.rejects(leadManager.getHost().startChief({ chiefId: 'term-1', projectPath: A, resumeSessionId: `${S1}; ls` }), /session id/);
});

test('ptyManager: the Chief terminal reports its session and is registered as the Chief', () => {
  const spawned = [];
  const seen = [];
  const outer = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'node-pty') return { spawn: (sh, args, o) => { spawned.push(o.env); return { pid: 1, process: 'zsh', onData() {}, onExit() {}, write() {}, kill() {} }; } };
    if (request === './sessionRestore') return { ...sessionRestore, envFor: (id) => ({ FRAME_TERMINAL_ID: id }), registerTerminal: (id, o) => seen.push([id, o]), freeze() {} };
    return outer.call(this, request, ...rest);
  };
  try {
    const pty = require('../src/main/ptyManager');
    const id = pty.createTerminal(HOME, A, null, null, 'main', { lead: true });
    assert.equal(spawned[0].FRAME_TERMINAL_ID, id);
    assert.deepEqual([seen[0][0], seen[0][1].lead, seen[0][1].projectPath], [id, true, A]);
    assert.throws(() => pty.createTerminal(HOME, A, null, null, 'main', { lead: true }), (e) => e.code === 'LEAD_EXISTS');
    pty.createTerminal(HOME, A);
    assert.equal(seen[1][1].lead, false);
    pty.destroyAll();
  } finally {
    Module._load = outer;
  }
});
