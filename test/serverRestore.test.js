/**
 * Restoring after a Frame Server restart (restore-server-sessions-on-restart
 * T05): the run over a fake terminal layer, with the real session record on
 * disk. serverRestoreProcess.test.js runs the real server.
 */
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'frame-restore-')));
process.env.HOME = path.join(BOX, 'home');
fs.mkdirSync(process.env.HOME, { recursive: true });
after(() => fs.rmSync(BOX, { recursive: true, force: true }));

// Its folder watcher would keep this process alive; nothing here reports by hook.
require('../src/main/fsSafe').safeWatch = () => null;
const registry = require('../src/main/projectRegistry');
const { toServerId, toLocalId } = require('../src/server/terminals');
const queueStore = require('../src/main/queueStore');
const q = require('../src/shared/queueRules');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const id = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`;
const TIMING = { shellReadyMs: 40, shellBusyMs: 150, startMs: 60, settleMs: 30, pollMs: 5, probeMs: 15, endDelayMs: 30 };

let n = 0;
let home;
let P; // the project
let W; // its open workspace w1
beforeEach(() => {
  home = path.join(BOX, `server-${++n}`);
  P = path.join(BOX, `project-${n}`);
  W = path.join(BOX, `project-${n}-w1`);
  for (const d of [home, P, W]) fs.mkdirSync(d);
  const list = [{ path: P, name: 'app', workspaces: [
    { id: 'w1', slug: 'w1', path: W, branch: 'ws/w1', status: 'active' },
    { id: 'w2', slug: 'w2', path: W, branch: 'ws/w2', status: 'archived', archivedAt: 1 }
  ] }];
  registry.getProjects = () => list;
  registry.getWorkspaceRecords = (p) => (list.find((x) => x.path === p) || { workspaces: [] }).workspaces;
});

const transcript = (k) => { const f = path.join(home, `t${k}.jsonl`); fs.writeFileSync(f, '{}\n'); return f; };
const saved = (k, extra = {}) => ({ tool: 'claude', sessionId: id(k), transcriptPath: transcript(k), cwd: P, name: null, workspaceId: 'main', ...extra });
function writeRecord(projects) {
  storeName = fs.readFileSync(require.resolve('../src/main/sessionRestore'), 'utf8').match(/STORE_FILE = .([^']+)./)[1];
  const out = {};
  for (const [k, v] of Object.entries(projects)) out[k] = { savedAt: 1, activeSessionId: null, sessions: [], ...v };
  const { normalizeStore } = require('../src/main/sessionRestoreStore');
  fs.writeFileSync(path.join(home, storeName), JSON.stringify({ ...normalizeStore(null), projects: out }));
}
let storeName = null;
const record = (key = P) => JSON.parse(fs.readFileSync(path.join(home, storeName), 'utf8')).projects[key];

/** A fake server: terminals whose CLI comes up or not, by session id. */
function rig({ fails = [], version = '1', onCreate = null } = {}) {
  delete require.cache[require.resolve('../src/main/sessionRestore')];
  const sr = require('../src/main/sessionRestore');
  delete require.cache[require.resolve('../src/server/restore')];
  const terms = new Map(); // local id → state
  const log = [];
  const exits = [];
  let seq = 0;
  const pty = {
    hasTerminal: (l) => terms.has(l),
    getLastUserInputAt: (l) => (terms.get(l) || {}).input || null,
    pasteMode: (l) => terms.get(l).prompt,
    getForegroundPid: async (l) => (terms.get(l) || {}).front || null,
    agentStatus: (l) => ({ status: terms.get(l).front ? 'working' : 'ready', agent: null }),
    writeToTerminal(l, data) {
      log.push(['type', l, data]);
      const t = terms.get(l);
      if (data.endsWith('\r') && !fails.some((k) => data.includes(id(k)))) t.front = 900 + seq;
    },
    onTerminalExit: (fn) => exits.push(fn)
  };
  const terminals = {
    ptyManager: pty,
    restoreTerminal(o) {
      if (onCreate) onCreate(o);
      const local = `term-${++seq}`;
      terms.set(local, { ...o, prompt: true });
      log.push(['open', local]);
      sr.registerTerminal(local, { projectPath: o.projectPath, workspaceId: o.workspaceId, lead: o.lead });
      const place = o.place && { ...o.place, terminalId: toServerId(local) };
      if (place) sr.setPlace(local, { key: place.home ? '~home' : null, place });
      return toServerId(local);
    },
    probeList: () => [...terms.keys()].map((l) => ({ terminalId: l, shellPid: 1, cwd: P, known: sr.sessionOf(l) }))
  };
  const lead = {
    coming: new Set(), held: null, lost: [], tracked: [], qlost: [],
    holdNotes(on) { this.held = on; log.push(['notes', on ? 'held' : 'free']); },
    setComingBack(t, on) { if (on) this.coming.add(toLocalId(t)); else this.coming.delete(toLocalId(t)); },
    async resumeChief(t, s) { sr.chiefStarted(toLocalId(t), P, s); return { command: `claude --resume ${s.sessionId} --mcp-config x` }; },
    chiefLost(t) { this.lost.push(toLocalId(t)); sr.chiefStopped(toLocalId(t)); },
    trackQueueTerminal(t, it) { this.tracked.push([toLocalId(t), it.itemId]); },
    queueTerminalLost(t, note) { this.qlost.push([toLocalId(t), note]); }
  };
  const probe = { found: [], look: async () => probe.found };
  const restore = require('../src/server/restore').setup({ terminals, lead, home, version, timing: TIMING, probe });
  const close = (l) => { terms.delete(l); sr.onClose(l); exits.forEach((fn) => fn(l)); };
  return { restore, terms, log, lead, sr, probe, close, typed: () => log.filter((e) => e[0] === 'type').map((e) => [e[1], e[2]]) };
}

test('every terminal is open before anything is typed; the Chief first, then one session at a time', async () => {
  writeRecord({ [P]: { chief: { sessionId: id(1), transcriptPath: transcript(1) }, sessions: [saved(2, { name: 'Login' }), saved(3, { tool: 'codex', cwd: W, workspaceId: 'w1' })] } });
  const r = rig();
  r.restore.open();
  assert.deepEqual(r.log.map((e) => e[0]), ['open', 'open', 'open']);
  assert.deepEqual([...r.lead.coming], ['term-1'], 'Start Chief is refused meanwhile');
  assert.equal(record().sessions.length, 2, 'a crash here loses nothing');
  assert.equal(record().chief.sessionId, id(1));
  await r.restore.run();
  assert.deepEqual(r.typed(), [
    ['term-1', `claude --resume ${id(1)} --mcp-config x\r`],
    ['term-2', `claude --resume ${id(2)}\r`],
    ['term-3', `codex resume ${id(3)}\r`]
  ]);
  assert.deepEqual(r.log.filter((e) => e[0] === 'notes').map((e) => e[1]), ['held', 'free']);
  assert.equal(r.lead.coming.size, 0);
  const t = [...r.terms.values()];
  assert.deepEqual([t[0].lead, t[0].cwd, t[1].name, t[2].workspaceId, t[2].cwd], [true, P, 'Login', 'w1', W]);
  assert.deepEqual([record().chief.sessionId, ...record().sessions.map((s) => s.sessionId)], [id(1), id(2), id(3)]);
  r.restore.stop();
});

test('not brought back: an archived workspace, a missing folder, a project that is gone', async () => {
  const gone = path.join(BOX, 'gone');
  writeRecord({ [P]: { sessions: [saved(1, { workspaceId: 'w2', cwd: W }), saved(2, { cwd: gone }), saved(3)] }, [gone]: { sessions: [saved(4, { cwd: gone })] } });
  const r = rig();
  r.restore.open();
  await r.restore.run();
  assert.deepEqual(r.typed().map((t) => t[1]), [`claude --resume ${id(3)}\r`]);
  assert.equal(record(gone), undefined);
  assert.deepEqual(record().sessions.map((s) => s.sessionId), [id(3)]);
  r.restore.stop();
});

test('a resume that fails leaves its terminal and is forgotten, the Chief\'s too', async () => {
  writeRecord({ [P]: { chief: { sessionId: id(1), transcriptPath: transcript(1) }, sessions: [saved(2), saved(3)] } });
  const r = rig({ fails: [1, 2] });
  r.restore.open();
  await r.restore.run();
  assert.equal(r.terms.size, 3);
  assert.deepEqual(r.lead.lost, ['term-1']);
  assert.equal(r.lead.coming.size, 0, 'Start Chief works again');
  assert.equal(record().chief, undefined);
  assert.deepEqual(record().sessions.map((s) => s.sessionId), [id(3)]);
  r.restore.stop();
});

test('a terminal the user types in, or closes, before its turn is left alone', async () => {
  writeRecord({ [P]: { sessions: [saved(1), saved(2), saved(3)] } });
  const r = rig();
  r.restore.open();
  r.terms.get('term-1').input = Date.now();
  r.close('term-2');
  await r.restore.run();
  assert.deepEqual(r.typed(), [['term-3', `claude --resume ${id(3)}\r`]]);
  await sleep(50);
  assert.deepEqual(record().sessions.map((s) => s.sessionId), [id(3)]);
  r.restore.stop();
});

test('closing the terminal of a Chief still to come back is a no to it', async () => {
  writeRecord({ [P]: { chief: { sessionId: id(1), transcriptPath: transcript(1) }, sessions: [saved(2)] } });
  const r = rig();
  r.restore.open();
  r.close('term-1');
  await r.restore.run();
  await sleep(50);
  assert.equal(record().chief, undefined);
  assert.equal(record().sessions.length, 1);
  r.restore.stop();
});

test('a server that keeps crashing types the commands without running them, and keeps the Chief for Start Chief', async () => {
  writeRecord({ [P]: { chief: { sessionId: id(1), transcriptPath: transcript(1) }, sessions: [saved(2)] } });
  for (let i = 0; i < 3; i++) { const r = rig(); r.restore.open(); await r.restore.run(); } // never stopped
  const r = rig();
  r.restore.open();
  assert.equal(r.lead.coming.size, 0);
  await r.restore.run();
  assert.deepEqual(r.typed(), [['term-2', `claude --resume ${id(2)}`]]);
  assert.equal(r.sr.savedChief(P).sessionId, id(1));
  assert.equal(record().chief.sessionId, id(1));
  assert.equal(record().sessions.length, 1, 'still there after the next restart');
  r.restore.stop(); // clean: the next start resumes again
  const next = rig();
  next.restore.open();
  await next.restore.run();
  assert.equal(next.typed().length, 2);
  next.restore.stop();
});

test('a home terminal and a queue item come back as what they were; the item follows its agent', async () => {
  let queue = q.add(q.emptyQueue(), { kind: 'task', ref: 'a', title: 'A' }, { id: 'q1', now: '2026-12-24T00:00:00Z' }).queue;
  queue = q.setState(queue, 'q1', 'running', { terminalId: 'srv-aaaaaa-4' }).queue;
  queueStore.save(P, queue);
  writeRecord({
    [P]: { sessions: [saved(1, { place: { terminalId: 'srv-aaaaaa-4', queue: true, name: 'T1' } })] },
    '~home': { sessions: [saved(2, { cwd: process.env.HOME, place: { terminalId: 'srv-aaaaaa-5', home: true, homeFor: '/Users/me/app' } })] }
  });
  const r = rig({ fails: [1] });
  r.restore.open();
  const local = r.log.find((e) => e[0] === 'open' && r.terms.get(e[1]).projectPath === P)[1];
  assert.equal(queueStore.load(P).items[0].terminalId, toServerId(local));
  assert.deepEqual(r.lead.tracked, [[local, 'q1']]);
  const homeTerm = [...r.terms.values()].find((t) => t.projectPath === null);
  assert.equal(homeTerm.place.homeFor, '/Users/me/app');
  await r.restore.run();
  assert.equal(r.lead.qlost[0][0], local);
  assert.match(r.lead.qlost[0][1], /did not come back/);
  assert.equal(record('~home').sessions[0].sessionId, id(2));
  r.restore.stop();
});

test('broken files and a terminal that cannot be opened never stop the server from starting', async () => {
  writeRecord({ [P]: { sessions: [saved(1), saved(2)] } });
  fs.writeFileSync(path.join(home, 'session-boot.json'), '{"running":');
  let first = true;
  const r = rig({ onCreate: () => { if (first) { first = false; throw new Error('posix_spawnp failed.'); } } });
  r.restore.open();
  await r.restore.run();
  assert.equal(r.typed().length, 1);
  r.restore.stop();
  fs.writeFileSync(path.join(home, storeName), 'not json');
  fs.rmSync(path.join(home, `${storeName}.bak`), { force: true });
  const r2 = rig();
  r2.restore.open();
  await r2.restore.run();
  assert.deepEqual(r2.log, []);
  r2.restore.stop();
});

test('what the probe finds is recorded; an agent that ends with the server stays recorded, one that exits earlier does not', async () => {
  writeRecord({});
  const r = rig();
  r.restore.open();
  r.restore.run();
  r.terms.set('term-9', { front: 7 });
  r.sr.registerTerminal('term-9', { projectPath: P });
  r.probe.found = [{ terminalId: 'term-9', tool: 'claude', pid: 7, pids: [7], sessionId: id(5), transcriptPath: transcript(5), cwd: P }];
  await sleep(40);
  assert.equal(record().sessions[0].sessionId, id(5));
  r.probe.found = [];
  r.sr.onForeground('term-9', 'claude', 'bash');
  r.sr.onForeground('term-9', 'bash', 'bash');
  assert.equal(record().sessions.length, 1, 'not yet');
  await sleep(50);
  assert.equal(record(), undefined);
  r.probe.found = [{ terminalId: 'term-9', tool: 'claude', pid: 8, pids: [8], sessionId: id(6), transcriptPath: transcript(6), cwd: P }];
  await sleep(40);
  r.sr.onClose('term-9'); // SIGTERM to the whole service
  r.restore.stop();
  r.sr.freeze();
  await sleep(50);
  assert.equal(record().sessions[0].sessionId, id(6));
});
