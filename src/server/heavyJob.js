#!/usr/bin/env node
/**
 * frame-server heavy — run one heavy job on this machine at a time
 * (server-memory-and-test-load).
 *
 *   frame-server heavy [--] <command> [args…]
 *   frame-server heavy -- npm test -- --maxWorkers=2
 *   frame-server heavy 'npm run build && npm run typecheck'     (one argument: a shell line)
 *
 * An agent wraps a full test run, a build or a type-check in it. The command
 *  - prints the machine and the suggested number of workers first, every run;
 *  - waits while another heavy job runs on this machine — any user's — up to
 *    FRAME_HEAVY_WAIT_SECONDS (default 600), then runs anyway and says so;
 *  - runs the job with its own stdin, stdout and stderr, and exits with its code;
 *  - says so when memory killed the job, and what to change before the next run;
 *  - appends the run's peak memory and duration to <server home>/heavy-jobs.jsonl.
 *
 * Its own lines go to stderr, prefixed "frame-server heavy:", so the job's
 * stdout stays the job's. Nothing is written into the working folder and
 * nothing leaves the machine. The rules are in src/shared/heavyJobRules.js.
 *
 * The lock is <lock dir>/lock (FRAME_HEAVY_LOCK_DIR, default
 * /tmp/frame-server-heavy — outside any one user's home, since the memory is
 * the machine's). It never blocks for good: a dead holder's lock is taken
 * over, the wait has a limit, and a lock that cannot be used means "run".
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const R = require('../shared/heavyJobRules');
const machineNote = require('../shared/machineNote');
const procTable = require('../shared/procTable');

const SAMPLE_MS = 1000;
const FIRST_SAMPLE_MS = 100;
// A lock file that does not parse is being written right now, or is junk:
// after this long it is junk.
const HALF_WRITTEN_MS = 5000;

const lockDir = () => process.env.FRAME_HEAVY_LOCK_DIR || '/tmp/frame-server-heavy';
const serverHome = () => process.env.FRAME_SERVER_HOME || path.join(os.homedir(), '.frame-server');
const pollMs = () => {
  const n = Number(process.env.FRAME_HEAVY_POLL_MS);
  return Number.isFinite(n) && n > 0 ? n : 2000;
};

const say = (line) => { try { process.stderr.write(`${line}\n`); } catch (_) { /* closed */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Is `pid` running? A process of another user answers EPERM: it is. */
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

function machineFacts() {
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return machineNote.facts({ cores, totalBytes: os.totalmem() });
}

// ─── The lock ────────────────────────────────────────────────

function readLock(file) {
  try { return R.parseLock(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

/**
 * One attempt: `{ taken }`, `{ held, lock }` or `{ stale }` (a dead holder's
 * lock was removed — try again at once). Throws when the lock cannot be used.
 */
function tryTake(file, mine) {
  try {
    const fd = fs.openSync(file, 'wx', 0o644);
    try { fs.writeSync(fd, JSON.stringify(mine)); } finally { fs.closeSync(fd); }
    return { taken: true };
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const seen = readLock(file);
  if (!seen) {
    let age = 0;
    try { age = Date.now() - fs.statSync(file).mtimeMs; } catch (_) { return { stale: true }; } // gone again
    if (age < HALF_WRITTEN_MS) return { held: true, lock: null };
  } else if (R.lockVerdict(seen, { alive }) === 'held') {
    return { held: true, lock: seen };
  }
  // Dead holder (or junk). Another waiter may be taking it over this instant:
  // remove it only if it is still the lock that was judged.
  const again = readLock(file);
  if (seen ? R.sameLock(seen, again) : !again) fs.rmSync(file, { force: true });
  return { stale: true };
}

const NO_LOCK = { alone: false, release() {}, setChild() {} };

/** Take the machine, waiting up to `limitSeconds`. Resolves `{ alone, waitedMs, release, setChild }`. */
async function acquire(display, limitSeconds) {
  const dir = lockDir();
  const file = path.join(dir, 'lock');
  const mine = { pid: process.pid, childPid: null, uid: typeof process.getuid === 'function' ? process.getuid() : null, startedAt: new Date().toISOString(), command: display };
  try {
    fs.mkdirSync(dir, { recursive: true });
    // Every user's jobs meet here, and a dead holder of another user must be
    // removable: world-writable, not sticky. Not ours to chmod → someone
    // else made it, fine.
    try { fs.chmodSync(dir, 0o777); } catch (_) { /* another user's folder */ }
  } catch (err) {
    say(R.noLockLine(err.code || err.message));
    return { ...NO_LOCK, waitedMs: 0 };
  }
  const started = Date.now();
  let told = false;
  let staleRounds = 0;
  for (;;) {
    let res;
    try { res = tryTake(file, mine); } catch (err) {
      say(R.noLockLine(err.code || err.message));
      return { ...NO_LOCK, waitedMs: Date.now() - started };
    }
    if (res.taken) {
      const waitedMs = Date.now() - started;
      if (told) say(`${R.PREFIX} the machine is free after ${Math.round(waitedMs / 1000)} s.`);
      return {
        alone: true,
        waitedMs,
        // The job's pid joins the lock, so the lock outlives a killed wrapper.
        // Written beside and renamed over: never through whatever sits at the path.
        setChild(childPid) {
          try {
            const tmp = `${file}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({ ...mine, childPid }), { flag: 'wx', mode: 0o644 });
            fs.renameSync(tmp, file);
          } catch (_) { /* the lock stays as it is */ }
        },
        release() {
          try { if (R.sameLock(readLock(file), mine)) fs.rmSync(file, { force: true }); } catch (_) { /* best effort */ }
        }
      };
    }
    if (res.stale) {
      // A lock that cannot be removed would spin here.
      if (++staleRounds > 5) {
        say(R.noLockLine('a finished job left a lock that cannot be removed'));
        return { ...NO_LOCK, waitedMs: Date.now() - started };
      }
      continue;
    }
    staleRounds = 0;
    const waited = Date.now() - started;
    if (waited >= limitSeconds * 1000) {
      say(R.ranAnywayLine(limitSeconds));
      return { ...NO_LOCK, waitedMs: waited };
    }
    if (!told) { say(R.waitingLine(res.lock, limitSeconds)); told = true; }
    await sleep(Math.min(pollMs(), limitSeconds * 1000 - waited));
  }
}

// ─── Memory ──────────────────────────────────────────────────

/** The `oom_kill` counter of this process's cgroup, or null (not Linux, cgroup v1, not readable). */
function readOomKills() {
  try {
    const file = R.cgroupEventsPath(fs.readFileSync('/proc/self/cgroup', 'utf8'));
    return file ? R.parseOomKills(fs.readFileSync(file, 'utf8')) : null;
  } catch (_) {
    return null;
  }
}

/** Resident memory (KiB) of `pid` and everything below it, now; 0 when unknown. */
function sampleTree(pid) {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,rss='], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? 0 : procTable.treeRssKb(procTable.parseRows(stdout, ['pid', 'ppid', 'rss']), pid));
    });
  });
}

// ─── The record ──────────────────────────────────────────────

function appendRecord(entry) {
  try {
    const home = serverHome();
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const file = path.join(home, 'heavy-jobs.jsonl');
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    const trimmed = R.trimRecords(fs.readFileSync(file, 'utf8'));
    if (trimmed !== null) fs.writeFileSync(file, trimmed, { mode: 0o600 });
  } catch (_) { /* a missing record never fails the job */ }
}

// ─── Run ─────────────────────────────────────────────────────

const USAGE = [
  'Usage: frame-server heavy [--] <command> [args…]',
  '',
  'Runs a heavy job (a full test suite, a build, a type-check) while no other',
  'heavy job runs on this machine, and records its peak memory and duration.',
  '  frame-server heavy -- npm test -- --maxWorkers=2',
  "  frame-server heavy 'npm run build && npm run typecheck'",
  '',
  'FRAME_HEAVY_WAIT_SECONDS  how long to wait for the machine (default 600); then it runs anyway',
  'FRAME_HEAVY_LOCK_DIR      where the lock lives (default /tmp/frame-server-heavy)'
].join('\n');

/** Run the job; resolves `{ code, signal, peakRssKb, durationMs }`. */
function runJob(cmd, { onStart }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let peak = 0;
    let timer = null;
    let sampling = Promise.resolve();
    let done = false;
    const child = spawn(cmd.file, cmd.args, { stdio: 'inherit' });
    const sample = () => {
      if (done || !child.pid) return;
      sampling = sampleTree(child.pid).then((kb) => { if (kb > peak) peak = kb; });
    };
    const forward = (sig) => { try { child.kill(sig); } catch (_) { /* gone */ } };
    const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => {
      const fn = () => forward(sig);
      process.on(sig, fn);
      return [sig, fn];
    });
    const finish = async (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(timer);
      for (const [sig, fn] of handlers) process.removeListener(sig, fn);
      await sampling;
      resolve({ ...result, peakRssKb: peak, durationMs: Date.now() - started });
    };
    child.once('error', (err) => {
      say(`${R.PREFIX} could not start "${cmd.display}": ${err.message}`);
      finish({ code: 127, signal: null });
    });
    child.once('spawn', () => {
      onStart(child.pid);
      timer = setTimeout(() => { sample(); timer = setInterval(sample, SAMPLE_MS); }, FIRST_SAMPLE_MS);
    });
    child.once('exit', (code, signal) => finish({ code, signal }));
  });
}

async function main(argv) {
  const cmd = R.parseCommand(argv);
  if (cmd.help) { process.stdout.write(`${USAGE}\n`); return 0; }
  if (cmd.error) { say(`${R.PREFIX} ${cmd.error}.\n${USAGE}`); return 2; }

  const facts = machineFacts();
  say(`${R.PREFIX} ${machineNote.runHeader(facts)}`);

  const lock = await acquire(cmd.display, R.waitSeconds(process.env));
  process.once('exit', () => lock.release());
  const oomBefore = readOomKills();
  const at = new Date().toISOString();
  const result = await runJob(cmd, { onStart: (pid) => lock.setChild(pid) });
  const memory = R.memoryVerdict({ code: result.code, signal: result.signal, oomBefore, oomAfter: readOomKills() });
  const entry = R.record({ at, command: cmd.display, cwd: process.cwd(), durationMs: result.durationMs, peakRssKb: result.peakRssKb, code: result.code, signal: result.signal, memory, waitedMs: lock.waitedMs, alone: lock.alone });
  lock.release();

  for (const line of R.memoryAdvice(memory, facts.workers)) say(line);
  say(R.summaryLine(entry));
  appendRecord(entry);
  return R.exitCodeFor(result);
}

module.exports = { main, acquire, alive, lockDir, serverHome };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    say(`${R.PREFIX} ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });
}
