/**
 * Machines bar — where workspaces run (sidebar-redesign-agent-desk T10).
 *
 * Under the desk: this Mac, then every saved Frame Server as a chip with a
 * dot and, while it is not connected, its state in words ("Reconnecting…",
 * "Not connected"), so a server going down says so where you look instead
 * of only in a toast. A server chip opens its menu: Connect… or Disconnect,
 * Settings and updates… (the Servers dialog on that server), and — when the
 * workspace you are in runs there — Send files to it, the action that used
 * to hide in the row's ⋯ menu. "+ Add server" ends the bar; it replaced the
 * rail's server button and the workspace list's "Add server…" row.
 *
 * The servers and their states are serverConnect's; sending is
 * sendFilesModal's. This file only draws and routes.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const state = require('./state');
const notify = require('./notify');
const { escapeHtml } = require('./htmlUtils');

let root = null;
let menuEl = null;
let menuKey = null;
let renderScheduled = false;

const SERVER = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/></svg>';
const LAPTOP = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/></svg>';

function serverConnect() {
  return require('./serverConnect');
}

/** 'up' | 'busy' | 'setup' | 'off' — the same phases the desk uses for its machine groups. */
function phaseOf(srv) {
  const st = (srv.status && srv.status.state) || 'off';
  if (st === 'connected') return 'up';
  if (st === 'connecting' || st === 'reconnecting' || st === 'installing') return 'busy';
  if (st === 'needs-install' || st === 'needs-update') return 'setup';
  return 'off';
}

function words(srv) {
  const st = (srv.status && srv.status.state) || 'off';
  return serverConnect().LABELS[st] || st;
}

/** The selected workspace's record when it runs on `key`'s server, else null. */
function selectedOn(key) {
  const sel = state.getWorkspace();
  if (!sel || sel.id === state.MAIN_WORKSPACE_ID) return null;
  try {
    const rec = require('./workspaceSection').getWorkspaces().find((w) => w.id === sel.id);
    return rec && rec.location === 'server' && rec.serverKey === key ? rec : null;
  } catch (_) {
    return null;
  }
}

function render() {
  if (!root) return;
  if (!state.getProjectPath()) {
    root.hidden = true;
    root.innerHTML = '';
    return;
  }
  root.hidden = false;
  const servers = serverConnect().getServers();
  const chips = servers.map((srv) => {
    const phase = phaseOf(srv);
    const label = words(srv);
    return `<button type="button" class="machine-chip ${phase}" data-key="${escapeHtml(srv.key)}" tabindex="-1" aria-haspopup="menu" aria-expanded="${menuKey === srv.key}" title="${escapeHtml(srv.host)} · ${escapeHtml(label)}">
        <span class="machine-dot" aria-hidden="true"></span>${SERVER}<span class="machine-name">${escapeHtml(srv.host)}</span>${phase === 'up' ? '' : `<span class="machine-state">${escapeHtml(label)}</span>`}
      </button>`;
  }).join('');
  root.innerHTML = `
    <div class="machines-head"><span class="desk-head-label">Machines</span></div>
    <div class="machines-chips">
      <span class="machine-chip local up" title="Workspaces here run on this Mac"><span class="machine-dot" aria-hidden="true"></span>${LAPTOP}<span class="machine-name">This Mac</span></span>
      ${chips}
      <button type="button" class="machine-chip machine-add" data-act="add" tabindex="-1" title="Add a server (⌘⌥N)">+ ${servers.length ? 'Add' : 'Add a server'}</button>
    </div>`;
}

function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(() => {
    renderScheduled = false;
    render();
  });
}

// ─── A server's menu ───────────────────────────────────────

function hideMenu() {
  if (!menuEl) return;
  menuEl.classList.remove('visible');
  if (menuKey !== null) {
    menuKey = null;
    scheduleRender();
  }
}

function showMenu(key, anchor) {
  const srv = serverConnect().getServer(key);
  if (!srv || !menuEl) return;
  menuKey = key;
  const up = phaseOf(srv) === 'up';
  const ws = up ? selectedOn(key) : null;
  const items = [
    ws ? `<button type="button" class="context-menu-item" data-menu="send-files">Send files to ${escapeHtml(ws.name)}…</button>` : '',
    up
      ? '<button type="button" class="context-menu-item" data-menu="disconnect">Disconnect</button>'
      : '<button type="button" class="context-menu-item" data-menu="connect">Connect…</button>',
    '<button type="button" class="context-menu-item" data-menu="settings">Settings and updates…</button>'
  ].filter(Boolean);
  menuEl.innerHTML = `
    <div class="machines-menu-head">${escapeHtml(srv.host)} · ${escapeHtml(words(srv))}</div>
    ${items.join('')}`;
  menuEl.classList.add('visible');
  const rect = anchor.getBoundingClientRect();
  const w = menuEl.offsetWidth || 220;
  const h = menuEl.offsetHeight || 120;
  menuEl.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - w - 4))}px`;
  menuEl.style.top = `${Math.max(4, rect.top - h - 4)}px`;
  scheduleRender();
}

/**
 * Disconnect one server. serverConnect's exported `disconnect` drops every
 * server (File ▸ Disconnect from Server), so this sends the per-server form
 * of the same channel, as the Servers dialog's own Disconnect does.
 */
async function disconnectOne(key) {
  const srv = serverConnect().getServer(key);
  if (!srv) return;
  await ipcRenderer.invoke(IPC.SERVER_DISCONNECT, { key });
  notify.info(`Disconnected from ${srv.host}`);
}

async function sendFiles(key) {
  const ws = selectedOn(key);
  const projectPath = state.getProjectPath();
  if (!ws || !projectPath) return;
  const modal = require('./sendFilesModal');
  const picked = await modal.open({ projectPath, workspace: ws, context: 'resend' });
  if (picked && picked.sent) notify.info(modal.summary(picked.sent));
}

function onMenuClick(e) {
  const item = e.target.closest('[data-menu]');
  if (!item || !menuKey) return;
  const key = menuKey;
  hideMenu();
  const act = item.dataset.menu;
  if (act === 'send-files') sendFiles(key);
  else if (act === 'disconnect') disconnectOne(key);
  else serverConnect().open({ key });
}

function onClick(e) {
  if (e.target.closest('[data-act="add"]')) {
    require('./commandRegistry').runById('server.add');
    return;
  }
  const chip = e.target.closest('.machine-chip[data-key]');
  if (!chip) return;
  e.stopPropagation();
  if (menuKey === chip.dataset.key) hideMenu();
  else showMenu(chip.dataset.key, chip);
}

function init() {
  root = document.getElementById('machines-bar');
  if (!root) {
    console.error('machinesBar: #machines-bar not found — the machines will not show');
    return;
  }
  menuEl = document.createElement('div');
  menuEl.className = 'context-menu machines-menu';
  menuEl.setAttribute('role', 'menu');
  document.body.appendChild(menuEl);
  menuEl.addEventListener('click', onMenuClick);
  root.addEventListener('click', onClick);
  document.addEventListener('mousedown', (e) => {
    if (menuEl.classList.contains('visible') && !menuEl.contains(e.target) && !root.contains(e.target)) hideMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menuEl.classList.contains('visible')) hideMenu();
  }, true);
  serverConnect().onServersChange(() => scheduleRender());
  state.onProjectChange(() => scheduleRender());
  state.onWorkspaceChange(() => scheduleRender());
  render();
}

module.exports = { init, render };
