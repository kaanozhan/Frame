/**
 * questionForm — an agent's AskUserQuestion as a form: its options, a line to
 * type another answer, Skip. Used inline by the chat view and by a host that
 * shows open questions somewhere else (the Chief's dock).
 *
 *   questionForm(questions, { chosen, send(answers|null, controls), problem(text) })
 *
 * `chosen` ({ [question]: label[] }) is the caller's, so picks survive a redraw.
 * `send` gets the answers in the CLI's shape, null for a skipped question, and
 * the form's controls to disable while the answer is on its way.
 */

const T = require('./chatTranscript');
const { el, button } = require('./chatDom');

function questionForm(questions, { chosen, send, problem }) {
  const node = el('div', 'chat-view-question-form');
  const oneClick = T.answersOnClick(questions);
  const controls = [];
  const typed = new Map(); // question → input
  const answersNow = () => T.questionAnswers(questions, chosen, Object.fromEntries([...typed].map(([k, v]) => [k, v.value])));

  for (const q of questions) {
    const block = el('div', 'chat-view-q');
    if (q.header) block.append(el('div', 'chat-view-q-header', q.header));
    block.append(el('div', 'chat-view-card-title', q.question));
    const options = el('div', 'chat-view-options');
    for (const opt of q.options) {
      const b = button('chat-view-option', '', () => {
        if (oneClick) {
          send({ [q.question]: opt.label }, controls);
          return;
        }
        const now = chosen[q.question] || [];
        const on = now.includes(opt.label);
        chosen[q.question] = q.multiSelect
          ? (on ? now.filter((l) => l !== opt.label) : [...now, opt.label])
          : (on ? [] : [opt.label]);
        for (const sibling of options.children) {
          sibling.setAttribute('aria-pressed', String((chosen[q.question] || []).includes(sibling.dataset.label)));
        }
      });
      b.dataset.label = opt.label;
      b.setAttribute('aria-pressed', String((chosen[q.question] || []).includes(opt.label)));
      b.append(el('span', 'chat-view-option-label', opt.label));
      if (opt.description) b.append(el('span', 'chat-view-option-desc', opt.description));
      options.append(b);
      controls.push(b);
    }
    block.append(options);
    const own = el('input', 'chat-view-q-input');
    own.type = 'text';
    own.placeholder = 'Or type your own answer';
    own.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const answers = answersNow();
      if (answers) send(answers, controls);
    });
    typed.set(q.question, own);
    controls.push(own);
    block.append(own);
    node.append(block);
  }

  const row = el('div', 'chat-view-card-actions');
  if (!oneClick) {
    const submit = button('chat-view-btn chat-view-btn-primary', 'Send answers', () => {
      const answers = answersNow();
      if (answers) send(answers, controls);
      else problem('Pick an option or type an answer first, or skip the question.');
    });
    controls.push(submit);
    row.append(submit);
  }
  const skip = button('chat-view-btn', 'Skip', () => send(null, controls));
  controls.push(skip);
  row.append(skip);
  node.append(row);
  return node;
}

module.exports = { questionForm };
