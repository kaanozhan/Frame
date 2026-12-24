/**
 * machineNote — the note a server agent gets about the machine
 * (server-memory-and-test-load): the worker rule, and the words the spec
 * requires of the note.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { suggestWorkers, facts, startNote, runHeader, withNote } = require('../src/shared/machineNote');

const GIB = 1024 ** 3;
// The server the analysis measured: 4 cores, 7.6 GB.
const MEASURED = { cores: 4, totalBytes: 7.6 * GIB };

test('the measured server gets 2 workers', () => {
  assert.equal(suggestWorkers(4, 7.6 * GIB), 2);
});

test('workers follow the machine: half the cores, one per 2 GiB, never below 1', () => {
  assert.equal(suggestWorkers(1, 1 * GIB), 1);
  assert.equal(suggestWorkers(2, 4 * GIB), 1);
  assert.equal(suggestWorkers(8, 4 * GIB), 2, 'memory is the limit');
  assert.equal(suggestWorkers(4, 64 * GIB), 2, 'cores are the limit');
  assert.equal(suggestWorkers(16, 64 * GIB), 8);
  assert.equal(suggestWorkers(32, 0.5 * GIB), 1);
  assert.equal(suggestWorkers(0, 0), 1);
  assert.equal(suggestWorkers(undefined, undefined), 1);
  assert.equal(suggestWorkers(NaN, 'x'), 1);
});

test('facts carry cores, memory to one decimal, and the workers', () => {
  assert.deepEqual(facts(MEASURED), { cores: 4, memoryGb: 7.6, workers: 2 });
  assert.deepEqual(facts({ cores: 16, totalBytes: 64 * GIB }), { cores: 16, memoryGb: 64, workers: 8 });
  assert.deepEqual(facts(), { cores: 1, memoryGb: 0, workers: 1 });
});

test('the note names the machine, the worker maximum and the command', () => {
  const note = startNote(facts(MEASURED), { command: '/home/u/.frame-server/bin/frame-server heavy', waitMinutes: 10 });
  assert.match(note, /4 CPU cores/);
  assert.match(note, /7\.6 GB of memory/);
  assert.match(note, /other agents share it/);
  assert.match(note, /at most 2 workers/);
  assert.match(note, /--maxWorkers=2/);
  assert.match(note, /`\/home\/u\/\.frame-server\/bin\/frame-server heavy -- <your command>`/);
  assert.match(note, /one heavy job run on this machine at a time/);
  assert.match(note, /up to 10 minutes/);
});

test('the note is conditional and says it does not ask for tests', () => {
  const note = startNote(facts(MEASURED), { command: 'frame-server heavy' });
  assert.match(note, /If you run tests, a build or a type-check:/);
  assert.match(note, /This note does not ask you to run or write tests\./);
  assert.match(note, /only the tests of the files you touched/);
  assert.match(note, /once, at the end/);
  assert.ok(note.indexOf('does not ask you') < note.indexOf('If you run tests'), 'the disclaimer comes before the condition');
});

test('the note is one paragraph: it is typed into a terminal', () => {
  assert.doesNotMatch(startNote(facts(MEASURED), { command: 'frame-server heavy' }), /[\r\n]/);
});

test('a one-core machine reads in the singular', () => {
  const f = facts({ cores: 1, totalBytes: 2 * GIB });
  const note = startNote(f, { command: 'x', waitMinutes: 1 });
  assert.match(note, /1 CPU core and 2 GB/);
  assert.match(note, /at most 1 worker \(for example --maxWorkers=1 or -j1\)/);
  assert.match(note, /up to 1 minute for its turn/);
});

test('without a command the note still says when to run a full suite', () => {
  const note = startNote(facts(MEASURED));
  assert.match(note, /once, at the end\.$/);
  assert.doesNotMatch(note, /heavy/);
});

test('the run header repeats the machine and the workers in one line', () => {
  const line = runHeader(facts(MEASURED));
  assert.match(line, /4 CPU cores and 7\.6 GB of memory, shared with other agents/);
  assert.match(line, /Use at most 2 workers/);
  assert.doesNotMatch(line, /[\r\n]/);
});

test('withNote appends on the same line and leaves a prompt alone when there is no note', () => {
  assert.equal(withNote('Work on this task.', 'Machine note.'), 'Work on this task. Machine note.');
  assert.equal(withNote('Work on this task.\n', ' Machine note.\n'), 'Work on this task. Machine note.');
  assert.doesNotMatch(withNote('Work on this task.', 'Machine note.'), /[\r\n]/, 'no line break is typed into the terminal');
  for (const none of [null, undefined, '', '   ', 42]) assert.equal(withNote('Work on this task.', none), 'Work on this task.');
});
