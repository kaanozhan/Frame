/**
 * Which session runs in which terminal, without a hook
 * (restore-server-sessions-on-restart T02): fixture `ps` tables, Claude pid
 * files and Codex rollouts in a temporary home. A session that cannot be told
 * must come back as nothing, never as somebody else's.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../src/server/sessionProbe');

const BOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'frame-probe-')));
after(() => fs.rmSync(BOX, { recursive: true, force: true }));
const claudeDir = path.join(BOX, 'claude');
const codexDir = path.join(BOX, 'codex');
const REPO = path.join(BOX, 'repo');
fs.mkdirSync(path.join(claudeDir, 'sessions'), { recursive: true });
fs.mkdirSync(REPO);

const NOW = Date.parse('2026-12-24T12:00:00Z');
const id = (n) => `${String(n).padStart(8, '0')}-1111-7222-8333-444444444444`;
const etime = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
/** A shell with a job in front: rows of the shell and the job's processes. */
const job = (shell, pid, ageSec, ...args) => [`${shell} ${shell} ${pid} 01:00:00 -zsh`, ...args.map((a, i) => `${pid + i} ${pid} ${pid} ${etime(ageSec)} ${a}`)].join('\n');
const term = (n, shellPid, known = null) => ({ terminalId: `term-${n}`, shellPid, cwd: REPO, known });
let table = '';
const newProbe = () => P.createProbe({ ps: async () => table, now: () => NOW, claudeDir, codexDir });

function claudeSession(pid, sessionId, extra = {}) {
  fs.writeFileSync(path.join(claudeDir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, cwd: REPO, kind: 'interactive', startedAt: NOW - 60000, ...extra }));
}
function rollout(n, agoSec, extra = {}) {
  const day = P.dayFolders(NOW - agoSec * 1000, NOW)[0];
  const dir = path.join(codexDir, 'sessions', day);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-x-${id(n)}.jsonl`);
  const at = new Date(NOW - agoSec * 1000).toISOString();
  fs.writeFileSync(file, `${JSON.stringify({ timestamp: at, type: 'session_meta', payload: { id: id(n), timestamp: at, cwd: REPO, source: 'cli', ...extra } })}\n{}\n`);
  return file;
}
const resetCodex = () => fs.rmSync(codexDir, { recursive: true, force: true });

test('etime and the table are read; anything else is dropped', () => {
  assert.equal(P.parseEtime('00:07'), 7000);
  assert.equal(P.parseEtime('01:02:03'), 3723000);
  assert.equal(P.parseEtime('2-01:00:00'), 49 * 3600000);
  assert.equal(P.parseEtime('soon'), null);
  assert.deepEqual(P.parseTable('  12  12  -1  00:01 /sbin/launchd x y\nPID PGID\n'), [{ pid: 12, pgid: 12, tpgid: -1, age: 1000, args: '/sbin/launchd x y' }]);
});

test('Codex command lines: the binary or its npm wrapper, only where a conversation runs', () => {
  assert.deepEqual(P.codexCommand('codex'), { resumeId: null });
  assert.deepEqual(P.codexCommand('node /usr/lib/node_modules/@openai/codex/bin/codex.js --yolo'), { resumeId: null });
  assert.deepEqual(P.codexCommand(`/opt/codex resume ${id(1)}`), { resumeId: id(1) });
  assert.deepEqual(P.codexCommand('codex fix the login'), { resumeId: null });
  for (const no of ['codex exec do it', 'codex login', 'codex app-server', 'vim codex', 'node server.js', '']) assert.equal(P.codexCommand(no), null, no);
});

test('Claude: the pid file of the foreground job names the session, and follows /clear', async () => {
  const probe = newProbe();
  table = job(10, 20, 60, 'claude');
  claudeSession(20, id(1));
  const [got] = await probe.look([term(1, 10)]);
  assert.deepEqual({ ...got, transcriptPath: null }, { terminalId: 'term-1', pids: [20], tool: 'claude', pid: 20, sessionId: id(1), transcriptPath: null, cwd: REPO });
  assert.match(got.transcriptPath, new RegExp(`${id(1)}\\.jsonl$`));
  claudeSession(20, id(2));
  assert.equal((await probe.look([term(1, 10)]))[0].sessionId, id(2));
});

test('Claude: a transcript kept under another folder is found', async () => {
  const other = path.join(claudeDir, 'projects', '-elsewhere');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, `${id(3)}.jsonl`), '{}\n');
  table = job(10, 21, 60, 'claude');
  claudeSession(21, id(3));
  assert.equal((await newProbe().look([term(1, 10)]))[0].transcriptPath, path.join(other, `${id(3)}.jsonl`));
});

test('Claude: nothing for a shell prompt, a background claude, a one-shot run or a stale pid file', async () => {
  const probe = newProbe();
  claudeSession(22, id(4));
  table = '10 10 10 01:00:00 -zsh\n22 22 10 00:60 claude'; // not in front
  assert.deepEqual(await probe.look([term(1, 10)]), []);
  table = job(10, 23, 60, 'claude -p hi');
  claudeSession(23, id(5), { kind: 'print' });
  assert.deepEqual(await probe.look([term(1, 10)]), []);
  table = job(10, 24, 5, 'some-tool'); // started long after the file was written
  claudeSession(24, id(6), { startedAt: NOW - 3600000 });
  assert.deepEqual(await probe.look([term(1, 10)]), []);
  table = '';
  assert.deepEqual(await probe.look([term(1, 10)]), [], 'ps failed');
});

test('Codex alone in its folder: its newest thread, so /new is followed', async () => {
  resetCodex();
  const probe = newProbe();
  rollout(9, 4000); // an earlier conversation
  rollout(8, 90, { cwd: '/somewhere/else' });
  rollout(7, 80, { thread_source: 'subagent' });
  rollout(6, 70, { source: 'exec' });
  table = job(10, 30, 100, 'node /x/bin/codex.js', '/x/vendor/codex');
  assert.deepEqual(await probe.look([term(1, 10)]), [], 'no message yet: nothing to come back to');
  const file = rollout(1, 98);
  const [got] = await probe.look([term(1, 10)]);
  assert.deepEqual([got.sessionId, got.transcriptPath, got.pids], [id(1), file, [30, 31]]);
  rollout(2, 10);
  assert.equal((await probe.look([term(1, 10)]))[0].sessionId, id(2));
});

test('Codex with company: each gets the thread that began with it, and nobody a neighbour\'s', async () => {
  resetCodex();
  const probe = newProbe();
  rollout(1, 299); rollout(2, 99);
  const a = job(10, 30, 300, 'codex');
  const b = job(11, 40, 100, 'codex');
  table = `${a}\n${b}`;
  const both = Object.fromEntries((await probe.look([term(1, 10), term(2, 11)])).map((f) => [f.terminalId, f.sessionId]));
  assert.deepEqual(both, { 'term-1': id(1), 'term-2': id(2) });
  // The second ended: its thread is newer than the first's, and still not the first's.
  table = a;
  assert.equal((await probe.look([term(1, 10)]))[0].sessionId, id(1));
});

test('Codex: two started together, or a thread of another terminal, are not guessed', async () => {
  resetCodex();
  rollout(1, 99); rollout(2, 97);
  table = `${job(10, 30, 100, 'codex')}\n${job(11, 40, 98, 'codex')}`;
  assert.deepEqual(await newProbe().look([term(1, 10), term(2, 11)]), []);
  assert.equal(P.pickRollout({ startedAt: 0, cwd: '/r' }, [{ sessionId: id(1), cwd: '/r', createdAt: 5 }], { taken: new Set([id(1)]) }), null);
});

test('Codex resumed: the id on its command line, until a newer thread', () => {
  const old = { sessionId: id(1), cwd: '/r', createdAt: 5 };
  const proc = { startedAt: 100000, cwd: '/r', resumeId: id(1) };
  assert.equal(P.pickRollout(proc, [old]), old);
  assert.equal(P.pickRollout(proc, [old], { peers: [99000] }), old);
  const next = { sessionId: id(2), cwd: '/r', createdAt: 200000 };
  assert.equal(P.pickRollout(proc, [old, next]), next);
});
