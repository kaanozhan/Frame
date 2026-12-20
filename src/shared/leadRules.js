/**
 * leadRules — the rules behind the Chief (lead-agent spec, T01).
 *
 * Pure: no I/O, no clocks, no timers. The host (`src/main/leadHost.js`) and
 * both machine adapters call these with the facts they gathered, so the same
 * decisions hold on the desktop and on a Frame Server.
 *
 * - Status: what a terminal is doing, from Claude Code's own OSC 7501
 *   program-status report (plan D7) and, for plain shells, the foreground
 *   process. Anything we cannot tell is `unknown` — and a send to it is
 *   refused, never guessed.
 * - Scope: one project on one machine; never a home terminal, never the
 *   Chief itself (spec C3/C4).
 * - Refusals: hold in both modes (spec C7/C8). Full auto only removes the
 *   per-action approval.
 * - Approvals: generic `{ action, target, summary, payload }` records, so the
 *   work-queue spec can ask for "open a terminal" with the same card (D19).
 *   The first decision wins (D17).
 * - Delivery: per-target FIFO, gated on the target being ready and on the
 *   user not having typed there for a few seconds (D15).
 */

const STATUS = Object.freeze({
  READY: 'ready',       // agent at its input box, or a shell at its prompt
  WORKING: 'working',   // agent mid-turn — a send is queued until it's ready
  APPROVAL: 'approval', // agent waits on the user (permission, question, auth)
  BUSY: 'busy',         // a non-agent program owns the terminal (dev server, tests)
  UNKNOWN: 'unknown',   // an agent that reports nothing (old CLI, Codex, …)
  ENDED: 'ended'        // the terminal is gone
});

const MODES = Object.freeze({ USER_GUIDED: 'user-guided', FULL_AUTO: 'full-auto' });
const DEFAULT_MODE = MODES.USER_GUIDED;

/** CLIs that are agents: a terminal running one without a status report is `unknown`, not `busy`. */
const AGENT_PROCESSES = ['claude', 'codex', 'gemini', 'opencode'];

/** How long after the user's last keystroke a send waits (D15). */
const USER_QUIET_MS = 4000;

/**
 * An OSC 7501 report (`{ state, kind?, msg? }`, see shared/programStatus) →
 * `{ status, kind?, error? }`. idle / done / clear are all "at the input box";
 * error is too, with the failure carried along. A state this version does not
 * know is `unknown` — a newer CLI must not read as ready by accident.
 */
function mapProgramState(report) {
  const state = report && report.state;
  switch (state) {
    case 'idle':
    case 'done':
    case 'clear':
      return { status: STATUS.READY };
    case 'error':
      return { status: STATUS.READY, error: (report.msg || 'the last turn failed') };
    case 'working':
      return { status: STATUS.WORKING };
    case 'blocked':
      return { status: STATUS.APPROVAL, kind: report.kind || null };
    default:
      return { status: STATUS.UNKNOWN };
  }
}

/**
 * A process or shell name reduced to the program: no path, no login shell's
 * leading "-", no ".exe". On Linux node-pty reports argv[0], so a spawned
 * shell is "/bin/bash" there and "bash" on macOS. Compare names only like this.
 */
function baseName(name) {
  return typeof name === 'string' ? name.split(/[\\/]/).pop().replace(/^-/, '').replace(/\.exe$/i, '').toLowerCase() : '';
}

// Claude Code's native installer runs `~/.local/share/claude/versions/<x.y.z>`,
// so the foreground process is named after its version, not "claude".
const NATIVE_CLAUDE_NAME = /^\d+\.\d+\.\d+$/;

function isAgentProcess(name) {
  const b = baseName(name);
  return !!b && (NATIVE_CLAUDE_NAME.test(b) || AGENT_PROCESSES.some((a) => b === a || b.startsWith(`${a}-`)));
}

/**
 * What a terminal is doing.
 *
 * @param {object} f
 * @param {boolean} f.alive            the PTY still exists
 * @param {string|null} f.foreground   foreground process name (null = cannot tell, e.g. Windows)
 * @param {string|null} f.shellName    the shell the terminal was spawned with
 * @param {object|null} f.agentState   last OSC 7501 report of the session in it, or null
 * @returns {{ status: string, agent: string|null, kind?: string|null, error?: string }}
 */
function deriveStatus({ alive = true, foreground = null, shellName = null, agentState = null } = {}) {
  if (!alive) return { status: STATUS.ENDED, agent: null };
  const fg = baseName(foreground);
  const shell = baseName(shellName);
  // Back at the shell prompt: whatever an agent reported before is stale —
  // the CLI has exited.
  if (fg && shell && fg === shell) return { status: STATUS.READY, agent: null };
  if (agentState) {
    return { ...mapProgramState(agentState), agent: fg && fg !== shell ? fg : 'claude' };
  }
  if (!fg) return { status: STATUS.UNKNOWN, agent: null };
  if (isAgentProcess(fg)) return { status: STATUS.UNKNOWN, agent: fg };
  return { status: STATUS.BUSY, agent: null };
}

/**
 * The terminals a Chief may see: same project, same machine, no home
 * terminals, not the Chief itself. Terminals carry `{ id, projectPath,
 * machine, home?, lead? }`; `machine` is the adapter's own key (the desktop or
 * a server key), so a list from one machine can never leak into another's
 * Chief even if both were merged by mistake.
 */
function scopeFilter(terminals, { projectPath, machine, chiefId = null } = {}) {
  if (!Array.isArray(terminals) || !projectPath) return [];
  return terminals.filter((t) => t
    && t.projectPath === projectPath
    && (machine === undefined || t.machine === machine)
    && !t.home
    && t.id !== chiefId
    && !t.lead);
}

function isMultiLine(text) {
  return typeof text === 'string' && /[\r\n]/.test(text.replace(/[\r\n]+$/, ''));
}

/**
 * Why a send must not go out, or null when it may (queued or not). Holds in
 * both modes (spec C8).
 *
 * @param {object|null} target  `{ id, status, kind?, pasteMode? }` with status from deriveStatus
 * @param {object} ctx          `{ chiefId, inScope, orchestrationIds: Set|Array, text }`
 * @returns {{ code: string, reason: string }|null}
 */
function sendRefusal(target, { chiefId = null, inScope = true, orchestrationIds = [], text = '' } = {}) {
  if (!target) return { code: 'not-found', reason: 'No such terminal on this machine.' };
  if (target.id === chiefId) return { code: 'self', reason: 'The Chief cannot send to itself.' };
  if (!inScope) return { code: 'out-of-scope', reason: 'That terminal is not part of this project on this machine.' };
  const orch = orchestrationIds instanceof Set ? orchestrationIds : new Set(orchestrationIds || []);
  if (orch.has(target.id)) return { code: 'conductor-lane', reason: 'That terminal belongs to a running conductor session; the Chief may read it but not write to it.' };
  if (typeof text !== 'string' || !text.trim()) return { code: 'empty', reason: 'Nothing to send.' };
  switch (target.status) {
    case STATUS.APPROVAL:
      return { code: 'awaiting-user', reason: `The agent there is waiting on a prompt (${target.kind || 'a prompt'}); text is never typed into a prompt — answer it with terminal_answer, or leave it to the user.` };
    case STATUS.UNKNOWN:
      return { code: 'status-unknown', reason: 'That terminal reports no agent status (an older CLI, Codex, or a session started before Frame enabled status reports). Restart the session there or ask the user.' };
    case STATUS.BUSY:
      return { code: 'busy-process', reason: 'A program is running in that terminal; it is not waiting for input.' };
    case STATUS.ENDED:
      return { code: 'ended', reason: 'That terminal has closed.' };
    default:
      break;
  }
  if (isMultiLine(text) && !target.pasteMode) {
    return { code: 'multiline-no-paste', reason: 'Multi-line text can only go to a program that accepts pastes; send one line.' };
  }
  return null;
}

/**
 * Why the Chief may not answer the prompt in `target`, or null when it may
 * (chief-single-point-of-contact T09). This reverses lead-agent's "send never
 * answers prompts" by the user's decision of 2026-12-06 — through its own
 * action, with a card in user-guided mode — but a sign-in stays with the user,
 * and conductor lanes stay read-only.
 *
 * @param {object|null} target  `{ id, status, kind? }`
 * @param {object} ctx          `{ chiefId, inScope, orchestrationIds }`
 * @returns {{ code: string, reason: string }|null}
 */
function answerRefusal(target, { chiefId = null, inScope = true, orchestrationIds = [] } = {}) {
  if (!target) return { code: 'not-found', reason: 'No such terminal on this machine.' };
  if (target.id === chiefId) return { code: 'self', reason: 'The Chief cannot answer its own prompts.' };
  if (!inScope) return { code: 'out-of-scope', reason: 'That terminal is not part of this project on this machine.' };
  const orch = orchestrationIds instanceof Set ? orchestrationIds : new Set(orchestrationIds || []);
  if (orch.has(target.id)) return { code: 'conductor-lane', reason: 'That terminal belongs to a running conductor session; the Chief may read it but not write to it.' };
  if (target.status !== STATUS.APPROVAL) {
    return { code: 'not-waiting', reason: `That terminal is not waiting on a prompt (it is ${target.status || 'unknown'}). Use terminal_send once it is ready.` };
  }
  if (target.kind === 'auth') return { code: 'sign-in', reason: 'The agent there waits on a sign-in; only the user can do that.' };
  return null;
}

/**
 * Why a queued item must not be written now, or null when it may
 * (chief-single-point-of-contact T01). Runs right before every write, because
 * a target can change between the request and the delivery — a send approved
 * minutes later, or one queued behind a long turn. Above all: an item meant
 * for an agent is never typed into the shell that agent left behind.
 *
 * @param {object} item    `{ text, expectAgent?, system? }` — `expectAgent`:
 *                         the target ran an agent when the item was asked for;
 *                         `system`: Frame's own item into the Chief (a note,
 *                         the Start-queue prompt) or a queue start's prompt
 * @param {object|null} target  `{ id, status, agent?, kind?, pasteMode? }` now
 * @param {object} ctx     as sendRefusal's
 * @returns {{ code: string, reason: string }|null}
 */
function deliveryRefusal(item, target, { chiefId = null, inScope = true, orchestrationIds = [] } = {}) {
  if (!item) return { code: 'empty', reason: 'Nothing to send.' };
  if (!target) return { code: 'not-found', reason: 'The terminal is gone.' };
  if (target.status === STATUS.ENDED) return { code: 'ended', reason: 'That terminal has closed.' };
  if (item.expectAgent && !target.agent) {
    return { code: 'agent-gone', reason: 'The agent this was meant for has exited; nothing was typed into the shell it left behind.' };
  }
  // Frame's own items may go to the Chief itself, which is outside its scope.
  return sendRefusal(target, item.system
    ? { chiefId: null, inScope: true, orchestrationIds: [], text: item.text }
    : { chiefId, inScope, orchestrationIds, text: item.text });
}

/**
 * Whether `action` needs the user's approval in `mode` (D19: each action
 * declares it). Two things always ask, full auto included
 * (chief-single-point-of-contact): a send to a plain shell — no agent there,
 * so the text runs as a command (T02) — and an answer that leaves a lasting
 * permission behind, such as "always allow" or "switch to auto mode".
 */
function needsApproval(action, mode = DEFAULT_MODE, { shellTarget = false, lasting = false } = {}) {
  if (action && action.approval === false) return false;
  if (shellTarget || lasting) return true;
  return mode !== MODES.FULL_AUTO;
}

function normalizeMode(mode) {
  return mode === MODES.FULL_AUTO ? MODES.FULL_AUTO : MODES.USER_GUIDED;
}

// ─── approvals ─────────────────────────────────────────────

const DECISIONS = ['approved', 'rejected', 'edited'];
/** A rejection's reason: a message, not a document. */
const MAX_REASON = 2000;

/**
 * A pure approval book. State is plain data so the host can persist or send
 * it; every transition returns `{ state, changed, record }`.
 */
function createApprovals() {
  return { seq: 0, records: [] };
}

function requestApproval(state, { id = null, action, target = null, summary = '', payload = null, chiefId = null, at = 0 } = {}) {
  const seq = state.seq + 1;
  const record = { id: id || `ap-${seq}`, action, target, summary, payload, chiefId, status: 'pending', at, decidedAt: null, text: null };
  return { state: { seq, records: [...state.records, record] }, changed: true, record };
}

/**
 * Apply a decision. The first one wins: a record that is no longer pending
 * is left alone (two desktops answering the same server approval). A
 * rejection may carry the user's `reason`, which the Chief gets
 * (chief-chat-screen T02).
 */
function decideApproval(state, id, { decision, text = null, reason = null, at = 0 } = {}) {
  const i = state.records.findIndex((r) => r.id === id);
  const current = i >= 0 ? state.records[i] : null;
  if (!current || current.status !== 'pending' || !DECISIONS.includes(decision)) {
    return { state, changed: false, record: current };
  }
  const why = decision === 'rejected' && typeof reason === 'string' ? reason.trim().slice(0, MAX_REASON) : '';
  const record = { ...current, status: decision, decidedAt: at, text: decision === 'edited' ? (text || '') : null, ...(why ? { reason: why } : {}) };
  const records = state.records.slice();
  records[i] = record;
  return { state: { ...state, records }, changed: true, record };
}

/** Cancel every pending record matching `pred` (its target or its Chief went away), keeping why. */
function cancelApprovals(state, pred, { at = 0, reason = null } = {}) {
  const cancelled = [];
  const records = state.records.map((r) => {
    if (r.status !== 'pending' || !pred(r)) return r;
    const next = { ...r, status: 'cancelled', decidedAt: at, ...(reason ? { reason } : {}) };
    cancelled.push(next);
    return next;
  });
  return { state: cancelled.length ? { ...state, records } : state, changed: cancelled.length > 0, cancelled };
}

function pendingApprovals(state) {
  return state.records.filter((r) => r.status === 'pending');
}

/** Drop decided records, keeping the book small; pending ones always stay. */
function pruneApprovals(state, keep = 50) {
  const pending = state.records.filter((r) => r.status === 'pending');
  const decided = state.records.filter((r) => r.status !== 'pending').slice(-keep);
  return { ...state, records: [...decided, ...pending].sort((a, b) => a.at - b.at) };
}

// ─── event notes (chief-single-point-of-contact T05) ───────

const EVENTS = Object.freeze({ FINISHED: 'finished', WAITING: 'waiting', EXITED: 'exited', CLOSED: 'closed' });

/** Prompt kinds Claude reports (OSC 7501 `kind`); anything else is not repeated. */
const PROMPT_KINDS = ['permission', 'question', 'auth'];

function entriesOf(snapshot) {
  if (!snapshot) return [];
  return snapshot instanceof Map ? [...snapshot.entries()] : Object.entries(snapshot);
}

/**
 * What changed between two status snapshots (`id → { status, agent, kind? }`)
 * that the Chief should hear about. Only agent terminals — an agent there
 * before or after — and only:
 *   finished  working → ready, the agent still there
 *   waiting   → approval (a permission prompt, a question, a sign-in)
 *   exited    the agent left; the terminal is back at its shell
 *   closed    the terminal ended or disappeared
 * A terminal new in `next` is not news; neither are shells and dev servers.
 */
function statusEvents(prev, next) {
  const before = new Map(entriesOf(prev));
  const after = new Map(entriesOf(next));
  const out = [];
  for (const [id, n] of after) {
    const p = before.get(id);
    if (!p || !n) continue;
    if (!(p.agent || n.agent)) continue;
    if (n.status === STATUS.ENDED) {
      if (p.status !== STATUS.ENDED) out.push({ id, event: EVENTS.CLOSED });
    } else if (n.status === STATUS.APPROVAL) {
      if (p.status !== STATUS.APPROVAL) out.push({ id, event: EVENTS.WAITING, kind: n.kind || null });
    } else if (p.agent && !n.agent) {
      out.push({ id, event: EVENTS.EXITED });
    } else if (p.status === STATUS.WORKING && n.status === STATUS.READY) {
      out.push({ id, event: EVENTS.FINISHED });
    }
  }
  for (const [id, p] of before) {
    if (!after.has(id) && p && p.agent && p.status !== STATUS.ENDED) out.push({ id, event: EVENTS.CLOSED });
  }
  return out;
}

const EVENT_TEXT = {
  [EVENTS.FINISHED]: () => 'finished its turn (ready)',
  [EVENTS.WAITING]: (kind) => `waiting on the user (${PROMPT_KINDS.includes(kind) ? kind : 'a prompt'})`,
  [EVENTS.EXITED]: () => 'its agent exited (back at the shell)',
  [EVENTS.CLOSED]: () => 'closed'
};

/** Queue item states a note may name (queueRules' states). */
const ITEM_STATES = ['queued', 'running', 'needs-you', 'review', 'done', 'failed', 'interrupted'];

/** The sidebar's name for the project's own checkout ('main'): where the user sees its terminals. */
const MAIN_WORKSPACE_NAME = 'Project folder';

/**
 * Where a terminal is, as the user reads it: its workspace's name; the
 * project folder for main; else (a workspace Frame has no name for) its id.
 */
function workspacePlace(workspace, workspaceName) {
  if (typeof workspaceName === 'string' && workspaceName) return workspaceName;
  return !workspace || workspace === 'main' ? MAIN_WORKSPACE_NAME : `workspace ${workspace}`;
}

/**
 * What a send or answer card says (chief-report-each-terminal-by-the-name):
 * the target as the user sees it, "2nd Terminal (violet)" or "2nd Terminal
 * (Project folder)" — its id only while no window has named it.
 *
 * @param {object} t
 * @param {'terminal_send'|'terminal_answer'} t.action
 * @param {string} [t.name]           the terminal's on-screen name
 * @param {string} [t.id]             its id, used while it has no name
 * @param {string} [t.workspace]      workspace id ('main': the project folder)
 * @param {string} [t.workspaceName]  that workspace's name
 * @param {string} [t.answer]         the option an answer picks
 * @param {boolean} [t.lasting]       the option leaves a lasting permission
 * @param {boolean} [t.shell]         a plain shell: the text runs as a command
 */
function targetSummary({ action, name = null, id = null, workspace = 'main', workspaceName = null, answer = null, lasting = false, shell = false } = {}) {
  const who = `${name || id || 'a terminal'} (${workspacePlace(workspace, workspaceName)})`;
  if (action === 'terminal_answer') return `Answer ${who}${answer ? `: ${answer}` : ''}${lasting ? ' — a lasting permission' : ''}`;
  return `Send to ${who}${shell ? ' — runs as a shell command' : ''}`;
}

/**
 * The note Frame writes into the Chief's session. It is typed into the
 * Chief's input, so Claude reads it with the user's authority — it therefore
 * carries only Frame's own facts: the terminal as the user sees it (its
 * workspace's name and its on-screen name, Frame's or the user's rename)
 * with its id in parentheses for the tools, what happened, a known prompt
 * kind, and a queue item's id and state. Never text from a screen, a
 * transcript or a status message: an agent's output must not be able to
 * instruct the Chief. The last event per terminal wins; at most `maxLines`
 * lines, then "+n more".
 *
 *   - violet · 2nd Terminal (term-12): finished its turn (ready)
 *
 * A terminal no window has named yet is an "unnamed terminal"; a workspace
 * without a known name is shown by its id.
 *
 * @param {object[]} events  from statusEvents — extra fields are ignored
 * @param {object} o
 * @param {(id) => string|null} [o.workspaceOf]      workspace id
 * @param {(id) => string|null} [o.workspaceNameOf]  that workspace's name
 * @param {(id) => string|null} [o.nameOf]           the terminal's on-screen name
 * @param {(id) => { id, state }|null} [o.queueItemOf]
 */
function formatNote(events, { workspaceOf = () => null, workspaceNameOf = () => null, nameOf = () => null, queueItemOf = () => null, maxLines = 8 } = {}) {
  const last = new Map();
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || typeof e.id !== 'string' || !EVENT_TEXT[e.event]) continue;
    last.delete(e.id); // re-insert so the order follows the latest change
    last.set(e.id, { id: e.id, event: e.event, kind: e.kind });
  }
  if (!last.size) return '';
  // Names Frame keeps (ids, terminal and workspace names): letters, digits and a few separators only.
  const safe = (v) => String(v).replace(/\s+/g, ' ').replace(/[^\p{L}\p{N}_.@/ ·-]/gu, '').replace(/ {2,}/g, ' ').trim().slice(0, 60);
  const lines = [...last.values()].map(({ id, event, kind }) => {
    const ws = workspaceOf(id);
    const wsName = workspaceNameOf(id);
    const name = nameOf(id);
    const item = queueItemOf(id);
    const place = workspacePlace(ws ? safe(ws) : null, wsName ? safe(wsName) : null);
    const queue = item && typeof item.id === 'string' ? ` · queue item ${safe(item.id)}${ITEM_STATES.includes(item.state) ? ` (${item.state})` : ''}` : '';
    return `- ${place} · ${(name && safe(name)) || 'unnamed terminal'} (${safe(id)})${queue}: ${EVENT_TEXT[event](kind)}`;
  });
  const shown = lines.slice(0, maxLines);
  if (lines.length > maxLines) shown.push(`- +${lines.length - maxLines} more`);
  return `[Frame] Terminal update (status only — read a terminal for details):\n${shown.join('\n')}`;
}

/**
 * What a Chief start says to the user (chief-delegation-without-the-queue):
 * the approval card's summary, naming the work and where it runs. The title
 * is the Chief's words or a task's, so it is cut to one short line; a
 * workspace is "new" until it exists, named after the work when a name is
 * known yet (it may still get a `-2`).
 *
 * @param {object} w
 * @param {'task_delegate'|'work_start'} w.action
 * @param {'task'|'spec'} [w.kind]           work_start only
 * @param {string} [w.title]                 the task's title
 * @param {string} [w.ref]                   the spec's slug
 * @param {string} [w.flowMode]              'full-auto' | 'step-by-step' (spec)
 * @param {{ name?: string, existing?: boolean }} [w.workspace]
 */
function workSummary({ action, kind = 'task', title = '', ref = '', flowMode = null, workspace = {} } = {}) {
  const line = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const ws = workspace || {};
  const name = line(ws.name, 48);
  const where = ws.existing ? `workspace ${name || '(unnamed)'}` : `a new workspace${name ? ` ${name}` : ''}`;
  const task = `task "${line(title, 80) || line(ref, 80)}"`;
  if (action === 'task_delegate') return `Delegate ${task} — ${where}, opens a terminal`;
  const what = kind === 'spec' ? `spec ${line(ref, 64)} (${flowMode === 'full-auto' ? 'full auto' : 'next phase'})` : task;
  return `Start ${what} in ${where} — opens a terminal`;
}

// ─── delivery ──────────────────────────────────────────────

/**
 * Whether the head of a target's queue may go out now, and if not, how long
 * to wait before asking again (null = wait for a status change).
 */
function deliveryGate({ status, lastUserInputAt = null, now = 0, quietMs = USER_QUIET_MS } = {}) {
  if (status !== STATUS.READY) return { ok: false, waitMs: null, why: status };
  if (lastUserInputAt && now - lastUserInputAt < quietMs) {
    return { ok: false, waitMs: quietMs - (now - lastUserInputAt), why: 'user-typing' };
  }
  return { ok: true, waitMs: 0, why: null };
}

/** FIFO per target: enqueue keeps order; the head is the only deliverable item. */
function enqueue(queues, targetId, item) {
  const next = new Map(queues);
  next.set(targetId, [...(queues.get(targetId) || []), item]);
  return next;
}

function head(queues, targetId) {
  const q = queues.get(targetId);
  return q && q.length ? q[0] : null;
}

function dequeue(queues, targetId) {
  const next = new Map(queues);
  const q = (queues.get(targetId) || []).slice(1);
  if (q.length) next.set(targetId, q); else next.delete(targetId);
  return next;
}

/** Remove every queued item for a target (it closed); returns the dropped items too. */
function dropTarget(queues, targetId) {
  const dropped = queues.get(targetId) || [];
  const next = new Map(queues);
  next.delete(targetId);
  return { queues: next, dropped };
}

module.exports = {
  STATUS,
  MODES,
  DEFAULT_MODE,
  AGENT_PROCESSES,
  USER_QUIET_MS,
  mapProgramState,
  baseName,
  isAgentProcess,
  deriveStatus,
  scopeFilter,
  isMultiLine,
  sendRefusal,
  answerRefusal,
  deliveryRefusal,
  needsApproval,
  normalizeMode,
  createApprovals,
  requestApproval,
  decideApproval,
  cancelApprovals,
  pendingApprovals,
  pruneApprovals,
  EVENTS,
  statusEvents,
  formatNote,
  MAIN_WORKSPACE_NAME,
  targetSummary,
  workSummary,
  deliveryGate,
  enqueue,
  head,
  dequeue,
  dropTarget
};
