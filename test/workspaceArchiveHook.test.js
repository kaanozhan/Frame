/**
 * workspaceManager's archive hook (server-memory-and-test-load): Frame Server
 * closes an archived workspace's terminals through it. It runs once nothing
 * can stop the archive and before anything is removed — never on a dirty or
 * head-off answer — and a failing hook does not stop the archive. The real
 * projects part of Frame Server runs against a project received by bundle.
 */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'frame-archive-hook-')));
process.env.HOME = path.join(SANDBOX, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
process.env.FRAME_SERVER_PROJECTS = path.join(SANDBOX, 'projects');
process.env.FRAME_SERVER_HOME = path.join(SANDBOX, 'server-home');
process.env.GIT_CONFIG_NOSYSTEM = '1';
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

const shim = require('../src/server/electronShim');
const handle = shim.install({ home: path.join(SANDBOX, 'server-home'), version: '0.0.0' });
const methods = {};
require('../src/server/projects').setup({ shim: handle, registerMethods: (m) => Object.assign(methods, m), broadcast() {} });
const workspaceManager = require('../src/main/workspaceManager');

let projectPath = null;
async function project() {
  if (projectPath) return projectPath;
  const local = path.join(SANDBOX, 'local');
  git(['init', '-q', '-b', 'main', local]);
  fs.writeFileSync(path.join(local, 'a.txt'), 'one\n');
  git(['add', '.'], local); git(['commit', '-qm', 'first'], local);
  const tmp = path.join(SANDBOX, 'server-home', 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  const bundle = path.join(tmp, 'receive-1.bundle');
  git(['bundle', 'create', '-q', bundle, 'HEAD', '--branches', '--tags'], local);
  ({ projectPath } = await methods['projects.receive']({ bundlePath: bundle, originUrl: null, root: git(['rev-list', '--max-parents=0', 'HEAD'], local), name: 'app' }));
  return projectPath;
}

async function workspace() {
  const { workspace: ws, error } = await methods['workspaces.create']({ projectPath: await project(), from: 'new' });
  assert.equal(error || null, null);
  return ws;
}

let calls = [];
beforeEach(() => {
  calls = [];
  workspaceManager.setArchiveHook(async (info) => { calls.push(info); });
});

test('a clean archive calls the hook once, before the folder goes', async () => {
  const ws = await workspace();
  let folderThere = null;
  workspaceManager.setArchiveHook(async (info) => { calls.push(info); folderThere = fs.existsSync(ws.path); });
  const res = await methods['workspaces.archive']({ projectPath, id: ws.id });
  assert.equal(res.error, null, res.error);
  assert.deepEqual(calls, [{ projectPath, id: ws.id }]);
  assert.equal(folderThere, true, 'the hook ran while the folder was still there');
  assert.equal(fs.existsSync(ws.path), false);
});

test('a dirty answer does not call the hook; the user\'s choice then does', async () => {
  const ws = await workspace();
  fs.writeFileSync(path.join(ws.path, 'wip.txt'), 'not committed\n');
  const asked = await methods['workspaces.archive']({ projectPath, id: ws.id });
  assert.equal(asked.dirty, true);
  assert.deepEqual(calls, [], 'no terminal would be closed on a dirty answer');
  assert.equal(fs.existsSync(ws.path), true);
  const done = await methods['workspaces.archive']({ projectPath, id: ws.id, action: 'discard' });
  assert.equal(done.error, null, done.error);
  assert.equal(calls.length, 1);
});

test('a head-off answer does not call the hook; the rescue then does', async () => {
  const ws = await workspace();
  git(['checkout', '-q', '--detach'], ws.path);
  fs.writeFileSync(path.join(ws.path, 'loose.txt'), 'on no branch\n');
  git(['add', '.'], ws.path); git(['commit', '-qm', 'loose'], ws.path);
  const asked = await methods['workspaces.archive']({ projectPath, id: ws.id });
  assert.ok(asked.headOff && asked.headOff.unreachable > 0, JSON.stringify(asked));
  assert.deepEqual(calls, [], 'no terminal would be closed on a head-off answer');
  assert.equal(fs.existsSync(ws.path), true);
  const done = await methods['workspaces.archive']({ projectPath, id: ws.id, rescue: true });
  assert.equal(done.error, null, done.error);
  assert.equal(calls.length, 1);
});

test('a hook that throws does not stop the archive', async () => {
  const ws = await workspace();
  workspaceManager.setArchiveHook(async () => { throw new Error('could not close'); });
  const res = await methods['workspaces.archive']({ projectPath, id: ws.id });
  assert.equal(res.error, null, res.error);
  assert.equal(fs.existsSync(ws.path), false);
});

test('a folder that is already gone still calls the hook', async () => {
  const ws = await workspace();
  fs.rmSync(ws.path, { recursive: true, force: true });
  const res = await methods['workspaces.archive']({ projectPath, id: ws.id });
  assert.equal(res.error, null, res.error);
  assert.deepEqual(calls.map((c) => c.id), [ws.id]);
});

test('with no hook set, archive works as before', async () => {
  const ws = await workspace();
  workspaceManager.setArchiveHook(null);
  const res = await methods['workspaces.archive']({ projectPath, id: ws.id });
  assert.equal(res.error, null, res.error);
  assert.equal(fs.existsSync(ws.path), false);
  const listed = await methods['workspaces.list']({ projectPath });
  assert.ok(listed.archived.some((w) => w.id === ws.id));
});

test('an unknown or already archived workspace never calls the hook', async () => {
  const ws = await workspace();
  await methods['workspaces.archive']({ projectPath, id: ws.id });
  calls = [];
  const again = await methods['workspaces.archive']({ projectPath, id: ws.id });
  assert.match(again.error, /already archived/);
  const none = await methods['workspaces.archive']({ projectPath, id: 'nope' });
  assert.match(none.error, /No workspace/);
  assert.deepEqual(calls, []);
});

// ─── the server's own wiring (src/server/projects.js) ─────────

test('Frame Server wires the hook to its terminals: an archive closes them, a dirty answer does not', async () => {
  // setup() below replaces the hook this file's beforeEach set.
  const closed = [];
  const terminals = { closeWorkspace: async (...args) => { closed.push(args); return { closed: 1, killed: 0 }; } };
  require('../src/server/projects').setup({ shim: handle, registerMethods: (m) => Object.assign(methods, m), broadcast() {}, terminals });
  const ws = await workspace();
  fs.writeFileSync(path.join(ws.path, 'wip.txt'), 'not committed\n');
  assert.equal((await methods['workspaces.archive']({ projectPath, id: ws.id })).dirty, true);
  assert.deepEqual(closed, [], 'its terminals are still running');
  const done = await methods['workspaces.archive']({ projectPath, id: ws.id, action: 'discard' });
  assert.equal(done.error, null, done.error);
  assert.deepEqual(closed, [[projectPath, ws.id, 'its workspace was archived']]);
});
