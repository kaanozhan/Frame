/**
 * chiefChats — a server's Chief as this window follows it (chief-chat-screen
 * T12): what happens while the link is down, and which part of the
 * conversation the user has not seen when it is back.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('path');
const { IPC } = require('../src/shared/ipcChannels');

const P = '/mac/proj';
const FILE = path.join(__dirname, '../src/renderer/chief/chiefChats.js');
const tick = () => new Promise((r) => setImmediate(r));
const event = (seq, sessionId = 's1') => ({ seq, sessionId, type: 'text', text: `t${seq}` });

/** A window over a server whose log is `log`; `storage` outlives a window, as localStorage does. */
async function open(server, storage = {}) {
  const on = {};
  const ipcRenderer = {
    on: (ch, fn) => { on[ch] = fn; },
    invoke: async (ch, r) => {
      if (ch === IPC.CHIEF_MACHINES) return [{ serverKey: null, label: 'This Mac', kind: 'chat', connected: true }, { serverKey: 'k1', label: 'devbox', kind: 'chat', connected: server.up, link: server.up ? 'connected' : 'reconnecting' }];
      if (!r.serverKey) return { state: { status: 'none', sessionId: null } };
      if (!server.up) return { ok: false, reason: 'offline', message: 'offline' };
      const state = { status: 'idle', sessionId: server.log.length ? server.log.at(-1).sessionId : null };
      return r.method === 'open' ? { state, events: [...server.log], pending: [] } : { state, pending: [] };
    }
  };
  global.localStorage = { getItem: (k) => storage[k] || null, setItem: (k, v) => { storage[k] = v; } };
  const load = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return { ipcRenderer };
    if (request === '../state') return { getProjectPath: () => P, onProjectChange() {} };
    return load.call(this, request, ...rest);
  };
  delete require.cache[require.resolve(FILE)];
  const chats = require(FILE);
  Module._load = load;
  chats.init();
  await tick(); await tick();
  const says = (e) => { server.log.push(e); if (server.up) on[IPC.CHIEF_EVENT]({}, { projectPath: P, serverKey: 'k1', event: e }); };
  const link = async (up) => {
    server.up = up;
    on[IPC.SERVER_STATUS_CHANGED]({}, { servers: [{ key: 'k1', status: { state: up ? 'connected' : 'reconnecting' } }] });
    if (up) await chats.refresh(P);
  };
  return { chats, says, link, m: () => chats.machine(P, 'k1'), seqs: () => chats.machine(P, 'k1').events.map((e) => e.seq) };
}

test('a link that drops marks the server at once; back again, the rest is what happened meanwhile', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = { up: true, log: [event(1), event(2)] };
  const w = await open(server);
  await w.chats.open(P, 'k1');
  assert.deepEqual([w.m().connected, w.seqs(), w.m().gap], [true, [1, 2], null], 'nothing to mark the first time');
  w.says(event(3));

  await w.link(false);
  assert.deepEqual([w.m().connected, w.m().link, w.seqs()], [false, 'reconnecting', [1, 2, 3]], 'what was read stays');
  w.says(event(4)); w.says(event(5));
  await w.link(true);
  assert.deepEqual([w.m().connected, w.seqs(), w.m().gap], [true, [1, 2, 3, 4, 5], 3]);

  await w.link(false);
  await w.link(true);
  assert.equal(w.m().gap, null, 'nothing happened this time');
});

test('a Chief that worked while Frame was closed, and one only followed from the sidebar', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = { up: true, log: [event(1)] };
  const storage = {};
  const first = await open(server, storage);
  await first.chats.open(P, 'k1');
  server.log.push(event(2), event(3)); // Frame is closed

  const second = await open(server, storage);
  assert.equal(second.m().opened, false);
  await second.chats.open(P, 'k1');
  assert.equal(second.m().gap, 1);

  const third = await open(server, storage);
  third.says(event(4)); // heard live, the conversation not open
  await third.chats.open(P, 'k1');
  assert.equal(third.m().gap, null, 'nothing was missed');

  server.log = [event(1, 's2'), event(2, 's2')]; // a new conversation began meanwhile
  const fourth = await open(server, storage);
  await fourth.chats.open(P, 'k1');
  assert.deepEqual([fourth.m().gap, fourth.seqs()], [null, [1, 2]]);
});
