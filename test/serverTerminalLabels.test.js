/**
 * Frame Server terminal labels (chief-report-each-terminal-by-the-name): a
 * desktop tells the server the name its window shows for a server terminal;
 * the server Chief lists the terminal by it. node-pty is stubbed.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('node:module');
const { EventEmitter } = require('events');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-labels-'));
process.env.HOME = path.join(SANDBOX, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });

let pid = 7000;
const fakePty = {
  spawn() {
    const e = new EventEmitter();
    return { pid: ++pid, onData: (fn) => e.on('data', fn), onExit: (fn) => e.on('exit', fn), write() {}, resize() {}, kill() { e.emit('exit', { exitCode: 0 }); } };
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
const terminals = require('../src/server/terminals').setup({ shim: handle, registerMethods: (m) => Object.assign(methods, m), broadcast() {} });

test('a label from a desktop is what the server Chief lists; none until one comes', async () => {
  const p = '/srv/projects/app';
  const one = await methods['terminals.create']({ projectPath: p, workspaceId: 'w1', cwd: process.env.HOME });
  const two = await methods['terminals.create']({ projectPath: p, workspaceId: 'main', cwd: process.env.HOME });
  const names = () => Object.fromEntries(terminals.terminalsOf(p).map((t) => [t.id, t.name]));
  assert.deepEqual(names(), { [one.terminalId]: null, [two.terminalId]: null });
  await methods['terminals.label']({ terminalId: one.terminalId, name: '2nd Terminal' });
  await methods['terminals.label']({ terminalId: two.terminalId, name: 'Review\u0007' });
  assert.deepEqual(names(), { [one.terminalId]: '2nd Terminal', [two.terminalId]: 'Review' });
  await methods['terminals.label']({ terminalId: one.terminalId, name: '1st Terminal' }); // renumbered after a close
  assert.equal(names()[one.terminalId], '1st Terminal');
  assert.equal(await methods['terminals.label']({ terminalId: 'srv-nope-1', name: 'x' }), null, 'an unknown terminal is ignored');
});

test('a queue terminal is listed without a name until a desktop names it', async () => {
  const p = '/srv/projects/q';
  const id = terminals.createQueueTerminal({ projectPath: p, workspaceId: 'main', cwd: process.env.HOME, name: 'Task · Fix login' });
  assert.equal(terminals.terminalsOf(p)[0].name, null, 'the window renumbers it, so its opening name is not what the user sees');
  await methods['terminals.label']({ terminalId: id, name: '3rd Terminal' });
  assert.equal(terminals.terminalsOf(p)[0].name, '3rd Terminal');
});
