#!/usr/bin/env node
/**
 * A scripted stand-in for `claude`, for the agent session host's tests
 * (agent-chat-sessions T04–T06). It speaks the headless protocol the real
 * CLI spoke when test/fixtures/claudeHeadless.js was captured: the same
 * line types, one `system/init` per turn, a `result` closing every turn, and
 * host tools and permission prompts through the `frame-session` MCP server
 * named in --mcp-config, spawned and called over stdio as the CLI does.
 *
 *   claude auth status --json   → FAKE_CLAUDE_AUTH: in (default) | out | garbage
 *   claude -p …                 → one turn per stdin message, scripted by its text:
 *     history            the messages this session received before, across resumes
 *     mystery            a line type the adapter does not know, then a normal turn
 *     hang               starts a turn that never ends (until killed)
 *     tool <name> <json> calls a host tool, then reports what it said
 *     write <file>       asks to Write <file>; writes it only if allowed
 *     ask                asks one AskUserQuestion, then reports the answer
 *     exit <code>        dies at once with that code
 *     anything else      "echo: <text>"
 *   FAKE_CLAUDE_STREAM_AUTH=out → every turn fails as signed out (exit 1 at stdin end).
 *
 * State lives in FAKE_CLAUDE_DIR: <sessionId>.history.json (the messages) and
 * <sessionId>.argv.json (each launch's argv). Data, not a test.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const dir = process.env.FAKE_CLAUDE_DIR || process.cwd();

function flag(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
}

if (argv[0] === 'auth') {
  const mode = process.env.FAKE_CLAUDE_AUTH || 'in';
  if (mode === 'garbage') process.stdout.write('Welcome!\n');
  else process.stdout.write(JSON.stringify(mode === 'out'
    ? { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }
    : { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'someone@example.com' }));
  process.exit(0);
}

const resumeId = flag('--resume');
const sessionId = resumeId || flag('--session-id');
const historyFile = path.join(dir, `${sessionId}.history.json`);
const argvFile = path.join(dir, `${sessionId}.argv.json`);
const permissionTool = flag('--permission-prompt-tool');
const signedOut = process.env.FAKE_CLAUDE_STREAM_AUTH === 'out';

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
fs.writeFileSync(argvFile, JSON.stringify([...readJson(argvFile, []), argv]));
if (resumeId && !fs.existsSync(historyFile)) {
  process.stderr.write(`No conversation found with session ID: ${resumeId}\n`);
  process.exit(1);
}

const out = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const base = () => ({ session_id: sessionId, uuid: `u-${Math.random().toString(16).slice(2)}` });
const init = () => out({ type: 'system', subtype: 'init', cwd: process.cwd(), model: 'fake-model', permissionMode: flag('--permission-mode'), ...base() });
const text = (t) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: t }] }, parent_tool_use_id: null, ...base() });
const toolUse = (id, name, input) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null, ...base() });
const toolResult = (id, content, isError) => out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] }, parent_tool_use_id: null, ...base() });
const result = (t, isError = false) => out({ type: 'result', subtype: 'success', is_error: isError, stop_reason: 'end_turn', result: t, ...base() });

// ─── the frame-session MCP server, as the CLI runs it ─────

let mcp = null;
let mcpSeq = 0;
const mcpWaiting = new Map();

function mcpServer() {
  if (mcp) return mcp;
  const config = readJson(flag('--mcp-config'), {});
  const server = config.mcpServers && config.mcpServers['frame-session'];
  const child = spawn(server.command, server.args || [], { env: { ...process.env, ...(server.env || {}) }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      const w = mcpWaiting.get(msg.id);
      if (w) { mcpWaiting.delete(msg.id); w(msg); }
    }
  });
  const request = (method, params) => new Promise((resolve) => {
    const id = ++mcpSeq;
    mcpWaiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  mcp = { child, request, ready: request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude' } }) };
  return mcp;
}

/** tools/call → { text, isError } */
async function callTool(name, args) {
  const m = mcpServer();
  await m.ready;
  const res = await m.request('tools/call', { name, arguments: args });
  const r = res.result || {};
  return { text: (r.content || []).map((c) => c.text).join(''), isError: r.isError === true };
}

const permissionName = permissionTool ? permissionTool.replace(/^mcp__frame-session__/, '') : null;

async function askPermission(toolName, input, toolUseId) {
  const res = await callTool(permissionName, { tool_name: toolName, input, tool_use_id: toolUseId });
  if (res.isError) return { behavior: 'deny', message: res.text };
  return JSON.parse(res.text);
}

// ─── turns ───────────────────────────────────────────────

let useSeq = 0;

async function turn(message) {
  const history = readJson(historyFile, []);
  fs.writeFileSync(historyFile, JSON.stringify([...history, message]));
  init();
  if (signedOut) {
    out({ type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }, error: 'authentication_failed', ...base() });
    return result('Not logged in · Please run /login', true);
  }
  const [word, ...rest] = message.split(' ');
  const arg = rest.join(' ');
  const id = `toolu_fake_${++useSeq}`;
  switch (word) {
    case 'history':
      text(history.join(' | '));
      return result('ok');
    case 'mystery':
      out({ type: 'mystery_event', subtype: 'x', ...base() });
      out({ type: 'mystery_event', subtype: 'x', ...base() });
      text('still here');
      return result('still here');
    case 'hang':
      text('thinking');
      return new Promise(() => {});
    case 'exit':
      process.exit(Number(arg) || 0);
      return null;
    case 'tool': {
      const [name, ...json] = rest;
      const input = json.length ? JSON.parse(json.join(' ')) : {};
      toolUse(id, `mcp__frame-session__${name}`, input);
      const res = await callTool(name, input);
      toolResult(id, [{ type: 'text', text: res.text }], res.isError);
      text(`tool said: ${res.text}`);
      return result('ok');
    }
    case 'write': {
      const input = { file_path: path.resolve(process.cwd(), arg), content: 'hi' };
      toolUse(id, 'Write', input);
      const answer = await askPermission('Write', input, id);
      if (answer.behavior === 'allow') {
        fs.writeFileSync(answer.updatedInput.file_path, answer.updatedInput.content);
        toolResult(id, `File created successfully at: ${answer.updatedInput.file_path}`, false);
        text('written');
      } else {
        toolResult(id, answer.message, true);
        text('not written');
      }
      return result('ok');
    }
    case 'ask': {
      const input = { questions: [{ question: 'Which color?', header: 'Color', multiSelect: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }] };
      toolUse(id, 'AskUserQuestion', input);
      const answer = await askPermission('AskUserQuestion', input, id);
      if (answer.behavior === 'allow') {
        const picks = Object.entries(answer.updatedInput.answers || {}).map(([q, a]) => `"${q}"="${a}"`).join(', ');
        toolResult(id, `Your questions have been answered: ${picks}. You can now continue with these answers in mind.`, false);
        text(`you picked ${Object.values(answer.updatedInput.answers || {}).join(', ')}`);
      } else {
        toolResult(id, answer.message, true);
        text('no answer');
      }
      return result('ok');
    }
    default:
      text(`echo: ${message}`);
      return result(`echo: ${message}`);
  }
}

let chain = Promise.resolve();
let inbuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  inbuf += d;
  let i;
  while ((i = inbuf.indexOf('\n')) >= 0) {
    const line = JSON.parse(inbuf.slice(0, i));
    inbuf = inbuf.slice(i + 1);
    if (line.type === 'user') chain = chain.then(() => turn(String(line.message.content)));
  }
});
process.stdin.on('end', () => {
  chain.then(() => {
    if (mcp) mcp.child.kill();
    process.exit(signedOut ? 1 : 0);
  });
});
