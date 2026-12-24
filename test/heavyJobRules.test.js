/**
 * heavyJobRules — the rules and wording of `frame-server heavy`
 * (server-memory-and-test-load).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/shared/heavyJobRules');

test('parseCommand: a program with arguments, a shell line, a leading --', () => {
  assert.deepEqual(R.parseCommand(['--', 'npm', 'test', '--', '--maxWorkers=2']), { file: 'npm', args: ['test', '--', '--maxWorkers=2'], display: 'npm test -- --maxWorkers=2' });
  assert.deepEqual(R.parseCommand(['npm', 'test']), { file: 'npm', args: ['test'], display: 'npm test' });
  assert.deepEqual(R.parseCommand(['--', 'npm test && npm run build']), { file: 'sh', args: ['-c', 'npm test && npm run build'], display: 'npm test && npm run build' });
  assert.deepEqual(R.parseCommand(['make']), { file: 'sh', args: ['-c', 'make'], display: 'make' });
});

test('parseCommand: help and nothing to run', () => {
  assert.deepEqual(R.parseCommand(['--help']), { help: true });
  assert.deepEqual(R.parseCommand(['-h']), { help: true });
  assert.deepEqual(R.parseCommand([]), { error: 'nothing to run' });
  assert.deepEqual(R.parseCommand(['--']), { error: 'nothing to run' });
  assert.deepEqual(R.parseCommand(['--', '  ']), { error: 'nothing to run' });
  assert.deepEqual(R.parseCommand(undefined), { error: 'nothing to run' });
});

test('waitSeconds: ten minutes unless the environment says otherwise', () => {
  assert.equal(R.waitSeconds({}), 600);
  assert.equal(R.waitSeconds(undefined), 600);
  assert.equal(R.waitSeconds({ FRAME_HEAVY_WAIT_SECONDS: '90' }), 90);
  assert.equal(R.waitSeconds({ FRAME_HEAVY_WAIT_SECONDS: '0' }), 0, '0 means do not wait');
  assert.equal(R.waitSeconds({ FRAME_HEAVY_WAIT_SECONDS: '' }), 600);
  assert.equal(R.waitSeconds({ FRAME_HEAVY_WAIT_SECONDS: 'soon' }), 600);
  assert.equal(R.waitSeconds({ FRAME_HEAVY_WAIT_SECONDS: '-5' }), 600);
});

test('parseLock: a lock needs a pid; anything else is not a lock', () => {
  assert.deepEqual(R.parseLock('{"pid":12,"childPid":13,"startedAt":"t"}'), { pid: 12, childPid: 13, startedAt: 't' });
  for (const bad of ['', '{', 'null', '{"pid":"12"}', '{"pid":0}', '[]', undefined]) assert.equal(R.parseLock(bad), null);
});

test('lockVerdict: free, held while the wrapper or its job lives, stale when both are gone', () => {
  const alive = (set) => ({ alive: (pid) => set.includes(pid) });
  assert.equal(R.lockVerdict(null, alive([])), 'free');
  assert.equal(R.lockVerdict({ pid: 10, childPid: 11 }, alive([10, 11])), 'held');
  assert.equal(R.lockVerdict({ pid: 10, childPid: 11 }, alive([11])), 'held', 'the wrapper was killed, its job still runs');
  assert.equal(R.lockVerdict({ pid: 10, childPid: null }, alive([10])), 'held', 'the job has not started yet');
  assert.equal(R.lockVerdict({ pid: 10, childPid: 11 }, alive([])), 'stale');
  assert.equal(R.lockVerdict({ pid: 10 }, alive([])), 'stale');
});

test('sameLock: the same holder across two reads', () => {
  assert.equal(R.sameLock({ pid: 1, startedAt: 'a' }, { pid: 1, startedAt: 'a' }), true);
  assert.equal(R.sameLock({ pid: 1, startedAt: 'a' }, { pid: 1, startedAt: 'b' }), false, 'a reused pid is another holder');
  assert.equal(R.sameLock({ pid: 1, startedAt: 'a' }, { pid: 2, startedAt: 'a' }), false);
  assert.equal(R.sameLock(null, { pid: 1 }), false);
});

test('parseOomKills reads the counter from memory.events', () => {
  assert.equal(R.parseOomKills('low 0\nhigh 0\nmax 3\noom 2\noom_kill 2\noom_group_kill 0\n'), 2);
  assert.equal(R.parseOomKills('oom_kill 0\n'), 0);
  assert.equal(R.parseOomKills('oom 4\n'), null);
  assert.equal(R.parseOomKills(''), null);
  assert.equal(R.parseOomKills(null), null);
});

test('cgroupEventsPath: cgroup v2 only', () => {
  assert.equal(
    R.cgroupEventsPath('0::/user.slice/user-1000.slice/user@1000.service/app.slice/frame-server.service\n'),
    '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/frame-server.service/memory.events'
  );
  assert.equal(R.cgroupEventsPath('0::/\n'), '/sys/fs/cgroup/memory.events');
  assert.equal(R.cgroupEventsPath('0::/a/b\n', '/tmp/cg'), '/tmp/cg/a/b/memory.events');
  assert.equal(R.cgroupEventsPath('12:memory:/user.slice\n11:cpu:/\n'), null, 'cgroup v1');
  assert.equal(R.cgroupEventsPath('0::/a/../../etc\n'), null);
  assert.equal(R.cgroupEventsPath(''), null);
});

test('memoryVerdict: a passed job is never a memory failure', () => {
  assert.equal(R.memoryVerdict({ code: 0, signal: null, oomBefore: 1, oomAfter: 5 }), null);
});

test('memoryVerdict: confirmed when the job failed and the counter went up', () => {
  // A test runner that survived its killed worker and exited 1.
  assert.equal(R.memoryVerdict({ code: 1, signal: null, oomBefore: 2, oomAfter: 3 }), 'confirmed');
  assert.equal(R.memoryVerdict({ code: null, signal: 'SIGKILL', oomBefore: 0, oomAfter: 1 }), 'confirmed');
});

test('memoryVerdict: likely on SIGKILL or 137 when the counter says nothing', () => {
  assert.equal(R.memoryVerdict({ code: null, signal: 'SIGKILL' }), 'likely');
  assert.equal(R.memoryVerdict({ code: 137, signal: null }), 'likely');
  assert.equal(R.memoryVerdict({ code: 137, signal: null, oomBefore: 4, oomAfter: 4 }), 'likely');
});

test('memoryVerdict: an ordinary failure is the job\'s own', () => {
  assert.equal(R.memoryVerdict({ code: 1, signal: null }), null);
  assert.equal(R.memoryVerdict({ code: 1, signal: null, oomBefore: 4, oomAfter: 4 }), null);
  assert.equal(R.memoryVerdict({ code: null, signal: 'SIGTERM' }), null);
});

test('exitCodeFor: the job\'s code, or 128 + the signal', () => {
  const signals = { SIGKILL: 9, SIGTERM: 15 };
  assert.equal(R.exitCodeFor({ code: 0, signal: null }, signals), 0);
  assert.equal(R.exitCodeFor({ code: 3, signal: null }, signals), 3);
  assert.equal(R.exitCodeFor({ code: null, signal: 'SIGKILL' }, signals), 137);
  assert.equal(R.exitCodeFor({ code: null, signal: 'SIGTERM' }, signals), 143);
  assert.equal(R.exitCodeFor({ code: null, signal: 'SIGWHAT' }, signals), 1);
  assert.equal(R.exitCodeFor({ code: null, signal: 'SIGKILL' }), 137, 'with the platform\'s own table');
});

test('the waiting and ran-anyway lines say what is happening and for how long', () => {
  assert.match(R.waitingLine({ pid: 1, command: 'npm test' }, 600), /another heavy job is running on this machine \(npm test\)\. Waiting for it to end, up to 10 minutes\./);
  assert.match(R.waitingLine(null, 30), /up to 30 seconds/);
  const ran = R.ranAnywayLine(600);
  assert.match(ran, /did not end within 10 minutes/);
  assert.match(ran, /does not have the machine to itself/);
  assert.match(R.noLockLine('EACCES'), /could not coordinate.*EACCES.*may not have the machine to itself/);
});

test('memoryAdvice names memory as the reason and what to change', () => {
  const confirmed = R.memoryAdvice('confirmed', 2).join('\n');
  assert.match(confirmed, /MEMORY — the kernel killed a process for memory while this job ran/);
  assert.match(confirmed, /Do not run the same command again unchanged/);
  assert.match(confirmed, /use fewer workers \(1 instead of 2: --maxWorkers=1 or -j1\)/);
  assert.match(confirmed, /only the tests of the files you touched/);
  const likely = R.memoryAdvice('likely', 1).join('\n');
  assert.match(likely, /most likely means it ran out of memory/);
  assert.match(likely, /a single worker and in smaller parts/);
  assert.deepEqual(R.memoryAdvice(null, 2), []);
});

test('summaryLine gives the duration and the peak', () => {
  assert.equal(R.summaryLine({ durationMs: 61840, peakRssMb: 830 }), 'frame-server heavy: done in 61.8 s, peak memory 830 MB.');
  assert.equal(R.summaryLine({ durationMs: 400, peakRssMb: null }), 'frame-server heavy: done in 0.4 s.');
});

test('record: one run in the shape the file keeps', () => {
  assert.deepEqual(R.record({ at: '2026-12-24T10:00:00.000Z', command: 'npm  test\n--  --maxWorkers=2', cwd: '/w', durationMs: 61840.4, peakRssKb: 850000, code: 0, signal: null, memory: null, waitedMs: 0, alone: true }), {
    at: '2026-12-24T10:00:00.000Z', command: 'npm test -- --maxWorkers=2', cwd: '/w', durationMs: 61840, peakRssMb: 830, exitCode: 0, signal: null, memory: null, waitedMs: 0, alone: true
  });
  const killed = R.record({ at: 't', command: 'x'.repeat(400), durationMs: 5, peakRssKb: 0, code: null, signal: 'SIGKILL', memory: 'likely', waitedMs: 600000, alone: false });
  assert.equal(killed.command.length, 300);
  assert.equal(killed.peakRssMb, null, 'no sample was taken');
  assert.equal(killed.exitCode, null);
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(killed.memory, 'likely');
  assert.equal(killed.alone, false);
});

test('trimRecords keeps the last lines once the file is long', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `{"n":${i}}`).join('\n') + '\n';
  assert.equal(R.trimRecords(lines, { max: 20, keep: 5 }), null, 'short enough');
  assert.equal(R.trimRecords(lines, { max: 10, keep: 3 }), '{"n":9}\n{"n":10}\n{"n":11}\n');
  assert.equal(R.trimRecords('', { max: 10, keep: 3 }), null);
});
