/**
 * Frame Server closes a workspace's terminals itself
 * (server-memory-and-test-load): `closeWorkspace` closes only that
 * workspace's terminals, announces them, and hands their sessions to the
 * leftover sweep; `sweepSessions` kills what is still in those sessions
 * after the grace time, on Linux only. node-pty is stubbed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');
const { EventEmitter } = require('events');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-close-'));
process.env.HOME = path.join(SANDBOX, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });

let pid = 7000;
const fakePty = {
  spawn() {
    const e = new EventEmitter();
    return { pid: ++pid, onData: (fn) => e.on('data', fn), onExit: (fn) => e.on('exit', fn), write() {}, resize() {}, kill() { setImmediate(() => e.emit('exit', { exitCode: 0 })); } };
  }
};
const loadOriginal = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'node-pty') return fakePty;
  return loadOriginal.call(this, request, ...rest);
};

const shim = require('../src/server/electronShim');
const handle = shim.install({ home: path.join(SANDBOX, 'server-home'), version: '0.0.0' });
const methods = {};
const events = [];
const swept = [];
const terminalsModule = require('../src/server/terminals');
const terminals = terminalsModule.setup({
  shim: handle,
  registerMethods: (m) => Object.assign(methods, m),
  broadcast: (channel, payload) => events.push([channel, payload]),
  sweep: async (sessions) => { swept.push(sessions); return { killed: 0 }; }
});

const APP = '/srv/projects/app';
const open = (opts) => methods['terminals.create']({ cwd: process.env.HOME, ...opts });
const listed = async () => (await methods['terminals.list']({})).map((t) => t.terminalId);
const tick = () => new Promise((r) => setTimeout(r, 20));

test('closeWorkspace closes that workspace\'s terminals and no other', async () => {
  const a1 = await open({ projectPath: APP, workspaceId: 'w1' });
  const a2 = await open({ projectPath: APP, workspaceId: 'w1' });
  const other = await open({ projectPath: APP, workspaceId: 'w2' });
  const elsewhere = await open({ projectPath: '/srv/projects/other', workspaceId: 'w1' });
  const home = await open({ home: true, homeFor: '/Users/me/app', homeWorkspace: 'w1' });
  const chief = await open({ projectPath: APP, workspaceId: 'main', lead: true });
  events.length = 0; swept.length = 0;

  const res = await terminals.closeWorkspace(APP, 'w1', 'its workspace was archived');
  assert.deepEqual(res, { closed: 2, killed: 0 });
  await tick();
  const still = await listed();
  assert.ok(!still.includes(a1.terminalId) && !still.includes(a2.terminalId), 'both are gone');
  for (const t of [other, elsewhere, home, chief]) assert.ok(still.includes(t.terminalId), 'the others still run');
  assert.deepEqual(events.filter(([c]) => c === 'terminal.destroyed').map(([, p]) => p.terminalId).sort(), [a1.terminalId, a2.terminalId].sort(), 'a connected desktop is told');
  assert.equal(swept.length, 1, 'the leftover sweep ran once');
  assert.equal(swept[0].length, 2, 'with the two closed terminals\' sessions');
  assert.ok(swept[0].every((p) => Number.isInteger(p) && p > 7000));
});

test('closeWorkspace with nothing to close resolves at once and does not sweep', async () => {
  swept.length = 0;
  assert.deepEqual(await terminals.closeWorkspace(APP, 'no-such-workspace'), { closed: 0, killed: 0 });
  assert.deepEqual(swept, []);
});

test('closeWorkspace never targets main, where the Chief lives', async () => {
  const before = await listed();
  assert.deepEqual(await terminals.closeWorkspace(APP, 'main'), { closed: 0, killed: 0 });
  assert.deepEqual(await terminals.closeWorkspace(null, 'w2'), { closed: 0, killed: 0 });
  assert.deepEqual(await terminals.closeWorkspace(APP, null), { closed: 0, killed: 0 });
  assert.deepEqual(await listed(), before);
});

test('terminals.destroy from a desktop still closes one terminal', async () => {
  const t = await open({ projectPath: APP, workspaceId: 'w9' });
  await methods['terminals.destroy']({ terminalId: t.terminalId, reason: 'closed by the user' });
  assert.ok(!(await listed()).includes(t.terminalId));
  await methods['terminals.destroy']({ terminalId: 'srv-zzzzzz-99' }); // unknown: nothing happens
});

test('a failing sweep does not fail the close', async () => {
  const methods2 = {};
  const t2 = terminalsModule.setup({ shim: handle, registerMethods: (m) => Object.assign(methods2, m), broadcast() {}, sweep: async () => { throw new Error('ps is missing'); } });
  await methods2['terminals.create']({ projectPath: APP, workspaceId: 'wx', cwd: process.env.HOME });
  assert.deepEqual(await t2.closeWorkspace(APP, 'wx'), { closed: 1, killed: 0 });
});

// ─── the sweep ─────────────────────────────────────────────

const { sweepSessions } = terminalsModule;

test('the sweep kills what is still in the closed sessions after the grace time', async () => {
  const killed = [];
  // 100 is a closed terminal's shell; 101 and 102 ignore the hang-up. 200 is another session.
  const res = await sweepSessions([100], { platform: 'linux', list: async () => '101 100\n102 100\n200 200\n', kill: (p) => killed.push(p), graceMs: 30, pollMs: 5 });
  assert.deepEqual(res, { killed: 2 });
  assert.deepEqual(killed, [101, 102]);
});

test('the sweep waits and kills nothing when the session empties on its own', async () => {
  const killed = [];
  let calls = 0;
  const list = async () => (++calls < 3 ? '101 100\n' : '200 200\n');
  const res = await sweepSessions([100], { platform: 'linux', list, kill: (p) => killed.push(p), graceMs: 500, pollMs: 5 });
  assert.deepEqual(res, { killed: 0 });
  assert.deepEqual(killed, []);
  assert.ok(calls >= 3, 'it looked again until the session was empty');
});

test('the sweep does nothing off Linux, with no sessions, or when ps answers nothing', async () => {
  let asked = 0;
  const list = async () => { asked += 1; return '101 100\n'; };
  const kill = () => { throw new Error('must not kill'); };
  assert.deepEqual(await sweepSessions([100], { platform: 'darwin', list, kill }), { killed: 0 });
  assert.deepEqual(await sweepSessions([], { platform: 'linux', list, kill }), { killed: 0 });
  assert.deepEqual(await sweepSessions([null, 0, 'x'], { platform: 'linux', list, kill }), { killed: 0 });
  assert.equal(asked, 0);
  assert.deepEqual(await sweepSessions([100], { platform: 'linux', list: async () => '', kill, graceMs: 20, pollMs: 5 }), { killed: 0 });
});

test('a process that is gone when the kill arrives is not counted', async () => {
  const res = await sweepSessions([100], { platform: 'linux', list: async () => '101 100\n102 100\n', kill: (p) => { if (p === 101) throw new Error('ESRCH'); }, graceMs: 10, pollMs: 5 });
  assert.deepEqual(res, { killed: 1 });
});
