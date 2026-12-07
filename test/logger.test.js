/**
 * Redaction tests: no secret shape may survive into a persisted log, and
 * normal developer content must pass through untouched.
 *
 * redact() moved to scripts/redact.js so the .frame/bin/ scripts can share
 * it, so the cases below exercise it at its own home; the re-export test
 * guards logger.js's unchanged public API, which promptLogger depends on.
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { redact } = require('../scripts/redact');

// ─── redact(): secrets are scrubbed ───────────────────────

const SECRETS = [
  ['OpenAI/Anthropic key', 'run with sk-ant-api03-AbCdEf0123456789 now', 'sk-ant-api03-AbCdEf0123456789'],
  ['GitHub classic token', 'git push https://ghp_AbCdEfGh0123456789IjKlMnOp@github.com', 'ghp_AbCdEfGh0123456789IjKlMnOp'],
  ['GitHub fine-grained PAT', 'auth github_pat_11ABCDEFG0123456789_abcdef', 'github_pat_11ABCDEFG0123456789_abcdef'],
  ['AWS access key', 'export AWS_KEY=AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'],
  ['Slack token', 'curl -H xoxb-123456789012-abcdefghij', 'xoxb-123456789012-abcdefghij'],
  ['JWT', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4', 'eyJhbGciOiJIUzI1NiJ9'],
  ['Bearer header', 'Authorization: Bearer abc123def456ghi789jkl', 'abc123def456ghi789jkl'],
  ['password=', 'mysql -u root password=hunter22secret', 'hunter22secret'],
  ['api_key:', 'config set api_key: 0123456789abcdef', '0123456789abcdef'],
  ['quoted secret', 'export CLIENT_SECRET="s3cr3tv4lue99"', 's3cr3tv4lue99'],
  ['prefixed key', 'DB_PASSWORD=hunter22secret npm start', 'hunter22secret'],
  ['prefixed token', 'export GITHUB_TOKEN=0123456789abcdef', '0123456789abcdef'],
  ['JSON key', '{"password": "hunter22secret", "user": "me"}', 'hunter22secret'],
  ['compact JSON key', '{"api_key":"0123456789abcdef"}', '0123456789abcdef']
];

for (const [name, input, secret] of SECRETS) {
  test(`redact scrubs ${name}`, () => {
    const out = redact(input);
    assert.ok(!out.includes(secret), `secret leaked: ${out}`);
    assert.ok(out.includes('[REDACTED]'), `nothing redacted: ${out}`);
  });
}

// ─── redact(): normal content passes through ──────────────

const CLEAN = [
  'git commit -m "fix(tasks): reorder kanban columns"',
  'npm run build && electron .',
  'Error loading tasks: SyntaxError: Unexpected end of JSON input',
  'watcher error on /Users/x/project: ENOENT',
  'git checkout -b frame/my-spec/work 504838a',
  '{"max_tokens": 4096, "author": "me"}'
];

for (const line of CLEAN) {
  test(`redact leaves clean content: "${line.slice(0, 40)}…"`, () => {
    assert.equal(redact(line), line);
  });
}

// ─── logger.js still re-exports the same function ─────────

test('logger re-exports redact from its new home', () => {
  const logger = require('../src/main/logger');
  assert.equal(logger.redact, redact, 'logger.redact must be the shared implementation');
  assert.deepEqual(
    Object.keys(logger).sort(),
    ['error', 'getLogPath', 'info', 'init', 'redact', 'warn'],
    'logger public API unchanged by the extraction'
  );
});

// ─── promptLogger: redaction + size cap on the real module ─

let tmp;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frame-prompt-'));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function initPromptLogger() {
  delete require.cache[require.resolve('../src/main/promptLogger')];
  const promptLogger = require('../src/main/promptLogger');
  promptLogger.init({ getPath: (key) => (key === 'home' ? tmp : path.join(tmp, 'userData')) });
  fs.mkdirSync(path.join(tmp, 'userData'), { recursive: true });
  promptLogger.setProject(path.join(tmp, 'myproject'));
  return promptLogger;
}

test('promptLogger redacts secrets typed into the terminal', async () => {
  const promptLogger = initPromptLogger();
  promptLogger.logInput('export API_KEY=sk-ant-secret0123456789\r');
  await promptLogger.flush();
  const logged = fs.readFileSync(promptLogger.getLogFilePath(), 'utf8');
  assert.ok(!logged.includes('sk-ant-secret0123456789'), `secret persisted: ${logged}`);
  assert.ok(logged.includes('[REDACTED]'));
  assert.ok(logged.includes('export'), 'non-secret part of the line is kept');
});

test('promptLogger rotates the history file past 5MB to <name>.log.1', async () => {
  const promptLogger = initPromptLogger();
  const livePath = promptLogger.getLogFilePath();
  fs.writeFileSync(livePath, `[old] first-line\n${'y'.repeat(5 * 1024 * 1024)}\n`, 'utf8');
  promptLogger.logInput('newest-line\r');
  await promptLogger.flush();
  const archive = fs.readFileSync(`${livePath}.1`, 'utf8');
  assert.ok(archive.includes('newest-line'), 'oversized live file rotated with the newest entry');
  assert.ok(archive.includes('first-line'), 'rotation preserves prior history in the archive');
  assert.ok(!fs.existsSync(livePath) || fs.statSync(livePath).size === 0, 'live file reset by rotation');
  promptLogger.logInput('fresh-line\r');
  await promptLogger.flush();
  const fresh = fs.readFileSync(livePath, 'utf8');
  assert.ok(fresh.includes('fresh-line') && !fresh.includes('first-line'), 'appends land in a fresh live file');
});

test('promptLogger keeps terminal replies out of the prompt history', async () => {
  const promptLogger = initPromptLogger();
  // What a working agent TUI actually puts on stdin: cursor-position
  // replies, mouse motion, focus reports and an arrow key, wrapped around
  // the one thing the user typed.
  promptLogger.logInput('\x1b[?39;3R\x1b[?36;3Rgit ');
  promptLogger.logInput('\x1b[<35;41;2Mstatus\x1b[I\x1b[O\x1b[A\x1b]11;?\x07\r');
  await promptLogger.flush();
  const logged = fs.readFileSync(promptLogger.getLogFilePath(), 'utf8');
  const line = logged.trim().split('\n').pop();
  assert.ok(line.endsWith('] git status'), `prompt polluted by replies: ${JSON.stringify(line)}`);
});

test('promptLogger survives a terminal reply split across two chunks', async () => {
  const promptLogger = initPromptLogger();
  promptLogger.logInput('\x1b[?39;');   // sequence cut mid-flight
  promptLogger.logInput('3Rnpm test\r');
  await promptLogger.flush();
  const logged = fs.readFileSync(promptLogger.getLogFilePath(), 'utf8');
  assert.ok(logged.trim().endsWith('] npm test'), `split sequence leaked: ${logged}`);
});
