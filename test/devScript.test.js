/**
 * `npm run dev` must open the app while the renderer watcher keeps running,
 * in whichever shell npm uses. cmd.exe reads `a & b` as "a, then b".
 *
 * The real `dev` and `watch` scripts run in a throwaway project whose esbuild
 * and electron are stand-ins: a watcher that stays up and an app that records
 * that it opened and quits.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const APP_EXIT_CODE = 3;

function write(dir, file, content, mode) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content, { mode });
}

/** A node_modules/.bin command, for sh and for cmd.exe. */
function bin(dir, name, args) {
  write(dir, `node_modules/.bin/${name}`, `#!/bin/sh\nexec node ${args}\n`, 0o755);
  write(dir, `node_modules/.bin/${name}.cmd`, `@node ${args}\r\n`);
}

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-dev-'));
  const { scripts } = require(path.join(ROOT, 'package.json'));
  write(dir, 'package.json', JSON.stringify({ main: 'app.js', scripts: { dev: scripts.dev, watch: scripts.watch } }));
  write(dir, 'app.js', `require('fs').writeFileSync('opened', ''); process.exitCode = ${APP_EXIT_CODE};\n`);
  if (fs.existsSync(path.join(ROOT, 'scripts', 'dev.js'))) {
    write(dir, 'scripts/dev.js', fs.readFileSync(path.join(ROOT, 'scripts', 'dev.js')));
  }

  // The watcher, as a command and as a module. It gives up after a minute so
  // that a failing run cannot leave it behind.
  write(dir, 'watcher.js', 'setTimeout(() => {}, 60000);\n');
  bin(dir, 'esbuild', 'watcher.js');
  write(dir, 'node_modules/esbuild/index.js', `
    let alive;
    exports.context = async () => ({
      watch: async () => { alive = setTimeout(() => {}, 60000); },
      dispose: async () => clearTimeout(alive)
    });
  `);

  // The app: `electron .` runs package.json's main, as `node .` does.
  bin(dir, 'electron', '.');
  write(dir, 'node_modules/electron/index.js', 'module.exports = process.execPath;\n');
  return dir;
}

function killTree(child) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']);
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

test('npm run dev opens the app beside the watcher and ends with it', async (t) => {
  const dir = makeProject();
  // stdin stays open, as in a terminal: esbuild's watch mode quits when it closes.
  const child = spawn('npm run dev', {
    cwd: dir, shell: true, detached: process.platform !== 'win32', stdio: ['pipe', 'ignore', 'ignore']
  });
  t.after(() => {
    killTree(child);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('still running'), 20000);
    child.on('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
  });

  assert.equal(fs.existsSync(path.join(dir, 'opened')), true, 'the app never opened');
  assert.equal(code, APP_EXIT_CODE);
});
