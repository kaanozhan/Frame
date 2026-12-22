/**
 * The project's Chief tabs are pinned first in the top bar of every
 * workspace. The real TerminalManager, TerminalsView and TerminalTabBar rules
 * run on stub terminals and a minimal fake DOM.
 *
 * Pinned here: the tabs' order, the workspace scoping of everything else,
 * another project's Chiefs, showing a Chief without leaving the workspace, and
 * the cap and numbering without Chiefs.
 */

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const store = new Map();
function fakeElement() {
  return {
    dataset: {}, style: {}, className: '', innerHTML: '', children: [], isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild(k) { this.children.push(k); return k; },
    setAttribute() {}, addEventListener() {}, remove() {}, querySelector: () => null, querySelectorAll: () => []
  };
}
const sent = [];
const STUBS = {
  electron: { ipcRenderer: { on() {}, send: (...a) => sent.push(a), invoke: async () => null }, webUtils: {}, clipboard: {}, shell: {} },
  './laneStatus': {
    onChange: () => () => {}, getStatus: () => ({ status: 'idle', agentName: null }),
    statusLabel: () => '', attentionMark: () => '', assignmentIcon: () => [], assignmentText: () => '', formatRelativeTime: () => ''
  },
  './tooltip': { attach() {} }
};
const loadOriginal = Module._load;
Module._load = function (request, ...rest) {
  if (Object.prototype.hasOwnProperty.call(STUBS, request)) return STUBS[request];
  return loadOriginal.call(this, request, ...rest);
};
const saved = { window: global.window, document: global.document, localStorage: global.localStorage, self: global.self };
global.self = global;
global.window = global;
global.document = { createElement: fakeElement, getElementById: () => null, addEventListener() {}, documentElement: { getAttribute: () => null }, head: fakeElement(), body: fakeElement() };
global.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };

// xterm takes a global `navigator` (Node 21+) for a browser at load and throws
// on the fake DOM; hide it while the modules load (see server/screenMirror.js).
const navigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
if (navigatorDesc) delete globalThis.navigator;
const { TerminalManager } = require('../src/renderer/terminalManager');
const { TerminalsView } = require('../src/renderer/terminalsView');
const { TerminalTabBar } = require('../src/renderer/terminalTabBar');
if (navigatorDesc) Object.defineProperty(globalThis, 'navigator', navigatorDesc);
after(() => { Module._load = loadOriginal; Object.assign(global, saved); });

let manager;
let view;
let drawn;
let seq;

function add(id, { projectPath = '/p', workspaceId = 'main', lead = false, name = id } = {}) {
  manager.terminals.set(id, { terminal: { focus() {} }, element: fakeElement(), state: { id, name, customName: null, projectPath, workspaceId, lead, createdAt: ++seq } });
}
const ids = (list) => list.map((t) => t.id);

beforeEach(() => {
  store.clear();
  seq = 0;
  manager = Object.assign(Object.create(TerminalManager.prototype), {
    terminals: new Map(), activeTerminalId: null, viewMode: 'terminals', maxTerminals: 9, onStateChange: null,
    currentProjectPath: '/p', currentWorkspaceId: 'main', currentWorkspaceRoot: '/p', _sentLabels: new Map()
  });
  view = new TerminalsView(manager);
  drawn = null;
  view._renderSingle = (el, state, prefs, terminals) => { drawn = { single: state.id, others: ids(terminals) }; };
  view._renderOverview = (el, terminals) => { drawn = { grid: ids(terminals) }; };
  // Out of order on purpose: the order is a rule, not the creation order.
  add('term-1');
  add('srv-k2.b-1', { lead: true, name: 'Chief · boxb' });
  add('term-2', { workspaceId: 'w1' });
  add('term-3', { lead: true, name: 'Chief' });
  add('term-4', { workspaceId: 'w2' });
  add('srv-k1.a-1', { projectPath: '/q', lead: true, name: 'Chief · other' });
  add('term-5', { projectPath: '/q', lead: true, name: 'Chief' });
});

const CHIEFS = ['term-3', 'srv-k2.b-1'];

test('every workspace shows the project\'s Chiefs first, then only its own terminals', () => {
  assert.deepEqual(ids(view.barTerminals()), [...CHIEFS, 'term-1']);
  manager.setCurrentWorkspace('w1', '/w1');
  assert.deepEqual(ids(view.barTerminals()), [...CHIEFS, 'term-2']);
  manager.setCurrentWorkspace('w2', '/w2');
  assert.deepEqual(ids(view.barTerminals()), [...CHIEFS, 'term-4']);
  manager.setCurrentWorkspace('empty', '/e');
  assert.deepEqual(ids(view.barTerminals()), CHIEFS);
});

test('another project shows its own Chiefs; no project shows none', () => {
  manager.currentProjectPath = '/q';
  assert.deepEqual(ids(view.barTerminals()), ['term-5', 'srv-k1.a-1']);
  manager.currentProjectPath = null;
  assert.deepEqual(ids(view.barTerminals()), []);
});

test('a Chief shows from a workspace without leaving it, and the grid stays the workspace\'s own', () => {
  manager.setCurrentWorkspace('w1', '/w1');
  view.showTerminal('term-3', { render: false });
  view.render(fakeElement());
  assert.deepEqual(drawn, { single: 'term-3', others: ['term-2'] });
  assert.equal(manager.getCurrentWorkspaceId(), 'w1');
  assert.equal(view.getShownTerminal(), 'term-3');
  view.showOverview({ render: false });
  view.render(fakeElement());
  assert.deepEqual(drawn, { grid: ['term-2'] });
});

test('a Chief shows from a workspace that has no terminals of its own', () => {
  manager.setCurrentWorkspace('empty', '/e');
  view.showTerminal('srv-k2.b-1', { render: false });
  view.render(fakeElement());
  assert.deepEqual(drawn, { single: 'srv-k2.b-1', others: [] });
});

test('a normal terminal of another workspace, or another project\'s Chief, cannot be shown', () => {
  manager.setCurrentWorkspace('w1', '/w1');
  for (const id of ['term-1', 'term-4', 'term-5']) {
    view.showTerminal(id, { render: false });
    view.render(fakeElement());
    assert.deepEqual(drawn, { grid: ['term-2'] }, id);
    assert.equal(view.getShownTerminal(), null, id);
  }
});

test('dragging panes in main never moves the Chiefs from the front of the bar', () => {
  view._updatePrefs({ order: ['term-1', 'srv-k2.b-1', 'term-3'] });
  assert.deepEqual(ids(view.barTerminals()), [...CHIEFS, 'term-1']);
});

test('Chiefs are outside a workspace\'s numbering and its cap', () => {
  manager.setCurrentWorkspace('w1', '/w1');
  manager._renumberTerminals('/p');
  assert.equal(manager.terminals.get('term-2').state.name, '1st Terminal');
  assert.equal(manager._nextDefaultName('/p', 'w1'), '2nd Terminal');
  assert.deepEqual(ids(manager.getTerminalStates()), ['term-2']);

  // The ghost pane offers a 9th terminal beside the Chiefs, and not a 10th.
  const ghost = (own) => {
    const v = new TerminalsView(manager);
    let offered = false;
    Object.assign(v, { _buildLayoutBar: fakeElement, _buildPane: fakeElement, _observePanes() {}, _buildGhostPane() { offered = true; return fakeElement(); } });
    const mount = manager.mountTerminal;
    manager.mountTerminal = () => {};
    v._renderOverview(fakeElement(), [{ id: 'c', lead: true }, { id: 'c2', lead: true }, ...Array.from({ length: own }, (_, i) => ({ id: `t${i}` }))], { cols: 2 });
    manager.mountTerminal = mount;
    return offered;
  };
  assert.equal(ghost(8), true);
  assert.equal(ghost(9), false);
});

/** The bar's HTML for one state. */
function barHtml(state) {
  const left = fakeElement();
  const bar = Object.assign(Object.create(TerminalTabBar.prototype), { element: { querySelector: () => left }, _workspaceViewChips: () => '', _workspaceOf: () => null });
  bar._renderLeftSection({ viewMode: 'terminals', terminals: [], ...state });
  return left.innerHTML;
}

test('the bar draws a Chief tab with its badge, without a close button, and keeps Terminals beside it', () => {
  const chief = { id: 'term-3', name: 'Chief', lead: true, leadPending: 2 };
  const html = barHtml({ barTerminals: [chief], shownTerminalId: 'term-3', terminalsInStrip: false });
  assert.match(html, /lane-bar-terminal current lane-bar-chief" data-terminal-id="term-3"/);
  assert.match(html, /chief-pending-badge[^>]*>2</);
  assert.match(html, /lane-bar-terminals/);
  assert.doesNotMatch(html, /lane-bar-section-close/);
  // Without a Chief, an empty Terminals can still be dropped from the bar.
  assert.match(barHtml({ barTerminals: [] }), /lane-bar-section-close/);
  assert.doesNotMatch(barHtml({ barTerminals: [], terminalsInStrip: false }), /lane-bar-terminals/);
});
