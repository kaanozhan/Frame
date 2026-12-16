#!/usr/bin/env node
/**
 * postinstall / prestart / predev: name the development Electron bundle "Frame".
 *
 * macOS takes the bold application name in the menu bar from the running
 * bundle's Info.plist, not from app.setName() or the menu template, so a
 * source checkout shows "Electron". This sets CFBundleName and
 * CFBundleDisplayName in node_modules/electron. The bundle identifier, the
 * Electron.app folder and its executable keep their names.
 *
 * The stock Electron binary carries a linker signature that does not cover
 * Info.plist, so the edit leaves it as it was and nothing is re-signed. If a
 * bundle did verify before the edit and no longer does, it gets a local ad-hoc
 * signature; if that fails, the original Info.plist is put back.
 *
 * Does nothing on Linux and Windows, or when the name is already set, and
 * always exits 0: a wrong name must never stop an install or a start.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const APP_NAME = 'Frame';
const NAME_KEYS = ['CFBundleName', 'CFBundleDisplayName'];
const DEV_BUNDLE = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'Electron.app');

/** The XML plist text with both name keys set; unchanged text if a key is absent. */
function renamePlist(xml, name = APP_NAME) {
  return NAME_KEYS.reduce(
    (text, key) => text.replace(
      new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`),
      (_, open, close) => open + name + close
    ),
    xml
  );
}

/** Replace a file in one step, so a starting app never reads half of it. */
function replaceFile(file, content, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode });
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

const codesign = {
  verify: (bundle) => spawnSync('/usr/bin/codesign', ['--verify', bundle]).status === 0,
  sign: (bundle) => spawnSync('/usr/bin/codesign', [
    '--force', '--sign', '-', '--preserve-metadata=entitlements,flags', bundle
  ]).status === 0
};

/** @returns {'skipped'|'missing'|'unchanged'|'renamed'|'resigned'|'restored'} */
function nameDevElectron({ bundle = DEV_BUNDLE, platform = process.platform, signer = codesign } = {}) {
  if (platform !== 'darwin') return 'skipped';

  const plist = path.join(bundle, 'Contents', 'Info.plist');
  if (!fs.existsSync(plist)) return 'missing';

  const before = fs.readFileSync(plist, 'utf8');
  const after = renamePlist(before);
  if (after === before) return 'unchanged';

  const { mode } = fs.statSync(plist);
  const wasValid = signer.verify(bundle);
  replaceFile(plist, after, mode);
  if (!wasValid || signer.verify(bundle)) return 'renamed';
  if (signer.sign(bundle) && signer.verify(bundle)) return 'resigned';

  replaceFile(plist, before, mode);
  return 'restored';
}

if (require.main === module) {
  try {
    const result = nameDevElectron();
    if (result === 'restored') {
      console.warn('name-dev-electron: could not re-sign Electron.app; its name stays "Electron"');
    }
  } catch (err) {
    console.warn(`name-dev-electron: could not rename the development app: ${err.message}`);
  }
}

module.exports = { APP_NAME, DEV_BUNDLE, renamePlist, nameDevElectron };
