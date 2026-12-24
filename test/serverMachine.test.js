/**
 * Frame Server's machine part (server-memory-and-test-load): `machine.note`
 * answers this machine's own numbers and a heavy-job command that runs.
 */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'frame-machine-')));
test.after(() => fs.rmSync(SANDBOX, { recursive: true, force: true }));
const machine = require('../src/server/machine');
const { suggestWorkers } = require('../src/shared/machineNote');

const methods = {};
machine.setup({ registerMethods: (m) => Object.assign(methods, m) });

let n = 0;
beforeEach(() => {
  process.env.FRAME_SERVER_HOME = path.join(SANDBOX, `home-${++n}`);
  delete process.env.FRAME_HEAVY_WAIT_SECONDS;
});

const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;

test('machine.note answers this machine: cores, memory, workers', async () => {
  const res = await methods['machine.note']();
  assert.equal(res.cores, cores);
  assert.equal(res.memoryGb, Math.round((os.totalmem() / 1024 ** 3) * 10) / 10);
  assert.equal(res.workers, suggestWorkers(cores, os.totalmem()));
  assert.ok(res.workers >= 1);
  assert.match(res.note, new RegExp(`${cores} CPU cores? and ${String(res.memoryGb).replace('.', '\\.')} GB of memory`));
  assert.match(res.note, new RegExp(`at most ${res.workers} workers?`));
  assert.match(res.note, /does not ask you to run or write tests/);
  assert.match(res.note, /If you run tests, a build or a type-check:/);
  assert.ok(res.note.includes(`\`${res.command} -- <your command>\``), 'the note names the command');
  assert.equal(machine.note(), res.note);
});

test('a server run from source names this checkout\'s runner, and that command runs', async () => {
  const { command } = await methods['machine.note']();
  assert.ok(command.includes(path.join('src', 'server', 'heavyJob.js')), command);
  const r = spawnSync('sh', ['-c', `${command} -- echo it runs`], {
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, FRAME_HEAVY_LOCK_DIR: path.join(SANDBOX, 'locks') }
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'it runs\n');
  assert.match(r.stderr, /^frame-server heavy: this machine has/);
});

test('an installed server names its launcher by absolute path', async () => {
  const bin = path.join(process.env.FRAME_SERVER_HOME, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'frame-server'), '#!/bin/sh\n');
  const { command, note } = await methods['machine.note']();
  assert.equal(command, `${path.join(bin, 'frame-server')} heavy`);
  assert.ok(path.isAbsolute(command.split(' ')[0]));
  assert.ok(note.includes(`${command} -- <your command>`));
});

test('a home with a space in its path is one shell word', async () => {
  process.env.FRAME_SERVER_HOME = path.join(SANDBOX, 'my home');
  const bin = path.join(process.env.FRAME_SERVER_HOME, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'frame-server'), '#!/bin/sh\n');
  assert.equal(machine.heavyCommand(), `'${path.join(bin, 'frame-server')}' heavy`);
});

test('the note carries the wait limit the command will use', async () => {
  assert.match((await methods['machine.note']()).note, /up to 10 minutes/);
  process.env.FRAME_HEAVY_WAIT_SECONDS = '90';
  const res = await methods['machine.note']();
  assert.equal(res.waitMinutes, 2);
  assert.match(res.note, /up to 2 minutes/);
});
