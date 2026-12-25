/**
 * Which AI session runs in which terminal, and what each project restores.
 *
 * Pure by contract: no `electron`, no `fs`, no clock of its own. The wrapper
 * (`sessionRestore.js`) owns the file, the report directory and the process
 * checks; this module owns every decision about what those inputs mean, so
 * the decisions can be tested without standing any of that up.
 *
 * Two shapes:
 *
 *  - **live** — `{ [terminalId]: entry }` for this process's terminals. An
 *    entry carries a session only once its CLI reported one (SessionStart
 *    hook) or a restore claimed one. Plain shells never get a session, which
 *    is the whole of "plain shells are not restored".
 *  - **store** — what `~/.frame/session-restore.json` holds: the last active
 *    project and one record per project. A project's record is rewritten only
 *    from live events that concern it, so a project nobody opened this run
 *    keeps the record it had at the last quit.
 *
 * The Chief's session is kept apart from the ordinary ones, as the record's
 * `chief`: it goes back into the Chief terminal, through Start Chief's own
 * launch, and must never be reopened as an ordinary terminal.
 *
 * Frame Server runs the same rules (restore-server-sessions-on-restart). It
 * adds three things to an entry: `place` (which server terminal it is, so it
 * is reopened as the same kind), `awaiting` (reopened, its resume not typed
 * yet) and `reported` (the pid whose hook named the session). Terminals
 * without a project — home terminals — are filed there under HOME_KEY.
 *
 * Reducers mutate `live` and return the project path whose record must be
 * rewritten, or null when nothing persistent changed.
 */

const path = require('path');
const { baseName } = require('../shared/leadRules');

const STORE_VERSION = 1;

/** The CLIs whose sessions are captured and resumed. */
const TOOLS = ['claude', 'codex'];

/** Project records kept, most recently saved first — same cap as the
 *  renderer's localStorage terminal record. */
const MAX_PROJECTS = 20;

/** One project restores at most this many terminals — the per-project
 *  terminal cap in ptyManager / terminalManager. */
const MAX_RESTORE = 9;

/** The record key of a server's home terminals, which have no project. */
const HOME_KEY = '~home';

// Session ids reach a command line, so they must be exactly what the CLIs
// name their transcripts: a UUID, nothing else. Codex ids are UUIDv7-shaped
// and pass the same check (measurements.md §2).
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// `<terminalId>.<tool>.<pid>.json`, written by the hook (frameTemplates).
const REPORT_NAME_RE = /^(term-\d+)\.(claude|codex)\.(\d+)\.json$/;

function isAbsolutePath(value) {
  return typeof value === 'string' && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value));
}

function isSessionId(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Parse a report file's name. Anything else in the directory — the hook's
 * `.tmp` half-writes included — is not a report.
 */
function parseReportName(name) {
  const m = REPORT_NAME_RE.exec(String(name || ''));
  if (!m) return null;
  return { terminalId: m[1], tool: m[2], pid: Number(m[3]) };
}

/**
 * A report is the CLI's SessionStart payload, verbatim. Returns null for a
 * name that is not a report, unparseable JSON, a non-UUID session id or a
 * missing transcript path — a session that cannot be checked for existence
 * is a session that cannot be restored safely.
 */
function parseReport(name, text) {
  const meta = parseReportName(name);
  if (!meta) return null;
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (_) {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  if (!isSessionId(payload.session_id)) return null;
  if (!isAbsolutePath(payload.transcript_path)) return null;
  return {
    ...meta,
    sessionId: payload.session_id,
    transcriptPath: payload.transcript_path,
    cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
    source: typeof payload.source === 'string' ? payload.source : null
  };
}

// ─── live map ─────────────────────────────────────────────

function emptyEntry(terminalId, projectPath, createdAt, workspaceId, lead) {
  return {
    terminalId,
    // The Chief terminal. Its session counts only while `chiefRunning`: a
    // plain `claude` typed there is not the Chief. `pid` is the Chief's CLI.
    lead: !!lead,
    chiefRunning: false,
    pid: null,
    // Frame Server: what kind of terminal this is there, saved as it is.
    place: null,
    // Reopened for a saved session whose resume is not typed yet: whatever a
    // shell profile runs meanwhile is not the agent coming and going.
    awaiting: false,
    // The process whose SessionStart hook named the session.
    reported: null,
    projectPath: projectPath || null,
    // Which workspace of the project the terminal belongs to (workspaces
    // spec); 'main' is the project's own checkout.
    workspaceId: workspaceId || 'main',
    createdAt,
    tool: null,
    sessionId: null,
    transcriptPath: null,
    cwd: null,
    name: null,
    active: false,
    // An agent has been seen in the foreground. Only an agent → shell
    // transition ends a session: a restored terminal sits at its shell
    // prompt until the resume command lands, and must not be dropped then.
    seenAgent: false
  };
}

function hasSession(entry) {
  return !!(entry && entry.sessionId);
}

function endSession(entry) {
  entry.tool = null;
  entry.sessionId = null;
  entry.transcriptPath = null;
  entry.seenAgent = false;
  entry.chiefRunning = false;
  entry.pid = null;
  entry.awaiting = false;
  entry.reported = null;
}

/** A PTY was spawned. Terminals without a project (global) are never restored. */
function registerTerminal(live, terminalId, { projectPath = null, createdAt = 0, workspaceId = 'main', lead = false } = {}) {
  if (lead) {
    // One Chief per project: a new Chief terminal means the earlier one is
    // gone (a window reload), and its session must not outlive it here.
    for (const other of Object.values(live)) {
      if (other.lead && other.projectPath === projectPath && other.terminalId !== terminalId) delete live[other.terminalId];
    }
  }
  if (!live[terminalId]) live[terminalId] = emptyEntry(terminalId, projectPath, createdAt, workspaceId, lead);
  return null;
}

/** Frame Server: file a terminal under `key` (a home terminal has no project) with its `place`. */
function setPlace(live, terminalId, { key = null, place = null } = {}) {
  const entry = live[terminalId];
  if (!entry) return null;
  if (!entry.projectPath && key) entry.projectPath = key;
  entry.place = place;
  return hasSession(entry) ? entry.projectPath : null;
}

/**
 * Frame is launching the Chief in its terminal: fresh, or resuming `session`.
 * A resumed one is recorded at once, before its CLI reports.
 */
function applyChiefStart(live, terminalId, session = null) {
  const entry = live[terminalId];
  if (!entry || !entry.lead || !entry.projectPath) return null;
  endSession(entry);
  entry.chiefRunning = true;
  if (session && isSessionId(session.sessionId)) {
    entry.tool = 'claude';
    entry.sessionId = session.sessionId;
    entry.transcriptPath = session.transcriptPath || null;
  }
  return entry.projectPath;
}

/** A terminal's session came to nothing (its resume failed): the terminal is at the shell. */
function applyDrop(live, terminalId) {
  const entry = live[terminalId];
  if (!entry) return null;
  const had = hasSession(entry);
  endSession(entry);
  return had ? entry.projectPath : null;
}

/** The Chief's launch came to nothing: its terminal is back at the shell. */
function applyChiefStop(live, terminalId) {
  const entry = live[terminalId];
  return entry && entry.lead ? applyDrop(live, terminalId) : null;
}

/**
 * Whether a report from the Chief terminal is about the Chief. Another CLI
 * process there — the Chief left and a plain `claude` started between two
 * foreground polls — is not; /clear and compaction stay in the same one.
 */
function isChiefReport(entry, report) {
  if (!entry.chiefRunning || report.tool !== 'claude') return false;
  const newProcess = entry.pid !== null && report.pid !== entry.pid && ['startup', 'resume'].includes(report.source);
  return !newProcess;
}

/**
 * A CLI reported its session. The caller has already checked the reporter is
 * the terminal's foreground job; an unknown terminal (closed, or from another
 * process) is ignored.
 *
 * `observed`: not a hook's report but what Frame Server read from the CLI's
 * own files; `pids` are the processes of that foreground job. It never
 * overrules a hook report from one of them.
 */
function applyReport(live, report) {
  const entry = live[report.terminalId];
  if (!entry || !entry.projectPath) return null;
  if (report.observed && hasSession(entry) && entry.reported !== null && (report.pids || [report.pid]).includes(entry.reported)) return null;
  if (entry.lead) {
    if (!isChiefReport(entry, report)) return applyChiefStop(live, report.terminalId);
    entry.pid = report.pid;
  }
  const changed = entry.sessionId !== report.sessionId || entry.tool !== report.tool
    || entry.transcriptPath !== report.transcriptPath;
  entry.tool = report.tool;
  entry.sessionId = report.sessionId;
  entry.transcriptPath = report.transcriptPath;
  entry.cwd = report.cwd || entry.cwd;
  entry.reported = report.observed ? null : report.pid;
  entry.awaiting = false;
  entry.seenAgent = true;
  return changed ? entry.projectPath : null;
}

/**
 * The renderer opened this terminal to resume a saved session. Registered
 * before the CLI starts so the record keeps it even if the hook never
 * reports (an untrusted Codex hook, say). `awaiting`: the resume is typed
 * later (Frame Server resumes one session at a time) — see `applyResumed`.
 */
function applyClaim(live, terminalId, { tool, sessionId, transcriptPath, cwd = null, name = null, awaiting = false } = {}) {
  const entry = live[terminalId];
  if (!entry || !entry.projectPath) return null;
  if (!TOOLS.includes(tool) || !isSessionId(sessionId)) return null;
  entry.tool = tool;
  entry.sessionId = sessionId;
  entry.transcriptPath = transcriptPath || null;
  entry.cwd = cwd || entry.cwd;
  if (name) entry.name = name;
  entry.seenAgent = false;
  entry.awaiting = !!awaiting;
  return entry.projectPath;
}

/** A waiting claim's resume command is being typed now: its terminal counts like any other. */
function applyResumed(live, terminalId) {
  const entry = live[terminalId];
  if (!entry || !entry.awaiting) return false;
  entry.awaiting = false;
  entry.seenAgent = false;
  return true;
}

/** The user took a waiting terminal over: forget its claim. A session that reported itself there meanwhile stays. */
function applyRelease(live, terminalId) {
  const entry = live[terminalId];
  return entry && entry.awaiting ? applyDrop(live, terminalId) : null;
}

/** Rename and focus, from the renderer. `active: true` clears the flag on
 *  the project's other terminals — one active terminal per project. The Chief
 *  has neither: its name is fixed and restoring it moves no focus. */
function applyMeta(live, terminalId, { name, active } = {}) {
  const entry = live[terminalId];
  if (!entry || !entry.projectPath || entry.lead) return null;
  let changed = false;
  if (name !== undefined && (name || null) !== entry.name) {
    entry.name = name || null;
    changed = true;
  }
  if (active === true && !entry.active) {
    for (const other of Object.values(live)) {
      if (other.projectPath === entry.projectPath) other.active = false;
    }
    entry.active = true;
    changed = true;
  }
  return changed ? entry.projectPath : null;
}

/**
 * The terminal's foreground process changed (ptyManager's poll). Anything
 * but the shell counts as the agent being up; the shell again after that
 * means the user left the CLI, and the session leaves the record.
 */
function applyForeground(live, terminalId, { processName, shellName } = {}) {
  const entry = live[terminalId];
  if (!entry || !processName || entry.awaiting) return null;
  if (baseName(processName) !== baseName(shellName)) {
    entry.seenAgent = true;
    return null;
  }
  if (!entry.seenAgent) return null;
  if (!hasSession(entry)) {
    entry.chiefRunning = false; // a Chief that left before its CLI reported
    return null;
  }
  endSession(entry);
  return entry.projectPath;
}

/** The user closed the terminal, or its shell exited. Never called during
 *  app teardown — the wrapper is frozen then. */
function applyClose(live, terminalId) {
  const entry = live[terminalId];
  if (!entry) return null;
  delete live[terminalId];
  return hasSession(entry) ? entry.projectPath : null;
}

// ─── store ────────────────────────────────────────────────

function normalizeStore(raw) {
  const store = { version: STORE_VERSION, lastActiveProject: null, projects: {} };
  if (!raw || typeof raw !== 'object') return store;
  if (typeof raw.lastActiveProject === 'string') store.lastActiveProject = raw.lastActiveProject;
  if (raw.projects && typeof raw.projects === 'object') {
    for (const [projectPath, record] of Object.entries(raw.projects)) {
      if (record && Array.isArray(record.sessions)) store.projects[projectPath] = record;
    }
  }
  return store;
}

/** A project's record, projected from its live terminals, oldest first. The
 *  Chief is in `chief`, present only while one runs. */
function projectRecord(live, projectPath, now) {
  const running = Object.values(live)
    .filter((e) => e.projectPath === projectPath && hasSession(e))
    .sort((a, b) => a.createdAt - b.createdAt);
  const entries = running.filter((e) => !e.lead);
  const chief = running.find((e) => e.lead);
  const active = entries.find((e) => e.active);
  return {
    savedAt: now,
    activeSessionId: active ? active.sessionId : null,
    sessions: entries.map((e) => ({
      tool: e.tool,
      sessionId: e.sessionId,
      transcriptPath: e.transcriptPath,
      cwd: e.cwd,
      name: e.name,
      workspaceId: e.workspaceId || 'main',
      ...(e.place ? { place: e.place } : {})
    })),
    ...(chief ? { chief: { sessionId: chief.sessionId, transcriptPath: chief.transcriptPath } } : {})
  };
}

/** Nothing to restore: no ordinary session and no Chief. */
function isEmptyRecord(record) {
  return !record || (record.sessions.length === 0 && !record.chief);
}

/**
 * Write a project's record into the store. An empty record removes the
 * project — nothing to restore is the same as no record. Prunes to
 * `maxProjects` by `savedAt`, never dropping the project just written.
 */
function putRecord(store, projectPath, record, { maxProjects = MAX_PROJECTS } = {}) {
  if (!projectPath) return store;
  if (isEmptyRecord(record)) {
    delete store.projects[projectPath];
    return store;
  }
  store.projects[projectPath] = record;
  const others = Object.keys(store.projects).filter((k) => k !== projectPath);
  const excess = others.length - (maxProjects - 1);
  if (excess > 0) {
    others
      .sort((a, b) => (store.projects[a].savedAt || 0) - (store.projects[b].savedAt || 0))
      .slice(0, excess)
      .forEach((k) => delete store.projects[k]);
  }
  return store;
}

/**
 * What to reopen for a project: its saved sessions whose transcript still
 * exists, in saved order, capped at `max`. `exists` is injected so the
 * wrapper does the disk check and a test can pin it.
 */
function planRestore(record, exists, { max = MAX_RESTORE } = {}) {
  if (!record || !Array.isArray(record.sessions)) return { sessions: [], activeSessionId: null };
  // The Chief's conversation is never also an ordinary terminal, even when
  // the user had it open in one as well.
  const chief = planChief(record, exists);
  const seen = new Set(chief ? [chief.sessionId] : []);
  const sessions = [];
  for (const s of record.sessions) {
    if (!s || !TOOLS.includes(s.tool) || !isSessionId(s.sessionId)) continue;
    if (seen.has(s.sessionId)) continue;
    if (!s.transcriptPath || !exists(s.transcriptPath)) continue;
    seen.add(s.sessionId);
    sessions.push({
      tool: s.tool,
      sessionId: s.sessionId,
      transcriptPath: s.transcriptPath,
      cwd: s.cwd || null,
      name: s.name || null,
      workspaceId: typeof s.workspaceId === 'string' && s.workspaceId ? s.workspaceId : 'main',
      ...(s.place && typeof s.place === 'object' ? { place: s.place } : {})
    });
    if (sessions.length >= max) break;
  }
  const activeSessionId = sessions.some((s) => s.sessionId === record.activeSessionId)
    ? record.activeSessionId
    : null;
  return { sessions, activeSessionId };
}

/** The Chief session to resume for a project, or null: `{ sessionId, transcriptPath }`. */
function planChief(record, exists) {
  const c = record && record.chief;
  if (!c || !isSessionId(c.sessionId) || !c.transcriptPath || !exists(c.transcriptPath)) return null;
  return { sessionId: c.sessionId, transcriptPath: c.transcriptPath };
}

module.exports = {
  STORE_VERSION,
  TOOLS,
  MAX_PROJECTS,
  MAX_RESTORE,
  HOME_KEY,
  isSessionId,
  parseReportName,
  parseReport,
  registerTerminal,
  setPlace,
  applyReport,
  applyClaim,
  applyResumed,
  applyRelease,
  applyDrop,
  applyMeta,
  applyForeground,
  applyClose,
  applyChiefStart,
  applyChiefStop,
  normalizeStore,
  projectRecord,
  putRecord,
  isEmptyRecord,
  planRestore,
  planChief
};
