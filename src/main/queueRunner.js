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
 *
 * Staging, tooling and the permissions file are agentRunPrep's, shared with
 * the Chief's own starts (chief-delegation-without-the-queue T01); this module
 * picks and reuses the queue's worktree and cleans it up.
 */

const fs = require('fs');
const path = require('path');
const rules = require('../shared/queueRules');
const prep = require('./agentRunPrep');

const AI_TOOL = prep.AI_TOOL;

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

/** Where a queue worktree's permissions file goes (agentRunPrep.moveSettingsOut). */
function settingsDirOf(checkout) {
  return prep.runtimeDir(checkout, 'queue');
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

async function prepareSpec(checkout, item) {
  let cwd = workspaceRootOf(checkout, item.ref);
  let worktree = null;
  if (!cwd) {
    worktree = await worktreeFor(checkout, item);
    cwd = worktree.path;
  }
  // A queue worktree gets the spec copied in, its tracked tooling hidden and
  // its permissions file moved out; a Frame workspace (D18) is provisioned
  // the way workspaces always are.
  const res = await prep.prepareIn(checkout, {
    kind: rules.KINDS.SPEC,
    ref: item.ref,
    flowMode: item.flowMode,
    cwd,
    key: worktree ? keyOf(cwd) : null,
    hideTooling: !!worktree,
    copySpec: !!worktree,
    settingsDir: worktree ? settingsDirOf(checkout) : null
  });
  return { ...res, worktree };
}

async function prepareTask(checkout, item, { confirm = 'ask' } = {}) {
  // Checked before the worktree exists, so a gone task leaves nothing behind.
  if (!prep.findTask(checkout, item.ref)) throw new Error(`The task ${item.ref} no longer exists.`);
  const worktree = await worktreeFor(checkout, item);
  const res = await prep.prepareIn(checkout, {
    kind: rules.KINDS.TASK,
    ref: item.ref,
    cwd: worktree.path,
    key: keyOf(worktree.path),
    hideTooling: true,
    confirm,
    settingsDir: settingsDirOf(checkout)
  });
  return { ...res, worktree };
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
  try { fs.rmSync(path.join(settingsDirOf(checkout), `${keyOf(wt.path)}-permissions.json`), { force: true }); } catch (_) { /* nothing to remove */ }
  return { ok: true };
}

module.exports = { prepare, cleanup, AI_TOOL, _copySpecIn: prep.copySpecIn };
