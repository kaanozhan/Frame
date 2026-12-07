/**
 * Workspace Section — the sidebar's desk of workspaces (workspaces spec, T07;
 * sidebar-redesign-agent-desk).
 *
 * Under the project rows: a head ("Workspaces", a ? that explains what a
 * workspace is, and a Status / Machine toggle) and the list. Each row is a
 * workspace named the way Frame names it everywhere — color square, name,
 * status word, then what it is doing and its ⎇ branch, and the machine it
 * runs on; the project's own checkout is the "Project folder" row. Rows
 * group by status (Needs you / Working / Ready to merge / Idle) or by
 * machine (this Mac, then each saved server, with Connect while it is down);
 * the choice is remembered in this browser. The rules — colors, status,
 * activity, grouping — are workspaces/deskModel.js. Clicking a row selects
 * it (state.setWorkspace), which re-points terminals, file tree, git and
 * sessions at that folder.
 *
 * Records come from main (WORKSPACES_LIST) and are re-read on
 * WORKSPACES_UPDATED and project changes. A workspace whose folder vanished
 * shows as missing with Restore / Remove record; archived ones sit behind a
 * toggle with Restore. The row menu (⋯ / right-click) holds the delivery
 * actions and the workspace's own; the center header opens the same menu
 * through openMenuFor. The collapsed sidebar's strip is drawn here too.
 *
 * The new-workspace dialog (T08) and the archive dialog (T09) plug in
 * through setActions() so this module does not depend on them.
 */

const { ipcRenderer } = require('electron');
const { enterSubmits } = require('./modalKeys');
const { selectionChange } = require('./scopeGuard');
const { IPC } = require('../shared/ipcChannels');
const { chipLabel } = require('../shared/workspaceSpecs');
const state = require('./state');
const laneStatus = require('./laneStatus');
const notify = require('./notify');
const { escapeHtml } = require('./htmlUtils');
const rollup = require('./workspaces/rollup');
const desk = require('./workspaces/deskModel');
const workspacePr = require('./workspacePr');

let rootEl = null;
let menuEl = null;
let loadedFor = null;          // project path the list below belongs to
let isRepo = false;
let workspaces = [];           // active records (some may be `missing`)
let archived = [];
let mainBranch = null;         // the branch the project's own checkout is on (null: unknown / not git)
let pendingReselect = null; // projectPath whose remembered workspace a load still has to select (R10)
let showArchived = false;
let renaming = null;           // { id, field: 'name'|'branch' } while an inline editor is open
let renderScheduled = false;
// How the desk groups its rows (sidebar-redesign-agent-desk): by status
// (Needs you / Working / Ready to merge / Idle) or by machine. A view
// preference kept in this browser (localStorage `frame-ws-group`), the same
// for every project.
const GROUP_KEY = 'frame-ws-group';
let groupBy = readGroupBy();
let helpOpen = false;          // the "What is a workspace?" note under the head
// Folding, kept in this browser like the grouping: the whole list
// (clicking "Workspaces") and each group by its heading (a machine or a
// status) — what the old list's header and server headings did.
const FOLD_KEY = 'frame-ws-folded';
const FOLD_GROUPS_KEY = 'frame-ws-folded-groups';
let listFolded = readFolded();
let foldedGroups = readFoldedGroups();
const CHEV = '<svg class="desk-chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
let loadSeq = 0;

const actions = {
  onNew: null,                 // () => void — opens the new-workspace dialog (T08)
  onArchive: null,             // (workspace) => Promise — archive flow with the dirty dialog (T09)
  onRestored: null             // (workspace, result) => void — reruns setup after a restore (T09)
};

/** Let the dialogs plug in without this module requiring them. */
function setActions(next) {
  Object.assign(actions, next || {});
}

// Called with the active workspaces after each load() that lands, so views
// that name a workspace (the Briefs card's part rows) redraw when one is
// created, renamed or archived (frame-cloud-start-workspace).
const changeListeners = new Set();

/** Run `fn(workspaces)` after each load() completes. → a function that stops it. */
function onChange(fn) {
  if (typeof fn !== 'function') return () => {};
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

function emitChange() {
  const list = getWorkspaces();
  for (const fn of changeListeners) {
    try {
      fn(list);
    } catch (err) {
      console.error('workspaceSection: a change listener failed', err);
    }
  }
}

function init() {
  rootEl = document.getElementById('workspace-section');
  if (!rootEl) {
    console.error('workspaceSection: #workspace-section not found — the workspace list will not show');
    return;
  }
  menuEl = document.createElement('div');
  menuEl.className = 'context-menu workspace-context-menu';
  menuEl.setAttribute('role', 'menu');
  document.body.appendChild(menuEl);

  rootEl.addEventListener('click', onClick);
  rootEl.addEventListener('keydown', onKeyDown);
  const strip = document.getElementById('sidebar-strip-items');
  if (strip) strip.addEventListener('click', onStripClick);
  rootEl.addEventListener('contextmenu', onContextMenu);
  menuEl.addEventListener('click', onMenuClick);
  document.addEventListener('mousedown', (e) => {
    if (menuEl.classList.contains('visible') && !menuEl.contains(e.target)) hideMenu();
  });
  window.addEventListener('blur', hideMenu);
  // Escape closes the row menu; the list itself stays — it is part of the sidebar.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !menuEl.classList.contains('visible')) return;
    hideMenu();
  });
  // Remote's sub-headers and empty states follow every server's link.
  require('./serverConnect').onServersChange((next, prev) => {
    const sig = (list) => (list || []).map((s) => `${s.key}:${s.host}:${s.status && s.status.state}`).join('|');
    if (sig(next) !== sig(prev)) scheduleRender();
  });

  state.onProjectChange(() => {
    workspaces = [];
    archived = [];
    mainBranch = null;
    showArchived = false;
    loadedFor = null;
    render();
    load({ reselect: true });
  });
  state.onWorkspaceChange(() => scheduleRender());
  // Git / PR state per workspace (workspace-pr-flow).
  workspacePr.onChange(() => scheduleRender());
  laneStatus.onChange(() => scheduleRender());
  ipcRenderer.on(IPC.WORKSPACES_UPDATED, (event, { projectPath } = {}) => {
    if (projectPath && projectPath === state.getProjectPath()) load();
  });
  window.addEventListener('focus', () => { if (state.getProjectPath()) load(); });
  // A branch switched in the main checkout: git's status push for that
  // folder (sent while main is the one watched) carries the new name.
  ipcRenderer.on(IPC.GIT_STATUS_DATA, (event, payload) => {
    if (!payload || !payload.isRepo || !payload.branch) return;
    if (payload.projectPath !== state.getProjectPath() || loadedFor !== payload.projectPath) return;
    if (payload.branch === mainBranch) return;
    mainBranch = payload.branch;
    scheduleRender();
  });

  if (state.getProjectPath()) load({ reselect: true });
  else render();
}

/** Re-read the project's workspaces; with `reselect`, restore the remembered selection. */
async function load({ reselect = false } = {}) {
  const projectPath = state.getProjectPath();
  if (!projectPath) return;
  // Sticky: a reselect asked for by a load that a newer load overtakes is
  // still applied by whichever load finishes for this project (R10).
  if (reselect) pendingReselect = projectPath;
  const seq = ++loadSeq;
  let result;
  try {
    result = await ipcRenderer.invoke(IPC.WORKSPACES_LIST, projectPath);
  } catch (err) {
    result = { error: err.message, isRepo: false, workspaces: [], archived: [] };
  }
  if (seq !== loadSeq || state.getProjectPath() !== projectPath) return;
  loadedFor = projectPath;
  isRepo = !!(result && result.isRepo);
  workspaces = (result && result.workspaces) || [];
  archived = (result && result.archived) || [];
  mainBranch = (result && result.mainBranch) || null;
  // Saved terminal sessions of workspaces that are gone free their slots (R14).
  if (result && !result.error && result.isRepo) {
    try {
      const ui = require('./terminal').getMultiTerminalUI();
      if (ui) ui.getManager().pruneWorkspaceSessions(projectPath, workspaces.map((w) => w.id));
    } catch (_) { /* terminals not ready yet */ }
  }

  emitListChange();
  const selected = state.getWorkspace();
  if (pendingReselect === projectPath) {
    pendingReselect = null;
    const wanted = state.getRememberedWorkspaceId(projectPath);
    const ws = workspaces.find((w) => w.id === wanted && !w.missing);
    if (ws) select(ws);
  } else if (selected && selected.id !== state.MAIN_WORKSPACE_ID) {
    // The selected workspace was archived, removed or went missing: back to main.
    const still = workspaces.find((w) => w.id === selected.id && !w.missing);
    if (!still) state.setWorkspace(null);
    else if (selectionChange(selected, { id: still.id, root: still.path, name: still.name, branch: still.branch }) === 'meta') {
      // Renamed branch or name: update in place — selecting again was a
      // no-op that provisioned the worktree on every refresh (R11).
      state.updateWorkspaceMeta({ branch: still.branch, name: still.name });
    }
  }
  render();
  emitChange();
}

function select(ws) {
  if (!ws) {
    hideMenu();
    state.setWorkspace(null);
    return;
  }
  if (ws.missing) return;
  hideMenu();
  state.setWorkspace({ id: ws.id, root: ws.path, name: ws.name, branch: ws.branch });
  // Refresh Frame's tooling in the worktree (hooks, staged templates, spec
  // index) so the agents about to run there see what main sees. A server
  // workspace's Frame Server stages it there (server-workspace-tooling).
  ipcRenderer.invoke(IPC.WORKSPACE_PROVISION, { projectPath: state.getProjectPath(), id: ws.id })
    .catch(() => { /* best effort — the next spec command provisions again */ });
}

function scheduleRender() {
  // A live re-render would replace an open rename field and lose what was typed.
  if (renderScheduled || renaming) return;
  renderScheduled = true;
  requestAnimationFrame(() => {
    renderScheduled = false;
    render();
  });
}

function summaries() {
  const projectPath = state.getProjectPath();
  let states = [];
  try {
    const ui = require('./terminal').getMultiTerminalUI();
    if (ui) states = ui.getManager().getTerminalStates(true);
  } catch (_) { /* terminal system not ready yet */ }
  return rollup.summarize(states, projectPath, (id) => laneStatus.getStatus(id));
}

/**
 * The branch a row is labelled with: the one git reports for its folder now
 * (`headBranch`, from main's list), else the recorded one — so a branch
 * renamed inside the worktree shows as the status bar shows it. Label only:
 * actions keep using the record.
 */
function branchLabel(ws) {
  return (ws && (ws.headBranch || ws.branch)) || '';
}

// ─── Row anatomy (sidebar-redesign-agent-desk) ───────────────
// A row is the workspace, named the way the app names it everywhere: its
// color square and name, a status word when there is one, what it is doing
// and its ⎇ branch on the second line, and the machine it runs on. The
// branch is never the row's name (the confusion this replaced: rows used to
// read `ws/violet`). The rules live in workspaces/deskModel.js.

const PLUS = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
const SERVER = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><line x1="7" y1="7.5" x2="7.01" y2="7.5"/><line x1="7" y1="16.5" x2="7.01" y2="16.5"/></svg>';
const SERVER_SM = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><line x1="7" y1="7.5" x2="7.01" y2="7.5"/><line x1="7" y1="16.5" x2="7.01" y2="16.5"/></svg>';
const LAPTOP = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/></svg>';
const BRANCH = '<svg class="ws-branch-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>';
const HOME = '<svg class="ws-home" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

const MAIN_NAME = 'Project folder';

/** What the desk knows about one workspace: its terminals, git and PR state, status and activity. */
function deskFacts(ws, sums) {
  const summary = rollup.summaryFor(sums, ws.id);
  // An offline server's last state is stale, and a missing folder has none.
  const git = ws.offline || ws.missing ? null : workspacePr.rowState(ws.id);
  const pr = git && git.pr ? git.pr : null;
  return {
    summary,
    git,
    pr,
    status: desk.statusOf({ summary, pr, ws }),
    activity: desk.activityOf({ summary, pr, git, ws })
  };
}

const STATUS_WORD = { needs: 'needs you', working: 'working', ready: 'ready' };

/** The status word beside the name; nothing for idle (the second line already says it). */
function statusWordHtml(facts) {
  const word = STATUS_WORD[facts.status];
  if (!word) return '';
  const tone = facts.status === 'needs' ? (facts.summary.approval ? 'approval' : 'input') : facts.status;
  return `<span class="ws-status ws-tone-${tone}">${word}</span>`;
}

/** The machine a workspace runs on: the laptop mark here, the server's name over there. */
function machineHtml(ws) {
  if (ws.location === 'server') {
    const host = ws.host || 'server';
    return `<span class="ws-machine${ws.offline ? ' offline' : ''}" title="Runs on ${escapeHtml(host)}${ws.offline ? ' — offline' : ''}">${SERVER_SM}<span class="ws-machine-name">${escapeHtml(host)}</span></span>`;
  }
  return `<span class="ws-machine" title="Runs on this Mac" aria-label="Runs on this Mac">${LAPTOP}</span>`;
}

function branchHtml(label) {
  return `<span class="ws-branch" title="Branch ${escapeHtml(label)}">${BRANCH}<span class="ws-branch-name">${escapeHtml(label)}</span></span>`;
}

function rowHtml(ws, { selectedId, sums }) {
  const on = ws.id === selectedId ? ' on' : '';
  const missing = ws.missing ? ' missing' : '';
  const where = ws.location === 'server' ? ` server${ws.offline ? ' offline' : ''}` : '';
  const editing = renaming && renaming.id === ws.id;
  const facts = deskFacts(ws, sums);
  const name = editing && renaming.field === 'name'
    ? `<input class="ws-rename" data-field="name" value="${escapeHtml(ws.name)}" spellcheck="false" aria-label="Workspace name">`
    : `<span class="ws-primary">${escapeHtml(ws.name)}</span>`;
  const branch = editing && renaming.field === 'branch'
    ? `<input class="ws-rename ws-rename-branch" data-field="branch" value="${escapeHtml(ws.branch)}" spellcheck="false" aria-label="Branch name">`
    : branchHtml(branchLabel(ws));
  const activity = facts.activity.text
    ? `<span class="ws-activity ws-tone-${facts.activity.tone}">${escapeHtml(facts.activity.text)}</span>`
    : '';
  const trailing = ws.missing
    ? `<button class="ws-act" data-act="restore-missing" type="button" title="Recreate the folder from the branch">Restore</button>
       <button class="ws-act" data-act="remove-record" type="button" title="Forget this workspace">Remove</button>`
    : '';
  return `
    <div class="ws-row${on}${missing}${where}" data-id="${escapeHtml(ws.id)}" tabindex="0" role="menuitemradio" aria-checked="${!!on}"${on && !ws.missing ? ' aria-describedby="ws-actions-panel"' : ''}>
      <span class="ws-swatch" style="--ws-color: ${desk.workspaceColor(ws.name)}" aria-hidden="true"></span>
      <span class="ws-labels">
        <span class="ws-line1">${name}${statusWordHtml(facts)}<span class="ws-gap"></span>${machineHtml(ws)}</span>
        <span class="ws-line2">${activity}${branch}</span>
      </span>
      ${trailing}
    </div>
    ${on && !ws.missing ? actionsPanelHtml(ws) : ''}`;
}

// ─── The workspace's actions (sidebar-redesign-agent-desk review) ───
// One list of what a workspace can do, in two groups: Deliver (the PR
// flow) and This workspace (send files, rename, archive). The selected
// row opens it in place — the actions are where the workspace is, written
// out, and only for the one you picked; right-click and the center
// header's ⋯ show the same list as a menu. One list, one implementation.

function actionGroups(ws) {
  // Server workspaces have the same way out, run on the server
  // (server-workspace-panels); an offline one offers none until it is back.
  const deliver = workspacePr.menuItems(ws);
  const own = [
    // A connected server workspace can be sent the files git leaves out (server-copy-files).
    ...(ws.location === 'server' && !ws.offline ? [{ id: 'send-files', label: `Send files to ${ws.host || 'the server'}…` }] : []),
    { id: 'rename', label: 'Rename…' },
    { id: 'rename-branch', label: 'Rename branch…' },
    { id: 'archive', label: 'Archive…', danger: true }
  ];
  return [
    ...(deliver.length ? [{ label: 'Deliver', items: deliver }] : []),
    { label: 'This workspace', items: own }
  ];
}

function actionsPanelHtml(ws) {
  const item = (a) => `<button class="ws-action${a.danger ? ' danger' : ''}" data-menu="${escapeHtml(a.id)}" type="button"${a.disabled ? ' disabled' : ''}${a.title ? ` title="${escapeHtml(a.title)}"` : ''}>${escapeHtml(a.label)}</button>`;
  return `
    <div class="ws-actions" id="ws-actions-panel" role="group" aria-label="Actions for ${escapeHtml(ws.name)}" data-id="${escapeHtml(ws.id)}">
      ${actionGroups(ws).map((g) => `
        <div class="ws-actions-group">
          <span class="ws-actions-label">${escapeHtml(g.label)}</span>
          ${g.items.map(item).join('')}
        </div>`).join('')}
    </div>`;
}

/** Run one of a workspace's actions — from the open panel or the menu. */
function runWorkspaceAction(id, ws) {
  if (workspacePr.runAction(id, ws)) return;
  if (id === 'rename') startRename(ws, 'name');
  else if (id === 'rename-branch') startRename(ws, 'branch');
  else if (id === 'archive') archiveWorkspace(ws);
  else if (id === 'send-files') sendFilesTo(ws);
}

/** The project's own checkout: "Project folder", its current branch, always on this Mac. */
function mainRowHtml({ selectedId, sums }) {
  const on = selectedId === state.MAIN_WORKSPACE_ID ? ' on' : '';
  const ws = { id: state.MAIN_WORKSPACE_ID, name: MAIN_NAME, branch: mainLabel(), location: 'local' };
  const facts = deskFacts(ws, sums);
  const activity = facts.activity.text
    ? `<span class="ws-activity ws-tone-${facts.activity.tone}">${escapeHtml(facts.activity.text)}</span>`
    : '';
  return `
    <div class="ws-row main${on}" data-id="main" tabindex="0" role="menuitemradio" aria-checked="${!!on}" title="The project's own checkout on this Mac">
      ${HOME}
      <span class="ws-labels">
        <span class="ws-line1"><span class="ws-primary">${MAIN_NAME}</span>${statusWordHtml(facts)}<span class="ws-gap"></span>${machineHtml(ws)}</span>
        <span class="ws-line2">${activity}${branchHtml(mainLabel())}</span>
      </span>
    </div>`;
}

/** A saved server as the Remote group reads it: `{ key, host, phase, state }`. */
function linkView(srv) {
  const st = (srv.status && srv.status.state) || 'off';
  let phase = 'off';
  if (st === 'connected') phase = 'up';
  else if (st === 'connecting' || st === 'reconnecting' || st === 'installing') phase = 'busy';
  else if (st === 'needs-install' || st === 'needs-update') phase = 'setup';
  return { key: srv.key, host: srv.host, phase, state: st };
}

/** Every saved server, in list order (multi-server-connections). */
function serverViews() {
  try { return require('./serverConnect').getServers().map(linkView); } catch (_) { return []; }
}

/**
 * The machine groups' heads, for grouping by machine: this Mac, then every
 * saved server in its list order with its state in words when it is not
 * connected ("devbox-1 · Reconnecting…"). The machines bar under the desk
 * draws the same list as chips (machinesBar.js).
 */
function machineGroups() {
  const LABELS = (() => { try { return require('./serverConnect').LABELS; } catch (_) { return {}; } })();
  return serverViews().map((l) => ({
    key: l.key,
    label: l.phase === 'up' ? l.host : `${l.host} · ${LABELS[l.state] || l.state}`,
    tone: l.phase === 'up' ? 'working' : l.phase === 'busy' ? 'input' : 'muted',
    link: l
  }));
}

/**
 * The main row's label: the branch the project's own checkout is on, like
 * every other row; "main" (the row's name) until git has said, or outside git.
 */
function mainLabel() {
  return mainBranch || 'main';
}

/**
 * The desk's head: "Workspaces", a ? that explains what one is (the
 * question this redesign started from), and the Status / Machine toggle.
 */
function headHtml() {
  const radio = (by, label) => `<button class="desk-toggle-btn${groupBy === by ? ' on' : ''}" data-act="group" data-by="${by}" type="button" role="radio" aria-checked="${groupBy === by}">${label}</button>`;
  return `
    <div class="desk-head">
      <button class="desk-head-label desk-fold${listFolded ? ' folded' : ''}" data-act="fold-list" type="button" aria-expanded="${!listFolded}" aria-controls="ws-list" title="${listFolded ? 'Show workspaces' : 'Hide workspaces'}">${CHEV}<span>Workspaces</span></button>
      <button class="desk-help-btn" data-act="help" type="button" aria-expanded="${helpOpen}" aria-label="What is a workspace?" title="What is a workspace?">?</button>
      <span class="desk-head-gap"></span>
      <div class="desk-toggle" role="radiogroup" aria-label="Group workspaces by">${radio('machine', 'Machine')}${radio('status', 'Status')}</div>
    </div>
    ${helpOpen ? `<div class="desk-help-note" role="note">
      <p>A <b>workspace</b> is a separate copy of this project on its own branch, so agents can work side by side without touching each other's changes. It runs on this Mac or on one of your servers.</p>
      <p>The <b>Project folder</b> is the project's own checkout; notes and tasks live there. Start new work in a workspace.</p>
    </div>` : ''}`;
}

/** The rows grouping sees: the project folder and every active workspace, with status and machine. */
function deskRows(sums) {
  const all = [{ id: state.MAIN_WORKSPACE_ID, name: MAIN_NAME, branch: mainLabel(), location: 'local', isMain: true }, ...workspaces];
  return all.map((ws) => ({
    id: ws.id,
    name: ws.name,
    isMain: !!ws.isMain,
    ws,
    status: deskFacts(ws, sums).status,
    machine: ws.location === 'server' ? (ws.serverKey || ws.host || 'server') : 'local',
    machineLabel: ws.host || 'server'
  }));
}

function groupHeadHtml(group) {
  const link = group.link;
  const action = link && link.phase !== 'up' && link.phase !== 'busy'
    ? `<button class="ws-group-link" data-act="connect" data-key="${escapeHtml(link.key)}" type="button">${link.phase === 'setup' ? 'Set up' : 'Connect'}</button>`
    : '';
  const folded = isGroupFolded(group.key);
  return `<div class="desk-group-head desk-fold${folded ? ' folded' : ''} ws-tone-${group.tone || 'muted'}" data-act="fold-group" data-key="${escapeHtml(group.key)}" tabindex="0" role="button" aria-expanded="${!folded}" title="${folded ? 'Show' : 'Hide'} ${escapeHtml(group.label)}">
      ${CHEV}
      <span class="desk-group-dot" aria-hidden="true"></span>
      <span class="desk-group-label">${escapeHtml(group.label)}</span>
      <span class="desk-group-count">${group.rows.length}</span>
      ${action}
    </div>`;
}

function render() {
  if (!rootEl) return;
  const projectPath = state.getProjectPath();
  rootEl.hidden = !projectPath;
  if (!projectPath) {
    rootEl.innerHTML = '';
    renderStrip([], null, null);
    return;
  }
  const prevMenu = rootEl.querySelector('.ws-menu');
  const scrollTop = prevMenu ? prevMenu.scrollTop : 0;
  const selected = state.getWorkspace();
  const selectedId = selected ? selected.id : state.MAIN_WORKSPACE_ID;
  const sums = summaries();
  const canCreate = isRepo && loadedFor === projectPath;
  const machines = groupBy === 'machine' ? machineGroups() : [];
  const groups = desk.groupRows(deskRows(sums), { by: groupBy, machines })
    .map((g) => ({ ...g, link: (machines.find((m) => m.key === g.key) || {}).link || null }));

  const groupsHtml = groups.map((g) => `
      <div class="desk-group" role="group" aria-label="${escapeHtml(g.label)}">
        ${groupHeadHtml(g)}
        ${isGroupFolded(g.key) ? '' : g.rows.map((r) => (r.isMain ? mainRowHtml({ selectedId, sums }) : rowHtml(r.ws, { selectedId, sums }))).join('')}
      </div>`).join('');

  // Only the project folder: say what a workspace is for and offer one.
  const emptyHtml = workspaces.length ? '' : `
      <div class="ws-empty desk-empty">
        <p class="ws-empty-text">${canCreate
          ? 'No workspaces yet. A workspace is a separate copy of the project on its own branch, so an agent can work there without touching anything else — on this Mac or a server.'
          : (loadedFor === projectPath ? 'Workspaces need a git repository.' : 'Loading…')}</p>
        ${canCreate ? `<button class="ws-cta" data-act="new" type="button">${PLUS}<span>New workspace</span><span class="ws-new-key" aria-hidden="true">⌘⇧N</span></button>` : ''}
      </div>`;

  const archivedHtml = archived.length
    ? `<button class="ws-archived-toggle${showArchived ? ' open' : ''}" data-act="toggle-archived" type="button">
         Archived <span class="ws-count">${archived.length}</span>
       </button>
       ${showArchived ? `<div class="ws-archived">${archived.map((ws) => `
         <div class="ws-row archived" data-id="${escapeHtml(ws.id)}">
           <span class="ws-swatch" style="--ws-color: ${desk.workspaceColor(ws.name)}" aria-hidden="true"></span>
           <span class="ws-labels">
             <span class="ws-line1"><span class="ws-primary">${escapeHtml(ws.name)}</span><span class="ws-gap"></span>${machineHtml(ws)}</span>
             <span class="ws-line2">${branchHtml(ws.branch)}</span>
           </span>
           <button class="ws-act" data-act="restore" type="button">Restore</button>
         </div>`).join('')}</div>` : ''}`
    : '';

  rootEl.innerHTML = `
    ${headHtml()}
    <div class="ws-menu ws-list desk-list" id="ws-list" role="menu" aria-label="Workspaces"${listFolded ? ' hidden' : ''}>
      ${groupsHtml}
      ${emptyHtml}
      ${archivedHtml}
    </div>`;

  renderStrip(groups, selectedId, sums);

  const menu = rootEl.querySelector('.ws-menu');
  if (menu && scrollTop) menu.scrollTop = scrollTop;
  const input = rootEl.querySelector('.ws-rename');
  if (input) {
    input.focus();
    input.select();
    input.addEventListener('blur', () => commitRename(input));
  }
}

// ─── The collapsed strip (sidebar-redesign-agent-desk T11) ───
// While the sidebar is collapsed (⌘B), its strip shows every workspace as
// its color square (the house for the project folder), in the desk's order,
// with a dot when it needs you or is working. Clicking one selects it. It
// keeps the 2026-09-14 rule — the sidebar collapses to something, not to
// nothing — now that the icon rail it used to collapse to is gone.

const STRIP_TONE = { needs: null, working: 'working' };

function renderStrip(groups, selectedId, sums) {
  const el = document.getElementById('sidebar-strip-items');
  if (!el) return;
  const rows = (groups || []).flatMap((g) => g.rows);
  el.innerHTML = rows.map((r) => {
    const facts = deskFacts(r.ws, sums);
    const tone = r.status === 'needs' ? (facts.summary.approval ? 'approval' : 'input') : STRIP_TONE[r.status];
    const activity = facts.activity.text ? ` — ${facts.activity.text}` : '';
    const mark = r.isMain
      ? HOME
      : `<span class="ws-swatch" style="--ws-color: ${desk.workspaceColor(r.name)}" aria-hidden="true"></span>`;
    return `<button type="button" class="strip-ws${r.id === selectedId ? ' on' : ''}" data-id="${escapeHtml(r.id)}" tabindex="-1" title="${escapeHtml(r.name)}${escapeHtml(activity)}" aria-label="${escapeHtml(r.name)}${escapeHtml(activity)}">
        ${mark}${tone ? `<span class="strip-dot ws-tone-${tone}" aria-hidden="true"></span>` : ''}
      </button>`;
  }).join('');
}

function onStripClick(e) {
  const btn = e.target.closest('.strip-ws');
  if (btn) selectById(btn.dataset.id);
}

// ─── Grouping ────────────────────────────────────────────────

function readGroupBy() {
  // Machine is the default; Status only when the user picked it.
  try { return localStorage.getItem(GROUP_KEY) === 'status' ? 'status' : 'machine'; } catch (_) { return 'machine'; }
}

function setGroupBy(by) {
  groupBy = by === 'status' ? 'status' : 'machine';
  try { localStorage.setItem(GROUP_KEY, groupBy); } catch (_) { /* preference only */ }
  render();
}

function readFolded() {
  try { return localStorage.getItem(FOLD_KEY) === '1'; } catch (_) { return false; }
}

function readFoldedGroups() {
  try { return new Set(JSON.parse(localStorage.getItem(FOLD_GROUPS_KEY) || '[]')); } catch (_) { return new Set(); }
}

function setListFolded(on) {
  listFolded = !!on;
  try { localStorage.setItem(FOLD_KEY, listFolded ? '1' : '0'); } catch (_) { /* preference only */ }
  render();
}

/** A group folds per grouping: "This Mac" folded does not fold "Idle". */
function isGroupFolded(key) {
  return foldedGroups.has(`${groupBy}:${key}`);
}

function toggleGroupFolded(key) {
  const id = `${groupBy}:${key}`;
  if (foldedGroups.has(id)) foldedGroups.delete(id); else foldedGroups.add(id);
  try { localStorage.setItem(FOLD_GROUPS_KEY, JSON.stringify([...foldedGroups])); } catch (_) { /* preference only */ }
  render();
}

/** Put focus on the selected row so arrows and Enter work straight away. */
function focusList() {
  if (!rootEl || rootEl.hidden) return;
  const on = rootEl.querySelector('.ws-menu .ws-row.on') || rootEl.querySelector('.ws-menu .ws-row');
  if (on) on.focus({ preventScroll: true });
}

/** Arrow keys walk the list's rows and buttons, top to bottom. */
function moveFocus(step) {
  const items = [...rootEl.querySelectorAll('.ws-menu .desk-group-head, .ws-menu .ws-row[tabindex="0"], .ws-menu .ws-action:not(:disabled), .ws-menu .ws-group-link, .ws-menu .ws-cta:not(:disabled), .ws-menu .ws-archived-toggle')];
  if (!items.length) return;
  const at = items.indexOf(document.activeElement);
  const next = items[(at + step + items.length) % items.length] || items[0];
  next.focus();
}

function findWs(id) {
  return workspaces.find((w) => w.id === id) || archived.find((w) => w.id === id) || null;
}

function onClick(e) {
  const panelItem = e.target.closest('.ws-actions [data-menu]');
  if (panelItem) {
    e.stopPropagation();
    const ws = findWs(panelItem.closest('.ws-actions').dataset.id);
    if (ws && !panelItem.disabled) runWorkspaceAction(panelItem.dataset.menu, ws);
    return;
  }
  const actEl = e.target.closest('[data-act]');
  const row = e.target.closest('.ws-row');
  if (e.target.closest('.ws-rename')) return;
  if (actEl) {
    e.stopPropagation();
    const act = actEl.dataset.act;
    const ws = row ? findWs(row.dataset.id) : null;
    if (act === 'group') return setGroupBy(actEl.dataset.by);
    if (act === 'help') { helpOpen = !helpOpen; return render(); }
    if (act === 'fold-list') return setListFolded(!listFolded);
    if (act === 'fold-group') return toggleGroupFolded(actEl.dataset.key);
    // "New workspace" in the empty desk (the switcher row's + and ⌘⇧N are
    // the others): the location is chosen in the dialog.
    if (act === 'new') return openNew();
    if (act === 'connect') return require('./serverConnect').open({ key: actEl.dataset.key || null });
    if (act === 'toggle-archived') { showArchived = !showArchived; return render(); }
    if (act === 'menu' && ws) {
      const rect = actEl.getBoundingClientRect();
      return showMenu(ws, rect.left, rect.bottom + 2);
    }
    if ((act === 'restore' || act === 'restore-missing') && ws) return restoreWorkspace(ws);
    if (act === 'remove-record' && ws) return removeRecord(ws);
    return;
  }
  if (!row || row.classList.contains('archived')) return;
  if (row.dataset.id === state.MAIN_WORKSPACE_ID) return select(null);
  const ws = findWs(row.dataset.id);
  if (ws && ws.missing) {
    notify.info(`The folder for "${ws.name}" is gone. Restore it from its branch, or remove the record.`);
    return;
  }
  select(ws);
}

function onKeyDown(e) {
  if (e.target.classList && e.target.classList.contains('ws-rename')) {
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); renaming = null; render(); }
    return;
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && (e.target.classList.contains('ws-row') || e.target.classList.contains('desk-group-head'))) {
    e.preventDefault();
    e.target.click();
    return;
  }
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.closest && e.target.closest('.ws-menu')) {
    e.preventDefault();
    moveFocus(e.key === 'ArrowDown' ? 1 : -1);
  }
}

function onContextMenu(e) {
  const row = e.target.closest('.ws-row');
  if (!row || row.classList.contains('main') || row.classList.contains('archived')) return;
  const ws = findWs(row.dataset.id);
  if (!ws || ws.missing) return;
  e.preventDefault();
  showMenu(ws, e.clientX, e.clientY);
}

// ─── Row menu ────────────────────────────────────────────────

let menuTarget = null;

function showMenu(ws, x, y) {
  menuTarget = ws;
  // The same groups the selected row shows in place (actionGroups).
  const items = actionGroups(ws).flatMap((g, i) => [...(i ? [{ separator: true }] : []), ...g.items]);
  menuEl.innerHTML = items.map((a) => a.separator
    ? '<div class="context-menu-separator"></div>'
    : `<button class="context-menu-item${a.danger ? ' danger' : ''}" data-menu="${escapeHtml(a.id)}" type="button"${a.disabled ? ' disabled' : ''}${a.title ? ` title="${escapeHtml(a.title)}"` : ''}>${escapeHtml(a.label)}</button>`).join('');
  menuEl.classList.add('visible');
  menuEl.style.position = 'fixed';
  menuEl.style.zIndex = '1000';
  const w = menuEl.offsetWidth || 180;
  const h = menuEl.offsetHeight || 120;
  menuEl.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
  menuEl.style.top = `${Math.max(4, Math.min(y, window.innerHeight - h - 4))}px`;
}

function hideMenu() {
  if (menuEl) menuEl.classList.remove('visible');
}

/**
 * Open a workspace's row menu at (x, y) — the center header's ⋯ uses the
 * same menu as the row (sidebar-redesign-agent-desk), so every action has
 * one home and one implementation.
 */
function openMenuFor(id, x, y) {
  const ws = workspaces.find((w) => w.id === id);
  if (!ws || ws.missing) return;
  showMenu(ws, x, y);
}

function onMenuClick(e) {
  const item = e.target.closest('[data-menu]');
  if (!item || !menuTarget) return;
  const ws = menuTarget;
  hideMenu();
  runWorkspaceAction(item.dataset.menu, ws);
}

async function sendFilesTo(ws) {
  const projectPath = state.getProjectPath();
  if (!projectPath) return;
  const sendFiles = require('./sendFilesModal');
  const picked = await sendFiles.open({ projectPath, workspace: ws, context: 'resend' });
  if (picked && picked.sent) notify.info(sendFiles.summary(picked.sent));
}

// ─── Actions ─────────────────────────────────────────────────

function openNew(opts) {
  if (!isRepo) {
    notify.info('Workspaces need a git repository.');
    return;
  }
  if (typeof actions.onNew === 'function') actions.onNew(opts);
}

function startRename(ws, field) {
  renaming = { id: ws.id, field };
  render();
}

async function commitRename(input) {
  if (!renaming) return;
  const { id, field } = renaming;
  renaming = null;
  const ws = findWs(id);
  const value = input.value.trim();
  if (!ws || !value || value === ws[field]) return render();
  const result = await ipcRenderer.invoke(IPC.WORKSPACE_RENAME, {
    projectPath: state.getProjectPath(), id, [field]: value
  });
  if (result && result.error) notify.error(result.error);
  await load();
}

/**
 * Archive a workspace (T09). Clean → archived straight away. Uncommitted
 * changes → the dialog asks: commit them (editable message) or discard them;
 * Cancel leaves everything as it was. Frame never commits on its own (C4).
 * The workspace's terminals are closed first, and the selection returns to main.
 */
async function archiveWorkspace(ws) {
  if (typeof actions.onArchive === 'function') return actions.onArchive(ws);
  const projectPath = state.getProjectPath();
  const status = await ipcRenderer.invoke(IPC.WORKSPACE_STATUS, { projectPath, id: ws.id });
  if (status && status.error && !ws.missing) {
    notify.error(status.error);
    return;
  }
  let choice = {};
  if (status && status.dirty) {
    choice = await askArchiveChoice(ws, status.count);
    if (!choice) return; // cancelled
  }
  // Commits no branch holds — or a commit about to be made on a detached
  // HEAD — would go with the folder: ask before any terminal is closed
  // (workspace-hardening L3, decision B1).
  const raw = status && status.head;
  // A commit made now on a detached HEAD moves it: the rescue sha is not known yet.
  const head = raw && raw.detached && choice.action === 'commit' ? { ...raw, sha: null } : raw;
  if (head && (head.unreachable > 0 || (head.detached && choice.action === 'commit'))) {
    const keep = await askRescue(ws, head);
    if (!keep) return;
    choice.rescue = true;
  }
  closeWorkspaceTerminals(ws.id);
  let result = await ipcRenderer.invoke(IPC.WORKSPACE_ARCHIVE, { projectPath, id: ws.id, ...choice });
  if (result && result.headOff) {
    // Commits appeared after the check (an agent was still working): ask now.
    const keep = await askRescue(ws, result.headOff);
    if (!keep) { await load(); return; }
    result = await ipcRenderer.invoke(IPC.WORKSPACE_ARCHIVE, { projectPath, id: ws.id, rescue: true });
  }
  if (result && result.error) notify.error(result.error);
  else if (result && result.dirty) notify.error(`"${ws.name}" changed while archiving — try again.`);
  else if (result && result.headOff) notify.error(`"${ws.name}" was not archived: it has commits that are not on any branch.`);
  else if (choice.rescue) notify.success(`Archived "${ws.name}" — its commits are kept on ${rescueBranchName(ws, head)}.`);
  else notify.success(`Archived "${ws.name}" — its branch ${ws.branch} is kept.`);
  await load();
}

/** The branch name archive's rescue creates; the sha may be unknown before a commit is made. */
function rescueBranchName(ws, head) {
  const sha = head && typeof head.sha === 'string' ? head.sha.slice(0, 7) : '';
  return `${ws.branch}-rescue-${sha || '<sha>'}`;
}

/** The rescue dialog: keep unreachable commits on a rescue branch, or cancel. Resolves true/false. */
function askRescue(ws, head) {
  const modal = document.getElementById('archive-rescue-modal');
  if (!modal) return Promise.resolve(false);
  const n = Number(head && head.unreachable) || 0;
  modal.querySelector('#ar-summary').textContent = n > 0
    ? `"${ws.name}" has ${n} commit${n === 1 ? '' : 's'} on ${head.detached ? 'a detached HEAD' : `another branch (${head.ref || '?'})`} that no branch holds.`
    : `"${ws.name}" is on a detached HEAD: the commit made now would not be on any branch.`;
  modal.querySelector('#ar-branch').textContent = rescueBranchName(ws, head);
  const confirm = modal.querySelector('#ar-confirm');
  const cancel = modal.querySelector('#ar-cancel');
  modal.classList.add('visible');
  cancel.focus();
  return new Promise((resolve) => {
    const cleanup = (value) => {
      modal.classList.remove('visible');
      confirm.removeEventListener('click', onConfirm);
      cancel.removeEventListener('click', onCancel);
      modal.removeEventListener('keydown', onKey);
      modal.removeEventListener('mousedown', onBackdrop);
      resolve(value);
    };
    const onConfirm = () => cleanup(true);
    const onCancel = () => cleanup(false);
    // Enter does what the focused button says; focus starts on Cancel.
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      if (e.key === 'Enter' && e.target !== confirm && e.target !== cancel) { e.preventDefault(); onCancel(); }
    };
    const onBackdrop = (e) => { if (e.target === modal) onCancel(); };
    confirm.addEventListener('click', onConfirm);
    cancel.addEventListener('click', onCancel);
    modal.addEventListener('keydown', onKey);
    modal.addEventListener('mousedown', onBackdrop);
  });
}

/** Close every terminal of one workspace of the current project. */
function closeWorkspaceTerminals(workspaceId) {
  try {
    const ui = require('./terminal').getMultiTerminalUI();
    if (!ui) return;
    const manager = ui.getManager();
    manager.getTerminalsInScope(state.getProjectPath(), workspaceId)
      .forEach((t) => manager.closeTerminal(t.id, { reason: `its workspace was archived (${workspaceId})` }));
  } catch (err) {
    console.error('workspaceSection: could not close the workspace terminals', err);
  }
}

/** The dirty-archive dialog. Resolves `{ action, message }`, or null on cancel. */
function askArchiveChoice(ws, count) {
  const modal = document.getElementById('archive-workspace-modal');
  if (!modal) return Promise.resolve(null);
  const summary = modal.querySelector('#aw-summary');
  const message = modal.querySelector('#aw-message');
  const messageRow = modal.querySelector('#aw-message-row');
  const error = modal.querySelector('#aw-error');
  const confirm = modal.querySelector('#aw-confirm');
  const cancel = modal.querySelector('#aw-cancel');
  summary.textContent = `"${ws.name}" (${ws.branch}) has ${count} uncommitted change${count === 1 ? '' : 's'}.`;
  message.value = `WIP: archive ${ws.name}`;
  error.textContent = '';
  modal.querySelector('input[name="aw-action"][value="commit"]').checked = true;
  messageRow.hidden = false;
  modal.classList.add('visible');
  message.focus();
  message.select();

  return new Promise((resolve) => {
    const cleanup = (value) => {
      modal.classList.remove('visible');
      confirm.removeEventListener('click', onConfirm);
      cancel.removeEventListener('click', onCancel);
      modal.removeEventListener('keydown', onKey);
      modal.removeEventListener('change', onChange);
      modal.removeEventListener('mousedown', onBackdrop);
      resolve(value);
    };
    const action = () => modal.querySelector('input[name="aw-action"]:checked').value;
    const onConfirm = () => {
      if (action() === 'commit' && !message.value.trim()) {
        error.textContent = 'A commit needs a message.';
        return;
      }
      cleanup({ action: action(), message: message.value.trim() });
    };
    const onCancel = () => cleanup(null);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      // Enter on Cancel cancels: a focused button handles Enter itself (R1).
      if (e.key === 'Enter' && enterSubmits(e.target, e)) { e.preventDefault(); onConfirm(); }
    };
    const onChange = () => {
      messageRow.hidden = action() !== 'commit';
      confirm.textContent = action() === 'discard' ? 'Discard and archive' : 'Commit and archive';
      confirm.classList.toggle('danger', action() === 'discard');
    };
    const onBackdrop = (e) => { if (e.target === modal) onCancel(); };
    confirm.addEventListener('click', onConfirm);
    cancel.addEventListener('click', onCancel);
    modal.addEventListener('keydown', onKey);
    modal.addEventListener('change', onChange);
    modal.addEventListener('mousedown', onBackdrop);
    onChange();
  });
}

/** The selected workspace's record, or null on main. */
function selectedWorkspace() {
  const ws = state.getWorkspace();
  if (!ws || ws.id === state.MAIN_WORKSPACE_ID) return null;
  return workspaces.find((w) => w.id === ws.id) || null;
}

async function restoreWorkspace(ws) {
  const projectPath = state.getProjectPath();
  const result = await ipcRenderer.invoke(IPC.WORKSPACE_RESTORE, { projectPath, id: ws.id });
  if (result && result.error) {
    notify.error(result.error);
    return;
  }
  await load();
  const restored = workspaces.find((w) => w.id === ws.id);
  if (restored) select(restored);
  if (typeof actions.onRestored === 'function') actions.onRestored(restored || ws, result);
}

async function removeRecord(ws) {
  const result = await ipcRenderer.invoke(IPC.WORKSPACE_REMOVE_RECORD, { projectPath: state.getProjectPath(), id: ws.id });
  if (result && result.error) notify.error(result.error);
  await load();
}

// ─── Specs that live in workspaces (spec-in-workspace) ───────

/** A small chip naming the workspace a spec lives in; '' for main. */
function workspaceChipHtml(ws) {
  if (!ws) return '';
  // A server workspace names its host, and says so while it is unreachable (server-specs).
  const label = chipLabel(ws);
  const where = ws.host ? `on ${ws.host}${ws.offline ? ' (offline)' : ''}` : (ws.branch || '');
  return `<span class="ws-chip" title="In workspace ${escapeHtml(ws.name)} · ${escapeHtml(where)}">${escapeHtml(label)}</span>`;
}

/**
 * Select the checkout a spec lives in (its workspace, or main). Returns true
 * when the selection changed — the caller then re-opens its view, because a
 * workspace switch lands the center on that workspace's terminals.
 */
function selectSpecWorkspace(ws) {
  const current = state.getWorkspace();
  if (!current) return false;
  // A queue item's worktree (work-queue) is not a workspace: its spec opens
  // from main like any other, nothing to select.
  if (ws && ws.queue) return false;
  if (ws) {
    if (current.id === ws.id) return false;
    select({ id: ws.id, path: ws.root, name: ws.name, branch: ws.branch });
    return true;
  }
  if (current.id === state.MAIN_WORKSPACE_ID) return false;
  select(null);
  return true;
}

/** Active workspaces of the current project, as last loaded. */
function getWorkspaces() {
  return workspaces.slice();
}

// Other surfaces that list workspaces (Needs you, the header) re-read on
// every load (sidebar-redesign-agent-desk).
const listListeners = new Set();

function onListChange(fn) {
  listListeners.add(fn);
  return () => listListeners.delete(fn);
}

function emitListChange() {
  for (const fn of listListeners) {
    try { fn(); } catch (err) { console.error('workspaceSection: list listener failed', err); }
  }
}

/** The branch the project folder is on, as its row shows it. */
function mainBranchLabel() {
  return mainLabel();
}

/** Select a workspace by id; `main` (or no id) selects the project folder. */
function selectById(id) {
  if (!id || id === state.MAIN_WORKSPACE_ID) return select(null);
  const ws = workspaces.find((w) => w.id === id);
  if (ws && !ws.missing) select(ws);
}

module.exports = {
  init,
  load,
  render,
  select,
  selectById,
  setActions,
  onChange,
  getWorkspaces,
  onListChange,
  openMenuFor,
  focusList,
  mainBranchLabel,
  selectedWorkspace,
  workspaceChipHtml,
  selectSpecWorkspace,
  archiveWorkspace,
  startRename
};
