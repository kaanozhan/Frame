/**
 * The Chief's conversation on Frame Server (chief-chat-screen T11): the real
 * src/server/lead.js over the real leadHost, conversation host and agent
 * session host, with stub terminals and fake-claude.js as the CLI. Requests go
 * through the server's method table, events through its broadcast, so what is
 * tested is what a desktop sees.
 */

const { test, after } = require('node:test');
const Module = require('node:module');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fsc-')));
process.env.HOME = path.join(SANDBOX, 'home');
process.env.FRAME_SERVER_HOME = path.join(SANDBOX, 'server-home');
fs.mkdirSync(process.env.HOME, { recursive: true });
require('../src/server/electronShim').install({ home: process.env.FRAME_SERVER_HOME, version: '0.0.0' });

const { createAgentSessionHost } = require('../src/main/agentSessionHost');
const { METHODS } = require('../src/shared/chiefChat');
const { IPC } = require('../src/shared/ipcChannels');
const lead = require('../src/server/lead');
const { toServerId, toLocalId } = require('../src/server/terminals');
const TERM = toServerId('term-1'); // as a desktop knows it, with this run's boot in it
const FAKE = path.join(__dirname, 'fixtures/fake-claude.js');
const STORE = path.join(process.env.FRAME_SERVER_HOME, 'userData', 'chief-chats.json');

const running = [];
after(() => {
  for (const s of running) try { s.stop(); } catch (_) { /* stopped */ }
  fs.rmSync(SANDBOX, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let seq = 0;
function project() {
  const P = path.join(SANDBOX, `project-${++seq}`);
  fs.mkdirSync(path.join(P, '.frame', 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(P, '.frame', 'config.json'), '{}');
  return P;
}

/** One run of the server over a home that outlives it. `terms`: server terminal id → { status, agent }. */
function server(P, { terms = {} } = {}) {
  const fakeDir = path.join(P, '..', `fake-${path.basename(P)}`);
  fs.mkdirSync(fakeDir, { recursive: true });
  const sessions = createAgentSessionHost({
    baseDir: path.join(SANDBOX, 'sessions', path.basename(P)), nodePath: process.execPath,
    command: { file: process.execPath, args: [FAKE] }, env: () => ({ ...process.env, FAKE_CLAUDE_DIR: fakeDir })
  });
  const methods = {};
  const sent = [];
  const writes = [];
  const of = (id) => terms[toServerId(id)] || null;
  const part = lead.setup({
    registerMethods: (m) => Object.assign(methods, m),
    broadcast: (channel, payload) => sent.push([channel, JSON.parse(JSON.stringify(payload))]),
    sessions,
    terminals: {
      terminalsOf: (p) => (p === P ? Object.entries(terms).map(([id, t]) => ({ id, projectPath: P, workspace: 'main', cwd: P, name: t.name || null })) : []),
      metaOf: (id) => (terms[id] ? { projectPath: P, mirror: { text: async () => '' } } : null),
      ptyManager: {
        onTerminalExit() {}, agentStatus: (id) => of(id) || { status: 'ended', agent: null }, pasteMode: () => true,
        getLastUserInputAt: () => null, getForegroundPid: async () => null, writeToTerminal: (id, data) => writes.push([id, data])
      }
    }
  });
  const run = { methods, sent, writes, stop: () => { part.stop(); sessions.close(); }, events: (type) => sent.filter(([c, p]) => c === 'chief.event' && p.projectPath === P && (!type || p.event.type === type)).map(([, p]) => p.event) };
  running.push(run);
  return run;
}

async function until(pred, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('every method of the conversation is served, beside the ones older desktops use', async () => {
  const { methods } = server(project());
  for (const name of Object.keys(METHODS)) assert.equal(typeof methods[`chief.${name}`], 'function', name);
  for (const name of Object.keys(methods)) assert.match(name, /^[a-z]+\.[a-zA-Z]+$/, 'a name the protocol accepts');
  for (const name of ['start', 'stop', 'mode', 'notes', 'pending', 'decide', 'queueStart']) assert.equal(typeof methods[`lead.${name}`], 'function', name);
  assert.equal((await methods['chief.summary']({})).ok, false, 'no project named');
});

test('the first message starts the Chief in the clone, with the server in its role; its words reach every desktop', async () => {
  const P = project();
  const { methods, sent, events } = server(P, { terms: { [TERM]: { status: 'ready', agent: 'claude', name: '1st Terminal' } } });
  const before = await methods['chief.open']({ projectPath: P });
  assert.deepEqual([before.state.status, before.events, before.mode, before.notes], ['none', [], 'user-guided', true]);

  assert.deepEqual(await methods['chief.send']({ projectPath: P, text: 'tool terminals_list {}' }), { ok: true });
  await until(() => events('turn_end').length === 1, 'the first turn');
  assert.match(events('text').at(-1).text, new RegExp(TERM), 'it sees this server\'s terminals by their own ids');
  assert.ok(sent.some(([c, p]) => c === 'chief.state' && p.state.status === 'working'));
  const { state } = await methods['chief.open']({ projectPath: P });
  const [argv] = JSON.parse(fs.readFileSync(path.join(SANDBOX, `fake-${path.basename(P)}`, `${state.sessionId}.argv.json`), 'utf8'));
  assert.match(argv[argv.indexOf('--append-system-prompt') + 1], /^# Role: Chief[\s\S]*server/);
  assert.equal(JSON.parse(fs.readFileSync(STORE, 'utf8')).chats[P].sessionId, state.sessionId, 'kept in the server\'s home');
});

test('a card waits without a desktop; whoever decides first wins, and a reason reaches the Chief', async () => {
  const P = project();
  const run = server(P, { terms: { [TERM]: { status: 'ready', agent: 'claude', name: '1st Terminal' } } });
  const { methods, sent, events } = run;
  await methods['chief.send']({ projectPath: P, text: `tool terminal_send {"id":"${TERM}","text":"Go on","wait":30}` });
  const [record] = await until(async () => { const { pending } = await methods['chief.summary']({ projectPath: P }); return pending.length ? pending : null; }, 'the card');
  const pushed = sent.filter(([c]) => c === 'lead.approvals').at(-1)[1];
  assert.deepEqual([pushed.chat, pushed.projectPath, pushed.machine, pushed.pending.length], [true, P, 'server', 1]);
  assert.ok((await methods['lead.pending']({ projectPath: P })).some((c) => c.chat && c.pending.length === 1), 'a desktop that connects later finds it');

  assert.equal((await methods['lead.decide']({ approvalId: record.id, decision: 'rejected', reason: 'Wait for the review' })).ok, true);
  assert.equal((await methods['lead.decide']({ approvalId: record.id, decision: 'approved' })).ok, false, 'a second desktop is too late');
  await until(() => events('turn_end').length === 1, 'the end of the turn');
  assert.match(events('text').at(-1).text, /Wait for the review/);
  const [decided] = events('host').filter((e) => e.name === 'decision');
  assert.deepEqual([decided.data.verdict, decided.data.reason], ['rejected', 'Wait for the review']);
  assert.deepEqual(run.writes, [], 'nothing was typed');

  await methods['chief.settings']({ projectPath: P, patch: { mode: 'full-auto' } });
  await methods['chief.send']({ projectPath: P, text: `tool terminal_send {"id":"${TERM}","text":"Go on now","wait":0}` });
  await until(() => run.writes.length, 'the text typed');
  assert.deepEqual([run.writes[0][0], run.writes[0][1].includes('Go on now')], [toLocalId(TERM), true], 'into that terminal');
});

test('a restarted server has the conversation, and the next message continues it', async () => {
  const P = project();
  const first = server(P);
  await first.methods['chief.send']({ projectPath: P, text: 'hello' });
  await until(() => first.events('turn_end').length === 1, 'the first turn');
  first.stop();

  const second = server(P);
  const open = await second.methods['chief.open']({ projectPath: P });
  assert.equal(open.state.status, 'stopped');
  assert.ok(open.events.some((e) => e.type === 'text' && e.text === 'echo: hello'));
  await second.methods['chief.send']({ projectPath: P, text: 'history' });
  await until(() => second.events('turn_end').length === 1, 'the next turn');
  assert.match(second.events('text').at(-1).text, /hello/, 'the same session');
});

test('the queue shows nothing of the last run as running once the Chief works', async () => {
  const P = project();
  const queueStore = require('../src/main/queueStore');
  queueStore.save(P, { items: [{ id: 'q_1', kind: 'task', ref: 'task-a', state: 'running', terminalId: 'srv-old-3' }] });
  const stateOf = () => queueStore.load(P).items[0].state;
  const { methods } = server(P);
  await methods['chief.summary']({ projectPath: P });
  assert.equal(stateOf(), 'running', 'looking changes nothing');
  await methods['chief.send']({ projectPath: P, text: 'hello' });
  assert.equal(stateOf(), 'interrupted');
});

// ─── the desktop's side: leadManager over a link to that server ──

/** A desktop with one saved server, `k1`. `has(method)`: what the server there can answer. */
function desktop(P, methods, { has = () => true } = {}) {
  const on = {};
  const link = {
    key: 'k1', host: 'devbox', up: true,
    isConnected: () => link.up,
    getStatus: () => ({ state: link.up ? 'connected' : 'reconnecting' }),
    call: async (method, params) => {
      if (!link.up) throw new Error('Not connected to devbox.');
      if (!methods[method] || !has(method)) throw new Error(`Unknown method ${method}`);
      return methods[method](params);
    }
  };
  const row = { location: 'server', serverKey: 'k1', host: 'devbox', projectPath: '/mac/proj', serverProjectPath: P, root: `${P}/ws` };
  const load = Module._load;
  Module._load = function (request, ...rest) {
    if (request === './ptyManager') return { onTerminalExit() {}, serverTerminalInfo: () => null }; // node-pty has no binary on CI's Linux
    if (request === './serverConnection') return { of: (key) => (key === 'k1' ? link : null), all: () => [link], on: (name, fn) => { on[name] = fn; } };
    if (request === './workspaceManager') return { list: async () => ({ workspaces: [{ ...row, offline: !link.up }] }), serverRoots: () => [row], nameOf: () => null };
    return load.call(this, request, ...rest);
  };
  const handlers = {};
  const shown = [];
  const manager = require('../src/main/leadManager');
  manager.setupIPC({ handle: (ch, fn) => { handlers[ch] = fn; }, on() {} });
  manager.init({ isDestroyed: () => false, webContents: { send: (ch, p) => shown.push([ch, p]) } });
  on.connected({}, 'k1');
  return {
    link, shown, on,
    call: (request) => handlers[IPC.CHIEF_CALL](null, { serverKey: 'k1', projectPath: '/mac/proj', ...request }),
    ask: (channel, args = {}) => handlers[channel](null, { projectPath: '/mac/proj', ...args }),
    close: () => { manager.shutdown(); Module._load = load; }
  };
}

test('a desktop talks to the Chief on a server; what it says comes back under this Mac\'s project', async () => {
  const P = project();
  const run = server(P, { terms: { [TERM]: { status: 'ready', agent: 'claude', name: '1st Terminal' } } });
  const mac = desktop(P, run.methods);
  try {
    assert.deepEqual((await mac.ask(IPC.CHIEF_MACHINES)).map((m) => [m.serverKey, m.label, m.kind, m.connected]), [[null, 'This Mac', 'chat', true], ['k1', 'devbox', 'chat', true]]);
    assert.equal((await mac.call({ method: 'open' })).state.status, 'none');
    assert.deepEqual(await mac.call({ method: 'send', text: `tool terminal_send {"id":"${TERM}","text":"Go on","wait":30}` }), { ok: true });
    const pushed = await until(() => run.sent.filter(([c, p]) => c === 'lead.approvals' && p.pending.length).at(-1), 'the card');
    for (const [channel, payload] of run.sent) if (mac.on[channel]) mac.on[channel](payload, 'k1');
    mac.on['chief.event']({ projectPath: '/someone/else', event: { seq: 1 } }, 'k1');

    const card = mac.shown.filter(([c]) => c === IPC.LEAD_APPROVALS).at(-1)[1];
    assert.deepEqual([card.chat, card.projectPath, card.serverKey, card.pending[0].target], [true, '/mac/proj', 'k1', TERM], 'with the server\'s own terminal ids');
    const events = mac.shown.filter(([c]) => c === IPC.CHIEF_EVENT).map(([, p]) => p);
    assert.ok(events.length && events.every((p) => p.projectPath === '/mac/proj' && p.serverKey === 'k1'), 'only projects this Mac knows there');
    assert.ok(!(await mac.ask(IPC.LEAD_PENDING)).some((c) => c.serverKey), 'a conversation is not listed as a terminal Chief');

    assert.equal((await mac.ask(IPC.LEAD_DECIDE, { approvalId: pushed[1].pending[0].id, decision: 'rejected', reason: 'Not now', serverKey: 'k1' })).ok, true);
    await until(() => run.events('turn_end').length === 1, 'the end of the turn');
    assert.match(run.events('text').at(-1).text, /Not now/);

    mac.link.up = false;
    const [, away] = await mac.ask(IPC.CHIEF_MACHINES);
    assert.deepEqual([away.label, away.kind, away.connected, away.link], ['devbox', 'chat', false, 'reconnecting'], 'it keeps its place');
    assert.equal((await mac.call({ method: 'send', text: 'hi' })).reason, 'offline');
    assert.deepEqual(await mac.ask(IPC.LEAD_SERVER_TARGETS), []);
  } finally { mac.close(); }
});

test('an older server keeps its terminal Chief until it is updated', async () => {
  const P = project();
  const run = server(P);
  let updated = false;
  const mac = desktop(P, run.methods, { has: (method) => updated || !method.startsWith('chief.') });
  try {
    const kind = async () => (await mac.ask(IPC.CHIEF_MACHINES))[1].kind;
    assert.equal(await kind(), 'terminal');
    assert.deepEqual((await mac.ask(IPC.LEAD_SERVER_TARGETS)).map((t) => [t.serverKey, t.kind, t.serverProjectPath]), [['k1', 'terminal', P]]);
    const r = await mac.call({ method: 'send', text: 'hi' });
    assert.deepEqual([r.ok, r.reason], [false, 'terminal']);
    assert.match(r.message, /devbox[\s\S]*Update Frame Server/);
    updated = true;
    assert.equal(await kind(), 'terminal', 'asked once per connect');
    mac.on.connected({}, 'k1');
    assert.equal(await kind(), 'chat');
  } finally { mac.close(); }
});
