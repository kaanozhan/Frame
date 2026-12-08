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
  for (const s of ['ok', '\x1b[2K✻ Thinking…', '\x1b[1;1H❯ ', ' x', '\x1b[32mdone\x1b[0m']) {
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
