/**
 * PTY Manager Module
 * Manages multiple PTY instances for multi-terminal support
 */

const fs = require('fs');
const path = require('path');
const pty = require('node-pty');
const { IPC } = require('../shared/ipcChannels');
const logger = require('./logger');
const promptLogger = require('./promptLogger');
const analytics = require('./analytics');
const pollGate = require('./pollGate');
const sessionRestore = require('./sessionRestore');
const programStatus = require('../shared/programStatus');
const leadRules = require('../shared/leadRules');
const { cleanLabel } = require('../shared/terminalLabels');

// Store multiple PTY instances
const ptyInstances = new Map(); // Map<terminalId, {pty, cwd, projectPath}>
let mainWindow = null;
let terminalCounter = 0;
const MAX_TERMINALS = 9;

// Output flow control: chunks coalesce per terminal and flush once per
// display frame; past the high-water mark the PTY is paused until the next
// flush drains it (see onData in createTerminal).
const FLUSH_INTERVAL_MS = 16;
const OUTPUT_HIGH_WATER_BYTES = 1024 * 1024;

/** Flush a terminal's buffered output as one coalesced send. */
function flushOutput(terminalId) {
  const inst = ptyInstances.get(terminalId);
  if (!inst) return;
  inst.flushTimer = null;
  if (inst.outputChunks.length === 0) return;
  const data = inst.outputChunks.join('');
  inst.outputChunks = [];
  inst.outputBytes = 0;
  if (inst.paused) {
    try { inst.pty.resume(); } catch (_) { /* older node-pty */ }
    inst.paused = false;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.TERMINAL_OUTPUT_ID, { terminalId, data });
  }
}

/**
 * Initialize PTY manager with window reference
 */
function init(window) {
  mainWindow = window;
}

/**
 * Get default shell based on platform
 */
/**
 * Resolve the full command line of the terminal's foreground process.
 * Unix only: `ps -o tpgid= -p <shellPid>` gives the foreground process
 * group of the controlling tty; its leader's `command=` is what the user
 * actually typed ("npm run dev", "python manage.py runserver", ...).
 * Windows has no tpgid concept — callback gets null and the renderer
 * falls back to the bare process name.
 */
function getForegroundCommand(shellPid, callback) {
  if (process.platform === 'win32') {
    callback(null);
    return;
  }
  const { execFile } = require('child_process');
  execFile('ps', ['-o', 'tpgid=', '-p', String(shellPid)], (err, out) => {
    const tpgid = (out || '').trim();
    if (err || !tpgid || !/^\d+$/.test(tpgid)) {
      callback(null);
      return;
    }
    execFile('ps', ['-o', 'command=', '-p', tpgid], (err2, out2) => {
      const command = (out2 || '').trim();
      callback(err2 || !command ? null : command);
    });
  });
}

/**
 * The pid of a shell's foreground process group (lead-agent T03): the CLI the
 * user started there leads its own job, so this is its pid. null on Windows
 * or when it cannot be told.
 */
function foregroundPidOf(shellPid) {
  return new Promise((resolve) => {
    if (process.platform === 'win32' || !shellPid) return resolve(null);
    const { execFile } = require('child_process');
    execFile('ps', ['-o', 'tpgid=', '-p', String(shellPid)], (err, out) => {
      const tpgid = Number((out || '').trim());
      resolve(err || !Number.isInteger(tpgid) || tpgid <= 0 || tpgid === shellPid ? null : tpgid);
    });
  });
}

// The one entry a server workspace's shell menu shows when Frame Server
// cannot say which shells it has (an older server, or none connected): the
// server user's own login shell. Its null path means "no shell chosen", so
// the server picks its default. Never an empty list — the menus treat empty
// as "still loading" and ask again.
const SERVER_DEFAULT_SHELL = { id: 'server-default', name: 'Default shell', path: null, isDefault: true };

/** A server workspace's shells, from its own Frame Server (`loc.serverKey`); never rejects, never empty. */
async function availableShellsOnServer(loc) {
  try {
    const link = loc && loc.serverKey ? server().of(loc.serverKey) : null;
    if (!link || !link.isConnected()) return [SERVER_DEFAULT_SHELL];
    const shells = await link.call('terminals.shells', {});
    return Array.isArray(shells) && shells.length ? shells : [SERVER_DEFAULT_SHELL];
  } catch (_) {
    return [SERVER_DEFAULT_SHELL];
  }
}

/**
 * The Unix shell to start when none was chosen (server-linux-readiness).
 * `$SHELL` when set; otherwise macOS keeps `/bin/zsh` (its default since
 * Catalina), and Linux — where zsh is often not installed, and a Frame Server
 * started by systemd may run without `$SHELL` — takes `/bin/bash`, else
 * `/bin/sh`.
 */
function defaultUnixShell(platform = process.platform, env = process.env, exists = fs.existsSync) {
  if (env.SHELL) return env.SHELL;
  if (platform === 'darwin') return '/bin/zsh';
  return exists('/bin/bash') ? '/bin/bash' : '/bin/sh';
}

/**
 * The shell a create asked for, or null to use the default. Off macOS and
 * Windows, an absolute path that does not exist here is dropped: a desktop
 * may send its own shell (say `/bin/zsh`) to a Linux Frame Server that has
 * no such file, and the terminal would fail to start.
 */
function requestedShell(shellPath, platform = process.platform, exists = fs.existsSync) {
  if (!shellPath) return null;
  if (platform === 'darwin' || platform === 'win32') return shellPath;
  if (path.isAbsolute(shellPath) && !exists(shellPath)) {
    logger.warn('ptyManager', `shell ${shellPath} does not exist here — using the default shell`);
    return null;
  }
  return shellPath;
}

function getDefaultShell() {
  if (process.platform === 'win32') {
    try {
      require('child_process').execSync('where pwsh', { stdio: 'ignore' });
      return 'pwsh.exe';
    } catch {
      return 'powershell.exe';
    }
  } else {
    return defaultUnixShell();
  }
}

/**
 * Get available shells on the system
 * @returns {Array<{id: string, name: string, path: string}>}
 */
function getAvailableShells() {
  const shells = [];
  const { execSync } = require('child_process');
  const fs = require('fs');
  const defaultShell = getDefaultShell();

  if (process.platform === 'win32') {
    // Windows shells
    const windowsShells = [
      { id: 'powershell', name: 'PowerShell', path: 'powershell.exe' },
      { id: 'cmd', name: 'Command Prompt', path: 'cmd.exe' }
    ];

    // Check for PowerShell Core (pwsh)
    try {
      execSync('where pwsh', { stdio: 'ignore' });
      windowsShells.unshift({ id: 'pwsh', name: 'PowerShell Core', path: 'pwsh.exe' });
    } catch {}

    // Check for Git Bash
    const gitBashPaths = [
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe'
    ];
    for (const gitBash of gitBashPaths) {
      if (fs.existsSync(gitBash)) {
        windowsShells.push({ id: 'gitbash', name: 'Git Bash', path: gitBash });
        break;
      }
    }

    // Check for WSL
    try {
      execSync('where wsl', { stdio: 'ignore' });
      windowsShells.push({ id: 'wsl', name: 'WSL', path: 'wsl.exe' });
    } catch {}

    shells.push(...windowsShells);
  } else {
    // Unix-like shells (macOS, Linux)
    const unixShells = [
      { id: 'zsh', name: 'Zsh', path: '/bin/zsh' },
      { id: 'bash', name: 'Bash', path: '/bin/bash' },
      { id: 'sh', name: 'Shell', path: '/bin/sh' }
    ];

    // Check for fish shell
    try {
      execSync('which fish', { stdio: 'ignore' });
      const fishPath = execSync('which fish', { encoding: 'utf8' }).trim();
      unixShells.push({ id: 'fish', name: 'Fish', path: fishPath });
    } catch {}

    // Check for nushell
    try {
      execSync('which nu', { stdio: 'ignore' });
      const nuPath = execSync('which nu', { encoding: 'utf8' }).trim();
      unixShells.push({ id: 'nu', name: 'Nushell', path: nuPath });
    } catch {}

    // Filter to only existing shells and mark default
    for (const shell of unixShells) {
      if (fs.existsSync(shell.path)) {
        shell.isDefault = shell.path === defaultShell;
        shells.push(shell);
      }
    }
  }

  // Sort so default shell is first
  shells.sort((a, b) => {
    if (a.isDefault) return -1;
    if (b.isDefault) return 1;
    return 0;
  });

  return shells;
}

/**
 * Create a new terminal instance
 * @param {string|null} workingDir - Working directory (defaults to HOME)
 * @param {string|null} projectPath - Associated project path (null = global)
 * @param {string|null} shellPath - Shell to use (defaults to system default)
 * @returns {string} Terminal ID
 */
function createTerminal(workingDir = null, projectPath = null, shellPath = null, extraEnv = null, workspaceId = 'main', { lead = false } = {}) {
  // Per-workspace cap (workspaces spec; main counts as one). The renderer
  // keeps terminals from inactive projects and workspaces alive in its Map
  // for fast switch-back, so a wider count would surface here as a confusing
  // "you have 3 visible but can't open a 4th". The Chief (lead-agent) is
  // Frame's own terminal and never counts.
  const ws = workspaceId || 'main';
  if (lead) {
    // One Chief per project on this machine, enforced by the PTY owner (plan D11).
    const existing = leadTerminalOf(projectPath);
    if (existing) {
      const err = new Error('This project already has a Chief terminal');
      err.code = 'LEAD_EXISTS';
      err.terminalId = existing;
      throw err;
    }
  } else {
    const scopeCount = Array.from(ptyInstances.values())
      .filter(p => !p.lead && p.projectPath === projectPath && (p.workspaceId || 'main') === ws).length;
    if (scopeCount >= MAX_TERMINALS) {
      throw new Error(`Maximum terminal limit (${MAX_TERMINALS}) reached for this workspace`);
    }
  }

  const terminalId = `term-${++terminalCounter}`;
  const cwd = workingDir || process.env.HOME || process.env.USERPROFILE;
  const shell = requestedShell(shellPath) || getDefaultShell();

  // Determine shell arguments based on shell type
  let shellArgs = [];
  if (process.platform !== 'win32') {
    // For Unix shells, use interactive login shell
    const shellName = shell.split('/').pop();
    if (shellName === 'fish') {
      shellArgs = ['-i'];
    } else if (shellName === 'nu') {
      shellArgs = ['-l'];
    } else {
      shellArgs = ['-i', '-l'];
    }
  }

  const ptyProcess = pty.spawn(shell, shellArgs, {
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
    cwd: cwd,
    env: {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      // Frame's own binary, so a dispatched command can run Node without
      // depending on the user's PATH. Use it as
      // `ELECTRON_RUN_AS_NODE=1 "$FRAME_NODE" script.mjs` — quote it, the
      // packaged macOS path contains spaces.
      FRAME_NODE: process.execPath,
      // Session restore: lets a CLI's SessionStart hook report which
      // session runs in this terminal (sessionRestore, frameTemplates).
      // The Chief's too: it is resumed on relaunch, in its own terminal
      // (reverses lead-agent D11; see PROJECT_NOTES 2026-12-24).
      ...sessionRestore.envFor(terminalId),
      // Orchestration: FRAME_ORCH_BUS / FRAME_ORCH_SLUG let conductor + worker
      // terminals reach Frame's command bus from any worktree (see
      // orchestrationManager). Null for normal terminals.
      ...(extraEnv || {})
    }
  });

  // Handle PTY output — coalesced. Chunks buffer per terminal and flush as
  // one TERMINAL_OUTPUT_ID send every FLUSH_INTERVAL_MS (one display frame),
  // instead of one webContents.send per chunk for up to 9 PTYs. Stamp
  // lastOutputAt so the orchestrator can tell a quiet (idle) worker from an
  // active one and drive its soft-done / long-idle heuristics.
  ptyProcess.onData((data) => {
    const inst = ptyInstances.get(terminalId);
    if (!inst) return;
    inst.lastOutputAt = Date.now();
    noteProgramStatus(inst, data);
    inst.outputChunks.push(data);
    inst.outputBytes += data.length;
    // Backpressure: past the high-water mark, pause the PTY until the next
    // flush drains the buffer — a runaway `yes`-style stream can no longer
    // grow the buffer faster than the renderer consumes it.
    if (inst.outputBytes >= OUTPUT_HIGH_WATER_BYTES && !inst.paused) {
      try { ptyProcess.pause(); inst.paused = true; } catch (_) { /* older node-pty */ }
    }
    if (!inst.flushTimer) {
      inst.flushTimer = setTimeout(() => flushOutput(terminalId), FLUSH_INTERVAL_MS);
    }
  });

  sessionRestore.registerTerminal(terminalId, { projectPath, workspaceId: ws, shellPid: ptyProcess.pid, lead });

  // Handle PTY exit
  ptyProcess.onExit(({ exitCode, signal }) => {
    console.log(`Terminal ${terminalId} exited:`, exitCode, signal);
    // A shell that exits (or a terminal the user closed) ends its session;
    // one torn down with the renderer does not.
    if (!teardownIds.delete(terminalId)) sessionRestore.onClose(terminalId);
    const inst = ptyInstances.get(terminalId);
    if (inst) {
      if (inst.processPoll) inst.processPoll.dispose();
      flushOutput(terminalId); // trailing output must land before DESTROYED
      if (inst.flushTimer) clearTimeout(inst.flushTimer);
    }
    ptyInstances.delete(terminalId);
    for (const fn of exitListeners) {
      try { fn(terminalId, exitCode); } catch (_) { /* a listener must not break teardown */ }
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC.TERMINAL_DESTROYED, { terminalId, exitCode });
    }
  });

  // Poll the PTY's foreground process name (what node-pty uses for tab
  // titles). The renderer compares it against the spawned shell to tell a
  // quiet-but-running server ("node", "expo") from a truly idle prompt.
  // Pushed only on change, so steady state costs one syscall per tick.
  // On change we also resolve the full command line ("npm run dev") via
  // the terminal's foreground process group — see getForegroundCommand.
  const spawnedShellName = shell.split(/[\\/]/).pop();
  let lastProcessName = null;
  const processPoll = pollGate.gatedInterval(() => {
    let name = null;
    try {
      name = ptyProcess.process || null;
    } catch {
      return;
    }
    if (name !== lastProcessName) {
      lastProcessName = name;
      sessionRestore.onForeground(terminalId, name, spawnedShellName);
      getForegroundCommand(ptyProcess.pid, (commandLine) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.TERMINAL_PROCESS_DATA, {
            terminalId,
            processName: name,
            shellName: spawnedShellName,
            commandLine
          });
        }
      });
    }
  }, 2500); // visibility-gated: paused while all windows are hidden

  ptyInstances.set(terminalId, {
    pty: ptyProcess,
    cwd,
    projectPath,
    workspaceId: ws,
    processPoll,
    lastOutputAt: Date.now(),
    outputChunks: [],
    outputBytes: 0,
    flushTimer: null,
    paused: false,
    // lead-agent (T03): what the program in it says about itself.
    lead: !!lead,
    shellName: spawnedShellName,
    statusScanner: programStatus.createScanner(),
    agentState: null,      // last OSC 7501 report of the session, { state, kind?, msg? }
    agentStateAt: null,
    pasteMode: false,      // DEC 2004 (bracketed paste) as last set by the program
    lastUserInputAt: null,
    label: null            // the name the window shows for it (setTerminalLabel), for the Chief
  });
  console.log(`Created terminal ${terminalId} in ${cwd} (project: ${projectPath || 'global'})`);

  return terminalId;
}

/**
 * Claude Code's OSC 7501 program status and the bracketed-paste mode, read
 * from a PTY's output (lead-agent T03, plan D7/D14). The PTY owner answers
 * the CLI's probe — here, so the desktop and Frame Server (which runs this
 * same module) both do — and only the owner: the renderer's xterm ignores
 * OSC 7501, so a terminal is never answered twice. The stream itself passes
 * on unchanged.
 */
function noteProgramStatus(inst, data) {
  let seen;
  try {
    seen = inst.statusScanner.feed(data);
  } catch (_) {
    return;
  }
  for (let i = 0; i < seen.probes; i++) {
    try { inst.pty.write(programStatus.PROBE_ANSWER); } catch (_) { /* exiting */ }
  }
  if (seen.reports.length) {
    inst.agentState = seen.reports[seen.reports.length - 1];
    inst.agentStateAt = Date.now();
  }
  if (seen.pasteMode !== undefined) inst.pasteMode = seen.pasteMode;
}

// Main-process listeners for a local PTY's exit (lead-agent T09: the Chief
// host drops queues and approvals aimed at a closed terminal).
const exitListeners = new Set();

/** Call `fn(terminalId, exitCode)` when a local PTY exits; returns an unsubscribe. */
function onTerminalExit(fn) {
  exitListeners.add(fn);
  return () => exitListeners.delete(fn);
}

/** The Chief terminal of a project on this machine, or null (lead-agent T08). */
function leadTerminalOf(projectPath) {
  for (const [terminalId, inst] of ptyInstances) {
    if (inst.lead && inst.projectPath === projectPath) return terminalId;
  }
  return null;
}

function isLeadTerminal(terminalId) {
  const inst = ptyInstances.get(terminalId);
  return !!(inst && inst.lead);
}

/** This machine's terminals of a project, as the Chief host lists them; `name` is the one the window shows (null until it says). */
function listTerminals(projectPath) {
  const out = [];
  for (const [terminalId, inst] of ptyInstances) {
    if (inst.projectPath !== projectPath) continue;
    out.push({ id: terminalId, projectPath: inst.projectPath, workspace: inst.workspaceId || 'main', cwd: inst.cwd, lead: !!inst.lead, name: inst.label || null });
  }
  return out;
}

/**
 * The name the window shows for a terminal (the renderer's TERMINAL_LABELS):
 * kept on a local PTY for the Chief's listings; for a server terminal,
 * passed on to its server, whose Chief lists that terminal.
 */
function setTerminalLabel(terminalId, label) {
  const name = cleanLabel(label);
  if (isServerTerminalId(terminalId)) {
    const route = routeOfTerminal(terminalId);
    // An older server has no terminals.label: its Chief lists the terminal without a name.
    if (route && route.link && route.link.isConnected()) route.link.call('terminals.label', { terminalId: route.serverTerminalId, name }).catch(() => {});
    return;
  }
  const inst = ptyInstances.get(terminalId);
  if (inst) inst.label = name;
}

/** The live foreground process name (node-pty), read now rather than from the gated poll. */
function getForegroundName(terminalId) {
  const inst = ptyInstances.get(terminalId);
  if (!inst) return null;
  try {
    return inst.pty.process || null;
  } catch (_) {
    return null;
  }
}

/**
 * Pid of a terminal's shell — the PTY's own child, which leads its session —
 * or null. Frame Server reads it before closing an archived workspace's
 * terminals, to find what the close left behind (server-memory-and-test-load).
 */
function getShellPid(terminalId) {
  const inst = ptyInstances.get(terminalId);
  const pid = inst && inst.pty ? inst.pty.pid : null;
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** Pid of the program in the foreground of a terminal (a CLI the user started), or null. */
function getForegroundPid(terminalId) {
  const inst = ptyInstances.get(terminalId);
  return inst ? foregroundPidOf(inst.pty.pid) : Promise.resolve(null);
}

/**
 * What a terminal is doing, for the Chief (leadRules.deriveStatus): agent
 * status from its last OSC 7501 report, or — for a plain shell — from the
 * foreground process. A report from a CLI that has since exited is dropped
 * here so a later CLI in the same terminal starts clean.
 */
function agentStatus(terminalId) {
  const inst = ptyInstances.get(terminalId);
  if (!inst) return { status: leadRules.STATUS.ENDED, agent: null };
  const foreground = getForegroundName(terminalId);
  const derived = leadRules.deriveStatus({ alive: true, foreground, shellName: inst.shellName, agentState: inst.agentState });
  if (inst.agentState && derived.agent === null && derived.status === leadRules.STATUS.READY) {
    inst.agentState = null;
    inst.agentStateAt = null;
  }
  return { ...derived, foreground, at: inst.agentStateAt, msg: inst.agentState && inst.agentState.msg || null };
}

/** Whether the program in a terminal has bracketed paste on (D14). */
function pasteMode(terminalId) {
  const inst = ptyInstances.get(terminalId);
  return !!(inst && inst.pasteMode);
}

/**
 * The user typed into a terminal (D15). Called from the input path only —
 * writes Frame makes itself (`writeToTerminal`) never stamp — and chunks that
 * are only xterm answering the program are not typing.
 */
function noteUserInput(terminalId, data) {
  const inst = ptyInstances.get(terminalId);
  if (!inst || programStatus.isTerminalReplyOnly(data)) return;
  inst.lastUserInputAt = Date.now();
}

/** When the user last typed there (epoch ms), or null. */
function getLastUserInputAt(terminalId) {
  const inst = ptyInstances.get(terminalId);
  return inst ? inst.lastUserInputAt : null;
}

/**
 * Get terminals for a specific project
 * @param {string|null} projectPath - Project path or null for global
 * @returns {string[]} Array of terminal IDs
 */
function getTerminalsByProject(projectPath) {
  const result = [];
  for (const [terminalId, instance] of ptyInstances) {
    if (instance.projectPath === projectPath) {
      result.push(terminalId);
    }
  }
  return result;
}

/**
 * Get terminal info
 * @param {string} terminalId - Terminal ID
 * @returns {Object|null} Terminal info (cwd, projectPath)
 */
function getTerminalInfo(terminalId) {
  const instance = ptyInstances.get(terminalId);
  if (instance) {
    return { cwd: instance.cwd, projectPath: instance.projectPath, lastOutputAt: instance.lastOutputAt };
  }
  return null;
}

/**
 * Last time this terminal produced output (epoch ms), or null if unknown.
 * Used by the orchestrator's idle / soft-done detection.
 */
function getLastOutputAt(terminalId) {
  const instance = ptyInstances.get(terminalId);
  return instance ? (instance.lastOutputAt || null) : null;
}

/**
 * Write data to specific terminal
 */
function writeToTerminal(terminalId, data) {
  const instance = ptyInstances.get(terminalId);
  if (instance) {
    instance.pty.write(data);
  }
}

/**
 * Resize specific terminal
 */
function resizeTerminal(terminalId, cols, rows) {
  const instance = ptyInstances.get(terminalId);
  if (instance) {
    instance.pty.resize(cols, rows);
  }
}

// Terminals Frame killed on purpose (a lane closed, a reload reconcile, a
// worker removed) — so a watcher that only sees the PTY gone can tell that
// from a lane that died on its own. Ids are never reused; the set stays tiny.
const destroyedOnRequest = new Set();
// Destroyed because the renderer that owned them is gone, not by the user:
// their sessions stay in the restore record.
const teardownIds = new Set();

function wasDestroyedOnRequest(terminalId) {
  return destroyedOnRequest.has(terminalId);
}

/**
 * Destroy specific terminal. `teardown` marks one that dies with its
 * renderer rather than by the user's hand — its session is kept for restore.
 */
function destroyTerminal(terminalId, { teardown = false } = {}) {
  const instance = ptyInstances.get(terminalId);
  if (instance) {
    destroyedOnRequest.add(terminalId);
    if (teardown) teardownIds.add(terminalId);
    else sessionRestore.onClose(terminalId);
    if (instance.processPoll) instance.processPoll.dispose();
    if (instance.flushTimer) clearTimeout(instance.flushTimer);
    try {
      instance.pty.kill();
    } catch (e) {
      logger.warn('ptyManager', `kill failed for terminal ${terminalId}:`, e.message);
    }
    ptyInstances.delete(terminalId);
    logger.info('ptyManager', `Destroyed terminal ${terminalId}`);
  }
}

/**
 * Destroy all terminals
 */
function destroyAll() {
  // Quit, window close, reload: every record stays exactly as it is.
  sessionRestore.freeze();
  for (const [terminalId, instance] of ptyInstances) {
    destroyedOnRequest.add(terminalId);
    if (instance.processPoll) instance.processPoll.dispose();
    if (instance.flushTimer) clearTimeout(instance.flushTimer);
    try {
      instance.pty.kill();
    } catch (e) {
      logger.warn('ptyManager', `kill failed for terminal ${terminalId}:`, e.message);
    }
    logger.info('ptyManager', `Destroyed terminal ${terminalId}`);
  }
  ptyInstances.clear();
}

/**
 * Get terminal count
 */
function getTerminalCount() {
  return ptyInstances.size;
}

/**
 * Get all terminal IDs
 */
function getTerminalIds() {
  return Array.from(ptyInstances.keys());
}

/**
 * Destroy every PTY the renderer doesn't know about. A renderer reload
 * (Cmd-R / did-fail-load) doesn't fire the window `closed` event, so
 * without this the fresh renderer loses its handles while the underlying
 * agents keep running invisibly. Returns the destroyed ids.
 */
function destroyExcept(knownIds) {
  const keep = new Set(knownIds);
  const orphans = getTerminalIds().filter((id) => !keep.has(id));
  for (const id of orphans) destroyTerminal(id, { teardown: true });
  return orphans;
}

/**
 * Check if terminal exists
 */
function hasTerminal(terminalId) {
  return ptyInstances.has(terminalId);
}

/**
 * Setup IPC handlers for multi-terminal
 */
// ─── Server terminals (server-workspaces, multi-server-connections) ─────
//
// A terminal of a server workspace runs on that workspace's Frame Server:
// its create goes there, and its id routes input/resize/destroy there; the
// server's output/process/destroyed events come back as the same IPC the
// renderer already handles. Local teardown (reload reconcile, quit) only ever
// sees local PTYs, so server terminals outlive this window.
//
// Several servers can be connected at once, so the renderer never sees a
// server's own id: it sees `srv-<serverKey>.<boot>-<n>` (desktopTerminalId),
// which names the server it lives on. The key is added on the way in and
// stripped on the way out; the `srv-` prefix rule is unchanged.

const { isServerTerminalId, adoptPlan, desktopTerminalId, splitDesktopTerminalId } = require('../shared/serverRouting');
const serverTerminals = new Map(); // desktop id → { projectPath (local), workspaceId, serverKey, home? }
// Server terminals closed while their server was down: sent when it
// reconnects, and never adopted back while it still lists them (server-hardening T4).
const pendingDestroys = new Set(); // desktop ids
// Why each pending close was asked for, sent with it on reconnect so the
// server's log names it too.
const pendingReasons = new Map(); // desktop id → reason

function serverLocationOf(workspaceId) {
  if (!workspaceId || workspaceId === 'main') return null;
  try {
    return require('./workspaceManager').serverLocation(workspaceId);
  } catch (_) {
    return null;
  }
}

function server() {
  return require('./serverConnection');
}

/** The connected link of `key`, or null. */
function connectedLink(key) {
  const link = key ? server().of(key) : null;
  return link && link.isConnected() ? link : null;
}

/** `{ link, serverTerminalId }` a desktop id routes to, or null when its server is unknown. */
function routeOfTerminal(terminalId) {
  const split = splitDesktopTerminalId(terminalId);
  if (!split) return null;
  return { link: server().of(split.serverKey), serverTerminalId: split.serverTerminalId, serverKey: split.serverKey };
}

async function createServerTerminal(loc, { cwd, projectPath, workspaceId, shell, cols, rows }) {
  const link = connectedLink(loc.serverKey);
  if (!link) throw new Error(`${loc.host || 'The server'} is offline — reconnect to open a terminal there.`);
  const res = await link.call('terminals.create', {
    projectPath: loc.serverProjectPath,
    workspaceId,
    cwd: cwd || loc.path,
    shell: shell || null,
    cols: cols || 80,
    rows: rows || 24
  });
  const id = desktopTerminalId(link.key, res.terminalId);
  serverTerminals.set(id, { projectPath, workspaceId, serverKey: link.key });
  return id;
}

/** Local project/workspace (and server) of a server terminal this window knows, or null. */
function serverTerminalInfo(terminalId) {
  return serverTerminals.get(terminalId) || null;
}

/** Remember a server terminal found on reconnect (adopted by the renderer). */
function noteServerTerminal(terminalId, info) {
  const split = splitDesktopTerminalId(terminalId);
  serverTerminals.set(terminalId, { ...info, serverKey: info.serverKey || (split && split.serverKey) || null });
}

let serverEventsWired = false;
function wireServerEvents() {
  if (serverEventsWired) return;
  serverEventsWired = true;
  const sc = server();
  const toWindow = (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  };
  const idOf = (p, key) => (p && p.terminalId && key ? desktopTerminalId(key, p.terminalId) : null);
  sc.on('terminal.output', (p, key) => {
    const id = idOf(p, key);
    if (id) toWindow(IPC.TERMINAL_OUTPUT_ID, { terminalId: id, data: p.data });
  });
  sc.on('terminal.process', (p, key) => {
    const id = idOf(p, key);
    if (id) toWindow(IPC.TERMINAL_PROCESS_DATA, { terminalId: id, processName: p.processName, shellName: p.shellName, commandLine: p.commandLine });
  });
  // That server is back: send the closes made while it was down.
  sc.on('connected', (s, key) => {
    const link = connectedLink(key);
    if (!link) return;
    for (const id of pendingDestroys) {
      const route = routeOfTerminal(id);
      if (route && route.serverKey === key) {
        const reason = `${pendingReasons.get(id) || 'unlabelled close'} — sent on reconnect, asked while the server was down`;
        logger.info('ptyManager', `Closing server terminal ${id}: ${reason}`);
        link.send('terminals.destroy', { terminalId: route.serverTerminalId, reason });
      }
    }
  });
  sc.on('terminal.destroyed', (p, key) => {
    const id = idOf(p, key);
    if (!id) return;
    pendingDestroys.delete(id);
    pendingReasons.delete(id);
    serverTerminals.delete(id);
    toWindow(IPC.TERMINAL_DESTROYED, { terminalId: id, exitCode: p.exitCode });
  });
  // A removed server's terminals are gone from this window (they keep
  // running there; adding the server again brings them back).
  sc.on('removed', (payload, key) => {
    for (const [id, info] of [...serverTerminals]) {
      if (info.serverKey !== key) continue;
      serverTerminals.delete(id);
      toWindow(IPC.TERMINAL_DESTROYED, { terminalId: id, exitCode: null });
    }
    for (const id of [...pendingDestroys]) {
      const route = routeOfTerminal(id);
      if (route && route.serverKey === key) pendingDestroys.delete(id);
    }
  });
}

/** One connected server's live terminals of a local project, with a screen each; null when it cannot tell. */
async function adoptFrom(link, projectPath, rows) {
  const mineRows = rows.filter((w) => w.serverKey === link.key);
  if (mineRows.some((w) => w.offline)) return null;
  const serverIds = new Set(mineRows.map((w) => w.id));
  // The project's server Chief lives in its server clone (lead-agent T12).
  const serverProjects = new Set(mineRows.map((w) => w.serverProjectPath).filter(Boolean));
  // Workspace terminals by their server workspace; home terminals
  // (server-onboarding) by the desktop project they were opened for —
  // null for one opened with no project selected.
  const onServer = (await link.call('terminals.list', {})) || [];
  // A queue item's terminal (work-queue T11) belongs to the clone too, under
  // main. One the server Chief opened in a server workspace for its own work
  // (chief-delegation-without-the-queue T05) goes under that workspace's row,
  // like any terminal there — never under main.
  const inChiefWorkspace = (t) => !!t.queue && !t.lead && t.workspaceId !== 'main' && serverIds.has(t.workspaceId);
  const underMain = (t) => !!t.lead || (!!t.queue && !inChiefWorkspace(t));
  const mine = (t) => (t.home ? (t.homeFor || null) === (projectPath || null)
    : underMain(t) ? serverProjects.has(t.projectPath)
    : serverIds.has(t.workspaceId));
  const live = onServer
    .map((t) => ({ ...t, serverTerminalId: t.terminalId, terminalId: desktopTerminalId(link.key, t.terminalId) }))
    .filter((t) => t.terminalId && mine(t) && !pendingDestroys.has(t.terminalId))
    .map((t) => (t.home ? { ...t, workspaceId: t.homeWorkspace || 'main' } : underMain(t) ? { ...t, workspaceId: 'main', serverProjectPath: t.projectPath } : t));
  // Forget this project's terminals the server no longer has (a restart, a
  // close elsewhere): their ids must not route anywhere (T3).
  const known = [...serverTerminals]
    .filter(([, info]) => info.projectPath === projectPath && info.serverKey === link.key)
    .map(([terminalId, info]) => ({ terminalId, workspaceId: info.workspaceId }));
  for (const id of adoptPlan(known, live).dispose) serverTerminals.delete(id);
  const listed = new Set(onServer.map((t) => desktopTerminalId(link.key, t.terminalId)));
  for (const id of [...pendingDestroys]) {
    const route = routeOfTerminal(id);
    if (route && route.serverKey === link.key && !listed.has(id)) pendingDestroys.delete(id);
  }
  const out = [];
  const processes = [];
  for (const t of live) {
    try {
      const snap = await link.call('terminals.attach', { terminalId: t.serverTerminalId });
      const extra = { ...(t.home ? { home: true } : {}), ...(t.lead ? { lead: true, serverProjectPath: t.serverProjectPath } : {}), ...(t.queue ? { queue: true, name: t.name || null } : {}) };
      noteServerTerminal(t.terminalId, { projectPath, workspaceId: t.workspaceId, serverKey: link.key, ...extra });
      out.push({ terminalId: t.terminalId, projectPath, workspaceId: t.workspaceId, serverKey: link.key, host: link.host, ...extra, screen: snap.screen, cols: snap.cols, rows: snap.rows });
      if (snap.process) processes.push({ ...snap.process, terminalId: t.terminalId });
    } catch (err) {
      logger.warn('ptyManager', `could not attach ${t.terminalId}: ${err.message}`);
    }
  }
  return { out, processes };
}

/**
 * Every connected server's live terminals of a local project, with a screen
 * snapshot each — the renderer adopts them on connect / reconnect / reload.
 * Their last process info is re-sent so lane detection sees the agents.
 */
async function adoptServerTerminals(projectPath) {
  // null = cannot tell: a server holding this project's terminals is down or
  // its rows are offline — the renderer then keeps its lanes rather than
  // dropping that server's (T3); [] = the servers have none for this project.
  const links = server().all();
  let rows = [];
  if (projectPath) {
    const wm = require('./workspaceManager');
    const listed = await wm.list(projectPath);
    rows = ((listed && listed.workspaces) || []).filter((w) => w.location === 'server');
  }
  const holds = (key) => rows.some((w) => w.serverKey === key)
    || [...serverTerminals.values()].some((i) => i.serverKey === key && i.projectPath === projectPath);
  if (!links.some((l) => l.isConnected())) return null;
  if (links.some((l) => !l.isConnected() && holds(l.key))) return null;
  const out = [];
  const processes = [];
  for (const link of links.filter((l) => l.isConnected())) {
    const got = await adoptFrom(link, projectPath, rows);
    if (!got) return null;
    out.push(...got.out);
    processes.push(...got.processes);
  }
  setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    for (const p of processes) mainWindow.webContents.send(IPC.TERMINAL_PROCESS_DATA, p);
  }, 100);
  return out;
}

function setupIPC(ipcMain) {
  ipcMain.removeHandler(IPC.TERMINAL_ADOPT);
  ipcMain.handle(IPC.TERMINAL_ADOPT, async (event, { projectPath } = {}) => {
    try {
      return await adoptServerTerminals(projectPath);
    } catch (err) {
      logger.warn('ptyManager', `adopting server terminals failed: ${err.message}`);
      return null; // unknown, not "none"
    }
  });
  try { wireServerEvents(); } catch (err) { logger.warn('ptyManager', `server terminal events not wired: ${err.message}`); }

  // Get available shells — this machine's, or (server-linux-readiness) a
  // server workspace's own, from Frame Server.
  ipcMain.on(IPC.GET_AVAILABLE_SHELLS, (event, data) => {
    const workspaceId = data && typeof data.workspaceId === 'string' ? data.workspaceId : null;
    const loc = workspaceId && workspaceId !== 'main' ? serverLocationOf(workspaceId) : null;
    if (loc) {
      availableShellsOnServer(loc).then((shells) => event.reply(IPC.AVAILABLE_SHELLS_DATA, { shells, success: true }));
      return;
    }
    try {
      const shells = getAvailableShells();
      event.reply(IPC.AVAILABLE_SHELLS_DATA, { shells, success: true });
    } catch (error) {
      event.reply(IPC.AVAILABLE_SHELLS_DATA, { shells: [], success: false, error: error.message });
    }
  });

  // Create new terminal
  ipcMain.on(IPC.TERMINAL_CREATE, (event, data) => {
    // Every reply names the request it answers: a server create answers
    // after a round trip, so replies of overlapping creates can cross
    // (server-hardening T1).
    const requestId = data && typeof data === 'object' ? data.requestId || null : null;
    const reply = (payload) => event.reply(IPC.TERMINAL_CREATED, { ...payload, requestId });
    try {
      // Support both old format (string) and new format (object)
      let workingDir = null;
      let projectPath = null;
      let shellPath = null;
      let extraEnv = null;
      let workspaceId = 'main';
      const lead = !!(data && typeof data === 'object' && data.lead === true);

      if (typeof data === 'string') {
        // Legacy format: just working directory
        workingDir = data;
      } else if (data && typeof data === 'object') {
        // New format: { cwd, projectPath, shell, extraEnv }
        workingDir = data.cwd;
        projectPath = data.projectPath;
        shellPath = data.shell;
        extraEnv = data.extraEnv || null; // orchestration worker lanes pass FRAME_ORCH_* here
        workspaceId = data.workspaceId || 'main';
      }

      // A home terminal on a server (server-onboarding): the user's home
      // folder there, shown in this project and view. Never a local shell.
      // `serverKey` names the server (the Connect dialog's selection); without
      // one, the first connected server.
      if (data && data.location === 'server-home') {
        const link = data.serverKey ? connectedLink(data.serverKey) : server().all().find((l) => l.isConnected());
        if (!link) {
          reply({ success: false, error: 'Connect to a server first (File ▸ Add Server…).' });
          return;
        }
        link.call('terminals.create', { home: true, homeFor: projectPath || null, homeWorkspace: workspaceId || 'main', shell: shellPath, cols: (data && data.cols) || 80, rows: (data && data.rows) || 24 })
          .then((res) => {
            const id = desktopTerminalId(link.key, res.terminalId);
            serverTerminals.set(id, { projectPath, workspaceId, serverKey: link.key, home: true });
            reply({ terminalId: id, success: true, serverKey: link.key, host: link.host });
          })
          .catch((err) => reply({ success: false, error: `Server terminal: ${err.message}` }));
        return;
      }

      // A server Chief (lead-agent T12): in the project's clone on that
      // server, shown in this project's main. One per (project, server),
      // enforced by the server.
      if (data && data.location === 'server-lead') {
        const link = data.serverKey ? connectedLink(data.serverKey) : null;
        const sp = data.serverProjectPath || null;
        if (!link || !sp) {
          reply({ success: false, error: 'That server is not connected.' });
          return;
        }
        link.call('terminals.create', { lead: true, projectPath: sp, cwd: sp, workspaceId: 'main', shell: shellPath, cols: (data && data.cols) || 80, rows: (data && data.rows) || 24 })
          .then((res) => {
            const id = desktopTerminalId(link.key, res.terminalId);
            serverTerminals.set(id, { projectPath, workspaceId: 'main', serverKey: link.key, lead: true, serverProjectPath: sp });
            reply({ terminalId: id, success: true, lead: true, serverKey: link.key, host: link.host });
          })
          .catch((err) => {
            const exists = /already has a Chief/.test(err.message || '');
            reply({ success: false, error: `Server terminal: ${err.message}`, ...(exists ? { code: 'LEAD_EXISTS' } : {}) });
          });
        return;
      }

      const loc = serverLocationOf(workspaceId);
      if (loc) {
        createServerTerminal(loc, { cwd: workingDir, projectPath, workspaceId, shell: shellPath, cols: data && data.cols, rows: data && data.rows })
          .then((terminalId) => reply({ terminalId, success: true }))
          .catch((err) => reply({ success: false, error: `Server terminal: ${err.message}` }));
        return;
      }
      const terminalId = createTerminal(workingDir, projectPath, shellPath, extraEnv, workspaceId, { lead });
      reply({ terminalId, success: true, ...(lead ? { lead: true } : {}) });
    } catch (error) {
      if (error && error.code === 'LEAD_EXISTS') {
        reply({ success: false, error: error.message, code: error.code, existingTerminalId: error.terminalId });
        return;
      }
      analytics.track('error_occurred', { category: 'terminal_create_failed' });
      reply({ success: false, error: error.message });
    }
  });

  // Destroy terminal
  // `reason` (from the renderer's closeTerminal) is only logged: here, and
  // for a server terminal on the server too, so a closed terminal can be
  // traced to the action that closed it.
  ipcMain.on(IPC.TERMINAL_DESTROY, (event, terminalId, reason) => {
    const why = typeof reason === 'string' && reason ? reason.slice(0, 500) : 'unlabelled close';
    if (isServerTerminalId(terminalId)) {
      serverTerminals.delete(terminalId);
      const route = routeOfTerminal(terminalId);
      if (!route || !route.link) return; // its server is gone from the list
      logger.info('ptyManager', `Closing server terminal ${terminalId}: ${why}`);
      // Offline: keep the close and send it on reconnect, instead of the
      // terminal running on and coming back (T4).
      if (route.link.isConnected()) route.link.send('terminals.destroy', { terminalId: route.serverTerminalId, reason: why });
      else { pendingDestroys.add(terminalId); pendingReasons.set(terminalId, why); }
      return;
    }
    logger.info('ptyManager', `Closing terminal ${terminalId}: ${why}`);
    destroyTerminal(terminalId);
  });

  // Input to specific terminal
  ipcMain.on(IPC.TERMINAL_INPUT_ID, (event, { terminalId, data }) => {
    if (isServerTerminalId(terminalId)) {
      // Only to its own server; dropped while that server is down (the
      // reconnecting banner says typing is paused).
      const route = routeOfTerminal(terminalId);
      if (route && route.link && route.link.isConnected()) route.link.send('terminals.input', { terminalId: route.serverTerminalId, data });
      return;
    }
    noteUserInput(terminalId, data);
    writeToTerminal(terminalId, data);
    promptLogger.logInput(data);
  });

  // Each terminal's on-screen name, as the window changes it (the Chief reports it).
  ipcMain.on(IPC.TERMINAL_LABELS, (event, payload) => {
    const labels = payload && payload.labels;
    if (!labels || typeof labels !== 'object') return;
    for (const [terminalId, label] of Object.entries(labels)) setTerminalLabel(terminalId, label);
  });

  // Resize specific terminal
  ipcMain.on(IPC.TERMINAL_RESIZE_ID, (event, { terminalId, cols, rows }) => {
    if (isServerTerminalId(terminalId)) {
      const route = routeOfTerminal(terminalId);
      if (route && route.link && route.link.isConnected()) route.link.send('terminals.resize', { terminalId: route.serverTerminalId, cols, rows });
      return;
    }
    resizeTerminal(terminalId, cols, rows);
  });
}

module.exports = {
  init,
  createTerminal,
  writeToTerminal,
  resizeTerminal,
  destroyTerminal,
  destroyAll,
  destroyExcept,
  getTerminalCount,
  getTerminalIds,
  hasTerminal,
  getTerminalsByProject,
  getTerminalInfo,
  wasDestroyedOnRequest,
  getLastOutputAt,
  getAvailableShells,
  defaultUnixShell,
  requestedShell,
  serverTerminalInfo,
  noteServerTerminal,
  // lead-agent (T03, T08, T09)
  onTerminalExit,
  leadTerminalOf,
  isLeadTerminal,
  listTerminals,
  setTerminalLabel,
  agentStatus,
  pasteMode,
  noteUserInput,
  getLastUserInputAt,
  getForegroundName,
  getForegroundPid,
  getShellPid,
  setupIPC
};
