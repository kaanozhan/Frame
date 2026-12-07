/**
 * queueRunner — gets one queue item ready to run (work-queue spec, T08).
 *
 * Machine-agnostic: the desktop and Frame Server both call `prepare` with
 * their own checkout (the Mac's main checkout, or a server clone). It does
 * everything mechanical before an agent starts (plan D10), and returns what
 * the host needs to start it:
 *
 *   { cwd, worktree: { path, branch } | null, launchFlags, prompt, command }
 *
 *  - Where it runs (D14, D18): a spec whose folder already lives in a Frame
 *    workspace runs in that workspace's checkout; everything else gets its
 *    own plain git worktree, reused when the item already has one (resume).
 *  - The worktree works like the main checkout for Frame (D15): tooling is
 *    provisioned into it, and a spec folder main has but the worktree lacks
 *    (an uncommitted spec — the usual case) is copied in.
 *  - What it runs:
 *      spec, full auto → spec.auto, with flow_mode full-auto and
 *        implement_mode autonomous recorded in the copy it runs (D20);
 *      spec, step by step → the next phase's command (D20);
 *      task → the Play prompt with the main checkout's tasks.json (D17) and
 *        the full-auto launch flags (D2).
 *    Claude Code only (D12).
 */

const fs = require('fs');
const path = require('path');
const rules = require('../shared/queueRules');
const { buildTaskPrompt } = require('../renderer/tasks/runPrompt');

const AI_TOOL = 'claude-code';

function specDirIn(root, slug) {
  return require('./frameStore').resolveSpecDir(root, slug);
}

function readStatusAt(root, slug) {
  try {
    return JSON.parse(fs.readFileSync(path.join(specDirIn(root, slug), 'status.json'), 'utf8'));
  } catch (_) {
    return null;
  }
}

/** The checkout a spec already lives in when that is a Frame workspace, else null (D18). */
function workspaceRootOf(checkout, slug) {
  try {
    const loc = require('./specManager').specLocation(checkout, slug);
    // A queue worktree (D16) is not a workspace: the item keeps its worktree.
    if (!loc || !loc.workspace || loc.workspace.queue) return null;
    return loc.root && path.resolve(loc.root) !== path.resolve(checkout) ? loc.root : null;
  } catch (_) {
    return null;
  }
}

/** Copies main's spec folder into the worktree when the worktree has none (D15). */
function copySpecIn(checkout, worktree, slug) {
  const from = specDirIn(checkout, slug);
  const to = specDirIn(worktree, slug);
  if (fs.existsSync(path.join(to, 'status.json')) || !fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
  return true;
}

/**
 * Frame's tooling into a queue worktree, with any tracked copies hidden from
 * its changes (gitBranchesManager.hideTrackedTooling) — never committed by
 * the agent, never shown in Review, never "uncommitted" to Clean up.
 */
async function provisionQueueWorktree(checkout, worktreePath) {
  const copied = require('./workspaceTooling').provision(checkout, worktreePath);
  await require('./gitBranchesManager').hideTrackedTooling(worktreePath, copied);
}

/**
 * The agent's permissions file (`--settings <file>`) lives outside its
 * worktree: Frame writes it as `<worktree>/.frame/implement-permissions.json`,
 * and a project whose `.frame/.gitignore` does not list it would let the
 * agent's `git add -A` commit it. Moved to the main checkout's
 * `.frame/runtime/queue/` — ignored by every Frame project — and the flags
 * point there. A tracked copy is left alone.
 */
function moveSettingsOut(checkout, worktreePath, key, launchFlags) {
  const flags = Array.isArray(launchFlags) ? launchFlags.slice() : [];
  const i = flags.indexOf('--settings');
  if (i < 0 || !flags[i + 1]) return flags;
  const from = flags[i + 1];
  if (path.resolve(path.dirname(from)) !== path.resolve(worktreePath, '.frame')) return flags;
  try {
    const tracked = require('child_process').execFileSync('git', ['ls-files', '--', path.relative(worktreePath, from)], { cwd: worktreePath, encoding: 'utf8' }).trim();
    if (tracked) return flags;
    const dir = path.join(require('./frameStore').metaDir(checkout), 'runtime', 'queue');
    fs.mkdirSync(dir, { recursive: true });
    const to = path.join(dir, `${key}-permissions.json`);
    fs.copyFileSync(from, to);
    fs.rmSync(from, { force: true });
    flags[i + 1] = to;
  } catch (_) { /* keep the original: a worse place beats no permissions */ }
  return flags;
}

function keyOf(worktreePath) {
  return (String(worktreePath).split(/[\\/]/).pop() || 'item').replace(/^queue-/, '');
}

async function worktreeFor(checkout, item) {
  const git = require('./gitBranchesManager');
  const taken = await git.queueBranches(checkout);
  const key = rules.worktreeKey(item, taken);
  // A resumed item keeps its worktree and base. A new one starts from the
  // project's base branch, freshly fetched — never from the branch the main
  // checkout happens to be on (queueRules.pickQueueBase).
  if (item.worktree && item.worktree.path) {
    const kept = await git.createQueueWorktree(checkout, { key, existing: item.worktree });
    if (!kept.error && kept.reused) return { path: kept.path, branch: kept.branch, base: item.worktree.base || null };
  }
  const where = await git.queueBase(checkout);
  if (!where.base) throw new Error('Could not tell which branch to start from — the project has no main, master or default branch.');
  const res = await git.createQueueWorktree(checkout, { key, startPoint: where.startPoint });
  if (res.error) throw new Error(`Could not create the worktree: ${res.error}`);
  return { path: res.path, branch: res.branch, base: where.base };
}

function tasksPathOf(checkout) {
  const frameStore = require('./frameStore');
  const { FRAME_FILES } = require('../shared/frameConstants');
  return path.resolve(frameStore.resolvePath(checkout, FRAME_FILES.TASKS));
}

function findTask(checkout, taskId) {
  const data = require('./tasksManager').loadTasks(checkout);
  const list = data && Array.isArray(data.tasks) ? data.tasks : [];
  return list.find((t) => t && t.id === taskId) || null;
}

async function prepareSpec(checkout, item) {
  const specManager = require('./specManager');
  let cwd = workspaceRootOf(checkout, item.ref);
  let worktree = null;
  if (!cwd) {
    worktree = await worktreeFor(checkout, item);
    cwd = worktree.path;
    copySpecIn(checkout, cwd, item.ref);
  }
  // A queue worktree hides its tracked tooling copies; a Frame workspace
  // (D18) is provisioned the way workspaces always are.
  if (worktree) await provisionQueueWorktree(checkout, cwd);
  else require('./workspaceTooling').provision(checkout, cwd);
  const status = readStatusAt(cwd, item.ref);
  if (!status) throw new Error(`The spec ${item.ref} was not found.`);
  const command = rules.startCommand(item, status.phase);
  if (!command) throw new Error(`The spec ${item.ref} has nothing left to run (phase ${status.phase}).`);
  if (command === 'spec.auto') {
    const res = specManager.updateSpecStatusIn(cwd, item.ref, { flow_mode: 'full-auto', implement_mode: 'autonomous' });
    if (res && res.error) throw new Error(`Could not record full auto for ${item.ref}: ${res.error}`);
  }
  const staged = specManager.buildSpecCommandFileIn(cwd, checkout, item.ref, command, AI_TOOL, '');
  if (!staged || staged.error || !staged.success) throw new Error(`Could not stage ${command} for ${item.ref}: ${(staged && staged.error) || 'unknown error'}`);
  const launchFlags = worktree ? moveSettingsOut(checkout, cwd, keyOf(cwd), staged.launchFlags || []) : (staged.launchFlags || []);
  return { cwd, worktree, command, launchFlags, prompt: staged.instruction, phase: status.phase };
}

async function prepareTask(checkout, item, { confirm = 'ask' } = {}) {
  const task = findTask(checkout, item.ref);
  if (!task) throw new Error(`The task ${item.ref} no longer exists.`);
  const worktree = await worktreeFor(checkout, item);
  await provisionQueueWorktree(checkout, worktree.path);
  // The queue's "Before starting" setting: ask like Play, or decide and go on.
  const prompt = buildTaskPrompt(task, { tasksPath: tasksPathOf(checkout), decide: confirm === 'decide', queue: true });
  const launchFlags = moveSettingsOut(checkout, worktree.path, keyOf(worktree.path), require('./specManager').getAutoLaunchFlags(worktree.path, AI_TOOL));
  return { cwd: worktree.path, worktree, command: null, launchFlags, prompt, task };
}

/**
 * Everything a queue item needs before its agent starts. Throws with a
 * message the Chief can report when the item cannot run.
 */
async function prepare(checkout, item) {
  if (!checkout || !item) throw new Error('Nothing to prepare.');
  if (item.kind === rules.KINDS.SPEC) return prepareSpec(checkout, item);
  if (item.kind === rules.KINDS.TASK) return prepareTask(checkout, item, { confirm: require('./queueStore').load(checkout).confirm });
  throw new Error('Unknown item kind.');
}

/**
 * Clean up a queue item's worktree and branch (queue-review-and-pr D8).
 * `{ ok }`, or `{ ok:false, confirm:true, reason, count }` when work would be
 * lost and `force` is not set — the user decides — or `{ ok:false, error }`.
 * The caller clears the item's worktree in its queue.
 */
async function cleanup(checkout, item, { force = false, prMerged = false } = {}) {
  if (!item || !item.worktree || !item.worktree.path) return { ok: false, error: 'It has no worktree.' };
  if (item.state === rules.STATES.RUNNING) return { ok: false, error: 'It is running — wait for it to finish first.' };
  const git = require('./gitBranchesManager');
  const wt = { path: item.worktree.path, branch: item.worktree.branch, base: item.worktree.base || 'main' };
  const risk = rules.cleanupRisk({ ...(await git.queueWorktreeFacts(checkout, wt)), prMerged });
  if (risk && !force) return { ok: false, confirm: true, ...risk };
  const res = await git.removeQueueWorktree(checkout, wt);
  if (res.error) return { ok: false, error: res.error };
  // Its permissions file went to the main checkout's runtime (moveSettingsOut).
  try { fs.rmSync(path.join(require('./frameStore').metaDir(checkout), 'runtime', 'queue', `${keyOf(wt.path)}-permissions.json`), { force: true }); } catch (_) { /* nothing to remove */ }
  return { ok: true };
}

module.exports = { prepare, cleanup, AI_TOOL, _copySpecIn: copySpecIn };
