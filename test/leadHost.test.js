/**
 * leadHost — the Chief's host, driven through its tool calls against stub
 * terminals (chief-single-point-of-contact follow-up). Node built-ins and
 * Frame's own modules only; pacing is shortened through the `timing` option.
 *
 * Pinned: a delivery is checked again right before the write; a send to a
 * plain shell always asks; terminal_wait follows several terminals; event
 * notes (merged, skipping waited terminals, off switch, never into the user's
 * draft); answering prompts from captured Claude screens (full auto, lasting
 * permissions, sign-in, the user's own pick, moot cards); queue_add;
 * delegation in its own workspace, never the queue (chief-delegation-without-
 * the-queue); terminals named as the user sees them on screen
 * (chief-report-each-terminal-by-the-name).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLeadHost } = require('../src/main/leadHost');
const { PERMISSION, QUESTION } = require('./fixtures/claudePrompts');

const FAST = { pollMs: 10, notePollMs: 20, noteBatchMs: 60, pasteSettleMs: 1, nextSendMaxMs: 20, answerConfirmMs: 300, keyGapMs: 1, enterGapMs: 1, draftRecheckMs: 20 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RULE = '─'.repeat(60);
const EMPTY_BOX = [RULE, '❯\u00a0', RULE].join('\n');

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `lead-${tag}-`));
}

/**
 * A host on stub terminals. `terms`: id → { status, agent, kind?, workspace?, name?, screen? }
 * (mutate it to move a terminal on). Every write is recorded.
 */
async function setup({ terms, mode = 'user-guided', projectPath = '/p', extra = {} } = {}) {
  const writes = [];
  const answered = [];
  const adapter = {
    listTerminals: () => [{ id: 'chief', projectPath, lead: true }, ...Object.entries(terms).filter(([id]) => id !== 'chief').map(([id, t]) => ({ id, projectPath, workspace: t.workspace || 'main', cwd: projectPath, ...(t.name ? { name: t.name } : {}) }))],
    status: (id) => (terms[id] ? { status: terms[id].status, agent: terms[id].agent || null, kind: terms[id].kind || null } : { status: 'ended', agent: null }),
    pasteMode: () => true,
    lastUserInputAt: () => null,
    readScreen: async (id) => (terms[id] && terms[id].screen) || '',
    transcriptFor: async () => null,
    write: (id, data) => { writes.push([id, data]); if (terms[id] && terms[id].onWrite) terms[id].onWrite(data); },
    orchestrationIds: () => [],
    onAnswered: (chief, info) => answered.push(info),
    ...extra
  };
  const host = createLeadHost({ machine: 'desktop', adapter, homeDir: tmpDir('home'), timing: FAST });
  host.setMode(projectPath, mode);
  if (!terms.chief) terms.chief = { status: 'ready', agent: 'claude', screen: EMPTY_BOX };
  await host.startChief({ chiefId: 'chief', projectPath });
  const chief = { chiefId: 'chief', projectPath };
  const call = async (tool, args) => (await host._handle(chief, { id: 1, type: 'call', tool, args })).result;
  const textTo = (id) => writes.filter(([t, d]) => t === id && d !== '\r').map(([, d]) => d.replace(/\x1b\[20[01]~/g, ''));
  return { host, call, writes, answered, textTo };
}

test('a send queued for a working agent is cancelled if the agent exits — never typed into its shell', async () => {
  const terms = { t1: { status: 'working', agent: 'claude' } };
  const { host, call, textTo } = await setup({ terms, mode: 'full-auto' });
  try {
    assert.equal((await call('terminal_send', { id: 't1', text: 'run the tests', wait: 0 })).outcome, 'queued');
    terms.t1 = { status: 'ready', agent: null }; // Claude exited; the shell is back
    await sleep(100);
    assert.deepEqual(textTo('t1'), []);
    terms.t1 = { status: 'ready', agent: 'claude' };
    assert.equal((await call('terminal_send', { id: 't1', text: 'hello', wait: 2 })).outcome, 'delivered');
    assert.deepEqual(textTo('t1'), ['hello']);
  } finally { host.close(); }
});

test('a send to a plain shell asks even in full auto; an agent gets it at once', async () => {
  const terms = { sh: { status: 'ready', agent: null }, ag: { status: 'ready', agent: 'claude' } };
  const { host, call } = await setup({ terms, mode: 'full-auto' });
  try {
    assert.equal((await call('terminal_send', { id: 'ag', text: 'hi', wait: 2 })).outcome, 'delivered');
    assert.equal((await call('terminal_send', { id: 'sh', text: 'npm run dev', wait: 0 })).outcome, 'pending_approval');
    const [card] = host.pending('chief');
    assert.equal(card.payload.shell, true);
    assert.match(card.summary, /shell command/);
  } finally { host.close(); }
});

test('terminals are listed and read by the name the window shows, with the workspace name; the id stays the handle', async () => {
  const terms = {
    a: { status: 'ready', agent: 'claude', name: '1st Terminal' },
    b: { status: 'ready', agent: null, name: '2nd Terminal', workspace: 'ws1' },
    c: { status: 'ready', agent: 'claude', name: '1st Terminal', workspace: 'ws2' },
    n: { status: 'ready', agent: 'claude' } // no window has named it yet
  };
  const names = { ws1: 'violet' };
  const { host, call } = await setup({ terms, extra: { workspaceName: (projectPath, id) => (projectPath === '/p' ? names[id] || null : null) } });
  try {
    const view = (list) => Object.fromEntries(list.terminals.map((t) => [t.id, [t.workspaceName, t.name]]));
    assert.deepEqual(view(await call('terminals_list', {})), {
      a: ['Project folder', '1st Terminal'],
      b: ['violet', '2nd Terminal'],
      c: [null, '1st Terminal'], // a workspace Frame has no record of
      n: ['Project folder', null]
    });
    const listed = (await call('terminals_list', {})).terminals.find((t) => t.id === 'b');
    assert.equal(listed.workspace, 'ws1', 'the workspace id is still there');

    // A close renumbers the rest and a rename wins: the next list says so.
    terms.b.name = '1st Terminal';
    terms.a.name = 'API server';
    names.ws1 = 'violet-2';
    assert.deepEqual(view(await call('terminals_list', {})).b, ['violet-2', '1st Terminal']);
    assert.deepEqual(view(await call('terminals_list', {})).a, ['Project folder', 'API server']);
    const read = await call('terminal_read', { id: 'b', mode: 'screen' });
    assert.deepEqual([read.id, read.name, read.workspaceName], ['b', '1st Terminal', 'violet-2']);

    // Cards name the target as the user sees it; the id still addresses it.
    assert.equal((await call('terminal_send', { id: 'b', text: 'ls', wait: 0 })).outcome, 'pending_approval');
    const [card] = host.pending('chief');
    assert.equal(card.target, 'b');
    assert.equal(card.summary, 'Send to 1st Terminal (violet-2) — runs as a shell command');
    assert.deepEqual([card.payload.name, card.payload.workspace, card.payload.workspaceName], ['1st Terminal', 'ws1', 'violet-2']);
    host.decide(card.id, { decision: 'approved' });
    await sleep(80);
    assert.equal((await call('terminal_send', { id: 'n', text: 'hi', wait: 0 })).outcome, 'pending_approval');
    assert.equal(host.pending('chief').find((r) => r.target === 'n').summary, 'Send to n (Project folder)', 'no name yet: the id');
  } finally { host.close(); }
});

test('an answer card names the terminal and its workspace as on screen', async () => {
  const terms = { w: { ...onPrompt(PERMISSION, 'permission'), name: 'Review', workspace: 'ws1' } };
  const { host, call } = await setup({ terms, extra: { workspaceName: () => 'teal' } });
  try {
    assert.equal((await call('terminal_answer', { id: 'w', choice: 1, wait: 0 })).outcome, 'pending_approval');
    const [card] = host.pending('chief');
    assert.match(card.summary, /^Answer Review \(teal\): /);
    assert.deepEqual([card.payload.name, card.payload.workspaceName], ['Review', 'teal']);
  } finally { host.close(); }
});

test('terminal_wait follows several terminals and returns the first that stops', async () => {
  const terms = { a: { status: 'working', agent: 'claude' }, b: { status: 'working', agent: 'claude' } };
  const { host, call } = await setup({ terms });
  try {
    setTimeout(() => { terms.b = { status: 'approval', agent: 'claude', kind: 'permission' }; }, 60);
    const r = await call('terminal_wait', { ids: ['a', 'b', 'nope'], seconds: 5 });
    assert.deepEqual(r, { id: 'b', status: 'approval', kind: 'permission', timedOut: false, notFound: ['nope'] });
    const t = await call('terminal_wait', { ids: ['a'], seconds: 1 });
    assert.equal(t.timedOut, true);
  } finally { host.close(); }
});

test('event notes: one merged note once the Chief is idle, a waited terminal left out, nothing when off', async () => {
  const terms = {
    chief: { status: 'working', agent: 'claude', screen: EMPTY_BOX },
    a: { status: 'working', agent: 'claude' },
    b: { status: 'working', agent: 'claude', workspace: 'blue' },
    c: { status: 'working', agent: 'claude' }
  };
  const { host, call, textTo } = await setup({ terms, extra: { workspaceName: (p, id) => (id === 'blue' ? 'violet' : null) } });
  try {
    assert.equal(host.getNotes('/p'), true, 'on by default');
    await sleep(60);
    const waiting = call('terminal_wait', { id: 'c', seconds: 5 });
    await sleep(40);
    terms.a = { status: 'ready', agent: 'claude' };
    terms.c = { status: 'ready', agent: 'claude' };
    await waiting;
    await sleep(50);
    terms.b = { status: 'approval', agent: 'claude', kind: 'permission', workspace: 'blue' };
    await sleep(200); // past the batch window: the Chief still works, so nothing is written
    assert.deepEqual(textTo('chief'), []);
    terms.b = { status: 'ready', agent: null, workspace: 'blue' }; // its agent exits: merges into the waiting note
    await sleep(200);
    terms.chief.status = 'ready';
    await sleep(150);
    const notes = textTo('chief');
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^\[Frame\] Terminal update/);
    assert.match(notes[0], /- Project folder · unnamed terminal \(a\): finished its turn/);
    assert.match(notes[0], /- violet · unnamed terminal \(b\): its agent exited/);
    assert.doesNotMatch(notes[0], /\(c\)/, 'terminal_wait already reported c');
    host.setNotes('/p', false);
    terms.a = { status: 'working', agent: 'claude' };
    await sleep(60);
    terms.a = { status: 'ready', agent: 'claude' };
    await sleep(200);
    assert.equal(textTo('chief').length, 1, 'no notes while they are off');
  } finally { host.close(); }
});

test('event notes name each terminal as on screen — workspace · name, id in parentheses; a closed one keeps its name', async () => {
  const terms = {
    a: { status: 'working', agent: 'claude', name: '2nd Terminal', workspace: 'ws1' },
    b: { status: 'working', agent: 'claude', name: '1st Terminal' },
    c: { status: 'working', agent: 'claude' }, // no window has named it yet
    d: { status: 'working', agent: 'claude', name: '1st Terminal', workspace: 'gone' }
  };
  const { host, textTo } = await setup({ terms, extra: { workspaceName: (p, id) => (p === '/p' && id === 'ws1' ? 'violet' : null) } });
  try {
    await sleep(60);
    terms.a = { ...terms.a, status: 'ready' };
    terms.c = { ...terms.c, status: 'approval', kind: 'permission' };
    terms.d = { ...terms.d, status: 'ready' };
    delete terms.b; // closed in the window
    await sleep(250);
    const notes = textTo('chief');
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^- violet · 2nd Terminal \(a\): finished its turn \(ready\)$/m);
    assert.match(notes[0], /^- Project folder · 1st Terminal \(b\): closed$/m);
    assert.match(notes[0], /^- Project folder · unnamed terminal \(c\): waiting on the user \(permission\)$/m);
    assert.match(notes[0], /^- workspace gone · 1st Terminal \(d\): finished its turn \(ready\)$/m);
  } finally { host.close(); }
});

test('a note waits while the user has an unsent draft in the Chief', async () => {
  const draftBox = [RULE, '❯\u00a0tell the agent in blue to', RULE].join('\n');
  const terms = { chief: { status: 'ready', agent: 'claude', screen: draftBox }, a: { status: 'working', agent: 'claude' } };
  const { host, textTo } = await setup({ terms });
  try {
    await sleep(60);
    terms.a = { status: 'ready', agent: 'claude' };
    await sleep(250);
    assert.deepEqual(textTo('chief'), [], 'not appended to the draft');
    terms.chief.screen = EMPTY_BOX; // the user sent or cleared it
    await sleep(150);
    assert.equal(textTo('chief').length, 1);
  } finally { host.close(); }
});

/** A terminal on a captured prompt that leaves it once Enter arrives. */
function onPrompt(screen, kind) {
  const t = { status: 'approval', agent: 'claude', kind, screen };
  t.onWrite = (d) => { if (d === '\r') { t.status = 'working'; t.kind = null; t.screen = ''; } };
  return t;
}

test('terminal_answer in full auto: arrows from the selected option, Enter, confirmed, with a notice', async () => {
  const terms = { w: onPrompt(PERMISSION, 'permission') };
  const { host, call, writes, answered } = await setup({ terms, mode: 'full-auto' });
  try {
    const read = await call('terminal_read', { id: 'w', mode: 'screen' });
    assert.deepEqual(read.prompt.options.map((o) => o.n), [1, 2, 3, 4]);
    assert.equal((await call('terminal_send', { id: 'w', text: 'yes' })).code, 'awaiting-user', 'text is never typed into a prompt');
    const r = await call('terminal_answer', { id: 'w', choice: 4 });
    assert.deepEqual(r, { outcome: 'answered', answer: 'No' });
    assert.deepEqual(writes.filter(([id]) => id === 'w').map(([, d]) => d), ['\x1b[B', '\x1b[B', '\x1b[B', '\r']);
    assert.equal(answered.length, 1);
    assert.equal(answered[0].answer, 'No');
    assert.match(answered[0].question, /Do you want to proceed\?/);
  } finally { host.close(); }
});

test('terminal_answer: lasting permissions ask in full auto; sign-in, free text and no prompt are refused', async () => {
  const terms = { w: onPrompt(PERMISSION, 'permission'), q: onPrompt(QUESTION, 'question'), s: { status: 'approval', agent: 'claude', kind: 'auth' }, r: { status: 'ready', agent: 'claude' } };
  const { host, call, writes } = await setup({ terms, mode: 'full-auto' });
  try {
    assert.equal((await call('terminal_answer', { id: 'w', choice: 2, wait: 0 })).outcome, 'pending_approval', '"always allow" is the user\'s call');
    assert.match(host.pending('chief')[0].summary, /lasting permission/);
    assert.equal((await call('terminal_answer', { id: 's', choice: 1 })).code, 'sign-in');
    assert.equal((await call('terminal_answer', { id: 'q', choice: 4 })).code, 'needs-text');
    assert.equal((await call('terminal_answer', { id: 'q', choice: 9 })).code, 'bad-choice');
    assert.equal((await call('terminal_answer', { id: 'r', choice: 1 })).code, 'not-waiting');
    assert.deepEqual(writes.filter(([id]) => id !== 'chief'), [], 'nothing was typed');
  } finally { host.close(); }
});

test('terminal_answer in user-guided mode: the user picks another option and that one is typed', async () => {
  const terms = { q: onPrompt(QUESTION, 'question') };
  const { host, call, writes } = await setup({ terms });
  try {
    const pending = call('terminal_answer', { id: 'q', choice: 1, wait: 5 });
    await sleep(40);
    const [card] = host.pending('chief');
    assert.equal(card.action, 'terminal_answer');
    assert.deepEqual(card.payload.options.map((o) => o.label), ['Red', 'Green', 'Blue', 'Type something.', 'Chat about this']);
    host.decide(card.id, { decision: 'edited', text: '3' });
    const r = await pending;
    assert.equal(r.outcome, 'answered');
    assert.equal(r.answer, 'Blue');
    assert.equal(r.userPicked, 3);
    assert.deepEqual(writes.filter(([id]) => id === 'q').map(([, d]) => d), ['\x1b[B', '\x1b[B', '\r']);
  } finally { host.close(); }
});

test('an answer card is cancelled when the prompt is answered in its terminal', async () => {
  const terms = { q: onPrompt(QUESTION, 'question') };
  const { host, call } = await setup({ terms });
  try {
    assert.equal((await call('terminal_answer', { id: 'q', choice: 2, wait: 0 })).outcome, 'pending_approval');
    assert.equal(host.pending('chief').length, 1);
    terms.q.status = 'working'; // the user answered it in the terminal
    await sleep(80);
    assert.equal(host.pending('chief').length, 0);
  } finally { host.close(); }
});

test('queue_add queues an existing task or spec; refuses duplicates and unknown refs', async () => {
  const store = require('../src/main/queueStore');
  const P = tmpDir('proj');
  fs.mkdirSync(path.join(P, '.frame', 'specs', 'demo-spec'), { recursive: true });
  fs.writeFileSync(path.join(P, '.frame', 'tasks.json'), JSON.stringify({ version: '1.0', tasks: [{ id: 'task-old', title: 'Old task', status: 'pending' }] }));
  fs.writeFileSync(path.join(P, '.frame', 'specs', 'demo-spec', 'status.json'), JSON.stringify({ slug: 'demo-spec', title: 'Demo spec', phase: 'planned' }));
  const extra = { queue: { load: (p) => store.load(p), change: (p, fn) => store.update(p, fn) } };
  const { host, call } = await setup({ terms: {}, projectPath: P, extra });
  try {
    assert.equal((await call('queue_add', { kind: 'task', ref: 'task-old' })).outcome, 'added');
    assert.equal((await call('queue_add', { kind: 'task', ref: 'task-old' })).code, 'duplicate');
    assert.equal((await call('queue_add', { kind: 'spec', ref: 'demo-spec' })).outcome, 'added');
    assert.equal((await call('queue_add', { kind: 'spec', ref: '../etc' })).outcome, 'refused');
    assert.deepEqual(store.load(P).items.map((i) => [i.kind, i.ref, i.state]), [['task', 'task-old', 'queued'], ['spec', 'demo-spec', 'queued']]);
  } finally { host.close(); }
});

/**
 * A project on disk plus stub workspace/run/terminal adapters for a Chief
 * start (chief-delegation-without-the-queue). A new terminal is a shell that
 * becomes Claude when the CLI line is typed; `setupScript` runs as a busy
 * command that ends after a moment. Every call is recorded.
 */
function workRig({ terms, queue = true, setupScript = null, prepareError = null, tasks = [], specs = {}, specWorkspace = null } = {}) {
  const tasksManager = require('../src/main/tasksManager');
  const store = require('../src/main/queueStore');
  const P = tmpDir('proj');
  fs.mkdirSync(path.join(P, '.frame'), { recursive: true });
  fs.writeFileSync(path.join(P, '.frame', 'tasks.json'), JSON.stringify({ version: '1.0', tasks }));
  for (const [slug, status] of Object.entries(specs)) {
    fs.mkdirSync(path.join(P, '.frame', 'specs', slug), { recursive: true });
    fs.writeFileSync(path.join(P, '.frame', 'specs', slug, 'status.json'), JSON.stringify({ slug, generated_task_ids: [], ...status }));
  }
  const calls = { createWorkspace: [], prepareRun: [], createTerminal: [] };
  let n = 0;
  const extra = {
    createTask: (p, task) => tasksManager.addTask(p, task),
    setTaskStatus: (p, id, s) => tasksManager.updateTask(p, id, { status: s }),
    agentCommand: async () => 'claude --settings x',
    createWorkspace: async (p, opts) => {
      calls.createWorkspace.push(opts);
      const name = opts.nameHint || 'teal';
      const dir = tmpDir(`ws-${name}`);
      return { error: null, workspace: { id: `ws-${name}`, name, branch: `ws/${name}`, path: dir }, setupScript };
    },
    prepareRun: async (p, opts) => {
      calls.prepareRun.push(opts);
      if (prepareError) throw new Error(prepareError);
      return { cwd: opts.cwd, command: opts.kind === 'spec' ? 'spec.plan' : null, launchFlags: ['--settings', 'x'], prompt: `PROMPT for ${opts.ref}` };
    },
    createTerminal: async (opts) => {
      calls.createTerminal.push(opts);
      const id = `w${++n}`;
      terms[id] = {
        status: 'ready', agent: null, workspace: opts.workspaceId,
        onWrite(data) {
          if (setupScript && data.startsWith(setupScript)) {
            terms[id].status = 'busy';
            setTimeout(() => { terms[id].status = 'ready'; }, 40);
          } else if (data.startsWith('claude ')) {
            terms[id].agent = 'claude';
            terms[id].status = 'ready';
          }
        }
      };
      return id;
    },
    specWorkspace: (p, slug) => (specWorkspace ? specWorkspace(slug) : null),
    ...(queue ? { queue: { load: (p) => store.load(p), change: (p, fn) => store.update(p, fn) } } : {})
  };
  return { P, calls, extra, store, tasksManager };
}

test('task_delegate starts the work in a new workspace named after it — the queue is never touched', async () => {
  const terms = {};
  const rig = workRig({ terms });
  const { host, call, textTo } = await setup({ terms, projectPath: rig.P, mode: 'full-auto', extra: rig.extra });
  try {
    assert.equal((await call('task_delegate', { title: 'X', description: 'Y', acceptanceCriteria: ' ' })).outcome, 'refused');
    const r = await call('task_delegate', { title: 'Fix the login redirect', description: 'SSO users land on /home.', acceptanceCriteria: 'They land where they started.' });
    assert.equal(r.outcome, 'started', JSON.stringify(r));
    assert.deepEqual(r.workspace, { id: 'ws-fix-the-login-redirect', name: 'fix-the-login-redirect', branch: 'ws/fix-the-login-redirect', created: true });
    const task = rig.tasksManager.loadTasks(rig.P).tasks.find((t) => t.id === r.task.id);
    assert.equal(task.acceptanceCriteria, 'They land where they started.');
    assert.equal(task.status, 'in_progress');
    // Named after the work, recorded with its task; prepared by the shared run prep as the Chief's own.
    assert.deepEqual(rig.calls.createWorkspace, [{ nameHint: 'fix-the-login-redirect', task: task.id }]);
    assert.deepEqual(rig.calls.prepareRun.map((o) => [o.kind, o.ref, o.key, o.created]), [['task', task.id, 'ws-fix-the-login-redirect', true]]);
    // Its terminal sits under that workspace, not main.
    assert.equal(rig.calls.createTerminal[0].workspaceId, 'ws-fix-the-login-redirect');
    assert.equal(rig.calls.createTerminal[0].cwd, rig.calls.prepareRun[0].cwd);
    const typed = textTo(r.terminal).join('');
    assert.ok(typed.includes('claude --settings x'));
    assert.ok(typed.includes(`PROMPT for ${task.id}`));
    // Nothing in the queue.
    assert.deepEqual(rig.store.load(rig.P).items, []);
  } finally { host.close(); }
});

test('task_delegate with start: false only writes the task; user-guided asks first and names the workspace', async () => {
  const terms = {};
  const rig = workRig({ terms });
  const { host, call } = await setup({ terms, projectPath: rig.P, extra: rig.extra });
  try {
    const r = await call('task_delegate', { title: 'Fix the login bug', description: 'SSO fails.', acceptanceCriteria: 'SSO login works.', start: false });
    assert.equal(r.outcome, 'created');
    assert.equal(rig.tasksManager.loadTasks(rig.P).tasks.find((t) => t.id === r.task.id).status, 'pending');
    assert.deepEqual(rig.calls.createWorkspace, []);
    const p = await call('task_delegate', { title: 'Add dark mode', description: 'A theme toggle.', acceptanceCriteria: 'The toggle persists.', wait: 0 });
    assert.equal(p.outcome, 'pending_approval');
    const [card] = host.pending('chief');
    assert.equal(card.action, 'task_delegate');
    assert.equal(card.summary, 'Delegate task "Add dark mode" — a new workspace add-dark-mode, opens a terminal');
    assert.equal(card.payload.workspace, 'add-dark-mode');
    assert.deepEqual(rig.calls.createWorkspace, []); // nothing runs before approval
    assert.deepEqual(rig.store.load(rig.P).items, []);
  } finally { host.close(); }
});

test('task_delegate works on a machine without a queue, and runs the workspace setup script before the agent', async () => {
  const terms = {};
  const rig = workRig({ terms, queue: false, setupScript: 'npm ci' });
  const { host, call, textTo } = await setup({ terms, projectPath: rig.P, mode: 'full-auto', extra: rig.extra });
  try {
    const r = await call('task_delegate', { title: 'Bump deps', description: 'Update lodash.', acceptanceCriteria: 'Tests pass.' });
    assert.equal(r.outcome, 'started', JSON.stringify(r));
    const typed = textTo(r.terminal);
    const setupAt = typed.findIndex((d) => d.startsWith('npm ci'));
    const cliAt = typed.findIndex((d) => d.startsWith('claude '));
    assert.ok(setupAt >= 0 && cliAt > setupAt, JSON.stringify(typed));
  } finally { host.close(); }
});

test('a failed preparation names the workspace it made and leaves the task pending', async () => {
  const terms = {};
  const rig = workRig({ terms, prepareError: 'Could not stage the prompt' });
  const { host, call } = await setup({ terms, projectPath: rig.P, mode: 'full-auto', extra: rig.extra });
  try {
    const r = await call('task_delegate', { title: 'Fix it', description: 'Y.', acceptanceCriteria: 'Z.' });
    assert.equal(r.outcome, 'failed');
    assert.equal(r.reason, 'Could not stage the prompt');
    assert.equal(r.workspace.name, 'fix-it');
    assert.equal(r.workspace.created, true);
    assert.deepEqual(rig.calls.createTerminal, []);
    assert.equal(rig.tasksManager.loadTasks(rig.P).tasks.find((t) => t.id === r.task.id).status, 'pending');
  } finally { host.close(); }
});

test('work_start runs an existing task or spec in a new workspace; a spec follows its recorded flow mode', async () => {
  const terms = {};
  const rig = workRig({
    terms,
    tasks: [{ id: 'task-1', title: 'Sort tasks by date', status: 'pending' }, { id: 'task-2', title: 'Done already', status: 'completed' }],
    specs: { 'demo-spec': { title: 'Demo spec', phase: 'planned' }, 'auto-spec': { title: 'Auto spec', phase: 'specified', flow_mode: 'full-auto' } }
  });
  const { host, call } = await setup({ terms, projectPath: rig.P, mode: 'full-auto', extra: rig.extra });
  try {
    const a = await call('work_start', { kind: 'task', ref: 'task-1' });
    assert.equal(a.outcome, 'started', JSON.stringify(a));
    assert.equal(a.workspace.name, 'sort-tasks-by-date');
    assert.equal(rig.tasksManager.loadTasks(rig.P).tasks.find((x) => x.id === 'task-1').status, 'in_progress');
    const b = await call('work_start', { kind: 'spec', ref: 'demo-spec' });
    assert.equal(b.outcome, 'started', JSON.stringify(b));
    assert.equal(b.command, 'spec.plan');
    const c = await call('work_start', { kind: 'spec', ref: 'auto-spec' });
    assert.equal(c.outcome, 'started', JSON.stringify(c));
    assert.deepEqual(rig.calls.createWorkspace.map((o) => [o.nameHint, o.task]), [['sort-tasks-by-date', 'task-1'], ['demo-spec', null], ['auto-spec', null]]);
    assert.deepEqual(rig.calls.prepareRun.map((o) => [o.kind, o.ref, o.flowMode, o.created]), [['task', 'task-1', null, true], ['spec', 'demo-spec', 'step-by-step', true], ['spec', 'auto-spec', 'full-auto', true]]);
    // Refusals: a completed task, an unknown ref.
    assert.equal((await call('work_start', { kind: 'task', ref: 'task-2' })).outcome, 'refused');
    assert.equal((await call('work_start', { kind: 'spec', ref: 'nope' })).outcome, 'refused');
    assert.deepEqual(rig.store.load(rig.P).items, []);
  } finally { host.close(); }
});

test('work_start runs a spec in the workspace it already lives in; a queue-held spec and a full workspace are refused', async () => {
  const terms = {};
  const places = {
    'ws-spec': { id: 'ws-teal', name: 'teal', branch: 'ws/teal', path: '/tmp/teal' },
    'queued-spec': { queue: true }
  };
  const rig = workRig({
    terms,
    specs: { 'ws-spec': { title: 'In a workspace', phase: 'tasks_generated' }, 'queued-spec': { title: 'In the queue', phase: 'planned' } },
    specWorkspace: (slug) => places[slug] || null
  });
  const { host, call } = await setup({ terms, projectPath: rig.P, mode: 'full-auto', extra: rig.extra });
  try {
    const r = await call('work_start', { kind: 'spec', ref: 'ws-spec', flowMode: 'step-by-step' });
    assert.equal(r.outcome, 'started', JSON.stringify(r));
    assert.deepEqual(r.workspace, { id: 'ws-teal', name: 'teal', branch: 'ws/teal' });
    assert.deepEqual(rig.calls.createWorkspace, []);
    assert.deepEqual(rig.calls.prepareRun.map((o) => [o.cwd, o.key, o.created]), [['/tmp/teal', 'ws-teal', false]]);
    assert.equal(rig.calls.createTerminal[0].workspaceId, 'ws-teal');
    assert.match((await call('work_start', { kind: 'spec', ref: 'queued-spec' })).reason, /queue/);
    // Nine terminals already in teal: no slot.
    for (let i = 0; i < 9; i++) terms[`full${i}`] = { status: 'ready', agent: null, workspace: 'ws-teal' };
    const full = await call('work_start', { kind: 'spec', ref: 'ws-spec' });
    assert.equal(full.outcome, 'refused');
    assert.match(full.reason, /No free terminal slot in workspace teal/);
  } finally { host.close(); }
});

test('work_start in user-guided mode shows a card naming the work, its mode and its workspace', async () => {
  const terms = {};
  const rig = workRig({ terms, specs: { 'demo-spec': { title: 'Demo spec', phase: 'planned', flow_mode: 'full-auto' } } });
  const { host, call } = await setup({ terms, projectPath: rig.P, extra: rig.extra });
  try {
    const p = await call('work_start', { kind: 'spec', ref: 'demo-spec', wait: 0 });
    assert.equal(p.outcome, 'pending_approval');
    const [card] = host.pending('chief');
    assert.equal(card.action, 'work_start');
    assert.equal(card.summary, 'Start spec demo-spec (full auto) in a new workspace demo-spec — opens a terminal');
    assert.deepEqual(card.payload, { kind: 'spec', ref: 'demo-spec', title: 'Demo spec', flowMode: 'full-auto', workspace: 'demo-spec', existing: false });
    assert.equal((await call('work_start', { kind: 'spec', ref: 'demo-spec', wait: 0 })).outcome, 'refused'); // already waiting
    assert.deepEqual(rig.calls.createWorkspace, []);
  } finally { host.close(); }
});


// ─── a Chief that is a conversation (chief-chat-screen T02) ─

/** A host with a chat Chief: `box` is what Frame wrote into it, `box.ready` whether it takes more. */
async function chatSetup({ terms, mode = 'user-guided', extra = {} } = {}) {
  const settled = [];
  const changes = [];
  const rig = await setup({
    terms, mode, projectPath: '/p',
    extra: { ...extra, onApprovalSettled: (chief, rec) => settled.push({ chief, rec }), onApprovalsChanged: (chief, list) => changes.push([chief.chiefId, list.length]) }
  });
  rig.host.stopChief('chief');
  const box = { ready: true, got: [], refuse: 0 };
  rig.host.registerChat({ chiefId: 'chat-1', projectPath: '/p', inbox: { ready: () => box.ready, deliver: (text) => { if (box.refuse > 0) { box.refuse -= 1; return false; } box.got.push(text); box.ready = false; return true; } } });
  const tool = async (name, args, opts) => (await rig.host.callTool('chat-1', name, args, opts)).result;
  return { ...rig, box, tool, settled, changes };
}

test('a chat Chief has the same tools and rules, without a token or a terminal', async () => {
  const terms = { a: { status: 'ready', agent: 'claude', name: '1st Terminal' } };
  const { host, tool, settled, textTo } = await chatSetup({ terms });
  try {
    assert.deepEqual(host.chiefsFor('/p'), [{ chiefId: 'chat-1', projectPath: '/p', machine: 'desktop', chat: true, link: 'connected' }]);
    assert.deepEqual((await tool('terminals_list', {})).terminals.map((t) => t.id), ['a']);
    assert.equal((await host.callTool('chat-1', 'nope', {})).code, 'unknown-tool');
    assert.equal((await host.callTool('someone', 'terminals_list', {})).code, 'stopped');
    assert.equal((await tool('terminal_send', { id: 'chat-1', text: 'hi' })).code, 'self');

    const sent = tool('terminal_send', { id: 'a', text: 'run the tests', wait: 5 });
    await sleep(30);
    const [card] = host.pending('chat-1');
    host.decide(card.id, { decision: 'edited', text: 'run only the failing test' });
    assert.deepEqual(await sent, { outcome: 'delivered', deliveredText: 'run only the failing test' });
    assert.deepEqual(textTo('a'), ['run only the failing test']);
    assert.deepEqual(settled.map((s) => [s.chief.chiefId, s.rec.status, s.rec.text]), [['chat-1', 'edited', 'run only the failing test']]);
  } finally { host.close(); }
});

test('a rejection reason reaches the Chief: in the tool result, or as a message when the call had already returned', async () => {
  const terms = { a: { status: 'ready', agent: 'claude', name: '1st Terminal' } };
  const { host, tool, box } = await chatSetup({ terms });
  try {
    const now = tool('terminal_send', { id: 'a', text: 'deploy', wait: 5 });
    await sleep(30);
    host.decide(host.pending('chat-1')[0].id, { decision: 'rejected', reason: 'not before the review' });
    assert.deepEqual(await now, { outcome: 'rejected', reason: 'The user rejected this message. They say: not before the review' });
    assert.deepEqual(box.got, [], 'it went with the result');

    assert.equal((await tool('terminal_send', { id: 'a', text: 'deploy', wait: 0 })).outcome, 'pending_approval');
    host.decide(host.pending('chat-1')[0].id, { decision: 'rejected', reason: 'still no' });
    await sleep(60);
    assert.deepEqual(box.got, ['I rejected "Send to 1st Terminal (Project folder)": still no']);

    box.ready = true;
    assert.equal((await tool('terminal_send', { id: 'a', text: 'deploy', wait: 0 })).outcome, 'pending_approval');
    host.decide(host.pending('chat-1')[0].id, { decision: 'rejected' });
    await sleep(60);
    assert.equal(box.got.length, 1, 'no reason, nothing to say');
  } finally { host.close(); }
});

test('every end of an approval leaves a trace, with why it was cancelled', async () => {
  const terms = { a: { status: 'ready', agent: 'claude' }, b: { status: 'ready', agent: 'claude' }, q: onPrompt(QUESTION, 'question') };
  const { host, tool, settled, changes } = await chatSetup({ terms });
  try {
    await tool('terminal_send', { id: 'a', text: 'one', wait: 0 });
    await tool('terminal_answer', { id: 'q', choice: 1, wait: 0 });
    await tool('terminal_send', { id: 'b', text: 'two', wait: 0 });
    host.terminalGone('a');
    terms.q.status = 'working'; // answered in its terminal
    await sleep(80);
    host.stopChief('chat-1', { reason: 'A new conversation began.' });
    assert.deepEqual(settled.map((s) => [s.rec.target, s.rec.status, s.rec.reason]), [
      ['a', 'cancelled', 'The target terminal closed.'],
      ['q', 'cancelled', 'The prompt was answered or closed in its terminal.'],
      ['b', 'cancelled', 'A new conversation began.']
    ]);
    assert.ok(settled.every((s) => s.chief.chat && s.chief.projectPath === '/p'));
    assert.deepEqual(changes.at(-1), ['chat-1', 0], 'the window hears that nothing waits any more');
  } finally { host.close(); }
});

test('notes wait while the conversation is not ready, merge into one, and are tried again when it could not take them', async () => {
  const terms = { a: { status: 'working', agent: 'claude' }, b: { status: 'working', agent: 'claude' } };
  const { host, box } = await chatSetup({ terms });
  try {
    box.ready = false;
    await sleep(40);
    terms.a = { status: 'ready', agent: 'claude' };
    await sleep(150);
    terms.b = { status: 'ready', agent: 'claude' };
    await sleep(150);
    assert.deepEqual(box.got, []);
    box.refuse = 1;
    box.ready = true;
    await sleep(120);
    assert.equal(box.got.length, 1);
    assert.match(box.got[0], /^\[Frame\] Terminal update/);
    assert.match(box.got[0], /\(a\): finished/);
    assert.match(box.got[0], /\(b\): finished/);
  } finally { host.close(); }
});

test('a wait nobody follows any more ends, and its terminals are news again', async () => {
  const terms = { a: { status: 'working', agent: 'claude' } };
  const { host, tool, box } = await chatSetup({ terms });
  try {
    let gone = false;
    const waiting = tool('terminal_wait', { id: 'a', seconds: 60 }, { gone: () => gone });
    await sleep(40);
    gone = true; // the user pressed Stop
    assert.equal((await waiting).timedOut, true);
    terms.a = { status: 'ready', agent: 'claude' };
    await sleep(200);
    assert.equal(box.got.length, 1);
  } finally { host.close(); }
});

test('the user answers an agent\'s prompt from the Chief screen: any option, never a sign-in, only the same prompt', async () => {
  const terms = { w: onPrompt(PERMISSION, 'permission'), s: { status: 'approval', agent: 'claude', kind: 'auth' }, r: { status: 'ready', agent: 'claude' } };
  const { host, writes } = await chatSetup({ terms });
  try {
    const read = await host.readPromptFor('/p', 'w');
    assert.deepEqual(read.prompt.options.map((o) => o.n), [1, 2, 3, 4]);
    assert.equal((await host.readPromptFor('/p', 's')).code, 'sign-in');
    assert.equal((await host.readPromptFor('/p', 'r')).code, 'not-waiting');
    assert.equal((await host.readPromptFor('/p', 'nope')).code, 'not-found');
    assert.equal((await host.answerFor('/p', 'w', { prompt: { ...read.prompt, question: 'Another one?' }, choice: 1 })).outcome, 'cancelled');
    assert.equal((await host.answerFor('/p', 'w', { prompt: read.prompt, choice: 9 })).code, 'bad-choice');
    assert.deepEqual(writes.filter(([id]) => id === 'w'), []);
    assert.equal((await host.answerFor('/p', 'w', { prompt: read.prompt, choice: 2 })).outcome, 'answered', 'a lasting permission is the user\'s to give');
    assert.deepEqual(writes.filter(([id]) => id === 'w').map(([, d]) => d), ['\x1b[B', '\r']);
  } finally { host.close(); }
});

test('the role text of a chat Chief adds how its screen works, past the MCP limit', async () => {
  const { host } = await chatSetup({ terms: {} });
  try {
    const terminal = host.instructions('/p');
    const chat = host.instructions('/p', { chat: true });
    assert.ok(chat.startsWith(terminal));
    assert.match(chat, /Chief screen, not in a terminal/);
    assert.match(chat, /File edits are off/);
    assert.equal(host.queuePrompt('/p').ok, false, 'no queue on this machine');
  } finally { host.close(); }
});
