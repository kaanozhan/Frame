/**
 * Frame's own start actions on a Chief terminal: the Start button
 * (agentDispatch.startDefaultAgent), the menu's "Start <tool>" (RUN_COMMAND
 * with `start`) and a prompt dispatched to a Chief. None may type the plain
 * start command there — an idle Chief starts as a Chief, a running one is left
 * alone, other terminals keep their behaviour. The real renderer modules run
 * against a stub terminal manager and a minimal fake DOM.
 */

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { createSession, started, onForeground, onLink, startAction, LINK } = require('../src/shared/chiefLink');
const { IPC } = require('../src/shared/ipcChannels');

const CHIEF_COMMAND = "claude --mcp-config '/x/lead-c.json' --allowedTools 'mcp__frame-lead__*'";
const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));

test('the decision: start an idle Chief, leave a running one, never touch anything else there', () => {
  const running = onForeground(createSession(), { processName: 'claude', shellName: 'zsh' });
  assert.equal(startAction(createSession()), 'start');
  assert.equal(startAction(started()), 'running', 'still starting');
  assert.equal(startAction(onLink(running, LINK.CONNECTED, 0)), 'running');
  assert.equal(startAction(running), 'running', 'found running, its host not asked yet');
  assert.equal(startAction(onLink(running, LINK.NONE, 0)), 'occupied');
});

// ─── the real modules ─────────────────────────────────────

function fakeElement() {
  const kids = new Map();
  const el = {
    hidden: false, disabled: false, dataset: {}, style: {}, textContent: '', innerHTML: '', className: '',
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, addEventListener() {}, remove() {}, focus() {}, contains: () => false,
    appendChild: (k) => k,
    querySelectorAll: () => [],
    querySelector: (q) => { if (!kids.has(q)) kids.set(q, fakeElement()); return kids.get(q); }
  };
  return el;
}

const listeners = new Map();
const w = {}; // the world of one test
const ipcRenderer = {
  on: (ch, fn) => { if (!listeners.has(ch)) listeners.set(ch, []); listeners.get(ch).push(fn); },
  send: (ch, p) => w.sent.push([ch, p]),
  invoke: async (ch, p) => {
    w.invoked.push([ch, p]);
    if (ch === IPC.LEAD_START) { await tick(5); return w.startReply; }
    if (ch === IPC.LEAD_LINK) return w.link;
    if (ch === IPC.CHECK_AI_TOOL_AVAILABLE) return { available: true, name: 'Claude Code', resolvedCommand: 'claude' };
    if (ch === IPC.WORKSPACE_MACHINE_NOTE) { if (w.noteError) throw new Error(w.noteError); return w.noteReply; }
    return ch === IPC.LEAD_MODE_GET ? 'user-guided' : [];
  }
};
const emit = (ch, ...args) => (listeners.get(ch) || []).forEach((fn) => fn({}, ...args));

const manager = {
  maxTerminals: 9,
  getTerminal: (id) => w.terminals.get(id) || null,
  getTerminalsInScope: () => [...w.terminals].map(([id, t]) => ({ id, ...t.state })),
  setActiveTerminal: (id) => { manager.activeTerminalId = id; },
  sendCommand: (cmd, id) => w.typed.push([id || manager.activeTerminalId, cmd]),
  closeTerminal: (id) => w.closed.push(id),
  adoptServerTerminals: async () => {},
  setAssignment() {}, setLeadPending() {}, createTerminal: async () => null
};
const ui = {
  manager,
  getManager: () => manager,
  isViewingFrame: () => w.viewing,
  enterLane: (id) => { w.viewing = true; manager.activeTerminalId = id; },
  sendCommand: (cmd, id) => manager.sendCommand(cmd, id),
  createTerminalForCurrentProject: async () => { w.terminals.set('new', terminal()); return 'new'; }
};
const STUBS = {
  electron: { ipcRenderer },
  './laneStatus': { KNOWN_AGENTS: new Set(['claude']), onChange: () => () => {}, getStatus: (id) => ({ status: 'idle', agentName: null, foreground: null, ...(w.lanes[id] || {}) }) },
  './state': { getProjectPath: () => '/p', onProjectChange() {}, getWorkspace: () => null, MAIN_WORKSPACE_ID: 'main' },
  './notify': { info: (t) => w.notes.push(t), error: (t) => w.notes.push(t) },
  './queueView': { current: () => null, onChange() {} },
  './aiToolSelector': { getStartCommand: () => 'claude', getCurrentTool: () => ({ id: 'claude', command: 'claude' }) },
  './multiTerminalUI': { MultiTerminalUI: class { constructor() { return ui; } } },
  './implementModeModal': {}, './flowModeModal': {}, './specNextAction': {}, './reportSection': {}
};
const loadOriginal = Module._load;
Module._load = function (request, parent, ...rest) {
  if (Object.prototype.hasOwnProperty.call(STUBS, request)) return STUBS[request];
  return loadOriginal.call(this, request, parent, ...rest);
};
const realSetInterval = global.setInterval;
global.setInterval = () => 0; // the link poll would keep the test alive
global.window = {};
global.document = { hidden: false, createElement: fakeElement, getElementById: () => null, addEventListener() {}, body: fakeElement() };
global.localStorage = { getItem: () => null, setItem() {} };

function terminal(extra = {}) {
  return { element: fakeElement(), terminal: { focus() {} }, state: { projectPath: '/p', workspaceId: 'main', name: 'T', ...extra } };
}
Object.assign(w, { terminals: new Map(), lanes: {}, sent: [], invoked: [], typed: [], closed: [], notes: [], viewing: true });

const chiefLane = require('../src/renderer/chiefLane');
const agentDispatch = require('../src/renderer/agentDispatch');
require('../src/renderer/terminal').initTerminal('x');
agentDispatch.init(ui);
chiefLane.init(ui);

const LOCAL = 'term-1';
const SERVER = 'srv-k1.ab12cd-1';

beforeEach(async () => {
  chiefLane._chiefs.clear();
  Object.assign(w, {
    terminals: new Map([[LOCAL, terminal({ lead: true })], [SERVER, terminal({ lead: true })], ['term-2', terminal()]]),
    lanes: {}, sent: [], invoked: [], typed: [], closed: [], notes: [], viewing: true,
    link: 'connected', startReply: { ok: true, command: CHIEF_COMMAND, mode: 'user-guided' }
  });
  await chiefLane.ensure('/p');
});
after(() => { Module._load = loadOriginal; global.setInterval = realSetInterval; });

/** Put the server Chief on screen the way ensureServers does. */
async function drawServerChief() {
  const invoke = ipcRenderer.invoke;
  ipcRenderer.invoke = async (ch, p) => (ch === IPC.LEAD_SERVER_TARGETS ? [{ serverKey: 'k1', host: 'box', serverProjectPath: '/s' }] : invoke(ch, p));
  await chiefLane.openChief('/p', 'k1');
  ipcRenderer.invoke = invoke;
}
const menuStart = () => emit(IPC.RUN_COMMAND, 'claude', { start: true });
const ACTIONS = [['the Start button', () => agentDispatch.startDefaultAgent()], ['the menu item', menuStart]];

for (const [name, press] of ACTIONS) {
  for (const [where, id] of [['local', LOCAL], ['server', SERVER]]) {
    test(`${name} on an idle ${where} Chief starts it as a Chief`, async () => {
      if (id === SERVER) await drawServerChief();
      manager.activeTerminalId = id;
      await press();
      await tick();
      assert.deepEqual(w.typed, [[id, CHIEF_COMMAND]]);
      assert.deepEqual(w.invoked.filter(([ch]) => ch === IPC.LEAD_START), [[IPC.LEAD_START, { projectPath: '/p', terminalId: id }]]);
    });

    test(`${name} on a running ${where} Chief types nothing and kills nothing`, async () => {
      if (id === SERVER) await drawServerChief();
      manager.activeTerminalId = id;
      w.lanes[id] = { agentName: 'claude', foreground: 'claude', status: 'agent-input' };
      emit(IPC.TERMINAL_PROCESS_DATA, { terminalId: id, processName: 'claude', shellName: 'zsh' });
      await tick(10);
      await press();
      await tick();
      assert.deepEqual([w.typed, w.closed], [[], []]);
      assert.match(w.notes.join(), /already running/);
    });
  }

  test(`${name} on a Chief terminal with an unconnected claude types nothing and says what to do`, async () => {
    manager.activeTerminalId = LOCAL;
    w.link = 'none';
    w.lanes[LOCAL] = { agentName: 'claude', foreground: 'claude', status: 'agent-input' };
    emit(IPC.TERMINAL_PROCESS_DATA, { terminalId: LOCAL, processName: 'claude', shellName: 'zsh' });
    await tick(10);
    await press();
    await tick();
    assert.deepEqual([w.typed, w.closed], [[], []]);
    assert.match(w.notes.join(), /Exit it, then press Start Chief/);
  });

  test(`${name} pressed twice starts the Chief once`, async () => {
    manager.activeTerminalId = LOCAL;
    press();
    press();
    await tick();
    assert.equal(w.typed.length, 1);
  });

  test(`${name} on any other terminal types the plain command, as before`, async () => {
    manager.activeTerminalId = 'term-2';
    await press();
    await tick();
    assert.deepEqual(w.typed, [['term-2', 'claude']]);
  });
}

test('the menu item from Home shows the Chief it starts', async () => {
  w.viewing = false;
  manager.activeTerminalId = LOCAL;
  menuStart();
  await tick();
  assert.equal(w.viewing, true);
  assert.deepEqual(w.typed, [[LOCAL, CHIEF_COMMAND]]);
});

test('a start the host refuses types nothing and can be tried again', async () => {
  manager.activeTerminalId = LOCAL;
  w.startReply = { ok: false, error: 'That server is not connected.' };
  menuStart();
  await tick();
  assert.deepEqual(w.typed, []);
  assert.match(w.notes.join(), /not connected/);
  w.startReply = { ok: true, command: CHIEF_COMMAND };
  menuStart();
  await tick();
  assert.deepEqual(w.typed, [[LOCAL, CHIEF_COMMAND]]);
});

test('a Chief just adopted from a server is never sent the plain command', async () => {
  manager.activeTerminalId = SERVER; // known to the manager, not drawn as a Chief yet
  menuStart();
  await tick();
  assert.deepEqual(w.typed, []);
  assert.match(w.notes.join(), /not ready yet/);
});

test('other menu commands still go to the Chief as they are', () => {
  manager.activeTerminalId = LOCAL;
  emit(IPC.RUN_COMMAND, '/compact', {});
  emit(IPC.RUN_COMMAND, '/help');
  assert.deepEqual(w.typed, [[LOCAL, '/compact'], [LOCAL, '/help']]);
});

test('a prompt dispatched to a Chief whose agent has exited does not start the plain CLI', async () => {
  const res = await agentDispatch.dispatch({ terminalId: LOCAL, prompt: 'hello' });
  assert.equal(res.success, false);
  assert.match(res.error, /press Start Chief/);
  assert.deepEqual(w.typed, []);
});

// ─── The Chief resumed on the first open after a launch ───

const RESUME_COMMAND = CHIEF_COMMAND.replace('claude ', 'claude --resume a89de792-a745-4fbb-a9a5-df6df97cb566 ');
let project = 0;

/** Open a project this window has not seen; its Chief terminal is created. `checks`: the pending LEAD_RESUME_CHECK timers. */
async function openProject(startReply, { up = true } = {}) {
  const path = `/restore-${++project}`;
  const id = `term-r${project}`;
  const { createTerminal } = manager;
  const { invoke } = ipcRenderer;
  const realSetTimeout = global.setTimeout;
  const checks = [];
  manager.createTerminal = async (o) => { w.terminals.set(id, terminal({ lead: true, projectPath: o.projectPath })); return id; };
  manager.getTerminalsInScope = (p) => [...w.terminals].map(([tid, t]) => ({ id: tid, ...t.state })).filter((t) => t.projectPath === p);
  ipcRenderer.invoke = async (ch, p) => (ch === IPC.LEAD_RESUME_CHECK ? up : invoke(ch, p));
  global.setTimeout = (fn, ms, ...rest) => (ms === 8000 ? (checks.push(fn), 0) : realSetTimeout(fn, ms, ...rest));
  w.startReply = startReply;
  manager.activeTerminalId = 'term-2';
  try {
    await chiefLane.ensure(path);
    await tick(30);
    for (const fn of checks) await fn();
  } finally {
    manager.createTerminal = createTerminal;
    ipcRenderer.invoke = invoke;
    global.setTimeout = realSetTimeout;
  }
  return { path, id, chief: chiefLane._chiefs.get(id) };
}

test('the first open resumes the saved Chief in its own terminal, once, without taking focus', async () => {
  const { path, id, chief } = await openProject({ ok: true, command: RESUME_COMMAND, mode: 'full-auto' });
  assert.deepEqual(w.typed, [[id, RESUME_COMMAND]]);
  assert.deepEqual(w.invoked.filter(([ch]) => ch === IPC.LEAD_START), [[IPC.LEAD_START, { projectPath: path, terminalId: id, resume: true }]]);
  assert.equal(manager.activeTerminalId, 'term-2');
  assert.equal(chief.els.overlay.hidden, true);
  assert.equal(chief.mode, 'full-auto');
  assert.equal(w.invoked.some(([ch]) => ch === IPC.LEAD_QUEUE_START), false);
  await chiefLane.ensure(path);
  await tick(30);
  assert.equal(w.typed.length, 1);
});

test('nothing to resume: the Start overlay, no message, and Start Chief works', async () => {
  const { id, chief } = await openProject({ ok: false, nothingToResume: true });
  assert.deepEqual([w.typed, w.notes], [[], []]);
  assert.equal(chief.els.overlay.hidden, false);
  w.startReply = { ok: true, command: CHIEF_COMMAND };
  chiefLane.handleStart(id);
  await tick();
  assert.deepEqual(w.typed, [[id, CHIEF_COMMAND]]);
});

test('a resume that does not come up brings the Start overlay back, and Start Chief works', async () => {
  const { id, chief } = await openProject({ ok: true, command: RESUME_COMMAND }, { up: false });
  assert.equal(chief.els.overlay.hidden, false);
  assert.match(w.notes.join(), /could not be resumed/);
  w.startReply = { ok: true, command: CHIEF_COMMAND };
  chiefLane.handleStart(id);
  await tick();
  assert.deepEqual(w.typed.pop(), [id, CHIEF_COMMAND]);
});

// ─── The machine note on a prompt to a server workspace (server-memory-and-test-load) ───

const NOTE = 'Machine note from Frame Server: this machine has 4 CPU cores and 7.6 GB of memory.';
const SERVER_LANE = 'srv-k1.ab12cd-7';

/** Dispatch `prompt` to a lane where an agent already runs; returns what was typed there. */
async function dispatched(id, state, prompt = 'Work on this task: fix it.') {
  w.terminals.set(id, terminal(state));
  w.lanes[id] = { agentName: 'claude' };
  const typed = [];
  const bridge = window.terminalSendPromptThenEnter;
  window.terminalSendPromptThenEnter = (text, target) => typed.push([target, text]);
  try {
    const res = await agentDispatch.dispatch({ terminalId: id, prompt });
    assert.equal(res.success, true, res.error);
  } finally {
    window.terminalSendPromptThenEnter = bridge;
  }
  return typed;
}
const asked = () => w.invoked.filter(([ch]) => ch === IPC.WORKSPACE_MACHINE_NOTE).map(([, p]) => p);

test('a prompt dispatched to a lane of a server workspace carries that server\'s machine note', async () => {
  w.noteReply = { note: NOTE };
  const typed = await dispatched(SERVER_LANE, { workspaceId: 'ws-sage' });
  assert.deepEqual(typed, [[SERVER_LANE, `Work on this task: fix it. ${NOTE}`]]);
  assert.deepEqual(asked(), [{ id: 'ws-sage' }], 'asked for that lane\'s workspace');
});

test('a prompt dispatched on the Mac is unchanged, and no server is asked', async () => {
  w.noteReply = { note: NOTE };
  assert.deepEqual(await dispatched('term-7', { workspaceId: 'main' }), [['term-7', 'Work on this task: fix it.']]);
  assert.deepEqual(await dispatched('term-8', { workspaceId: 'ws-local' }), [['term-8', 'Work on this task: fix it.']], 'a local workspace too');
  assert.deepEqual(asked(), []);
});

test('a server lane outside a workspace gets no note', async () => {
  w.noteReply = { note: NOTE };
  assert.deepEqual(await dispatched('srv-k1.ab12cd-8', { workspaceId: 'main' }), [['srv-k1.ab12cd-8', 'Work on this task: fix it.']]);
  assert.deepEqual(await dispatched('srv-k1.ab12cd-9', { workspaceId: null, home: true }), [['srv-k1.ab12cd-9', 'Work on this task: fix it.']]);
  assert.deepEqual(asked(), []);
});

test('no note to give — an older server, one that is down, a failed call — never costs the prompt', async () => {
  w.noteReply = { note: null };
  assert.deepEqual(await dispatched(SERVER_LANE, { workspaceId: 'ws-sage' }), [[SERVER_LANE, 'Work on this task: fix it.']]);
  w.noteReply = { error: 'boom' };
  assert.deepEqual(await dispatched(SERVER_LANE, { workspaceId: 'ws-sage' }), [[SERVER_LANE, 'Work on this task: fix it.']]);
  w.noteError = 'ipc is gone';
  try {
    assert.deepEqual(await dispatched(SERVER_LANE, { workspaceId: 'ws-sage' }), [[SERVER_LANE, 'Work on this task: fix it.']]);
  } finally {
    w.noteError = null;
  }
});
