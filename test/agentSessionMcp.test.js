/**
 * session-mcp.js — an agent session's stdio MCP relay (agent-chat-sessions T03).
 *
 * Spawns the real script against a stub host on a local socket and speaks
 * MCP to it the way Claude Code does. Pinned: initialize, tools/list and
 * tools/call reach the host with the session's token; a host error comes
 * back as an isError result; a call waits for a slow answer (a person
 * deciding a permission); an unreachable host is reported, not hung on; and
 * the copy the session host materializes next to leadProtocol.js runs too.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const P = require('../src/shared/leadProtocol');

const SCRIPT = path.join(__dirname, '../src/templates/agentSession/session-mcp.js');
const PROTOCOL = path.join(__dirname, '../src/shared/leadProtocol.js');
const TOKEN = 'session-token-1';

function sockPath(tag) {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\frame-session-test-${process.pid}-${tag}`
    : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-')), 's.sock');
}

/** A host that answers like the session host, recording what it received. */
function stubHost(file, { delayMs = 0 } = {}) {
  const seen = [];
  const server = net.createServer((c) => {
    c.setEncoding('utf8');
    const r = P.createLineReader((msg) => {
      seen.push(msg);
      const reply = (res) => setTimeout(() => c.write(P.encode(res)), delayMs);
      if (!P.tokensEqual(msg.token, TOKEN)) return reply(P.hostError(msg.id, 'unauthorized', 'bad token'));
      if (msg.type === 'hello') return reply(P.hostOk(msg.id, { name: 'frame-session', version: '1.0.0' }));
      if (msg.type === 'list') return reply(P.hostOk(msg.id, [{ name: 'lookup', description: 'Look up', inputSchema: { type: 'object', properties: {} } }]));
      if (msg.tool === 'broken') return reply(P.hostError(msg.id, 'failed', 'the host could not answer'));
      if (msg.tool === 'permission_prompt') return reply(P.hostOk(msg.id, JSON.stringify({ behavior: 'allow', updatedInput: msg.args.input })));
      return reply(P.hostOk(msg.id, `answer for ${msg.args.key}`));
    });
    c.on('data', (d) => r.feed(d));
  });
  return new Promise((resolve) => server.listen(file, () => resolve({ server, seen })));
}

/** Run the relay, send `requests`, collect one response per request id. */
function runMcp(env, requests, script = SCRIPT) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = new Map();
    const want = requests.filter((r) => r.id !== undefined).length;
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timeout; got ${[...out.keys()]}`)); }, 8000);
    const reader = P.createLineReader((msg) => {
      out.set(msg.id, msg);
      if (out.size >= want) { clearTimeout(timer); child.stdin.end(); }
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => reader.feed(d));
    child.on('exit', () => resolve(out));
    for (const r of requests) child.stdin.write(P.encode({ jsonrpc: '2.0', ...r }));
  });
}

test('initialize, tools/list and tools/call reach the host with the session token', async () => {
  const file = sockPath('a');
  const { server, seen } = await stubHost(file);
  try {
    const out = await runMcp({ FRAME_SESSION_SOCKET: file, FRAME_SESSION_TOKEN: TOKEN }, [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code' } } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list', params: {} },
      { id: 3, method: 'tools/call', params: { name: 'lookup', arguments: { key: 'alpha' } } },
      { id: 4, method: 'tools/call', params: { name: 'broken', arguments: {} } },
      { id: 5, method: 'tools/call', params: { name: 'permission_prompt', arguments: { tool_name: 'Write', input: { file_path: '/tmp/x' }, tool_use_id: 'toolu_1' } } },
      { id: 6, method: 'ping' },
      { id: 7, method: 'resources/list' },
    ]);
    const init = out.get(1).result;
    assert.equal(init.protocolVersion, '2025-06-18');
    assert.deepEqual(init.serverInfo, { name: 'frame-session', version: '1.0.0' });
    assert.equal(init.instructions, undefined, 'a session carries no server instructions; the host prompt is the first message');
    assert.deepEqual(out.get(2).result.tools.map((t) => t.name), ['lookup']);
    assert.deepEqual(out.get(3).result, { content: [{ type: 'text', text: 'answer for alpha' }] }, 'a string answer is the tool result as is');
    assert.equal(out.get(4).result.isError, true);
    assert.match(out.get(4).result.content[0].text, /^failed: the host could not answer/);
    assert.deepEqual(JSON.parse(out.get(5).result.content[0].text), { behavior: 'allow', updatedInput: { file_path: '/tmp/x' } });
    assert.deepEqual(out.get(6).result, {});
    assert.equal(out.get(7).error.code, P.RPC.METHOD_NOT_FOUND);
    const calls = seen.filter((m) => m.type === 'call');
    assert.deepEqual(calls.map((m) => [m.tool, m.args]), [
      ['lookup', { key: 'alpha' }],
      ['broken', {}],
      ['permission_prompt', { tool_name: 'Write', input: { file_path: '/tmp/x' }, tool_use_id: 'toolu_1' }],
    ]);
    assert.ok(seen.every((m) => m.token === TOKEN), 'every host request carries the token');
  } finally {
    server.close();
  }
});

test('a call waits as long as the host takes to answer', async () => {
  const file = sockPath('slow');
  const { server } = await stubHost(file, { delayMs: 600 });
  try {
    const started = Date.now();
    const out = await runMcp({ FRAME_SESSION_SOCKET: file, FRAME_SESSION_TOKEN: TOKEN }, [
      { id: 1, method: 'tools/call', params: { name: 'permission_prompt', arguments: { tool_name: 'Bash', input: { command: 'ls' } } } },
    ]);
    assert.ok(Date.now() - started >= 600);
    assert.equal(JSON.parse(out.get(1).result.content[0].text).behavior, 'allow');
  } finally {
    server.close();
  }
});

test('a wrong token is refused by the host and surfaces as an error result', async () => {
  const file = sockPath('b');
  const { server } = await stubHost(file);
  try {
    const out = await runMcp({ FRAME_SESSION_SOCKET: file, FRAME_SESSION_TOKEN: 'wrong' }, [
      { id: 1, method: 'tools/call', params: { name: 'lookup', arguments: {} } },
    ]);
    assert.equal(out.get(1).result.isError, true);
    assert.match(out.get(1).result.content[0].text, /^unauthorized/);
  } finally {
    server.close();
  }
});

test('an unreachable host is reported, not hung on', async () => {
  const out = await runMcp({ FRAME_SESSION_SOCKET: sockPath('nobody'), FRAME_SESSION_TOKEN: TOKEN }, [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { id: 2, method: 'tools/call', params: { name: 'lookup' } },
  ]);
  assert.match(out.get(1).result.instructions, /not reachable/);
  assert.doesNotMatch(out.get(1).result.instructions, /Chief/, 'the session relay speaks for no host feature');
  assert.equal(out.get(2).result.isError, true);
  assert.match(out.get(2).result.content[0].text, /^unreachable/);
});

test('the materialized copy runs beside its own leadProtocol.js', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-relay-'));
  fs.copyFileSync(SCRIPT, path.join(dir, 'session-mcp.js'));
  fs.copyFileSync(PROTOCOL, path.join(dir, 'leadProtocol.js'));
  const file = sockPath('copy');
  const { server } = await stubHost(file);
  try {
    const out = await runMcp({ FRAME_SESSION_SOCKET: file, FRAME_SESSION_TOKEN: TOKEN }, [
      { id: 1, method: 'tools/list', params: {} },
    ], path.join(dir, 'session-mcp.js'));
    assert.deepEqual(out.get(1).result.tools.map((t) => t.name), ['lookup']);
  } finally {
    server.close();
  }
});

test('session-mcp.js requires node built-ins and the protocol module only', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const reqs = [...src.matchAll(/require\(([^)]+)\)/g)].map((m) => m[1]);
  assert.equal(reqs.filter((r) => !/^'(fs|net|path)'$/.test(r)).length, 1, 'only the leadProtocol require is non-builtin');
});
