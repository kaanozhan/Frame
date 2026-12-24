/**
 * Session restore — the main-process half (restore-ai-sessions-on-relaunch).
 *
 * Learns which Claude Code / Codex session runs in which terminal, keeps one
 * record per project in `~/.frame/session-restore.json`, and hands a project's
 * record to the renderer the first time that project opens after a launch.
 *
 * Inputs:
 *  - **Reports.** Every PTY gets `FRAME_TERMINAL_ID` / `FRAME_SESSION_DIR` in
 *    its env (ptyManager). The SessionStart hook (frameTemplates) drops the
 *    CLI's payload into that directory as `<terminalId>.<tool>.<pid>.json`;
 *    a watcher picks it up here.
 *  - **Terminal lifecycle** from ptyManager: spawn, foreground changes, user
 *    close / shell exit, and teardown (`freeze`).
 *  - **Renderer**: restore claims, renames, focus, the last active project.
 *
 * Every decision about what those inputs mean lives in the pure
 * `sessionRestoreStore`; this module only does the I/O around it.
 *
 * The Chief (lead terminal) is recorded too, but restored by its own path:
 * leadManager asks for `savedChief` and launches it like Start Chief does.
 *
 * Frame Server runs this module too (restore-server-sessions-on-restart),
 * with its own folder (`init({ base })`) and no renderer: src/server/restore.js
 * reopens and resumes there, and tells this module through `claim`,
 * `resumed`, `release`, `drop` and `observe`.
 *
 * Teardown is not a close. Quit, window close and reload all go through
 * `ptyManager.destroyAll()`, which freezes this module before a single PTY is
 * killed — otherwise the dying CLIs would read as "the user left the
 * session" and empty every record on the way out.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const fsSafe = require('./fsSafe');
const core = require('./sessionRestoreStore');
const { IPC } = require('../shared/ipcChannels');
const { FRAME_HOME_DIR } = require('../shared/frameConstants');

const STORE_FILE = 'session-restore.json';
const REPORT_DIR = 'session-reports';
// A restore that never reports back (renderer gone mid-restore) stops
// holding its project's record after this long.
const RESTORE_HOLD_MS = 60 * 1000;

let storePath = null;
let reportDir = null;
let state = core.normalizeStore(null);
const live = {};
const shellPids = new Map(); // terminalId → PTY shell pid, for the foreground check
const restoring = new Map(); // projectPath → hold timer while its restore runs
// Projects whose Chief was started or resumed in this window's life. Until
// then the saved Chief is still to come back, so a rewrite of the record (an
// ordinary session restored first) must carry it over.
const chiefSettled = new Set();
let frozen = false;
// Frame Server's caps and its delay before an ended session leaves the file
// (`init`); the desktop keeps the defaults.
let caps = {};
let endDelayMs = 0;
let watcher = null;
let scanTimer = null;

/**
 * Create the report directory, drop last run's leftovers (their terminals
 * are gone), load the store and start watching. The options are Frame
 * Server's: its own `base` folder, `maxProjects` / `maxRestore` (one project
 * has many workspaces there), and `endDelay` — a service manager stops the
 * agents at the same moment as the server, so an agent seen leaving is
 * written down only once the server has outlived it by that much.
 */
function init({ base = path.join(os.homedir(), FRAME_HOME_DIR), maxProjects, maxRestore, endDelay = 0 } = {}) {
  caps = { ...(maxProjects ? { maxProjects } : {}), ...(maxRestore ? { max: maxRestore } : {}) };
  endDelayMs = endDelay;
  storePath = path.join(base, STORE_FILE);
  reportDir = path.join(base, REPORT_DIR);

  try {
    fs.mkdirSync(reportDir, { recursive: true });
    for (const name of fs.readdirSync(reportDir)) {
      try { fs.unlinkSync(path.join(reportDir, name)); } catch (_) { /* next */ }
    }
  } catch (err) {
    console.warn('[session-restore] report directory unavailable:', err.message);
  }

  const { data } = fsSafe.readJsonWithRecovery(storePath);
  state = core.normalizeStore(data);

  try {
    watcher = fsSafe.safeWatch(reportDir, null, scheduleScan, () => { watcher = null; });
  } catch (err) {
    console.warn('[session-restore] cannot watch reports:', err.message);
  }
}

/**
 * The transcript of the session running in a terminal, as its SessionStart
 * hook reported it (lead-agent T05), or null.
 */
function transcriptFor(terminalId) {
  const entry = live[terminalId];
  return entry && entry.transcriptPath ? { transcriptPath: entry.transcriptPath, sessionId: entry.sessionId, cwd: entry.cwd } : null;
}

/** The env a PTY needs so its CLIs can report. Empty when init failed. */
function envFor(terminalId) {
  if (!reportDir) return {};
  return { FRAME_TERMINAL_ID: terminalId, FRAME_SESSION_DIR: reportDir };
}

// ─── persistence ──────────────────────────────────────────

function writeStore() {
  if (!storePath) return;
  try {
    fsSafe.writeFileAtomic(storePath, JSON.stringify(state, null, 2) + '\n');
  } catch (err) {
    console.warn('[session-restore] could not save:', err.message);
  }
}

const sameRecord = (a, b) =>
  JSON.stringify({ ...(a || {}), savedAt: 0 }) === JSON.stringify({ ...(b || {}), savedAt: 0 });

/** Rewrite one project's record from its live terminals. */
function persist(projectPath) {
  if (!projectPath || frozen || restoring.has(projectPath)) return;
  const record = core.projectRecord(live, projectPath, Date.now());
  const previous = state.projects[projectPath];
  if (!record.chief && previous && previous.chief && !chiefSettled.has(projectPath)) record.chief = previous.chief;
  if (core.isEmptyRecord(record) && !previous) return;
  if (previous && sameRecord(previous, record)) return;
  core.putRecord(state, projectPath, record, caps);
  writeStore();
}

/** Rewrite a record after a session ended by itself (`init`'s endDelay). */
function persistEnd(projectPath) {
  if (!projectPath || !endDelayMs) return persist(projectPath);
  const timer = setTimeout(() => persist(projectPath), endDelayMs);
  if (timer.unref) timer.unref();
  return undefined;
}

// ─── terminal lifecycle (ptyManager) ──────────────────────

function registerTerminal(terminalId, { projectPath = null, workspaceId = 'main', shellPid = null, lead = false } = {}) {
  // A new terminal after a teardown means the app is in use again (reload).
  frozen = false;
  if (shellPid) shellPids.set(terminalId, shellPid);
  core.registerTerminal(live, terminalId, { projectPath, workspaceId, lead, createdAt: Date.now() });
}

function onForeground(terminalId, processName, shellName) {
  if (frozen) return;
  persistEnd(core.applyForeground(live, terminalId, { processName, shellName }));
}

/** The user closed the terminal or its shell exited. */
function onClose(terminalId) {
  shellPids.delete(terminalId);
  if (frozen) return;
  persistEnd(core.applyClose(live, terminalId));
}

/** App teardown: keep every record exactly as it is. */
function freeze() {
  frozen = true;
  chiefSettled.clear(); // the next window restores the Chief again
}

// ─── the Chief (leadManager) ──────────────────────────────

const transcriptExists = (p) => fs.existsSync(p);

/** The Chief session this project left running, still to be resumed: `{ sessionId, transcriptPath }` or null. */
function savedChief(projectPath) {
  if (chiefSettled.has(projectPath)) return null;
  return core.planChief(state.projects[projectPath], transcriptExists);
}

/** The Chief was launched in its terminal: fresh, or resuming `session`. */
function chiefStarted(terminalId, projectPath, session = null) {
  chiefSettled.add(projectPath);
  persist(core.applyChiefStart(live, terminalId, session));
}

/** Its launch failed; there is nothing to bring back next time. */
function chiefStopped(terminalId) {
  if (frozen) return;
  persist(core.applyChiefStop(live, terminalId));
}

// ─── Frame Server (src/server/restore.js) ─────────────────

/** Keys with a saved record: project paths, and core.HOME_KEY. */
const savedKeys = () => Object.keys(state.projects);

/** File a server terminal under its key, with what it takes to reopen it as the same kind. */
function setPlace(terminalId, place) {
  persist(core.setPlace(live, terminalId, place));
}

/** A reopened terminal now stands for a saved session. */
function claim(terminalId, session) {
  persist(core.applyClaim(live, terminalId, session));
}

function setName(terminalId, name) {
  persist(core.applyMeta(live, terminalId, { name }));
}

/** The resume of a waiting claim is being typed. */
function resumed(terminalId) {
  return core.applyResumed(live, terminalId);
}

/** The user took a waiting terminal over. */
function release(terminalId) {
  persist(core.applyRelease(live, terminalId));
}

/** The resume failed. */
function drop(terminalId) {
  persist(core.applyDrop(live, terminalId));
}

/** What the CLI's own files say runs in a terminal: `{ terminalId, tool, pid, pids, sessionId, transcriptPath, cwd }`. */
function observe(found) {
  if (frozen || !found || !core.isSessionId(found.sessionId)) return;
  // A new process in the Chief terminal is not the Chief (isChiefReport).
  persist(core.applyReport(live, { ...found, observed: true, source: 'startup' }));
}

/** `{ tool, sessionId, transcriptPath }` recorded for a terminal, or null. */
function sessionOf(terminalId) {
  const e = live[terminalId];
  return e && e.sessionId ? { tool: e.tool, sessionId: e.sessionId, transcriptPath: e.transcriptPath } : null;
}

/** The user closed the terminal of a Chief that was still to be resumed: it is not brought back again. */
function settleChief(projectPath) {
  chiefSettled.add(projectPath);
  persist(projectPath);
}

/** Drop a saved record whose project is gone. */
function forget(key) {
  if (!state.projects[key]) return;
  delete state.projects[key];
  writeStore();
}

// ─── reports ──────────────────────────────────────────────

function scheduleScan() {
  if (scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    scanReports();
  }, 100);
}

function scanReports() {
  let names;
  try {
    names = fs.readdirSync(reportDir);
  } catch (_) {
    return;
  }
  for (const name of names) {
    if (!core.parseReportName(name)) continue;
    const file = path.join(reportDir, name);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
      fs.unlinkSync(file);
    } catch (_) {
      continue;
    }
    if (frozen) continue;
    const report = core.parseReport(name, text);
    if (!report || !live[report.terminalId]) continue;
    isForegroundJob(report.pid, shellPids.get(report.terminalId), (ok) => {
      if (ok && !frozen) persist(core.applyReport(live, report));
    });
  }
}

/**
 * Is `pid` the terminal's foreground job? A CLI started from inside a
 * session's Bash tool inherits the env and reports too, but sits in another
 * process group (measurements.md §3). Windows has no tpgid; there the
 * report is taken as is.
 */
function isForegroundJob(pid, shellPid, callback) {
  if (process.platform === 'win32') return callback(true);
  if (!pid || !shellPid) return callback(false);
  execFile('ps', ['-o', 'pid=,pgid=,tpgid=', '-p', `${pid},${shellPid}`], (err, out) => {
    if (err && !out) return callback(false);
    const rows = {};
    for (const line of String(out || '').trim().split('\n')) {
      const [p, pgid, tpgid] = line.trim().split(/\s+/).map(Number);
      if (p) rows[p] = { pgid, tpgid };
    }
    const cli = rows[pid];
    const shell = rows[shellPid];
    callback(!!(cli && shell && shell.tpgid > 0 && cli.pgid === shell.tpgid));
  });
}

// ─── renderer ─────────────────────────────────────────────

/**
 * A project's restore plan. Holds the project's record until the renderer
 * says the restore is done, so the first claimed terminal does not rewrite
 * the record down to one session while the rest are still being opened.
 */
function take(projectPath) {
  const plan = core.planRestore(state.projects[projectPath], transcriptExists, caps);
  if (plan.sessions.length > 0) {
    clearTimeout(restoring.get(projectPath));
    restoring.set(projectPath, setTimeout(() => restoreDone(projectPath), RESTORE_HOLD_MS));
  }
  return plan;
}

function restoreDone(projectPath) {
  if (!restoring.has(projectPath)) return;
  clearTimeout(restoring.get(projectPath));
  restoring.delete(projectPath);
  persist(projectPath);
}

/**
 * The project to open on launch instead of the default one: the project the
 * user left, but only when it has sessions (or a Chief) to resume. Otherwise null, and the
 * default project (the front of the project list) opens as it always has.
 */
function launchProject() {
  const last = state.lastActiveProject;
  if (!last) return null;
  const record = state.projects[last];
  const any = core.planRestore(record, transcriptExists).sessions.length > 0 || core.planChief(record, transcriptExists);
  return any ? last : null;
}

function setLastActiveProject(projectPath) {
  const next = typeof projectPath === 'string' ? projectPath : null;
  if (state.lastActiveProject === next) return;
  state.lastActiveProject = next;
  writeStore();
}

function setupIPC(ipcMain) {
  ipcMain.handle(IPC.SESSION_RESTORE_TAKE, (event, projectPath) => take(projectPath));
  ipcMain.on(IPC.SESSION_RESTORE_DONE, (event, projectPath) => restoreDone(projectPath));
  ipcMain.on(IPC.SESSION_RESTORE_CLAIM, (event, { terminalId, ...claim } = {}) => {
    persist(core.applyClaim(live, terminalId, claim));
  });
  ipcMain.on(IPC.SESSION_RESTORE_META, (event, { terminalId, ...meta } = {}) => {
    persist(core.applyMeta(live, terminalId, meta));
  });
  ipcMain.handle(IPC.SESSION_RESTORE_GET_LAST_PROJECT, () => launchProject());
  ipcMain.on(IPC.SESSION_RESTORE_SET_LAST_PROJECT, (event, projectPath) => setLastActiveProject(projectPath));
}

module.exports = {
  init,
  envFor,
  transcriptFor,
  registerTerminal,
  onForeground,
  onClose,
  freeze,
  savedChief,
  chiefStarted,
  chiefStopped,
  take,
  restoreDone,
  savedKeys,
  setPlace,
  claim,
  setName,
  resumed,
  release,
  drop,
  observe,
  sessionOf,
  settleChief,
  forget,
  setupIPC
};
