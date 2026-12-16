/**
 * The development Electron bundle is named "Frame" for the macOS menu bar,
 * and no outcome of that may stop an install or a start.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'name-dev-electron.js');
const { renamePlist, nameDevElectron } = require(SCRIPT);

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleExecutable</key>
	<string>Electron</string>
	<key>CFBundleIdentifier</key>
	<string>com.github.Electron</string>
	<key>CFBundleName</key>
	<string>Electron</string>
</dict>
</plist>
`;

const RENAMED = PLIST
  .replace('<key>CFBundleDisplayName</key>\n\t<string>Electron<', '<key>CFBundleDisplayName</key>\n\t<string>Frame<')
  .replace('<key>CFBundleName</key>\n\t<string>Electron<', '<key>CFBundleName</key>\n\t<string>Frame<');

/** A bundle holding only an Info.plist, removed after the test. */
function makeBundle(t, bundle) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-dev-electron-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = bundle ? path.join(dir, bundle) : path.join(dir, 'Electron.app');
  const contents = path.join(app, 'Contents');
  fs.mkdirSync(contents, { recursive: true });
  const plist = path.join(contents, 'Info.plist');
  fs.writeFileSync(plist, PLIST);
  return { dir, app, contents, plist, read: () => fs.readFileSync(plist, 'utf8') };
}

/** A signer whose verify() answers come from a list, recording sign() calls. */
function fakeSigner(answers, signs = true) {
  const signed = [];
  return { signed, verify: () => answers.shift(), sign: (b) => { signed.push(b); return signs; } };
}

const noSigner = {
  verify: () => assert.fail('codesign must not run'),
  sign: () => assert.fail('codesign must not run')
};

test('only the two name keys change, not the identifier or executable', () => {
  assert.notEqual(RENAMED, PLIST);
  assert.equal(renamePlist(PLIST), RENAMED);
  assert.equal(renamePlist(RENAMED), RENAMED);
});

test('a bundle whose signature does not cover Info.plist is renamed without signing', (t) => {
  const b = makeBundle(t);
  const signer = fakeSigner([false]);
  assert.equal(nameDevElectron({ bundle: b.app, platform: 'darwin', signer }), 'renamed');
  assert.equal(b.read(), RENAMED);
  assert.deepEqual(signer.signed, []);
  assert.deepEqual(fs.readdirSync(b.contents), ['Info.plist']);
});

test('a second run writes nothing and does not call codesign', (t) => {
  const b = makeBundle(t);
  fs.writeFileSync(b.plist, RENAMED);
  const { ino, mtimeMs } = fs.statSync(b.plist);
  assert.equal(nameDevElectron({ bundle: b.app, platform: 'darwin', signer: noSigner }), 'unchanged');
  const now = fs.statSync(b.plist);
  assert.deepEqual([now.ino, now.mtimeMs], [ino, mtimeMs]);
});

test('a signature broken by the edit is replaced by a local one', (t) => {
  const b = makeBundle(t);
  const signer = fakeSigner([true, false, true]);
  assert.equal(nameDevElectron({ bundle: b.app, platform: 'darwin', signer }), 'resigned');
  assert.equal(b.read(), RENAMED);
  assert.deepEqual(signer.signed, [b.app]);
});

test('the original Info.plist comes back when re-signing fails', (t) => {
  const b = makeBundle(t);
  const signer = fakeSigner([true, false], false);
  assert.equal(nameDevElectron({ bundle: b.app, platform: 'darwin', signer }), 'restored');
  assert.equal(b.read(), PLIST);
});

test('Linux and Windows are left alone', (t) => {
  const b = makeBundle(t);
  for (const platform of ['linux', 'win32']) {
    assert.equal(nameDevElectron({ bundle: b.app, platform, signer: noSigner }), 'skipped');
  }
  assert.equal(b.read(), PLIST);
});

test('a missing Electron.app is not an error', (t) => {
  const b = makeBundle(t);
  const bundle = path.join(b.dir, 'Absent.app');
  assert.equal(nameDevElectron({ bundle, platform: 'darwin', signer: noSigner }), 'missing');
});

/** Run a copy of the script as npm does, in a checkout of its own. */
function runInCheckout(b) {
  const scripts = path.join(b.dir, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  const script = path.join(scripts, 'name-dev-electron.js');
  fs.copyFileSync(SCRIPT, script);
  return spawnSync(process.execPath, [script], { encoding: 'utf8' });
}

test('the command exits 0 when there is no Electron.app', (t) => {
  const b = makeBundle(t);
  const run = runInCheckout(b);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
});

test('the command exits 0 and changes nothing when the bundle is read-only', {
  skip: process.platform !== 'darwin' || process.getuid() === 0
}, (t) => {
  const b = makeBundle(t, 'node_modules/electron/dist/Electron.app');
  fs.chmodSync(b.contents, 0o555);
  try {
    const run = runInCheckout(b);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /could not rename the development app/);
    assert.equal(b.read(), PLIST);
  } finally {
    fs.chmodSync(b.contents, 0o755);
  }
});

test('install, start and dev all run it', () => {
  const { scripts } = require('../package.json');
  for (const name of ['postinstall', 'prestart', 'predev']) {
    assert.match(scripts[name], /node scripts\/name-dev-electron\.js$/, name);
  }
});
