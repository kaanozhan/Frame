/**
 * promptAnswer — reading and answering Claude Code's choice prompts
 * (chief-single-point-of-contact T08).
 *
 * The screens below were captured from Claude Code 2.1.337 running in a real
 * PTY behind a headless xterm, with Frame's OSC 7501 probe answer (only the
 * scratch folder's path was shortened). Each is the bottom of a whole-screen
 * read — except QUESTION_CURSOR_READ, which is what Frame's default read (up
 * to the cursor's line) returns for the same prompt: the cursor sits on the
 * selected option, so every option below it is missing.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/shared/promptAnswer');

const TRUST = "\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n Accessing workspace:\n\n /tmp/work\n\n Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open\n source project, or work from your team). If not, take a moment to review what's in this folder first.\n\n Claude Code'll be able to read, edit, and execute files here.\n\n Security guide\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel";

const PERMISSION = "  Creating empty file frame-probe.txt\n  ⎿  $ touch frame-probe.txt\n\n\n\n\n\n\n\n\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n Bash command\n Create empty file frame-probe.txt\n\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n touch frame-probe.txt\n╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow access to /tmp/work from\n      this project\n   3. Yes, and switch to auto mode · auto mode handles these prompts for you\n   4. No\n\n Esc to cancel · Tab to amend · ctrl+x r to report unwanted prompt";

const QUESTION = "  Ran 1 shell command \n\n⏺ I ran touch frame-probe.txt and it finished without errors or output. The empty file frame-probe.txt is now\n  in the working directory.\n\n✻ Sautéed for 5s · done 11:30 PM\n\n❯ Use the AskUserQuestion tool now to ask me exactly one question: \"Which color do you prefer?\" with the      \n  options Red, Green and Blue. Do nothing else.                                                               \n\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n ☐ Color \n\nWhich color do you prefer?\n\n❯ 1. Red\n     Choose red.\n  2. Green\n     Choose green.\n  3. Blue\n     Choose blue.\n  4. Type something.\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n  5. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel";

const QUESTION_MOVED = "  Ran 1 shell command \n\n⏺ I ran touch frame-probe.txt and it finished without errors or output. The empty file frame-probe.txt is now\n  in the working directory.\n\n✻ Sautéed for 5s · done 11:30 PM\n\n❯ Use the AskUserQuestion tool now to ask me exactly one question: \"Which color do you prefer?\" with the      \n  options Red, Green and Blue. Do nothing else.                                                               \n\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n ☐ Color \n\nWhich color do you prefer?\n\n  1. Red\n     Choose red.\n❯ 2. Green\n     Choose green.\n  3. Blue\n     Choose blue.\n  4. Type something.\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n  5. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel";

const QUESTION_CURSOR_READ = "\n▗ ▗   ▖ ▖  Claude Code v2.1.337\n           Opus 5.5 with xhigh effort · Claude Max\n ▘▘   ▝▝   /tmp/work\n\n\n❯ Run exactly this shell command with the Bash tool and nothing else: touch frame-probe.txt                   \n\n  Ran 1 shell command \n\n⏺ I ran touch frame-probe.txt and it finished without errors or output. The empty file frame-probe.txt is now\n  in the working directory.\n\n✻ Sautéed for 5s · done 11:30 PM\n\n❯ Use the AskUserQuestion tool now to ask me exactly one question: \"Which color do you prefer?\" with the      \n  options Red, Green and Blue. Do nothing else.                                                               \n\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n ☐ Color \n\nWhich color do you prefer?\n\n❯ 1. Red";

const MULTI_Q2 = "❯ Use the AskUserQuestion tool now to ask me exactly one question: \"Which color do you prefer?\" with the      \n  options Red, Green and Blue. Do nothing else.                                                               \n\n⏺ Answered Claude's questions:\n  ⎿  · Which color do you prefer? → Green\n\n⏺ You picked Green.\n\n✻ Brewed for 4s · done 11:31 PM\n\n❯ Use the AskUserQuestion tool now, in ONE call with TWO questions: (1) \"Which color?\" options Red, Green;    \n  (2) \"Which size?\" options Small, Large. Do nothing else.                                                    \n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n←  ☒ Color  ☐ Size  ✔ Submit  →\n\nWhich size?\n\n❯ 1. Small\n     Choose small.\n  2. Large\n     Choose large.\n  3. Type something.\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n  4. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel";

const MULTI_SUBMIT = "\n❯ Use the AskUserQuestion tool now to ask me exactly one question: \"Which color do you prefer?\" with the      \n  options Red, Green and Blue. Do nothing else.                                                               \n\n⏺ Answered Claude's questions:\n  ⎿  · Which color do you prefer? → Green\n\n⏺ You picked Green.\n\n✻ Brewed for 4s · done 11:31 PM\n\n❯ Use the AskUserQuestion tool now, in ONE call with TWO questions: (1) \"Which color?\" options Red, Green;    \n  (2) \"Which size?\" options Small, Large. Do nothing else.                                                    \n\n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n←  ☒ Color  ☒ Size  ✔ Submit  →\n\nReview your answers\n \n ● Which color?\n   → Red\n ● Which size?\n   → Large\n\n❯ 1. Submit answers\n  2. Cancel";

const IDLE = "\n❯ Use the AskUserQuestion tool now to ask me exactly one question: \"Which color do you prefer?\" with the      \n  options Red, Green and Blue. Do nothing else.                                                               \n\n⏺ Answered Claude's questions:\n  ⎿  · Which color do you prefer? → Green\n\n⏺ You picked Green.\n\n✻ Brewed for 4s · done 11:31 PM\n\n❯ Use the AskUserQuestion tool now, in ONE call with TWO questions: (1) \"Which color?\" options Red, Green;    \n  (2) \"Which size?\" options Small, Large. Do nothing else.                                                    \n\n⏺ Answered Claude's questions:\n  ⎿  · Which color? → Red\n     · Which size? → Large\n \n⏺ You picked Red for color and Large for size.\n\n✻ Sautéed for 4s · done 11:33 PM\n   \n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n❯ \n──────────────────────────────────────────────────────────────────────────────────────────────────────────────\n  ⏸ manual mode on · ? for shortcuts";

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
