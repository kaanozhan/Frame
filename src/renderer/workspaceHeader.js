/**
 * Workspace header — the selected workspace, above the center
 * (sidebar-redesign-agent-desk T12).
 *
 * While the center shows a workspace surface (its Terminals, Changes, Files,
 * Checks, or a diff / review of it) a bar above the top bar says where you
 * are and what comes next: the workspace's color square and name, its ⎇
 * branch, the machine it runs on and that machine's state; then its actions
 * as buttons — the next step primary (deskModel.nextAction: send files a
 * server lacks, review, create the PR, fix checks, merge), up to two others
 * from the row menu, and ⋯ for the row menu itself (workspaceSection.
 * openMenuFor), so every action keeps one implementation. On project pages
 * (Home, Specs, Tasks, Queue, Sessions, GitHub…) the bar is hidden.
 *
 * Under it, for a workspace on a connected server: a banner when files git
 * leaves out — the ones Files to copy would send — are not there, with
 * Send N files. The check is SEND_FILES_LIST, the same listing the
 * send-files modal reads, so the banner and the modal never disagree; it runs
 * on selection, on window focus at most once a minute and after a send
 * (D7). "Not now" hides it for that workspace until the app restarts.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const state = require('./state');
const notify = require('./notify');
const workspacePr = require('./workspacePr');
const desk = require('./workspaces/deskModel');
const sendModel = require('../shared/sendFilesModel');
const { escapeHtml } = require('./htmlUtils');

const WORKSPACE_SURFACES = new Set(['terminals', 'files', 'changes', 'checks', 'section:diff', 'section:review']);
const RECHECK_MS = 60 * 1000;

let el = null;
let surface = 'terminals';
let wired = false;
let renderScheduled = false;
// workspace id → { count, names, at, pending, dismissed } (the missing-files check)
const missing = new Map();

const HOME = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const WARN = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

function workspaceSection() {
  return require('./workspaceSection');
}

function serverOf(ws) {
  if (!ws || ws.location !== 'server') return null;
  try { return require('./serverConnect').getServer(ws.serverKey) || null; } catch (_) { return null; }
}

function connected(ws) {
  const srv = serverOf(ws);
  return !!(srv && srv.status && srv.status.state === 'connected') && !ws.offline;
}

/** The selected workspace's record, or the project folder as a pseudo-record. */
function current() {
  const sel = state.getWorkspace();
  if (!sel) return null;
  if (sel.id === state.MAIN_WORKSPACE_ID) {
    let branch = 'main';
    try { branch = workspaceSection().mainBranchLabel(); } catch (_) { /* list not ready */ }
    return { id: state.MAIN_WORKSPACE_ID, name: 'Project folder', branch, location: 'local', isMain: true };
  }
  return workspaceSection().getWorkspaces().find((w) => w.id === sel.id) || { id: sel.id, name: sel.name, branch: sel.branch, location: 'local' };
}

function machineHtml(ws) {
  if (ws.location !== 'server') {
    return '<span class="ws-header-machine up"><span class="ws-header-dot" aria-hidden="true"></span>This Mac</span>';
  }
  const srv = serverOf(ws);
  const st = (srv && srv.status && srv.status.state) || 'off';
  let LABELS = {};
  try { LABELS = require('./serverConnect').LABELS; } catch (_) { /* no servers */ }
  const up = st === 'connected' && !ws.offline;
  const words = up ? 'connected' : (ws.offline ? 'offline' : (LABELS[st] || st));
  const phase = up ? 'up' : (st === 'connecting' || st === 'reconnecting' || st === 'installing') ? 'busy' : 'off';
  return `<span class="ws-header-machine ${phase}" title="Runs on ${escapeHtml(ws.host || 'the server')}"><span class="ws-header-dot" aria-hidden="true"></span>${escapeHtml(ws.host || 'server')} · ${escapeHtml(words)}</span>`;
}

/** Up to two enabled row-menu actions beside the primary, the rest stay under ⋯. */
function secondaryActions(ws, primaryId) {
  if (ws.isMain || ws.offline || ws.missing) return [];
  return workspacePr.menuItems(ws).filter((a) => !a.disabled && a.id !== primaryId).slice(0, 2);
}

function bannerHtml(ws) {
  const m = missing.get(ws.id);
  if (!m || m.dismissed || !m.count || !connected(ws)) return '';
  const shown = m.names.slice(0, 3).map((n) => `<code>${escapeHtml(n)}</code>`).join(', ');
  const more = m.count > 3 ? ` and ${m.count - 3} more` : '';
  const noun = m.count === 1 ? 'file' : 'files';
  return `
    <div class="ws-banner" role="status">
      <span class="ws-banner-icon" aria-hidden="true">${WARN}</span>
      <span class="ws-banner-text">${m.count} ${noun} git leaves out ${m.count === 1 ? 'is' : 'are'} on this Mac but not on ${escapeHtml(ws.host || 'the server')}: ${shown}${more}.</span>
      <button type="button" class="ws-banner-btn primary" data-act="send-files">Send ${m.count} ${noun}</button>
      <button type="button" class="ws-banner-btn" data-act="dismiss">Not now</button>
    </div>`;
}

function render() {
  if (!el) return;
  const visible = !!state.getProjectPath() && WORKSPACE_SURFACES.has(surface);
  const ws = visible ? current() : null;
  el.hidden = !ws;
  if (!ws) {
    el.innerHTML = '';
    return;
  }
  const git = ws.isMain || ws.offline || ws.missing ? null : workspacePr.rowState(ws.id);
  const pr = git && git.pr ? git.pr : null;
  const m = missing.get(ws.id);
  const next = ws.isMain
    ? { id: 'new-workspace', label: 'New workspace' }
    : desk.nextAction({ ws, pr, git, missingFiles: m && !m.dismissed && connected(ws) ? m.count : 0 });
  const others = secondaryActions(ws, next && next.id);
  const mark = ws.isMain
    ? `<span class="ws-header-home">${HOME}</span>`
    : `<span class="ws-swatch ws-header-swatch" style="--ws-color: ${desk.workspaceColor(ws.name)}" aria-hidden="true"></span>`;
  el.innerHTML = `
    <div class="ws-header">
      <div class="ws-header-id">
        ${mark}
        <span class="ws-header-name">${escapeHtml(ws.name)}</span>
        <span class="ws-header-branch" title="Branch ${escapeHtml(ws.headBranch || ws.branch || '')}">⎇ ${escapeHtml(ws.headBranch || ws.branch || '')}</span>
        ${machineHtml(ws)}
      </div>
      <div class="ws-header-actions">
        ${others.map((a) => `<button type="button" class="ws-header-btn" data-act="${escapeHtml(a.id)}"${a.title ? ` title="${escapeHtml(a.title)}"` : ''}>${escapeHtml(a.label)}</button>`).join('')}
        ${next ? `<button type="button" class="ws-header-btn primary" data-act="${escapeHtml(next.id)}">${escapeHtml(next.label)}</button>` : ''}
        ${ws.isMain ? '' : '<button type="button" class="ws-header-btn more" data-act="menu" aria-label="More workspace actions: rename, archive and the rest" title="More workspace actions">⋯</button>'}
      </div>
    </div>
    ${bannerHtml(ws)}`;
}

function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(() => {
    renderScheduled = false;
    render();
  });
}

/** multiTerminalUI reports every surface change; the header shows only on workspace surfaces. */
function setSurface(next) {
  if (next === surface) return;
  surface = next;
  scheduleRender();
}

// ─── Missing files (server workspaces) ─────────────────────

async function checkMissing(ws, { force = false } = {}) {
  if (!ws || ws.location !== 'server' || !connected(ws)) return;
  const projectPath = state.getProjectPath();
  if (!projectPath) return;
  const prev = missing.get(ws.id) || { count: 0, names: [], at: 0, dismissed: false };
  if (prev.pending || (!force && Date.now() - prev.at < RECHECK_MS)) return;
  missing.set(ws.id, { ...prev, pending: true });
  let next = { ...prev, pending: false, at: Date.now() };
  try {
    const res = await ipcRenderer.invoke(IPC.SEND_FILES_LIST, { projectPath, workspaceId: ws.id, serverKey: ws.serverKey || null });
    if (res && !res.error) {
      const tree = sendModel.buildTree(res);
      const picked = [...sendModel.defaultSelection(tree, res.copyFiles)];
      next = { ...next, count: picked.length, names: picked };
    }
  } catch (_) { /* a failed check shows no banner; the modal still works */ }
  missing.set(ws.id, next);
  scheduleRender();
}

/** Open the send-files modal for `ws` (a workspace on a connected server), then re-check. */
async function sendFilesTo(ws) {
  const projectPath = state.getProjectPath();
  if (!ws || !projectPath) return;
  if (ws.location !== 'server' || !connected(ws)) {
    notify.info('Send files works for a workspace on a connected server — pick one first.');
    return;
  }
  const modal = require('./sendFilesModal');
  const picked = await modal.open({ projectPath, workspace: ws, context: 'resend' });
  if (picked && picked.sent) notify.info(modal.summary(picked.sent));
  checkMissing(ws, { force: true });
}

/** The `workspace.sendFiles` palette command: the selected workspace, if it is on a server. */
function sendFilesToSelected() {
  const ws = current();
  if (!ws || ws.isMain) {
    notify.info('Send files works for a workspace on a connected server — pick one first.');
    return;
  }
  sendFilesTo(ws);
}

// ─── Clicks ────────────────────────────────────────────────

function onClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const ws = current();
  if (!ws) return;
  const act = btn.dataset.act;
  if (act === 'menu') {
    const rect = btn.getBoundingClientRect();
    workspaceSection().openMenuFor(ws.id, rect.left, rect.bottom + 4);
    return;
  }
  if (act === 'send-files') { sendFilesTo(ws); return; }
  if (act === 'dismiss') {
    const m = missing.get(ws.id);
    if (m) missing.set(ws.id, { ...m, dismissed: true });
    render();
    return;
  }
  if (act === 'connect') { require('./serverConnect').open({ key: ws.serverKey || null }); return; }
  if (act === 'new-workspace') { require('./commandRegistry').runById('workspace.new'); return; }
  workspacePr.runAction(act, ws);
}

function wire() {
  if (wired) return;
  wired = true;
  state.onWorkspaceChange(() => {
    scheduleRender();
    checkMissing(current());
  });
  state.onProjectChange(() => {
    missing.clear();
    scheduleRender();
  });
  workspacePr.onChange(() => scheduleRender());
  workspaceSection().onListChange(() => {
    scheduleRender();
    checkMissing(current());
  });
  try { require('./serverConnect').onServersChange(() => { scheduleRender(); checkMissing(current()); }); } catch (_) { /* no servers */ }
  window.addEventListener('focus', () => checkMissing(current()));
}

function mount(container) {
  el = container;
  el.addEventListener('click', onClick);
  wire();
  render();
}

module.exports = { mount, setSurface, render, sendFilesToSelected };
