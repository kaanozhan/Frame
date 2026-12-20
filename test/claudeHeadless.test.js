/**
 * claudeHeadless — the Claude adapter of agent sessions (agent-chat-sessions T01).
 *
 * Pinned against Claude Code 2.1.341's headless output, captured through a
 * `frame-session` MCP server (test/fixtures/claudeHeadless.js). When the CLI
 * changes, re-capture the fixture and let these tests say what moved.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('../src/shared/claudeHeadless');
const F = require('./fixtures/claudeHeadless');

const decodeAll = (lines) => lines.flatMap((l) => H.decodeLine(l));
const types = (events) => events.map((e) => e.type);

test('the fixture is the version the adapter was pinned against', () => {
  assert.equal(F.version, H.CAPTURED_VERSION);
});

test('args: a new session is exactly the captured command, minus the capture-only model', () => {
  const sessionId = F.args[F.args.indexOf('--session-id') + 1];
  const captured = F.args.filter((a, i) => a !== '--model' && F.args[i - 1] !== '--model');
  assert.deepEqual(H.args({ sessionId, mcpConfigPath: '/tmp/frame-capture/mcp.json', hostTools: ['lookup'] }), captured);
});

test('args: resume, no host tools, and policy rules each as their own entry', () => {
  const a = H.args({ sessionId: 'abc', resume: true, mcpConfigPath: '/x/mcp.json', allow: ['Bash(git *)', 'Edit'], deny: ['WebFetch'] });
  assert.equal(a[a.indexOf('--resume') + 1], 'abc');
  assert.equal(a.includes('--session-id'), false);
  assert.deepEqual(a.slice(a.indexOf('--allowedTools')), ['--allowedTools', 'Bash(git *)', 'Edit', '--disallowedTools', H.PERMISSION_TOOL_NAME, 'WebFetch']);
  const bare = H.args({ sessionId: 'abc', mcpConfigPath: '/x/mcp.json' });
  assert.equal(bare.includes('--allowedTools'), false, 'nothing to allow: no empty variadic flag');
  assert.deepEqual(bare.slice(-2), ['--disallowedTools', H.PERMISSION_TOOL_NAME], 'the permission tool is always hidden from the model');
  assert.equal(bare[bare.indexOf('--permission-mode') + 1], 'default', "a user's auto or bypass default never skips the host");
  for (const resume of [false, true]) {
    const auto = H.args({ sessionId: 'abc', resume, mcpConfigPath: '/x/mcp.json', mode: 'auto' });
    assert.equal(auto[auto.indexOf('--permission-mode') + 1], 'auto', 'a host may leave it to the CLI, on a resume too');
    assert.equal(auto[auto.indexOf('--permission-prompt-tool') + 1], H.PERMISSION_TOOL_NAME, 'questions still reach the host');
  }
});

test('args: instructions are the appended system prompt of a new session only', () => {
  const base = { sessionId: 'id', mcpConfigPath: '/c.json', instructions: '# Role: Chief\n- one line' };
  const fresh = H.args(base);
  assert.equal(fresh[fresh.indexOf('--append-system-prompt') + 1], '# Role: Chief\n- one line');
  assert.equal(H.args({ ...base, resume: true }).includes('--append-system-prompt'), false, 'the CLI ignores it on --resume');
  assert.equal(H.args({ ...base, instructions: '  ' }).includes('--append-system-prompt'), false);
});

test('a user message is one stdin line in the schema the CLI took', () => {
  const line = H.encodeUserMessage(F.turns.plain.sent);
  assert.ok(line.endsWith('\n'));
  assert.equal(line.indexOf('\n'), line.length - 1, 'one line, whatever the text holds');
  assert.deepEqual(JSON.parse(line), { type: 'user', message: { role: 'user', content: 'Reply with exactly one word: ok' } });
  assert.equal(H.encodeUserMessage('two\nlines').split('\n').length, 2, 'a newline in the text stays inside the JSON');
});

test('a plain turn: started, the text, a logged-only rate limit line, the end of the turn', () => {
  const events = decodeAll(F.turns.plain.lines);
  assert.deepEqual(types(events), ['started', 'text', 'unknown', 'turn_end']);
  assert.equal(events[0].model, 'claude-haiku-5-5');
  assert.equal(events[0].cliSessionId, F.args[F.args.indexOf('--session-id') + 1]);
  assert.equal(events[1].text, 'ok');
  assert.equal(events[2].key, 'rate_limit_event/');
  assert.deepEqual(events[3], { type: 'turn_end', ok: true, stopReason: 'end_turn', text: 'ok' });
});

test('a host tool turn: the call carries the host name and input, and its answer comes back as the result', () => {
  const events = decodeAll(F.turns.hostTool.lines);
  const uses = events.filter((e) => e.type === 'tool_use');
  assert.deepEqual(uses.map((u) => [u.name, u.hostTool]), [['ToolSearch', false], ['lookup', true]]);
  assert.deepEqual(uses[1].input, F.toolCalls.lookup);
  const results = events.filter((e) => e.type === 'tool_result');
  assert.equal(results[0].text, 'mcp__frame-session__lookup', 'ToolSearch loads the deferred host tool');
  assert.equal(results[1].toolUseId, uses[1].toolUseId);
  assert.equal(results[1].text, 'The answer stored under alpha is 4242.');
  assert.equal(results[1].isError, false);
  assert.equal(events.at(-1).type, 'turn_end');
});

test('an allowed Write: thinking is skipped, thinking-token lines are unknown, the tool runs', () => {
  const events = decodeAll(F.turns.writeAllowed.lines);
  assert.deepEqual(events.filter((e) => e.type === 'unknown').map((e) => e.key), ['system/thinking_tokens', 'system/thinking_tokens']);
  const use = events.find((e) => e.type === 'tool_use');
  assert.equal(use.name, 'Write');
  assert.equal(use.toolUseId, F.toolCalls.write.tool_use_id, 'the permission call names the tool use it is about');
  const result = events.find((e) => e.type === 'tool_result');
  assert.equal(result.isError, false);
  assert.match(result.text, /File created successfully/);
});

test('a denied Bash: the host message comes back to the agent as an error result', () => {
  const result = decodeAll(F.turns.bashDenied.lines).find((e) => e.type === 'tool_result');
  assert.deepEqual(result, { type: 'tool_result', toolUseId: F.toolCalls.bash.tool_use_id, text: 'The host denied this.', isError: true });
});

test('an AskUserQuestion turn: the answer given through the permission tool reaches the agent', () => {
  const events = decodeAll(F.turns.question.lines);
  assert.equal(events.find((e) => e.type === 'tool_use').name, 'AskUserQuestion');
  assert.match(events.find((e) => e.type === 'tool_result').text, /"Which color do you prefer\?"="Blue"/);
  assert.equal(events.filter((e) => e.type === 'text').at(-1).text, 'You answered Blue.');
});

test('a resumed session keeps its id and its earlier turns', () => {
  const events = decodeAll(F.resumed.lines);
  assert.equal(events[0].type, 'started');
  assert.equal(events[0].cliSessionId, F.args[F.args.indexOf('--session-id') + 1]);
  assert.equal(events.find((e) => e.type === 'text').text, 'Blue');
});

test('signed out: an error the host can name, a failed turn, a failed exit', () => {
  const events = decodeAll(F.signedOut.lines);
  assert.deepEqual(types(events), ['started', 'error', 'turn_end']);
  assert.deepEqual(events[1], { type: 'error', reason: 'signedOut' });
  assert.equal(events[2].ok, false);
  assert.equal(F.signedOut.exit.code, 1);
});

test('every captured line decodes without throwing, and only to known event types', () => {
  const all = [...Object.values(F.turns), F.resumed, F.signedOut].flatMap((t) => decodeAll(t.lines));
  const known = new Set(['started', 'text', 'tool_use', 'tool_result', 'turn_end', 'error', 'unknown']);
  for (const e of all) assert.ok(known.has(e.type), e.type);
});

test('lines the adapter does not model are unknown, never fatal', () => {
  assert.deepEqual(H.decodeLine({ type: 'mystery_event', subtype: 'x' }), [{ type: 'unknown', key: 'mystery_event/x' }]);
  assert.deepEqual(H.decodeLine(null), [{ type: 'unknown', key: 'invalid/' }]);
  assert.deepEqual(H.decodeLine({ type: 'assistant', message: { content: [{ type: 'server_tool_use' }] } }), [{ type: 'unknown', key: 'assistant/server_tool_use' }]);
  assert.deepEqual(H.decodeLine({ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: 'API Error: slow down' }] } }),
    [{ type: 'error', reason: 'cliError', message: 'API Error: slow down' }]);
});

test('permission requests: a tool to allow, or a question with its options', () => {
  assert.deepEqual(H.permissionRequest(F.toolCalls.write), { kind: 'permission', toolUseId: F.toolCalls.write.tool_use_id, tool: 'Write', input: F.toolCalls.write.input });
  assert.equal(H.permissionRequest(F.toolCalls.bash).tool, 'Bash');
  const q = H.permissionRequest(F.toolCalls.question);
  assert.equal(q.kind, 'question');
  assert.equal(q.questions.length, 1);
  assert.equal(q.questions[0].question, 'Which color do you prefer?');
  assert.equal(q.questions[0].multiSelect, false);
  assert.deepEqual(q.questions[0].options.map((o) => o.label), ['Red', 'Blue', 'Green']);
  assert.deepEqual(H.permissionRequest({}), { kind: 'invalid' });
});

test('replies: allow runs the input as asked, deny carries a message, a question carries its picks', () => {
  assert.deepEqual(JSON.parse(H.permissionReply({ allow: true, input: F.toolCalls.write.input })), { behavior: 'allow', updatedInput: F.toolCalls.write.input });
  assert.deepEqual(JSON.parse(H.permissionReply({ allow: false, message: 'Not here.' })), { behavior: 'deny', message: 'Not here.' });
  assert.equal(JSON.parse(H.permissionReply({ allow: false })).message, 'The user did not allow this.');
  const input = F.toolCalls.question.input;
  const reply = JSON.parse(H.questionReply(input, { 'Which color do you prefer?': 'Blue' }));
  assert.equal(reply.behavior, 'allow');
  assert.deepEqual(reply.updatedInput.questions, input.questions, 'the questions go back unchanged');
  assert.deepEqual(reply.updatedInput.answers, { 'Which color do you prefer?': 'Blue' });
  assert.deepEqual(JSON.parse(H.questionReply(input, { Sizes: ['Small', 'Large'] })).updatedInput.answers, { Sizes: 'Small, Large' });
  assert.equal(JSON.parse(H.questionReply(input, null)).behavior, 'deny');
});

test('auth status: only loggedIn and authMethod decide, and an unfamiliar setup is not blocked', () => {
  assert.equal(H.parseAuthStatus(JSON.stringify(F.authStatus.signedIn)), 'signedIn');
  assert.equal(H.parseAuthStatus(JSON.stringify(F.authStatus.signedOut)), 'signedOut');
  assert.equal(H.parseAuthStatus(JSON.stringify({ loggedIn: false, authMethod: 'api_key' })), 'unknown');
  assert.equal(H.parseAuthStatus('not json'), 'unknown');
  assert.deepEqual(H.AUTH_STATUS_ARGS, ['auth', 'status', '--json']);
});

test('host tool names round-trip, and only the session server is the host', () => {
  assert.equal(H.hostToolName('lookup'), 'mcp__frame-session__lookup');
  assert.equal(H.fromHostToolName('mcp__frame-session__lookup'), 'lookup');
  assert.equal(H.fromHostToolName('mcp__other__lookup'), null);
  assert.equal(H.fromHostToolName('mcp__frame-session__'), null);
  assert.equal(H.PERMISSION_TOOL_NAME, 'mcp__frame-session__permission_prompt');
});
