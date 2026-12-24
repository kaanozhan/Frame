/**
 * machineNote — what Frame tells an agent on a Frame Server about the
 * machine it works on (server-memory-and-test-load).
 *
 * A server is shared: other agents run on it at the same time, and tests are
 * what fills its memory. An agent cannot see that, so Frame says it — in the
 * prompt it sends to a server agent (`startNote`) and again at the top of
 * every heavy-job run (`runHeader`), where the agent reads it at the moment
 * it matters, also after its conversation was compacted.
 *
 * Pure: the numbers come from the caller (`os` on the server), never from a
 * constant here. The note is conditional — it applies *if* the agent runs
 * tests, a build or a type-check — and says in words that it does not ask
 * for tests to be run or written. Frame does not know whether the project
 * has any.
 */

const GIB = 1024 * 1024 * 1024;

const whole = (n) => (Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1);

/**
 * The most workers a test run, build or type-check should use here: half
 * the cores, and no more than one per 2 GiB of memory; at least 1. On the
 * measured server (4 cores, 7.6 GiB) that is 2 — which cost no time against
 * the tools' default of 3 and peaked at 830 MB instead of 1,255 MB.
 */
function suggestWorkers(cores, totalBytes) {
  const byCores = Math.floor(whole(cores) / 2);
  const byMemory = Math.floor((Number(totalBytes) || 0) / GIB / 2);
  return Math.max(1, Math.min(byCores, byMemory));
}

/** `{ cores, memoryGb, workers }` — memory in GiB, one decimal. */
function facts({ cores, totalBytes } = {}) {
  const c = whole(cores);
  const bytes = Number(totalBytes) > 0 ? Number(totalBytes) : 0;
  return { cores: c, memoryGb: Math.round((bytes / GIB) * 10) / 10, workers: suggestWorkers(c, bytes) };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const machineOf = (f) => `this machine has ${plural(f.cores, 'CPU core')} and ${f.memoryGb} GB of memory`;
const workersOf = (f) => `at most ${plural(f.workers, 'worker')} (for example --maxWorkers=${f.workers} or -j${f.workers})`;

/**
 * The paragraph appended to a prompt Frame sends to a server agent. One
 * paragraph, no line breaks: it is typed into a terminal. `command` is the
 * heavy-job command as the agent should type it (absolute path);
 * `waitMinutes` is how long that command may wait for its turn.
 */
function startNote(f, { command = null, waitMinutes = 10 } = {}) {
  const full = command
    ? `run a full test suite, a build or a type-check once, at the end, as \`${command} -- <your command>\`, which lets one heavy job run on this machine at a time. It can wait up to ${plural(whole(waitMinutes), 'minute')} for its turn, so give it a long timeout.`
    : 'run a full test suite, a build or a type-check once, at the end.';
  return `Machine note from Frame Server: ${machineOf(f)}, and other agents share it while you work.`
    + ' This note does not ask you to run or write tests.'
    + ` If you run tests, a build or a type-check: use ${workersOf(f)};`
    + ' while working, run only the tests of the files you touched;'
    + ` ${full}`;
}

/** The same facts in one line, for the top of a heavy-job run. */
function runHeader(f) {
  return `${machineOf(f)}, shared with other agents. Use ${workersOf(f)}.`;
}

/**
 * `prompt` followed by the note; `prompt` itself when there is no note. On
 * the same line, after one space: a prompt is typed into a terminal, where a
 * line break outside a bracketed paste is a key press.
 */
function withNote(prompt, note) {
  return typeof note === 'string' && note.trim() ? `${String(prompt).replace(/\s+$/, '')} ${note.trim()}` : prompt;
}

module.exports = { suggestWorkers, facts, startNote, runHeader, withNote };
