/**
 * `frame-server heavy`, run for real (server-memory-and-test-load): the
 * header, the job's own output and exit code, one job at a time, the wait
 * limit, a dead holder's lock, the memory advice, the record, and that the
 * working folder is left alone. Each case has its own lock folder and
 * server home.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RUNNER = path.join(ROOT, 'src', 'server', 'heavyJob.js');
const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'frame-heavy-')));
test.after(() => fs.rmSync(SANDBOX, { recursive: true, force: true }));

let n = 0;
function box(extra = {}) {
  const dir = path.join(SANDBOX, `case-${++n}`);
  fs.mkdirSync(dir);
  const b = {
    dir,
    lockDir: path.join(dir, 'locks'),
    home: path.join(dir, 'server-home'),
    lock: path.join(dir, 'locks', 'lock'),
    records() {
      try { return fs.readFileSync(path.join(this.home, 'heavy-jobs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; }
    }
  };
  b.env = { ...process.env, FRAME_HEAVY_LOCK_DIR: b.lockDir, FRAME_SERVER_HOME: b.home, FRAME_HEAVY_POLL_MS: '40', ...extra };
  return b;
}

/** Run to the end: `{ code, out, err }`. */
function run(b, args, opts = {}) {
  const r = spawnSync(process.execPath, [RUNNER, ...args], { env: { ...b.env, ...(opts.env || {}) }, cwd: opts.cwd || b.dir, encoding: 'utf8', timeout: 30000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Start one and collect: `{ done: Promise<{ code, out, err }> }`. */
function start(b, args, env = {}) {
  const child = spawn(process.execPath, [RUNNER, ...args], { env: { ...b.env, ...env }, cwd: b.dir });
  let out = ''; let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, out, err })));
  return { child, done };
}

async function until(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

/** A job that writes when it started and ended, and stays `ms`. */
const stamped = (file, ms) => ['--', process.execPath, '-e', `const fs=require('fs');fs.appendFileSync(${JSON.stringify(file)},'start '+Date.now()+'\\n');setTimeout(()=>{fs.appendFileSync(${JSON.stringify(file)},'end '+Date.now()+'\\n')},${ms})`];
const stamps = (file) => Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')).map(([k, v]) => [k, Number(v)]));

test('the first line names the machine and the suggested workers; the job\'s output and exit code are its own', () => {
  const b = box();
  const r = run(b, ['--', process.execPath, '-e', "console.log('job says hello'); setTimeout(() => process.exit(3), 1300)"]);
  assert.equal(r.code, 3, r.err);
  assert.equal(r.out, 'job says hello\n', 'stdout is the job\'s alone');
  const first = r.err.split('\n')[0];
  assert.match(first, /^frame-server heavy: this machine has \d+ CPU cores? and [\d.]+ GB of memory, shared with other agents\. Use at most \d+ workers?/);
  assert.match(r.err, /frame-server heavy: done in [\d.]+ s, peak memory \d+ MB\./);
});

test('a run is recorded on the server: peak memory, duration, how it ended', () => {
  const b = box();
  const r = run(b, ['--', process.execPath, '-e', 'const a = Buffer.alloc(40e6, 1); setTimeout(() => process.exit(a.length ? 0 : 1), 1300)']);
  assert.equal(r.code, 0, r.err);
  const [rec, ...rest] = b.records();
  assert.equal(rest.length, 0);
  assert.ok(rec.durationMs >= 1200 && rec.durationMs < 20000, `duration ${rec.durationMs}`);
  assert.ok(rec.peakRssMb >= 40, `peak ${rec.peakRssMb} MB holds the job's 40 MB`);
  assert.equal(rec.exitCode, 0);
  assert.equal(rec.signal, null);
  assert.equal(rec.memory, null);
  assert.equal(rec.waitedMs < 1000, true);
  assert.equal(rec.alone, true);
  assert.equal(rec.cwd, b.dir);
  assert.match(rec.command, /Buffer\.alloc/);
  assert.ok(!Number.isNaN(Date.parse(rec.at)));
  assert.equal(fs.statSync(path.join(b.home, 'heavy-jobs.jsonl')).mode & 0o077, 0, 'the record is the user\'s alone');
  assert.equal(fs.existsSync(b.lock), false, 'the lock is released');
});

test('one argument is a shell line', () => {
  const b = box();
  const r = run(b, ['echo one && echo two']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'one\ntwo\n');
});

test('two at once: the second waits until the first ends, and both run', async () => {
  const b = box();
  const fileA = path.join(b.dir, 'a.txt');
  const fileB = path.join(b.dir, 'b.txt');
  const a = start(b, stamped(fileA, 1200));
  assert.ok(await until(() => fs.existsSync(b.lock) && fs.existsSync(fileA)), 'the first holds the machine');
  const second = start(b, stamped(fileB, 100));
  const [ra, rb] = await Promise.all([a.done, second.done]);
  assert.equal(ra.code, 0, ra.err);
  assert.equal(rb.code, 0, rb.err);
  assert.match(rb.err, /another heavy job is running on this machine .*Waiting for it to end, up to 10 minutes\./);
  assert.match(rb.err, /the machine is free after/);
  assert.doesNotMatch(ra.err, /Waiting/);
  assert.ok(stamps(fileB).start >= stamps(fileA).end, 'the second started only after the first ended');
  const recs = b.records();
  assert.equal(recs.length, 2);
  const waited = recs.find((r) => r.waitedMs >= 500);
  assert.ok(waited, 'the second run\'s wait is recorded');
  assert.equal(waited.alone, true, 'it had the machine to itself once it ran');
  assert.equal(fs.existsSync(b.lock), false);
});

test('past the wait limit the waiting job runs anyway and says it did not get the machine to itself', async () => {
  const b = box();
  const fileA = path.join(b.dir, 'a.txt');
  const fileB = path.join(b.dir, 'b.txt');
  const a = start(b, stamped(fileA, 3000));
  assert.ok(await until(() => fs.existsSync(b.lock) && fs.existsSync(fileA)));
  const rb = await start(b, stamped(fileB, 50), { FRAME_HEAVY_WAIT_SECONDS: '1' }).done;
  assert.equal(rb.code, 0, rb.err);
  assert.match(rb.err, /Waiting for it to end, up to 1 second\./);
  assert.match(rb.err, /did not end within 1 second\. Running now anyway: this job does not have the machine to itself/);
  const ra = await a.done;
  assert.equal(ra.code, 0, ra.err);
  assert.ok(stamps(fileB).end < stamps(fileA).end, 'it ran while the first was still running');
  const late = b.records().find((r) => r.alone === false);
  assert.ok(late && late.waitedMs >= 1000, JSON.stringify(b.records()));
  assert.equal(fs.existsSync(b.lock), false, 'the first job\'s lock was left to the first job, which released it');
});

test('a dead holder\'s lock is taken over at once', () => {
  const b = box();
  fs.mkdirSync(b.lockDir, { recursive: true });
  // A pid that is certainly not running: one that just exited.
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(b.lock, JSON.stringify({ pid: dead, childPid: null, startedAt: '2026-12-01T00:00:00.000Z', command: 'npm test' }));
  const r = run(b, ['--', process.execPath, '-e', '']);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /Waiting/);
  assert.equal(b.records()[0].alone, true);
  assert.equal(fs.existsSync(b.lock), false);
});

test('a lock whose wrapper is dead but whose job still runs is still held', async () => {
  const b = box();
  fs.mkdirSync(b.lockDir, { recursive: true });
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  // This test process stands in for the job that outlived its wrapper.
  fs.writeFileSync(b.lock, JSON.stringify({ pid: dead, childPid: process.pid, startedAt: '2026-12-01T00:00:00.000Z', command: 'npm test' }));
  const r = run(b, ['--', process.execPath, '-e', ''], { env: { FRAME_HEAVY_WAIT_SECONDS: '1' } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /another heavy job is running on this machine \(npm test\)/);
  assert.match(r.err, /Running now anyway/);
  assert.equal(fs.existsSync(b.lock), true, 'the other job\'s lock is not removed');
});

test('a job killed with SIGKILL reads that memory was the reason and what to change', () => {
  const b = box();
  const r = run(b, ['kill -9 $$']);
  assert.equal(r.code, 137, r.err);
  assert.match(r.err, /MEMORY — this job was killed \(SIGKILL\), which on this machine most likely means it ran out of memory/);
  assert.match(r.err, /Do not run the same command again unchanged/);
  assert.match(r.err, /fewer workers|a single worker/);
  const rec = b.records()[0];
  assert.equal(rec.signal, 'SIGKILL');
  assert.equal(rec.memory, 'likely');
  assert.equal(fs.existsSync(b.lock), false);
});

test('an ordinary failure gets no memory advice', () => {
  const b = box();
  const r = run(b, ['exit 1']);
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.err, /MEMORY/);
  assert.equal(b.records()[0].memory, null);
});

test('a lock folder that cannot be used never stops the job', () => {
  const b = box();
  fs.writeFileSync(path.join(b.dir, 'not-a-folder'), 'x');
  const r = run(b, ['echo ran'], { env: { FRAME_HEAVY_LOCK_DIR: path.join(b.dir, 'not-a-folder', 'locks') } });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'ran\n');
  assert.match(r.err, /could not coordinate with other heavy jobs .*may not have the machine to itself/);
  assert.equal(b.records()[0].alone, false);
});

test('nothing to run is a usage error; a missing program says so', () => {
  const b = box();
  const none = run(b, ['--']);
  assert.equal(none.code, 2);
  assert.match(none.err, /nothing to run/);
  assert.match(none.err, /Usage: frame-server heavy/);
  const help = run(b, ['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /FRAME_HEAVY_WAIT_SECONDS/);
  const missing = run(b, ['--', 'no-such-program-frame-heavy', 'x']);
  assert.equal(missing.code, 127);
  assert.match(missing.err, /could not start "no-such-program-frame-heavy x"/);
  assert.equal(fs.existsSync(b.lock), false);
});

test('a stop signal reaches the job and releases the machine', async () => {
  const b = box();
  const a = start(b, ['--', process.execPath, '-e', 'setTimeout(() => {}, 60000)']);
  assert.ok(await until(() => { try { return !!JSON.parse(fs.readFileSync(b.lock, 'utf8')).childPid; } catch (_) { return false; } }), 'the lock names the job');
  const { childPid } = JSON.parse(fs.readFileSync(b.lock, 'utf8'));
  a.child.kill('SIGTERM');
  const r = await a.done;
  assert.equal(r.code, 143, r.err);
  assert.ok(await until(() => { try { process.kill(childPid, 0); return false; } catch (_) { return true; } }), 'the job is gone');
  assert.equal(fs.existsSync(b.lock), false);
  assert.equal(b.records()[0].signal, 'SIGTERM');
});

test('the working folder is left alone: git status shows nothing after a run', () => {
  const b = box();
  const repo = path.join(b.dir, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git('add', '.'); git('commit', '-qm', 'first');
  const r = run(b, ['cat a.txt'], { cwd: repo });
  assert.equal(r.code, 0, r.err);
  assert.equal(git('status', '--porcelain'), '', 'nothing shows as a change');
});

test('the installed launcher runs it: frame-server heavy', () => {
  const b = box();
  // A package layout: <v>/bin/frame-server, <v>/app → this checkout, <v>/node/bin/node.
  const v = path.join(b.dir, 'pkg');
  fs.mkdirSync(path.join(v, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(v, 'node', 'bin'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'src', 'server', 'bin', 'frame-server'), path.join(v, 'bin', 'frame-server'));
  fs.chmodSync(path.join(v, 'bin', 'frame-server'), 0o755);
  fs.symlinkSync(ROOT, path.join(v, 'app'));
  fs.symlinkSync(process.execPath, path.join(v, 'node', 'bin', 'node'));
  const r = spawnSync(path.join(v, 'bin', 'frame-server'), ['heavy', '--', 'echo', 'through the launcher'], { env: b.env, cwd: b.dir, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'through the launcher\n');
  assert.match(r.stderr, /^frame-server heavy: this machine has/);
  const help = spawnSync(path.join(v, 'bin', 'frame-server'), ['help'], { env: b.env, encoding: 'utf8' });
  assert.match(help.stdout, /frame-server heavy \[--\] COMMAND/);
  assert.match(help.stdout, /frame-server install-service/);
});
