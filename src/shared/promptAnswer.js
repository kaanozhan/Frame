/**
 * promptAnswer — reading and answering Claude Code's choice prompts from the
 * terminal screen (chief-single-point-of-contact T08; plan T4).
 *
 * Pure. Observed, not documented: captured from Claude Code 2.1.337 in a PTY
 * (test/promptAnswer.test.js holds those screens). What a prompt looks like:
 *
 *   ──────────────────────────────── (full-width rule: the prompt starts below)
 *    Bash command                      ┐
 *    touch frame-probe.txt             │ the question / context
 *    Do you want to proceed?           ┘
 *    ❯ 1. Yes                          ← the selected option (the cursor sits here)
 *      2. Yes, and always allow …      ← a long label wraps onto an indented line
 *      3. No
 *    Esc to cancel · …                 ← footer
 *
 * AskUserQuestion menus number their options too, each with a description
 * line, then "Type something." (free text) and, past a rule, "Chat about
 * this". A multi-question form shows one question at a time and ends on a
 * "Review your answers" screen (1. Submit answers / 2. Cancel). The folder
 * trust question lists unnumbered options ("❯ No, exit" / "Yes, I trust this
 * folder").
 *
 * Two facts the host must respect:
 * - The terminal cursor sits on the selected option, so a screen read that
 *   stops at the cursor's line (Frame's default) cuts off every option below
 *   it. Parse a read of the whole screen.
 * - A multi-question form sends no new status report between its questions,
 *   so "did the answer land?" is "did the status leave approval, or did the
 *   prompt on screen change" (samePrompt).
 *
 * Answering moves the selection with arrow keys from the selected option to
 * the chosen one, then Enter — the same keys Frame already sends for the
 * trust question (leadHost startAgent).
 */

const SELECTED = '❯';
const RULE = /^\s*[─━]{8,}\s*$/;           // the full-width rule above a prompt
const DASH_RULE = /^\s*[╌┄┈]{8,}\s*$/;     // the dashed frame around a command
const NUMBERED = /^(\s*)(❯\s*)?(\d+)\.\s+(.*\S)\s*$/;
const FOOTER = /^\s*(Enter to |Esc to |↑\/↓|Tab\/Arrow|ctrl\+)/i;
const FREE_TEXT = /^Type something\.?$/i;
const MAX_QUESTION_LINES = 14;
const MAX_QUESTION_CHARS = 800;

const KEY_DOWN = '\x1b[B';
const KEY_UP = '\x1b[A';
const KEY_ENTER = '\r';

function indentOf(line) {
  const m = /^\s*/.exec(line);
  return m ? m[0].length : 0;
}

function isBlank(line) {
  return !line || !line.trim();
}

/** The context above the options: up to the nearest full-width rule, blanks and dashed rules dropped. */
function questionAbove(lines, firstOptionIndex) {
  const out = [];
  for (let i = firstOptionIndex - 1; i >= 0; i--) {
    const line = lines[i];
    if (RULE.test(line)) break;
    if (isBlank(line) || DASH_RULE.test(line)) continue;
    out.unshift(line.trim());
    if (out.length >= MAX_QUESTION_LINES) break;
  }
  const text = out.join('\n');
  return text.length > MAX_QUESTION_CHARS ? `${text.slice(0, MAX_QUESTION_CHARS - 1)}…` : text;
}

/** A numbered list around the selected line `sel`. */
function parseNumbered(lines, sel) {
  const head = NUMBERED.exec(lines[sel]);
  const textCol = lines[sel].indexOf(head[4]);
  const options = new Map(); // n → { n, label, detail[] , line }
  const isContinuation = (line) => !isBlank(line) && !NUMBERED.test(line) && !FOOTER.test(line) && !RULE.test(line) && indentOf(line) >= textCol;

  const selN = Number(head[3]);
  options.set(selN, { n: selN, label: head[4].trim(), detail: [], line: sel });

  // Upward: the options before the selected one (and their continuation lines).
  let pendingDetail = [];
  let expect = selN - 1;
  let firstLine = sel;
  for (let i = sel - 1; i >= 0 && expect >= 1; i--) {
    const line = lines[i];
    const m = NUMBERED.exec(line);
    if (m && Number(m[3]) === expect && !m[2]) {
      options.set(expect, { n: expect, label: m[4].trim(), detail: pendingDetail, line: i });
      pendingDetail = [];
      firstLine = i;
      expect -= 1;
    } else if (isContinuation(line)) {
      pendingDetail.unshift(line.trim());
    } else {
      break;
    }
  }
  if (expect !== 0) return null; // option 1 not found: not a list we can read

  // Downward: the selected option's continuation, then the options after it.
  let current = options.get(selN);
  for (let i = sel + 1; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line) || FOOTER.test(line)) break;
    if (RULE.test(line) || DASH_RULE.test(line)) continue;
    const m = NUMBERED.exec(line);
    if (m && !m[2]) {
      const n = Number(m[3]);
      if (n !== current.n + 1) return null;
      current = { n, label: m[4].trim(), detail: [], line: i };
      options.set(n, current);
    } else if (isContinuation(line)) {
      current.detail.push(line.trim());
    } else {
      break;
    }
  }

  const list = [...options.values()].sort((a, b) => a.n - b.n);
  if (list.length < 2 || list.some((o, i) => o.n !== i + 1)) return null;
  return {
    question: questionAbove(lines, firstLine),
    options: list.map((o) => ({ n: o.n, label: o.label, ...(o.detail.length ? { detail: o.detail.join(' ') } : {}) })),
    selected: selN,
    numbered: true
  };
}

/** An unnumbered list (the folder trust question): sibling lines at the selected option's text column. */
function parsePlain(lines, sel) {
  const markerAt = lines[sel].indexOf(SELECTED);
  const text = lines[sel].slice(markerAt + 1).trim();
  if (!text) return null; // an empty input prompt, not a choice
  const textCol = lines[sel].indexOf(text, markerAt + 1);
  const sibling = (line) => !isBlank(line) && !FOOTER.test(line) && !RULE.test(line) && indentOf(line) === textCol && !line.includes(SELECTED);
  let first = sel;
  while (first - 1 >= 0 && sibling(lines[first - 1])) first -= 1;
  let last = sel;
  while (last + 1 < lines.length && sibling(lines[last + 1])) last += 1;
  if (last === first) return null; // a lone line is not a choice
  const options = [];
  for (let i = first; i <= last; i++) {
    const label = i === sel ? text : lines[i].trim();
    options.push({ n: options.length + 1, label });
  }
  return { question: questionAbove(lines, first), options, selected: sel - first + 1, numbered: false };
}

/**
 * The choice prompt on a screen, or null when there is none Frame can read
 * reliably. Give it the whole screen, not a read that stops at the cursor.
 *
 * @param {string} screenText
 * @returns {{ question: string, options: { n: number, label: string, detail?: string }[], selected: number, numbered: boolean } | null}
 */
function parsePrompt(screenText) {
  if (typeof screenText !== 'string' || !screenText.includes(SELECTED)) return null;
  const lines = screenText.split('\n');
  let sel = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trimStart().startsWith(SELECTED)) { sel = i; break; }
  }
  if (sel < 0) return null;
  const head = NUMBERED.exec(lines[sel]);
  return head && head[2] ? parseNumbered(lines, sel) : parsePlain(lines, sel);
}

/**
 * Why `choice` cannot be answered on `prompt`, or null.
 * "Type something." opens a text field — free text is not an answer in v1
 * (plan B8): pick another option, or say no and send the text afterwards.
 */
function choiceRefusal(prompt, choice) {
  if (!prompt) return { code: 'unreadable', reason: 'Frame cannot read the options on that screen; leave this one to the user.' };
  const n = Number(choice);
  const option = Number.isInteger(n) ? prompt.options.find((o) => o.n === n) : null;
  if (!option) return { code: 'bad-choice', reason: `Pick one of the options 1–${prompt.options.length}.` };
  if (FREE_TEXT.test(option.label)) return { code: 'needs-text', reason: 'That option asks for free text, which the Chief cannot type into a prompt. Pick a listed option, or choose No and send the text once the agent is ready.' };
  return null;
}

// Options that change an agent's permissions beyond the one action asked
// about: "Yes, and always allow access to … from this project", "Yes, and
// switch to auto mode", "Yes, and don't ask again for …" (older CLIs).
const LASTING = /always allow|don'?t ask again|do not ask again|switch to auto|auto mode|auto-accept|accept edits|bypass|allow all/i;

/** Whether picking `option` would leave a lasting permission behind, not just answer this prompt. */
function isLastingOption(option) {
  return !!option && LASTING.test(`${option.label || ''} ${option.detail || ''}`);
}

/** The keys that move the selection from `selected` to `choice` and confirm it, one per write. */
function answerKeys(selected, choice) {
  const d = Number(choice) - Number(selected);
  const keys = [];
  for (let i = 0; i < Math.abs(d); i++) keys.push(d > 0 ? KEY_DOWN : KEY_UP);
  keys.push(KEY_ENTER);
  return keys;
}

/**
 * One xterm buffer line as text (an IBufferLine from xterm or xterm-headless).
 * `dropDim` leaves dim cells out: Claude draws the empty input box's
 * placeholder ("Try \"write a test for <filepath>\"") and its ghost
 * suggestions dim, while text the user typed is not — that is the only
 * difference on screen.
 */
function bufferLineText(line, { dropDim = false } = {}) {
  if (!line) return '';
  if (!dropDim) return line.translateToString(true);
  let out = '';
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue; // the second half of a wide character
    out += cell.isDim() ? ' ' : (cell.getChars() || ' ');
  }
  return out.replace(/\s+$/, '');
}

/**
 * What is typed in Claude's input box: the `❯` line between the last two
 * full-width rules, and its wrapped lines. `{ draft }` ('' when empty), or
 * null when the screen shows no input box. Read the screen with `dropDim`, or
 * the placeholder reads as a draft.
 */
function inputDraft(screenText) {
  if (typeof screenText !== 'string') return null;
  const lines = screenText.split('\n');
  let bottom = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (RULE.test(lines[i])) { bottom = i; break; }
  if (bottom < 2) return null;
  let top = -1;
  for (let i = bottom - 1; i >= 0; i--) if (RULE.test(lines[i])) { top = i; break; }
  if (top < 0 || !lines[top + 1].trimStart().startsWith(SELECTED)) return null;
  const first = lines[top + 1].trimStart().slice(SELECTED.length);
  const rest = lines.slice(top + 2, bottom);
  const draft = [first, ...rest].map((l) => l.replace(/[\s\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
  return { draft };
}

/** Whether two reads show the same prompt (question and options; the selection may move). */
function samePrompt(a, b) {
  if (!a || !b) return false;
  if (a.question !== b.question || a.options.length !== b.options.length) return false;
  return a.options.every((o, i) => o.label === b.options[i].label);
}

module.exports = { parsePrompt, choiceRefusal, answerKeys, samePrompt, isLastingOption, bufferLineText, inputDraft, KEY_DOWN, KEY_UP, KEY_ENTER };
