/**
 * chatTranscript — what an agent session's chat shows, from its events alone
 * (shape-chat-screen T04).
 *
 * Pure: no DOM, no IPC, no host. It knows the session layer's events
 * (agentSessionHost / claudeHeadless) and nothing of Shape or a brief, so any
 * host that runs an agent on the layer can draw its chat with chatView.js.
 *
 *   events (in seq order) ──transcript()──▶ { items, status, working, live }
 *
 * - The session's first `user` event is the host's opening prompt: not drawn,
 *   unless the host says the user wrote it (`opening: true`, the Chief's).
 * - A `user` event with an `origin` was written by the host, not the user: the
 *   item keeps the origin, and the host decides how it reads.
 * - A `host` event (agentSessionHost.annotate) is an item of kind `host`.
 * - A tool the agent used is one `activity` item, done or failed when its
 *   result arrives. AskUserQuestion's own use is not drawn: its `question`
 *   item is.
 * - A question or permission is live until its `answer`, or until the
 *   session stops (the layer settles pending requests on stop without logging
 *   an answer).
 * - The status folds the way agentSessionCore.nextStatus does.
 *
 * Items carry `key` (the seq of the event that made them): a view keys its
 * nodes by it, and re-draws one when the item changes.
 */

const { nextStatus, messageFor } = require('../../shared/agentSessionCore');

const ASK_USER_QUESTION = 'AskUserQuestion';

function obj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/** Events by seq, each once, in order: what arrives twice (the view's load racing a push) counts once. */
function orderEvents(events) {
  const bySeq = new Map();
  for (const e of Array.isArray(events) ? events : []) {
    const ev = obj(e);
    if (Number.isInteger(ev.seq) && typeof ev.type === 'string' && !bySeq.has(ev.seq)) bySeq.set(ev.seq, ev);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function errorText(event) {
  return str(event.message) || messageFor(str(event.reason));
}

/**
 * Events → `{ items, status, working, live }`.
 *   items:   [{ key, at?, kind, … }] in order — kinds: user, agent, activity,
 *            question, permission, host, notice, error
 *   status:  'idle' | 'working' | 'stopped' (before any event: 'idle')
 *   working: the agent is mid-turn and nothing waits on the user
 *   live:    request ids of questions and permissions still waiting
 */
function transcript(events, { status: initial = 'idle', opening = false } = {}) {
  const items = [];
  const stamped = (e, item) => (str(e.at) ? { key: e.seq, at: e.at, ...item } : { key: e.seq, ...item });
  const activities = new Map(); // toolUseId → item
  const requests = new Map(); // requestId → item
  let status = initial;
  let promptSeen = opening;

  const settleAll = () => {
    for (const item of requests.values()) item.live = false;
  };

  for (const e of orderEvents(events)) {
    status = nextStatus(status, e);
    switch (e.type) {
      case 'user':
        if (!promptSeen) {
          promptSeen = true; // the host's opening prompt
          break;
        }
        items.push(stamped(e, { kind: 'user', text: str(e.text), ...(str(e.origin) ? { origin: e.origin } : {}) }));
        break;
      case 'text':
        if (str(e.text)) items.push(stamped(e, { kind: 'agent', text: e.text }));
        break;
      case 'host':
        items.push(stamped(e, { kind: 'host', name: str(e.name), data: obj(e.data) }));
        break;
      case 'tool_use': {
        if (e.name === ASK_USER_QUESTION) break;
        const item = stamped(e, {
          kind: 'activity', name: str(e.name), input: obj(e.input), hostTool: e.hostTool === true,
          state: 'running', resultText: '',
        });
        items.push(item);
        if (str(e.toolUseId)) activities.set(e.toolUseId, item);
        break;
      }
      case 'tool_result': {
        const item = activities.get(str(e.toolUseId));
        if (item) {
          item.state = e.isError === true ? 'error' : 'done';
          item.resultText = str(e.text);
        }
        break;
      }
      case 'question': {
        const questions = (Array.isArray(e.questions) ? e.questions : []).filter((q) => str(obj(q).question));
        const item = stamped(e, { kind: 'question', requestId: str(e.requestId), questions, live: true, answers: undefined });
        items.push(item);
        requests.set(item.requestId, item);
        break;
      }
      case 'permission': {
        const item = stamped(e, { kind: 'permission', requestId: str(e.requestId), tool: str(e.tool), input: obj(e.input), live: true, allow: undefined });
        items.push(item);
        requests.set(item.requestId, item);
        break;
      }
      case 'answer': {
        const item = requests.get(str(e.requestId));
        if (!item) break;
        item.live = false;
        if (item.kind === 'question') item.answers = e.answers && typeof e.answers === 'object' ? e.answers : null;
        if (item.kind === 'permission') item.allow = e.allow === true;
        break;
      }
      case 'turn_end':
        if (e.ok === false) items.push(stamped(e, { kind: 'error', text: str(e.text) || messageFor('cliError') }));
        break;
      case 'error':
        items.push(stamped(e, { kind: 'error', text: errorText(e) }));
        break;
      case 'stopped':
        settleAll();
        for (const item of activities.values()) if (item.state === 'running') item.state = 'stopped';
        items.push(stamped(e, { kind: 'notice', what: 'stopped', text: 'The session stopped.', ...(str(e.reason) ? { reason: e.reason } : {}) }));
        break;
      case 'resumed':
        items.push(stamped(e, { kind: 'notice', what: 'resumed', text: 'The session resumed.' }));
        break;
      default:
        break; // started, tool_call (the host answers it), and events this view does not draw
    }
  }

  const live = [...requests.values()].filter((item) => item.live).map((item) => item.requestId);
  return { items, status, working: status === 'working' && live.length === 0, live };
}

/**
 * A question's answers as the layer takes them: `{ [question text]: label |
 * label[] }`, from `picks` (`{ [question text]: label[] }`) and typed text
 * (`{ [question text]: string }`), typed text winning. A question left empty
 * is left out; nothing at all → null (the layer's "no answer").
 */
function questionAnswers(questions, picks = {}, typed = {}) {
  const out = {};
  for (const q of Array.isArray(questions) ? questions : []) {
    const text = str(obj(q).question);
    if (!text) continue;
    const own = str(obj(typed)[text]).trim();
    const chosen = (Array.isArray(obj(picks)[text]) ? obj(picks)[text] : []).filter((l) => typeof l === 'string' && l);
    if (own) out[text] = own;
    else if (chosen.length) out[text] = q.multiSelect ? chosen : chosen[0];
  }
  return Object.keys(out).length ? out : null;
}

/** One click answers it outright: a single question that takes one pick. */
function answersOnClick(questions) {
  return Array.isArray(questions) && questions.length === 1 && !obj(questions[0]).multiSelect;
}

/** How an answered question reads afterwards: "Q — A" lines; null answers → skipped. */
function answerLines(questions, answers) {
  if (answers === null) return ['Skipped'];
  const a = obj(answers);
  return (Array.isArray(questions) ? questions : [])
    .filter((q) => Object.prototype.hasOwnProperty.call(a, str(obj(q).question)))
    .map((q) => {
      const value = a[q.question];
      return `${q.header || q.question} — ${Array.isArray(value) ? value.join(', ') : str(value)}`;
    });
}

module.exports = {
  ASK_USER_QUESTION,
  orderEvents,
  transcript,
  questionAnswers,
  answersOnClick,
  answerLines,
};
