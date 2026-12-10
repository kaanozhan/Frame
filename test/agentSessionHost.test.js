/**
 * agentSessionHost — agent sessions without a terminal, end to end
 * (agent-chat-sessions T04–T06).
 *
 * The host runs against test/fixtures/fake-claude.js, a scripted stand-in
 * for `claude` that speaks the captured headless protocol and calls the real
 * relay (session-mcp.js) from its --mcp-config, as the CLI does. Every test
 * gets its own folders under the system temp dir and closes its host.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAgentSessionHost, TOOL_WAIT_MS } = require('../src/main/agentSessionHost');
const core = require('../src/shared/agentSessionCore');

const FAKE = path.join(__dirname, 'fixtures/fake-claude.js');

function setup({ env = {}, command } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fas-'));
  const baseDir = path.join(root, 'base');
  const folder = path.join(root, 'project');
  const fakeDir = path.join(root, 'fake');
  fs.mkdirSync(folder);
  fs.mkdirSync(fakeDir);
  const logs = [];
  const logger = { info: (s, m) => logs.push(m), warn: (s, m) => logs.push(m), error: (s, m) => logs.push(m) };
  const make = () => createAgentSessionHost({
    baseDir,
    nodePath: process.execPath,
    command: command || { file: process.execPath, args: [FAKE] },
    env: () => ({ ...process.env, FAKE_CLAUDE_DIR: fakeDir, ...env }),
    logger,
  });
  const host = make();
  const cleanup = (...hosts) => {
    for (const h of [host, ...hosts]) h.close();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { host, make, root, baseDir, folder, fakeDir, logs, cleanup };
}

function collect(host, hostName = 'shape') {
  const events = [];
  host.subscribe(hostName, (e) => events.push(e));
  return events;
}

async function waitFor(pred, what, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = pred();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const turnEnds = (events) => events.filter((e) => e.type === 'turn_end').length;
const texts = (events) => events.filter((e) => e.type === 'text').map((e) => e.text);
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// ─── start, stream, send (T04) ─────────────────────────────

test('a started session runs the CLI in the folder, with no terminal, and streams its turn as events', async () => {
  const t = setup();
  try {
    const events = collect(t.host);
    const r = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'hello' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(core.isSessionId(r.sessionId));
    await waitFor(() => turnEnds(events) === 1, 'the first turn');
    assert.deepEqual(events.map((e) => e.type), ['user', 'started', 'text', 'turn_end']);
    assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4]);
    assert.ok(events.every((e) => e.sessionId === r.sessionId && !Number.isNaN(Date.parse(e.at))));
    assert.equal(events[0].text, 'hello');
    assert.equal(events[1].model, 'fake-model');
    assert.equal(events[2].text, 'echo: hello');
    assert.equal(events[3].ok, true);
    assert.equal(t.host.get(r.sessionId).status, 'idle');
    assert.equal(t.host.get(r.sessionId).running, true);

    const argv = readJson(path.join(t.fakeDir, `${r.sessionId}.argv.json`))[0];
    assert.equal(argv[argv.indexOf('--session-id') + 1], r.sessionId, 'Frame pins the CLI conversation to the session id');
    assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'default');
    const mcpConfig = argv[argv.indexOf('--mcp-config') + 1];
    assert.ok(mcpConfig.startsWith(t.baseDir), 'per-session files live under the base dir');
    assert.equal(fs.statSync(mcpConfig).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(t.folder), [], 'nothing is written into the project folder');
  } finally {
    t.cleanup();
  }
});

test('a message sent after a turn ends is the next turn of the same conversation; one sent mid-turn is busy', async () => {
  const t = setup();
  try {
    const events = collect(t.host);
    const { sessionId } = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'first' });
    await waitFor(() => turnEnds(events) === 1, 'the first turn');
    assert.deepEqual(t.host.send(sessionId, 'history'), { ok: true });
    await waitFor(() => turnEnds(events) === 2, 'the second turn');
    assert.equal(texts(events).at(-1), 'first', 'the CLI process remembers the first message');
    assert.equal(events.filter((e) => e.type === 'started').length, 1, 'one started per process, though the CLI inits every turn');

    assert.deepEqual(t.host.send(sessionId, 'hang'), { ok: true });
    assert.equal(t.host.get(sessionId).status, 'working');
    const busy = t.host.send(sessionId, 'too soon');
    assert.equal(busy.reason, 'busy');
    assert.equal(busy.message, core.REASON_MESSAGES.busy);
    assert.equal(t.host.send(sessionId, '  ').reason, 'badRequest');
    assert.equal(t.host.send('65dd2782-34f5-4d2e-8a1c-dc3c39ba5439', 'x').reason, 'unknownSession');
  } finally {
    t.cleanup();
  }
});

test('the event log redraws a session, and sessions list by host', async () => {
  const t = setup();
  try {
    const events = collect(t.host);
    const { sessionId } = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'hello' });
    await waitFor(() => turnEnds(events) === 1, 'the turn');
    assert.deepEqual(t.host.events(sessionId), events);
    assert.deepEqual(t.host.list('shape').map((s) => s.sessionId), [sessionId]);
    assert.deepEqual(t.host.list('discuss'), []);
    const s = t.host.get(sessionId);
    assert.equal(s.host, 'shape');
    assert.equal(s.folder, t.folder);
    assert.deepEqual(s.policy, { allow: [], deny: [] });
    assert.deepEqual(t.host.events('65dd2782-34f5-4d2e-8a1c-dc3c39ba5439'), []);
  } finally {
    t.cleanup();
  }
});

test('a missing claude fails the start with a sentence and leaves no session', async () => {
  const t = setup({ command: { file: path.join(os.tmpdir(), 'no-such-dir-frame', 'claude'), args: [] } });
  try {
    const r = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'hello' });
    assert.deepEqual(r, { ok: false, reason: 'notInstalled', message: core.REASON_MESSAGES.notInstalled });
    assert.deepEqual(t.host.list(), []);
  } finally {
    t.cleanup();
  }
});

test('a signed-out claude fails the start before anything runs, and Frame offers no sign-in', async () => {
  const t = setup({ env: { FAKE_CLAUDE_AUTH: 'out' } });
  try {
    const r = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'hello' });
    assert.equal(r.reason, 'signedOut');
    assert.match(r.message, /sign in there/);
    assert.deepEqual(fs.readdirSync(t.fakeDir), [], 'the session process never ran');
    assert.ok(t.logs.every((l) => !/someone@example\.com/.test(l)), 'the auth output is never logged');
  } finally {
    t.cleanup();
  }
});

test('an auth answer Frame cannot read lets the start through; a sign-out in the stream still ends it', async () => {
  const t = setup({ env: { FAKE_CLAUDE_AUTH: 'garbage', FAKE_CLAUDE_STREAM_AUTH: 'out' } });
  try {
    const events = collect(t.host);
    const r = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'hello' });
    assert.equal(r.ok, true);
    await waitFor(() => events.some((e) => e.type === 'stopped'), 'the process to end');
    const error = events.find((e) => e.type === 'error');
    assert.deepEqual([error.reason, error.message], ['signedOut', core.REASON_MESSAGES.signedOut]);
    assert.equal(events.find((e) => e.type === 'turn_end').ok, false);
    const s = t.host.get(r.sessionId);
    assert.equal(s.status, 'stopped');
    assert.equal(s.running, false);
    assert.equal(s.lastError.reason, 'signedOut');
  } finally {
    t.cleanup();
  }
});

test('a CLI line Frame does not know is logged once and never shown; the session keeps running', async () => {
  const t = setup();
  try {
    const events = collect(t.host);
    const { sessionId } = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'mystery' });
    await waitFor(() => turnEnds(events) === 1, 'the turn');
    assert.deepEqual(texts(events), ['still here']);
    assert.ok(events.every((e) => e.type !== 'unknown'));
    assert.ok(t.host.events(sessionId).every((e) => e.type !== 'unknown'), 'not in the log either');
    assert.equal(t.logs.filter((l) => /mystery_event\/x/.test(l)).length, 1, 'two such lines, one log line');
    assert.equal(t.host.get(sessionId).running, true);
  } finally {
    t.cleanup();
  }
});

test('what a host asks to start is checked first', async () => {
  const t = setup();
  try {
    assert.equal((await t.host.start({ host: 'shape', folder: 'relative', prompt: 'x' })).reason, 'badRequest');
    assert.equal((await t.host.start({ host: 'shape', folder: path.join(t.root, 'gone'), prompt: 'x' })).reason, 'folderMissing');
    const bad = await t.host.start({ host: 'shape', folder: t.folder, prompt: 'x', tools: [{ name: 'permission_prompt', description: 'd', inputSchema: { type: 'object' } }] });
    assert.deepEqual([bad.reason, bad.field, bad.index], ['badRequest', 'tools', 0]);
    assert.deepEqual(t.host.list(), []);
    assert.equal(TOOL_WAIT_MS, 86400000);
  } finally {
    t.cleanup();
  }
});
