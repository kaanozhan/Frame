/**
 * Workspace Checks — the selected workspace's pull request, as a center view
 * beside Terminals, Changes and Files (sidebar-redesign-agent-desk T05).
 *
 * What used to take a right-click to find: is there a PR, are its checks
 * green, can it merge — and the actions to move it along, as buttons. The
 * state is workspacePr's (main's WORKSPACE_GIT_STATE push); the actions are
 * the row menu's own (workspacePr.menuItems / runAction), so this view adds
 * no behavior, only a place where it can be seen. The project folder has no
 * PR flow (workspaces spec), so for it the view says where PRs come from.
 *
 * Mounted by multiTerminalUI (viewMode 'checks'); re-renders itself on PR
 * state and workspace changes while mounted.
 */

const state = require('./state');
const workspacePr = require('./workspacePr');
const { escapeHtml } = require('./htmlUtils');

let root = null;
let wired = false;

function mount(container) {
  root = document.createElement('div');
  root.className = 'ws-checks-view';
  root.addEventListener('click', onClick);
  container.appendChild(root);
  wire();
  render();
}

function isMounted() {
  return !!(root && root.isConnected);
}

/** The host wiped or replaced the container: forget the element. */
function notifyDetached() {
  root = null;
}

function wire() {
  if (wired) return;
  wired = true;
  workspacePr.onChange(() => render());
  state.onWorkspaceChange(() => render());
}

/** The selected workspace's record, or null for the project folder. */
function selected() {
  const sel = state.getWorkspace();
  if (!sel || sel.id === state.MAIN_WORKSPACE_ID) return null;
  let rec = null;
  try { rec = require('./workspaceSection').getWorkspaces().find((w) => w.id === sel.id) || null; } catch (_) { /* list not ready */ }
  return rec || { id: sel.id, name: sel.name, branch: sel.branch };
}

function swatchHtml(ws) {
  const color = require('./workspaces/deskModel').workspaceColor(ws.name);
  return `<span class="ws-swatch" style="--ws-color: ${color}" aria-hidden="true"></span>`;
}

const PR_STATE_LABEL = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function checksHtml(pr) {
  const c = pr.checks || {};
  const parts = [];
  if (c.failing) parts.push(`<span class="ws-tone-approval">✗ ${plural(c.failing, 'failing', 'failing')}${(c.failingNames || []).length ? ` — ${escapeHtml(c.failingNames.join(', '))}` : ''}</span>`);
  if (c.pending) parts.push(`<span class="ws-tone-input">◌ ${plural(c.pending, 'running', 'running')}</span>`);
  if (c.passing) parts.push(`<span class="ws-tone-working">✓ ${plural(c.passing, 'passing', 'passing')}</span>`);
  return parts.length ? parts.join('<span class="ws-checks-sep">·</span>') : '<span class="ws-tone-muted">No checks reported</span>';
}

function readinessHtml(pr) {
  if (pr.state === 'merged') return '<span class="ws-tone-muted">Merged</span>';
  if (pr.state === 'closed') return '<span class="ws-tone-muted">Closed without merging</span>';
  if (pr.ready) return '<span class="ws-tone-ready">Ready to merge</span>';
  const c = pr.checks || {};
  const why = pr.state === 'draft' ? 'a draft cannot be merged'
    : !pr.mergeable ? 'not mergeable — conflicts, or GitHub has not decided yet'
      : c.failing ? 'checks are failing'
        : c.pending ? 'checks are still running' : 'waiting on GitHub';
  return `<span class="ws-tone-muted">Not ready: ${escapeHtml(why)}</span>`;
}

function gitLineHtml(s, ws) {
  const parts = [];
  const dirty = Number(s.dirty) || 0;
  const unpushed = Number(s.unpushed) || 0;
  const behind = Number(s.behind) || 0;
  if (dirty) parts.push(plural(dirty, 'uncommitted change', 'uncommitted changes'));
  if (unpushed) parts.push(`${plural(unpushed, 'commit', 'commits')} not pushed`);
  if (behind) parts.push(`${plural(behind, 'commit', 'commits')} behind ${escapeHtml(ws.base || 'the base')}`);
  if (s.merging) parts.push('an update from the base stopped on conflicts');
  return parts.length ? parts.join(' · ') : 'Everything is committed and pushed';
}

function actionsHtml(ws) {
  const items = workspacePr.menuItems(ws);
  if (!items.length) return '';
  return `<div class="ws-checks-actions">${items.map((a) => `
    <button type="button" class="ws-checks-btn" data-menu="${escapeHtml(a.id)}"${a.disabled ? ' disabled' : ''}${a.title ? ` title="${escapeHtml(a.title)}"` : ''}>${escapeHtml(a.label)}</button>`).join('')}
  </div>`;
}

function render() {
  if (!isMounted()) return;
  const ws = selected();
  if (!ws) {
    root.innerHTML = `
      <div class="ws-checks-card">
        <h2 class="ws-checks-title">Pull request</h2>
        <p class="ws-checks-note">The project folder has no pull request flow. Pull requests come from workspaces: each one is a branch of its own, and its PR is opened from here or from its header.</p>
        <div class="ws-checks-actions"><button type="button" class="ws-checks-btn primary" data-command="workspace.new">New workspace</button></div>
      </div>`;
    return;
  }
  const head = `
    <div class="ws-checks-head">
      ${swatchHtml(ws)}<span class="ws-checks-name">${escapeHtml(ws.name || '')}</span>
      <span class="ws-branch"><span class="ws-branch-name">⎇ ${escapeHtml(ws.branch || '')}</span></span>
    </div>`;
  if (ws.offline) {
    root.innerHTML = `<div class="ws-checks-card">${head}<p class="ws-checks-note">${escapeHtml(ws.host || 'The server')} is offline. Its pull request state comes back when it reconnects.</p></div>`;
    return;
  }
  const s = workspacePr.rowState(ws.id);
  if (!s) {
    root.innerHTML = `<div class="ws-checks-card">${head}<p class="ws-checks-note">Reading git and pull request state…</p></div>`;
    return;
  }
  const pr = s.pr;
  const prBlock = pr ? `
      <div class="ws-checks-pr">
        <div class="ws-checks-pr-line">
          <span class="ws-checks-pr-number">PR #${Number(pr.number) || 0}</span>
          <span class="ws-checks-pr-title">${escapeHtml(pr.title || '')}</span>
          <span class="ws-checks-state ${escapeHtml(pr.state)}">${PR_STATE_LABEL[pr.state] || escapeHtml(pr.state)}</span>
        </div>
        <div class="ws-checks-row"><span class="ws-checks-label">Checks</span><span>${checksHtml(pr)}</span></div>
        <div class="ws-checks-row"><span class="ws-checks-label">Merge</span><span>${readinessHtml(pr)}</span></div>
        ${pr.comments ? `<div class="ws-checks-row"><span class="ws-checks-label">Comments</span><span>${Number(pr.comments)}</span></div>` : ''}
      </div>`
    : '<p class="ws-checks-note">No pull request yet. Review the changes, then create one — Frame pushes the branch and opens it on GitHub.</p>';
  root.innerHTML = `
    <div class="ws-checks-card">
      ${head}
      ${prBlock}
      <div class="ws-checks-row"><span class="ws-checks-label">Branch</span><span>${gitLineHtml(s, ws)}</span></div>
      ${actionsHtml(ws)}
    </div>`;
}

function onClick(e) {
  const cmd = e.target.closest('[data-command]');
  if (cmd) {
    require('./commandRegistry').runById(cmd.dataset.command);
    return;
  }
  const btn = e.target.closest('[data-menu]');
  if (!btn || btn.disabled) return;
  const ws = selected();
  if (ws) workspacePr.runAction(btn.dataset.menu, ws);
}

module.exports = { mount, isMounted, notifyDetached, render };
