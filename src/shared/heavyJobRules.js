/**
 * heavyJobRules — the rules and wording of `frame-server heavy`
 * (server-memory-and-test-load).
 *
 * An agent wraps a full test run, a build or a type-check in that command.
 * It lets one heavy job run on the machine at a time, makes the next wait up
 * to a limit and then run anyway, says so when memory killed the job, and
 * records each run's peak memory and duration. This module is the part with
 * no I/O; `src/server/heavyJob.js` runs it.
 *
 * The lock is one JSON file: `{ pid, childPid, uid, startedAt, command }` —
 * `pid` is the wrapper, `childPid` the job. It is held while either lives,
 * so a wrapper killed by its caller's timeout does not free the machine
 * while its job still runs.
 */

const DEFAULT_WAIT_SECONDS = 600;
const RECORDS_MAX = 1000;
const RECORDS_KEEP = 500;
const COMMAND_MAX = 300;

/**
 * What to run, from the arguments after `heavy`. A leading `--` is dropped.
 * One argument is a shell line (`sh -c`); several are a program and its
 * arguments. `{ help }` for `-h`/`--help`, `{ error }` when nothing is given.
 */
function parseCommand(argv) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  if (args[0] === '-h' || args[0] === '--help') return { help: true };
  if (args[0] === '--') args.shift();
  if (!args.length || !args[0].trim()) return { error: 'nothing to run' };
  if (args.length === 1) return { file: 'sh', args: ['-c', args[0]], display: args[0] };
  return { file: args[0], args: args.slice(1), display: args.join(' ') };
}

/** How long a job waits for its turn, in seconds: `FRAME_HEAVY_WAIT_SECONDS`, else 600. 0 means no waiting. */
function waitSeconds(env) {
  const raw = env && env.FRAME_HEAVY_WAIT_SECONDS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_WAIT_SECONDS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_WAIT_SECONDS;
}

/** The lock file's content, or null when it is not a lock (unreadable, half-written). */
function parseLock(text) {
  try {
    const lock = JSON.parse(String(text || ''));
    return lock && Number.isInteger(lock.pid) && lock.pid > 0 ? lock : null;
  } catch (_) {
    return null;
  }
}

/**
 * `free` (no lock), `held` (its wrapper or its job is alive) or `stale`
 * (both are gone: the holder died without releasing it).
 */
function lockVerdict(lock, { alive }) {
  if (!lock) return 'free';
  if (alive(lock.pid)) return 'held';
  if (Number.isInteger(lock.childPid) && lock.childPid > 0 && alive(lock.childPid)) return 'held';
  return 'stale';
}

/** Whether two reads of the lock file show the same holder. */
function sameLock(a, b) {
  return !!a && !!b && a.pid === b.pid && a.startedAt === b.startedAt;
}

/** `oom_kill` from a cgroup v2 `memory.events`, or null. */
function parseOomKills(text) {
  const m = /^oom_kill\s+(\d+)\s*$/m.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}

/**
 * This process's `memory.events` from `/proc/self/cgroup` (cgroup v2: the
 * `0::<path>` line), or null on cgroup v1 and anything else.
 */
function cgroupEventsPath(procSelfCgroup, root = '/sys/fs/cgroup') {
  const m = /^0::(\/.*)$/m.exec(String(procSelfCgroup || ''));
  if (!m) return null;
  const rel = m[1].replace(/\/+$/, '');
  if (rel.split('/').includes('..')) return null;
  return `${root}${rel}/memory.events`;
}

/**
 * Was memory the reason a job failed?
 *  - `confirmed`: it failed and the kernel killed a process of this cgroup
 *    for memory while it ran (the counter went up). A test runner often
 *    survives its killed worker and exits 1, so the exit code alone cannot
 *    tell.
 *  - `likely`: no counter to read, but the job ended by SIGKILL (or 137,
 *    what a shell reports for it) — on a shared machine that is the kernel's
 *    memory killer far more often than anything else.
 *  - null: the job passed, or failed for its own reasons.
 */
function memoryVerdict({ code = null, signal = null, oomBefore = null, oomAfter = null } = {}) {
  const failed = signal !== null || code !== 0;
  if (!failed) return null;
  if (Number.isFinite(oomBefore) && Number.isFinite(oomAfter) && oomAfter > oomBefore) return 'confirmed';
  if (signal === 'SIGKILL' || code === 137) return 'likely';
  return null;
}

/** The wrapper's exit code: the job's, or 128 + the signal's number as a shell would say. */
function exitCodeFor({ code = null, signal = null } = {}, signals = require('os').constants.signals) {
  if (Number.isInteger(code)) return code;
  const n = signal && signals ? signals[signal] : null;
  return Number.isInteger(n) ? 128 + n : 1;
}

// ─── Wording ─────────────────────────────────────────────────

const PREFIX = 'frame-server heavy:';

function minutes(seconds) {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const m = Math.round(seconds / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

function shorten(command) {
  const c = String(command || '').replace(/\s+/g, ' ').trim();
  return c.length > COMMAND_MAX ? `${c.slice(0, COMMAND_MAX - 1)}…` : c;
}

/** Said once when the machine is busy. */
function waitingLine(lock, limitSeconds) {
  const who = lock && lock.command ? ` (${shorten(lock.command).slice(0, 80)})` : '';
  return `${PREFIX} another heavy job is running on this machine${who}. Waiting for it to end, up to ${minutes(limitSeconds)}.`;
}

/** Said when the wait limit passed and the job starts next to the other one. */
function ranAnywayLine(limitSeconds) {
  return `${PREFIX} the other job did not end within ${minutes(limitSeconds)}. Running now anyway: this job does not have the machine to itself, so a timeout or a memory failure in it may come from the load, not from your change.`;
}

/** Said when the lock could not be used at all. */
function noLockLine(reason) {
  return `${PREFIX} could not coordinate with other heavy jobs (${reason}). Running now: this job may not have the machine to itself.`;
}

/**
 * What the agent reads after a job that memory killed — the reason, and what
 * to change before running it again. `[]` when memory was not the reason.
 */
function memoryAdvice(verdict, workers) {
  if (!verdict) return [];
  const n = Number.isInteger(workers) && workers > 0 ? workers : 1;
  const first = verdict === 'confirmed'
    ? `${PREFIX} MEMORY — the kernel killed a process for memory while this job ran. The failure above comes from that, not necessarily from your change.`
    : `${PREFIX} MEMORY — this job was killed (SIGKILL), which on this machine most likely means it ran out of memory. The failure above comes from that, not necessarily from your change.`;
  const fewer = n > 1 ? `use fewer workers (${n - 1} instead of ${n}: --maxWorkers=${n - 1} or -j${n - 1})` : 'run it with a single worker and in smaller parts (fewer test files per run)';
  return [
    first,
    `${PREFIX} Do not run the same command again unchanged. Before the next run, ${fewer}, or run only the tests of the files you touched.`
  ];
}

/** One line at the end of every run. */
function summaryLine({ durationMs = 0, peakRssMb = null } = {}) {
  const secs = Math.round(durationMs / 100) / 10;
  return `${PREFIX} done in ${secs} s${Number.isFinite(peakRssMb) ? `, peak memory ${peakRssMb} MB` : ''}.`;
}

// ─── Records ─────────────────────────────────────────────────

/** One run, as it is appended to `<server home>/heavy-jobs.jsonl`. */
function record({ at, command, cwd, durationMs, peakRssKb = null, code = null, signal = null, memory = null, waitedMs = 0, alone = true } = {}) {
  return {
    at,
    command: shorten(command),
    cwd: cwd || null,
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    peakRssMb: Number.isFinite(peakRssKb) && peakRssKb > 0 ? Math.round(peakRssKb / 1024) : null,
    exitCode: Number.isInteger(code) ? code : null,
    signal: signal || null,
    memory: memory || null,
    waitedMs: Math.max(0, Math.round(Number(waitedMs) || 0)),
    alone: alone !== false
  };
}

/**
 * The record file kept short: past `max` lines only the last `keep` stay.
 * Returns the new text, or null when nothing needs to change.
 */
function trimRecords(text, { max = RECORDS_MAX, keep = RECORDS_KEEP } = {}) {
  const lines = String(text || '').split('\n').filter(Boolean);
  if (lines.length <= max) return null;
  return `${lines.slice(-keep).join('\n')}\n`;
}

module.exports = {
  DEFAULT_WAIT_SECONDS, PREFIX,
  parseCommand, waitSeconds, parseLock, lockVerdict, sameLock,
  parseOomKills, cgroupEventsPath, memoryVerdict, exitCodeFor,
  waitingLine, ranAnywayLine, noLockLine, memoryAdvice, summaryLine,
  record, trimRecords
};
