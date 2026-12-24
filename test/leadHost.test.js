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
  const calls = { workStarted: [], createWorkspace: [], prepareRun: [], createTerminal: [] };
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
    onWorkStarted: (how) => calls.workStarted.push(how),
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

test('a start on a server carries the machine note after the work prompt; without startNote the prompt is unchanged', async () => {
  const NOTE = 'Machine note from Frame Server: this machine has 4 CPU cores and 7.6 GB of memory.';
  const start = async (extraAdapter) => {
    const terms = {};
    const rig = workRig({ terms, tasks: [{ id: 'task-1', title: 'Fix it', description: 'd', acceptanceCriteria: 'a', status: 'pending' }] });
    const { host, call, textTo } = await setup({ terms, projectPath: rig.P, mode: 'full-auto', extra: { ...rig.extra, ...extraAdapter } });
    try {
      const r = await call('work_start', { kind: 'task', ref: 'task-1' });
      assert.equal(r.outcome, 'started', JSON.stringify(r));
      return textTo(r.terminal).join('');
    } finally { host.close(); }
  };
  // The Mac's adapter has no startNote.
  const plain = await start({});
  assert.ok(plain.endsWith('PROMPT for task-1'), plain);
  assert.doesNotMatch(plain, /Machine note/);
  // Frame Server's has.
  const seen = [];
  const noted = await start({ startNote: (projectPath) => { seen.push(projectPath); return NOTE; } });
  assert.ok(noted.endsWith(`PROMPT for task-1 ${NOTE}`), noted);
  assert.equal(seen.length, 1, 'asked once per start');
  // A note that cannot be built never costs the prompt.
  const broken = await start({ startNote: () => { throw new Error('no os'); } });
  assert.ok(broken.endsWith('PROMPT for task-1'), broken);
  assert.ok((await start({ startNote: () => '' })).endsWith('PROMPT for task-1'));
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

test('onWorkStarted: once per start with how it was started — not for a written task, a waiting approval or a failure', async () => {
  const terms = {};
  const rig = workRig({ terms, specs: { 'demo-spec': { title: 'Demo spec', phase: 'planned' } } });
  const { host, call } = await setup({ terms, mode: 'full-auto', projectPath: rig.P, extra: rig.extra });
  const task = { title: 'Fix it', description: 'Y.', acceptanceCriteria: 'Z.' };
  try {
    await call('task_delegate', { ...task, start: false });
    assert.deepEqual(rig.calls.workStarted, []);
    const r = await call('task_delegate', task);
    assert.equal(r.outcome, 'started');
    assert.equal((await call('work_start', { kind: 'task', ref: r.task.id })).outcome, 'started');
    assert.equal((await call('work_start', { kind: 'spec', ref: 'demo-spec' })).outcome, 'started');
    assert.deepEqual(rig.calls.workStarted, ['delegate', 'task', 'spec']);
    host.setMode(rig.P, 'user-guided');
    assert.equal((await call('task_delegate', { ...task, title: 'Later', wait: 0 })).outcome, 'pending_approval');
    assert.equal(rig.calls.workStarted.length, 3);
  } finally { host.close(); }

  const bad = workRig({ terms: {}, prepareError: 'no' });
  const second = await setup({ terms: {}, mode: 'full-auto', projectPath: bad.P, extra: bad.extra });
  try {
    assert.equal((await second.call('task_delegate', task)).outcome, 'failed');
    assert.deepEqual(bad.calls.workStarted, []);
  } finally { second.host.close(); }
});

// ─── Frame Server after a restart (restore-server-sessions-on-restart) ──

test('held notes: agents coming back are not news; what happens afterwards is', async () => {
  const terms = { a: { status: 'ready', agent: null }, b: { status: 'working', agent: 'claude' } };
  const { host, textTo } = await setup({ terms });
  try {
    host.holdNotes(true);
    await sleep(50);
    terms.a = { status: 'approval', agent: 'claude', kind: 'question' };
    terms.b = { status: 'ready', agent: null };
    await sleep(60);
    terms.b = { status: 'working', agent: 'claude' };
    host.holdNotes(false);
    await sleep(250);
    assert.deepEqual(textTo('chief'), []);
    terms.b = { status: 'ready', agent: 'claude' };
    await sleep(300);
    assert.equal(textTo('chief').length, 1);
    assert.match(textTo('chief')[0], /\(b\): finished its turn/);
    assert.doesNotMatch(textTo('chief')[0], /\(a\)/);
  } finally { host.close(); }
});

test('a queue item re-tied to its agent\'s new terminal is interrupted when that terminal goes, with the reason given', async () => {
  const q = require('../src/shared/queueRules');
  let queue = q.add(q.emptyQueue(), { kind: 'task', ref: 'a', title: 'A' }, { id: 'q1', now: '2026-12-24T00:00:00Z' }).queue;
  queue = q.setState(queue, 'q1', 'running', { terminalId: 'new' }).queue;
  const extra = { queue: { load: () => queue, change: (p, fn) => { const r = fn(queue); if (r.queue) queue = r.queue; return r; } } };
  const { host } = await setup({ terms: {}, extra });
  try {
    host.queueTerminalLost('new');
    assert.equal(queue.items[0].state, 'running', 'not one of its terminals');
    host.trackQueueTerminal('new', { projectPath: '/p', itemId: 'q1' });
    host.queueTerminalLost('new', 'Its session did not come back.');
    assert.deepEqual([queue.items[0].state, queue.items[0].note], ['interrupted', 'Its session did not come back.']);
  } finally { host.close(); }
});
