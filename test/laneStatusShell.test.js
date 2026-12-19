/**
 * laneStatus tells an idle prompt from a running program by the foreground
 * process name. On Linux node-pty reports argv[0] — the full path the shell
 * was spawned with ("/bin/bash") — while `shellName` is a base name. The real
 * module runs against stubs: CI has no node_modules.
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { IPC } = require('../src/shared/ipcChannels');
const { QUIET_MS } = require('../src/shared/laneSignals');

const listeners = new Map();
const STUBS = {
  electron: { ipcRenderer: { on: (ch, fn) => listeners.set(ch, fn) } },
  lucide: {}
};
const loadOriginal = Module._load;
Module._load = function (request, parent, ...rest) {
  if (Object.prototype.hasOwnProperty.call(STUBS, request)) return STUBS[request];
  return loadOriginal.call(this, request, parent, ...rest);
};
after(() => { Module._load = loadOriginal; });

const laneStatus = require('../src/renderer/laneStatus');
laneStatus.init({ getTerminal: () => null });

let n = 0;
/** The lane once `processName` is in its foreground and it has been quiet for a while. */
function laneWith(t, processName, shellName) {
  const terminalId = `srv-k1.ab12cd-${++n}`;
  const report = () => listeners.get(IPC.TERMINAL_PROCESS_DATA)({}, { terminalId, processName, shellName, commandLine: processName });
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  report();
  clock.mock.mockImplementation(() => now + QUIET_MS);
  report();
  clock.mock.restore();
  return laneStatus.getStatus(terminalId);
}

test('an idle server lane reporting its shell by path is at the shell', (t) => {
  for (const [name, shell] of [['/bin/bash', 'bash'], ['/usr/bin/zsh', 'zsh'], ['-bash', 'bash'], ['bash', 'bash'], ['zsh', 'zsh'], ['/opt/xonsh', 'xonsh'], ['/bin/bash', null]]) {
    const lane = laneWith(t, name, shell);
    assert.equal(lane.foreground, null, `${name} is the shell`);
    assert.equal(lane.status, 'idle', `${name} is idle`);
  }
});

test('a program in the foreground is still not the shell', (t) => {
  for (const name of ['claude', 'node', '2.1.353', '/usr/bin/node']) {
    const lane = laneWith(t, name, 'bash');
    assert.equal(lane.foreground, name);
    assert.notEqual(lane.status, 'idle', name);
  }
});
