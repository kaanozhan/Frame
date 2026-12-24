/** The rules of restoring after a Frame Server restart (restore-server-sessions-on-restart T03). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/server/restoreRules');

const ID = 'a89de792-a745-4fbb-a9a5-df6df97cb566';
const MIN = 60 * 1000;
/** Starts at the given minutes, each finding what the one before left; `stop(i)` ends start i cleanly. */
function starts(minutes, { version = () => '1', stop = () => false } = {}) {
  let file = null;
  return minutes.map((m, i) => {
    const b = R.nextBoot(file, { now: m * MIN, version: version(i) });
    file = stop(i) ? R.cleanStop(version(i)) : b.record;
    return b.resume;
  });
}

test('a first start and starts after clean stops always resume', () => {
  assert.deepEqual(starts([0, 1, 2, 3, 4, 5], { stop: () => true }), [true, true, true, true, true, true]);
  assert.equal(R.nextBoot('garbage', { now: 1, version: '1' }).resume, true);
});

test('a server that keeps crashing resumes twice more, then no longer', () => {
  assert.deepEqual(starts([0, 1, 2, 3, 4, 5]), [true, true, true, false, false, false]);
  assert.deepEqual(starts([0, 15, 30, 45]), [true, true, true, false], 'a slow loop counts too');
});

test('the count is forgotten after a quiet hour, a clean stop or another version', () => {
  assert.deepEqual(starts([0, 1, 2, 3, 200]), [true, true, true, false, true]);
  assert.deepEqual(starts([0, 1, 2, 3, 4], { stop: (i) => i === 3 }), [true, true, true, false, true]);
  assert.deepEqual(starts([0, 1, 2, 3, 4], { version: (i) => (i < 4 ? '1' : '2') }), [true, true, true, false, true]);
});

test('resume commands: the two CLIs, and nothing but a UUID', () => {
  assert.equal(R.resumeCommand({ tool: 'claude', sessionId: ID }), `claude --resume ${ID}`);
  assert.equal(R.resumeCommand({ tool: 'codex', sessionId: ID }), `codex resume ${ID}`);
  for (const bad of [{ tool: 'gemini', sessionId: ID }, { tool: 'constructor', sessionId: ID }, { tool: 'claude', sessionId: '1; rm -rf ~' }, undefined]) assert.equal(R.resumeCommand(bad), null);
});

test('what does not come back: an archived workspace, a missing folder, a broken record', () => {
  const s = { tool: 'claude', sessionId: ID, cwd: '/w', workspaceId: 'w1' };
  const isDir = (d) => d === '/w';
  assert.equal(R.refusal(s, { workspaces: new Set(['w1']), isDir }), null);
  assert.match(R.refusal(s, { workspaces: new Set(['w2']), isDir }), /workspace/);
  assert.match(R.refusal({ ...s, cwd: '/gone' }, { workspaces: new Set(['w1']), isDir }), /folder/);
  assert.match(R.refusal({ ...s, sessionId: 'x' }, { workspaces: new Set(['w1']), isDir }), /unreadable/);
  assert.equal(R.refusal({ ...s, workspaceId: 'main' }, { isDir }), null);
  assert.equal(R.refusal({ ...s, workspaceId: 'w9', place: { home: true } }, { isDir }), null, 'a home terminal has no workspace here');
});
