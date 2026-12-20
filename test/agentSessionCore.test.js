/**
 * agentSessionCore — the pure core of agent sessions (agent-chat-sessions T02).
 *
 * Pinned: what a host may start (tools, policy, folder, prompt), the store's
 * records and their pruning, settling sessions a crash left running, the
 * status an event leads to, the event log's reading, and the sentences a
 * host can show.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/shared/agentSessionCore');
const H = require('../src/shared/claudeHeadless');

const ID = '65dd2782-34f5-4d2e-8a1c-dc3c39ba5439';
const ID2 = '0b9f8a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const LOOKUP = { name: 'lookup', description: 'Look up an answer.', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } };

function record(over = {}) {
  return {
    host: 'shape', tool: 'claude', folder: '/tmp/demo-project',
    createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
    status: 'idle', tools: [LOOKUP], policy: { allow: [], deny: [], mode: 'default' }, instructions: '', lastError: null, ...over,
  };
}

test('validateStart: a host, an absolute folder, a prompt, tools and a policy', () => {
  const ok = C.validateStart({ host: 'shape', folder: '/tmp/demo-project', prompt: 'Shape brief #2.', tools: [LOOKUP], policy: { allow: ['Bash(git *)'] } });
  assert.deepEqual(ok, { ok: true, start: { host: 'shape', folder: '/tmp/demo-project', prompt: 'Shape brief #2.', tools: [LOOKUP], policy: { allow: ['Bash(git *)'], deny: [], mode: 'default' }, instructions: '' } });
  assert.equal(C.validateStart({ host: 'x', folder: '/a', prompt: 'p', instructions: '# Role' }).start.instructions, '# Role');
  assert.deepEqual(C.validateStart({ host: 'x', folder: '/a', prompt: 'p' }).start.policy, { allow: [], deny: [], mode: 'default' }, 'no policy: read plus ask');
  for (const [req, field] of [
    [{ folder: '/a', prompt: 'p' }, 'host'],
    [{ host: 'x', folder: 'relative/dir', prompt: 'p' }, 'folder'],
    [{ host: 'x', folder: '/a', prompt: '   ' }, 'prompt'],
    [{ host: 'x', folder: '/a', prompt: 'p', tools: 'lookup' }, 'tools'],
    [{ host: 'x', folder: '/a', prompt: 'p', policy: { allow: 'Edit' } }, 'policy'],
    [{ host: 'x', folder: '/a', prompt: 'p', instructions: 7 }, 'instructions'],
    [{ host: 'x', folder: '/a', prompt: 'p', instructions: 'x'.repeat(C.MAX_INSTRUCTIONS + 1) }, 'instructions'],
  ]) {
    const r = C.validateStart(req);
    assert.equal(r.ok, false, field);
    assert.equal(r.reason, 'badRequest');
    assert.equal(r.field, field);
    assert.match(r.message, new RegExp(field));
  }
});

test('host tools: MCP-safe names, never the relay\'s own, a description and an object schema', () => {
  assert.equal(C.RESERVED_TOOL_NAMES.includes(H.PERMISSION_TOOL), true, 'the reserved name is the adapter\'s permission tool');
  const bad = [
    { ...LOOKUP, name: 'permission_prompt' },
    { ...LOOKUP, name: 'Lookup' },
    { ...LOOKUP, name: 'look-up' },
    { ...LOOKUP, name: 'x'.repeat(42) },
    { ...LOOKUP, description: ' ' },
    { ...LOOKUP, inputSchema: { type: 'string' } },
    { ...LOOKUP, inputSchema: [] },
  ];
  for (const tool of bad) {
    const r = C.validateHostTools([tool]);
    assert.equal(r.ok, false, JSON.stringify(tool));
    assert.equal(r.index, 0);
  }
  const dup = C.validateHostTools([LOOKUP, LOOKUP]);
  assert.equal(dup.ok, false);
  assert.equal(dup.index, 1, 'the second of two same-named tools is the bad one');
  assert.deepEqual(C.validateHostTools(undefined), { ok: true, tools: [] });
});

test('policy rules: trimmed strings in Claude Code syntax, never a flag or a line break', () => {
  assert.deepEqual(C.normalizePolicy({ allow: [' Edit '], deny: ['WebFetch'] }), { ok: true, policy: { allow: ['Edit'], deny: ['WebFetch'], mode: 'default' } });
  assert.equal(C.normalizePolicy({ mode: 'auto' }).policy.mode, 'auto');
  for (const mode of ['bypassPermissions', 'dontAsk', '', null]) assert.equal(C.normalizePolicy({ mode }).field, 'policy', `${mode} is not a mode a host may ask for`);
  for (const p of [[], 'Edit', { allow: ['--dangerously-skip-permissions'] }, { deny: ['Bash\nEdit'] }, { allow: [''] }, { allow: [3] }]) {
    assert.equal(C.normalizePolicy(p).ok, false, JSON.stringify(p));
  }
});

test('a refresh on resume replaces the tools or the policy it names, and nothing else', () => {
  assert.deepEqual(C.validateRefresh(undefined), { ok: true, patch: {} });
  assert.deepEqual(C.validateRefresh({ tools: [LOOKUP] }), { ok: true, patch: { tools: [LOOKUP] } });
  assert.deepEqual(C.validateRefresh({ policy: { deny: ['Write'] }, instructions: 'ignored' }), { ok: true, patch: { policy: { allow: [], deny: ['Write'], mode: 'default' } } });
  assert.equal(C.validateRefresh({ tools: 'lookup' }).field, 'tools');
  assert.equal(C.validateRefresh({ policy: { allow: 'Edit' } }).field, 'policy');
});

test('a message: its origin is on the event, its preface only goes to the agent', () => {
  assert.deepEqual(C.userMessage('hi'), { event: { type: 'user', text: 'hi' }, sent: 'hi' });
  assert.deepEqual(C.userMessage('[Frame] done', { origin: 'note' }).event, { type: 'user', text: '[Frame] done', origin: 'note' });
  assert.deepEqual(C.userMessage('hi', { preface: ' new role \n' }), { event: { type: 'user', text: 'hi' }, sent: 'new role\n\nhi' });
  for (const origin of ['user', 'Not A Word', 5, '']) assert.equal('origin' in C.userMessage('hi', { origin }).event, false, String(origin));
});

test('a host event carries a name and an object', () => {
  assert.deepEqual(C.hostEvent('decision', { id: 'ap-1' }), { type: 'host', name: 'decision', data: { id: 'ap-1' } });
  assert.deepEqual(C.hostEvent('opened', null), { type: 'host', name: 'opened', data: {} });
  assert.equal(C.hostEvent('has spaces', {}), null);
  assert.equal(C.nextStatus('working', C.hostEvent('decision', {})), 'working', 'it never moves the status');
});

test('the store: add, get, update; a bad id or record changes nothing', () => {
  let s = C.addSession(C.emptyStore(), ID, record());
  assert.deepEqual(C.getSession(s, ID), record());
  const { instructions, ...older } = record();
  assert.deepEqual(C.getSession(C.addSession(C.emptyStore(), ID, older), ID), record(), 'a record from before instructions still reads');
  s = C.updateSession(s, ID, { status: 'working', updatedAt: '2026-12-02T10:00:00.000Z' });
  assert.equal(C.getSession(s, ID).status, 'working');
  assert.deepEqual(C.updateSession(s, ID, { status: 'lost' }), s, 'an unknown status is refused');
  assert.deepEqual(C.updateSession(s, ID2, { status: 'idle' }), s, 'an unknown id is ignored');
  assert.deepEqual(C.addSession(s, 'not-an-id', record()), s);
  assert.deepEqual(C.addSession(s, ID2, { ...record(), tool: 'codex' }), s, 'only adapters Frame has');
  assert.equal(C.getSession(s, '../etc'), null);
  const err = C.getSession(C.addSession(C.emptyStore(), ID, record({ lastError: { reason: 'exited' } })), ID);
  assert.match(err.lastError.message, /stopped unexpectedly/, 'a stored error without its sentence gets one');
});

test('pruning drops sessions idle for 90 days and anything malformed', () => {
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const store = {
    version: 1,
    sessions: {
      [ID]: record({ updatedAt: '2026-12-01T00:00:00.000Z' }),
      [ID2]: record({ updatedAt: '2026-08-01T00:00:00.000Z' }),
      'bad-id': record(),
      'a1b2c3d4-0000-4000-8000-000000000000': { host: 'shape' },
    },
  };
  assert.deepEqual(Object.keys(C.pruneSessions(store, now).sessions), [ID]);
  assert.deepEqual(C.pruneSessions(null, now), C.emptyStore());
  assert.deepEqual(C.pruneSessions('garbage', now), C.emptyStore());
});

test('settling on load: what a crash left working or idle is stopped, and named', () => {
  const store = { version: 1, sessions: { [ID]: record({ status: 'working' }), [ID2]: record({ status: 'stopped' }) } };
  const { store: out, settled } = C.settleOnLoad(store);
  assert.deepEqual(settled, [ID]);
  assert.equal(out.sessions[ID].status, 'stopped');
  assert.equal(out.sessions[ID].updatedAt, record().updatedAt, 'settling is not activity: pruning age is kept');
  assert.equal(out.sessions[ID2].status, 'stopped');
});

test('status: a message starts a turn, its end or a resume makes the session idle, a stop stops it', () => {
  assert.equal(C.nextStatus('idle', { type: 'user' }), 'working');
  assert.equal(C.nextStatus('working', { type: 'text' }), 'working');
  assert.equal(C.nextStatus('working', { type: 'permission' }), 'working');
  assert.equal(C.nextStatus('working', { type: 'turn_end' }), 'idle');
  assert.equal(C.nextStatus('stopped', { type: 'resumed' }), 'idle');
  assert.equal(C.nextStatus('working', { type: 'stopped' }), 'stopped');
  assert.equal(C.nextStatus('idle', { type: 'unknown' }), 'idle');
});

test('the event log reads back in order and survives a torn last line', () => {
  const text = [
    JSON.stringify({ seq: 1, type: 'user', text: 'hi' }),
    JSON.stringify({ seq: 2, type: 'text', text: 'hello' }),
    '[1,2]',
    '{"seq":3,"type":"turn_',
  ].join('\n');
  assert.deepEqual(C.parseEventLog(text).map((e) => e.seq), [1, 2]);
  assert.deepEqual(C.parseEventLog(''), []);
});

test('reasons read as sentences a host can show', () => {
  assert.match(C.messageFor('notInstalled'), /not installed/);
  assert.match(C.messageFor('signedOut'), /sign in there/);
  assert.doesNotMatch(C.messageFor('signedOut'), /\/login|Frame will sign/, 'Frame offers no sign-in of its own');
  assert.equal(C.messageFor('exited', 143), 'Claude Code stopped unexpectedly (exit 143). Resume the session to continue.');
  assert.equal(C.messageFor('cliError', 'API Error: overloaded'), 'API Error: overloaded');
  assert.equal(C.messageFor('badRequest', 'folder'), 'The session could not start: folder is not valid.');
  assert.deepEqual(C.failure('busy'), { ok: false, reason: 'busy', message: C.REASON_MESSAGES.busy });
  assert.equal(C.publicSession(ID, record()).sessionId, ID);
  assert.equal(C.publicSession(ID, null), null);
});
