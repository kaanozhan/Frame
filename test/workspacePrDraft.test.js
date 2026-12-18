/**
 * What the Create Pull Request form is filled with, against real temporary
 * repositories: a workspace's own spec, else its task, else its commits. A
 * spec that came along from the base branch is another job's and never fills
 * it (the second job's form used to open with the first one's text).
 *
 * Electron, the analytics SDKs and githubManager are stubbed, as in
 * workspaceGit.test.js; no test calls `gh`.
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Module = require('node:module');

const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'frame-prdraft-')));
process.env.HOME = path.join(SANDBOX, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'Frame Test';
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'test@frame.local';

const EXTERNAL_STUBS = {
  '@aptabase/electron/main': { initialize() {}, trackEvent() {} },
  'posthog-node': { PostHog: class { capture() {} captureException() {} identify() {} shutdown() { return Promise.resolve(); } } },
  electron: {
    app: { getPath: () => path.join(SANDBOX, 'userData'), getVersion: () => '0.0.0-test', on() {} },
    ipcMain: { handle() {}, on() {}, removeHandler() {} },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    BrowserWindow: { getAllWindows: () => [] }
  }
};
const GITHUB_STUB = {
  checkAccess: async () => ({ gh: false, authed: false, repoName: null }),
  runGh: async () => ({ ok: false, error: 'gh is stubbed in tests', stdout: '' })
};
const GITHUB_PATH = path.join(__dirname, '..', 'src', 'main', 'githubManager.js');
const loadOriginal = Module._load;
Module._load = function (request, parent, ...rest) {
  if (Object.prototype.hasOwnProperty.call(EXTERNAL_STUBS, request)) return EXTERNAL_STUBS[request];
  if (request.startsWith('.') && parent && parent.filename) {
    try {
      if (Module._resolveFilename(request, parent) === GITHUB_PATH) return GITHUB_STUB;
    } catch (_) { /* fall through */ }
  }
  return loadOriginal.call(this, request, parent, ...rest);
};

const projectRegistry = require('../src/main/projectRegistry');
const workspaceManager = require('../src/main/workspaceManager');
const gitState = require('../src/main/workspaceGitState');
const gitBranches = require('../src/main/gitBranchesManager');
const specManager = require('../src/main/specManager');
projectRegistry.init({}, null);

after(async () => {
  gitState.setQueueTargetsProvider(null);
  await gitState.settled();
  fs.rmSync(SANDBOX, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** `specified` is the phase a lone spec.md derives to, so listing specs leaves the file alone. */
function writeSpec(root, slug, { title = slug, at = '2026-01-01T00:00:00Z', phase = 'specified', taskIds = [] } = {}) {
  const dir = `.frame/specs/${slug}`;
  write(root, `${dir}/spec.md`, `# ${title}\n\n## Problem\n\n${title} problem.\n\n## Goal\n\n${title} goal.\n`);
  write(root, `${dir}/status.json`, `${JSON.stringify({ slug, title, phase, generated_task_ids: taskIds, created_at: at, updated_at: at }, null, 2)}\n`);
}

function commit(root, message) {
  git(['add', '-A'], root);
  git(['commit', '-qm', message], root);
}

let seq = 0;
/** A Frame project cloned from a bare remote. `seed(dir)` adds to the first commit. */
function makeProject({ sharing = 'repo', tasks = [], seed: addTo = () => {} } = {}) {
  const dir = path.join(SANDBOX, `p${++seq}`);
  const remote = path.join(dir, 'origin.git');
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(dir, { recursive: true });
  git(['init', '-q', '--bare', '-b', 'main', remote], dir);
  git(['init', '-q', '-b', 'main', seed], dir);
  write(seed, 'README.md', 'hello\n');
  addTo(seed);
  commit(seed, 'init');
  git(['push', '-q', remote, 'main'], seed);
  const project = path.join(dir, 'project');
  git(['clone', '-q', remote, project], dir);
  fs.appendFileSync(path.join(project, '.git', 'info', 'exclude'), sharing === 'local' ? '.frame/\n' : '.frame/tasks.json\n.frame/config.json\n.frame/runtime/\n');
  write(project, '.frame/config.json', JSON.stringify({ name: 'p', settings: { gitSharing: sharing } }));
  write(project, '.frame/tasks.json', JSON.stringify({ tasks }));
  projectRegistry.addProject(project, path.basename(dir), true);
  return { dir, remote, project };
}

async function open(project, opts = {}) {
  const res = await workspaceManager.create(project, { from: 'new', base: 'main', ...opts });
  assert.equal(res.error, null, res.error);
  return res.workspace;
}

async function draftOf(project, ws) {
  const d = await gitState.prDraft(project, ws.id);
  assert.equal(d.error, null, d.error);
  return d;
}

async function archive(project, ws) {
  const res = await workspaceManager.archive(project, ws.id);
  assert.ok(!res.error && !res.dirty && !res.headOff, JSON.stringify(res));
  assert.equal(fs.existsSync(ws.path), false, 'the first workspace is really gone');
}

/** The workspace's branch reaches origin/main, as GitHub's merge button does it. */
function mergeOnRemote({ dir, remote }, branch, { squash = false } = {}) {
  const tmp = path.join(dir, `merge-${++seq}`);
  git(['clone', '-q', remote, tmp], dir);
  if (squash) {
    git(['merge', '-q', '--squash', `origin/${branch}`], tmp);
    git(['commit', '-qm', `squash ${branch}`], tmp);
  } else {
    git(['merge', '-q', '--no-ff', '-m', `merge ${branch}`, `origin/${branch}`], tmp);
  }
  git(['push', '-q', 'origin', 'main'], tmp);
}

/** First job: a spec and code in a workspace, its PR filled from the spec, then merged. */
async function firstJob(p, { squash = false } = {}) {
  const ws = await open(p.project);
  writeSpec(ws.path, 'first-job', { title: 'First job', at: '2026-02-01T00:00:00Z' });
  write(ws.path, 'first.txt', 'first\n');
  commit(ws.path, 'first job commit');
  const d = await draftOf(p.project, ws);
  assert.equal(d.title, 'First job');
  assert.match(d.body, /First job problem\.[\s\S]*First job goal\.[\s\S]*\.frame\/specs\/first-job\//);
  git(['push', '-q', 'origin', ws.branch], ws.path);
  mergeOnRemote(p, ws.branch, { squash });
  return ws;
}

const TASK = { id: 'task-2', title: 'Second task', description: 'What the second job is.', status: 'in_progress' };

for (const pulled of [false, true]) {
  test(`two jobs: after the first is merged and archived, the second form is its own (main ${pulled ? 'pulled' : 'not pulled'})`, async () => {
    const p = makeProject({ tasks: [TASK] });
    const first = await firstJob(p);
    await archive(p.project, first);
    if (pulled) git(['pull', '-q', '--ff-only'], p.project);

    const second = await open(p.project);
    assert.ok(fs.existsSync(path.join(second.path, '.frame/specs/first-job/spec.md')), 'the base brought the first spec along');
    write(second.path, 'second.txt', 'a\n');
    commit(second.path, 'second job: start');
    write(second.path, 'second.txt', 'b\n');
    commit(second.path, 'second job: finish');
    let d = await draftOf(p.project, second);
    assert.equal(d.title, 'second job: start');
    assert.equal(d.body, '- second job: start\n- second job: finish');

    const third = await open(p.project, { task: TASK.id });
    write(third.path, 'third.txt', 'c\n');
    commit(third.path, 'third commit');
    d = await draftOf(p.project, third);
    assert.equal(d.title, 'Second task');
    assert.match(d.body, /What the second job is\./);
    assert.doesNotMatch(d.body, /first/i);

    writeSpec(third.path, 'own-spec', { title: 'Own spec', at: '2026-01-15T00:00:00Z' }); // older than the first job's
    assert.equal((await draftOf(p.project, third)).title, 'Own spec', 'uncommitted, its own spec still wins over the task');
  });
}

test('Frame rewriting a base spec\'s status.json does not make it this workspace\'s', async () => {
  const p = makeProject({
    tasks: [{ id: 't1', title: 'x', status: 'completed', source: 'spec:old:T01' }],
    seed: (d) => writeSpec(d, 'old', { title: 'Old', phase: 'implementing', taskIds: ['t1'] })
  });
  const ws = await open(p.project);
  specManager.listSpecs(p.project); // reconciles phases in every checkout
  assert.match(git(['status', '--porcelain'], ws.path), /specs\/old\/status\.json/, 'Frame changed it');
  write(ws.path, 'a.txt', 'a\n');
  commit(ws.path, 'the real work');
  assert.equal((await draftOf(p.project, ws)).title, 'the real work');
});

test('a base spec this branch changes fills the form, also while another workspace holds the same slug', async () => {
  const p = makeProject({ seed: (d) => { writeSpec(d, 'shared', { title: 'Shared' }); writeSpec(d, 'other', { title: 'Other', at: '2026-05-01T00:00:00Z' }); } });
  const idle = await open(p.project); // listed first, so it claims every slug in the project's list
  const ws = await open(p.project);
  write(ws.path, '.frame/specs/shared/outcome.md', '## T01 — Did it\n\ntext\n');
  const d = await draftOf(p.project, ws);
  assert.equal(d.title, 'Shared');
  assert.match(d.body, /- T01 — Did it/);
  assert.equal((await draftOf(p.project, idle)).title, idle.branch);
});

test('several specs changed on one branch: the most recently updated one', async () => {
  const p = makeProject();
  const ws = await open(p.project);
  writeSpec(ws.path, 'a-newer', { title: 'Newer', at: '2026-04-02T00:00:00Z' });
  writeSpec(ws.path, 'b-older', { title: 'Older', at: '2026-04-01T00:00:00Z' });
  commit(ws.path, 'both');
  assert.equal((await draftOf(p.project, ws)).title, 'Newer');
});

test('a base updated since, and merged in, stays the base\'s: committed or in the middle of a conflict', async () => {
  const p = makeProject();
  const ws = await open(p.project);
  write(ws.path, 'first.txt', 'mine\n'); // conflicts with the first job's
  commit(ws.path, 'my work');
  await firstJob(p);
  git(['fetch', '-q', 'origin'], p.project);
  assert.equal((await draftOf(p.project, ws)).title, 'my work');
  assert.throws(() => git(['merge', 'origin/main'], ws.path));
  assert.ok(fs.existsSync(path.join(ws.path, '.frame/specs/first-job/spec.md')));
  assert.equal((await draftOf(p.project, ws)).title, 'my work', 'mid-conflict');
  write(ws.path, 'first.txt', 'both\n');
  commit(ws.path, 'merge main');
  assert.doesNotMatch(JSON.stringify(await draftOf(p.project, ws)), /First job/);
});

test('opened from an existing branch: its own spec fills the form; a squash-merged parent\'s does not', async () => {
  const p = makeProject();
  git(['checkout', '-q', '-b', 'feat/own', 'origin/main'], p.project);
  writeSpec(p.project, 'feat-own', { title: 'Feature own' });
  commit(p.project, 'own spec');
  git(['checkout', '-q', 'main'], p.project);
  const own = await open(p.project, { from: 'branch', branch: 'feat/own', base: 'main' });
  assert.equal((await draftOf(p.project, own)).title, 'Feature own');

  const first = await firstJob(p, { squash: true });
  git(['branch', 'feat/stacked', first.branch], p.project);
  git(['fetch', '-q', 'origin'], p.project);
  await archive(p.project, first);
  const stacked = await open(p.project, { from: 'branch', branch: 'feat/stacked', base: 'main' });
  write(stacked.path, 'stacked.txt', 's\n');
  commit(stacked.path, 'stacked work');
  assert.notEqual((await draftOf(p.project, stacked)).title, 'First job');
});

test('local sharing mode: a spec written in the workspace fills the form; main\'s copies brought along do not', async () => {
  const p = makeProject({ sharing: 'local' });
  writeSpec(p.project, 'old', { title: 'Old', at: '2026-06-01T00:00:00Z' });
  const ws = await open(p.project);
  write(ws.path, 'a.txt', 'a\n');
  commit(ws.path, 'local work');
  assert.equal((await draftOf(p.project, ws)).title, 'local work');
  fs.cpSync(path.join(p.project, '.frame/specs/old'), path.join(ws.path, '.frame/specs/old'), { recursive: true });
  assert.equal((await draftOf(p.project, ws)).title, 'local work', 'an unchanged copy of main\'s spec');
  writeSpec(ws.path, 'mine', { title: 'Mine' });
  assert.equal(git(['status', '--porcelain'], ws.path), '', 'git ignores the spec in this mode');
  assert.equal((await draftOf(p.project, ws)).title, 'Mine');
});

test('queue worktrees: a task\'s is filled from the task, a spec\'s from the queued spec', async () => {
  const p = makeProject({ tasks: [TASK], seed: (d) => { writeSpec(d, 'old', { title: 'Old' }); writeSpec(d, 'queued', { title: 'Queued' }); } });
  const add = async (key) => {
    const r = await gitBranches.createQueueWorktree(p.project, { key, startPoint: 'origin/main' });
    assert.equal(r.error || null, null, r.error);
    return { id: `queue:${key}`, name: r.branch, path: r.path, branch: r.branch, base: 'main', queue: true };
  };
  const t = { ...(await add('t')), kind: 'task', ref: TASK.id, title: TASK.title };
  const s = { ...(await add('s')), kind: 'spec', ref: 'queued', title: 'Queued' };
  gitState.setQueueTargetsProvider((projectPath) => (projectPath === p.project ? [t, s] : []));
  write(t.path, 'a.txt', 'a\n');
  commit(t.path, 'queued task work');
  write(s.path, '.frame/specs/queued/outcome.md', '## T01 — Queued step\n');
  writeSpec(s.path, 'follow-up', { title: 'Follow-up', at: '2027-01-01T00:00:00Z' });
  commit(s.path, 'queued spec work');
  assert.equal((await draftOf(p.project, t)).title, 'Second task');
  assert.equal((await draftOf(p.project, s)).title, 'Queued', 'the queued spec, not a newer one written along the way');
});

test('a server workspace: pr.draft on Frame Server follows the same rule', async () => {
  const methods = {};
  const panels = require('../src/server/panels').setup({
    shim: { fakeWindow: { isDestroyed: () => false, on() {}, webContents: { send() {} } }, onSend() {} },
    registerMethods: (m) => Object.assign(methods, m),
    broadcast() {}
  });
  try {
    const p = makeProject();
    const first = await firstJob(p);
    await archive(p.project, first);
    const second = await open(p.project);
    write(second.path, 'b.txt', 'b\n');
    commit(second.path, 'server job two');
    const d = await methods['pr.draft']({ projectPath: p.project, id: second.id });
    assert.equal(d.error, null, d.error);
    assert.equal(d.title, 'server job two');
    assert.equal(d.body, '');
  } finally {
    panels.stop();
  }
});
