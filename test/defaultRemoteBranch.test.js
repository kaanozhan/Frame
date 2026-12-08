/**
 * gitBranchesManager.defaultRemoteBranch — the base a new workspace starts
 * from, on real temp repos.
 *
 * Pinned: a clone follows origin/HEAD; a remote added by hand (no
 * origin/HEAD) follows the default the remote declares, even when origin/main
 * exists too; without a remote, local main wins over the checked-out feature
 * branch; a repo with neither falls back to its current branch.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { defaultRemoteBranch } = require('../src/main/gitBranchesManager');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function tmp(tag) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `defbranch-${tag}-`)));
}

/** A repo with one commit on `branch`, committer set. */
function repo(dir, branch = 'main') {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

test('a clone follows origin/HEAD', async () => {
  const base = tmp('clone');
  const origin = path.join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'develop', origin);
  const seed = repo(path.join(base, 'seed'), 'develop');
  git(seed, 'push', '-q', origin, 'develop');
  git(base, 'clone', '-q', origin, 'work');
  const res = await defaultRemoteBranch(path.join(base, 'work'));
  assert.deepEqual(res, { error: null, branch: 'develop', hasOrigin: true });
});

test('a remote added by hand follows the default it declares, not origin/main', async () => {
  const base = tmp('byhand');
  const origin = path.join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'develop', origin);
  const work = repo(path.join(base, 'work'), 'main');
  git(work, 'switch', '-qc', 'develop');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '-q', 'origin', 'main', 'develop');
  git(work, 'fetch', '-q', 'origin');
  // git ≥ 2.48 creates origin/HEAD on fetch (remote.origin.followRemoteHEAD);
  // older git, and every repo whose remote was added before that, has none.
  try { git(work, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD'); } catch (_) { /* never created */ }
  git(work, 'switch', '-qc', 'feature/x');
  assert.throws(() => git(work, 'symbolic-ref', 'refs/remotes/origin/HEAD'), 'no origin/HEAD for a remote added by hand');
  const res = await defaultRemoteBranch(work);
  assert.equal(res.branch, 'develop');
  assert.equal(res.hasOrigin, true);
});

test('without a remote, local main wins over the checked-out feature branch', async () => {
  const work = repo(path.join(tmp('noremote'), 'work'), 'main');
  git(work, 'switch', '-qc', 'feature/login');
  const res = await defaultRemoteBranch(work);
  assert.deepEqual(res, { error: null, branch: 'main', hasOrigin: false });
});

test('with no remote and no main or master, the current branch is the default', async () => {
  const work = repo(path.join(tmp('trunk'), 'work'), 'trunk');
  const res = await defaultRemoteBranch(work);
  assert.deepEqual(res, { error: null, branch: 'trunk', hasOrigin: false });
});
