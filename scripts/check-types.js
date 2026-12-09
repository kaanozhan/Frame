#!/usr/bin/env node
/**
 * Type check ratchet — runs the TypeScript checker over the JavaScript
 * (jsconfig.json, checkJs) and compares the errors per file with
 * scripts/type-baseline.json.
 *
 * The code base started with errors the checker reports, so the check does
 * not ask for zero. It fails when a file has more errors than its baseline,
 * or when a file not in the baseline has any: new and changed code may not
 * add type errors. A file with fewer errors than its baseline only prints a
 * hint to lower it, so a fix never breaks the check.
 *
 * Usage:
 *   node scripts/check-types.js            # compare with the baseline, exit 1 on a rise
 *   node scripts/check-types.js --update   # rewrite the baseline from the current errors
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'type-baseline.json');

function runChecker() {
  const tsc = require.resolve('typescript/bin/tsc');
  const res = spawnSync(process.execPath, [tsc, '-p', 'jsconfig.json', '--pretty', 'false'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  if (res.error) throw res.error;
  // tsc exits 2 when it reports errors; anything else without output is a crash.
  if (res.status !== 0 && res.status !== 2) {
    process.stderr.write(res.stdout + res.stderr);
    process.exit(res.status || 1);
  }
  return res.stdout;
}

/** Groups tsc's "file(line,col): error TSxxxx: …" lines by file. */
function errorsByFile(output) {
  const byFile = new Map();
  for (const line of output.split('\n')) {
    const m = /^(.+?)\(\d+,\d+\): error TS\d+:/.exec(line);
    if (!m) continue;
    const file = m[1].split(path.sep).join('/');
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(line);
  }
  return byFile;
}

function readBaseline() {
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch (_) { return {}; }
}

function main() {
  const byFile = errorsByFile(runChecker());
  const counts = {};
  for (const file of [...byFile.keys()].sort()) counts[file] = byFile.get(file).length;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  if (process.argv.includes('--update')) {
    fs.writeFileSync(BASELINE, JSON.stringify(counts, null, 2) + '\n');
    console.log(`type-baseline.json: ${total} errors in ${Object.keys(counts).length} files`);
    return;
  }

  const baseline = readBaseline();
  const rises = [];
  const drops = [];
  for (const [file, n] of Object.entries(counts)) {
    const allowed = baseline[file] || 0;
    if (n > allowed) rises.push({ file, n, allowed });
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const n = counts[file] || 0;
    if (n < allowed) drops.push({ file, n, allowed });
  }

  for (const { file, n, allowed } of rises) {
    console.error(`\n${file}: ${n} type errors, baseline allows ${allowed}`);
    for (const line of byFile.get(file)) console.error(`  ${line}`);
  }
  if (drops.length) {
    console.log(`\n${drops.length} file(s) now have fewer type errors than the baseline. ` +
      'Run `node scripts/check-types.js --update` and commit scripts/type-baseline.json to lock that in.');
  }
  if (rises.length) {
    console.error(`\nType check failed: ${rises.length} file(s) gained type errors. ` +
      'Fix them; do not raise the baseline for new code.');
    process.exit(1);
  }
  console.log(`Type check passed: ${total} known errors, none new.`);
}

main();
