/**
 * chiefLink — a connected Chief told from any other program in the Chief
 * terminal. Pinned: the decision for a typed `claude`, Start Chief, a server
 * Chief found running, exit and restart, an older or unreachable server; the
 * host's link against the real lead-mcp.js process; and the desktop's
 * LEAD_LINK answer for local and server Chiefs.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');
const { spawn } = require('child_process');
const { LINK, LOST_GRACE_MS, linkFrom, createSession, started, onForeground, onLink, viewOf, startAction } = require('../src/shared/chiefLink');
const { createLeadHost } = require('../src/main/leadHost');
const { IPC } = require('../src/shared/ipcChannels');

const CLAUDE = { processName: 'claude', shellName: 'zsh' };
const SHELL = { processName: 'zsh', shellName: 'zsh' };
const AGENT = { agent: true };
const START_OVERLAY = { overlay: true, chief: false, notice: false };
const CHIEF = { overlay: false, chief: true, notice: false };
const NOTICE = { overlay: false, chief: false, notice: true };

// ─── the decision ─────────────────────────────────────────

test('a claude typed into the Chief terminal shows the notice, not a running Chief', () => {
  const s = onLink(onForeground(createSession(), CLAUDE), linkFrom([], 'term-1'), 0);
  assert.deepEqual(viewOf(s, AGENT), NOTICE);
});

test('another program there is not the Chief either, but gets no notice', () => {
  const s = onLink(onForeground(createSession(), { processName: 'vim', shellName: 'zsh' }), LINK.NONE, 0);
  assert.deepEqual(viewOf(s, { agent: false }), { overlay: false, chief: false, notice: false });
});

test('Start Chief shows no notice at any moment of the start', () => {
  let s = started();
  assert.deepEqual(viewOf(s, AGENT), CHIEF);
  s = onForeground(s, SHELL); // the poll still sees the shell before claude is up
  assert.deepEqual(viewOf(s), CHIEF);
  s = onLink(s, LINK.STARTING, 0);
  s = onLink(onForeground(s, CLAUDE), LINK.STARTING, 120000); // e.g. the folder-trust dialog left open
  assert.deepEqual(viewOf(s, AGENT), CHIEF);
  assert.deepEqual(viewOf(onLink(s, LINK.CONNECTED, 120001), AGENT), CHIEF);
});

test('a server Chief found running after a reconnect or reload shows its session', () => {
  const s = onForeground(createSession(), CLAUDE);
  assert.deepEqual(viewOf(s, AGENT), CHIEF, 'before the server answered: neither Start nor a notice');
  assert.deepEqual(viewOf(onLink(s, LINK.CONNECTED, 0), AGENT), CHIEF);
});

test('back at the shell the notice goes and Start works again', () => {
  let s = onLink(onForeground(createSession(), CLAUDE), LINK.NONE, 0);
  s = onForeground(s, SHELL);
  assert.deepEqual(viewOf(s), START_OVERLAY);
  assert.deepEqual(onLink(s, LINK.NONE, 1), s, 'a late answer changes nothing');
  assert.deepEqual(viewOf(onLink(started(), LINK.STARTING, 2), AGENT), CHIEF);
});

test('a host that cannot be asked never warns, and does not undo what is known', () => {
  assert.equal(linkFrom(null, 'x'), LINK.UNKNOWN);
  assert.equal(linkFrom(undefined, 'x'), LINK.UNKNOWN);
  const s = onForeground(createSession(), CLAUDE);
  assert.deepEqual(viewOf(onLink(s, LINK.UNKNOWN, 0), AGENT), CHIEF);
  const typed = onLink(s, LINK.NONE, 0);
  assert.deepEqual(viewOf(onLink(typed, LINK.UNKNOWN, 1), AGENT), NOTICE);
});

test('an older server lists a registered Chief without a link: connected', () => {
  const old = [{ chiefId: 'srv-a-1', projectPath: '/p', machine: 'server', pending: [] }];
  assert.equal(linkFrom(old, 'srv-a-1'), LINK.CONNECTED);
  assert.equal(linkFrom(old, 'srv-a-2'), LINK.NONE);
});

test('a lost link warns only once it outlasts an ordinary exit, and clears when it is back', () => {
  let s = onLink(onForeground(started(), CLAUDE), LINK.CONNECTED, 0);
  s = onLink(s, LINK.LOST, 1000);
  assert.deepEqual(viewOf(s, AGENT), CHIEF);
  assert.deepEqual(viewOf(onForeground(s, SHELL)), START_OVERLAY, 'an exit: no notice on the way');
  s = onLink(s, LINK.LOST, 1000 + LOST_GRACE_MS); // quit, then a plain claude between two polls
  assert.deepEqual(viewOf(s, AGENT), NOTICE);
  assert.deepEqual(viewOf(onLink(s, LINK.CONNECTED, 9000), AGENT), CHIEF);
});

test('an idle shell named by its path (Linux) or as a login shell is not a running Chief', () => {
  for (const [processName, shellName] of [['/bin/bash', 'bash'], ['-bash', 'bash'], ['bash', 'bash'], ['zsh', 'zsh'], ['/usr/bin/zsh', 'zsh']]) {
    const s = onForeground(createSession(), { processName, shellName });
    assert.deepEqual(viewOf(s), START_OVERLAY, processName);
    assert.equal(startAction(s), 'start', processName);
  }
  for (const processName of ['claude', 'node', '2.1.353']) {
    assert.equal(onForeground(createSession(), { processName, shellName: 'bash' }).running, true, processName);
  }
});

test('a plain claude left for a shell named by its path brings Start back', () => {
  let s = onForeground(createSession(), { processName: '/bin/bash', shellName: 'bash' });
  s = onLink(onForeground(s, { processName: 'claude', shellName: 'bash' }), LINK.NONE, 0);
  assert.equal(startAction(s), 'occupied');
  s = onForeground(s, { processName: '/bin/bash', shellName: 'bash' });
  assert.deepEqual(s, createSession());
  assert.deepEqual(viewOf(s), START_OVERLAY);
  assert.equal(startAction(s), 'start');
});

// ─── the host's answer ────────────────────────────────────

const until = async (fn, what) => {
  for (let i = 0; i < 400; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`timed out: ${what}`);
};

function makeHost() {
  const adapter = {
    listTerminals: () => [], status: () => ({ status: 'ended', agent: null }), pasteMode: () => false, lastUserInputAt: () => null,
    readScreen: async () => '', transcriptFor: async () => null, write() {}, orchestrationIds: () => []
  };
  return createLeadHost({ machine: 'desktop', adapter, homeDir: fs.mkdtempSync(path.join(os.tmpdir(), 'chief-link-')) });
}

/** What Claude Code does with the Chief's --mcp-config: run the server and initialize it. */
function connect(configFile) {
  const { command, args, env } = JSON.parse(fs.readFileSync(configFile, 'utf8')).mcpServers['frame-lead'];
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
  return child;
}

test('the host: none → starting → connected → lost, and none after a stop or on a fresh host', async () => {
  const host = makeHost();
  const link = () => linkFrom(host.chiefsFor(null), 'term-1');
  const children = [];
  try {
    assert.equal(link(), LINK.NONE, 'before a start');
    const first = await host.startChief({ chiefId: 'term-1', projectPath: '/p' });
    assert.equal(link(), LINK.STARTING);
    children.push(connect(first.configFile));
    await until(() => link() === LINK.CONNECTED, 'connected');
    children[0].stdin.end();
    await until(() => link() === LINK.LOST, 'lost');

    const second = await host.startChief({ chiefId: 'term-1', projectPath: '/p' }); // Start again
    assert.equal(link(), LINK.STARTING);
    children.push(connect(second.configFile));
    await until(() => link() === LINK.CONNECTED, 'connected again');
    host.stopChief('term-1');
    assert.equal(link(), LINK.NONE, 'after a stop');
  } finally {
    children.forEach((c) => c.kill());
    host.close();
  }
  const fresh = makeHost(); // a server restart: its terminals are gone too
  assert.deepEqual(fresh.chiefsFor(null), []);
  fresh.close();
});

// ─── the desktop's answer (leadManager) ───────────────────

test('LEAD_LINK: local from this Mac\'s host, server from lead.pending; offline or too old is unknown', async () => {
  const links = new Map();
  const loadOriginal = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return { app: { getPath: () => os.tmpdir() }, ipcMain: {}, BrowserWindow: class {} };
    if (request === './ptyManager') return { onTerminalExit() {}, serverTerminalInfo: () => null };
    if (request === './serverConnection') return { of: (key) => links.get(key) || null, on() {}, all: () => [...links.values()] };
    return loadOriginal.call(this, request, ...rest);
  };
  const handlers = {};
  const leadManager = require('../src/main/leadManager');
  try {
    leadManager.setupIPC({ handle: (ch, fn) => { handlers[ch] = fn; }, on() {} });
    const ask = (terminalId) => handlers[IPC.LEAD_LINK](null, { terminalId });
    assert.equal(await ask('term-1'), LINK.UNKNOWN, 'no host yet');
    leadManager.init(null);
    assert.equal(await ask('term-1'), LINK.NONE);

    const server = (call) => ({ isConnected: () => true, call });
    const id = 'srv-k1.ab12cd-3';
    assert.equal(await ask(id), LINK.UNKNOWN, 'server offline');
    links.set('k1', server(async (method) => { throw new Error(`Unknown method ${method}`); }));
    assert.equal(await ask(id), LINK.UNKNOWN, 'a server without the Chief methods');
    links.set('k1', server(async () => [{ chiefId: 'srv-ab12cd-3', pending: [] }]));
    assert.equal(await ask(id), LINK.CONNECTED, 'an older server: registered');
    links.set('k1', server(async () => []));
    assert.equal(await ask(id), LINK.NONE, 'an older server: not registered');
    links.set('k1', server(async (method) => (method === 'lead.pending' ? [{ chiefId: 'srv-ab12cd-3', link: 'lost', pending: [] }] : null)));
    assert.equal(await ask(id), LINK.LOST);
  } finally {
    leadManager.shutdown();
    Module._load = loadOriginal;
  }
});
