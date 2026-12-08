/**
 * agentRunPrep — gets a checkout ready for one agent run
 * (chief-delegation-without-the-queue T01).
 *
 * The checkout-agnostic half of what the work queue did before an agent
 * starts, moved out of queueRunner so the queue and the Chief share one code
 * path: the queue picks a worktree, the Chief a workspace, and both call
 * `prepareIn` with it. Machine-agnostic: the desktop and Frame Server run it
 * against their own checkout.
 *
 *   prepareIn(checkout, { kind, ref, flowMode, cwd, key, hideTooling,
 *                         copySpec, confirm, settingsDir })
 *     → { cwd, command, launchFlags, prompt, phase? , task? }
 *
 *  - spec: copy main's spec folder in when the checkout lacks it (work-queue
 *    D15), record full auto in the copy it runs (D20), stage the next phase's
 *    command or `spec.auto`.
 *  - task: the Play prompt with the main checkout's tasks.json (D17), told to
 *    commit and never push (queue-review-and-pr), and the full-auto flags.
 *  - Frame's tooling is provisioned; with `hideTooling` its tracked copies are
 *    hidden from the run's changes, and with `settingsDir` the permissions
 *    file is moved out of the checkout — neither ever lands in the agent's
 *    commit (queue-review-and-pr follow-ups).
 * Claude Code only (work-queue D12).
 */

const fs = require('fs');
const path = require('path');
const rules = require('../shared/queueRules');
const { buildTaskPrompt } = require('../renderer/tasks/runPrompt');

const AI_TOOL = 'claude-code';
// `.frame/runtime/<dir>/` for a Chief start's moved permissions file, keyed by
// its workspace id; the queue keeps its own `runtime/queue/`.
const AGENTS_DIR = 'agents';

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

/** Copies main's spec folder into the checkout when it has none (work-queue D15). */
function copySpecIn(checkout, worktree, slug) {
  const from = specDirIn(checkout, slug);
  const to = specDirIn(worktree, slug);
  if (fs.existsSync(path.join(to, 'status.json')) || !fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
  return true;
}

/**
 * Frame's tooling into a checkout, with any tracked copies hidden from its
 * changes (gitBranchesManager.hideTrackedTooling) — never committed by the
 * agent, never shown in Review, never "uncommitted" to Clean up.
 */
async function provisionHidden(checkout, worktreePath) {
  const copied = require('./workspaceTooling').provision(checkout, worktreePath);
  await require('./gitBranchesManager').hideTrackedTooling(worktreePath, copied);
}

/**
 * The agent's permissions file (`--settings <file>`) lives outside its
 * checkout: Frame writes it as `<cwd>/.frame/implement-permissions.json`, and
 * a project whose `.frame/.gitignore` does not list it would let the agent's
 * `git add -A` commit it. Moved to `<dir>/<key>-permissions.json` in the main
 * checkout's runtime — ignored by every Frame project — and the flags point
 * there. A tracked copy is left alone.
 */
function moveSettingsOut(checkout, worktreePath, key, launchFlags, dir) {
  const flags = Array.isArray(launchFlags) ? launchFlags.slice() : [];
  const i = flags.indexOf('--settings');
  if (i < 0 || !flags[i + 1] || !dir) return flags;
  const from = flags[i + 1];
  if (path.resolve(path.dirname(from)) !== path.resolve(worktreePath, '.frame')) return flags;
  try {
    const tracked = require('child_process').execFileSync('git', ['ls-files', '--', path.relative(worktreePath, from)], { cwd: worktreePath, encoding: 'utf8' }).trim();
    if (tracked) return flags;
    fs.mkdirSync(dir, { recursive: true });
    const to = path.join(dir, `${key}-permissions.json`);
    fs.copyFileSync(from, to);
    fs.rmSync(from, { force: true });
    flags[i + 1] = to;
  } catch (_) { /* keep the original: a worse place beats no permissions */ }
  return flags;
}

/** `<checkout>/.frame/runtime/<name>` — where moved permissions files live. */
function runtimeDir(checkout, name) {
  return path.join(require('./frameStore').metaDir(checkout), 'runtime', name);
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

async function provisionFor(checkout, cwd, hideTooling) {
  if (hideTooling) await provisionHidden(checkout, cwd);
  else require('./workspaceTooling').provision(checkout, cwd);
}

function settledFlags(checkout, cwd, key, flags, settingsDir) {
  return settingsDir ? moveSettingsOut(checkout, cwd, key, flags, settingsDir) : (flags || []);
}

async function prepareSpecIn(checkout, { ref, flowMode, cwd, key, hideTooling, copySpec, settingsDir }) {
  const specManager = require('./specManager');
  if (copySpec) copySpecIn(checkout, cwd, ref);
  await provisionFor(checkout, cwd, hideTooling);
  const status = readStatusAt(cwd, ref);
  if (!status) throw new Error(`The spec ${ref} was not found.`);
  const command = rules.startCommand({ kind: rules.KINDS.SPEC, flowMode }, status.phase);
  if (!command) throw new Error(`The spec ${ref} has nothing left to run (phase ${status.phase}).`);
  if (command === 'spec.auto') {
    const res = specManager.updateSpecStatusIn(cwd, ref, { flow_mode: 'full-auto', implement_mode: 'autonomous' });
    if (res && res.error) throw new Error(`Could not record full auto for ${ref}: ${res.error}`);
  }
  const staged = specManager.buildSpecCommandFileIn(cwd, checkout, ref, command, AI_TOOL, '');
  if (!staged || staged.error || !staged.success) throw new Error(`Could not stage ${command} for ${ref}: ${(staged && staged.error) || 'unknown error'}`);
  const launchFlags = settledFlags(checkout, cwd, key, staged.launchFlags || [], settingsDir);
  return { cwd, command, launchFlags, prompt: staged.instruction, phase: status.phase };
}

async function prepareTaskIn(checkout, { ref, cwd, key, hideTooling, confirm, settingsDir }) {
  const task = findTask(checkout, ref);
  if (!task) throw new Error(`The task ${ref} no longer exists.`);
  await provisionFor(checkout, cwd, hideTooling);
  // "Before starting": ask like Play, or decide and go on. The agent commits
  // on its branch and never pushes — Frame opens the PR (queue-review-and-pr).
  const prompt = buildTaskPrompt(task, { tasksPath: tasksPathOf(checkout), decide: confirm === 'decide', queue: true });
  const launchFlags = settledFlags(checkout, cwd, key, require('./specManager').getAutoLaunchFlags(cwd, AI_TOOL), settingsDir);
  return { cwd, command: null, launchFlags, prompt, task };
}

/**
 * Everything one agent run needs in `cwd` before the agent starts. Throws
 * with a message the caller can report when the work cannot run.
 */
async function prepareIn(checkout, { kind, ref, flowMode = null, cwd, key = null, hideTooling = false, copySpec = false, confirm = 'ask', settingsDir = null } = {}) {
  if (!checkout || !cwd) throw new Error('Nothing to prepare.');
  if (kind === rules.KINDS.SPEC) return prepareSpecIn(checkout, { ref, flowMode, cwd, key, hideTooling, copySpec, settingsDir });
  if (kind === rules.KINDS.TASK) return prepareTaskIn(checkout, { ref, cwd, key, hideTooling, confirm, settingsDir });
  throw new Error('Unknown item kind.');
}

module.exports = { prepareIn, copySpecIn, moveSettingsOut, runtimeDir, findTask, AI_TOOL, AGENTS_DIR };
