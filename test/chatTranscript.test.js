/**
 * chatTranscript tests — a session's chat from its events (shape-chat-screen T04).
 *
 * Pinned: the opening prompt hidden, each event kind's item, activities
 * settled by their result, questions and permissions live until answered or
 * stopped, the status fold, events counted once by seq, and the answer
 * helpers the view sends with.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/renderer/chat/chatTranscript');

let seq = 0;
const ev = (type, fields = {}) => ({ seq: ++seq, at: '2026-12-10T12:00:00.000Z', sessionId: 's', type, ...fields });
const reset = () => { seq = 0; };

const Q = { question: 'One part or two?', header: 'Split', multiSelect: false, options: [{ label: 'One', description: '' }, { label: 'Two', description: '' }] };
const M = { question: 'Which areas?', header: 'Areas', multiSelect: true, options: [{ label: 'UI', description: '' }, { label: 'Sync', description: '' }] };

test('the opening prompt is not drawn; later user messages and agent text are', () => {
  reset();
  const t = T.transcript([ev('started'), ev('user', { text: 'PROMPT' }), ev('text', { text: 'Reading the brief.' }), ev('turn_end', { ok: true }), ev('user', { text: 'Make it one part' })]);
  assert.deepEqual(t.items.map((i) => [i.kind, i.text]), [['agent', 'Reading the brief.'], ['user', 'Make it one part']]);
  assert.equal(t.status, 'working');
  assert.equal(t.working, true);
});

test('a tool use is one activity, settled by its result', () => {
  reset();
  const t = T.transcript([
    ev('user', { text: 'PROMPT' }),
    ev('tool_use', { toolUseId: 'u1', name: 'Read', input: { file_path: 'a.js' }, hostTool: false }),
    ev('tool_use', { toolUseId: 'u2', name: 'Grep', input: { pattern: 'x' }, hostTool: false }),
    ev('tool_use', { toolUseId: 'u3', name: 'propose_parts', input: { parts: [] }, hostTool: true }),
    ev('tool_result', { toolUseId: 'u1', text: 'ok', isError: false }),
    ev('tool_result', { toolUseId: 'u2', text: 'no such file', isError: true }),
  ]);
  assert.deepEqual(t.items.map((i) => [i.kind, i.name, i.state, i.hostTool]), [
    ['activity', 'Read', 'done', false], ['activity', 'Grep', 'error', false], ['activity', 'propose_parts', 'running', true],
  ]);
  assert.equal(t.items[1].resultText, 'no such file');
});

test('a question is live until answered; AskUserQuestion\'s own use is not drawn', () => {
  reset();
  const asked = [ev('user', { text: 'PROMPT' }), ev('tool_use', { toolUseId: 'u1', name: 'AskUserQuestion', input: {} }), ev('question', { requestId: 'r1', toolUseId: 'u1', questions: [Q] })];
  const waiting = T.transcript(asked);
  assert.deepEqual(waiting.items.map((i) => i.kind), ['question']);
  assert.equal(waiting.items[0].live, true);
  assert.deepEqual(waiting.live, ['r1']);
  assert.equal(waiting.working, false);
  const answered = T.transcript([...asked, ev('answer', { requestId: 'r1', kind: 'question', answers: { 'One part or two?': 'One' } })]);
  assert.equal(answered.items[0].live, false);
  assert.deepEqual(answered.items[0].answers, { 'One part or two?': 'One' });
  assert.deepEqual(answered.live, []);
  const skipped = T.transcript([...asked, ev('answer', { requestId: 'r1', kind: 'question', answers: null })]);
  assert.equal(skipped.items[0].answers, null);
});

test('a permission is live until allowed or denied', () => {
  reset();
  const asked = [ev('user', { text: 'PROMPT' }), ev('permission', { requestId: 'r1', tool: 'Bash', input: { command: 'npm test' } })];
  assert.equal(T.transcript(asked).items[0].live, true);
  const denied = T.transcript([...asked, ev('answer', { requestId: 'r1', kind: 'permission', allow: false })]);
  assert.equal(denied.items[0].live, false);
  assert.equal(denied.items[0].allow, false);
  assert.equal(denied.items[0].tool, 'Bash');
});

test('a stop settles what was waiting, without an answer, and says so', () => {
  reset();
  const t = T.transcript([
    ev('user', { text: 'PROMPT' }),
    ev('tool_use', { toolUseId: 'u1', name: 'Bash', input: {} }),
    ev('permission', { requestId: 'r1', tool: 'Bash', input: {} }),
    ev('question', { requestId: 'r2', questions: [Q] }),
    ev('stopped', { reason: 'quit' }),
  ]);
  assert.deepEqual(t.live, []);
  assert.equal(t.items.find((i) => i.kind === 'permission').allow, undefined);
  assert.equal(t.items.find((i) => i.kind === 'activity').state, 'stopped');
  assert.equal(t.items.at(-1).kind, 'notice');
  assert.equal(t.status, 'stopped');
});

test('the status folds as the session layer\'s does', () => {
  reset();
  const base = [ev('started'), ev('user', { text: 'PROMPT' })];
  assert.equal(T.transcript([]).status, 'idle');
  assert.equal(T.transcript(base).status, 'working');
  const ended = [...base, ev('turn_end', { ok: true })];
  assert.equal(T.transcript(ended).status, 'idle');
  const stopped = [...ended, ev('stopped', { reason: 'quit' })];
  assert.equal(T.transcript(stopped).status, 'stopped');
  const resumed = T.transcript([...stopped, ev('resumed')]);
  assert.equal(resumed.status, 'idle');
  assert.deepEqual(resumed.items.map((i) => i.kind), ['notice', 'notice']);
});

test('errors read the layer\'s sentence; a failed turn shows its text', () => {
  reset();
  const t = T.transcript([
    ev('user', { text: 'PROMPT' }),
    ev('error', { reason: 'signedOut' }),
    ev('error', { reason: 'exited', message: 'Claude Code stopped unexpectedly (exit 1).' }),
    ev('turn_end', { ok: false, text: 'Credit balance is too low' }),
    ev('turn_end', { ok: true, text: 'the final text, already drawn' }),
  ]);
  assert.deepEqual(t.items.map((i) => i.kind), ['error', 'error', 'error']);
  assert.match(t.items[0].text, /not signed in/);
  assert.equal(t.items[1].text, 'Claude Code stopped unexpectedly (exit 1).');
  assert.equal(t.items[2].text, 'Credit balance is too low');
});

test('events are counted once by seq, whatever order they arrive in', () => {
  reset();
  const a = ev('user', { text: 'PROMPT' });
  const b = ev('text', { text: 'Hello' });
  const c = ev('turn_end', { ok: true });
  const t = T.transcript([c, b, a, b, { type: 'text', text: 'no seq' }, null]);
  assert.deepEqual(t.items.map((i) => [i.key, i.text]), [[b.seq, 'Hello']]);
  assert.equal(t.status, 'idle');
  assert.deepEqual(T.orderEvents([c, a, b, a]).map((e) => e.seq), [1, 2, 3]);
});

test('questionAnswers builds the layer\'s answers; typed text wins; nothing → null', () => {
  assert.deepEqual(T.questionAnswers([Q], { 'One part or two?': ['Two'] }), { 'One part or two?': 'Two' });
  assert.deepEqual(T.questionAnswers([M], { 'Which areas?': ['UI', 'Sync'] }), { 'Which areas?': ['UI', 'Sync'] });
  assert.deepEqual(T.questionAnswers([Q, M], { 'One part or two?': ['One'] }, { 'Which areas?': '  Only the store ' }), { 'One part or two?': 'One', 'Which areas?': 'Only the store' });
  assert.equal(T.questionAnswers([Q], {}, { 'One part or two?': '   ' }), null);
  assert.equal(T.questionAnswers([Q]), null);
});

test('answersOnClick only for one single-select question', () => {
  assert.equal(T.answersOnClick([Q]), true);
  assert.equal(T.answersOnClick([M]), false);
  assert.equal(T.answersOnClick([Q, Q]), false);
  assert.equal(T.answersOnClick([]), false);
});

test('answerLines reads an answered question back', () => {
  assert.deepEqual(T.answerLines([Q, M], { 'One part or two?': 'One', 'Which areas?': ['UI', 'Sync'] }), ['Split — One', 'Areas — UI, Sync']);
  assert.deepEqual(T.answerLines([Q], null), ['Skipped']);
  assert.deepEqual(T.answerLines([Q, M], { 'Which areas?': 'Typed' }), ['Areas — Typed']);
});
