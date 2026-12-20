/**
 * chiefRail — beside the conversation: the project's agents on the Chief's
 * machine and its queue (chief-chat-screen T09).
 *
 * Agents are grouped by what they need from the user. A name opens the
 * agent's workspace and terminal; one that waits on a prompt shows its
 * question here and takes the answer, typed into its terminal the way the
 * Chief's own answers are, and only if the same prompt is still there.
 *
 *   createRail() → { node, draw({ projectPath, key }), agentsWaiting() }
 */

const { Minus, Plus, TriangleAlert } = require('lucide');
const laneStatus = require('../laneStatus');
const queueView = require('../queueView');
const chats = require('./chiefChats');
const M = require('./chiefModel');
const { terminalsOf, openTerminal } = require('./chiefTerminals');
const { el, button, icon, iconButton, terminalName, optionList, questionText } = require('./chiefDom');

const AGENT_NAMES = { claude: 'Claude', codex: 'Codex' };

function createRail() {
  const node = el('aside', 'chief-rail');
  node.setAttribute('aria-label', 'Agents and queue');
  const asked = new Map(); // window terminal id → { prompt?, options?, choice?, busy?, problem? }: questions open here
  let at = null;           // { projectPath, key }
  let drawn = '';
  let problem = '';        // the queue's last refusal

  const rows = () => (at ? terminalsOf(at.projectPath, (chats.machine(at.projectPath, at.key) || {}).serverKey) : []);

  // ─── an agent's question ────────────────────────────────

  async function show(t, note = '') {
    const entry = { busy: 'reading' };
    asked.set(t.windowId, entry);
    redraw();
    const r = await chats.call(at.projectPath, at.key, 'readPrompt', { terminalId: t.id });
    if (asked.get(t.windowId) !== entry) return;
    if (r.ok && r.prompt) hold(entry, r.prompt, note);
    else Object.assign(entry, { busy: null, problem: r.code === 'unreadable' ? 'Frame cannot read this question. Answer it in its terminal.' : r.reason || r.message || 'This question is gone.' });
    redraw(t.windowId);
  }

  function hold(entry, prompt, note = '') {
    const options = M.answerOptions(prompt);
    const first = options.find((o) => o.n === prompt.selected && !o.typed && !o.lasting);
    Object.assign(entry, { busy: null, prompt, options, choice: first ? first.n : null, problem: note });
  }

  async function answer(t) {
    const entry = asked.get(t.windowId);
    if (!entry || entry.busy) return;
    entry.busy = 'answering';
    entry.problem = '';
    redraw();
    const r = await chats.call(at.projectPath, at.key, 'answerPrompt', { terminalId: t.id, reply: { prompt: entry.prompt, choice: entry.choice } });
    if (asked.get(t.windowId) !== entry) return;
    if (r.outcome === 'answered') {
      if (r.next) hold(entry, r.next);
      else asked.delete(t.windowId);
      redraw(t.windowId);
    } else if (r.outcome === 'unconfirmed') {
      Object.assign(entry, { busy: null, problem: 'The answer was typed, but the question is still on screen. Check its terminal.' });
      redraw();
    } else show(t, 'That did not go through. This is what it asks now.');
  }

  function questionNode(t, entry) {
    const box = el('div', 'chief-rail-ask');
    if (entry.busy === 'reading') { box.append(el('p', null, 'Reading its question')); return box; }
    if (entry.problem) { const p = el('p', 'chief-ask-warning'); p.append(icon(TriangleAlert), el('span', null, entry.problem)); box.append(p); }
    if (!entry.prompt) return box;
    if (entry.prompt.question) box.append(questionText(entry.prompt.question));
    box.append(optionList(entry.options, { name: `chief-rail-${t.windowId}`, picked: entry.choice, onPick: (n) => { entry.choice = n; redraw(); } }));
    const b = M.answerButton(entry.options, entry.choice);
    if (b.warning) { const p = el('p', 'chief-ask-warning'); p.append(icon(TriangleAlert), el('span', null, 'This lasts: the agent stops asking about this.')); box.append(p); }
    const go = button('chief-btn primary', b.label, () => answer(t));
    go.dataset.id = `answer-${t.windowId}`;
    go.disabled = !b.enabled || !!entry.busy;
    box.append(go);
    return box;
  }

  // ─── drawing ────────────────────────────────────────────

  /** What an agent is on: its task or spec, else what runs there. */
  function about(t) {
    if (t.assignment) return laneStatus.assignmentText(t.assignment) || '';
    if (t.command) return t.command;
    return t.agent ? AGENT_NAMES[t.agent] || t.agent : 'No agent';
  }

  function agentNode(t, connected) {
    const row = el('div', 'chief-rail-agent');
    row.dataset.terminal = t.windowId;
    const head = el('div', 'chief-rail-agent-head');
    const name = terminalName(t, { onOpen: () => openTerminal(t.windowId, t.workspaceId) });
    name.dataset.id = `open-${t.windowId}`;
    name.title = 'Open this terminal';
    head.append(name);
    if (t.status === 'approval' || t.status === 'ready') head.append(el('span', 'chief-gap'), el('small', null, t.since ? laneStatus.formatRelativeTime(t.since) : ''));
    row.append(head, el('p', null, about(t)));
    if (t.status === 'approval') {
      const entry = asked.get(t.windowId);
      const ask = button('chief-link', entry ? 'Hide question' : 'Show question', () => {
        if (asked.delete(t.windowId)) redraw();
        else show(t);
      });
      ask.dataset.id = `ask-${t.windowId}`;
      ask.disabled = !connected;
      ask.setAttribute('aria-expanded', String(!!entry));
      row.append(ask);
      if (entry) row.append(questionNode(t, entry));
    }
    return row;
  }

  function queueNode(m, q) {
    const box = el('section', 'chief-rail-queue');
    const head = el('h2');
    const all = button('chief-rail-title', 'Queue', () => require('../terminal').getMultiTerminalUI().showQueue());
    all.dataset.id = 'queue';
    all.title = 'Open the Queue';
    head.append(all, el('span', 'chief-rail-n', q.items.length || ''));
    box.append(head);
    if (!q.items.length) { box.append(el('p', null, 'Nothing queued. Add a task or a spec from its board.')); return box; }
    const list = el('ul');
    for (const it of q.items) {
      const li = el('li', `is-${it.state}`);
      const title = el('span', null, it.title || it.ref);
      title.title = it.title || it.ref;
      li.append(title, el('em', null, queueView.STATE_LABELS[it.state] || it.state));
      list.append(li);
    }
    box.append(list);
    if (problem) { const p = el('p', 'chief-ask-warning'); p.append(icon(TriangleAlert), el('span', null, problem)); box.append(p); }
    const foot = el('div', 'chief-rail-run');
    const start = button('chief-btn', 'Start queue', async () => {
      start.disabled = true;
      const r = await chats.call(at.projectPath, at.key, 'queueStart');
      problem = r.ok ? '' : r.message || r.reason || 'The queue could not be started.';
      start.disabled = false;
      redraw();
    });
    start.dataset.id = 'start';
    start.disabled = !q.waiting || !m.connected;
    start.title = 'The Chief starts each item in its own worktree and terminal';
    const step = (by) => { const n = Math.max(1, Math.min(9, q.parallel + by)); if (n !== q.parallel) queueView.setParallel(n, m.serverKey); };
    const less = iconButton(Minus, 'Fewer at once', () => step(-1), 13);
    const more = iconButton(Plus, 'More at once', () => step(1), 13);
    less.dataset.id = 'less';
    more.dataset.id = 'more-at-once';
    less.disabled = q.parallel <= 1;
    more.disabled = q.parallel >= 9;
    foot.append(start, el('span', 'chief-gap'), less, el('span', 'chief-rail-par', `${q.parallel} at once`), more);
    box.append(foot);
    return box;
  }

  function redraw(reveal = null) {
    const m = at && chats.machine(at.projectPath, at.key);
    if (!m) return;
    const list = rows();
    for (const [id, entry] of asked) {
      const t = list.find((x) => x.windowId === id);
      if ((!t || t.status !== 'approval') && entry.busy !== 'answering') asked.delete(id);
    }
    const groups = M.agentGroups(list);
    const q = M.queueOf(queueView.current(), { projectPath: at.projectPath, serverKey: m.serverKey });
    const sig = JSON.stringify([at, m.connected, problem, q, [...asked], groups.map((g) => [g.key, g.agents.map((t) => [t.windowId, t.name, t.workspaceName, about(t), laneStatus.formatRelativeTime(t.since)])])]);
    if (sig === drawn) return;
    drawn = sig;
    const focus = node.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    const top = node.scrollTop;
    const nodes = groups.map((g) => {
      const box = el('section', `chief-rail-group is-${g.key}`);
      const head = el('h2', null, g.label);
      head.append(el('span', 'chief-rail-n', g.agents.length));
      box.append(head, ...g.agents.map((t) => agentNode(t, m.connected)));
      return box;
    });
    if (!nodes.length) {
      const none = el('section', 'chief-rail-group');
      none.append(el('h2', null, 'Agents'), el('p', null, `No terminals on ${m.serverKey ? m.label : 'this Mac'} yet. Ask the Chief to start a task.`));
      nodes.push(none);
    }
    node.replaceChildren(...nodes, queueNode(m, q));
    node.scrollTop = top;
    const back = focus && node.querySelector(`[data-id="${CSS.escape(focus)}"]`);
    if (back) back.focus();
    const shown = reveal && node.querySelector(`[data-terminal="${CSS.escape(reveal)}"]`);
    if (shown) shown.scrollIntoView({ block: 'nearest' });
  }

  return {
    node,
    draw(next) {
      if (next && (!at || next.projectPath !== at.projectPath || next.key !== at.key)) { at = next; asked.clear(); problem = ''; }
      redraw();
    },
    agentsWaiting: () => rows().filter((t) => t.status === 'approval').length,
  };
}

module.exports = { createRail };
