/**
 * chiefModel — what the Chief screen shows, from plain data (chief-chat-screen T05).
 *
 * Pinned: terminals called by their on-screen names and linked in text, runs
 * of reading folded into one line, one line per decision (with its reason,
 * and why an approved one failed), Frame's notes in words, every kind of
 * waiting decision, and the two modes' table.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/renderer/chief/chiefModel');
const T = require('../src/renderer/chat/chatTranscript');
const { formatNote } = require('../src/shared/leadRules');

const TERMS = [
  { id: 't1', name: '1st Terminal', workspaceName: 'sage' },
  { id: 't2', name: '2nd Terminal', workspaceName: 'sage' },
  { id: 't3', name: 'API server', workspaceName: 'Project folder' },
];

let seq = 0;
const ev = (type, fields = {}) => ({ seq: ++seq, at: '2026-12-20T10:00:00.000Z', sessionId: 's', type, ...fields });
let use = 0;
const tool = (name, input, result, { hostTool = true, isError = false } = {}) => {
  const toolUseId = `u${++use}`;
  return [ev('tool_use', { toolUseId, name, input, hostTool }), ...(result === undefined ? [] : [ev('tool_result', { toolUseId, text: typeof result === 'string' ? result : JSON.stringify(result), isError })])];
};
const decided = (data) => ev('host', { name: 'decision', data });
const rows = (events, opts = {}) => M.timeline(T.transcript(events, { opening: true }).items, { terminals: TERMS, ...opts });

test('a terminal named in a text becomes a link; its id in parentheses goes, a name two share does not link', () => {
  assert.deepEqual(M.linkTerminals('sage · 1st Terminal (t1) is done, Project folder · API server runs.', TERMS), [
    { text: 'sage · 1st Terminal', ref: 't1' }, { text: ' is done, ' }, { text: 'Project folder · API server', ref: 't3' }, { text: ' runs.' },
  ]);
  assert.deepEqual(M.linkTerminals('sage · 1st Terminal (main)', TERMS)[1], { text: ' (main)' });
  assert.deepEqual(M.linkTerminals('usage · 1st Terminals', TERMS), [{ text: 'usage · 1st Terminals' }]);
  const twins = [...TERMS, { id: 't4', name: '1st Terminal', workspaceName: 'sage' }];
  assert.deepEqual(M.linkTerminals('sage · 1st Terminal', twins), [{ text: 'sage · 1st Terminal' }]);
  assert.deepEqual(M.linkTerminals('anything', []), [{ text: 'anything' }]);
});

test('the first message is the user\'s; a run of reading is one line that opens', () => {
  const out = rows([
    ev('user', { text: 'What is everyone doing?' }),
    ...tool('ToolSearch', { query: 'x' }, 'ok', { hostTool: false }),
    ...tool('terminals_list', {}, {}), ...tool('terminal_read', { id: 't1' }, {}), ...tool('terminal_read', { id: 't3' }, {}), ...tool('terminal_read', { id: 't1' }, {}),
    ev('text', { text: 'All quiet.' }),
    ...tool('queue_list', {}, {}),
    ev('turn_end', { ok: true }),
  ]);
  assert.deepEqual(out.map((r) => [r.kind, r.text || r.label]), [['user', 'What is everyone doing?'], ['activity', 'Checked 2 terminals'], ['agent', 'All quiet.'], ['activity', 'Read the queue']]);
  assert.deepEqual(out[1].lines.map((l) => l.text), ['Looked at the terminals', 'Read sage · 1st Terminal', 'Read Project folder · API server', 'Read sage · 1st Terminal']);
  const mixed = rows([...tool('Read', { file_path: 'a.js' }, 'x', { hostTool: false }), ...tool('terminal_wait', { ids: ['t1', 't2'], seconds: 9 })]);
  assert.deepEqual([mixed[0].label, mixed[0].running], ['Waiting for 2 terminals', true]);
  const failed = rows([...tool('Grep', { pattern: 'x' }, 'no such file', { hostTool: false, isError: true })]);
  assert.deepEqual([failed[0].failed, failed[0].lines[0].error], [true, 'no such file']);
});

test('an action and its decision are one line; a rejection says why, an approved one that failed says so', () => {
  const payload = { text: 'go on', name: '1st Terminal', workspaceName: 'sage' };
  const out = rows([
    ...tool('terminal_send', { id: 't1', text: 'go on' }, { outcome: 'delivered' }),
    decided({ action: 'terminal_send', target: 't1', verdict: 'edited', text: 'go on now', payload }),
    ...tool('terminal_send', { id: 't2', text: 'push' }, { outcome: 'rejected' }),
    decided({ action: 'terminal_send', target: 't2', verdict: 'rejected', reason: 'not before review', payload: { ...payload, name: '2nd Terminal' } }),
    ...tool('terminal_send', { id: 't1', text: 'x' }, { outcome: 'cancelled', reason: 'The agent this was meant for has exited.' }),
    decided({ action: 'terminal_send', target: 't1', verdict: 'approved', payload }),
    decided({ action: 'terminal_send', target: 'gone', verdict: 'cancelled', reason: 'The target terminal closed.', payload: { name: 'Old', workspaceName: 'teal' } }),
  ]);
  assert.deepEqual(out.map((r) => [r.kind, r.verdict, r.text, r.quote, r.detail]), [
    ['decision', 'yes', 'You sent an edited message to sage · 1st Terminal', undefined, undefined],
    ['decision', 'no', 'You rejected the message to sage · 2nd Terminal', 'not before review', undefined],
    ['decision', 'yes', 'You sent a message to sage · 1st Terminal', undefined, 'The agent this was meant for has exited.'],
    ['decision', 'off', 'The message to teal · Old was dropped', undefined, 'The target terminal closed.'],
  ]);
  assert.equal(out[2].failed, true);
});

test('in full auto the Chief\'s own doing is told, with what it did and what did not work', () => {
  const out = rows([
    ...tool('terminal_send', { id: 't1', text: 'go on' }, { outcome: 'delivered' }),
    ...tool('terminal_answer', { id: 't2', choice: 1 }, { outcome: 'answered', answer: 'Yes' }),
    ...tool('task_delegate', { title: 'Fix the badge' }, { outcome: 'started', workspace: { name: 'fix-the-badge' } }),
    ...tool('work_start', { kind: 'spec', ref: 'csv-export' }, { outcome: 'refused', reason: 'A queue item runs that spec.' }),
    ...tool('terminal_send', { id: 't3', text: 'npm test' }, { outcome: 'pending_approval' }),
    ...tool('terminal_send', { id: 't1', text: 'more' }),
  ]);
  assert.deepEqual(out.map((r) => [r.state, r.text, r.quote || r.detail]), [
    ['done', 'The Chief sent a message to sage · 1st Terminal', undefined],
    ['done', 'The Chief answered sage · 2nd Terminal:', 'Yes'],
    ['done', 'The Chief started “Fix the badge” in fix-the-badge', undefined],
    ['failed', 'Starting csv-export did not work', 'A queue item runs that spec.'],
    ['asked', 'Sending to Project folder · API server', undefined],
    ['running', 'Sending to sage · 1st Terminal', undefined],
  ]);
});

test('every kind of decision reads as a sentence', () => {
  const line = (d) => { const l = M.decisionLine(d, TERMS); return [l.text, l.quote].filter(Boolean).join(' '); };
  const options = [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }];
  assert.equal(line({ action: 'terminal_send', target: 't3', verdict: 'approved', payload: { shell: true, text: 'npm run x' } }), 'You ran a command in Project folder · API server: npm run x');
  assert.equal(line({ action: 'terminal_answer', target: 't1', verdict: 'approved', payload: { options, choice: 1 } }), 'You answered sage · 1st Terminal: Yes');
  assert.equal(line({ action: 'terminal_answer', target: 't1', verdict: 'edited', text: '2', payload: { options, choice: 1 } }), 'You answered sage · 1st Terminal: No');
  assert.equal(line({ action: 'terminal_answer', target: 't1', verdict: 'rejected', payload: { options, choice: 1 } }), 'You left the prompt in sage · 1st Terminal open');
  assert.equal(line({ action: 'task_delegate', verdict: 'approved', payload: { title: 'Fix it', workspace: 'fix-it' } }), 'You started “Fix it” in fix-it');
  assert.equal(line({ action: 'work_start', verdict: 'approved', payload: { kind: 'spec', ref: 'csv-export', workspace: 'teal' } }), 'You started spec csv-export in teal');
  assert.equal(line({ action: 'queue_start', verdict: 'rejected', reason: 'later', payload: { kind: 'task', title: 'Retry' } }), 'You left “Retry” in the queue later');
  assert.equal(line({ action: 'something_new', verdict: 'approved', summary: 'Do a new thing' }), 'Approved: Do a new thing');
});

test('Frame\'s own messages are not the user\'s: a note in words, the queue button as what it was', () => {
  const note = formatNote([{ id: 't1', event: 'finished' }, { id: 't2', event: 'waiting', kind: 'permission' }, { id: 't3', event: 'closed' }], { workspaceOf: (id) => (id === 't3' ? 'main' : 'ws1'), workspaceNameOf: () => 'sage', nameOf: (id) => TERMS.find((t) => t.id === id).name, queueItemOf: (id) => (id === 't2' ? { id: 'q1', state: 'running' } : null) });
  const out = rows([
    ev('user', { text: 'Work the queue now: …', origin: 'queue' }), ev('user', { text: note, origin: 'note' }),
    ev('user', { text: 'I rejected "Send to x": no', origin: 'note' }), ev('stopped', { reason: 'host' }), ev('resumed'), ev('stopped', { reason: 'quit' }),
  ]);
  assert.deepEqual(out.map((r) => r.kind), ['queue', 'note', 'notice']);
  assert.deepEqual(out[1].lines, ['sage · 1st Terminal: finished its turn', 'sage · 2nd Terminal · queue item q1 (running): waiting on the user (permission)', 'Project folder · API server: closed'].map((l) => l.replace('Project folder', 'sage')));
});

test('the CLI\'s own requests: open ones are not in the conversation, settled ones are a line', () => {
  const Q = { question: 'Which one?', header: 'Pick', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] };
  const open = [...tool('Bash', { command: 'git log' }, undefined, { hostTool: false }), ev('permission', { requestId: 'r1', tool: 'Bash', input: { command: 'git log' } }), ev('question', { requestId: 'r2', questions: [Q] })];
  assert.deepEqual(rows(open), []);
  const out = rows([...open, ev('answer', { requestId: 'r1', allow: true }), ev('answer', { requestId: 'r2', answers: { 'Which one?': 'B' } })]);
  assert.deepEqual(out.map((r) => [r.kind, r.text || r.lines[0].answer, r.quote]), [['decision', 'You let the Chief use Bash:', 'git log'], ['question', 'B', undefined]]);
  assert.match(rows([...open, ev('stopped', { reason: 'quit' })])[0].text, /^Not answered/);
});

test('a divider sits where the conversation was left', () => {
  const events = [ev('text', { text: 'before' }), ev('text', { text: 'after' })];
  assert.deepEqual(rows(events, { gaps: [{ after: events[0].seq, text: 'While you were away' }] }).map((r) => r.text), ['before', 'While you were away', 'after']);
});

test('what waits, ready to draw: each kind, the words on its button, what always asks', () => {
  const rec = (action, target, payload) => ({ id: 'ap-1', action, target, at: 5, payload });
  const send = M.decision(rec('terminal_send', 't1', { text: 'go' }), TERMS);
  assert.deepEqual([send.kind, send.verb, send.target, send.yes, send.warning], ['send', 'Send to', { id: 't1', label: 'sage · 1st Terminal' }, 'Send', undefined]);
  const shell = M.decision(rec('terminal_send', 't3', { text: 'ls', shell: true }), TERMS);
  assert.deepEqual([shell.kind, shell.yes], ['shell', 'Run command']);
  assert.match(shell.warning, /full auto included/);
  const ask = M.decision(rec('terminal_answer', 't1', { question: 'Proceed?', choice: 2, options: [{ n: 1, label: 'Yes' }, { n: 2, label: "Yes, and don't ask again for npm install" }, { n: 3, label: 'Type something.' }] }), TERMS);
  assert.deepEqual(ask.options.map((o) => [o.n, !!o.lasting, !!o.typed]), [[1, false, false], [2, true, false], [3, false, true]]);
  assert.deepEqual(M.answerButton(ask.options, 1), { label: 'Answer “Yes”', enabled: true, warning: '' });
  assert.match(M.answerButton(ask.options, 2).warning, /^This lasts/);
  assert.equal(M.answerButton(ask.options, null).enabled, false);
  const task = M.decision(rec('task_delegate', null, { title: 'Fix', description: 'all of it', acceptanceCriteria: 'green', workspace: 'fix' }), TERMS);
  assert.deepEqual(task.facts, [['Task', 'Fix'], ['What to do', 'all of it'], ['Done when', 'green'], ['Runs in', 'New workspace fix']]);
  const spec = M.decision(rec('work_start', 'spec:x', { kind: 'spec', ref: 'x', title: 'X', flowMode: 'full-auto', workspace: 'teal', existing: true }), TERMS);
  assert.deepEqual([spec.verb, spec.target, spec.facts.map((f) => f[1])], ['Start a spec', null, ['X', 'Full auto, to the end of its tasks', 'Workspace teal, where it already is']]);
  assert.equal(M.decision(rec('queue_start', 'q1', { kind: 'task', title: 'T', worktree: 'a new worktree' }), TERMS).facts.at(-1)[1], 'Its own worktree, in a new terminal');
  assert.equal(M.decision(rec('later_tool', 'x', {}), TERMS).kind, 'other');

  const bash = M.decision({ requestId: 'r1', type: 'permission', tool: 'Bash', input: { command: 'git log', description: 'See commits' }, at: '2026-12-20T10:00:00.000Z' }, TERMS);
  assert.deepEqual([bash.id, bash.request, bash.command, bash.say], ['r1', true, 'git log', 'See commits']);
  const fetch = M.decision({ requestId: 'r1', type: 'permission', tool: 'WebFetch', input: { url: 'https://x.y', prompt: 'p'.repeat(200) } }, TERMS);
  assert.equal(fetch.command, `url: https://x.y\nprompt: ${'p'.repeat(200)}`, 'the user sees all of what they allow');
  assert.equal(M.decision({ requestId: 'r2', type: 'question', questions: [{ question: 'Q?' }] }, TERMS).kind, 'question');
});

test('what waits on a machine, oldest first, whoever asks', () => {
  const machine = { serverKey: 'box', pending: [{ id: 'b', action: 'terminal_send', target: 't1', at: 2000, payload: {} }], state: { requests: [{ requestId: 'a', type: 'question', questions: [], at: new Date(1000).toISOString() }] } };
  assert.deepEqual(M.waitingOn(machine, TERMS).map((d) => [d.id, d.serverKey]), [['a', 'box'], ['b', 'box']]);
  assert.deepEqual(M.waitingOn({ serverKey: null }, TERMS), []);
});

test('the modes, the status and the side list', () => {
  const table = M.matrix();
  assert.ok(table.every((r) => r.guided.text && r.auto.text));
  assert.deepEqual(table.filter((r) => r.auto.asks).map((r) => r.what), ['Run a command in a plain shell', 'Give a lasting permission']);
  assert.deepEqual(['full-auto', 'user-guided', undefined].map(M.modeName), ['Full auto', 'User-guided', 'User-guided']);
  assert.deepEqual([['working', 0], ['working', 1], ['idle', 1], ['stopped', 0], [undefined, 0]].map(([status, n]) => M.statusLine({ status }, n).text), ['Working', 'Waiting on you', 'Ready', 'Paused', 'Not started']);
  const groups = M.agentGroups([{ id: 1, status: 'ready' }, { id: 2, status: 'approval' }, { id: 3, status: 'working' }, { id: 4, status: 'unknown' }]);
  assert.deepEqual(groups.map((g) => [g.label, g.agents.map((a) => a.id)]), [['Needs you', [2]], ['Working', [3]], ['Ready', [1, 4]]]);
});

test('the queue beside the conversation is one machine\'s, without what is done', () => {
  const payload = {
    projectPath: '/p', parallel: 4, parallels: { mac: 3, servers: { s1: 2 } },
    items: [{ id: 'a', state: 'queued' }, { id: 'b', state: 'done' }, { id: 'c', state: 'running', location: 'server', serverKey: 's1' }, { id: 'd', state: 'interrupted', location: 'server', serverKey: 's1' }, { id: 'e', state: 'queued', location: 'server', serverKey: 's2' }],
  };
  const mac = M.queueOf(payload, { projectPath: '/p' });
  assert.deepEqual([mac.items.map((i) => i.id), mac.waiting, mac.parallel], [['a'], 1, 3]);
  const s1 = M.queueOf(payload, { projectPath: '/p', serverKey: 's1' });
  assert.deepEqual([s1.items.map((i) => i.id), s1.waiting, s1.parallel], [['c', 'd'], 1, 2]);
  assert.equal(M.queueOf(payload, { projectPath: '/p', serverKey: 's2' }).parallel, 9);
  assert.deepEqual(M.queueOf(payload, { projectPath: '/other' }).items, [], 'another project is loading');
});

test('a machine whose server is away says so, and why nothing can be sent', () => {
  const m = { label: 'devbox', connected: false, link: 'reconnecting', state: { status: 'working', sessionId: 's1' } };
  assert.deepEqual(M.machineLine(m, 2), { text: 'Reconnecting', tone: 'off', pulse: true });
  assert.match(M.lockedText(m), /^Reconnecting to devbox\. The Chief keeps working there/);
  assert.equal(M.lockedText({ ...m, state: { status: 'none' } }), 'Reconnecting to devbox. You can write to it once the connection is back.', 'never started');
  assert.equal(M.machineLine({ ...m, link: 'off' }).text, 'Not connected');
  assert.match(M.lockedText({ ...m, link: 'off' }), /Connect the server under Machines/);
  assert.equal(M.machineLine({ ...m, connected: true }).text, 'Working');
  assert.equal(M.lockedText({ ...m, connected: true }), null);
});
