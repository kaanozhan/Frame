/**
 * Tasks Panel Module
 * UI for displaying and managing project tasks
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const state = require('./state');
const { escapeHtml } = require('./htmlUtils');
const notify = require('./notify');
const runPrompt = require('./tasks/runPrompt');
const { runTarget } = require('../shared/serverTasks');

let isVisible = false;
let currentFilter = 'all'; // all, pending, inProgress, completed
let tasksData = null;
let macTasksPath = null; // the Mac's tasks.json, absolute (TASKS_DATA)
let claudeCodeRunning = false; // Track if Claude Code was started

// DOM Elements
let panelElement = null;
let contentElement = null;
let filterButtons = null;

/**
 * Initialize tasks panel
 */
function init() {
  panelElement = document.getElementById('tasks-panel');
  contentElement = document.getElementById('tasks-content');

  if (!panelElement) {
    console.error('Tasks panel element not found');
    return;
  }

  setupEventListeners();
  setupIPCListeners();
}

/**
 * Setup event listeners
 */
function setupEventListeners() {
  // Close button
  const closeBtn = document.getElementById('tasks-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', hide);
  }

  // Collapse button
  const collapseBtn = document.getElementById('tasks-collapse-btn');
  if (collapseBtn) {
    collapseBtn.addEventListener('click', hide);
  }

  // Add task button — opens the modal in place. The modal's transparent
  // blurred backdrop makes whatever is behind (terminal / dashboard / etc.)
  // serve as the visible context.
  const addBtn = document.getElementById('tasks-add-btn');
  if (addBtn) {
    addBtn.addEventListener('click', showAddTaskModal);
  }

  // Show Dashboard button — opens the full-page Tasks screen. Lazy-required to
  // sidestep the circular dependency between tasksPanel and tasksDashboard.
  const dashboardBtn = document.getElementById('tasks-dashboard-btn');
  if (dashboardBtn) {
    dashboardBtn.addEventListener('click', () => {
      require('./tasksDashboard').show();
    });
  }

  // Filter buttons
  document.querySelectorAll('.tasks-filter-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const filter = e.target.dataset.filter;
      setFilter(filter);
    });
  });
}

/**
 * Setup IPC listeners
 */
function setupIPCListeners() {
  ipcRenderer.on(IPC.TASKS_DATA, (event, { projectPath, tasks, tasksPath }) => {
    // The Mac's tasks.json, absolute: Play names it for a Mac task (server-tasks B4).
    if (tasksPath) macTasksPath = tasksPath;
    if (tasks) {
      tasksData = tasks;
      render();
    }
  });

  ipcRenderer.on(IPC.TASK_UPDATED, (event, { action, task, success, error }) => {
    // On success the fresh tasks data is sent separately (TASKS_DATA) —
    // only failures need surfacing here, or a failed write to tasks.json
    // looks identical to success. A server task's refusal carries its
    // reason (server-tasks), e.g. its host is offline.
    if (!success) {
      const what = { add: 'add task', create: 'create task', update: 'update task', delete: 'delete task' }[action] || 'save task change';
      notify.error(error ? `Failed to ${what} — ${error}` : `Failed to ${what} — tasks.json was not updated`);
    }
  });

  ipcRenderer.on(IPC.TOGGLE_TASKS_PANEL, () => {
    toggle();
  });
}

/**
 * Load tasks for current project
 */
function loadTasks() {
  const projectPath = state.getProjectPath();
  if (projectPath) {
    ipcRenderer.send(IPC.LOAD_TASKS, projectPath);
  }
}

/**
 * Show tasks panel. If there's no active project, surface an info modal
 * instead of opening an empty panel — there's nothing to show without one.
 */
function show() {
  if (!panelElement) return;
  if (!state.getProjectPath()) {
    require('./taskInfoModal').open({
      title: 'No project selected',
      message: 'Select a project from the sidebar to see and manage its tasks.'
    });
    return;
  }
  panelElement.classList.add('visible');
  isVisible = true;
  loadTasks();
}

/**
 * Hide tasks panel
 */
function hide() {
  if (panelElement) {
    panelElement.classList.remove('visible');
    isVisible = false;
  }
}

/**
 * Toggle tasks panel visibility
 */
function toggle() {
  if (isVisible) {
    hide();
  } else {
    show();
  }
}

/**
 * Set filter
 */
function setFilter(filter) {
  currentFilter = filter;

  // Update active button
  document.querySelectorAll('.tasks-filter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });

  render();
}

/**
 * Get filtered tasks
 */
function getFilteredTasks(filter = currentFilter) {
  if (!tasksData || !tasksData.tasks) return [];

  const allTasks = Array.isArray(tasksData.tasks)
    ? tasksData.tasks
    : [
        ...(tasksData.tasks.pending || []).map(t => ({ ...t, status: 'pending' })),
        ...(tasksData.tasks.inProgress || []).map(t => ({ ...t, status: 'in_progress' })),
        ...(tasksData.tasks.completed || []).map(t => ({ ...t, status: 'completed' }))
      ];

  if (filter === 'all') return allTasks;

  const statusMap = {
    pending: 'pending',
    inProgress: 'in_progress',
    completed: 'completed'
  };

  return allTasks.filter(t => t.status === statusMap[filter]);
}

/**
 * Render tasks list
 */
function render() {
  if (!contentElement) return;

  const tasks = getFilteredTasks();

  if (tasks.length === 0) {
    const filtered = getFilteredTasks('all').length > 0;
    contentElement.innerHTML = `
      <div class="tasks-empty">
        <div class="tasks-empty-icon">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M9 11l3 3L22 4"/>
            <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
          </svg>
        </div>
        <p>${filtered ? 'No tasks match the active filter.' : 'No tasks yet'}</p>
        <span>${filtered ? 'Choose All to see every task.' : 'Tasks are the small units of work Frame tracks between sessions.'}</span>
      </div>
    `;
    if (!filtered) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-primary';
      button.textContent = '+ New Task';
      button.addEventListener('click', showAddTaskModal);
      contentElement.querySelector('.tasks-empty').appendChild(button);
    }
    return;
  }

  contentElement.innerHTML = tasks.map(task => renderTaskItem(task)).join('');

  // Add event listeners to task items
  contentElement.querySelectorAll('.task-item').forEach(item => {
    const taskId = item.dataset.taskId;

    // Action buttons
    item.querySelectorAll('.task-action-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        handleTaskAction(taskId, action);
      });
    });

    // Edit on click (on task content only)
    item.querySelector('.task-content')?.addEventListener('click', () => {
      showEditTaskModal(taskId);
    });
  });
}

/**
 * Render single task item
 */
function renderTaskItem(task) {
  const priorityClass = `priority-${task.priority || 'medium'}`;
  const statusClass = `status-${task.status.replace('_', '-')}`;
  const isCompleted = task.status === 'completed';
  const isInProgress = task.status === 'in_progress';
  const isPending = task.status === 'pending';

  const priorityLabel = {
    high: 'High',
    medium: 'Med',
    low: 'Low'
  }[task.priority] || 'Med';

  // Status indicator icon
  const statusIcon = isCompleted
    ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>`
    : isInProgress
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`
      : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/></svg>`;

  // Action buttons based on status
  let actionButtons = '';
  if (isPending) {
    actionButtons = `
      <button class="task-action-btn task-start" data-action="start" title="Start working">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
      </button>
      <button class="task-action-btn task-complete" data-action="complete" title="Mark complete">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
    `;
  } else if (isInProgress) {
    actionButtons = `
      <button class="task-action-btn task-complete" data-action="complete" title="Mark complete">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      <button class="task-action-btn task-pause" data-action="pause" title="Pause">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
      </button>
    `;
  } else {
    actionButtons = `
      <button class="task-action-btn task-reopen" data-action="reopen" title="Reopen task">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
      </button>
    `;
  }

  return `
    <div class="task-item ${statusClass}" data-task-id="${task.id}">
      <div class="task-status-indicator" title="${task.status.replace('_', ' ')}">
        ${statusIcon}
      </div>
      <div class="task-content">
        <div class="task-title ${isCompleted ? 'completed' : ''}">${escapeHtml(task.title)}</div>
        ${task.description ? `<div class="task-description">${escapeHtml(task.description)}</div>` : ''}
        <div class="task-meta">
          <span class="task-priority ${priorityClass}">${priorityLabel}</span>
          ${task.category ? `<span class="task-category">${task.category}</span>` : ''}
          ${renderSourceChip(task.source)}
          <span class="task-date">${formatDate(task.createdAt)}</span>
        </div>
      </div>
      <div class="task-actions">
        ${actionButtons}
        <button class="task-action-btn task-delete" data-action="delete" title="Delete task">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
    </div>
  `;
}

/**
 * Handle task action buttons
 */
function handleTaskAction(taskId, action) {
  const projectPath = state.getProjectPath();
  if (!projectPath) return;

  const task = getFilteredTasks().find(t => t.id === taskId);
  if (!task) return;

  let newStatus = null;
  let toastMessage = '';

  switch (action) {
    case 'start':
      openRunFlow(task);
      return;
    case 'complete':
      newStatus = 'completed';
      toastMessage = 'Task completed';
      break;
    case 'pause':
      newStatus = 'pending';
      toastMessage = 'Task paused';
      break;
    case 'reopen':
      newStatus = 'pending';
      toastMessage = 'Task reopened';
      break;
    case 'delete':
      deleteTask(taskId);
      return;
    default:
      return;
  }

  if (newStatus) {
    ipcRenderer.send(IPC.UPDATE_TASK, {
      projectPath,
      taskId,
      updates: { status: newStatus }
    });
    if (action === 'complete') notify.success(toastMessage);
    else notify.info(toastMessage);
  }
}

/**
 * Open the run-config modal for a task and dispatch it on confirm.
 * Status flips and the "sent" toast shows only after the user confirms
 * AND the dispatch actually succeeds (CLI installed, agent ready).
 * Shared entry point — the task detail viewport (taskSection) calls this
 * too, so every surface runs tasks through the same modal + dispatch.
 */
function openRunFlow(task) {
  const projectPath = state.getProjectPath();
  if (!projectPath || !task) return;
  // Where it runs (server-tasks): where its tasks.json lives — see
  // shared/serverTasks.runTarget. The dialog shows why and, for a server
  // task run from elsewhere, offers that server's workspaces. This replaces
  // the #226 guard that refused Run in a server workspace "until tasks get a
  // home on the server": a Mac task now runs in a Mac checkout, and a server
  // task runs on its server with its own tasks.json, so either can finish.
  const { selected, serverWorkspaces } = workspaceContext();
  const target = runTarget(task, selected, serverWorkspaces);
  // Lazy-required to avoid load-order coupling with the renderer wiring.
  require('./taskRunModal').open(task, {
    target,
    selected,
    onRun: async (opts) => {
      if (!(await selectRunWorkspace(opts.workspaceId))) return;
      const ok = await runTaskWithOptions(task, opts);
      if (!ok) return;
      ipcRenderer.send(IPC.UPDATE_TASK, {
        projectPath,
        taskId: task.id,
        updates: { status: 'in_progress' }
      });
      notify.info('Task sent');
    },
    // Play's second answer (work-queue): queue it for the Chief instead.
    onQueue: () => require('./queueView').addSource(require('./queueView').sourceForTask(task))
  });
}

/** The selected workspace's record (null for the main checkout) and the project's server workspaces. */
function workspaceContext() {
  let records = [];
  try { records = require('./workspaceSection').getWorkspaces() || []; } catch (_) { records = []; }
  const sel = state.getWorkspace();
  const selected = sel && sel.id !== state.MAIN_WORKSPACE_ID ? (records.find((w) => w.id === sel.id) || { id: sel.id, location: 'local' }) : null;
  return { selected, serverWorkspaces: records.filter((w) => w && w.location === 'server') };
}

/**
 * Select the workspace a run goes to before the lane opens there, the way
 * spec commands select their spec's workspace. `workspaceId` null keeps the
 * selection. Returns false when the chosen workspace is gone.
 */
async function selectRunWorkspace(workspaceId) {
  if (!workspaceId) return true;
  const section = require('./workspaceSection');
  const current = state.getWorkspace();
  const currentId = current ? current.id : state.MAIN_WORKSPACE_ID;
  if (workspaceId === currentId) return true;
  if (workspaceId === 'main' || workspaceId === state.MAIN_WORKSPACE_ID) {
    section.select(null);
    return true;
  }
  const ws = (section.getWorkspaces() || []).find((w) => w.id === workspaceId);
  if (!ws) {
    notify.error('That workspace is no longer there — pick another one.');
    return false;
  }
  section.select(ws);
  return true;
}

/**
 * Build the task prompt that gets injected into the AI CLI. The builder
 * lives in the pure tasks/runPrompt.js (readiness step, acceptance
 * criteria, branch steps) so it can be tested without electron.
 */
function buildTaskPrompt(task, opts = {}) {
  return runPrompt.buildTaskPrompt(task, opts);
}

/**
 * Send the task to an agent. Always a new Frame: agentDispatch creates
 * the lane, pre-flights and starts the chosen CLI, waits for the
 * agent-ready signal, then injects the prompt — no fixed sleeps, and
 * never into a bare shell. Dispatch surfaces its own error toasts.
 *
 * Returns true on success, false if dispatch aborted (e.g. CLI missing,
 * frame cap reached) so the caller can decide whether to flip status /
 * show the "sent" toast.
 */
async function runTaskWithOptions(task, opts = {}) {
  // The task's own file by absolute path: its server clone's for a server
  // task, the Mac's main checkout's otherwise (server-tasks B4). A caller's
  // own `opts.tasksPath` (cloud Begin) comes before the panel's last
  // TASKS_DATA path, which may not be this project's yet.
  const prompt = buildTaskPrompt(task, { ...opts, tasksPath: task.tasksPath || opts.tasksPath || macTasksPath || null });

  // Lazy-required to avoid load-order coupling with the terminal wiring.
  const agentDispatch = require('./agentDispatch');
  const result = await agentDispatch.dispatch({
    createNew: true,
    toolId: opts.toolId,
    prompt,
    assignment: { kind: 'task', label: task.title, ref: task.id }
  });
  return result.success;
}

/**
 * Mark Claude Code as running (called from external modules)
 */
function setClaudeRunning(running) {
  claudeCodeRunning = running;
}

/**
 * Check if Claude Code is marked as running
 */
function isClaudeRunning() {
  return claudeCodeRunning;
}

/**
 * Delete task — opens the shared confirm modal first; only dispatches the IPC
 * if the user explicitly confirms. Lazy-required to avoid a hard cycle if
 * load order ever shifts.
 */
function deleteTask(taskId) {
  const projectPath = state.getProjectPath();
  if (!projectPath) return;

  const task = getFilteredTasks().find(t => t.id === taskId);
  const confirmModal = require('./taskConfirmModal');
  confirmModal.open({
    title: task ? task.title : null,
    onConfirm: () => {
      ipcRenderer.send(IPC.DELETE_TASK, { projectPath, taskId });
    }
  });
}

/**
 * Show add task modal
 */
function showAddTaskModal() {
  const modal = document.getElementById('task-modal');
  const form = document.getElementById('task-form');
  const title = document.getElementById('task-modal-title');

  if (!modal || !form) return;

  title.textContent = 'Add Task';
  form.reset();
  form.dataset.mode = 'add';
  form.dataset.taskId = '';

  modal.classList.add('visible');
  document.getElementById('task-title-input')?.focus();
}

/**
 * Show edit task modal
 */
function showEditTaskModal(taskId) {
  const task = getFilteredTasks().find(t => t.id === taskId);
  if (!task) return;

  const modal = document.getElementById('task-modal');
  const form = document.getElementById('task-form');
  const title = document.getElementById('task-modal-title');

  if (!modal || !form) return;

  title.textContent = 'Edit Task';
  form.dataset.mode = 'edit';
  form.dataset.taskId = taskId;

  // Fill form with task data
  document.getElementById('task-title-input').value = task.title || '';
  document.getElementById('task-description-input').value = task.description || '';
  document.getElementById('task-priority-input').value = task.priority || 'medium';
  document.getElementById('task-category-input').value = task.category || 'feature';

  modal.classList.add('visible');
}

/**
 * Hide task modal
 */
function hideTaskModal() {
  const modal = document.getElementById('task-modal');
  if (modal) {
    modal.classList.remove('visible');
  }
}

/**
 * Handle task form submit
 */
function handleTaskFormSubmit(e) {
  e.preventDefault();

  const form = e.target;
  const mode = form.dataset.mode;
  const taskId = form.dataset.taskId;
  const projectPath = state.getProjectPath();

  if (!projectPath) return;

  const taskData = {
    title: document.getElementById('task-title-input').value.trim(),
    description: document.getElementById('task-description-input').value.trim(),
    priority: document.getElementById('task-priority-input').value,
    category: document.getElementById('task-category-input').value
  };

  if (!taskData.title) {
    alert('Task title is required');
    return;
  }

  if (mode === 'add') {
    // Added in a server workspace, it lands on that server (server-tasks B1).
    const ws = state.getWorkspace();
    const workspaceId = ws && ws.id !== state.MAIN_WORKSPACE_ID ? ws.id : null;
    ipcRenderer.send(IPC.ADD_TASK, { projectPath, task: taskData, workspaceId });
  } else if (mode === 'edit' && taskId) {
    ipcRenderer.send(IPC.UPDATE_TASK, {
      projectPath,
      taskId,
      updates: taskData
    });
  }

  hideTaskModal();
}

/**
 * Setup modal event listeners
 */
function setupModalListeners() {
  const modal = document.getElementById('task-modal');
  const form = document.getElementById('task-form');
  const cancelBtn = document.getElementById('task-cancel-btn');
  const closeBtn = document.getElementById('task-modal-close');

  if (form) {
    form.addEventListener('submit', handleTaskFormSubmit);
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', hideTaskModal);
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', hideTaskModal);
  }

  // Close on backdrop click
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        hideTaskModal();
      }
    });
  }

  // Close on Escape (capture phase so we beat any other Esc handlers — e.g.
  // the dashboard's — when the modal is the topmost layer).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!modal || !modal.classList.contains('visible')) return;
    e.stopPropagation();
    hideTaskModal();
  }, true);
}

/**
 * Escape HTML for safe rendering
 */
/**
 * Render a small attribution chip for tasks that came from a Frame spec.
 * `source` looks like `spec:<slug>:T<n>`. We surface just the slug since
 * that's the actionable identifier the user knows.
 */
function renderSourceChip(source) {
  if (!source || typeof source !== 'string') return '';
  const m = source.match(/^spec:([^:]+):/);
  if (!m) return '';
  const slug = escapeHtml(m[1]);
  return `<span class="task-source-chip" title="From spec: ${slug}">spec · ${slug}</span>`;
}

/**
 * Format date for display
 */
function formatDate(isoString) {
  if (!isoString) return '';

  const date = new Date(isoString);
  const now = new Date();
  const diffDays = Math.floor((now - date) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * Initialize when DOM is ready
 */
function initWhenReady() {
  init();
  setupModalListeners();
}

module.exports = {
  init: initWhenReady,
  show,
  hide,
  toggle,
  loadTasks,
  openRunFlow,
  runTaskWithOptions,
  isVisible: () => isVisible,
  setClaudeRunning,
  isClaudeRunning
};
