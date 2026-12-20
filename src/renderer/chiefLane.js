/**
 * chiefLane — the Chief's row in the sidebar, and the terminal Chief of
 * servers without the conversation (lead-agent spec; chief-chat-screen T10).
 *
 * The row opens the Chief on its remembered machine: a screen in the center
 * (chief/chiefScreen.js), or a terminal on a Frame Server that cannot run the
 * conversation. The number on it is everything waiting on the user over all
 * machines; clicking it decides right there (chief/chiefPeek.js), also from
 * the collapsed strip. A new card raises a notice while its Chief is not on
 * screen. Needs you and the palette's Start queue read from here.
 *
 * A server's terminal Chief ("Chief · host", T12) runs in the project's clone
 * there and keeps working while this Mac is away. On top of it this module
 * draws the Start overlay with the send-mode switch, a mode chip and the queue
 * bar while the session runs, its approval cards, and a notice when a plain
 * `claude` runs there without the Chief's tools (rules in shared/chiefLink).
 *
 * Everything the Chief can do is decided in the main process (leadHost);
 * this module only shows state and relays the user's clicks.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const { targetSummary, isAgentProcess } = require('../shared/leadRules');
const chiefLink = require('../shared/chiefLink');
const state = require('./state');
const notify = require('./notify');
const laneStatus = require('./laneStatus');
const chiefChats = require('./chief/chiefChats');
const chiefScreen = require('./chief/chiefScreen');
const M = require('./chief/chiefModel');
const { terminalsOf, openTerminal } = require('./chief/chiefTerminals');
const { keepEdits } = require('./chief/decisionCard');
const { createPeek } = require('./chief/chiefPeek');

// How often a running session's link is asked again: a Chief quit and a plain
// `claude` started between two process polls changes no process name.
const LINK_CHECK_MS = 5000;

const MODES = [
  { id: 'user-guided', label: 'User-guided', hint: 'Every message the Chief sends waits for your approval here.' },
  { id: 'full-auto', label: 'Full auto', hint: 'The Chief sends without asking. Terminals waiting on you, and conductor lanes, are still off-limits.' }
];

let ui = null;
let manager = null;
// terminalId → { projectPath, session (shared/chiefLink), mode, pending: [], els }
const chiefs = new Map();
const ensuring = new Set(); // `projectPath#serverKey` with an ensure in flight
let serverTimer = null;

let navMenuOpen = false;
let peek = null;       // the popover on the row's number
let surface = null;    // what the center shows (projectListUI tells)
let lit = false;       // the row as last drawn: the Chief is what the center shows
const seen = new Map(); // projectPath#key → ids already announced
let toast = null;      // { id, close } of the notice on a waiting card

const serverKeyOf = (id) => { const m = /^srv-([0-9a-z]+)\./.exec(String(id)); return m ? m[1] : null; };

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ─── a server's terminal Chief ────────────────────────────

/** One terminal Chief per connected server that holds this project's workspaces (T12) and has no conversation to offer. */
async function ensureServers(projectPath) {
  let targets = [];
  try {
    targets = await ipcRenderer.invoke(IPC.LEAD_SERVER_TARGETS, { projectPath });
  } catch (_) {
    return;
  }
  for (const t of targets || []) {
    const key = `${projectPath}#${t.serverKey}`;
    if (ensuring.has(key)) continue;
    const known = manager.getTerminalsInScope(projectPath, 'main').find((s) => s.lead && serverKeyOf(s.id) === t.serverKey);
    if (known) {
      decorate(known.id, projectPath, t.host);
      continue;
    }
    if (t.kind !== 'terminal') continue;
    ensuring.add(key);
    try {
      const id = await manager.createTerminal({
        projectPath, workspaceId: 'main', lead: true, name: `Chief · ${t.host}`,
        location: 'server-lead', serverKey: t.serverKey, serverProjectPath: t.serverProjectPath
      });
      if (id) decorate(id, projectPath, t.host);
    } catch (err) {
      // The server already runs one (opened from another window, or before a
      // reload): bring it in rather than open a second.
      if (err && err.code === 'LEAD_EXISTS') {
        await manager.adoptServerTerminals(projectPath);
        const adopted = manager.getTerminalsInScope(projectPath, 'main').find((s) => s.lead && serverKeyOf(s.id) === t.serverKey);
        if (adopted) decorate(adopted.id, projectPath, t.host);
      } else {
        console.warn(`chiefLane: could not open the Chief on ${t.host}:`, err && err.message);
      }
    } finally {
      ensuring.delete(key);
    }
  }
}

// ─── overlay + cards ──────────────────────────────────────

function decorate(terminalId, projectPath, host) {
  if (chiefs.has(terminalId)) return;
  const instance = manager.getTerminal(terminalId);
  if (!instance) return;
  const c = { projectPath, host, session: chiefLink.createSession(), turn: 0, mode: 'user-guided', notes: true, pending: [], els: {} };
  chiefs.set(terminalId, c);

  const root = instance.element;
  root.classList.add('chief-host');

  const overlay = document.createElement('div');
  overlay.className = 'chief-overlay';
  overlay.innerHTML = `
    <div class="chief-card">
      <div class="chief-title">Chief</div>
      <p class="chief-lede">Runs on ${escapeHtml(host)} and sees this project's terminals there — it keeps working while this Mac is away. Tells you what each agent is doing and passes your instructions to the right one.</p>
      <p class="chief-lede chief-update">Update Frame Server on ${escapeHtml(host)} to talk to the Chief on its own screen instead (Servers ▸ Update).</p>
      <div class="chief-modes" role="radiogroup" aria-label="Send mode">
        ${MODES.map((m) => `<button type="button" class="chief-mode" role="radio" data-mode="${m.id}" title="${escapeHtml(m.hint)}">${m.label}</button>`).join('')}
      </div>
      <p class="chief-mode-hint"></p>
      <button type="button" class="chief-start">Start Chief</button>
    </div>`;
  root.appendChild(overlay);

  // Top-right row while the session runs: mode chip, notes chip, queue bar.
  const topbar = document.createElement('div');
  topbar.className = 'chief-topbar';
  root.appendChild(topbar);

  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'chief-mode-chip';
  chip.title = 'Send mode — click to switch';
  topbar.appendChild(chip);

  // Event notes (chief-single-point-of-contact T07): Frame tells the Chief
  // when an agent finishes, waits on you, exits or closes.
  const notesChip = document.createElement('button');
  notesChip.type = 'button';
  notesChip.className = 'chief-mode-chip chief-notes-chip';
  topbar.appendChild(notesChip);

  const cards = document.createElement('div');
  cards.className = 'chief-approvals';
  root.appendChild(cards);

  const queueBar = document.createElement('div');
  queueBar.className = 'chief-queue';
  queueBar.hidden = true;
  queueBar.innerHTML = `
    <button type="button" class="chief-queue-review" title="Finished items waiting for your review — open the Queue"></button>
    <button type="button" class="chief-queue-start" title="Let the Chief work this machine's queue: each item in its own worktree and terminal"></button>
    <span class="chief-queue-par" title="How many items run at once (the terminal limit is 9)">
      <button type="button" class="chief-queue-step" data-step="-1" aria-label="Fewer at once">−</button>
      <span class="chief-queue-n"></span>
      <button type="button" class="chief-queue-step" data-step="1" aria-label="More at once">+</button>
    </span>`;
  topbar.appendChild(queueBar);

  // Stacked above the approval cards (renderCards), like one of them.
  const notice = document.createElement('div');
  notice.className = 'chief-approval chief-unlinked';
  notice.setAttribute('role', 'status');
  notice.innerHTML = `
    <div class="chief-approval-head">This session is not connected to Frame</div>
    <div class="chief-approval-detail">Terminals and agents it starts will not appear in Frame. Exit it, then press Start Chief.</div>`;

  c.els = { overlay, chip, notesChip, cards, queueBar, notice };
  queueBar.querySelector('.chief-queue-start').addEventListener('click', (e) => { e.stopPropagation(); startQueueOn(terminalId); });
  queueBar.querySelector('.chief-queue-review').addEventListener('click', (e) => { e.stopPropagation(); if (ui && ui.showQueue) ui.showQueue(); });
  queueBar.querySelectorAll('.chief-queue-step').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    stepParallel(terminalId, Number(b.dataset.step));
  }));

  overlay.querySelectorAll('.chief-mode').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    setMode(terminalId, b.dataset.mode);
  }));
  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    setMode(terminalId, c.mode === 'full-auto' ? 'user-guided' : 'full-auto');
  });
  notesChip.addEventListener('click', (e) => {
    e.stopPropagation();
    setNotes(terminalId, !c.notes);
  });
  overlay.querySelector('.chief-start').addEventListener('click', (e) => {
    e.stopPropagation();
    start(terminalId);
  });

  ipcRenderer.invoke(IPC.LEAD_MODE_GET, { projectPath, terminalId }).then((mode) => { c.mode = mode || 'user-guided'; render(terminalId); }).catch(() => render(terminalId));
  ipcRenderer.invoke(IPC.LEAD_NOTES_GET, { projectPath, terminalId }).then((on) => { c.notes = on !== false; render(terminalId); }).catch(() => {});
  render(terminalId);
  refreshPending(projectPath);
  // A server Chief adopted before this ran (a window reload): its process was
  // already reported, so take it from the lane's own record.
  const { foreground } = laneStatus.getStatus(terminalId);
  if (foreground) onForeground(terminalId, { processName: foreground });
}

/** Approvals asked while this window could not see them (reload, a server reconnect). */
async function refreshPending(projectPath) {
  try {
    const list = await ipcRenderer.invoke(IPC.LEAD_PENDING, { projectPath });
    for (const c of list || []) onApprovals({ chiefId: c.chiefId, serverKey: c.serverKey || null, pending: c.pending });
  } catch (_) { /* nothing to show */ }
}

/** What this Chief terminal shows now: `{ overlay, chief, notice }` (shared/chiefLink). */
function viewOf(terminalId) {
  const c = chiefs.get(terminalId);
  const lane = laneStatus.getStatus(terminalId);
  // Where the foreground cannot be told (Windows) a screen alone is no proof an agent still runs.
  return chiefLink.viewOf(c.session, { agent: !!lane.foreground && (isAgentProcess(lane.foreground) || !!lane.agentName) });
}

function render(terminalId) {
  const c = chiefs.get(terminalId);
  if (!c) return;
  const { overlay, chip, notesChip } = c.els;
  const view = viewOf(terminalId);
  c.drawn = JSON.stringify(view);
  overlay.hidden = !view.overlay;
  chip.hidden = !view.chief;
  notesChip.hidden = !view.chief;
  notesChip.textContent = c.notes ? 'Notes on' : 'Notes off';
  notesChip.classList.toggle('off', !c.notes);
  notesChip.title = c.notes
    ? 'Frame tells the Chief when an agent finishes, waits on you, exits or closes — click to turn off'
    : 'The Chief hears about agents only when it looks — click to turn notes on';
  overlay.querySelectorAll('.chief-mode').forEach((b) => {
    const on = b.dataset.mode === c.mode;
    b.classList.toggle('selected', on);
    b.setAttribute('aria-checked', String(on));
  });
  const m = MODES.find((x) => x.id === c.mode) || MODES[0];
  overlay.querySelector('.chief-mode-hint').textContent = m.hint;
  chip.textContent = m.label;
  chip.classList.toggle('auto', c.mode === 'full-auto');
  renderCards(terminalId);
  renderQueueBar(terminalId);
  renderNav();
}

// ─── queue bar (work-queue T12) ───────────────────────────

/** This Chief's machine's items and parallel limit, from the Queue view's data. */
function queueFor(terminalId) {
  const c = chiefs.get(terminalId);
  const serverKey = serverKeyOf(terminalId);
  return { ...M.queueOf(c && require('./queueView').current(), { projectPath: c && c.projectPath, serverKey }), serverKey };
}

function renderQueueBar(terminalId) {
  const c = chiefs.get(terminalId);
  if (!c || !c.els.queueBar) return;
  const { items, parallel } = queueFor(terminalId);
  const open = items.filter((it) => ['queued', 'interrupted', 'running'].includes(it.state));
  const running = items.filter((it) => it.state === 'running').length;
  const review = items.filter((it) => it.state === 'review').length;
  const bar = c.els.queueBar;
  bar.hidden = !viewOf(terminalId).chief || (open.length === 0 && review === 0);
  const rev = bar.querySelector('.chief-queue-review');
  rev.hidden = review === 0;
  rev.textContent = `${review} review`;
  bar.querySelector('.chief-queue-par').hidden = open.length === 0;
  const btn = bar.querySelector('.chief-queue-start');
  btn.hidden = open.length === 0;
  btn.textContent = running ? `Queue running · ${running}/${open.length}` : `Start queue · ${open.length}`;
  btn.classList.toggle('running', running > 0);
  bar.querySelector('.chief-queue-n').textContent = String(parallel);
}

async function startQueueOn(terminalId) {
  const c = chiefs.get(terminalId);
  if (!c) return;
  if (!viewOf(terminalId).chief) { notify.info('Start the Chief first, then start the queue.'); return; }
  let res;
  try { res = await ipcRenderer.invoke(IPC.LEAD_QUEUE_START, { terminalId }); } catch (err) { res = { ok: false, reason: err.message }; }
  if (res && res.ok) notify.info(`The Chief is working the queue on ${c.host}.`);
  else notify.error((res && res.reason) || 'The queue could not be started.');
}

function stepParallel(terminalId, delta) {
  const { parallel, serverKey } = queueFor(terminalId);
  const next = Math.max(1, Math.min(9, parallel + delta));
  if (next !== parallel) require('./queueView').setParallel(next, serverKey);
}

/** The palette's "Start queue": the Chief at the sidebar's selected location. */
async function startQueue(projectPath = state.getProjectPath && state.getProjectPath()) {
  if (!projectPath) return;
  const key = chiefChats.selected(projectPath);
  const m = chiefChats.machine(projectPath, key);
  if (m.kind === 'chat') {
    const r = await chiefChats.call(projectPath, key, 'queueStart');
    if (r.ok) openChief(projectPath, key);
    else notify.error(r.message || r.reason || 'The queue could not be started.');
    return;
  }
  const id = chiefAt(projectPath, key);
  if (!id) { notify.info('Open the Chief first (sidebar → Chief).'); return; }
  startQueueOn(id);
}

async function setNotes(terminalId, on) {
  const c = chiefs.get(terminalId);
  if (!c) return;
  try {
    c.notes = (await ipcRenderer.invoke(IPC.LEAD_NOTES_SET, { projectPath: c.projectPath, on, terminalId })) !== false;
  } catch (_) { /* keep the old one */ }
  render(terminalId);
}

async function setMode(terminalId, mode) {
  const c = chiefs.get(terminalId);
  if (!c) return;
  try {
    c.mode = await ipcRenderer.invoke(IPC.LEAD_MODE_SET, { projectPath: c.projectPath, mode, terminalId });
  } catch (_) { /* keep the old one */ }
  render(terminalId);
}

async function start(terminalId) {
  const c = chiefs.get(terminalId);
  if (!c || c.session.running || c.starting) return;
  const btn = c.els.overlay.querySelector('.chief-start');
  btn.disabled = true;
  c.starting = true; // the menu and the Start button come here too, past the disabled button
  try {
    const res = await ipcRenderer.invoke(IPC.LEAD_START, { projectPath: c.projectPath, terminalId });
    if (!res || !res.ok) {
      notify.error(`Chief could not start: ${(res && res.error) || 'unknown error'}`);
      return;
    }
    c.mode = res.mode || c.mode;
    c.session = chiefLink.started();
    c.turn += 1;
    render(terminalId);
    manager.setActiveTerminal(terminalId);
    manager.sendCommand(res.command, terminalId);
  } finally {
    btn.disabled = false;
    c.starting = false;
  }
}

/**
 * A start action (the Start button, the menu's Start item) aimed at
 * `terminalId`. Returns false when that is not a Chief terminal — the caller
 * goes on as usual. On a Chief the action is handled here: a plain start
 * command typed there would run an agent that is not connected to Frame.
 */
function handleStart(terminalId) {
  const instance = manager && terminalId ? manager.getTerminal(terminalId) : null;
  if (!instance || !instance.state.lead) return false;
  startHere(terminalId, instance.state.projectPath).catch((err) => notify.error(`Chief could not start: ${err.message}`));
  return true;
}

async function startHere(terminalId, projectPath) {
  if (!ui.isViewingFrame()) ui.enterLane(terminalId);
  // Just adopted from a server, not drawn as a Chief yet.
  if (!chiefs.has(terminalId)) await ensureServers(projectPath);
  const c = chiefs.get(terminalId);
  if (!c) { notify.info('The Chief terminal is not ready yet — try again in a moment.'); return; }
  const action = chiefLink.startAction(c.session);
  if (action === 'start') await start(terminalId);
  else if (action === 'running') notify.info(`The Chief is already running on ${c.host}.`);
  else notify.info('Something else is running in the Chief terminal. Exit it, then press Start Chief.');
}

/** Session in / out of the Chief terminal, from the PTY's foreground process. */
function onForeground(terminalId, data) {
  const c = chiefs.get(terminalId);
  if (!c) return;
  const was = c.session;
  c.session = chiefLink.onForeground(was, data);
  if (was.running !== c.session.running) c.turn += 1;
  if (was.running && !c.session.running) ipcRenderer.send(IPC.LEAD_STOP, { terminalId }); // back at the shell: Start again
  renderIfChanged(terminalId);
  checkLink(terminalId);
}

/** Render only when the view changed: a render rebuilds the approval cards, dropping an edit in one. */
function renderIfChanged(terminalId) {
  if (JSON.stringify(viewOf(terminalId)) !== chiefs.get(terminalId).drawn) render(terminalId);
}

/** Ask the Chief's host whether the running session is its Chief or something typed here. */
async function checkLink(terminalId) {
  const c = chiefs.get(terminalId);
  if (!c || !c.session.running) return;
  const turn = c.turn;
  const link = await ipcRenderer.invoke(IPC.LEAD_LINK, { terminalId }).catch(() => chiefLink.LINK.UNKNOWN);
  if (chiefs.get(terminalId) !== c || turn !== c.turn) return; // about an earlier session
  c.session = chiefLink.onLink(c.session, link, Date.now());
  renderIfChanged(terminalId);
}

/**
 * "Send to 1st Terminal (blue)", "Answer 2nd Terminal (Project folder)": the
 * target as the user sees it — this window's name for the terminal and its
 * workspace's name, never their ids (an older server's card, without
 * `workspaceName`, falls back to the workspace id).
 */
function approvalTitle(rec) {
  const target = rec.target && manager.getTerminal(rec.target);
  const name = target ? (target.state.customName || target.state.name) : null;
  if (!name || (rec.action !== 'terminal_send' && rec.action !== 'terminal_answer')) return rec.summary || 'Chief wants to act';
  const p = rec.payload || {};
  // An answer to an agent's prompt (chief-single-point-of-contact T10); a plain shell runs the text as a command (T02).
  return targetSummary({ action: rec.action, name, workspace: p.workspace, workspaceName: p.workspaceName, lasting: !!p.lasting, shell: !!p.shell });
}

/** The name the user sees for a terminal, else its id. */
function terminalLabel(id) {
  const t = id && manager.getTerminal(id);
  return t ? (t.state.customName || t.state.name || id) : (id || 'a terminal');
}

/** One line on what a non-message action will do (a start: where it runs, its terminal). */
function approvalDetail(rec) {
  const p = rec.payload || {};
  if (rec.action === 'task_delegate') {
    // The task the Chief wrote, as the agent will get it (chief-single-point-of-contact T11),
    // and the workspace it will run in (chief-delegation-without-the-queue T08).
    const where = p.workspace ? `new workspace ${p.workspace}` : 'a new workspace';
    return `${p.title || ''}\n\n${p.description || ''}\n\nDone when: ${p.acceptanceCriteria || ''}\n\nNew task · ${where} · opens a terminal`;
  }
  if (rec.action === 'work_start') {
    // An existing task or spec the Chief starts outside the queue (chief-delegation-without-the-queue T08).
    const mode = p.kind === 'spec' ? (p.flowMode === 'full-auto' ? ' · full auto' : ' · next phase only') : '';
    const where = p.existing ? `workspace ${p.workspace || ''}` : (p.workspace ? `new workspace ${p.workspace}` : 'a new workspace');
    return `${p.kind === 'spec' ? 'Spec' : 'Task'}: ${p.title || p.ref || ''}${mode}\n${where} · opens a terminal`;
  }
  if (rec.action === 'queue_start') {
    const mode = p.kind === 'spec' ? (p.flowMode === 'step-by-step' ? ' · next phase only' : ' · full auto') : '';
    return `${p.kind === 'spec' ? 'Spec' : 'Task'}: ${p.title || p.ref || ''}${mode}\nWorktree: ${p.worktree || 'a new one'} · opens a terminal`;
  }
  return '';
}

function renderCards(terminalId) {
  const c = chiefs.get(terminalId);
  if (!c) return;
  const { cards, notice } = c.els;
  cards.innerHTML = '';
  if (viewOf(terminalId).notice) cards.appendChild(notice);
  for (const rec of c.pending) {
    const text = rec.payload && typeof rec.payload.text === 'string' ? rec.payload.text : '';
    const card = document.createElement('div');
    card.className = 'chief-approval';
    // Only a message can be edited; an answer offers the prompt's options with
    // the Chief's pick selected (T10); any other action (a queue start) shows what it will do.
    const editable = rec.action === 'terminal_send';
    const answer = rec.action === 'terminal_answer' && rec.payload && Array.isArray(rec.payload.options);
    const proposed = answer ? Number(rec.payload.choice) : null;
    const group = `chief-answer-${rec.id}`;
    card.innerHTML = `
      <div class="chief-approval-head">${escapeHtml(approvalTitle(rec))}</div>
      ${editable
        ? `<textarea class="chief-approval-text" rows="${Math.min(8, Math.max(2, text.split('\n').length))}" spellcheck="false">${escapeHtml(text)}</textarea>`
        : answer
          ? `<div class="chief-approval-detail chief-answer-question">${escapeHtml(rec.payload.question || '')}</div>
             <div class="chief-answer-options" role="radiogroup" aria-label="Answer">
               ${rec.payload.options.map((o) => `<label class="chief-answer-option${o.n === proposed ? ' proposed' : ''}">
                 <input type="radio" name="${escapeHtml(group)}" value="${o.n}"${o.n === proposed ? ' checked' : ''}${/^Type something\.?$/i.test(o.label) ? ' disabled' : ''}>
                 <span class="chief-answer-label">${o.n}. ${escapeHtml(o.label)}${o.detail ? ` <span class="chief-answer-detail">${escapeHtml(o.detail)}</span>` : ''}</span>
                 ${o.n === proposed ? '<span class="chief-answer-tag">Chief</span>' : ''}
               </label>`).join('')}
             </div>`
          : `<div class="chief-approval-detail">${escapeHtml(approvalDetail(rec))}</div>`}
      <div class="chief-approval-actions">
        <button type="button" class="chief-approve">Approve</button>
        <button type="button" class="chief-reject">Reject</button>
      </div>`;
    const area = card.querySelector('textarea');
    const decide = async (decision) => {
      let edited = !!area && decision === 'approved' && area.value !== text;
      let editedText = edited ? area.value : null;
      if (answer && decision === 'approved') {
        const picked = card.querySelector(`input[name="${group}"]:checked`);
        const n = picked ? Number(picked.value) : proposed;
        if (n !== proposed) { edited = true; editedText = String(n); }
      }
      card.classList.add('deciding');
      try {
        await ipcRenderer.invoke(IPC.LEAD_DECIDE, { approvalId: rec.id, decision: edited ? 'edited' : decision, text: edited ? editedText : null, serverKey: rec.serverKey || null });
      } catch (err) {
        notify.error(`Could not record the decision: ${err.message}`);
        card.classList.remove('deciding');
      }
    };
    if (area) area.addEventListener('keydown', (e) => e.stopPropagation()); // typing here is not typing into the terminal
    const opts = card.querySelector('.chief-answer-options');
    if (opts) ['click', 'keydown', 'mousedown'].forEach((ev) => opts.addEventListener(ev, (e) => e.stopPropagation())); // choosing here is not clicking into the terminal
    card.querySelector('.chief-approve').addEventListener('click', (e) => { e.stopPropagation(); decide('approved'); });
    card.querySelector('.chief-reject').addEventListener('click', (e) => { e.stopPropagation(); decide('rejected'); });
    cards.appendChild(card);
  }
}

/** main → renderer: a Chief's pending approvals changed. */
function onApprovals(payload) {
  const id = payload && payload.chiefId;
  const c = id && chiefs.get(id);
  if (!c) return;
  const before = new Set(c.pending.map((r) => r.id));
  c.pending = Array.isArray(payload.pending) ? payload.pending.map((r) => ({ ...r, serverKey: r.serverKey || payload.serverKey || null })) : [];
  manager.setLeadPending(id, c.pending.length);
  renderCards(id);
  onWaiting(c.projectPath, serverKeyOf(id));
}

// ─── what waits, over every machine ───────────────────────

/** One machine's: the conversation's own list, or its terminal Chief's cards. */
function waitingAt(projectPath, m) {
  const terminals = terminalsOf(projectPath, m.serverKey);
  const own = { key: m.key, label: m.label, connected: m.connected };
  if (m.kind === 'chat') return M.waitingOn(m, terminals).map((d) => ({ ...d, ...own }));
  const c = chiefs.get(chiefAt(projectPath, m.key));
  if (!c) return [];
  // Its records name terminals by this window's ids.
  return M.waitingOn({ serverKey: m.serverKey, pending: c.pending }, terminals.map((t) => ({ ...t, id: t.windowId }))).map((d) => ({ ...d, ...own }));
}

/** Everything waiting on the user across the project's Chiefs, oldest first. */
function waitingAll(projectPath) {
  return chiefChats.machines(projectPath).flatMap((m) => waitingAt(projectPath, m)).sort((a, b) => a.at - b.at);
}

/** Go to the terminal a card is about. */
function openTarget(d, id) {
  const projectPath = state.getProjectPath();
  const t = terminalsOf(projectPath, d.serverKey).find((x) => x.id === id || x.windowId === id);
  if (!t || !openTerminal(t.windowId, t.workspaceId)) notify.info('That terminal is closed.');
}

/** The list at one machine changed: the row and its popover follow, and something new is announced. */
function onWaiting(projectPath, key) {
  const m = chiefChats.machine(projectPath, key);
  if (!m) return;
  const now = waitingAt(projectPath, m);
  const at = `${projectPath}#${key}`;
  const before = seen.get(at) || new Set();
  seen.set(at, new Set(now.map((d) => d.id)));
  const ids = new Set([...seen.values()].flatMap((s) => [...s]));
  keepEdits(ids);
  if (toast && !ids.has(toast.id)) { toast.close(); toast = null; }
  if (peek) peek.draw();
  renderNav();
  const fresh = now.filter((d) => !before.has(d.id));
  if (fresh.length) announce(projectPath, m, fresh[0]);
}

function announce(projectPath, m, d) {
  const here = projectPath === state.getProjectPath();
  if (here && ((chiefScreen.isShown() && chiefChats.selected(projectPath) === m.key) || peek.isOpen())) return; // already in front of the user
  const who = `The Chief${m.serverKey ? ` on ${m.label}` : ''}${here ? '' : ` of ${projectPath.split(/[\\/]/).pop()}`}`;
  const what = d.kind === 'question' ? 'has a question for you'
    : d.kind === 'permission' ? `asks for your permission: ${d.verb.replace(/^The Chief itself wants to /, '')}`
      : `waits for your approval: ${[d.verb, d.target && d.target.label].filter(Boolean).join(' ')}`;
  const close = notify.info(`${who} ${what}.`, { sticky: true, ...(here ? { action: { label: 'Decide', onClick: () => peek.open() } } : {}) });
  toast = { id: d.id, close };
}

// ─── sidebar item: "Chief · <location>" ────────────────────

/** Where the Chief can run for this project: this Mac, then each connected server that holds its workspaces. */
const locationsFor = (projectPath) => chiefChats.machines(projectPath);

/** A server's terminal Chief, if this window has it. */
function chiefAt(projectPath, key) {
  const found = manager.getTerminalsInScope(projectPath, 'main').find((t) => t.lead && serverKeyOf(t.id) === key);
  return found ? found.id : null;
}

const CHIEF_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 18h20"/><path d="M3 18 5 7l5 5 2-7 2 7 5-5 2 11"/></svg>';
const CARET = '<svg class="sidebar-current-project-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
const CHECK = '<svg class="sidebar-project-menu-item-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

/** What one machine's Chief does now and how much waits there: `{ text, tone, pulse, waiting }`. */
function chiefSummary(projectPath, m) {
  const waiting = waitingAt(projectPath, m).length;
  if (m.kind === 'chat') return { ...M.machineLine(m, waiting), waiting };
  const id = chiefAt(projectPath, m.key);
  const running = !!id && chiefs.has(id) && viewOf(id).chief;
  return { text: running ? 'Running' : 'Not started', tone: running ? 'working' : 'off', pulse: false, waiting };
}

// What the sidebar's Needs you reads (sidebar-redesign-agent-desk D13): the
// approval cards waiting across this project's Chiefs, every machine, and a
// change signal. renderNav runs on every Chief state change, so it emits.
const listeners = new Set();

function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emitChange() {
  for (const fn of listeners) {
    try { fn(); } catch (err) { console.error('chiefLane: listener failed', err); }
  }
}

/**
 * Things waiting on the user across `projectPath`'s Chiefs, on every machine.
 * `besidesAgents`: without the answers to an agent's prompt, for a list that
 * already counts that agent (Needs you).
 */
function pendingCount(projectPath, { besidesAgents = false } = {}) {
  return waitingAll(projectPath).filter((d) => !besidesAgents || d.kind !== 'answer').length;
}

/** Open the Chief the oldest waiting thing is at, else the one at the remembered machine. */
function openPending(projectPath) {
  const [first] = waitingAll(projectPath);
  return openChief(projectPath, first ? first.key : chiefChats.selected(projectPath));
}

/** The number on the row and in the strip: a click decides right there. */
function badgeHtml(n, className) {
  if (!n) return '';
  return `<button type="button" class="${className}" data-chief-peek tabindex="-1" aria-haspopup="dialog" aria-expanded="${!!peek && peek.isOpen()}" aria-label="${n} waiting on you. Decide here" title="Waiting on you — decide here">${n}</button>`;
}

/**
 * The sidebar's Chief row (sidebar-redesign-agent-desk): a row you open, not
 * a selector — clicking it shows the Chief on its machine; the number decides
 * what waits; the chevron is the menu of where it runs (this Mac, then every
 * connected server that holds the project's workspaces). The collapsed strip
 * shows the same as the crown with its number.
 */
function renderNav() {
  const wrap = document.getElementById('chief-nav-wrap');
  if (!wrap || !manager) return;
  const projectPath = state.getProjectPath && state.getProjectPath();
  const strip = document.getElementById('sidebar-strip-chief');
  if (!projectPath) {
    wrap.hidden = true;
    if (strip) strip.replaceChildren();
    emitChange();
    return;
  }
  wrap.hidden = false;
  const locs = locationsFor(projectPath);
  const sel = chiefChats.selected(projectPath);
  const selLoc = locs.find((l) => l.key === sel) || locs[0];
  const sums = new Map(locs.map((l) => [l.key, chiefSummary(projectPath, l)]));
  const s = sums.get(selLoc.key);
  const total = [...sums.values()].reduce((n, x) => n + x.waiting, 0);
  lit = chiefIsOpen(projectPath);
  const on = lit ? ' on' : '';
  const dot = `<span class="chief-dot tone-${s.tone}${s.pulse ? ' pulse' : ''}" title="${escapeHtml(s.text)}"></span>`;

  wrap.innerHTML = `
    <div class="desk-row chief-row${on}">
      <button type="button" class="desk-row-btn chief-open-btn" tabindex="-1" title="Open the Chief on ${escapeHtml(selLoc.label)} — it watches this project's terminals and works the Queue">
        <span class="chief-row-title">
          <span class="desk-row-icon chief-nav-icon">${CHIEF_ICON}</span>
          <span class="desk-row-label">Chief</span>
        </span>
        <span class="chief-row-meta">
          <span class="desk-row-note">on ${escapeHtml(selLoc.label)}</span>
          ${dot}
        </span>
      </button>
      ${badgeHtml(total, 'chief-pending-badge')}
      <button type="button" class="desk-row-more chief-loc-btn" tabindex="-1" aria-haspopup="menu" aria-expanded="${navMenuOpen}" aria-label="Where the Chief runs" title="Where the Chief runs">${CARET}</button>
    </div>
    <div class="sidebar-project-menu chief-nav-menu" role="menu"${navMenuOpen ? '' : ' hidden'}>
      ${locs.map((l) => {
        const ls = sums.get(l.key);
        const note = ls.waiting ? `${ls.waiting} waiting` : ls.text === 'Not started' ? '' : ls.text.toLowerCase();
        return `<button type="button" class="sidebar-project-menu-item${l.key === sel ? ' active' : ''}" role="menuitem" data-loc="${escapeHtml(l.key)}">
          <span class="sidebar-project-menu-item-name">${escapeHtml(l.label)}</span>
          ${note ? `<span class="chief-nav-note">${escapeHtml(note)}</span>` : ''}
          ${l.key === sel ? CHECK : ''}
        </button>`;
      }).join('')}
      ${locs.length > 1 ? '' : '<div class="chief-nav-hint">Connect a server that holds this project\'s workspaces to run a Chief there.</div>'}
    </div>`;

  wrap.querySelector('.chief-open-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    navMenuOpen = false;
    openChief(projectPath, sel);
  });
  wrap.querySelector('.chief-loc-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    navMenuOpen = !navMenuOpen;
    if (navMenuOpen) chiefChats.refresh(projectPath);
    renderNav();
  });
  wrap.querySelectorAll('[data-loc]').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    navMenuOpen = false;
    openChief(projectPath, b.dataset.loc);
  }));

  if (strip) {
    const label = `Chief on ${selLoc.label} — ${s.text}`;
    strip.innerHTML = `<button type="button" class="strip-btn chief-strip-btn${on}" tabindex="-1" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">${CHIEF_ICON}</button>${badgeHtml(total, 'chief-pending-badge')}`;
    strip.querySelector('.chief-strip-btn').addEventListener('click', (e) => { e.stopPropagation(); openChief(projectPath, sel); });
  }
  for (const b of document.querySelectorAll('[data-chief-peek]')) b.addEventListener('click', (e) => { e.stopPropagation(); peek.toggle(); });
  emitChange();
}

/** The Chief is what the center shows: its screen, or a server's terminal Chief in front. */
function chiefIsOpen(projectPath) {
  if (surface === 'panel:chief') return true;
  const id = surface === 'terminals' ? manager.activeTerminalId : null;
  return !!id && id === chiefAt(projectPath, chiefChats.selected(projectPath));
}

/** What the center shows now (projectListUI, with its own rows). */
function setSurface(next) {
  surface = next;
  const projectPath = state.getProjectPath();
  if (projectPath && manager && chiefIsOpen(projectPath) !== lit) renderNav();
}

/** Show the Chief at `key` ('local' or a server key): its screen, or the terminal of a server without one. */
async function openChief(projectPath, key) {
  const m = chiefChats.machine(projectPath, key);
  chiefChats.select(projectPath, key);
  if (!m || m.kind === 'chat') {
    ui.showPanel('chief');
    return;
  }
  // Its terminal lives in main: leave a workspace first.
  try {
    const ws = require('./workspaceSection');
    if (ws.selectedWorkspace && ws.selectedWorkspace()) ws.select(null);
  } catch (_) { /* no workspace list */ }
  await ensureServers(projectPath);
  const id = chiefAt(projectPath, key);
  if (id) ui.enterLane(id);
  else notify.error(`The Chief on ${m.label} could not be opened — is the server connected?`);
}

function onDocClickForNav(e) {
  if (!navMenuOpen) return;
  const wrap = document.getElementById('chief-nav-wrap');
  if (wrap && !wrap.contains(e.target)) {
    navMenuOpen = false;
    renderNav();
  }
}

// ─── wiring ───────────────────────────────────────────────

function init(multiTerminalUI) {
  ui = multiTerminalUI;
  manager = ui.manager;
  peek = createPeek({
    list: () => waitingAll(state.getProjectPath()),
    decide: (d, reply) => chiefChats.decide(state.getProjectPath(), d.key, d, reply),
    openTerminal: openTarget,
    blocked: (d) => (d.connected ? '' : `You can decide once ${d.label} is connected again.`),
    note: (d) => (chiefChats.machines(state.getProjectPath()).length > 1 ? `on ${d.label}` : ''),
    openChief: () => openPending(state.getProjectPath()),
    // The number where it is on screen: the row's, or the collapsed strip's.
    anchor: () => ['[data-chief-peek]', '.chief-open-btn, .chief-strip-btn'].flatMap((q) => [...document.querySelectorAll(q)]).find((b) => b.offsetParent),
    onToggle: () => renderNav(),
  });
  chiefChats.init();
  chiefScreen.init();
  chiefChats.onChange(({ projectPath, key, what }) => {
    if (what === 'event') return;
    if (what === 'state' || what === 'pending') { onWaiting(projectPath, key); return; }
    renderNav();
    if (what === 'machines') peek.draw(); // a card of a server that went away cannot be decided now
  });

  state.onProjectChange((projectPath) => {
    navMenuOpen = false;
    peek.close();
    renderNav();
    if (projectPath) ensureServers(projectPath);
  });
  const current = state.getProjectPath && state.getProjectPath();
  if (current) ensureServers(current);
  renderNav();
  document.addEventListener('click', onDocClickForNav, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && navMenuOpen) { navMenuOpen = false; renderNav(); }
  }, true);

  ipcRenderer.on(IPC.TERMINAL_PROCESS_DATA, (event, data) => { if (data) onForeground(data.terminalId, data); });
  setInterval(() => {
    if (document.hidden) return;
    for (const id of chiefs.keys()) checkLink(id);
  }, LINK_CHECK_MS);

  // Its server was removed or its shell exited: it comes back with the next
  // connect or project open.
  ipcRenderer.on(IPC.TERMINAL_DESTROYED, (event, { terminalId } = {}) => chiefs.delete(terminalId));

  // A server came up: once its terminals are adopted, make sure it has its Chief.
  ipcRenderer.on(IPC.SERVER_STATUS_CHANGED, () => {
    clearTimeout(serverTimer);
    serverTimer = setTimeout(() => {
      const p = state.getProjectPath && state.getProjectPath();
      if (p) ensureServers(p);
    }, 2000);
  });

  ipcRenderer.on(IPC.LEAD_APPROVALS, (event, payload) => onApprovals(payload));

  // A full-auto answer to an agent's prompt: the user sees what was chosen
  // (chief-single-point-of-contact T10). On screen the conversation says so itself.
  ipcRenderer.on(IPC.LEAD_ANSWERED, (event, p = {}) => {
    const at = p.serverKey || chiefChats.LOCAL;
    const projectPath = state.getProjectPath();
    if (p.chat && chiefScreen.isShown() && chiefChats.selected(projectPath) === at) return;
    const question = String(p.question || '').split('\n').filter(Boolean).pop() || 'a prompt';
    const where = p.serverKey ? ` on ${(chiefChats.machine(projectPath, at) || {}).label || 'a server'}` : '';
    notify.info(`The Chief answered ${terminalLabel(p.target)}${where}: ${question} → ${p.answer}`);
  });

  // The queue bar follows the queue (work-queue T12).
  require('./queueView').onChange(() => { for (const id of chiefs.keys()) renderQueueBar(id); });
}

module.exports = { init, handleStart, ensureServers, setSurface, openChief, openPending, pendingCount, onChange, startQueue, _chiefs: chiefs };
