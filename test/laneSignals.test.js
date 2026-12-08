/**
 * laneSignals — reading a lane's output (agent-ready-never-quiet-terminal).
 *
 * Pinned on streams captured from Claude Code 2.1.339 through a real xterm
 * (test/fixtures/claudeStreams.js): an idle CLI's cursor-report loop is
 * chatter, never activity; the program's own OSC 7501 report and its
 * bracketed-paste mode are read from the stream; an escape split across two
 * chunks is never mistaken for text.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/shared/laneSignals');
const streams = require('./fixtures/claudeStreams');

const idleAt = (phase) => phase.reports.find(([, s]) => /state=idle/.test(s))[0];

/** Feed a phase's chunks to a fresh model; returns the model. */
function replay(phase, model = L.createLaneModel()) {
  for (const [t, data] of phase.chunks) model.feed(data, t);
  return model;
}

test('isChatter: terminal protocol with no printable text', () => {
  for (const s of ['', '\x1b[?6n', '\x1b[?25l\x1b[H\r\x1b[101C\x1b[35B\x1b[K\x1b[40;1H\x1b[38;3H\x1b[?25h', '\x1b[?2026h\x1b[?2026l', '\x1b]0;✳ Claude Code\x07', '\x1b]7501;state=idle:app=claude-code\x07', '\x1b[?2004h', '\r\n', '\x1b7\x1b8', '\x1b(B']) {
    assert.equal(L.isChatter(s), true, JSON.stringify(s));
  }
  for (const s of ['ok', '\x1b[2K✻ Thinking…', '\x1b[1;1H❯ ', ' x', '\x1b[32mdone\x1b[0m', '\x1b[H'.repeat(2000)]) {
    assert.equal(L.isChatter(s), false, JSON.stringify(s));
  }
});

test('an idle Claude Code (2.1.339) only chatters: no chunk after it is ready is content', () => {
  const { coldStart } = streams;
  const ready = idleAt(coldStart);
  const tail = coldStart.chunks.filter(([t]) => t > ready + 1500);
  assert.ok(tail.length > 40, `the loop was recorded (${tail.length} chunks)`);
  assert.ok(tail.filter(([, d]) => d.includes('\x1b[?6n')).length > 40, 'it asks for the cursor position again and again');
  assert.deepEqual(tail.filter(([, d]) => !L.isChatter(d)), []);
  // Raw silence never reaches 1.8 s, which is why the old rule never fired.
  let gap = 0;
  for (let i = 1; i < tail.length; i++) gap = Math.max(gap, tail[i][0] - tail[i - 1][0]);
  assert.ok(gap < 1800, `longest raw gap ${gap} ms`);
});

test('the lane model reads the report, the paste mode and the content clock from a real cold start', () => {
  const { coldStart } = streams;
  const model = replay(coldStart);
  const snap = model.snapshot();
  assert.equal(snap.report.state, 'idle');
  assert.equal(snap.report.app, 'claude-code');
  assert.equal(snap.pasteMode, true, 'Claude turns bracketed paste on with its input box');
  assert.ok(snap.lastContentAt !== null && snap.lastContentAt <= idleAt(coldStart) + 1500, `content stops once it is ready (${snap.lastContentAt} ms)`);
});

test('a working turn is content, and its reports go working → done', () => {
  const { working } = streams;
  assert.ok(working.chunks.some(([, d]) => !L.isChatter(d)));
  const model = L.createLaneModel();
  const states = [];
  for (const [t, d] of working.chunks) {
    const { report } = model.feed(d, t);
    if (report) states.push(report.state);
  }
  assert.deepEqual(states, ['working', 'done']);
});

test('the permission prompt is reported as blocked, kind permission', () => {
  const model = replay(streams.permission);
  assert.deepEqual([model.snapshot().report.state, model.snapshot().report.kind], ['blocked', 'permission']);
});

test('an escape split across two chunks is chatter on both sides', () => {
  const model = L.createLaneModel();
  assert.equal(model.feed('\x1b[', 10).content, false);
  assert.equal(model.feed('?6n', 20).content, false);
  assert.equal(model.feed('\x1b]0;✳ Claude', 30).content, false);
  assert.equal(model.feed(' Code\x07', 40).content, false);
  assert.equal(model.snapshot().lastContentAt, null);
  assert.equal(model.feed('hello', 50).content, true);
  assert.equal(model.snapshot().lastContentAt, 50);
});

test('forget drops the report and the paste mode; a subtask report is never the lane\'s', () => {
  const model = L.createLaneModel();
  model.feed('\x1b]7501;state=working:app=claude-code:id=task-1\x07', 1);
  assert.equal(model.snapshot().report, null, 'a report with an id describes a subtask');
  model.feed('\x1b[?2004h\x1b]7501;state=idle:app=claude-code\x07', 2);
  assert.equal(model.snapshot().report.state, 'idle');
  assert.equal(model.snapshot().pasteMode, true);
  model.forget();
  assert.deepEqual(model.snapshot(), { report: null, pasteMode: null, lastContentAt: null });
});

/**
 * What laneStatus would show over a recorded phase: the model fed chunk by
 * chunk and the status asked every 50 ms (output and its quiet timer), from
 * the first chunk on, the lane created then. `strip` drops the OSC 7501
 * reports — a CLI that sends none. Returns the status changes, [[ms, status], …].
 */
function timeline(phase, { strip = false, approvalOnScreen = false, tail = 3000 } = {}) {
  const model = L.createLaneModel();
  const changes = [];
  let i = 0;
  const start = phase.chunks[0][0];
  const end = phase.chunks[phase.chunks.length - 1][0] + tail;
  for (let t = start; t <= end; t += 50) {
    while (i < phase.chunks.length && phase.chunks[i][0] <= t) {
      let data = phase.chunks[i][1];
      if (strip) data = data.replace(/\x1b\]7501;[^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
      model.feed(data, phase.chunks[i][0]);
      i += 1;
    }
    const s = model.snapshot();
    const status = L.statusFrom({
      agentMode: true,
      report: s.report,
      pasteMode: s.pasteMode,
      // As laneStatus does: a lane with no content yet is quiet since it was created.
      quietFor: t - (s.lastContentAt === null ? start : s.lastContentAt),
      approvalOnScreen
    });
    if (!changes.length || changes[changes.length - 1][1] !== status) changes.push([t, status]);
  }
  return changes;
}

const first = (changes, status) => (changes.find(([, s]) => s === status) || [null])[0];
const final = (changes) => changes[changes.length - 1][1];

test('a cold start reads the trust dialog as approval, then input once Claude reports idle with its input box live', () => {
  const changes = timeline(streams.coldStart);
  assert.equal(changes[0][1], 'agent-working', 'the first frames are content');
  assert.ok(first(changes, 'agent-approval') < first(changes, 'agent-input'), 'the trust dialog comes first');
  const ready = first(changes, 'agent-input');
  assert.ok(ready >= idleAt(streams.coldStart) && ready < 2000, `ready at ${ready} ms — well inside dispatch's 15 s`);
  assert.equal(final(changes), 'agent-input', 'and stays ready through the cursor-report loop');
  assert.deepEqual(changes.filter(([t]) => t > ready).map(([, s]) => s), [], 'the loop never flips it back');
});

test('a working turn reads working until Claude reports done, then input', () => {
  const changes = timeline(streams.working);
  const doneAt = streams.working.reports.find(([, s]) => /state=done/.test(s))[0];
  assert.ok(first(changes, 'agent-working') <= doneAt);
  assert.ok(first(changes, 'agent-input') >= doneAt);
  assert.equal(final(changes), 'agent-input');
});

test('a permission prompt reads approval from the report alone', () => {
  assert.equal(final(timeline(streams.permission)), 'agent-approval');
});

test('without reports the quiet rule still works, because chatter no longer breaks the quiet', () => {
  const changes = timeline(streams.coldStart, { strip: true });
  const ready = first(changes, 'agent-input');
  assert.ok(ready !== null && ready < 15000, `ready at ${ready} ms`);
  assert.equal(final(changes), 'agent-input');
  // With a prompt on screen the same quiet reads as approval.
  assert.equal(final(timeline(streams.permission, { strip: true, approvalOnScreen: true })), 'agent-approval');
});

test('statusFrom: outside agent mode, a stale-free report, and the paste-mode gate', () => {
  assert.equal(L.statusFrom({ agentMode: false, shellForeground: true }), 'idle');
  assert.equal(L.statusFrom({ agentMode: false, shellForeground: false }), 'running');
  assert.equal(L.statusFrom({ agentMode: false, shellForeground: true, quietFor: 100 }), 'running', 'output flowing before the process poll names the command');
  assert.equal(L.statusFrom({ agentMode: false, shellForeground: true, quietFor: 5000 }), 'idle');
  const idle = { state: 'idle', app: 'claude-code' };
  assert.equal(L.statusFrom({ agentMode: true, report: idle, pasteMode: true, quietFor: 0 }), 'agent-input', 'the report beats fresh content (the user typing)');
  assert.equal(L.statusFrom({ agentMode: true, report: idle, pasteMode: null, quietFor: 0 }), 'agent-input', 'no paste mode declared: the report stands');
  assert.equal(L.statusFrom({ agentMode: true, report: idle, pasteMode: false, quietFor: 0 }), 'agent-working', 'paste off: not ready by the report');
  assert.equal(L.statusFrom({ agentMode: true, report: idle, pasteMode: false, quietFor: 5000 }), 'agent-input', '…the quiet rule decides');
  assert.equal(L.statusFrom({ agentMode: true, report: { state: 'working' }, quietFor: 60000 }), 'agent-working', 'a long silent tool run stays working');
  assert.equal(L.statusFrom({ agentMode: true, report: { state: 'blocked', kind: 'question' } }), 'agent-approval');
  assert.equal(L.statusFrom({ agentMode: true, report: { state: 'error', msg: 'x' }, pasteMode: true }), 'agent-input');
  assert.equal(L.statusFrom({ agentMode: true, report: { state: 'mystery' }, quietFor: 100 }), 'agent-working', 'an unknown state falls back to the quiet rule');
});

test('isAgentScreen knows the current Claude Code screen in every recorded state', () => {
  for (const k of ['coldStart', 'working', 'permission']) assert.equal(L.isAgentScreen(streams[k].screen), true, k);
  // A fresh, idle 2.1.339 shows none of the old fingerprints — only its mode line.
  const fresh = streams.coldStart.screen;
  assert.ok(!/╭─|│\s*>|✻|⏺|esc to interrupt/i.test(fresh), 'the old patterns alone would miss it');
  assert.equal(L.isAgentScreen('──────\n❯ \n──────\n  ⏵⏵ auto mode on (shift+tab to cycle)'), true, 'auto mode');
});

test('isAgentScreen keeps the old frame and never takes a ❯ shell prompt for an agent', () => {
  assert.equal(L.isAgentScreen('╭────────────────╮\n│ > hello         │\n╰────────────────╯'), true, 'older Claude Code');
  for (const shell of ['~/code/app on  main\n❯ ', '❯ ', 'user@host:~$ ', 'demo on main [!] via ⬢ v20.11.0\n❯ ls', '']) {
    assert.equal(L.isAgentScreen(shell), false, JSON.stringify(shell));
  }
});
