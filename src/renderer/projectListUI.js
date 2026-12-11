/**
 * Project List UI Module — headless controller (project-dropdown spec).
 *
 * The visible project list is gone (the sidebar list → far-left rail →
 * retired); selection lives in the current-project switcher at the top of
 * the sidebar (wired in index.js). This module keeps everything that isn't
 * a row: the registered projects array, selection flow, first-boot
 * auto-select, next/prev switching, add/remove, the per-project agent
 * status store the switcher menu reads, and the project nav block under
 * the Projects tab.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');

let activeProjectPath = null;
let onProjectSelectCallback = null;
let projects = []; // Store projects list for navigation
// On first launch, open the first project automatically. One-shot so later
// registry updates never yank the user to another project.
let didInitialAutoSelect = false;
// projectPath -> { approval, input } counts, from projectStatusBadges.
let agentStatusMap = new Map();
// Set by index.js's switcher so focus()/renders can drive the dropdown.
let switcherHooks = { open: null, refresh: null };

/**
 * Initialize. The old list container id is accepted and ignored so callers
 * didn't have to change.
 */
function init(_containerId, onSelectCallback) {
  onProjectSelectCallback = onSelectCallback;
  setupIPC();
}

/** index.js's switcher registers itself here. */
function setSwitcherHooks(hooks) {
  switcherHooks = { ...switcherHooks, ...hooks };
}

/**
 * Load projects from the registry
 */
function loadProjects() {
  ipcRenderer.send(IPC.LOAD_PROJECT_REGISTRY);
}

/**
 * Registry data arrived — refresh state (no rows to render anymore).
 */
function renderProjects(projectsList) {
  projects = [...(projectsList || [])];

  // First launch with nothing selected yet: open a project so the app
  // doesn't start on an empty context. Skipped if a project is already
  // active, and only ever runs once.
  if (!didInitialAutoSelect && !activeProjectPath && projects.length > 0) {
    didInitialAutoSelect = true;
    selectLaunchProject();
  }

  placeProjectNav();
  if (switcherHooks.refresh) switcherHooks.refresh();
}

/**
 * Open the launch project: the one the user left, when it had AI sessions
 * running that Frame will resume (restore-ai-sessions-on-relaunch);
 * otherwise the default project, the front of the list.
 */
async function selectLaunchProject() {
  let last = null;
  try {
    last = await ipcRenderer.invoke(IPC.SESSION_RESTORE_GET_LAST_PROJECT);
  } catch (_) { /* no restore store — open the default */ }
  // Something may have selected a project while main answered.
  if (activeProjectPath) return;
  const target = projects.find(p => p.path === last) || projects[0];
  if (target) selectProject(target.path);
}

/**
 * Is this the default project?
 *
 * There is no stored "default" flag: launch opens `projects[0]` unless the
 * project left last has AI sessions to resume — so the front of the list
 * *is* the default, always.
 */
function isDefaultProject(projectPath) {
  return projects.length > 0 && !!projectPath && projects[0].path === projectPath;
}

/**
 * Make a project the one Frame opens on launch, by moving it to the front.
 *
 * Two things this has to know. The reorder channel keeps every path it is not
 * told about in its existing relative order, so the whole message could be one
 * path — the full list is sent anyway, because a partial order is harder to
 * read in a log than a complete one. And main deliberately sends no
 * PROJECT_REGISTRY_UPDATED echo for a reorder (it was built for drag, where
 * re-rendering mid-gesture fights the user), so the local order is updated
 * here or the switcher keeps showing the old one until a reload.
 *
 * @returns {boolean} false when it was already first, or is not in the list.
 */
function setDefaultProject(projectPath) {
  const index = projects.findIndex(p => p.path === projectPath);
  if (index <= 0) return false;
  const [moved] = projects.splice(index, 1);
  projects.unshift(moved);
  ipcRenderer.send(IPC.REORDER_REGISTRY_PROJECTS, projects.map(p => p.path));
  if (switcherHooks.refresh) switcherHooks.refresh();
  return true;
}

/**
 * Confirmation + removal (also offered as the × in the switcher menu).
 */
function confirmRemoveProject(projectPath, projectName) {
  // Workspaces stay on disk, holding their branches; say where before removal.
  // Their records are kept and come back if the project is added again (L6).
  const record = projects.find(p => p.path === projectPath);
  const folders = ((record && record.workspaces) || []).filter(w => w && !w.archivedAt && w.path).map(w => w.path);
  const workspaceNote = folders.length
    ? `\n\nIts ${folders.length} workspace folder${folders.length === 1 ? ' stays' : 's stay'} on disk (Frame keeps track and lists ${folders.length === 1 ? 'it' : 'them'} again if you add the project back):\n${folders.slice(0, 8).map(f => `  ${f}`).join('\n')}${folders.length > 8 ? `\n  …and ${folders.length - 8} more` : ''}`
    : '';
  const confirmed = window.confirm(
    `Remove "${projectName}" from the project list?\n\nThis will only remove it from Frame's list. The project files will not be deleted.${workspaceNote}`
  );

  if (confirmed) {
    // If removing the active project, select another one
    if (projectPath === activeProjectPath) {
      const otherProject = projects.find(p => p.path !== projectPath);
      if (otherProject) {
        selectProject(otherProject.path);
      } else {
        activeProjectPath = null;
        if (onProjectSelectCallback) {
          onProjectSelectCallback(null);
        }
      }
    }
    removeProject(projectPath);
  }
}

/**
 * Select a project
 * Terminal session switching is handled by state.js via multiTerminalUI
 */
function selectProject(projectPath) {
  setActiveProject(projectPath);

  if (onProjectSelectCallback) {
    onProjectSelectCallback(projectPath);
  }
}

/**
 * Set active project (visual state lives in the switcher + project nav)
 */
function setActiveProject(projectPath) {
  activeProjectPath = projectPath;
  placeProjectNav();
  if (switcherHooks.refresh) switcherHooks.refresh();
}

function getActiveProject() {
  return activeProjectPath;
}

/**
 * Add project to the registry
 */
function addProject(projectPath, projectName) {
  // Main reads the Frame status from disk itself.
  ipcRenderer.send(IPC.ADD_PROJECT_TO_REGISTRY, {
    projectPath,
    name: projectName
  });
}

/**
 * Remove project from the registry
 */
function removeProject(projectPath) {
  // Drop the saved terminal session too — removed projects otherwise leave
  // a localStorage record behind forever. Lazy require avoids a load cycle.
  try {
    const ui = require('./terminal').getMultiTerminalUI();
    const manager = ui && ui.getManager && ui.getManager();
    if (manager) manager.clearProjectSession(projectPath);
  } catch (err) {
    console.error('Failed to clear terminal session for removed project:', err);
  }
  ipcRenderer.send(IPC.REMOVE_PROJECT_FROM_REGISTRY, projectPath);
}

/**
 * Setup IPC listeners
 */
function setupIPC() {
  ipcRenderer.on(IPC.PROJECT_REGISTRY_DATA, (event, projects) => {
    renderProjects(projects);
  });

  ipcRenderer.on(IPC.PROJECT_REGISTRY_UPDATED, (event, projects) => {
    renderProjects(projects);
  });

  // Project-nav counts: same pushes the panels/lane rail consume. Both are
  // scoped to the current project by the senders, which is exactly the nav's
  // scope (it only exists under the selected project).
  ipcRenderer.on(IPC.SPEC_DATA, (event, { specs }) => {
    // Active specs only — same semantics as the lane rail's count
    navSpecsCount = (specs || []).filter(s => s.phase !== 'done').length;
    refreshProjectNav();
  });
  ipcRenderer.on(IPC.TASKS_DATA, (event, { tasks }) => {
    const list = (tasks && Array.isArray(tasks.tasks)) ? tasks.tasks : [];
    navTasksCount = list.filter(t => t.status !== 'completed').length;
    refreshProjectNav();
  });

  // Running-agent indicator on the Terminals row tracks live lane status
  require('./laneStatus').onChange(() => refreshProjectNav());
  // Queue row count: items not done, from the queue's own pushes.
  const queueView = require('./queueView');
  queueView.init();
  queueView.onChange(() => {
    navQueueCount = queueView.count();
    navQueueReview = queueView.reviewCount();
    refreshProjectNav();
  });
}

/**
 * Per-project agent status counts (from projectStatusBadges). Stored for the
 * switcher menu's attention dots.
 */
function applyAgentStatuses(map) {
  agentStatusMap = map || new Map();
  if (switcherHooks.refresh) switcherHooks.refresh();
}

/** { approval, input } counts for one project, or undefined. */
function getAgentStatus(projectPath) {
  return agentStatusMap.get(projectPath);
}

/**
 * Select next project in list
 */
function selectNextProject() {
  if (projects.length === 0) return;

  const currentIndex = projects.findIndex(p => p.path === activeProjectPath);
  const nextIndex = currentIndex < projects.length - 1 ? currentIndex + 1 : 0;
  selectProject(projects[nextIndex].path);
}

/**
 * Select previous project in list
 */
function selectPrevProject() {
  if (projects.length === 0) return;

  const currentIndex = projects.findIndex(p => p.path === activeProjectPath);
  const prevIndex = currentIndex > 0 ? currentIndex - 1 : projects.length - 1;
  selectProject(projects[prevIndex].path);
}

/**
 * "Focus Project List" now means: open the switcher dropdown.
 */
function focus() {
  if (switcherHooks.open) switcherHooks.open();
}

/** No list rows to blur anymore — kept for callers. */
function blur() {}

/**
 * Snapshot of the registered projects (switcher menu, file panels). Copy so
 * callers can't mutate internal state.
 */
function getProjects() {
  return [...projects];
}

// ─── Project rows (sidebar-redesign-agent-desk) ─────────────
// What belongs to the whole project, under the switcher: the Queue row, then
// Specs · Tasks · Sessions · GitHub as tiles. Needs you and the Chief sit
// above them in their own slots (needsYou.js, chiefLane.js). The Work /
// Context groups this replaced (sidebar-nav-groups) are gone; their
// Terminals row came back as the first row, and Project settings is a
// visible row under the tiles (user review). Counts ride the existing data
// pushes.
//
// `open` receives the multiTerminalUI instance. `surfaces` are the
// getActiveSurface() values that light the row.

let projectNavEl = null;
let navSpecsCount = 0;
let navTasksCount = 0;
let navQueueCount = 0;
let navQueueReview = 0; // items waiting in review (queue-review-and-pr)

const ICONS = {
  terminals: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 17 6-6-6-6"/><path d="M12 19h8"/></svg>',
  queue: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18"/><path d="M3 12h18"/><path d="M3 19h10"/></svg>',
  briefs: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z"/></svg>',
  specs: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>',
  tasks: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="m9 12 2 2 4-4"/></svg>',
  sessions: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>',
  settings: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>',
  github: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M6 9v12"/></svg>'
};

// Terminals: the selected workspace's terminals, with how many are open and
// how many agents run in them — the row the old Work group had, back at the
// user's request (sidebar-redesign-agent-desk review).
const TERMINALS_ROW = {
  view: 'terminals',
  label: 'Terminals',
  open: ui => ui.showTerminals(),
  surfaces: ['terminals']
};

const QUEUE_ROW = {
  view: 'queue',
  label: 'Queue',
  open: ui => ui.showQueue(),
  surfaces: ['queue']
};

// Frame Cloud briefs, read-only (frame-cloud-briefs-read-only spec). The row
// exists only while the open folder is connected to a cloud project: no
// count, no teaser, no Connect hint. Its key is `cloud-briefs`, not `briefs`
// — local briefs (brief-capture-and-shaping) own that one.
const BRIEFS_ROW = {
  view: 'cloud-briefs',
  label: 'Briefs',
  open: ui => ui.showPanel('cloudBriefs'),
  // The Shape and Discuss screens are pages of Briefs: the row stays lit on them (shape-chat-screen D1).
  surfaces: ['panel:cloudBriefs', 'panel:cloudShape', 'panel:cloudDiscuss'],
  available: () => require('./cloudBriefsPanel').isAvailable()
};

const PROJECT_TILES = [
  { view: 'specs', label: 'Specs', count: true, open: ui => ui.showSpecs(), surfaces: ['specs', 'section:spec'] },
  { view: 'tasks', label: 'Tasks', count: true, open: ui => ui.showTasksBoard(), surfaces: ['tasks', 'section:task'] },
  { view: 'sessions', label: 'Sessions', open: ui => ui.showPanel('sessions'), surfaces: ['panel:sessions'] },
  { view: 'github', label: 'GitHub', open: ui => ui.showHostedView('github'), surfaces: ['github'] }
];

// Project settings: a visible row under the tiles. It opens a modal, which
// is never the active surface, so it never lights. Its id is the anchor the
// spec-driven hint points at.
const SETTINGS_ROW = {
  view: 'project-settings',
  label: 'Project settings',
  open: () => require('./commandRegistry').runById('settings.openProject'),
  surfaces: []
};

/** Every row and tile, flat. */
const PROJECT_NAV_ITEMS = [TERMINALS_ROW, QUEUE_ROW, BRIEFS_ROW, ...PROJECT_TILES, SETTINGS_ROW];

function buildProjectNav() {
  const nav = document.createElement('div');
  nav.className = 'project-nav desk-project-nav';
  nav.innerHTML = `
    <div class="desk-row project-nav-item desk-queue-row" data-view="terminals" tabindex="0" role="button" title="The selected workspace's terminals">
      <span class="desk-row-icon">${ICONS.terminals}</span>
      <span class="desk-row-label">Terminals</span>
      <span class="desk-row-note project-nav-agents" style="display:none"></span>
      <span class="desk-badge project-nav-count" data-count="terminals"></span>
    </div>
    <div class="desk-row project-nav-item desk-queue-row" data-view="queue" tabindex="0" role="button" title="Tasks and specs waiting for the Chief — drop a task tile or spec card here to queue it">
      <span class="desk-row-icon">${ICONS.queue}</span>
      <span class="desk-row-label">Queue</span>
      <span class="desk-row-note project-nav-review" style="display:none"></span>
      <span class="desk-badge project-nav-count" data-count="queue"></span>
    </div>
    <div class="desk-row project-nav-item desk-queue-row" data-view="cloud-briefs" tabindex="0" role="button" title="This project's Frame Cloud briefs" hidden style="display:none">
      <span class="desk-row-icon">${ICONS.briefs}</span>
      <span class="desk-row-label">Briefs</span>
    </div>
    <div class="desk-proj-tiles">
      ${PROJECT_TILES.map(t => `
        <button type="button" class="desk-proj-tile project-nav-item" data-view="${t.view}" tabindex="0">
          ${ICONS[t.view]}
          <span class="desk-tile-label">${t.label}</span>
          ${t.count ? `<span class="desk-tile-count project-nav-count" data-count="${t.view}"></span>` : ''}
        </button>`).join('')}
    </div>
    <div id="project-settings-btn" class="desk-row project-nav-item desk-queue-row desk-settings-row" data-view="project-settings" tabindex="0" role="button">
      <span class="desk-row-icon">${ICONS.settings}</span>
      <span class="desk-row-label">Project settings</span>
    </div>`;

  // The Queue row takes dragged task tiles and spec cards (work-queue spec).
  require('./queueView').acceptDrops(nav.querySelector('[data-view="queue"]'));

  PROJECT_NAV_ITEMS.forEach((item) => {
    const el = nav.querySelector(`[data-view="${item.view}"]`);
    el.addEventListener('click', () => {
      try {
        item.open(require('./terminal').getMultiTerminalUI());
      } catch (err) {
        console.error(`Failed to open ${item.view} view:`, err);
      }
    });
    if (el.tagName !== 'BUTTON') {
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
      });
    }
  });

  return nav;
}

/**
 * A project row or tile for the guided tour to point at (specs, tasks,
 * queue, sessions, github). There are no folded groups any more, so this
 * only finds it. Returns the element, or null when there is no project nav.
 */
function revealNavItem(view) {
  if (!projectNavEl || !projectNavEl.isConnected) return null;
  return projectNavEl.querySelector(`.project-nav-item[data-view="${view}"]`);
}

function placeProjectNav() {
  const panel = document.getElementById('project-panel');
  if (!panel) return;
  if (!activeProjectPath) {
    if (projectNavEl) projectNavEl.remove();
    return;
  }
  if (!projectNavEl) projectNavEl = buildProjectNav();
  if (projectNavEl.parentNode !== panel) panel.appendChild(projectNavEl);
  refreshProjectNav();
}

function refreshProjectNav() {
  if (!projectNavEl || !projectNavEl.isConnected) return;
  let surface = '';
  let termCount = 0;
  let agents = 0;
  let waiting = { approval: 0, input: 0 };
  try {
    const ui = require('./terminal').getMultiTerminalUI();
    if (ui) surface = ui.getActiveSurface ? ui.getActiveSurface() : ui.getManager().viewMode;
    const manager = ui && ui.getManager && ui.getManager();
    if (manager) {
      const laneStatus = require('./laneStatus');
      // The selected workspace's terminals — what the Terminals view shows.
      const terminals = manager.getTerminalStates();
      termCount = terminals.length;
      agents = terminals.filter(t => laneStatus.getStatus(t.id).agentName).length;
      waiting = require('./projectStatusBadges').computeCounts(terminals).get(activeProjectPath) || waiting;
    }
  } catch (_) { /* terminal UI not initialized yet */ }

  // Agents running, marked when one waits on you (the shared vocabulary).
  const agentsEl = projectNavEl.querySelector('.project-nav-agents');
  if (agentsEl) {
    const laneStatus = require('./laneStatus');
    const attention = waiting.approval ? 'agent-approval' : waiting.input ? 'agent-input' : null;
    const mark = attention ? laneStatus.attentionMark(attention) : '';
    agentsEl.style.display = agents > 0 ? '' : 'none';
    agentsEl.className = `desk-row-note project-nav-agents${attention ? ` ${attention}` : ''}`;
    agentsEl.textContent = `◆ ${agents}${mark ? ` ${mark}` : ''}`;
    agentsEl.title = [
      `${agents} agent${agents === 1 ? '' : 's'} running`,
      waiting.approval ? `${waiting.approval} needs approval` : null,
      waiting.input ? `${waiting.input} awaiting input` : null
    ].filter(Boolean).join(' · ');
  }

  PROJECT_NAV_ITEMS.forEach((item) => {
    const row = projectNavEl.querySelector(`[data-view="${item.view}"]`);
    row.classList.toggle('on', item.surfaces.includes(surface));
    // A row with `available` exists only while it answers true; one whose
    // module is not ready yet stays hidden. The inline display wins over the
    // row's own `display: flex`, which a bare [hidden] would not.
    if (item.available) {
      let available = false;
      try { available = Boolean(item.available()); } catch (_) { /* not ready */ }
      row.hidden = !available;
      row.style.display = available ? '' : 'none';
    }
  });

  const setCount = (view, n) => {
    const el = projectNavEl.querySelector(`[data-count="${view}"]`);
    if (!el) return;
    el.textContent = n ? String(n) : '';
    el.hidden = !n;
  };
  setCount('terminals', termCount);
  setCount('specs', navSpecsCount);
  setCount('tasks', navTasksCount);
  setCount('queue', navQueueCount);
  const reviewEl = projectNavEl.querySelector('.project-nav-review');
  if (reviewEl) {
    reviewEl.style.display = navQueueReview ? '' : 'none';
    reviewEl.textContent = `${navQueueReview} to review`;
    reviewEl.title = `${navQueueReview} item${navQueueReview === 1 ? '' : 's'} finished and waiting for your review`;
  }
}

/**
 * Called by multiTerminalUI on every manager state change so the active
 * highlight tracks the center without polling.
 */
function updateProjectNav() {
  if (!projectNavEl || !projectNavEl.isConnected) {
    placeProjectNav();
    return;
  }
  refreshProjectNav();
}

module.exports = {
  init,
  setSwitcherHooks,
  loadProjects,
  renderProjects,
  selectProject,
  setActiveProject,
  getActiveProject,
  getProjects,
  isDefaultProject,
  setDefaultProject,
  getAgentStatus,
  addProject,
  removeProject,
  confirmRemoveProject,
  selectNextProject,
  selectPrevProject,
  focus,
  blur,
  applyAgentStatuses,
  updateProjectNav,
  revealNavItem
};
