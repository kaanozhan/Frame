/**
 * chiefChatHost — the Chief as a conversation, end to end (chief-chat-screen T03).
 *
 * The real leadHost and the real agent session host, with stub terminals and
 * test/fixtures/fake-claude.js as the CLI. Every test has its own folders
 * under the system temp dir and closes its hosts.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAgentSessionHost } = require('../src/main/agentSessionHost');
const { createLeadHost } = require('../src/main/leadHost');
const { createChiefChatHost } = require('../src/main/chiefChatHost');

const FAKE = path.join(__dirname, 'fixtures/fake-claude.js');
const FAST = { pollMs: 10, notePollMs: 20, noteBatchMs: 40, pasteSettleMs: 1, nextSendMaxMs: 20 };

function setup({ env = {}, terms = {}, queueItems = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fcc-'));
  const P = path.join(root, 'project');
  const fakeDir = path.join(root, 'fake');
  for (const d of [P, fakeDir]) fs.mkdirSync(d);
  const writes = [];
  const extra = { role: '' };
  const open = [];
  const make = () => {
    const sessions = createAgentSessionHost({
      baseDir: path.join(root, 'sessions'), nodePath: process.execPath,
      command: { file: process.execPath, args: [FAKE] },
      env: () => ({ ...process.env, FAKE_CLAUDE_DIR: fakeDir, ...env })
    });
    let chats = null;
    const real = createLeadHost({
      machine: 'desktop', machineLabel: 'this Mac', homeDir: path.join(root, 'home'), timing: FAST,
      adapter: {
        listTerminals: () => Object.entries(terms).map(([id, t]) => ({ id, projectPath: P, workspace: 'main', cwd: P, name: t.name || null })),
        status: (id) => (terms[id] ? { status: terms[id].status, agent: terms[id].agent || null } : { status: 'ended', agent: null }),
        pasteMode: () => true, lastUserInputAt: () => null, readScreen: async () => '', transcriptFor: async () => null,
        write: (id, data) => writes.push([id, data]), orchestrationIds: () => [],
        onApprovalSettled: (chief, rec) => chats.approvalSettled(chief, rec),
        ...(queueItems ? { queue: { load: () => ({ items: queueItems, parallel: 2 }), change: () => ({}) } } : {})
      }
    });
    const lead = { ...real, instructions: (p, o) => real.instructions(p, o) + extra.role };
    const states = [];
    const events = [];
    chats = createChiefChatHost({
      machine: 'desktop', sessions, lead, storeFile: path.join(root, 'chief-chats.json'),
      emit: (name, p) => (name === 'event' ? events.push(p.event) : states.push(p.state))
    });
    const close = () => { chats.close(); sessions.close(); real.close(); };
    open.push(close);
    return { sessions, lead, chats, states, events, close };
  };
  const cleanup = () => {
    for (const close of open) try { close(); } catch (_) { /* closed */ }
    fs.rmSync(root, { recursive: true, force: true });
  };
  const history = (id) => JSON.parse(fs.readFileSync(path.join(fakeDir, `${id}.history.json`), 'utf8'));
  const launches = (id) => JSON.parse(fs.readFileSync(path.join(fakeDir, `${id}.argv.json`), 'utf8'));
  return { ...make(), make, root, P, terms, writes, extra, cleanup, history, launches };
}

async function until(pred, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const ends = (events) => events.filter((e) => e.type === 'turn_end').length;
const said = (events) => events.filter((e) => e.type === 'text').map((e) => e.text);
const decisions = (events) => events.filter((e) => e.type === 'host' && e.name === 'decision').map((e) => e.data);

test('nothing runs until the first message; it starts the Chief with its role, its tools and no file edits', async () => {
  const t = setup({ terms: { a: { status: 'ready', agent: 'claude', name: '1st Terminal' } } });
  try {
    const before = t.chats.open(t.P);
    assert.equal(before.state.status, 'none');
    assert.deepEqual([before.events, before.pending, before.mode, before.notes], [[], [], 'user-guided', true]);
    assert.deepEqual(t.sessions.list('chief'), []);

    assert.deepEqual(await t.chats.send(t.P, '  tool terminals_list {} '), { ok: true });
    await until(() => ends(t.events) === 1, 'the first turn');
    assert.match(said(t.events).at(-1), /"name":\s*"1st Terminal"/, 'it sees the project\'s terminals');
    const { state } = t.chats.open(t.P);
    assert.equal(state.status, 'idle');
    assert.ok(t.states.some((s) => s.status === 'starting') && t.states.some((s) => s.status === 'working'));
    const [argv] = t.launches(state.sessionId);
    assert.match(argv[argv.indexOf('--append-system-prompt') + 1], /^# Role: Chief[\s\S]*Chief screen/);
    const denied = argv.slice(argv.indexOf('--disallowedTools') + 1);
    for (const name of ['Write', 'Edit', 'NotebookEdit']) assert.ok(denied.includes(name), name);
    assert.ok(argv.includes('mcp__frame-session__terminal_send'));
    assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'auto', 'it looks things up without asking, as in a terminal');
    assert.deepEqual(t.lead.chiefsFor(t.P).map((c) => [c.chat, c.link]), [[true, 'connected']]);
  } finally { t.cleanup(); }
});

test('messages written while it works wait, can be taken back, and go out together when the turn ends', async () => {
  const t = setup({ terms: { a: { status: 'working', agent: 'claude' } } });
  try {
    assert.deepEqual(await t.chats.send(t.P, 'tool terminal_wait {"id":"a","seconds":60}'), { ok: true });
    await until(() => t.events.some((e) => e.type === 'tool_call'), 'the wait to begin');
    for (const text of ['one', 'two', 'three']) assert.deepEqual(await t.chats.send(t.P, text), { ok: true, held: true });
    const { held } = t.chats.state(t.P);
    assert.deepEqual(held.map((m) => m.text), ['one', 'two', 'three']);
    assert.deepEqual(t.chats.takeBack(t.P, held[1].id), { ok: true, text: 'two' });
    assert.equal(t.chats.takeBack(t.P, held[1].id).reason, 'sent');
    t.terms.a.status = 'ready';
    await until(() => ends(t.events) === 2, 'the next turn');
    assert.equal(t.history(t.chats.state(t.P).sessionId).at(-1), 'one\n\nthree');
    assert.deepEqual(t.chats.state(t.P).held, []);
  } finally { t.cleanup(); }
});

test('a card: the decision is done, stays in the conversation, and a rejection tells the Chief why', async () => {
  const t = setup({ terms: { a: { status: 'ready', agent: 'claude', name: '1st Terminal' } } });
  try {
    await t.chats.send(t.P, 'tool terminal_send {"id":"a","text":"deploy"}');
    const card = await until(() => t.chats.open(t.P).pending[0], 'the card');
    assert.deepEqual([card.action, card.payload.text, card.payload.name], ['terminal_send', 'deploy', '1st Terminal']);
    t.lead.decide(card.id, { decision: 'rejected', reason: 'after the review' });
    await until(() => ends(t.events) === 1, 'the turn');
    assert.match(said(t.events).at(-1), /They say: after the review/);
    const [d] = decisions(t.chats.open(t.P).events);
    assert.deepEqual([d.verdict, d.reason, d.target, d.payload.text], ['rejected', 'after the review', 'a', 'deploy']);
    assert.ok(d.askedAt > 0);
    assert.deepEqual(t.writes, []);
  } finally { t.cleanup(); }
});

test('Stop ends the turn and pauses: the card stays valid, notes wait, and the next message continues the conversation', async () => {
  const t = setup({ terms: { a: { status: 'working', agent: 'claude' }, b: { status: 'ready', agent: 'claude' } } });
  try {
    await t.chats.send(t.P, 'tool terminal_send {"id":"b","text":"hi there"}');
    const card = await until(() => t.chats.open(t.P).pending[0], 'the card');
    await t.chats.send(t.P, 'and then this');
    assert.deepEqual(await t.chats.stop(t.P), { ok: true });
    assert.equal(t.chats.state(t.P).status, 'stopped');
    t.terms.a.status = 'ready'; // news, but the Chief is paused
    t.lead.decide(card.id, { decision: 'approved' });
    await until(() => t.writes.some(([id, d]) => id === 'b' && /hi there/.test(d)), 'the approved send');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(t.chats.state(t.P).status, 'stopped', 'a note does not wake it');
    assert.deepEqual(t.chats.state(t.P).held.map((m) => m.text), ['and then this'], 'what waited still waits');

    const id = t.chats.state(t.P).sessionId;
    assert.deepEqual(await t.chats.send(t.P, ''), { ok: true }, 'an empty send lets the waiting one go');
    await until(() => t.history(id).length === 3, 'the note after the turn');
    assert.equal(t.chats.state(t.P).sessionId, id);
    assert.equal(t.history(id)[1], 'and then this', 'the user\'s message goes before Frame\'s note');
    assert.match(t.history(id)[2], /^\[Frame\] Terminal update/);
    const note = t.events.filter((e) => e.type === 'user').at(-1);
    assert.equal(note.origin, 'note');
    assert.equal((await t.chats.send(t.P, '  ')).reason, 'empty');
  } finally { t.cleanup(); }
});

test('after a restart the conversation is there with its decisions and waiting messages, and goes on with a changed role', async () => {
  const t = setup({ terms: { a: { status: 'ready', agent: 'claude' } } });
  try {
    await t.chats.send(t.P, 'tool terminal_send {"id":"a","text":"deploy"}');
    await until(() => t.chats.open(t.P).pending[0], 'the card');
    await t.chats.send(t.P, 'written before the quit');
    const id = t.chats.state(t.P).sessionId;
    t.close();

    t.extra.role = '\nOne more rule.';
    const next = t.make();
    const opened = next.chats.open(t.P);
    assert.deepEqual([opened.state.status, opened.state.sessionId], ['stopped', id]);
    const [d] = decisions(opened.events);
    assert.deepEqual([d.verdict, d.reason], ['cancelled', 'Frame closed.']);
    assert.deepEqual(opened.state.held.map((m) => m.text), ['written before the quit']);
    assert.deepEqual(next.sessions.list('chief').map((s) => s.running), [false], 'opening it runs nothing');

    assert.deepEqual(await next.chats.send(t.P, 'go on'), { ok: true });
    await until(() => ends(next.events) === 1, 'the resumed turn');
    const heard = t.history(id).at(-1);
    assert.match(heard, /role text[\s\S]*One more rule\.[\s\S]*written before the quit\n\ngo on$/);
    assert.equal(next.events.find((e) => e.type === 'user').text, 'written before the quit\n\ngo on', 'the log keeps only the user\'s words');
    await next.chats.send(t.P, 'again');
    await until(() => ends(next.events) === 2, 'the next turn');
    assert.equal(t.history(id).at(-1), 'again', 'the role goes along once');
  } finally { t.cleanup(); }
});

test('a new conversation puts the old one away: its cards end with the reason, nothing of it comes back', async () => {
  const t = setup({ terms: { a: { status: 'ready', agent: 'claude' } } });
  try {
    await t.chats.send(t.P, 'tool terminal_send {"id":"a","text":"deploy"}');
    await until(() => t.chats.open(t.P).pending[0], 'the card');
    const old = t.chats.state(t.P).sessionId;
    assert.deepEqual(await t.chats.fresh(t.P), { ok: true });
    const opened = t.chats.open(t.P);
    assert.deepEqual([opened.state.status, opened.events, opened.pending], ['none', [], []]);
    assert.deepEqual(decisions(t.sessions.events(old)).map((d) => d.reason), ['A new conversation was started.']);
    assert.equal(t.sessions.get(old).running, false);
    await t.chats.send(t.P, 'history');
    await until(() => t.chats.state(t.P).status === 'idle', 'the new one');
    assert.notEqual(t.chats.state(t.P).sessionId, old);
    assert.equal(t.history(t.chats.state(t.P).sessionId).length, 1);
  } finally { t.cleanup(); }
});

test('a start that fails gives the message back with a sentence and leaves no conversation', async () => {
  const t = setup({ env: { FAKE_CLAUDE_AUTH: 'out' } });
  try {
    const r = await t.chats.send(t.P, 'hello');
    assert.deepEqual([r.ok, r.reason], [false, 'signedOut']);
    const s = t.chats.state(t.P);
    assert.deepEqual([s.status, s.held, s.error.reason], ['none', [], 'signedOut']);
    assert.deepEqual(t.lead.chiefsFor(t.P), []);
    assert.equal(fs.existsSync(path.join(t.root, 'chief-chats.json')) && Object.keys(JSON.parse(fs.readFileSync(path.join(t.root, 'chief-chats.json'), 'utf8')).chats).length, 0);
  } finally { t.cleanup(); }
});

test('a CLI that dies says so; what waited waits on, and the next message continues', async () => {
  const t = setup();
  try {
    await t.chats.send(t.P, 'hello');
    await until(() => ends(t.events) === 1, 'the first turn');
    const id = t.chats.state(t.P).sessionId;
    await t.chats.send(t.P, 'exit 3');
    await until(() => t.chats.state(t.P).status === 'stopped', 'the exit');
    assert.equal(t.chats.state(t.P).error.reason, 'exited');
    assert.deepEqual(await t.chats.send(t.P, 'are you there'), { ok: true });
    assert.equal(t.chats.state(t.P).error, null);
    await until(() => ends(t.events) === 2, 'the resumed turn');
    assert.equal(t.chats.state(t.P).sessionId, id);
  } finally { t.cleanup(); }
});

test('the CLI\'s own permission and question wait in the state until answered, or until it stops', async () => {
  const t = setup();
  try {
    await t.chats.send(t.P, 'ask');
    const [q] = await until(() => { const r = t.chats.state(t.P).requests; return r.length && r; }, 'the question');
    assert.deepEqual([q.type, q.questions[0].question], ['question', 'Which color?']);
    assert.equal(t.chats.answer(t.P, 'nope', {}).reason, 'gone');
    assert.deepEqual(t.chats.answer(t.P, q.requestId, { answers: { 'Which color?': 'Blue' } }), { ok: true });
    await until(() => ends(t.events) === 1, 'the answer');
    assert.equal(said(t.events).at(-1), 'you picked Blue');
    assert.deepEqual(t.chats.state(t.P).requests, []);

    await t.chats.send(t.P, 'write x.txt');
    const [p] = await until(() => { const r = t.chats.state(t.P).requests; return r.length && r; }, 'the permission');
    t.chats.answer(t.P, p.requestId, { allow: false, message: 'no files here' });
    await until(() => ends(t.events) === 2, 'the denial');
    assert.equal(fs.existsSync(path.join(t.P, 'x.txt')), false);

    await t.chats.send(t.P, 'ask');
    await until(() => t.chats.state(t.P).requests.length, 'the second question');
    await t.chats.stop(t.P);
    assert.deepEqual(t.chats.state(t.P).requests, []);
  } finally { t.cleanup(); }
});

test('Start queue is the user\'s instruction, marked as such, and starts the Chief; an empty queue says so', async () => {
  const t = setup({ queueItems: [{ id: 'q1', state: 'queued' }] });
  try {
    assert.deepEqual(await t.chats.queueStart(t.P), { ok: true });
    await until(() => ends(t.events) === 1, 'the turn');
    const first = t.events.find((e) => e.type === 'user');
    assert.equal(first.origin, 'queue');
    assert.match(first.text, /^Work the queue now/);
  } finally { t.cleanup(); }
  const none = setup({ queueItems: [] });
  try {
    const r = await none.chats.queueStart(none.P);
    assert.deepEqual([r.ok, r.message], [false, 'Nothing in this machine\'s queue to start.']);
    assert.equal(none.chats.state(none.P).status, 'none');
  } finally { none.cleanup(); }
});

test('Stop pressed while it starts ends it as soon as it runs; settings are the project\'s on this machine', async () => {
  const t = setup();
  try {
    const sending = t.chats.send(t.P, 'hang');
    assert.equal(t.chats.state(t.P).status, 'starting');
    assert.equal((await t.chats.fresh(t.P)).reason, 'starting');
    assert.deepEqual(await t.chats.stop(t.P), { ok: true });
    assert.deepEqual(await sending, { ok: true });
    assert.equal(t.chats.state(t.P).status, 'stopped');
    assert.deepEqual(t.chats.settings(t.P, { mode: 'full-auto', notes: false }), { mode: 'full-auto', notes: false });
    assert.equal(t.lead.getMode(t.P), 'full-auto');
    assert.deepEqual(t.chats.settings(t.P), { mode: 'full-auto', notes: false });
  } finally { t.cleanup(); }
});
