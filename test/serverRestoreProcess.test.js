/**
 * A real Frame Server process, stopped, killed and started again
 * (restore-server-sessions-on-restart T06): its sessions come back with no
 * desktop connected. Everything lives in a temporary home; `claude` and
 * `codex` are stand-ins that behave as the CLIs do towards the server (the
 * files they write, how they end), and log how they were started. Skipped
 * where node-pty is not built for this Node.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const P = require('../src/shared/serverProtocol');

let noPty = false;
try {
  const t = require('node-pty').spawn('/bin/sh', ['-c', 'exit 0'], {});
  t.kill();
} catch (e) { noPty = `node-pty cannot run here: ${String(e.message).split('\n')[0]}`; }

const BOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fsr-')));
const HOME = path.join(BOX, 'h');
const STATE = path.join(HOME, '.frame-server');
const PROJECT = path.join(BOX, 'app');
const WORKSPACE = path.join(BOX, 'app-w1');
const BIN = path.join(BOX, 'bin');
const RUNS = path.join(BOX, 'runs.log');

const FAKE = `#!${process.execPath}
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const tool = path.basename(process.argv[1]), args = process.argv.slice(2);
const at = args.findIndex((a) => a === '--resume' || a === 'resume');
const id = at >= 0 ? args[at + 1] : crypto.randomUUID();
const now = new Date();
const write = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
let own = null;
if (tool === 'claude') {
  own = path.join(process.env.HOME, '.claude/sessions', process.pid + '.json');
  write(own, JSON.stringify({ pid: process.pid, sessionId: id, cwd: process.cwd(), kind: 'interactive', startedAt: Date.now() }));
  const t = path.join(process.env.HOME, '.claude/projects/x', id + '.jsonl');
  if (!fs.existsSync(t)) write(t, '{}\\n');
} else if (at < 0) {
  const p2 = (n) => String(n).padStart(2, '0');
  write(path.join(process.env.HOME, '.codex/sessions', String(now.getFullYear()), p2(now.getMonth() + 1), p2(now.getDate()), 'rollout-x-' + id + '.jsonl'),
    JSON.stringify({ timestamp: now.toISOString(), type: 'session_meta', payload: { id, timestamp: now.toISOString(), cwd: process.cwd(), source: 'cli' } }) + '\\n');
}
fs.appendFileSync(${JSON.stringify(RUNS)}, JSON.stringify({ tool, id, args, cwd: process.cwd(), resumed: at >= 0 }) + '\\n');
const end = () => { if (own) fs.rmSync(own, { force: true }); process.exit(0); };
for (const s of ['SIGHUP', 'SIGTERM', 'SIGINT']) process.on(s, end);
process.stdin.on('data', (d) => { fs.appendFileSync(${JSON.stringify(RUNS)}, JSON.stringify({ tool, id, input: String(d) }) + '\\n'); if (String(d).includes('/exit')) end(); });
process.stdin.on('end', end);
setInterval(() => {}, 1000);
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}\n${output}`);
    await sleep(100);
  }
}
const runs = () => { try { return fs.readFileSync(RUNS, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (_) { return []; } };
const starts = () => runs().filter((r) => r.args);
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(STATE, 'session-restore.json'), 'utf8')).projects[PROJECT] || null; } catch (_) { return null; } };

let server = null;
let output = '';
async function boot() {
  output = '';
  const env = { PATH: `${BIN}:${process.env.PATH}`, HOME, SHELL: '/bin/bash', TERM: 'xterm-256color', FRAME_SERVER_PROJECTS: path.join(BOX, 'projects'), BASH_SILENCE_DEPRECATION_WARNING: '1' };
  server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server', 'index.js')], { env, cwd: BOX, stdio: ['ignore', 'pipe', 'pipe'] });
  const mine = server;
  for (const s of [server.stdout, server.stderr]) s.on('data', (d) => { output += d; });
  await until('the server is up', () => output.includes('listening on') || (mine.exitCode !== null && Promise.reject(new Error(output))));
}
async function end(signal) {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill(signal);
  await gone;
  server = null;
}
function connect() {
  const c = JSON.parse(fs.readFileSync(path.join(STATE, 'connection.json'), 'utf8'));
  const url = c.socket ? `ws+unix://${c.socket}:/` : `ws://127.0.0.1:${c.port}/`;
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${c.token}` } });
  const open = new Map();
  let n = 0;
  return new Promise((resolve, reject) => {
    ws.on('error', reject);
    ws.on('message', (d) => {
      const m = P.decode(d.toString()).msg;
      if (m.type === 'hello') {
        ws.send(P.encode(P.hello(c.frameVersion)));
        return resolve({
          call: (method, params) => new Promise((ok, no) => { const id = String(++n); open.set(id, { ok, no }); ws.send(P.encode(P.request(id, method, params))); }),
          close: () => ws.close()
        });
      }
      const w = open.get(m.id);
      if (!w) return undefined;
      open.delete(m.id);
      return m.error ? w.no(new Error(m.error.message || m.error)) : w.ok(m.result);
    });
  });
}

after(async () => {
  if (server) await end('SIGKILL');
  await sleep(200);
  fs.rmSync(BOX, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('stop, kill and crash loop: what a real server brings back', { skip: noPty, timeout: 100000 }, async () => {
  for (const d of [PROJECT, WORKSPACE, BIN, path.join(HOME, '.frame')]) fs.mkdirSync(d, { recursive: true });
  for (const f of ['claude', 'codex']) fs.writeFileSync(path.join(BIN, f), FAKE, { mode: 0o755 });
  fs.writeFileSync(path.join(HOME, '.bash_profile'), `export PATH=${BIN}:$PATH\n`);
  fs.writeFileSync(path.join(HOME, '.bashrc'), `export PATH=${BIN}:$PATH\n`);
  fs.writeFileSync(path.join(HOME, '.frame', 'workspaces.json'), JSON.stringify({ version: '1.0', activeWorkspace: 'default', workspaces: { default: { name: 'Default Workspace', projects: [
    { path: PROJECT, name: 'app', workspaces: [{ id: 'w1', slug: 'w1', path: WORKSPACE, branch: 'ws/w1', status: 'active' }] }
  ] } } }));

  // ── A first run: a Chief, Claude in main, Codex in a workspace; one agent exited, one terminal closed. ──
  await boot();
  let c = await connect();
  const info = await c.call('server.info', {});
  assert.equal(info.restoresSessions, true);
  const open = async (opts, text) => {
    const { terminalId } = await c.call('terminals.create', { projectPath: PROJECT, cwd: PROJECT, ...opts });
    const before = starts().length;
    await sleep(700);
    await c.call('terminals.input', { terminalId, data: `${text || (await c.call('lead.start', { terminalId })).command}\r` });
    await until(`${text || 'the Chief'} runs`, () => starts().length > before);
    return { terminalId, id: starts()[before].id };
  };
  await c.call('lead.mode', { projectPath: PROJECT, mode: 'full-auto' });
  const chief = await open({ lead: true });
  const claude = await open({}, 'claude');
  const codex = await open({ workspaceId: 'w1', cwd: WORKSPACE }, 'codex');
  const exited = await open({}, 'claude');
  const closed = await open({}, 'claude');
  await until('all five are recorded', () => saved() && saved().chief && saved().sessions.length === 4);
  await c.call('terminals.input', { terminalId: exited.terminalId, data: '/exit\r' });
  await c.call('terminals.destroy', { terminalId: closed.terminalId });
  const want = [claude.id, codex.id].sort();
  const kept = () => { const r = saved(); return !!r && r.chief && r.chief.sessionId === chief.id && JSON.stringify(r.sessions.map((s) => s.sessionId).sort()) === JSON.stringify(want); };
  await until('the ended ones are forgotten', kept);
  c.close();

  // ── A clean stop, then a start with nobody connected. ──
  await end('SIGTERM');
  assert.ok(kept(), 'the stop itself forgets nothing');
  const count = starts().length;
  await boot();
  await until('the sessions are back', () => starts().length === count + 3);
  const back = starts().slice(count);
  assert.deepEqual(back.map((r) => [r.tool, r.resumed]), [['claude', true], ['claude', true], ['codex', true]]);
  assert.equal(back[0].id, chief.id, 'the Chief first');
  assert.ok(back[0].args.includes('--mcp-config') && fs.existsSync(back[0].args[back[0].args.indexOf('--mcp-config') + 1]), 'with Frame\'s tools');
  assert.deepEqual(back.slice(1).map((r) => [r.id, r.cwd]).sort(), [[claude.id, PROJECT], [codex.id, WORKSPACE]].sort());
  c = await connect();
  const list = await c.call('terminals.list', {});
  assert.equal(list.length, 3);
  assert.equal(list.filter((t) => t.lead).length, 1);
  assert.equal(list.find((t) => t.cwd === WORKSPACE).workspaceId, 'w1');
  assert.equal(await c.call('lead.mode', { projectPath: PROJECT }), 'full-auto');
  assert.equal((await c.call('lead.pending', { projectPath: PROJECT })).length, 1);
  await until('the restore is over', () => output.includes(`codex session ${codex.id} is back`));
  assert.equal(starts().length, count + 3, 'nothing started twice');
  assert.deepEqual(runs().filter((r) => r.input && !r.input.includes('/exit')), [], 'nothing was typed to an agent');
  c.close();

  // ── Killed; a desktop connects at once. ──
  await end('SIGKILL');
  await boot();
  c = await connect();
  const early = await c.call('terminals.list', {});
  assert.equal(early.length, 3, 'all there before the first of them is resumed');
  await assert.rejects(c.call('lead.start', { terminalId: early.find((t) => t.lead).terminalId }), /bringing this Chief back/);
  await until('back after a kill', () => starts().length === count + 6);
  assert.equal((await c.call('terminals.list', {})).length, 3);
  c.close();

  // ── Killed twice more: no more resuming by itself. ──
  await end('SIGKILL');
  await boot();
  await end('SIGKILL');
  assert.ok(kept(), 'killed in the middle of a restore: nothing lost');
  const before = starts().length;
  await boot();
  await until('the server says so', () => output.includes('not resumed'));
  c = await connect();
  const held = await c.call('terminals.list', {});
  assert.equal(held.length, 3);
  await until('the command waits in the terminal', async () => (await c.call('terminals.attach', { terminalId: held.find((t) => t.cwd === WORKSPACE).terminalId })).screen.includes(`codex resume ${codex.id}`));
  assert.equal(starts().length, before);
  assert.ok((await c.call('lead.start', { terminalId: held.find((t) => t.lead).terminalId })).command.includes(`--resume ${chief.id}`), 'Start Chief continues the conversation');
  c.close();
  await end('SIGTERM');
});
