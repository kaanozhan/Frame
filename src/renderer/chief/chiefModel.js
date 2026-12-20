/**
 * chiefModel — what the Chief screen shows, from plain data (chief-chat-screen T05).
 *
 * Pure: no DOM and no IPC. The conversation's events come folded by
 * chatTranscript; this turns them into what a person reads: one line for a
 * run of reading, a line per decision, Frame's notes in words. A terminal is
 * always called what the user sees, `workspaceName · name`.
 *
 * terminals: [{ id, name, workspaceName }] — the machine's, as on screen now.
 */

const { isLastingOption, choiceRefusal } = require('../../shared/promptAnswer');
const { toolDetail } = require('../chat/toolDetail');

const MODES = Object.freeze({ GUIDED: 'user-guided', AUTO: 'full-auto' });
/** Tools that act: each is a line of its own, or the line of the decision it needed. */
const ACTIONS = new Set(['terminal_send', 'terminal_answer', 'task_delegate', 'work_start', 'queue_start']);
/** How the CLI finds its tools; nothing the user asked about. */
const HIDDEN_TOOLS = new Set(['ToolSearch']);
const MAX_BODY = 4000;
const FAILED = new Set(['failed', 'refused', 'cancelled', 'unconfirmed']);

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : '');
const oneLine = (v, max = 90) => { const s = str(v).replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };

// ─── terminals ──────────────────────────────────────────────

function terminalLabel(t) {
  return t ? [str(t.workspaceName), str(t.name) || 'unnamed terminal'].filter(Boolean).join(' · ') : '';
}

/** A target as words: the terminal as it is called now, else as it was called then. */
function targetLabel(id, names, terminals) {
  const now = (terminals || []).find((t) => t.id === id);
  const then = obj(names);
  return terminalLabel(now) || (str(then.name) ? terminalLabel(then) : '') || 'a closed terminal';
}

/**
 * The terminals named in a text: → [{ text, ref? }], `ref` the terminal's id.
 * A longer name wins over one it contains, a name two terminals share is not
 * linked, and the id the Chief may add in parentheses is left out.
 */
function linkTerminals(text, terminals) {
  const source = str(text);
  const byLabel = new Map();
  for (const t of terminals || []) {
    if (!str(t.name)) continue;
    const label = terminalLabel(t);
    byLabel.set(label, byLabel.has(label) ? null : t.id);
  }
  const labels = [...byLabel.keys()].filter((l) => byLabel.get(l)).sort((a, b) => b.length - a.length);
  if (!labels.length) return [{ text: source }];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${labels.map(esc).join('|')})(?![\\p{L}\\p{N}])(?: \\(([^()\\s]+)\\))?`, 'gu');
  const out = [];
  let at = 0;
  for (const m of source.matchAll(re)) {
    const id = byLabel.get(m[1]);
    const end = m.index + (m[2] === id ? m[0].length : m[1].length);
    if (m.index > at) out.push({ text: source.slice(at, m.index) });
    out.push({ text: m[1], ref: id });
    at = end;
  }
  if (at < source.length) out.push({ text: source.slice(at) });
  return out;
}

// ─── the conversation ───────────────────────────────────────

function parseResult(text) {
  try { return obj(JSON.parse(text)); } catch { return {}; }
}

/** One tool use in words: { now, done } — while it runs, and after. */
function toolLine(item, terminals) {
  const i = obj(item.input);
  const at = () => targetLabel(i.id, null, terminals);
  const several = Array.isArray(i.ids) ? i.ids : [];
  switch (item.hostTool ? item.name : '') {
    case 'terminals_list': return { now: 'Looking at the terminals', done: 'Looked at the terminals' };
    case 'terminal_read': return { now: `Reading ${at()}`, done: `Read ${at()}` };
    case 'terminal_wait': {
      const whom = several.length > 1 ? `${several.length} terminals` : targetLabel(several[0] || i.id, null, terminals);
      return { now: `Waiting for ${whom}`, done: `Waited for ${whom}` };
    }
    case 'queue_list': return { now: 'Reading the queue', done: 'Read the queue' };
    case 'queue_add': return { now: 'Adding to the queue', done: `Added ${oneLine(i.ref, 60)} to the queue` };
    case 'queue_update': return { now: 'Updating the queue', done: `Marked a queue item as ${{ review: 'ready for review', 'needs-you': 'waiting on you', failed: 'failed' }[i.state] || str(i.state)}` };
    default: {
      const detail = toolDetail(i);
      const line = detail ? `${item.name}: ${detail}` : item.name;
      return { now: line, done: line };
    }
  }
}

/** A run of reading as one row: its line when it is one thing, else how much was looked at. */
function activityRow(items, terminals) {
  const lines = items.map((item) => ({ text: toolLine(item, terminals)[item.state === 'running' ? 'now' : 'done'], state: item.state, ...(item.state === 'error' ? { error: oneLine(item.resultText, 200) } : {}) }));
  const running = items.find((item) => item.state === 'running');
  const read = new Set(items.filter((i) => i.hostTool && i.name === 'terminal_read').map((i) => obj(i.input).id));
  const onlyTerminals = items.every((i) => i.hostTool && ['terminals_list', 'terminal_read', 'terminal_wait'].includes(i.name));
  const label = running ? toolLine(running, terminals).now
    : items.length === 1 ? lines[0].text
      : onlyTerminals && read.size ? `Checked ${read.size} ${read.size === 1 ? 'terminal' : 'terminals'}`
        : `${items.length} steps`;
  return { key: items[0].key, kind: 'activity', label, lines, running: !!running, failed: items.some((i) => i.state === 'error') };
}

/** Frame's note in words: [{ text }] lines without the ids a person has no use for. */
function noteLines(text) {
  return str(text).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).replace(/ \([^()]*\)(?=( · queue item [^:]*)?:)/, '').replace(/ \((ready)\)$/, ''));
}

const optionLabel = (payload, n) => { const o = (Array.isArray(payload.options) ? payload.options : []).find((x) => x && x.n === Number(n)); return o ? str(o.label) : ''; };
const workName = (p) => (p.kind === 'spec' ? `spec ${str(p.ref) || str(p.title)}` : `“${oneLine(p.title || p.ref, 80)}”`);

/**
 * A decision as it reads afterwards: { verdict: 'yes'|'no'|'off', text, quote?, detail? }.
 * `data` is the approval's end (chiefChatHost's `decision` event); `by` who decided.
 */
function decisionLine(data, terminals, { by = 'You' } = {}) {
  const p = obj(data.payload);
  const yes = data.verdict === 'approved' || data.verdict === 'edited';
  const off = data.verdict === 'cancelled';
  const who = () => targetLabel(data.target, p, terminals);
  const out = (text, quote) => ({ verdict: yes ? 'yes' : off ? 'off' : 'no', text, ...(quote ? { quote } : {}), ...(off && data.reason ? { detail: data.reason } : {}) });
  const why = yes || off ? '' : oneLine(data.reason, 300);
  switch (data.action) {
    case 'terminal_send':
      if (p.shell) return yes ? out(`${by} ran a command in ${who()}:`, oneLine(data.text || p.text, 120)) : out(off ? `The command for ${who()} was dropped` : `${by} rejected a command in ${who()}`, why);
      if (yes) return out(`${by} sent ${data.verdict === 'edited' ? 'an edited message' : 'a message'} to ${who()}`);
      return out(off ? `The message to ${who()} was dropped` : `${by} rejected the message to ${who()}`, why);
    case 'terminal_answer':
      if (yes) return out(`${by} answered ${who()}:`, optionLabel(p, data.verdict === 'edited' ? data.text : p.choice) || 'an option');
      return out(off ? `No answer was needed in ${who()}` : `${by} left the prompt in ${who()} open`, why);
    case 'task_delegate':
      if (yes) return out(`${by} started “${oneLine(p.title, 80)}”${p.workspace ? ` in ${p.workspace}` : ''}`);
      return out(off ? `The task “${oneLine(p.title, 80)}” was dropped` : `${by} rejected the task “${oneLine(p.title, 80)}”`, why);
    case 'work_start':
      if (yes) return out(`${by} started ${workName(p)}${p.workspace ? ` in ${p.workspace}` : ''}`);
      return out(off ? `The start of ${workName(p)} was dropped` : `${by} did not start ${workName(p)}`, why);
    case 'queue_start':
      if (yes) return out(`${by} started ${workName(p)} from the queue`);
      return out(off ? `The start of ${workName(p)} was dropped` : `${by} left ${workName(p)} in the queue`, why);
    default: return out(`${yes ? 'Approved' : off ? 'Dropped' : 'Rejected'}: ${oneLine(data.summary, 160)}`, why);
  }
}

/** What an action did without asking (full auto), or why it did not: the same words, the Chief's doing. */
function actionRow(item, terminals) {
  const i = obj(item.input);
  const r = parseResult(item.resultText);
  const base = { key: item.key, kind: 'action', at: item.at };
  const name = item.name === 'queue_start' ? 'an item' : oneLine(i.title || i.ref, 80);
  const doing = { terminal_send: `Sending to ${targetLabel(i.id, null, terminals)}`, terminal_answer: `Answering ${targetLabel(i.id, null, terminals)}`, task_delegate: `Starting “${name}”`, work_start: `Starting ${name}`, queue_start: 'Starting an item from the queue' }[item.name];
  if (item.state === 'running') return { ...base, state: 'running', text: doing };
  if (r.outcome === 'pending_approval') return { ...base, state: 'asked', text: doing };
  if (item.state !== 'done' || FAILED.has(r.outcome)) return { ...base, state: 'failed', text: `${doing} did not work`, detail: oneLine(r.reason || item.resultText, 300) };
  const payload = { name: null, title: i.title, kind: i.kind || 'task', ref: i.ref, workspace: r.workspace && r.workspace.name, options: r.answer ? [{ n: 1, label: r.answer }] : [], choice: 1 };
  if (item.name === 'queue_start') return { ...base, state: 'done', text: 'The Chief started an item from the queue' };
  const { text, quote } = decisionLine({ action: item.name, target: i.id, verdict: 'approved', payload }, terminals, { by: 'The Chief' });
  return { ...base, state: 'done', text, ...(quote ? { quote } : {}) };
}

/** Whether a settled decision is the one this action asked for. */
function decisionOf(item, d) {
  const i = obj(item.input);
  if (d.action !== item.name) return false;
  if (item.name === 'task_delegate') return obj(d.payload).title === str(i.title).trim().slice(0, 120);
  if (item.name === 'work_start') return d.target === `${i.kind}:${i.ref}`;
  return d.target === i.id;
}

/**
 * The conversation, from chatTranscript's items:
 *   user · agent · activity (a run of reading) · action · decision · note ·
 *   queue (Start queue pressed) · question (settled) · notice · error · gap
 * What still waits on the user is not here: it is docked above the message
 * box. `gaps`: [{ after: seq, text }] dividers.
 */
function timeline(items, { terminals = [], gaps = [] } = {}) {
  const rows = [];
  const told = new Map(); // a decision's key → why what was approved did not work, or ''
  const decisions = items.filter((i) => i.kind === 'host' && i.name === 'decision');
  let run = [];
  const flush = () => { if (run.length) rows.push(activityRow(run, terminals)); run = []; };
  const left = [...gaps].sort((a, b) => a.after - b.after);
  for (const item of items) {
    while (left.length && item.key > left[0].after) { flush(); const g = left.shift(); rows.push({ key: `gap-${g.after}`, kind: 'gap', text: g.text }); }
    if (item.kind === 'activity') {
      if (HIDDEN_TOOLS.has(item.name)) continue;
      // A tool the user was asked about: the answer's line tells it.
      if (items.some((x) => x.kind === 'permission' && x.key > item.key && x.tool === item.name && JSON.stringify(x.input) === JSON.stringify(item.input))) continue;
      if (!item.hostTool || !ACTIONS.has(item.name)) { run.push(item); continue; }
      flush();
      const d = decisions.find((x) => x.key > item.key && !told.has(x.key) && decisionOf(item, x.data));
      if (!d) { rows.push(actionRow(item, terminals)); continue; }
      // The decision's own line tells it, and why an approved one did not work.
      const r = parseResult(item.resultText);
      told.set(d.key, ['approved', 'edited'].includes(d.data.verdict) && FAILED.has(r.outcome) ? oneLine(r.reason, 300) : '');
      continue;
    }
    flush();
    if (item.kind === 'user') {
      if (item.origin === 'queue') rows.push({ key: item.key, kind: 'queue', text: 'You started the queue' });
      else if (item.origin) {
        const lines = noteLines(item.text);
        if (lines.length) rows.push({ key: item.key, kind: 'note', lines });
      } else rows.push({ key: item.key, kind: 'user', text: item.text, at: item.at });
    } else if (item.kind === 'agent') rows.push({ key: item.key, kind: 'agent', text: item.text });
    else if (item.kind === 'host') {
      if (item.name !== 'decision') continue;
      const problem = told.get(item.key);
      rows.push({ key: item.key, kind: 'decision', at: item.at, ...decisionLine(item.data, terminals), ...(problem ? { detail: problem, failed: true } : {}) });
    } else if (item.kind === 'permission') {
      if (item.live) continue;
      const detail = toolDetail(item.input);
      const verdict = item.allow === true ? 'yes' : item.allow === false ? 'no' : 'off';
      rows.push({ key: item.key, kind: 'decision', at: item.at, verdict, text: `${{ yes: 'You let the Chief use', no: 'You did not let the Chief use', off: 'Not answered: the Chief wanted to use' }[verdict]} ${item.tool}${detail ? ':' : ''}`, ...(detail ? { quote: detail } : {}) });
    } else if (item.kind === 'question') {
      if (item.live) continue;
      const answers = obj(item.answers);
      const lines = item.questions.map((q) => ({ question: q.question, answer: item.answers === undefined ? 'Not answered' : [].concat(answers[q.question] || 'Skipped').join(', ') }));
      rows.push({ key: item.key, kind: 'question', lines });
    } else if (item.kind === 'notice') {
      if (item.what === 'stopped' && item.reason === 'host') rows.push({ key: item.key, kind: 'notice', text: 'You stopped the Chief' });
      // A quit, a resume and an exit an error already explained say nothing new.
    } else rows.push(item);
  }
  flush();
  for (const g of left) rows.push({ key: `gap-${g.after}`, kind: 'gap', text: g.text });
  return rows;
}

// ─── a waiting decision ─────────────────────────────────────

/** Everything a tool would be used with, so the user sees what they allow: the command, else every field. */
function permissionBody(input) {
  if (str(input.command)) return input.command;
  const lines = Object.entries(input).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
  return lines.length > MAX_BODY ? `${lines.slice(0, MAX_BODY)}\n… ${lines.length - MAX_BODY} more characters` : lines;
}

/**
 * One thing that waits on the user, ready to draw: an approval of the Chief's
 * host, or a permission or question of its CLI.
 *   { id, kind, verb, target?, body…, yes, warning? }
 * kinds: send · shell · answer · work · permission · question · other
 */
function decision(record, terminals) {
  if (record.requestId) {
    const base = { id: record.requestId, request: true, at: Date.parse(record.at) || 0 };
    if (record.type === 'question') return { ...base, kind: 'question', verb: 'The Chief asks', questions: record.questions || [] };
    const input = obj(record.input);
    return {
      ...base, kind: 'permission', verb: `The Chief itself wants to use ${record.tool}`,
      command: permissionBody(input), say: str(input.command) ? oneLine(input.description, 200) : '', yes: 'Allow once',
    };
  }
  const p = obj(record.payload);
  const target = record.target && ['terminal_send', 'terminal_answer'].includes(record.action) ? { id: record.target, label: targetLabel(record.target, p, terminals) } : null;
  const base = { id: record.id, at: record.at || 0, target };
  switch (record.action) {
    case 'terminal_send':
      return p.shell
        ? { ...base, kind: 'shell', verb: 'Run in', text: str(p.text), yes: 'Run command', warning: 'No agent there. The text runs as a command, so this always asks you, full auto included.' }
        : { ...base, kind: 'send', verb: 'Send to', text: str(p.text), yes: 'Send' };
    case 'terminal_answer':
      return { ...base, kind: 'answer', verb: 'Answer', question: str(p.question), options: answerOptions(p), choice: Number(p.choice) || null };
    case 'task_delegate':
      return { ...base, kind: 'work', verb: 'Start a new task', yes: 'Start task', facts: [['Task', str(p.title)], ['What to do', str(p.description)], ['Done when', str(p.acceptanceCriteria)], ['Runs in', p.workspace ? `New workspace ${p.workspace}` : 'A new workspace']] };
    case 'work_start':
      return { ...base, kind: 'work', verb: p.kind === 'spec' ? 'Start a spec' : 'Start a task', yes: p.kind === 'spec' ? 'Start spec' : 'Start task', facts: [[p.kind === 'spec' ? 'Spec' : 'Task', str(p.title) || str(p.ref)], ...(p.kind === 'spec' ? [['Mode', p.flowMode === 'full-auto' ? 'Full auto, to the end of its tasks' : 'The next phase only']] : []), ['Runs in', p.existing ? `Workspace ${str(p.workspace)}, where it already is` : p.workspace ? `New workspace ${p.workspace}` : 'A new workspace']] };
    case 'queue_start':
      return { ...base, kind: 'work', verb: 'Start from the queue', yes: p.kind === 'spec' ? 'Start spec' : 'Start task', facts: [[p.kind === 'spec' ? 'Spec' : 'Task', str(p.title) || str(p.ref)], ...(p.kind === 'spec' ? [['Mode', p.flowMode === 'step-by-step' ? 'The next phase only' : 'Full auto, to the end of its tasks']] : []), ['Runs in', `Its own worktree${p.worktree && p.worktree !== 'a new worktree' ? ` ${p.worktree}` : ''}, in a new terminal`]] };
    default: return { ...base, kind: 'other', verb: str(record.summary) || 'The Chief wants to act', yes: 'Approve' };
  }
}

/** A prompt's options for a person: which leave a lasting permission, which need typing in the terminal. */
function answerOptions(prompt) {
  const options = (Array.isArray(prompt.options) ? prompt.options : []).filter((o) => o && o.label);
  return options.map((o) => ({ n: o.n, label: o.label, ...(isLastingOption(o) ? { lasting: true } : {}), ...((choiceRefusal({ options }, o.n) || {}).code === 'needs-text' ? { typed: true } : {}) }));
}

/** The button that answers with `choice`, and what to know before pressing it. */
function answerButton(options, choice) {
  const o = options.find((x) => x.n === choice);
  if (!o) return { label: 'Pick an answer', enabled: false, warning: '' };
  const short = o.label.split(/[,.;]/)[0].trim();
  return { label: `Answer “${oneLine(o.lasting ? o.label : short, 28)}”`, enabled: true, warning: o.lasting ? 'This lasts: the agent stops asking about this. Full auto never picks it for you.' : '' };
}

/** Everything waiting on one machine's Chief, oldest first. */
function waitingOn(machine, terminals) {
  return [...(machine.pending || []), ...((machine.state && machine.state.requests) || [])]
    .map((r) => ({ ...decision(r, terminals), serverKey: machine.serverKey || null }))
    .sort((a, b) => a.at - b.at);
}

// ─── the bar and the side list ──────────────────────────────

/** What each send mode does by itself. The rules are leadRules'; this is how they read. */
function matrix() {
  const asks = { text: 'Asks you', asks: true };
  const does = { text: 'Does it', asks: false };
  return [
    { what: 'Message an agent', guided: asks, auto: does },
    { what: "Answer an agent's prompt", guided: asks, auto: { text: 'Does it, tells you', asks: false } },
    { what: 'Start a task, spec or queue item', guided: asks, auto: does },
    { what: 'Run a command in a plain shell', guided: asks, auto: asks },
    { what: 'Give a lasting permission', guided: asks, auto: asks },
    { what: 'Sign in for an agent', guided: { text: 'Never', asks: false }, auto: { text: 'Never', asks: false } },
  ];
}

const modeName = (mode) => (mode === MODES.AUTO ? 'Full auto' : 'User-guided');

/** The Chief's state in a word or two, and the color of its dot. */
function statusLine(state, waiting = 0) {
  const s = obj(state).status;
  if (s === 'starting') return { text: 'Starting', tone: 'working', pulse: true };
  if (s === 'working' && waiting) return { text: 'Waiting on you', tone: 'approval', pulse: false };
  if (s === 'working') return { text: 'Working', tone: 'working', pulse: true };
  if (s === 'idle') return { text: 'Ready', tone: 'working', pulse: false };
  if (s === 'stopped') return { text: 'Paused', tone: 'off', pulse: false };
  return { text: 'Not started', tone: 'off', pulse: false };
}

/** The same for a machine: while its server is away, only that is certain. */
function machineLine(machine, waiting = 0) {
  if (machine.connected) return statusLine(machine.state, waiting);
  return isRetrying(machine) ? { text: 'Reconnecting', tone: 'off', pulse: true } : { text: 'Not connected', tone: 'off', pulse: false };
}

/** Frame is trying by itself. Anything else (disconnected, a login refused) waits for the user. */
const isRetrying = (machine) => ['connecting', 'reconnecting', 'installing', 'connected'].includes(machine.link);

/** Why nothing can be written to a machine's Chief now, or null. */
function lockedText(machine) {
  if (machine.connected) return null;
  const goesOn = !!obj(machine.state).sessionId; // one that was never started does nothing there
  return isRetrying(machine)
    ? `Reconnecting to ${machine.label}. ${goesOn ? 'The Chief keeps working there, and you' : 'You'} can write to it once the connection is back.`
    : `${machine.label} is not connected.${goesOn ? ' The Chief keeps working there.' : ''} Connect the server under Machines to write to it.`;
}

const GROUPS = [['approval', 'Needs you'], ['working', 'Working'], ['busy', 'Running'], ['ready', 'Ready']];

/**
 * The agents beside the conversation: `[{ key, label, agents }]`, the ones
 * that need the user first. `rows`: [{ id, name, workspaceName, status, … }];
 * a terminal whose status Frame cannot tell counts as ready, unless it runs
 * an agent that reports nothing.
 */
function agentGroups(rows) {
  const group = (r) => (GROUPS.some(([k]) => k === r.status) ? r.status : 'ready');
  return GROUPS.map(([key, label]) => ({ key, label, agents: (rows || []).filter((r) => group(r) === key) })).filter((g) => g.agents.length);
}

/** One machine's part of the queue (queueView's payload): what is not done, and how many may run at once. */
function queueOf(payload, { projectPath, serverKey = null }) {
  const q = obj(payload);
  if (q.projectPath !== projectPath) return { items: [], waiting: 0, parallel: 9 };
  const items = (q.items || []).filter((it) => it.state !== 'done' && (serverKey ? it.location === 'server' && it.serverKey === serverKey : it.location !== 'server'));
  const limits = obj(q.parallels);
  const parallel = (serverKey ? obj(limits.servers)[serverKey] : limits.mac || q.parallel) || 9;
  return { items, waiting: items.filter((it) => ['queued', 'interrupted'].includes(it.state)).length, parallel };
}

module.exports = {
  MODES, GROUPS, terminalLabel, targetLabel, linkTerminals, toolLine, noteLines, decisionLine, timeline, decision,
  answerOptions, answerButton, waitingOn, matrix, modeName, statusLine, machineLine, lockedText, agentGroups, queueOf,
};
