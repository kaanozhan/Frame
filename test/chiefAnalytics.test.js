/**
 * The Chief's analytics events (leadManager): sent by the desktop, once per
 * start and per decision, for this Mac's Chief and a server's alike. The real
 * leadManager and leadHost run with the terminals, the server links and
 * analytics stubbed.
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');
const { IPC } = require('../src/shared/ipcChannels');
const { validateEvent } = require('../src/main/analyticsEvents');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-analytics-'));
const savedHome = process.env.HOME;
process.env.HOME = HOME;

const tracked = [];
const links = new Map();
const loadOriginal = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { getPath: () => HOME }, ipcMain: {}, BrowserWindow: class {} };
  if (request === './analytics') return { track: (name, props) => tracked.push([name, props]) };
  if (request === './ptyManager') {
    return {
      onTerminalExit() {}, serverTerminalInfo: () => null, listTerminals: () => [], agentStatus: () => ({ status: 'ready', agent: null }),
      isLeadTerminal: (id) => id === 'term-1', leadTerminalOf: (p) => (p === '/p' ? 'term-1' : null)
    };
  }
  if (request === './serverConnection') return { of: (key) => links.get(key) || null, on() {}, all: () => [...links.values()] };
  return loadOriginal.call(this, request, ...rest);
};
const leadManager = require('../src/main/leadManager');
const handlers = {};
leadManager.setupIPC({ handle: (ch, fn) => { handlers[ch] = fn; }, on() {} });
leadManager.init(null);
after(() => {
  leadManager.shutdown();
  Module._load = loadOriginal;
  process.env.HOME = savedHome;
  fs.rmSync(HOME, { recursive: true, force: true });
});

/** What `fn` sent; every event must pass the registry whole. */
async function sentBy(fn) {
  tracked.length = 0;
  await fn();
  for (const [name, props] of tracked) assert.deepEqual(validateEvent(name, props), props, name);
  return tracked.slice();
}
const invoke = (ch, payload) => handlers[ch](null, payload);
const SERVER_CHIEF = 'srv-k1.ab12cd-3';
const server = (call) => links.set('k1', { isConnected: () => true, call });

test('chief_started: once per start, with the machine and the mode; a refused start sends nothing', async () => {
  assert.deepEqual(await sentBy(() => invoke(IPC.LEAD_START, { projectPath: '/p', terminalId: 'term-1' })), [['chief_started', { machine: 'local', mode: 'user-guided' }]]);
  await invoke(IPC.LEAD_MODE_SET, { projectPath: '/p', mode: 'full-auto' });
  assert.deepEqual(await sentBy(() => invoke(IPC.LEAD_START, { projectPath: '/p', terminalId: 'term-1' })), [['chief_started', { machine: 'local', mode: 'full-auto' }]]);
  assert.deepEqual(await sentBy(() => invoke(IPC.LEAD_START, { projectPath: '/p', terminalId: 'term-9' })), [], 'not a Chief terminal');

  assert.deepEqual(await sentBy(() => invoke(IPC.LEAD_START, { projectPath: '/p', terminalId: SERVER_CHIEF })), [], 'server offline');
  server(async () => ({ command: 'claude', mode: 'full-auto' }));
  assert.deepEqual(await sentBy(() => invoke(IPC.LEAD_START, { projectPath: '/p', terminalId: SERVER_CHIEF })), [['chief_started', { machine: 'server', mode: 'full-auto' }]]);
  server(async () => { throw new Error('no'); });
  assert.deepEqual(await sentBy(() => invoke(IPC.LEAD_START, { projectPath: '/p', terminalId: SERVER_CHIEF })), []);
});

test('chief_approval_decided: only the decision that counted, wherever the Chief runs', async () => {
  const decided = [];
  server(async (method, { approvalId, decision }) => {
    if (decided.includes(approvalId)) return { ok: false, record: null };
    decided.push(approvalId);
    return { ok: true, record: { id: approvalId, status: decision } };
  });
  const answer = (approvalId, decision, serverKey) => () => invoke(IPC.LEAD_DECIDE, { approvalId, decision, text: 'secret', serverKey });
  for (const decision of ['approved', 'rejected', 'edited']) {
    assert.deepEqual(await sentBy(answer(`ap-${decision}`, decision, 'k1')), [['chief_approval_decided', { decision }]]);
  }
  assert.deepEqual(await sentBy(answer('ap-approved', 'approved', 'k1')), [], 'another desktop was first');
  assert.deepEqual(await sentBy(answer('ap-unknown', 'approved', null)), [], 'nothing waiting on this Mac');

  const host = leadManager.getHost();
  const decide = host.decide;
  host.decide = (id, { decision }) => ({ ok: true, record: { id, status: decision } });
  try {
    assert.deepEqual(await sentBy(answer('ap-1', 'edited', null)), [['chief_approval_decided', { decision: 'edited' }]]);
  } finally { host.decide = decide; }
});

test('chief_work_started: what the host reports, by how it was started', async () => {
  assert.deepEqual(await sentBy(() => leadManager._adapter.onWorkStarted('delegate')), [['chief_work_started', { how: 'delegate' }]]);
});
