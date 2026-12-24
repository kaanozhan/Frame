/**
 * procTable — the `ps` table rules behind the archive's leftover sweep and
 * the heavy-job command's memory sample (server-memory-and-test-load).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseRows, sessionMembers, treeRssKb } = require('../src/shared/procTable');

test('parseRows reads integer columns and drops every other line', () => {
  const text = '    1     0  1200\n  812     1 40960\n\n  900   812   512 extra\n  abc   812   512\n 1000   812\n';
  assert.deepEqual(parseRows(text, ['pid', 'ppid', 'rss']), [
    { pid: 1, ppid: 0, rss: 1200 },
    { pid: 812, ppid: 1, rss: 40960 }
  ]);
  assert.deepEqual(parseRows(text, []), []);
  assert.deepEqual(parseRows(null, ['pid']), []);
});

test('parseRows yields nothing for a platform that prints a pointer as the session', () => {
  // macOS: `ps -o pid=,sess=` prints the session as a hex pointer.
  assert.deepEqual(parseRows('  501 6b2c1f0\n  502 ffffff80\n', ['pid', 'sess']), []);
});

test('sessionMembers names the processes of the given sessions only', () => {
  const rows = parseRows('100 100\n101 100\n102 100\n200 200\n201 200\n300 300\n', ['pid', 'sess']);
  assert.deepEqual(sessionMembers(rows, [100]), [100, 101, 102]);
  assert.deepEqual(sessionMembers(rows, [100, 300]), [100, 101, 102, 300]);
  assert.deepEqual(sessionMembers(rows, [999]), []);
});

test('sessionMembers never matches on an empty, zero or non-numeric session id', () => {
  const rows = [{ pid: 5, sess: 0 }, { pid: 6, sess: 6 }];
  assert.deepEqual(sessionMembers(rows, []), []);
  assert.deepEqual(sessionMembers(rows, [0, null, undefined, '6']), []);
  assert.deepEqual(sessionMembers(null, [6]), []);
});

test('treeRssKb sums the root and everything below it', () => {
  // 10 → 11 → 13, 10 → 12; 20 is someone else's.
  const rows = parseRows('10 1 100\n11 10 200\n12 10 300\n13 11 400\n20 1 5000\n', ['pid', 'ppid', 'rss']);
  assert.equal(treeRssKb(rows, 10), 1000);
  assert.equal(treeRssKb(rows, 11), 600);
  assert.equal(treeRssKb(rows, 20), 5000);
});

test('treeRssKb is 0 for a root that is gone and survives a looping table', () => {
  assert.equal(treeRssKb([], 10), 0);
  assert.equal(treeRssKb(null, 10), 0);
  const loop = [{ pid: 10, ppid: 11, rss: 1 }, { pid: 11, ppid: 10, rss: 2 }];
  assert.equal(treeRssKb(loop, 10), 3);
});

test('the real ps of this machine parses, and this process is in it', () => {
  const { execFileSync } = require('child_process');
  const text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' });
  const rows = parseRows(text, ['pid', 'ppid', 'rss']);
  assert.ok(rows.some((r) => r.pid === process.pid), 'this process is listed');
  assert.ok(treeRssKb(rows, process.pid) > 0);
});
