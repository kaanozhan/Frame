/**
 * IPC Channel Constants
 * Single source of truth for all IPC channel names
 */

const IPC = {
  // Terminal
  START_TERMINAL: 'start-terminal',
  RESTART_TERMINAL: 'restart-terminal',
  TERMINAL_INPUT: 'terminal-input',
  TERMINAL_OUTPUT: 'terminal-output',
  TERMINAL_RESIZE: 'terminal-resize',

  // Project
  SELECT_PROJECT_FOLDER: 'select-project-folder',
  CREATE_NEW_PROJECT: 'create-new-project',
  CLONE_GITHUB_REPO: 'clone-github-repo',
  CLONE_GITHUB_REPO_RESULT: 'clone-github-repo-result',
  OPEN_SAMPLE_PROJECT: 'open-sample-project',
  GET_SAMPLE_PROJECT_PATH: 'get-sample-project-path',
  PROJECT_SELECTED: 'project-selected',

  // File Tree
  LOAD_FILE_TREE: 'load-file-tree',
  FILE_TREE_DATA: 'file-tree-data',
  FILE_TREE_RENAME: 'file-tree-rename',              // invoke: (path, newName) → { ok, path } | { ok: false, error }
  FILE_TREE_TRASH: 'file-tree-trash',                // invoke: (path) → { ok } | { ok: false, error } — moves to the OS trash
  FILE_TREE_PASTE: 'file-tree-paste',                // invoke: ({ source, mode: 'copy'|'cut', destDir }) → { ok, path } | { ok: false, error }

  // History
  LOAD_PROMPT_HISTORY: 'load-prompt-history',
  PROMPT_HISTORY_DATA: 'prompt-history-data',

  // Commands
  RUN_COMMAND: 'run-command',                        // main → renderer: type this into the active terminal (menu accelerators)
  RUN_APP_COMMAND: 'run-app-command',                // main → renderer: run this command-registry id (the View menu; dock-panel-readonly-views spec)
  THEME_CHANGED: 'theme-changed',                    // renderer → main: the applied theme id, so View › Theme can check the current one

  // Project registry (~/.frame/workspaces.json)
  LOAD_PROJECT_REGISTRY: 'load-project-registry',
  PROJECT_REGISTRY_DATA: 'project-registry-data',
  PROJECT_REGISTRY_UPDATED: 'project-registry-updated',
  ADD_PROJECT_TO_REGISTRY: 'add-project-to-registry',
  REMOVE_PROJECT_FROM_REGISTRY: 'remove-project-from-registry',
  REORDER_REGISTRY_PROJECTS: 'reorder-registry-projects',

  // Frame Project
  INITIALIZE_FRAME_PROJECT: 'initialize-frame-project',
  FRAME_PROJECT_INITIALIZED: 'frame-project-initialized',
  CHECK_IS_FRAME_PROJECT: 'check-is-frame-project',
  // main → renderer: { projectPath, isFrame, layout, migration }. `migration`
  // is the automatic layout move's receipt, its blocked report
  // (`{ blocked: 'unmerged', unmerged }`), or null when the open had
  // nothing to migrate.
  IS_FRAME_PROJECT_RESULT: 'is-frame-project-result',
  GET_FRAME_CONFIG: 'get-frame-config',
  FRAME_CONFIG_DATA: 'frame-config-data',

  // File Editor
  READ_FILE: 'read-file',
  FILE_CONTENT: 'file-content',
  WRITE_FILE: 'write-file',
  FILE_SAVED: 'file-saved',

  // Multi-Terminal
  TERMINAL_CREATE: 'terminal-create',
  TERMINAL_CREATED: 'terminal-created',
  TERMINAL_DESTROY: 'terminal-destroy',
  TERMINAL_DESTROYED: 'terminal-destroyed',
  TERMINAL_INPUT_ID: 'terminal-input-id',
  TERMINAL_OUTPUT_ID: 'terminal-output-id',
  TERMINAL_RESIZE_ID: 'terminal-resize-id',
  TERMINAL_PROCESS_DATA: 'terminal-process-data',
  TERMINAL_LABELS: 'terminal-labels',                // renderer → main: { labels: { [terminalId]: label|null } } — each terminal's on-screen name, sent when it changes (the Chief reports it)
  TERMINAL_FOCUS: 'terminal-focus',
  GET_AVAILABLE_SHELLS: 'get-available-shells',
  AVAILABLE_SHELLS_DATA: 'available-shells-data',
  RECONCILE_TERMINALS: 'reconcile-terminals',

  // Session restore (restore-ai-sessions-on-relaunch)
  SESSION_RESTORE_TAKE: 'session-restore-take',                     // renderer → main (invoke): projectPath → { sessions, activeSessionId }
  SESSION_RESTORE_DONE: 'session-restore-done',                     // renderer → main: projectPath — its restore finished
  SESSION_RESTORE_CLAIM: 'session-restore-claim',                   // renderer → main: { terminalId, tool, sessionId, transcriptPath, cwd, name }
  SESSION_RESTORE_META: 'session-restore-meta',                     // renderer → main: { terminalId, name?, active? }
  SESSION_RESTORE_GET_LAST_PROJECT: 'session-restore-get-last-project', // renderer → main (invoke): → last project if it has sessions to resume, else null
  SESSION_RESTORE_SET_LAST_PROJECT: 'session-restore-set-last-project', // renderer → main: projectPath

  // Tasks Panel
  LOAD_TASKS: 'load-tasks',
  TASKS_DATA: 'tasks-data',
  ADD_TASK: 'add-task',
  UPDATE_TASK: 'update-task',
  DELETE_TASK: 'delete-task',
  REORDER_TASKS: 'reorder-tasks',
  TASK_UPDATED: 'task-updated',
  TASKS_FILE_ERROR: 'tasks-file-error',
  TOGGLE_TASKS_PANEL: 'toggle-tasks-panel',
  TOGGLE_TASKS_DASHBOARD: 'toggle-tasks-dashboard',

  // Plugins Panel
  LOAD_PLUGINS: 'load-plugins',
  PLUGINS_DATA: 'plugins-data',
  TOGGLE_PLUGIN: 'toggle-plugin',
  PLUGIN_TOGGLED: 'plugin-toggled',
  TOGGLE_PLUGINS_PANEL: 'toggle-plugins-panel',
  REFRESH_PLUGINS: 'refresh-plugins',

  // Claude Sessions
  LOAD_CLAUDE_SESSIONS: 'load-claude-sessions',
  REFRESH_CLAUDE_SESSIONS: 'refresh-claude-sessions',
  LOAD_CODEX_SESSIONS: 'load-codex-sessions',

  // GitHub Panel
  LOAD_GITHUB_ISSUES: 'load-github-issues',
  GITHUB_ISSUES_DATA: 'github-issues-data',
  TOGGLE_GITHUB_PANEL: 'toggle-github-panel',
  OPEN_GITHUB_ISSUE: 'open-github-issue',               // renderer → main: a URL for shell.openExternal (issues and PRs alike)
  // github-view-tree-layout spec: one gh access check per project, real PRs
  GITHUB_ACCESS_STATE: 'github-access-state',           // renderer → main (invoke): { projectPath, force } → { gh, authed, repoName, error }
  LOAD_GITHUB_PULL_REQUESTS: 'load-github-pull-requests', // renderer → main (invoke): { projectPath, state } → { error, prs }
  CHECKOUT_GITHUB_PR: 'checkout-github-pr',             // renderer → main (invoke): { projectPath, number } → { error, branch }

  // Claude Usage
  LOAD_CLAUDE_USAGE: 'load-claude-usage',
  CLAUDE_USAGE_DATA: 'claude-usage-data',
  REFRESH_CLAUDE_USAGE: 'refresh-claude-usage',

  // Project insights (decisions list, structure-map file history)
  LOAD_DECISIONS: 'load-decisions',
  GET_FILE_GIT_HISTORY: 'get-file-git-history',

  // Git Branches Panel
  LOAD_GIT_BRANCHES: 'load-git-branches',
  SWITCH_GIT_BRANCH: 'switch-git-branch',
  CREATE_GIT_BRANCH: 'create-git-branch',
  DELETE_GIT_BRANCH: 'delete-git-branch',
  LOAD_GIT_WORKTREES: 'load-git-worktrees',
  ADD_GIT_WORKTREE: 'add-git-worktree',
  REMOVE_GIT_WORKTREE: 'remove-git-worktree',
  TOGGLE_GIT_BRANCHES_PANEL: 'toggle-git-branches-panel',

  // Update Check
  CHECK_FOR_UPDATE: 'check-for-update',
  UPDATE_AVAILABLE: 'update-available',
  GET_UPDATE_STATUS: 'get-update-status',
  UPDATE_DOWNLOADED: 'update-downloaded',
  INSTALL_UPDATE: 'install-update',

  // AI Tool Settings
  GET_AI_TOOL_CONFIG: 'get-ai-tool-config',
  AI_TOOL_CONFIG_DATA: 'ai-tool-config-data',
  SET_AI_TOOL: 'set-ai-tool',
  AI_TOOL_CHANGED: 'ai-tool-changed',
  CHECK_AI_TOOL_AVAILABLE: 'check-ai-tool-available',

  // User Settings (renderer-side preferences persisted to userData JSON)
  GET_USER_SETTING: 'get-user-setting',
  SET_USER_SETTING: 'set-user-setting',

  // UI zoom (ui-zoom-steps spec) — main owns the factor; the renderer asks for a step
  UI_ZOOM_GET: 'ui-zoom-get',                        // renderer → main (invoke): { step, factor }
  UI_ZOOM_SET: 'ui-zoom-set',                        // renderer → main (invoke): apply + persist a step; returns { step, factor }
  UI_ZOOM_CHANGED: 'ui-zoom-changed',                // main → renderer: { step, factor } after a change (any entry point)

  // Git Status (file tree decoration)
  WATCH_GIT_STATUS: 'watch-git-status',
  UNWATCH_GIT_STATUS: 'unwatch-git-status',
  REFRESH_GIT_STATUS: 'refresh-git-status',
  GIT_STATUS_DATA: 'git-status-data',
  GET_GIT_DIFF: 'get-git-diff',

  // Analytics (PostHog, opt-out via Settings; exceptions are a separate opt-in)
  ANALYTICS_SET_ENABLED: 'analytics-set-enabled',
  ANALYTICS_TRACK: 'analytics-track',
  ANALYTICS_EXCEPTION: 'analytics-exception',
  ANALYTICS_NOTICE_STATE: 'analytics-notice-state',

  // Health / crash recovery (main → renderer notices)
  MAIN_PROCESS_ERROR: 'main-process-error',
  STATE_FILE_RECOVERED: 'state-file-recovered',
  // Codex will not run a hook until the user trusts it in its TUI, and an
  // untrusted hook does nothing and says nothing. Frame detects that state
  // behaviourally and says so, rather than letting it pass for working.
  CODEX_HOOKS_UNTRUSTED: 'codex-hooks-untrusted',
  GET_LOG_INFO: 'get-log-info',

  // Settings UI (open settings modal from menu)
  OPEN_SETTINGS: 'open-settings',

  // Spec-Driven Development (Slice 1) — .frame/specs/<slug>/ lifecycle
  LIST_SPECS: 'list-specs',
  SEARCH_SPECS: 'search-specs',
  GET_SPEC: 'get-spec',
  UPDATE_SPEC_STATUS: 'update-spec-status',
  RENAME_SPEC: 'rename-spec',
  WATCH_SPECS: 'watch-specs',
  UNWATCH_SPECS: 'unwatch-specs',
  SPEC_DATA: 'spec-data',
  TOGGLE_SPECS_PANEL: 'toggle-specs-panel',
  TOGGLE_SPECS_DASHBOARD: 'toggle-specs-dashboard',
  GET_SPEC_PROMPT: 'get-spec-prompt',
  BUILD_SPEC_COMMAND_FILE: 'build-spec-command-file',
  READ_SPEC_REPORT: 'read-spec-report',              // renderer → main: { projectPath, slug, kind } — a spec's generated HTML report
  SPEC_AGENT_ACTIVITY: 'spec-agent-activity',        // renderer → main: { slug, busy } — live agent on this spec's lane

  // Spec-Driven Development feature flag (per project, .frame/config.json)
  IS_SPEC_DRIVEN_ENABLED: 'is-spec-driven-enabled',
  ENABLE_SPEC_DRIVEN: 'enable-spec-driven',
  SET_SPEC_DRIVEN: 'set-spec-driven',                // renderer → main: { projectPath, enabled } — Settings toggle

  // Health of the docs Frame keeps for the agent (AGENTS.md / REFERENCE.md)
  GET_DOCS_HEALTH: 'get-docs-health',                // renderer → main: projectPath → docsHealth report
  APPEND_DOCS_SECTION: 'append-docs-section',        // renderer → main: { projectPath, doc } — user consents to a section Frame would not write unasked

  // Orchestration (conductor / parallel spec execution)
  OPEN_ORCHESTRATOR: 'open-orchestrator',            // → renderer: open the orchestrator view
  START_ORCHESTRATION: 'start-orchestration',        // renderer → main: begin a session (conductor lane id in)
  STOP_ORCHESTRATION: 'stop-orchestration',          // renderer → main: teardown (workers, worktrees, branches)
  GET_ORCH_STATE: 'get-orch-state',                  // renderer → main: snapshot of the session
  ORCH_ASSIGN_SPECS: 'orch-assign-specs',            // renderer → main: set the specs assigned to the conductor
  ORCH_STATE: 'orch-state',                          // main → renderer: pushed session/lane state
  ORCH_SPAWN_WORKER: 'orch-spawn-worker',            // main → renderer: create a worker lane (slug, worktreeDir, env) + dispatch
  ORCH_WORKER_LANE: 'orch-worker-lane',              // renderer → main: report the terminalId it created for a worker
  ORCH_MERGE_WORKER: 'orch-merge-worker',            // renderer → main: merge a worker's branch (per-worker board action)
  ORCH_REMOVE_WORKER: 'orch-remove-worker',          // renderer → main: cleanup a worker (worktree + branch)
  ORCH_RESUME_WORKER: 'orch-resume-worker',          // renderer → main: relaunch a recovered worker's lane in its existing worktree

  // Chief (lead-agent spec) — one per project per machine
  LEAD_START: 'lead-start',                          // renderer → main (invoke): { projectPath, terminalId } → { command, mode } — register the Chief, get its launch command
  LEAD_STOP: 'lead-stop',                            // renderer → main: { terminalId } — the Chief session ended
  LEAD_MODE_GET: 'lead-mode-get',                    // renderer → main (invoke): { projectPath } → 'user-guided' | 'full-auto'
  LEAD_MODE_SET: 'lead-mode-set',                    // renderer → main (invoke): { projectPath, mode } → the stored mode
  LEAD_APPROVALS: 'lead-approvals',                  // main → renderer: { chiefId, projectPath, machine, pending[] } — cards to show
  LEAD_PENDING: 'lead-pending',                      // renderer → main (invoke): { projectPath } → [{ chiefId, machine, pending[] }]
  LEAD_DECIDE: 'lead-decide',                        // renderer → main (invoke): { approvalId, decision, text?, serverKey? } → { ok }
  LEAD_SERVER_TARGETS: 'lead-server-targets',        // renderer → main (invoke): { projectPath } → [{ serverKey, host, serverProjectPath }] — servers that should have a Chief
  LEAD_SCREEN_REQUEST: 'lead-screen-request',        // main → renderer: { requestId, terminalId, lines } — plain screen text, please
  LEAD_SCREEN_REPLY: 'lead-screen-reply',
  LEAD_OPEN_TERMINAL_REQUEST: 'lead-open-terminal-request', // main → renderer: { requestId, projectPath, cwd, name, assignment } — open a visible terminal (work-queue)
  LEAD_OPEN_TERMINAL_REPLY: 'lead-open-terminal-reply',     // renderer → main: { requestId, terminalId?, error? }
  LEAD_QUEUE_START: 'lead-queue-start',                     // renderer → main (invoke): { terminalId } → { ok, reason? } — the Chief's Start queue button (work-queue)
  LEAD_NOTES_GET: 'lead-notes-get',                         // renderer → main (invoke): { projectPath, terminalId? } → boolean — event notes into the Chief (chief-single-point-of-contact)
  LEAD_NOTES_SET: 'lead-notes-set',                         // renderer → main (invoke): { projectPath, on, terminalId? } → the stored boolean
  LEAD_ANSWERED: 'lead-answered',                           // main → renderer: { chiefId, projectPath, machine, target, question, answer, serverKey? } — the Chief answered a prompt in full auto (chief-single-point-of-contact)
  LEAD_TERMINAL_OPENED: 'lead-terminal-opened',             // main → renderer: { serverKey } — a server Chief opened a queue terminal; re-adopt (work-queue)            // renderer → main: { requestId, text } — the answer

  // Work queue (work-queue spec): one queue per machine, merged for the window
  QUEUE_LOAD: 'queue-load',                          // renderer → main (invoke): { projectPath } → the QUEUE_DATA payload
  QUEUE_DATA: 'queue-data',                          // main → renderer: { projectPath, items[], parallel, parallels, serverNotes }
  QUEUE_ADD: 'queue-add',                            // renderer → main (invoke): { projectPath, source } → { ok, item? , error? }
  QUEUE_REMOVE: 'queue-remove',                      // renderer → main (invoke): { projectPath, itemId } → { ok, error? }
  QUEUE_REORDER: 'queue-reorder',                    // renderer → main (invoke): { projectPath, ids[] } → { ok, error? }
  QUEUE_SET: 'queue-set',                            // renderer → main (invoke): { projectPath, itemId, action: 'done'|'continue'|'reset'|'flowMode', mode? } → { ok, error? }
  QUEUE_CLEANUP: 'queue-cleanup',                    // renderer → main (invoke): { projectPath, itemId, force? } → { ok } | { ok:false, confirm, reason, count } | { ok:false, error } (queue-review-and-pr)
  QUEUE_CONFIRM: 'queue-confirm',                    // renderer → main (invoke): { projectPath, confirm: 'ask'|'decide' } → { ok, confirm } — "Before starting" (work-queue)
  QUEUE_PARALLEL: 'queue-parallel',                  // renderer → main (invoke): { projectPath, parallel, serverKey? } → { ok, parallel }

  // Meta-file store (frameStore owns where .frame/ files live)
  LOAD_STRUCTURE_MAP: 'load-structure-map',          // renderer → main (invoke): parsed STRUCTURE.json, or { error }

  // Git sharing mode (.frame/ shared with the repo, or local to this machine)
  GET_GIT_SHARING_STATE: 'get-git-sharing-state',    // renderer → main (invoke): { mode, tracked, inGit, warning }
  SET_GIT_SHARING: 'set-git-sharing',                // renderer → main (invoke): { projectPath, mode } → same state

  // Done window (how many days of completed tasks / done specs a board shows)
  GET_DONE_WINDOW: 'get-done-window',                // renderer → main (invoke): projectPath → { tasks, specs } days, normalised
  SET_DONE_WINDOW: 'set-done-window',                // renderer → main (invoke): { projectPath, board, days } → { tasks, specs }

  // Workspaces (workspaces spec): branch + worktree + terminals, per project
  WORKSPACES_LIST: 'workspaces-list',                // renderer → main (invoke): projectPath → { error, isRepo, workspaces, archived }
  WORKSPACE_CREATE: 'workspace-create',              // renderer → main (invoke): { projectPath, from: 'new'|'branch', base?, branch? } → { error, workspace, copied, fetch, setupScript }
  WORKSPACE_STATUS: 'workspace-status',              // renderer → main (invoke): { projectPath, id } → { error, dirty, count }
  WORKSPACE_BASE_FOR_BRANCH: 'workspace-base-for-branch', // renderer → main (invoke): { projectPath, branch } → { error, base } (workspace-hardening L4)
  WORKSPACE_ARCHIVE: 'workspace-archive',            // renderer → main (invoke): { projectPath, id, action?: 'commit'|'discard', message? } → { error, dirty?, workspace }
  WORKSPACE_RESTORE: 'workspace-restore',            // renderer → main (invoke): { projectPath, id } → { error, workspace, copied, setupScript }
  WORKSPACE_RENAME: 'workspace-rename',              // renderer → main (invoke): { projectPath, id, name?, branch? } → { error, workspace }
  WORKSPACE_REMOVE_RECORD: 'workspace-remove-record', // renderer → main (invoke): { projectPath, id } → { error } (missing/archived records only)
  WORKSPACES_UPDATED: 'workspaces-updated',          // main → renderer: { projectPath } after any workspace change
  WORKSPACE_PROVISION: 'workspace-provision',
  // Workspace PR flow (workspace-pr-flow)
  WORKSPACE_GIT_STATE: 'workspace-git-state',        // main → renderer: { projectPath, access: { gh, authed, repoName }, workspaces: { [id]: RowState } }
  WORKSPACE_GIT_REFRESH: 'workspace-git-refresh',    // renderer → main (invoke): { projectPath } → payload; also makes it the polled project
  WORKSPACE_PUSH: 'workspace-push',                  // renderer → main (invoke): { projectPath, id } → { error, dirty }
  WORKSPACE_PR_DRAFT: 'workspace-pr-draft',          // renderer → main (invoke): { projectPath, id } → { error, title, body, base, branch }
  WORKSPACE_PR_CREATE: 'workspace-pr-create',        // renderer → main (invoke): { projectPath, id, title, body, draft } → { error, url }
  WORKSPACE_PR_MERGE: 'workspace-pr-merge',          // renderer → main (invoke): { projectPath, id } → { error, method, fastForward, archived }        // renderer → main (invoke): { projectPath, id } → { error, copied } — Frame tooling into the worktree (spec-in-workspace)
  // Frame Server connection (server-workspaces)
  SERVER_STATUS: 'server-status',                    // renderer → main (invoke): → { state: off|connecting|connected|reconnecting|error, host, error, frameVersion, platform, saved }
  SERVER_CONNECT: 'server-connect',                  // renderer → main (invoke): { key? , host? } → { error, key, status }
  SERVER_DISCONNECT: 'server-disconnect',            // renderer → main (invoke): { key? } (none = every server) → { error, status }
  SERVER_SSH_HOSTS: 'server-ssh-hosts',              // renderer → main (invoke): → string[] (Host aliases from ~/.ssh/config)
  SERVER_STATUS_CHANGED: 'server-status-changed',    // main → renderer: { ...default server status, servers: [...], notice? }
  TERMINAL_ADOPT: 'terminal-adopt',                  // renderer → main (invoke): { projectPath } → [{ terminalId, projectPath, workspaceId, screen, cols, rows }] (the server's live terminals of that project)
  SERVER_INSTALL: 'server-install',                  // renderer → main (invoke): { host? } → { error, result }   (server-install-update)
  SERVER_UPDATE: 'server-update',                    // renderer → main (invoke): { host?, confirmAgents? } → { error, result } | { needsConsent, agents }
  SERVER_ROLLBACK: 'server-rollback',                // renderer → main (invoke): { host?, confirmAgents? } → { error, result } | { needsConsent, agents }
  SERVER_INSTALL_PROGRESS: 'server-install-progress',// main → renderer: { host, line }
  SERVER_DOCTOR: 'server-doctor',                    // renderer → main (invoke): → { error, raw, items }
  SERVERS_LIST: 'servers-list',                      // renderer → main (invoke): → [{ key, host, serverId, autoConnect, status }]   (multi-server-connections)
  SERVER_ADD: 'server-add',                          // renderer → main (invoke): { host } → { error, entry, existing? }
  SERVER_REMOVE: 'server-remove',                    // renderer → main (invoke): { key } → { error }
  // Update from base (update-from-base)
  WORKSPACE_UPDATE_FROM_BASE: 'workspace-update-from-base', // renderer → main (invoke): { projectPath, id } → { state: updated|up-to-date|conflict|dirty, base, commits?, files?, count?, fetchNote? } | { error }
  WORKSPACE_UPDATE_ABORT: 'workspace-update-abort',         // renderer → main (invoke): { projectPath, id } → { error, aborted }
  // Workspace review (workspace-review)
  REVIEW_FILES: 'review-files',                      // renderer → main (invoke): { root, base } → { error, mergeBase, files: ReviewFile[] }
  REVIEW_FILE_DIFF: 'review-file-diff',              // renderer → main (invoke): { root, mergeBase, path, oldPath?, untracked } → { diff, isBinary, tooLarge }
  GIT_DEFAULT_BRANCH: 'git-default-branch',          // renderer → main (invoke): projectPath → { error, branch, hasOrigin }
  GET_WORKSPACE_SETTINGS: 'get-workspace-settings',  // renderer → main (invoke): projectPath → { setupScript, copyFiles, branchPrefix, frameProject }
  SET_WORKSPACE_SETTINGS: 'set-workspace-settings',  // renderer → main (invoke): { projectPath, settings } → normalised settings | { error }
  SEND_FILES_LIST: 'send-files-list',                // renderer → main (invoke): { projectPath, workspaceId, serverKey } → { ignored, untracked, sizes, server, copyFiles, host } | { error } (server-copy-files)
  SEND_FILES_SEND: 'send-files-send',                // renderer → main (invoke): { projectPath, workspaceId, serverKey, paths, remember } → { written, overwritten, skipped, toMainCopy, remembered } | { error }

  // Layout migration (pre-overlay project → .frame/), consented per project
  GET_MIGRATION_DECISIONS: 'get-migration-decisions',      // renderer → main (invoke): what is left to ask, or []
  APPLY_MIGRATION_DECISIONS: 'apply-migration-decisions',  // renderer → main (invoke): the receipt
  LAYOUT_MIGRATION_PROGRESS: 'layout-migration-progress',  // main → renderer: { step, detail }

  // Detach Frame from a project (deletes everything Frame authored)
  REMOVE_FRAME_FROM_PROJECT: 'remove-frame-from-project',   // renderer → main (invoke): { removed, errors }

  // Activity record (the work Frame does on its own — local only, never sent)
  GET_ACTIVITY: 'get-activity',                      // renderer → main: backlog (ring + what landed while closed)
  ACTIVITY_DATA: 'activity-data',                    // main → renderer: coalesced batch of new entries

  // Frame Cloud sign-in (the token stays in main; payloads never carry it)
  CLOUD_SIGN_IN: 'cloud-sign-in',                    // renderer → main (invoke): start the device flow → current state
  CLOUD_CANCEL_SIGN_IN: 'cloud-cancel-sign-in',      // renderer → main (invoke): abort the waiting attempt → state
  CLOUD_SIGN_OUT: 'cloud-sign-out',                  // renderer → main (invoke): device.signOut + forget locally → state
  CLOUD_GET_STATE: 'cloud-get-state',                // renderer → main (invoke): the public session state
  CLOUD_REFRESH: 'cloud-refresh',                    // renderer → main (invoke): one device.me → state
  CLOUD_SESSION_STATE: 'cloud-session-state',        // main → renderer: public session state on every transition
  CLOUD_JOIN_WAITLIST: 'cloud-join-waitlist',        // renderer → main (invoke): email → waitlist.join → { ok, reason }

  // Frame Cloud projects (frame-cloud-projects spec). The renderer names a
  // folder by path and a cloud project by id; main reads identities and
  // remotes itself and builds every web URL.
  CLOUD_PROJECTS_GET_STATE: 'cloud-projects-get-state', // renderer → main (invoke): the projects state
  CLOUD_PROJECTS_REFRESH: 'cloud-projects-refresh',     // renderer → main (invoke): re-read project.list → state
  CLOUD_FOLDER_CANDIDATES: 'cloud-folder-candidates',   // renderer → main (invoke): load link.candidates for unconnected folders (results arrive as pushes)
  CLOUD_CHECK_SLUG: 'cloud-check-slug',                 // renderer → main (invoke): slug → { ok, available, suggestion? } | { ok: false, reason }
  CLOUD_LINK_CLAIM: 'cloud-link-claim',                 // renderer → main (invoke): { path, projectId, acceptRemoteMismatch?, takeOver? } → { ok, reason? }
  CLOUD_LINK_CREATE: 'cloud-link-create',               // renderer → main (invoke): { path, name, slug } → { ok, reason?, field?, suggestion? }
  CLOUD_LINK_CONNECT: 'cloud-link-connect',             // renderer → main (invoke): { path } → { ok, reason? } — this device connects to the project carrying the folder's identity
  CLOUD_LINK_DISCONNECT: 'cloud-link-disconnect',       // renderer → main (invoke): { projectId } → { ok, reason? } — this device's connection only
  CLOUD_OPEN_ON_WEB: 'cloud-open-on-web',               // renderer → main (invoke): cloud project id → opened?
  CLOUD_OPEN_WORKSPACE_ON_WEB: 'cloud-open-workspace-on-web', // renderer → main (invoke): () → opened?
  CLOUD_PROJECTS_STATE: 'cloud-projects-state',         // main → renderer: projects state on every change (no token)

  // Frame Cloud briefs, read-only (frame-cloud-briefs-read-only spec). The
  // renderer sends a folder path; main resolves the connected project itself
  // and refuses a folder that is not connected before any request.
  CLOUD_BRIEFS_LIST: 'cloud-briefs-list',               // renderer → main (invoke): (path, { includeClosed }) → { ok, project, briefs, milestones, mergeTracking, meId, canOpenWeb } | { ok: false, reason }
  CLOUD_BRIEF_GET: 'cloud-brief-get',                   // renderer → main (invoke): (path, number) → { ok, brief, events, meId, canOpenWeb } | { ok: false, reason }
  CLOUD_BRIEFS_OPEN_ON_WEB: 'cloud-briefs-open-on-web', // renderer → main (invoke): (path, number? | 'settings' | { milestoneId }) → opened?
  CLOUD_MILESTONES_LIST: 'cloud-milestones-list',       // renderer → main (invoke): (path) → { ok, milestones } | { ok: false, reason } — milestone.list alone, for Home's tracker (frame-cloud-milestones)
  CLOUD_BRIEF_CREATE: 'cloud-brief-create',             // renderer → main (invoke): (path, { kind, title, body, priority, links }) → { ok, number, attachmentError } | { ok: false, reason, field? }

  // Frame Cloud brief discussions (frame-cloud-brief-discussions spec). Discuss
  // returns the lane's prompt; the agent records through a staged command and
  // a userData bus, and main pushes each record that landed.
  CLOUD_BRIEF_DISCUSS: 'cloud-brief-discuss',           // renderer → main (invoke): (path, number, toolId) → { ok, prompt } | { ok: false, reason }
  CLOUD_BRIEF_DISCUSSION_RECORDED: 'cloud-brief-discussion-recorded', // main → renderer: { folderPath, number }
  CLOUD_BRIEF_DECIDE: 'cloud-brief-decide',            // renderer → main (invoke): (path, number, priority) → { ok } | { ok: false, reason } — Move to Work

  // Frame Cloud brief shape (frame-cloud-brief-shape spec). Shape returns the
  // lane's prompt; the agent writes every part at once through a staged
  // command and its own userData bus, and main pushes each shape that landed.
  CLOUD_BRIEF_SHAPE: 'cloud-brief-shape',               // renderer → main (invoke): (path, number, toolId) → { ok, prompt } | { ok: false, reason }
  CLOUD_BRIEF_SHAPED: 'cloud-brief-shaped',             // main → renderer: { folderPath, number, count }

  // The Shape screen (shape-chat-screen spec). With Claude, Shape opens a
  // screen instead of a lane: the agent runs on the session layer (host
  // 'shape'), proposes through a tool, and Approve writes main's stored
  // proposal. The renderer names a chat by folder and brief number only.
  CLOUD_SHAPE_START: 'cloud-shape-start',               // renderer → main (invoke): (path, number) → { ok, view } | { ok: false, reason, message? }
  CLOUD_SHAPE_VIEW: 'cloud-shape-view',                 // renderer → main (invoke): (path, number) → { ok, view } | { ok: false, reason: 'noChat' }
  CLOUD_SHAPE_SEND: 'cloud-shape-send',                 // renderer → main (invoke): (path, number, text) → { ok } | { ok: false, reason, message }
  CLOUD_SHAPE_ANSWER: 'cloud-shape-answer',             // renderer → main (invoke): (path, number, { requestId, kind, answers?, allow? }) → { ok } | { ok: false, reason, message }
  CLOUD_SHAPE_APPROVE: 'cloud-shape-approve',           // renderer → main (invoke): (path, number, rev) → { ok, count } | { ok: false, reason, message }
  CLOUD_SHAPE_END: 'cloud-shape-end',                   // renderer → main (invoke): (path, number) → { ok }
  CLOUD_SHAPE_LIST: 'cloud-shape-list',                 // renderer → main (invoke): (path) → [{ number, status, needsYou, hasProposal, shaped }]
  CLOUD_SHAPE_EVENT: 'cloud-shape-event',               // main → renderer: { folderPath, number, event } — one session event
  CLOUD_SHAPE_CHANGED: 'cloud-shape-changed',           // main → renderer: { folderPath, number, summary, state } — null summary: the chat ended

  // The Discuss screen (discuss-chat-screen spec). With Claude, Discuss opens
  // a screen instead of a lane: the agent runs on the session layer (host
  // 'discuss'), proposes a record through a tool, and Record writes main's
  // stored summary. A brief keeps its ended discussions to read. The renderer
  // names a discussion by folder and brief number only.
  CLOUD_DISCUSS_START: 'cloud-discuss-start',           // renderer → main (invoke): (path, number, { commentId? }) → { ok, view } | { ok: false, reason, message? }
  CLOUD_DISCUSS_VIEW: 'cloud-discuss-view',             // renderer → main (invoke): (path, number) → { ok, view } | { ok: false, reason: 'noChat' }
  CLOUD_DISCUSS_SEND: 'cloud-discuss-send',             // renderer → main (invoke): (path, number, text) → { ok } | { ok: false, reason, message }
  CLOUD_DISCUSS_ANSWER: 'cloud-discuss-answer',         // renderer → main (invoke): (path, number, { requestId, kind, answers?, allow? }) → { ok } | { ok: false, reason, message }
  CLOUD_DISCUSS_RECORD: 'cloud-discuss-record',         // renderer → main (invoke): (path, number, rev) → { ok } | { ok: false, reason, message }
  CLOUD_DISCUSS_ASK: 'cloud-discuss-ask',               // renderer → main (invoke): (path, number, commentId) → { ok } | { ok: false, reason, message }
  CLOUD_DISCUSS_END: 'cloud-discuss-end',               // renderer → main (invoke): (path, number) → { ok }
  CLOUD_DISCUSS_LIST: 'cloud-discuss-list',             // renderer → main (invoke): (path) → [{ number, open, status, needsYou, hasProposal, kept }]
  CLOUD_DISCUSS_EVENT: 'cloud-discuss-event',           // main → renderer: { folderPath, number, event } — one event of the open discussion
  CLOUD_DISCUSS_CHANGED: 'cloud-discuss-changed',       // main → renderer: { folderPath, number, summary, state } — null summary: no discussion left

  // Frame Cloud brief start (frame-cloud-brief-start spec). Prepare fills the
  // Start Work dialog; start re-checks everything in main, calls brief.start,
  // then stashes, branches and writes every part into the folder.
  CLOUD_BRIEF_START_PREPARE: 'cloud-brief-start-prepare', // renderer → main (invoke): (path, number) → { ok, parts, suggestions, … } | { ok: false, reason }
  CLOUD_BRIEF_START: 'cloud-brief-start',                 // renderer → main (invoke): (path, { number, beginPartId, branch, stash }) → { ok, … } | { ok: false, reason, … }

  // Frame Cloud brief done (frame-cloud-brief-done spec). After a Briefs read,
  // main reports each part's branch and finish to the cloud; when one lands it
  // pushes this so the panel reloads the board and the open detail.
  CLOUD_BRIEFS_CHANGED: 'cloud-briefs-changed',           // main → renderer: { folderPath }

  // Frame Cloud brief manual Done (frame-cloud-brief-manual-done spec). A move
  // to Done with `hold` and no reason waits 5 s in main for Undo; every other
  // move is sent at once. Undo answers whether the move was still held.
  CLOUD_BRIEF_MOVE: 'cloud-brief-move',                   // renderer → main (invoke): (path, number, { to: 'done'|'active', reason, hold }) → { ok } | { ok: false, reason }
  CLOUD_BRIEF_MOVE_UNDO: 'cloud-brief-move-undo'          // renderer → main (invoke): (path, number) → undone?
};

module.exports = { IPC };
