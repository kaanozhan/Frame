/**
 * promptAnswer — reading and answering Claude Code's choice prompts
 * (chief-single-point-of-contact T08).
 *
 * The screens (test/fixtures/claudePrompts.js) were captured from Claude Code
 * 2.1.337 running in a real PTY. QUESTION_CURSOR_READ is what Frame's default
 * read (up to the cursor's line) returns: the cursor sits on the selected
 * option, so every option below it is missing.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/shared/promptAnswer');
const { TRUST, PERMISSION, QUESTION, QUESTION_MOVED, QUESTION_CURSOR_READ, MULTI_Q2, MULTI_SUBMIT, IDLE } = require('./fixtures/claudePrompts');

test('a Bash permission prompt: numbered options, a wrapped label, the command as context', () => {
  const p = A.parsePrompt(PERMISSION);
  assert.equal(p.numbered, true);
  assert.equal(p.selected, 1);
  assert.deepEqual(p.options.map((o) => o.label), [
    'Yes',
    'Yes, and always allow access to /tmp/work from',
    'Yes, and switch to auto mode · auto mode handles these prompts for you',
    'No'
  ]);
  assert.equal(p.options[1].detail, 'this project', 'a wrapped label continues on the next line');
  assert.match(p.question, /Bash command/);
  assert.match(p.question, /touch frame-probe\.txt/);
  assert.match(p.question, /Do you want to proceed\?$/);
  assert.doesNotMatch(p.question, /Esc to cancel/);
});

test('an AskUserQuestion menu: descriptions, free text, and an option past a rule', () => {
  const p = A.parsePrompt(QUESTION);
  assert.equal(p.selected, 1);
  assert.deepEqual(p.options.map((o) => o.label), ['Red', 'Green', 'Blue', 'Type something.', 'Chat about this']);
  assert.equal(p.options[0].detail, 'Choose red.');
  assert.match(p.question, /Which color do you prefer\?/);
  assert.doesNotMatch(p.question, /Use the AskUserQuestion tool/, 'the user prompt above the rule is not the question');
  // The user moved the selection: same prompt, new selected option.
  const moved = A.parsePrompt(QUESTION_MOVED);
  assert.equal(moved.selected, 2);
  assert.equal(moved.options[0].detail, 'Choose red.', 'descriptions above the selected option stay with their option');
  assert.equal(A.samePrompt(p, moved), true);
});

test('a multi-question form, one question per screen, then its review screen', () => {
  const q2 = A.parsePrompt(MULTI_Q2);
  assert.match(q2.question, /Which size\?/);
  assert.deepEqual(q2.options.map((o) => o.label), ['Small', 'Large', 'Type something.', 'Chat about this']);
  const submit = A.parsePrompt(MULTI_SUBMIT);
  assert.deepEqual(submit.options.map((o) => o.label), ['Submit answers', 'Cancel']);
  assert.match(submit.question, /Review your answers/);
  // Answering one question shows the next: the prompt on screen changes even though the status does not.
  assert.equal(A.samePrompt(q2, submit), false);
});

test('the folder trust question: unnumbered options', () => {
  const p = A.parsePrompt(TRUST);
  assert.equal(p.numbered, false);
  assert.equal(p.selected, 1);
  assert.deepEqual(p.options.map((o) => o.label), ['No, exit', 'Yes, I trust this folder']);
  assert.match(p.question, /Quick safety check/);
});

test('no prompt: an idle input box, empty text, or a read cut at the cursor', () => {
  assert.equal(A.parsePrompt(IDLE), null, 'the empty input prompt is not a choice');
  assert.equal(A.parsePrompt(''), null);
  assert.equal(A.parsePrompt(null), null);
  assert.equal(A.parsePrompt(QUESTION_CURSOR_READ), null, 'a cursor-bounded read ends on the selected option and shows no list');
});

test('choiceRefusal: unreadable screens, out-of-range choices and free text are refused', () => {
  const p = A.parsePrompt(QUESTION);
  assert.equal(A.choiceRefusal(null, 1).code, 'unreadable');
  assert.equal(A.choiceRefusal(p, 0).code, 'bad-choice');
  assert.equal(A.choiceRefusal(p, 6).code, 'bad-choice');
  assert.equal(A.choiceRefusal(p, 'two').code, 'bad-choice');
  assert.equal(A.choiceRefusal(p, 4).code, 'needs-text');
  assert.equal(A.choiceRefusal(p, 2), null);
  assert.equal(A.choiceRefusal(p, 5), null);
});

test('answerKeys: arrows from the selected option to the chosen one, then Enter', () => {
  assert.deepEqual(A.answerKeys(1, 1), ['\r']);
  assert.deepEqual(A.answerKeys(1, 3), ['\x1b[B', '\x1b[B', '\r']);
  assert.deepEqual(A.answerKeys(4, 2), ['\x1b[A', '\x1b[A', '\r']);
});

test('isLastingOption: "always allow" and "switch to auto mode" leave a permission behind (follow-up)', () => {
  const p = A.parsePrompt(PERMISSION);
  assert.deepEqual(p.options.map((o) => A.isLastingOption(o)), [false, true, true, false]);
  assert.equal(A.isLastingOption({ label: "Yes, and don't ask again for npm commands in /tmp/work" }), true);
  assert.equal(A.isLastingOption({ label: 'Green', detail: 'Choose green.' }), false);
  assert.equal(A.isLastingOption(null), false);
});

test('samePrompt compares question and option labels only', () => {
  const p = A.parsePrompt(PERMISSION);
  assert.equal(A.samePrompt(p, { ...p, selected: 3 }), true);
  assert.equal(A.samePrompt(p, { ...p, question: 'something else' }), false);
  assert.equal(A.samePrompt(p, { ...p, options: p.options.slice(1) }), false);
  assert.equal(A.samePrompt(p, null), false);
});

// ─── Claude's input box (follow-up: notes never join the user's unsent draft) ───

const RULE_LINE = '─'.repeat(100);

test('inputDraft: an empty box, a typed draft, a wrapped draft, and no box', () => {
  assert.deepEqual(A.inputDraft(IDLE), { draft: '' }, 'the captured idle screen has an empty box');
  const typed = ['⏺ Done.', '', RULE_LINE, '❯ tell the agent in blue to', '  also run the tests', RULE_LINE, '  ⏸ manual mode on · ? for shortcuts'].join('\n');
  assert.deepEqual(A.inputDraft(typed), { draft: 'tell the agent in blue to\nalso run the tests' });
  assert.equal(A.inputDraft(QUESTION), null, 'a choice prompt is not the input box');
  assert.equal(A.inputDraft('plain shell $ '), null);
  assert.equal(A.inputDraft(null), null);
});

test('bufferLineText drops dim cells: Claude\'s placeholder is dim, typed text is not', () => {
  // A stand-in for an xterm IBufferLine: "❯ " normal, then the placeholder in dim.
  const fakeLine = (cells) => ({
    length: cells.length,
    getCell: (x) => ({ getChars: () => cells[x][0], getWidth: () => 1, isDim: () => cells[x][1] }),
    translateToString: () => cells.map((c) => c[0]).join('').replace(/\s+$/, '')
  });
  const placeholder = fakeLine([...'❯ '].map((c) => [c, false]).concat([...'Try "write a test"'].map((c) => [c, true])));
  assert.equal(A.bufferLineText(placeholder), '❯ Try "write a test"');
  assert.equal(A.bufferLineText(placeholder, { dropDim: true }), '❯');
  const draft = fakeLine([...'❯ hello'].map((c) => [c, false]));
  assert.equal(A.bufferLineText(draft, { dropDim: true }), '❯ hello');
  const box = (line) => [RULE_LINE, A.bufferLineText(line, { dropDim: true }), RULE_LINE].join('\n');
  assert.deepEqual(A.inputDraft(box(placeholder)), { draft: '' }, 'the placeholder is not a draft');
  assert.deepEqual(A.inputDraft(box(draft)), { draft: 'hello' });
});
