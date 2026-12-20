/**
 * Needs you — the sidebar's first project row (sidebar-redesign-agent-desk).
 *
 * One place for what waits on the user across the whole project, instead of
 * dots scattered over the project menu, the workspace rows, the Terminals
 * chip and the Chief: agents at a permission prompt or at their input box
 * (in any workspace, on any machine) and the Chief's approval cards are
 * counted; pull requests ready to merge and queue items waiting for review
 * are listed under them without counting. Clicking an item goes to it: the
 * workspace (its terminals, or its Checks for a ready PR), the Chief, or the
 * Queue. The rules are deskModel.needsYou; this file draws the row and its
 * popover (D2: a jump list, not a page).
 */

const state = require('./state');
const laneStatus = require('./laneStatus');
const rollup = require('./workspaces/rollup');
const desk = require('./workspaces/deskModel');
const workspacePr = require('./workspacePr');
const { escapeHtml } = require('./htmlUtils');

let wrap = null;
let open = false;
let renderScheduled = false;

const INBOX = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>';

function ui() {
  try { return require('./terminal').getMultiTerminalUI(); } catch (_) { return null; }
}

function workspaceSection() {
  return require('./workspaceSection');
}

/** The current project's waiting work, from the live terminal, Chief, PR and queue state. */
function compute() {
  const projectPath = state.getProjectPath();
  if (!projectPath) return null;
  const multi = ui();
  const states = multi ? multi.getManager().getTerminalStates(true) : [];
  const summaries = rollup.summarize(states, projectPath, (id) => laneStatus.getStatus(id));
  const records = workspaceSection().getWorkspaces();
  const workspaces = [{ id: rollup.MAIN_ID, name: 'Project folder' }, ...records];
  const prs = {};
  for (const ws of records) {
    const s = workspacePr.rowState(ws.id);
    if (s && s.pr) prs[ws.id] = s.pr;
  }
  let chiefPending = 0;
  try { chiefPending = require('./chiefLane').pendingCount(projectPath, { besidesAgents: true }); } catch (_) { /* Chief not ready */ }
  let queueReview = 0;
  try { queueReview = require('./queueView').reviewCount(); } catch (_) { /* queue not ready */ }
  return desk.needsYou({ workspaces, summaries, chiefPending, prs, queueReview });
}

const DOT = { chief: 'approval', approval: 'approval', input: 'input', ready: 'ready', queue: 'input' };

function itemHtml(item, index) {
  return `<button type="button" class="needs-you-item" role="menuitem" data-index="${index}">
      <span class="needs-you-dot ws-tone-${DOT[item.kind] || 'muted'}" aria-hidden="true"></span>
      <span class="needs-you-text"><span class="needs-you-label">${escapeHtml(item.label)}</span><span class="needs-you-detail">${escapeHtml(item.detail)}</span></span>
    </button>`;
}

let lastItems = [];

function render() {
  if (!wrap) return;
  const data = compute();
  if (!data) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    return;
  }
  wrap.hidden = false;
  const urgent = data.items.some((i) => i.kind === 'approval' || i.kind === 'chief');
  const badge = data.count
    ? `<span class="desk-badge ${urgent ? 'approval' : 'input'}" title="${data.count} waiting on you">${data.count}</span>`
    : `<span class="desk-row-note">${data.later.length ? `${data.later.length} can wait` : 'nothing waiting'}</span>`;
  lastItems = [...data.items, ...data.later];
  const list = data.items.length || data.later.length ? `
      ${data.items.map((it, i) => itemHtml(it, i)).join('')}
      ${data.later.length ? `<div class="needs-you-sep">Can wait</div>${data.later.map((it, i) => itemHtml(it, data.items.length + i)).join('')}` : ''}`
    : '<p class="needs-you-empty">Nothing waits on you. When an agent asks something or needs a yes, it shows up here.</p>';
  wrap.innerHTML = `
    <div class="desk-row needs-you-row">
      <button type="button" class="desk-row-btn needs-you-btn${data.count ? ' has-items' : ''}" tabindex="-1" aria-haspopup="menu" aria-expanded="${open}" title="What waits on you across this project">
        <span class="desk-row-icon">${INBOX}</span>
        <span class="desk-row-label">Needs you</span>
        ${badge}
      </button>
    </div>
    <div class="needs-you-pop" role="menu" aria-label="Needs you"${open ? '' : ' hidden'}>${list}</div>`;
}

function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(() => {
    renderScheduled = false;
    render();
  });
}

function setOpen(next) {
  open = !!next;
  render();
}

/** Go to what an item names: its workspace (terminals, or Checks for a ready PR), the Chief, the Queue. */
function go(item) {
  const multi = ui();
  const projectPath = state.getProjectPath();
  if (!item || !projectPath) return;
  if (item.kind === 'chief') {
    require('./chiefLane').openPending(projectPath);
    return;
  }
  if (item.kind === 'queue') {
    if (multi) multi.showQueue();
    return;
  }
  workspaceSection().selectById(item.workspaceId);
  if (!multi) return;
  if (item.kind === 'ready') multi.showChecks();
  else multi.showTerminals();
}

function onClick(e) {
  const itemEl = e.target.closest('.needs-you-item');
  if (itemEl) {
    const item = lastItems[Number(itemEl.dataset.index)];
    open = false;
    render();
    go(item);
    return;
  }
  if (e.target.closest('.needs-you-btn')) {
    e.stopPropagation();
    setOpen(!open);
  }
}

function init() {
  wrap = document.getElementById('needs-you-wrap');
  if (!wrap) {
    console.error('needsYou: #needs-you-wrap not found — the Needs you row will not show');
    return;
  }
  wrap.addEventListener('click', onClick);
  document.addEventListener('mousedown', (e) => {
    if (open && wrap && !wrap.contains(e.target)) setOpen(false);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') setOpen(false);
  }, true);

  laneStatus.onChange(() => scheduleRender());
  workspacePr.onChange(() => scheduleRender());
  workspaceSection().onListChange(() => scheduleRender());
  state.onProjectChange(() => { open = false; scheduleRender(); });
  state.onWorkspaceChange(() => scheduleRender());
  try { require('./chiefLane').onChange(() => scheduleRender()); } catch (_) { /* Chief off */ }
  try { require('./queueView').onChange(() => scheduleRender()); } catch (_) { /* queue off */ }
  render();
}

module.exports = { init, render };
