/**
 * Agent Dispatch Module
 *
 * The single door for "deliver this prompt to an agent in a lane". Task runs
 * and spec command runs both go through dispatch() instead of carrying their
 * own terminal-targeting and timeout logic:
 *
 *   - Target an existing lane, or create a new Frame (per-project cap
 *     respected — hitting it surfaces an error toast, never a silent fail).
 *   - If no agent is detected in the lane, pre-flight the chosen CLI
 *     (CHECK_AI_TOOL_AVAILABLE), start it, and wait for the agent-ready
 *     signal before injecting. The prompt is never typed into a bare shell.
 *   - Injection reuses window.terminalSendPromptThenEnter (text-then-Enter
 *     split) — dispatch wraps the existing mechanics, it does not reinvent
 *     them.
 *
 * Initialized from MultiTerminalUI._setup() with the MultiTerminalUI
 * instance (same idiom as laneStatus.init), so no module here ever
 * requires terminal.js.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const laneStatus = require('./laneStatus');
const state = require('./state');
const { escapeHtml } = require('./htmlUtils');
const notify = require('./notify');
const implementModeModal = require('./implementModeModal');
const flowModeModal = require('./flowModeModal');
const specNextAction = require('./specNextAction');
const {
  FLOW_STEP_BY_STEP,
  FLOW_FULL_AUTO,
  FULL_AUTO_START,
  FULL_AUTO_OFFER,
  fullAutoTransitionAction,
  canStartOfferedRun
} = require('../shared/specFlow');
const reportSection = require('./reportSection');
const { isServerTerminalId } = require('../shared/serverRouting');
const { withNote } = require('../shared/machineNote');

let multiTerminalUI = null;

// Which lanes were launched with the autonomous permission flags still on
// (the CLI accepted `--settings/--permission-mode` — the flags were not
// dropped). Keyed by terminalId, set at the CLI start that carried them,
// cleared when the terminal is destroyed. This is a property of how the
// lane's agent session was *launched*, fixed for its lifetime — a reused
// lane never restarts the CLI, so its launch flags never change. The unified
// implement modal reads it to decide whether "Continue in <Frame>" may keep
// the autonomous mode, which only holds when the live session already carries
// those flags.
const launchedAutonomousLanes = new Map(); // Map<terminalId, boolean>

// Lanes a full-auto run (`spec.auto`) was dispatched to (full-auto-spec-flow).
// The next-action bar locks on these only, so an idle Spec Creator lane that
// handed off — or never did — can never leave the button stuck. Cleared with
// the terminal, like launchedAutonomousLanes.
const fullAutoLanes = new Set(); // Set<terminalId>

/**
 * Initialize with the MultiTerminalUI instance.
 */
function init(ui) {
  multiTerminalUI = ui;

  // Spec-lane activity feed for the spec surfaces (next-action bars).
  // Derived state only: every signal re-computes getSpecLaneInfo from the
  // live laneStatus + open-terminal set, so a crashed agent or a closed
  // Frame can never leave a stale "busy" hanging — there is no stored
  // busy flag to forget to clear.
  laneStatus.onChange((terminalId) => {
    for (const [slug, laneId] of specLanes) {
      if (laneId === terminalId) _notifySpecLane(slug);
    }
    const instance = multiTerminalUI.getManager().getTerminal(terminalId);
    const a = instance && instance.state.assignment;
    if (a && a.kind === 'task') _notifyTaskLane(a.ref);
    if (a && a.kind === 'brief') _notifyBriefLane(a.ref);
  });
  ipcRenderer.on(IPC.SPEC_DATA, (event, { specs }) => _onSpecData(specs));
  ipcRenderer.on(IPC.TERMINAL_DESTROYED, (event, { terminalId }) => {
    launchedAutonomousLanes.delete(terminalId);
    fullAutoLanes.delete(terminalId);
    specCreatorLanes.delete(terminalId);
    for (const [slug, laneId] of specLanes) {
      if (laneId === terminalId) _notifySpecLane(slug);
    }
    // The terminal (and its assignment) is already gone, so the task it
    // carried can't be looked up — broadcast a wildcard re-render instead.
    _notifyTaskLane(null);
    _notifyBriefLane(null);
  });
}

/**
 * The machine note for a lane of a server workspace, from that workspace's
 * Frame Server; null for a local lane, a server terminal outside a workspace
 * (home, the server's main), and whenever the server has none to give.
 */
async function _machineNoteFor(terminalId) {
  if (!isServerTerminalId(terminalId)) return null;
  const lane = multiTerminalUI.getManager().getTerminal(terminalId);
  const workspaceId = lane && lane.state ? lane.state.workspaceId : null;
  if (!workspaceId || workspaceId === 'main') return null;
  try {
    const res = await ipcRenderer.invoke(IPC.WORKSPACE_MACHINE_NOTE, { id: workspaceId });
    return res && typeof res.note === 'string' ? res.note : null;
  } catch (_) {
    return null; // the prompt goes without it
  }
}

/**
 * Deliver a prompt to an agent in a lane.
 *
 * @param {object} opts
 * @param {string|null} [opts.terminalId]  - existing lane to target
 * @param {boolean}     [opts.createNew]   - create a new Frame instead
 * @param {string|null} [opts.toolId]      - AI CLI to start if none is
 *                                           running (default: current tool)
 * @param {string}      opts.prompt        - text to inject when ready
 * @param {object|null} [opts.assignment]  - { kind: 'task'|'spec'|'brief', label, ref, purpose? } (purpose: a brief lane's 'discuss' | 'shape')
 * @param {string[]}    [opts.launchFlags] - flags appended to the CLI launch
 *                                           line; only apply when this
 *                                           dispatch starts the agent itself
 * @param {string|null} [opts.flagsDroppedNote] - appended to the prompt when
 *                                           the CLI refused those flags and
 *                                           was relaunched bare
 * @returns {Promise<{success: boolean, terminalId: string|null, error: string|null}>}
 */
async function dispatch({ terminalId = null, createNew = false, toolId = null, prompt, assignment = null, enter = true, launchFlags = null, flagsDroppedNote = null } = {}) {
  if (!multiTerminalUI) {
    return _fail(null, 'Terminal system is not ready yet');
  }
  if (!prompt) {
    return _fail(null, 'Nothing to dispatch — empty prompt');
  }

  // ── Resolve the target lane ──────────────────────────────
  let targetId = terminalId;
  if (createNew) {
    try {
      targetId = await multiTerminalUI.createTerminalForCurrentProject();
    } catch (err) {
      console.error('agentDispatch: terminal creation failed', err);
      targetId = null;
    }
    if (!targetId) {
      const max = multiTerminalUI.getManager().maxTerminals;
      return _fail(null, `Could not create a new terminal — maximum (${max}) may be reached for this project`);
    }
  } else {
    if (!targetId || !multiTerminalUI.getManager().getTerminal(targetId)) {
      return _fail(null, 'Target terminal is no longer open');
    }
  }

  // Land the user in the terminal so they watch the dispatch arrive. The
  // orchestrator passes enter:false when fanning out several workers at once,
  // so the view doesn't jump into each spawned lane.
  if (enter) multiTerminalUI.enterLane(targetId);

  // ── Ensure an agent is running there ─────────────────────
  // Set when the CLI refused the launch flags and came up bare — the prompt
  // is told so it doesn't promise a mode this session cannot deliver.
  let flagsDropped = false;
  const { agentName } = laneStatus.getStatus(targetId);
  if (!agentName) {
    // A Chief is only ever started as a Chief: the plain CLI there would not
    // be connected to Frame. Its agent exited since the caller picked it.
    const target = multiTerminalUI.getManager().getTerminal(targetId);
    if (target && target.state.lead) {
      return _fail(targetId, 'The Chief is not running — press Start Chief first');
    }
    // Lazy-required to avoid load-order coupling with the sidebar wiring.
    const aiToolSelector = require('./aiToolSelector');
    const currentTool = aiToolSelector.getCurrentTool();
    const chosenToolId = toolId || (currentTool ? currentTool.id : null);
    if (!chosenToolId) {
      return _fail(targetId, 'No AI CLI selected');
    }

    // Pre-flight: confirm the CLI is installed before sending anything —
    // otherwise the lane shows "command not found" and the prompt is lost.
    let check;
    try {
      const lane = multiTerminalUI.getManager().getTerminal(targetId);
      check = await ipcRenderer.invoke(IPC.CHECK_AI_TOOL_AVAILABLE, {
        toolId: chosenToolId,
        projectPath: state.getProjectPath(),
        // Server workspaces check the CLI on the server (server-workspaces).
        workspaceId: (lane && lane.state && lane.state.workspaceId) || 'main',
        launchFlags
      });
    } catch (err) {
      console.error('agentDispatch: CLI availability check failed', err);
      return _fail(targetId, 'Could not verify AI CLI availability');
    }
    if (!check || !check.available) {
      const name = (check && check.name) || chosenToolId;
      const where = check && check.onServer ? `on ${check.onServer === true ? 'the server' : check.onServer}` : 'on your system';
      const why = check && check.reason === 'server'
        ? `could not reach the server (${check.error || 'not connected'})`
        : check && check.reason === 'timeout'
          ? 'availability check timed out — try again'
          : check && check.reason === 'spawn-error'
            ? 'could not run the probe shell'
            : `not found ${where} — install it and sign in there`;
      return _fail(targetId, `${name} CLI: ${why}`);
    }

    // Subscribe before sending the start command — a fast CLI could reach
    // its input box between "send" and "listen" and we'd miss the event.
    const readyPromise = _waitForAgentReady(targetId);
    // ui.sendCommand auto-enters the lane when on the board; the orchestrator
    // (enter:false) must not switch the view, so send via the raw manager.
    if (enter) {
      multiTerminalUI.sendCommand(check.resolvedCommand, targetId);
    } else {
      multiTerminalUI.getManager().sendCommand(check.resolvedCommand, targetId);
    }

    let ready = await readyPromise;

    // A launch that carried flags and never came up is most likely the CLI
    // rejecting one of them — `--permission-mode auto` needs an eligible
    // account, an enabled org and a recent enough model, and none of that
    // can be probed from out here (the CLI documents no pre-flight check).
    // So the flags are treated as best-effort: retry bare, once. The guard
    // is that no agent process is in the foreground — a merely slow CLI is
    // already detected by name, so this only fires when the launch died.
    if (!ready && launchFlags && launchFlags.length && !laneStatus.getStatus(targetId).agentName) {
      const bareReady = _waitForAgentReady(targetId);
      if (enter) {
        multiTerminalUI.sendCommand(check.bareCommand || check.resolvedCommand, targetId);
      } else {
        multiTerminalUI.getManager().sendCommand(check.bareCommand || check.resolvedCommand, targetId);
      }
      ready = await bareReady;
      if (ready) {
        flagsDropped = true;
        notify.info('Autonomous permissions were refused by this CLI — continuing in guided mode (same loop and report, paced by the CLI’s own prompts)');
      }
    }

    if (!ready) {
      return _fail(targetId, `${check.name || chosenToolId} didn't become ready — prompt not sent`);
    }

    // The CLI actually launched and reached ready — that is an agent run.
    // Main normalizes the tool id to the registry enum before sending.
    ipcRenderer.send(IPC.ANALYTICS_TRACK, 'agent_run_started', { tool: chosenToolId });

    // This dispatch started the session. Record whether it carried the
    // autonomous permission flags and the CLI kept them (didn't come up
    // bare) — that pins the lane as autonomous-launched for its lifetime.
    if (launchFlags && launchFlags.length && !flagsDropped) {
      launchedAutonomousLanes.set(targetId, true);
    }
  }

  // ── Inject ───────────────────────────────────────────────
  if (typeof window.terminalSendPromptThenEnter !== 'function') {
    return _fail(targetId, 'Terminal input bridge not available');
  }
  // A lane on a Frame Server shares its machine with other agents: the server
  // says what this agent should know about it (server-memory-and-test-load).
  // A local lane is never asked about, so its prompt is exactly what it was.
  const machineNote = await _machineNoteFor(targetId);
  window.terminalSendPromptThenEnter(
    withNote(flagsDropped && flagsDroppedNote ? `${prompt}\n\n${flagsDroppedNote}` : prompt, machineNote),
    targetId
  );

  // Label the lane with what it's now working on — most recent dispatch
  // wins. Failed dispatches above never relabel.
  if (assignment) {
    multiTerminalUI.getManager().setAssignment(targetId, assignment);
  }

  return { success: true, terminalId: targetId, error: null };
}

/**
 * Start the default agent (the active AI tool) from the sidebar shortcut —
 * a prompt-less launch, unlike dispatch() which delivers a prompt.
 *
 * Context decides the target:
 *   - In the Terminals section the focused terminal is the target. If it's
 *     idle the agent starts right there — in place, without pulling the user
 *     out of Overview; if it's busy (a live agent or a foreground process)
 *     the user is asked whether to open a new terminal or kill this one and
 *     start fresh. A focused Chief is started as a Chief, and a running one
 *     is left alone (chiefLane.handleStart).
 *   - Anywhere else (Home / any other surface) it always opens a new one.
 */
async function startDefaultAgent() {
  if (!multiTerminalUI) {
    notify.error('Terminal system is not ready yet');
    return;
  }
  if (!state.getProjectPath()) {
    notify.error('Open a project first');
    return;
  }

  const manager = multiTerminalUI.getManager();
  const focusedId = manager.activeTerminalId;
  const onFrames = multiTerminalUI.isViewingFrame() && focusedId && manager.getTerminal(focusedId);

  if (!onFrames) {
    _startAgentInNewFrame();
    return;
  }

  if (require('./chiefLane').handleStart(focusedId)) return;

  const s = laneStatus.getStatus(focusedId);
  const idle = !s.agentName && s.status === 'idle';
  if (idle) {
    _startAgentIn(focusedId);
    return;
  }

  // Focused Frame is busy — let the user decide rather than clobbering it.
  const choice = await _askNewOrRestart(_laneName(focusedId), !!s.agentName);
  if (choice === 'cancel') return;
  if (choice === 'restart') manager.closeTerminal(focusedId, { reason: '"Kill & restart here" chosen when starting an agent' });
  _startAgentInNewFrame();
}

// Start the active tool's CLI in an existing lane. `fresh` allows a newly
// spawned shell a beat to accept input before the command is typed.
function _startAgentIn(terminalId, { fresh = false } = {}) {
  // A terminal that was just created has to be shown. An existing one, while
  // the Terminals section is already on screen, is visible where it is — so
  // navigating would only drag the user out of Overview's side-by-side view
  // to somewhere they already are.
  if (fresh || !multiTerminalUI.isViewingFrame()) multiTerminalUI.enterLane(terminalId);
  const aiToolSelector = require('./aiToolSelector');
  const startCommand = aiToolSelector.getStartCommand();
  if (!startCommand) {
    notify.error('No AI CLI selected');
    return;
  }
  const currentTool = aiToolSelector.getCurrentTool();
  const toolId = currentTool ? currentTool.id : null;
  setTimeout(() => {
    _trackAgentRunWhenReady(terminalId, toolId);
    multiTerminalUI.sendCommand(startCommand, terminalId);
  }, fresh ? 800 : 50);
}

// `agent_run_started` means the CLI came up — the bar dispatch() already
// holds it to. Typing a start command proves nothing when the CLI is not
// installed. Call before sending: a fast CLI can reach its input box between
// "send" and "listen". A custom CLI is never recognized as an agent by
// laneStatus, so it cannot be seen coming up and counts on launch.
function _trackAgentRunWhenReady(terminalId, toolId) {
  const track = () => ipcRenderer.send(IPC.ANALYTICS_TRACK, 'agent_run_started', { tool: toolId });
  if (!laneStatus.KNOWN_AGENTS.has(toolId)) {
    track();
    return;
  }
  _waitForAgentReady(terminalId).then((ready) => { if (ready) track(); });
}

async function _startAgentInNewFrame() {
  let id = null;
  try {
    id = await multiTerminalUI.createTerminalForCurrentProject();
  } catch (err) {
    console.error('agentDispatch: terminal creation failed', err);
  }
  if (!id) {
    const max = multiTerminalUI.getManager().maxTerminals;
    notify.error(`Could not create a new terminal — maximum (${max}) may be reached for this project`);
    return;
  }
  _startAgentIn(id, { fresh: true });
}

/**
 * Resume a Claude Code session from the sessions list.
 *
 * Always in a NEW terminal. The old path handed `claude --resume <id>` to
 * whichever terminal had focus; when that terminal is already running Claude
 * — the normal case — the text landed in Claude's prompt as a message and
 * nothing resumed (sessions-from-transcripts spec).
 *
 * The command comes from the Claude tool entry rather than the active tool:
 * these are Claude Code transcripts, so Codex or Gemini cannot resume them.
 */
async function resumeClaudeSession(sessionId) {
  if (!state.getProjectPath()) {
    notify.error('Open a project first');
    return;
  }
  await resumeAgentSession('claude', sessionId, { projectPath: state.getProjectPath(), focus: true });
}

// How each CLI resumes a session by id. The binary comes from the tool's own
// entry, never the active tool: a Codex transcript only Codex can resume.
const RESUME_ARGS = {
  claude: (id) => `--resume ${id}`,
  codex: (id) => `resume ${id}`
};

/**
 * Resume a Claude Code or Codex session in a new terminal of `projectPath`
 * (explicit, not "current": a restore keeps going if the user switches
 * project meanwhile). Used by the sessions list and by relaunch restore.
 *
 * @param {'claude'|'codex'} tool
 * @param {string} sessionId - UUID; it reaches a command line
 * @param {{projectPath: string, cwd?: string|null, name?: string|null, focus?: boolean, workspaceId?: string|null}} opts
 *   workspaceId: the workspace the terminal joins (workspaces spec); omitted =
 *   the selected one when `projectPath` is current, else main
 * @returns {Promise<string|null>} the new terminal's id, or null
 */
async function resumeAgentSession(tool, sessionId, { projectPath, cwd = null, name = null, focus = false, workspaceId = null } = {}) {
  if (!multiTerminalUI) {
    notify.error('Terminal system is not ready yet');
    return null;
  }
  if (!RESUME_ARGS[tool] || !projectPath) return null;
  // The id reaches a command line, so it must be exactly what the CLIs name
  // their transcripts — a UUID, nothing else.
  if (!/^[0-9a-fA-F-]{36}$/.test(String(sessionId || ''))) {
    notify.error('That session has an unreadable id and cannot be resumed');
    return null;
  }

  const aiToolSelector = require('./aiToolSelector');
  const tools = aiToolSelector.getAvailableTools() || {};
  const command = (tools[tool] && tools[tool].command) || tool;

  const manager = multiTerminalUI.getManager();
  let id = null;
  try {
    // No cwd → the terminal manager picks the workspace's folder.
    id = await manager.createTerminal({ projectPath, cwd: cwd || undefined, workspaceId: workspaceId || undefined });
  } catch (err) {
    console.error('agentDispatch: terminal creation failed', err);
  }
  if (!id) {
    notify.error(`Could not create a new terminal — maximum (${manager.maxTerminals}) may be reached for this workspace`);
    return null;
  }

  if (name) manager.renameTerminal(id, name);
  if (focus) multiTerminalUI.enterLane(id);
  // Same settle a freshly spawned shell gets before the Start button types.
  setTimeout(() => {
    _trackAgentRunWhenReady(id, tool);
    multiTerminalUI.sendCommand(`${command} ${RESUME_ARGS[tool](sessionId)}`, id);
  }, 800);
  return id;
}

// "Open a new Frame / Kill & restart here" — asked when the focused Frame is
// busy. Resolves 'new' | 'restart' | 'cancel'; opening a new Frame is the
// safe default (never silently kills running work).
function _askNewOrRestart(frameName, hasAgent) {
  return new Promise((resolve) => {
    const what = hasAgent ? 'a running agent' : 'a running process';
    const overlay = document.createElement('div');
    overlay.className = 'spec-modal-overlay';
    overlay.innerHTML = `
      <div class="spec-modal" role="dialog" aria-modal="true" aria-labelledby="launch-lane-title">
        <h3 id="launch-lane-title">This terminal is busy</h3>
        <p><strong>${escapeHtml(frameName)}</strong> already has ${what}. Where should the agent start?</p>
        <div class="spec-modal-actions">
          <button type="button" class="btn btn-secondary launch-restart">Kill &amp; restart here</button>
          <button type="button" class="btn btn-primary launch-new-frame">Open a new terminal</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const done = (choice) => {
      overlay.remove();
      resolve(choice);
    };
    overlay.querySelector('.launch-new-frame').addEventListener('click', () => done('new'));
    overlay.querySelector('.launch-restart').addEventListener('click', () => done('restart'));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) done('cancel');
    });
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done('cancel');
    });
    setTimeout(() => overlay.querySelector('.launch-new-frame').focus(), 30);
  });
}

// ─── Spec lane assignments ──────────────────────────────────
//
// Which lane each spec (slug) is working in. Functional state, kept
// separate from the presentation label on terminal state: a later task
// dispatch may overwrite a lane's label while the spec assignment must
// survive. Session-scoped — persistence across restarts is out of scope.

const specLanes = new Map(); // Map<slug, terminalId>

/**
 * Run a spec command in the spec's assigned lane — or a new Frame.
 *
 * First run (or assigned lane closed): creates a new Frame, no question.
 * Assigned lane alive: always asks "Continue in <Frame> / Open a new
 * Frame". Prompt staging is unchanged: BUILD_SPEC_COMMAND_FILE writes the
 * full prompt under .frame/runtime/prompts/ and we dispatch the short
 * read-this-file instruction it returns.
 *
 * @param {object} opts
 * @param {string} opts.slug     - spec slug
 * @param {string} [opts.title]  - spec title (modal copy only)
 * @param {string} opts.command  - e.g. 'spec.plan', 'spec.implement'
 * @returns {Promise<{success: boolean, terminalId: string|null, error: string|null}>}
 */
// ─── Where spec work runs (spec-in-workspace) ─────────────────
//
// Specs live in workspaces: a spec's lanes run in the workspace that holds
// it, so its prompt, cwd and hooks all point at that worktree. Before a
// command is staged, the spec's workspace (or main) is selected — terminals
// open in the selected workspace's folder.

/**
 * The selected workspace's id, sent with BUILD_SPEC_COMMAND_FILE: for a
 * server workspace the prompt is staged on the server (server-specs).
 */
function _selectedWorkspaceId() {
  const ws = state.getWorkspace();
  return ws && ws.id !== state.MAIN_WORKSPACE_ID ? ws.id : null;
}

/** Select the checkout a spec lives in; returns its root (main = projectPath). */
async function _selectSpecWorkspace(projectPath, slug) {
  let spec = null;
  try {
    spec = await ipcRenderer.invoke(IPC.GET_SPEC, { projectPath, slug });
  } catch (_) { /* unknown spec — stays where the user is */ }
  if (!spec) return state.getWorkspaceRoot() || projectPath;
  const ws = spec.workspace;
  const current = state.getWorkspace();
  const section = require('./workspaceSection');
  if (ws && (!current || current.id !== ws.id)) {
    section.select({ id: ws.id, path: ws.root, name: ws.name, branch: ws.branch });
  } else if (!ws && current && current.id !== state.MAIN_WORKSPACE_ID) {
    section.select(null);
  }
  return ws ? ws.root : projectPath;
}

/**
 * The workspace a new spec is written in: the selected one, or — from main —
 * a new workspace created for it (Conductor's model, spec-in-workspace D2).
 * Its setup script runs alongside, without an agent. Returns the root, or
 * null when no workspace could be made (not a git repo, git error).
 */
async function _workspaceForNewSpec(projectPath) {
  const current = state.getWorkspace();
  if (current && current.id !== state.MAIN_WORKSPACE_ID) return current.root;
  let result;
  try {
    result = await ipcRenderer.invoke(IPC.WORKSPACE_CREATE, { projectPath, from: 'new', origin: 'spec' });
  } catch (err) {
    result = { error: err.message };
  }
  if (!result || result.error) {
    notify.error(`Could not create a workspace for the spec: ${(result && result.error) || 'unknown error'}`);
    return null;
  }
  const section = require('./workspaceSection');
  await section.load();
  section.select(result.workspace);
  if (result.setupScript) {
    require('./newWorkspaceModal').runSetupThenAgent({ setupScript: result.setupScript, openAgent: false })
      .catch((err) => console.error('agentDispatch: setup for the spec workspace failed', err));
  }
  return result.workspace.path;
}

async function dispatchSpecCommand({ slug, title = null, command } = {}) {
  if (!multiTerminalUI) {
    return _fail(null, 'Terminal system is not ready yet');
  }
  const projectPath = state.getProjectPath();
  if (!projectPath) {
    return _fail(null, 'Open a project first');
  }

  const assignment = { kind: 'spec', label: `spec: ${slug}`, ref: slug };

  // The spec's own workspace (or main) — its lanes open there.
  await _selectSpecWorkspace(projectPath, slug);

  // spec.implement flips the ordering: the mode is chosen in the unified
  // modal *before* anything is staged, so the recorded implement_mode is what
  // getImplementLaunchFlags reads — a fresh autonomous dispatch carries its
  // flags on the first launch and the re-dispatch flow is unreachable.
  if (command === 'spec.implement') {
    const implementResult = await _dispatchImplement({ slug, title, projectPath, assignment });
    // A run this window started: its report comes to the front when it lands,
    // the way clicking View Report does. Armed on success only — a cancelled
    // modal has dispatched nothing to produce a report.
    if (implementResult && implementResult.success) reportSection.expectReport(slug, 'implement');
    return implementResult;
  }

  // Generate Plan and Resume Full Auto… open the flow modal first
  // (full-auto-spec-flow): step by step runs the phase as before, full auto
  // hands the rest of the spec to one new flagged session.
  if (command === 'spec.plan' || command === 'spec.auto') {
    return _dispatchWithFlowChoice({ slug, title, command, projectPath, assignment });
  }

  // Every other spec command keeps the stage-first + continue-or-new flow;
  // these never carry launch flags (BUILD_SPEC_COMMAND_FILE returns them for
  // spec.implement and spec.auto only), so _askContinueOrNew is unchanged here.
  return _dispatchStaged({ slug, title, command, projectPath, assignment });
}

// Stage a phase command and dispatch it to the spec's lane — after asking
// continue-or-new, unless the caller already knows the destination.
async function _dispatchStaged({ slug, title, command, projectPath, assignment, destination = null }) {
  let staged;
  try {
    staged = await ipcRenderer.invoke(IPC.BUILD_SPEC_COMMAND_FILE, {
      projectPath,
      slug,
      command,
      aiTool: 'claude-code',
      workspaceId: _selectedWorkspaceId()
    });
  } catch (err) {
    console.error('agentDispatch: prompt staging failed', err);
    staged = null;
  }
  if (!staged || !staged.success) {
    return _fail(null, 'Could not stage prompt: ' + ((staged && staged.error) || 'unknown error'));
  }

  const assignedId = _assignedLane(slug);

  let result;
  if (!assignedId) {
    result = await dispatch({ createNew: true, prompt: staged.instruction, assignment });
  } else if (destination) {
    result = await dispatch({
      terminalId: destination === 'continue' ? assignedId : null,
      createNew: destination !== 'continue',
      prompt: staged.instruction,
      assignment
    });
  } else {
    const choice = await _askContinueOrNew(_laneName(assignedId), title || slug);
    if (choice === 'cancel') {
      return { success: false, terminalId: null, error: null };
    }
    result = await dispatch({
      terminalId: choice === 'continue' ? assignedId : null,
      createNew: choice !== 'continue',
      prompt: staged.instruction,
      assignment
    });
  }

  if (result.success) {
    // New-Frame runs re-assign; the old lane is simply unassigned, not closed
    specLanes.set(slug, result.terminalId);
    _notifySpecLane(slug);
    // /spec.plan writes plan-report.html at the end of its run. Say so now, so
    // the report opens in the foreground rather than as a background chip.
    if (command === 'spec.plan') reportSection.expectReport(slug, 'plan');
  }
  return result;
}

// ─── Flow mode: step by step or full auto (full-auto-spec-flow) ───

async function _recordStatus(projectPath, slug, partial) {
  try {
    const res = await ipcRenderer.invoke(IPC.UPDATE_SPEC_STATUS, { projectPath, slug, partial });
    if (res && res.error) throw new Error(res.error);
    return true;
  } catch (err) {
    console.error('agentDispatch: recording spec status failed', err);
    return false;
  }
}

// The flow modal → record flow_mode → run. From Generate Plan, step by step
// is spec.plan as before; from Resume Full Auto…, step by step runs whatever
// the spec's current phase would run on its own button.
async function _dispatchWithFlowChoice({ slug, title, command, projectPath, assignment }) {
  let status = null;
  try {
    const spec = await ipcRenderer.invoke(IPC.GET_SPEC, { projectPath, slug });
    status = (spec && spec.status) || null;
  } catch (_) { /* no status — the modal defaults to step by step */ }
  const assignedId = _assignedLane(slug);
  const lane = assignedId ? getSpecLaneInfo(slug) : null;

  const choice = await flowModeModal.open({
    slug,
    title,
    current: command === 'spec.auto' ? FLOW_FULL_AUTO : (status && status.flow_mode) || null,
    lane,
    resume: command === 'spec.auto'
  });
  if (!choice) return { success: false, terminalId: null, error: null };

  if (choice.flow === FLOW_FULL_AUTO) {
    return _startFullAuto({ slug, title, projectPath, assignment, phase: status && status.phase });
  }

  if (!(await _recordStatus(projectPath, slug, { flow_mode: FLOW_STEP_BY_STEP }))) {
    return _fail(null, 'Could not record the flow mode');
  }
  const base = specNextAction.nextActionForPhase(status ? status.phase : 'specified');
  const next = command === 'spec.plan' ? 'spec.plan' : (base && base.command);
  if (!next) return { success: false, terminalId: null, error: null };
  if (next === 'spec.implement') {
    const r = await _dispatchImplement({ slug, title, projectPath, assignment });
    if (r && r.success) reportSection.expectReport(slug, 'implement');
    return r;
  }
  return _dispatchStaged({ slug, title, command: next, projectPath, assignment, destination: choice.destination });
}

/**
 * Start a full-auto run of a spec: record flow_mode and the autonomous
 * implement mode, stage `spec.auto`, and dispatch it to a new lane launched
 * with the autonomous permission flags. Used by the flow modal, by the live
 * trigger when a bound spec's agent records full auto (`_onSpecData`), and by
 * the Start button of the notice an unbound spec's switch shows
 * (`_offerFullAutoStart`).
 */
async function dispatchFullAuto({ slug, title = null } = {}) {
  if (!multiTerminalUI) return _fail(null, 'Terminal system is not ready yet');
  const projectPath = state.getProjectPath();
  if (!projectPath) return _fail(null, 'Open a project first');
  await _selectSpecWorkspace(projectPath, slug);
  let phase = null;
  try {
    const spec = await ipcRenderer.invoke(IPC.GET_SPEC, { projectPath, slug });
    phase = (spec && spec.status && spec.status.phase) || null;
  } catch (_) { /* phase unknown — expect both reports */ }
  const assignment = { kind: 'spec', label: `spec: ${slug}`, ref: slug };
  return _startFullAuto({ slug, title, projectPath, assignment, phase });
}

async function _startFullAuto({ slug, projectPath, assignment, phase }) {
  // Marked before the status write below: that write reaches _onSpecData as a
  // full-auto transition on a bound slug, and must not start a second run.
  fullAutoStarted.add(slug);
  const result = await _startFullAutoRun({ slug, projectPath, assignment, phase });
  if (!result || !result.success) fullAutoStarted.delete(slug);
  return result;
}

async function _startFullAutoRun({ slug, projectPath, assignment, phase }) {
  // Recorded before staging, like implement_mode in _dispatchImplement: the
  // run's implement phase resolves the autonomous mode from status.json.
  if (!(await _recordStatus(projectPath, slug, { flow_mode: FLOW_FULL_AUTO, implement_mode: 'autonomous' }))) {
    return _fail(null, 'Could not record full auto');
  }
  ipcRenderer.send(IPC.ANALYTICS_TRACK, 'implement_mode_selected', { mode: 'autonomous' });

  let staged;
  try {
    staged = await ipcRenderer.invoke(IPC.BUILD_SPEC_COMMAND_FILE, {
      projectPath,
      slug,
      command: 'spec.auto',
      aiTool: 'claude-code',
      workspaceId: _selectedWorkspaceId()
    });
  } catch (err) {
    console.error('agentDispatch: full-auto staging failed', err);
    staged = null;
  }
  if (!staged || !staged.success) {
    return _fail(null, 'Could not stage prompt: ' + ((staged && staged.error) || 'unknown error'));
  }

  const launchFlags = staged.launchFlags || null;
  const flagsDroppedNote = launchFlags && launchFlags.length
    ? 'Frame note: this CLI refused the autonomous permission flags, so this '
      + 'full-auto run continues without them. Keep the plan and tasks phases '
      + 'exactly as full auto describes (no questions), and run the implement '
      + 'phase in guided mode — the same task-by-task loop, report and one '
      + 'commit per task, paced by the CLI’s own permission prompts. Do not ask '
      + 'to re-dispatch.'
    : null;

  // Always a new lane: a running session cannot gain the permission flags.
  const result = await dispatch({
    createNew: true,
    prompt: staged.instruction,
    assignment,
    launchFlags,
    flagsDroppedNote
  });
  if (result.success) {
    fullAutoLanes.add(result.terminalId);
    specLanes.set(slug, result.terminalId);
    _notifySpecLane(slug);
    if (!phase || phase === 'specified') reportSection.expectReport(slug, 'plan');
    reportSection.expectReport(slug, 'implement');
  }
  return result;
}

// The spec.implement path: modal → record implement_mode → stage → dispatch.
// The order matters — recording the mode before staging is exactly what lets
// the launch flags derive from the user's actual choice rather than a guess.
async function _dispatchImplement({ slug, title, projectPath, assignment }) {
  const assignedId = _assignedLane(slug);

  // Resolve the hint for the modal's preselection; a live lane feeds the
  // destination section and the autonomous-Continue gate.
  let hint = null;
  try {
    const spec = await ipcRenderer.invoke(IPC.GET_SPEC, { projectPath, slug });
    hint = (spec && spec.implementHint) || null;
  } catch (_) { /* no hint — the modal defaults to step-by-step */ }
  const lane = assignedId ? getSpecLaneInfo(slug) : null;

  const choice = await implementModeModal.open({ slug, title, hint, lane });
  // Cancel writes nothing and dispatches nothing.
  if (!choice) {
    return { success: false, terminalId: null, error: null };
  }

  // Which mode people actually pick is a product question the spec flow
  // cannot answer from the filesystem: autonomous runs are launched
  // elsewhere, so status.json alone under-counts them.
  ipcRenderer.send(IPC.ANALYTICS_TRACK, 'implement_mode_selected', { mode: choice.mode });

  // Record the chosen mode *before* staging so the flags follow the choice.
  try {
    const res = await ipcRenderer.invoke(IPC.UPDATE_SPEC_STATUS, {
      projectPath,
      slug,
      partial: { implement_mode: choice.mode }
    });
    if (res && res.error) throw new Error(res.error);
  } catch (err) {
    console.error('agentDispatch: recording implement_mode failed', err);
    return _fail(null, 'Could not record the implement mode');
  }

  let staged;
  try {
    staged = await ipcRenderer.invoke(IPC.BUILD_SPEC_COMMAND_FILE, {
      projectPath,
      slug,
      command: 'spec.implement',
      aiTool: 'claude-code',
      workspaceId: _selectedWorkspaceId()
    });
  } catch (err) {
    console.error('agentDispatch: prompt staging failed', err);
    staged = null;
  }
  if (!staged || !staged.success) {
    return _fail(null, 'Could not stage prompt: ' + ((staged && staged.error) || 'unknown error'));
  }

  // Only the autonomous mode yields flags. If the CLI refuses them the run
  // doesn't stall — it falls back to guided (same loop, report and commits,
  // paced by the CLI's own prompts) and says so.
  const launchFlags = staged.launchFlags || null;
  const flagsDroppedNote = launchFlags && launchFlags.length
    ? 'Frame note: this CLI refused the permission flags the autonomous mode '
      + 'needs, so this run continues in guided mode — the same task-by-task '
      + 'loop, report-data.json/report and one commit per task, paced by the '
      + 'CLI’s own permission prompts instead of pre-granted ones. Run the '
      + 'guided loop; do not ask to re-dispatch.'
    : null;

  // Destination from the modal. When there is no live lane the modal already
  // forced 'new'; a stale assignedId (lane closed between reads) also falls
  // through to a new Frame.
  const useContinue = choice.destination === 'continue' && !!assignedId;
  const result = await dispatch({
    terminalId: useContinue ? assignedId : null,
    createNew: !useContinue,
    prompt: staged.instruction,
    assignment,
    launchFlags,
    flagsDroppedNote
  });

  if (result.success) {
    specLanes.set(slug, result.terminalId);
    _notifySpecLane(slug);
  }
  return result;
}

// ─── New Spec: the launcher path ────────────────────────────
//
// `spec.new` is the one command that runs before its spec exists, so it
// cannot go through dispatchSpecCommand: there is no slug to stage against,
// no assigned lane to look up, and nothing to label the lane after. The lane
// carries this transient name until the agent writes the folder and the
// SPEC_DATA subscription relabels it to the standard `spec: <slug>`.
const SPEC_CREATOR_LANE_NAME = 'Spec Creator';

// Lanes launched by dispatchSpecNew that have not yet produced a spec, with
// the default name to restore once one appears. This is the outstanding-launch
// marker: membership means "Frame started this run and is waiting for its
// slug". Session-scoped, like specLanes.
const specCreatorLanes = new Map(); // Map<terminalId, {defaultName: string}>

// Slugs seen in the last SPEC_DATA push, and the project they belong to. The
// diff against these is what identifies a newly created spec; the project is
// tracked with them so switching projects reseeds rather than reporting every
// spec in the new project as new.
let knownSpecSlugs = null;
let knownSpecProject = null;
// The same push's entries by slug (full-auto-spec-flow): the full-auto
// trigger diffs each spec's flow_mode against its previous entry.
let knownSpecEntries = null; // Map<slug, entry>
// Slugs a full-auto run was started for in this session, so a repeated push
// of the same transition can never launch a second flagged lane.
const fullAutoStarted = new Set();
// Slugs the "set to full auto — Start the run?" notice was shown for in this
// session (full-auto-start-for-outside-written-specs): at most one notice per
// spec per session. Never cleared, like fullAutoStarted.
const fullAutoOffered = new Set();

/** Still open, and still carrying the transient name we gave it. */
function _isSpecCreatorLane(terminalId) {
  const instance = multiTerminalUI.getManager().getTerminal(terminalId);
  if (!instance) return false;
  const s = instance.state;
  return (s.customName || s.name) === SPEC_CREATOR_LANE_NAME;
}

/**
 * A new slug appeared — attach it to the lane that produced it.
 *
 * The single-live-lane rule: bind only when exactly one spec appeared and
 * exactly one Spec Creator lane is waiting. Zero or several on either side and
 * the slug stays unbound, so "Generate Plan" opens a new Frame as it does for
 * any first run. That degrades to the unbound behavior rather than to a wrong
 * binding, which is the whole point — two concurrent creations must not guess.
 */
function _onSpecData(specs) {
  const projectPath = state.getProjectPath();
  const incoming = new Set((specs || []).map((s) => s && s.slug).filter(Boolean));
  const previous = knownSpecProject === projectPath ? knownSpecSlugs : null;
  const previousEntries = knownSpecProject === projectPath ? knownSpecEntries : null;
  knownSpecSlugs = incoming;
  knownSpecProject = projectPath;
  knownSpecEntries = new Map((specs || []).filter((s) => s && s.slug).map((s) => [s.slug, s]));

  if (previousEntries) _startFullAutoOnTransition(previousEntries, knownSpecEntries);

  // The opening snapshot has nothing to diff against: every spec in it already
  // existed, so none of them is "newly created".
  if (!previous || !specCreatorLanes.size) return;

  const appeared = [...incoming].filter((slug) => !previous.has(slug));
  if (appeared.length !== 1) return;

  const waiting = [...specCreatorLanes.keys()].filter(_isSpecCreatorLane);
  if (waiting.length !== 1) return;

  _bindSpecCreatorLane(waiting[0], appeared[0]);
}

/**
 * A spec switched to full auto while this window watched — see
 * specFlow.fullAutoTransitionAction. Bound to a lane here (the agent that
 * wrote it was started by New spec): start the run (full-auto-spec-flow).
 * Not bound (a `/spec.new` typed in another session, a pull, another
 * window): ask with a notice instead (full-auto-start-for-outside-written-
 * specs) — a file write alone never launches a flagged session, the click
 * does. A project opened or switched to has no previous entries, so neither.
 */
function _startFullAutoOnTransition(previousEntries, nextEntries) {
  const projectPath = state.getProjectPath();
  for (const [slug, next] of nextEntries) {
    const action = fullAutoTransitionAction(previousEntries.get(slug) || null, next, {
      bound: !!_assignedLane(slug),
      started: fullAutoStarted.has(slug),
      offered: fullAutoOffered.has(slug)
    });
    const title = next.title || slug;
    if (action === FULL_AUTO_OFFER) {
      fullAutoOffered.add(slug);
      _offerFullAutoStart({ slug, title, projectPath });
      continue;
    }
    if (action !== FULL_AUTO_START) continue;
    // _startFullAuto marks the slug and unmarks it when the run never
    // started, so Resume Full Auto… can retry.
    dispatchFullAuto({ slug, title })
      .catch((err) => {
        console.error('agentDispatch: full-auto start failed', err);
        fullAutoStarted.delete(slug);
        notify.error('Could not start the full-auto run');
      });
  }
}

/**
 * The notice for an unbound spec's switch to full auto: "<title> is set to
 * full auto. Start the run?" with Start and Not now. It stays until answered
 * (or until a later toast replaces it — then, as after Not now, the spec's
 * page still offers Resume Full Auto…).
 *
 * Start re-checks at the click what the offer assumed (specFlow.
 * canStartOfferedRun): same project — dispatchFullAuto reads the current one —
 * no run started this session, and still a run to resume with none live.
 * Then it is exactly Resume Full Auto…'s launch, dispatchFullAuto; otherwise
 * nothing starts and the user is told so.
 */
function _offerFullAutoStart({ slug, title, projectPath }) {
  notify.info(`${title} is set to full auto. Start the run?`, {
    sticky: true,
    dismissLabel: 'Not now',
    action: {
      label: 'Start',
      onClick: () => {
        const lane = getSpecLaneInfo(slug);
        const startable = canStartOfferedRun({
          entry: knownSpecEntries ? knownSpecEntries.get(slug) || null : null,
          sameProject: state.getProjectPath() === projectPath && knownSpecProject === projectPath,
          started: fullAutoStarted.has(slug),
          laneAlive: !!(lane && lane.fullAuto)
        });
        if (!startable) {
          notify.info(`Nothing started — ${title} is already running, or no longer waiting to start.`);
          return;
        }
        dispatchFullAuto({ slug, title })
          .catch((err) => {
            console.error('agentDispatch: full-auto start from the notice failed', err);
            fullAutoStarted.delete(slug);
            notify.error('Could not start the full-auto run');
          });
      }
    }
  });
}

function _bindSpecCreatorLane(terminalId, slug) {
  const entry = specCreatorLanes.get(terminalId);
  specCreatorLanes.delete(terminalId);

  const manager = multiTerminalUI.getManager();
  // "Spec Creator" names a transient state, not an identity: once status.json
  // exists this is an ordinary spec lane, so the transient name comes off and
  // the standard assignment chip goes on — exactly what dispatchSpecCommand
  // leaves behind for every other spec.
  const instance = manager.getTerminal(terminalId);
  if (instance && entry) {
    instance.state.customName = null;
    instance.state.name = entry.defaultName;
  }
  manager.setAssignment(terminalId, { kind: 'spec', label: `spec: ${slug}`, ref: slug });

  specLanes.set(slug, terminalId);
  _notifySpecLane(slug);
}

/**
 * Hand the user's free-form text to the standard `spec.new` flow.
 *
 * Creates no spec folder — the agent derives the slug, creates the directory
 * and authors both files. The staged prompt under `.frame/runtime/prompts/`
 * is what survives a failed or abandoned run, so the text is never lost even
 * when nothing else is written.
 *
 * Resolves at the hand-off — the prompt is staged and the lane is open and
 * named — not when the agent finishes booting. `success` therefore means "this
 * run is the lane's now", which is what the caller needs in order to get out
 * of the way.
 *
 * @param {string} description - the user's text, verbatim
 * @returns {Promise<{success: boolean, terminalId: string|null, error: string|null}>}
 */
async function dispatchSpecNew(description) {
  if (!multiTerminalUI) {
    return _fail(null, 'Terminal system is not ready yet');
  }
  const projectPath = state.getProjectPath();
  if (!projectPath) {
    return _fail(null, 'Open a project first');
  }
  const text = String(description || '').trim();
  if (!text) {
    return _fail(null, 'Nothing to dispatch — describe the spec first');
  }

  // The spec is written inside a workspace (spec-in-workspace): the selected
  // one, or a new one when the user is on main.
  const root = await _workspaceForNewSpec(projectPath);
  if (!root) return _fail(null, 'A spec needs a workspace — this project could not get one');

  let staged;
  try {
    staged = await ipcRenderer.invoke(IPC.BUILD_SPEC_COMMAND_FILE, {
      projectPath,
      slug: null,
      command: 'spec.new',
      aiTool: 'claude-code',
      description: text,
      root,
      workspaceId: _selectedWorkspaceId()
    });
  } catch (err) {
    console.error('agentDispatch: spec.new staging failed', err);
    staged = null;
  }
  if (!staged || !staged.success) {
    return _fail(null, 'Could not stage prompt: ' + ((staged && staged.error) || 'unknown error'));
  }

  // Always a new lane — with no slug there is nothing to reuse a lane by, and
  // "continue where the last spec was written" is not a meaningful offer.
  // Created here rather than via dispatch({ createNew: true }) so the name is
  // in place before the CLI cold-start, instead of after up to 15s of "Frame 2".
  let terminalId;
  try {
    terminalId = await multiTerminalUI.createTerminalForCurrentProject();
  } catch (err) {
    console.error('agentDispatch: terminal creation failed', err);
    terminalId = null;
  }
  if (!terminalId) {
    const max = multiTerminalUI.getManager().maxTerminals;
    return _fail(null, `Could not create a new terminal — maximum (${max}) may be reached for this project`);
  }
  const manager = multiTerminalUI.getManager();
  const created = manager.getTerminal(terminalId);
  // Remember the name we are covering up: the lane goes back to it once the
  // spec exists and the standard assignment chip takes over.
  specCreatorLanes.set(terminalId, {
    defaultName: (created && created.state.name) || null
  });
  manager.renameTerminal(terminalId, SPEC_CREATOR_LANE_NAME);

  // Deliberately not awaited. dispatch() cold-starts the CLI and waits up to
  // AGENT_READY_TIMEOUT_MS for it to answer; awaiting that here kept the New
  // Spec modal on screen — covering the very lane the user should be watching
  // — until the agent happened to come up, with nothing but a disabled button
  // to explain the wait. The hand-off is done once the lane exists and carries
  // the prompt's destination; the lane is the progress surface from there, and
  // every downstream failure already toasts through _fail.
  dispatch({ terminalId, prompt: staged.instruction })
    .then((result) => {
      // A dispatch that never reached an agent leaves nothing to wait for —
      // drop the marker so it can't bind a spec someone else creates later.
      if (!result.success) specCreatorLanes.delete(terminalId);
    })
    .catch((err) => {
      console.error('agentDispatch: spec.new dispatch failed', err);
      specCreatorLanes.delete(terminalId);
      notify.error('Could not start the Spec Creator agent');
    });

  return { success: true, terminalId, error: null };
}

/**
 * Live info about the lane a spec is assigned to, or null when unassigned
 * (including: the lane was closed). Computed fresh on every call — never
 * cached.
 *
 * `busy` is true only while a *live* agent process owns the lane and is
 * working or blocked on an approval. The live-process requirement
 * (agentName) is the anti-stuck guard: a dead agent whose TUI remnants
 * still fool the buffer-tail classifier has no foreground process, so
 * busy drops to false and any disabled UI re-enables. All ambiguous
 * states fail open on purpose.
 */
function getSpecLaneInfo(slug) {
  const id = _assignedLane(slug);
  if (!id) return null;
  const s = laneStatus.getStatus(id);
  return {
    terminalId: id,
    name: _laneName(id),
    status: s.status,
    agentName: s.agentName,
    busy: !!s.agentName && (s.status === 'agent-working' || s.status === 'agent-approval'),
    // True only while a live agent owns a lane that was launched with the
    // autonomous flags intact — the modal's gate for allowing autonomous
    // "Continue". Requires agentName so a dead-but-remembered lane never
    // reports a session that no longer exists.
    launchedAutonomous: !!s.agentName && !!launchedAutonomousLanes.get(id),
    // True while a live agent owns the lane a full-auto run was dispatched
    // to — the next-action bar's full-auto lock (full-auto-spec-flow).
    fullAuto: !!s.agentName && fullAutoLanes.has(id)
  };
}

/**
 * Live info about the lane working on a task, or null. Unlike specs there
 * is no assignment map — the lane's own assignment metadata is the source,
 * so this scans open terminals. Same anti-stuck contract as specs: `busy`
 * requires a live agent process.
 */
function getTaskLaneInfo(taskId) {
  if (!multiTerminalUI || taskId == null) return null;
  const lane = multiTerminalUI.getManager().getTerminalStates(true)
    .find(t => t.assignment && t.assignment.kind === 'task' && t.assignment.ref === taskId);
  if (!lane) return null;
  const s = laneStatus.getStatus(lane.id);
  return {
    terminalId: lane.id,
    name: lane.customName || lane.name,
    status: s.status,
    agentName: s.agentName,
    busy: !!s.agentName && (s.status === 'agent-working' || s.status === 'agent-approval')
  };
}

/**
 * Live info about the lane discussing a Frame Cloud brief, or null. Brief
 * numbers are per project, so only the current project's lanes are read
 * (unlike tasks, whose ids are global). Same anti-stuck contract as tasks.
 */
function getBriefLaneInfo(number) {
  if (!multiTerminalUI || number == null) return null;
  const lane = multiTerminalUI.getManager().getTerminalStates()
    .find(t => t.assignment && t.assignment.kind === 'brief' && t.assignment.ref === number);
  if (!lane) return null;
  const s = laneStatus.getStatus(lane.id);
  return {
    terminalId: lane.id,
    name: lane.customName || lane.name,
    // A lane opened before Shape existed carries no purpose: it was a Discuss lane.
    purpose: lane.assignment.purpose || 'discuss',
    status: s.status,
    agentName: s.agentName,
    busy: !!s.agentName && (s.status === 'agent-working' || s.status === 'agent-approval')
  };
}

/** Enter the lane discussing or shaping a brief. → entered? */
function enterBriefLane(number) {
  const info = getBriefLaneInfo(number);
  if (!info) return false;
  multiTerminalUI.enterLane(info.terminalId);
  return true;
}

/** Enter a lane by its terminal id (a part row's lane link). → false when there is none. */
function enterLane(terminalId) {
  if (!multiTerminalUI || !terminalId) return false;
  multiTerminalUI.enterLane(terminalId);
  return true;
}

/**
 * Open a spec in the Specs grid's drawer, the way the top bar's spec chip
 * does (multiTerminalUI.enterSpecDrawer). → false when the terminal system
 * is not ready.
 */
function showSpec(slug) {
  if (!multiTerminalUI || !slug) return false;
  multiTerminalUI.showSpecsGrid(); // mounts the grid synchronously
  require('./specsDashboard').openSpec(slug, { instant: true });
  return true;
}

/**
 * Open a task in the Tasks board's drawer, the way the top bar's task chip
 * does (multiTerminalUI.enterTaskDrawer). → false when the task is not in
 * this folder's tasks (or the terminal system is not ready).
 */
function showTask(id) {
  if (!multiTerminalUI || !id) return false;
  multiTerminalUI.showTasksBoard(); // mounts the board synchronously
  return require('./tasksDashboard').openTask(id, { instant: true });
}

/**
 * Activity dot for spec/task rows and detail headers: pulsing while the
 * assigned lane's agent works (fast red pulse on approval), steady while
 * it waits at the input box; empty string when no live agent is on it.
 * Presentation helpers kept here so all surfaces share one mapping.
 */
function specStatusDotHtml(slug) {
  return _activityDotHtml(getSpecLaneInfo(slug));
}

function taskStatusDotHtml(taskId) {
  return _activityDotHtml(getTaskLaneInfo(taskId));
}

function briefStatusDotHtml(number) {
  return _activityDotHtml(getBriefLaneInfo(number));
}

function _activityDotHtml(info) {
  if (!info || !info.agentName) return '';
  const flavor = info.status === 'agent-working' ? 'working'
    : info.status === 'agent-approval' ? 'approval'
    : 'input';
  const label = info.status === 'agent-working' ? 'Agent working'
    : info.status === 'agent-approval' ? 'Needs approval'
    : 'Awaiting input';
  return `<span class="spec-activity-dot ${flavor}" title="${escapeHtml(label)} · ${escapeHtml(info.name)}"></span>`;
}

/**
 * Subscribe to spec-lane activity. Callback: (slug) — consumers re-read
 * getSpecLaneInfo(slug). Only fires when the derived info materially
 * changes (status / lane lost), not on every PTY poll.
 * Returns an unsubscribe function.
 */
function onSpecLaneActivity(callback) {
  specLaneListeners.add(callback);
  return () => specLaneListeners.delete(callback);
}

const specLaneListeners = new Set();
const lastSpecLaneKey = new Map(); // Map<slug, string> — change gate

function _notifySpecLane(slug) {
  const info = getSpecLaneInfo(slug);
  const key = info ? `${info.terminalId}|${info.status}|${info.busy}` : 'none';
  if (lastSpecLaneKey.get(slug) === key) return;
  lastSpecLaneKey.set(slug, key);
  // Feed main's specManager so it defers file-based phase advancement
  // while an agent is mid-turn on this spec (and reconciles on idle).
  ipcRenderer.send(IPC.SPEC_AGENT_ACTIVITY, { slug, busy: !!(info && info.busy) });
  for (const cb of specLaneListeners) {
    try {
      cb(slug);
    } catch (err) {
      console.error('agentDispatch spec-lane listener failed:', err);
    }
  }
}

/**
 * Subscribe to task-lane activity. Callback: (taskId|null) — null means
 * "a lane disappeared, re-render task lists" (the closed terminal's
 * assignment can no longer be read). Gated like the spec feed.
 * Returns an unsubscribe function.
 */
function onTaskLaneActivity(callback) {
  taskLaneListeners.add(callback);
  return () => taskLaneListeners.delete(callback);
}

const taskLaneListeners = new Set();
const lastTaskLaneKey = new Map(); // Map<taskId, string> — change gate

function _notifyTaskLane(taskId) {
  if (taskId != null) {
    const info = getTaskLaneInfo(taskId);
    const key = info ? `${info.terminalId}|${info.status}|${info.busy}` : 'none';
    if (lastTaskLaneKey.get(taskId) === key) return;
    lastTaskLaneKey.set(taskId, key);
  }
  for (const cb of taskLaneListeners) {
    try {
      cb(taskId);
    } catch (err) {
      console.error('agentDispatch task-lane listener failed:', err);
    }
  }
}

/**
 * Subscribe to brief-lane activity. Callback: (number|null) — null means
 * "a lane disappeared, re-render" (the closed terminal's assignment can no
 * longer be read). Gated like the task feed. Returns an unsubscribe function.
 */
function onBriefLaneActivity(callback) {
  briefLaneListeners.add(callback);
  return () => briefLaneListeners.delete(callback);
}

const briefLaneListeners = new Set();
const lastBriefLaneKey = new Map(); // Map<number, string> — change gate

function _notifyBriefLane(number) {
  if (number != null) {
    const info = getBriefLaneInfo(number);
    const key = info ? `${info.terminalId}|${info.status}|${info.busy}` : 'none';
    if (lastBriefLaneKey.get(number) === key) return;
    lastBriefLaneKey.set(number, key);
  } else {
    lastBriefLaneKey.clear();
  }
  for (const cb of briefLaneListeners) {
    try {
      cb(number);
    } catch (err) {
      console.error('agentDispatch brief-lane listener failed:', err);
    }
  }
}

// Assigned lane for a slug, validated against open terminals — a closed
// lane means the spec is unassigned again.
function _assignedLane(slug) {
  const id = specLanes.get(slug);
  if (!id) return null;
  if (!multiTerminalUI.getManager().getTerminal(id)) {
    specLanes.delete(slug);
    return null;
  }
  return id;
}

function _laneName(terminalId) {
  const instance = multiTerminalUI.getManager().getTerminal(terminalId);
  const s = instance && instance.state;
  return s ? (s.customName || s.name) : 'Frame';
}

// "Continue in <Frame> / Open a new Frame" — always asked when the spec
// already has a live lane. Same overlay idiom as specPanel's modals.
// Resolves 'continue' | 'new' | 'cancel'; continue is the default action.
function _askContinueOrNew(frameName, specName) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'spec-modal-overlay';
    overlay.innerHTML = `
      <div class="spec-modal" role="dialog" aria-modal="true" aria-labelledby="dispatch-lane-title">
        <h3 id="dispatch-lane-title">Where should this run?</h3>
        <p><strong>${escapeHtml(specName)}</strong> is already working in <strong>${escapeHtml(frameName)}</strong>.</p>
        <div class="spec-modal-actions">
          <button type="button" class="btn btn-secondary dispatch-new-frame">Open a new terminal</button>
          <button type="button" class="btn btn-primary dispatch-continue">Continue in ${escapeHtml(frameName)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const done = (choice) => {
      overlay.remove();
      resolve(choice);
    };
    overlay.querySelector('.dispatch-continue').addEventListener('click', () => done('continue'));
    overlay.querySelector('.dispatch-new-frame').addEventListener('click', () => done('new'));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) done('cancel');
    });
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done('cancel');
    });
    setTimeout(() => overlay.querySelector('.dispatch-continue').focus(), 30);
  });
}

// How long a cold-started CLI gets to reach its input box before the
// dispatch aborts. Covers slow machines; a hung/failed launch fails loudly.
const AGENT_READY_TIMEOUT_MS = 15000;
// How long a CLI may sit on a dialog that waits for the user — Claude Code's
// folder-trust question on a first launch — before the dispatch gives up.
// The user is reading and answering it, so the 15 s budget would run out
// under them and drop the prompt (#222); the budget starts over once the
// dialog is gone.
const AGENT_APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

// Cold-start readiness gate: resolves true once laneStatus sees a known
// agent in the foreground settled at its input box ('agent-input'), false
// on timeout. 'agent-approval' deliberately does NOT count — injecting
// into a permission dialog (e.g. Claude's trust-folder prompt) would feed
// the prompt to a y/n chooser. While such a dialog is up the deadline is
// AGENT_APPROVAL_TIMEOUT_MS instead, so a lane stuck on one still times out
// without the prompt, but a user answering it is not raced.
function _waitForAgentReady(terminalId) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let unsubscribe = null;
    let inApproval = false;

    const finish = (ready) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (unsubscribe) unsubscribe();
      resolve(ready);
    };

    const arm = (ms) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => finish(false), ms);
    };

    const isReady = (s) => !!(s && s.agentName && s.status === 'agent-input');

    const onStatus = (s) => {
      if (isReady(s)) return finish(true);
      const approval = !!(s && s.status === 'agent-approval');
      if (approval === inApproval) return;
      inApproval = approval;
      arm(approval ? AGENT_APPROVAL_TIMEOUT_MS : AGENT_READY_TIMEOUT_MS);
    };

    unsubscribe = laneStatus.onChange((id, payload) => {
      if (id !== terminalId) return;
      onStatus(payload);
    });

    arm(AGENT_READY_TIMEOUT_MS);

    // The lane may already be in the ready state (agent restarted by hand,
    // or a prior dispatch raced us) — don't wait for the next emission.
    onStatus(laneStatus.getStatus(terminalId));
  });
}

function _fail(terminalId, message) {
  notify.error(message);
  return { success: false, terminalId, error: message };
}

module.exports = {
  init,
  dispatch,
  startDefaultAgent,
  resumeClaudeSession,
  resumeAgentSession,
  dispatchSpecCommand,
  dispatchSpecNew,
  dispatchFullAuto,
  getSpecLaneInfo,
  getTaskLaneInfo,
  getBriefLaneInfo,
  enterBriefLane,
  enterLane,
  showSpec,
  showTask,
  onSpecLaneActivity,
  onTaskLaneActivity,
  onBriefLaneActivity,
  specStatusDotHtml,
  taskStatusDotHtml,
  briefStatusDotHtml
};
