/**
 * Server terminals — the PTYs of server workspaces (server-workspaces spec, T4).
 *
 * The one interface a later pty-host daemon can replace. Today it drives
 * Frame's own `ptyManager` inside Frame Server (through the electron shim's
 * fake window) and keeps a screen mirror per terminal so a desktop that
 * comes back can redraw the exact screen.
 *
 * Ids: ptyManager's `term-<n>` is exposed as `srv-<boot>-<n>` (serverRouting),
 * so the desktop can route by id, its local teardown never touches these, and
 * an id from before a server restart never names a new terminal
 * (server-hardening T3: `<boot>` is a nonce per server process).
 *
 * Methods: terminals.create / input / resize / destroy / list / attach / label.
 * For the server's own parts: closeWorkspace (an archived workspace's
 * terminals are closed here, whether or not a desktop is connected).
 * Events:  terminal.output { terminalId, data }
 *          terminal.process { terminalId, processName, shellName, commandLine }
 *          terminal.destroyed { terminalId, exitCode }
 * The PTYs live as long as the server process: a desktop disconnecting
 * changes nothing here. After a restart src/server/restore.js reopens the
 * terminals that had a Claude Code or Codex session, through
 * `restoreTerminal`; what kind each was is kept with its session
 * (sessionRestore's `place`).
 */

const { IPC } = require('../shared/ipcChannels');
const crypto = require('crypto');
const os = require('os');
const { serverTerminalId, parseServerTerminalId } = require('../shared/serverRouting');
const { createMirror } = require('./screenMirror');
const { cleanLabel } = require('../shared/terminalLabels');
const logger = require('../main/logger');
const { execFile } = require('child_process');
const procTable = require('../shared/procTable');

const LOCAL_PREFIX = 'term-';
// After an archived workspace's terminals were closed: how long what they
// started may take to go on its own before it is killed.
const SWEEP_GRACE_MS = 2000;
const SWEEP_POLL_MS = 250;

/** Every process with its session id: `ps -A -o pid=,sess=` (Linux procps). */
function listSessions() {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,sess='], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : String(stdout || ''));
    });
  });
}

/**
 * What a closed terminal left behind (server-memory-and-test-load). Closing a
 * PTY hangs up its session; a process that ignores that keeps running and
 * keeps its memory. `sessionIds` are the closed terminals' shell pids, which
 * are their session ids: whatever is still in those sessions after the grace
 * time is sent SIGKILL. A process that started a session of its own is not
 * found. Linux only — elsewhere `ps` has no numeric session column.
 * Resolves `{ killed }`.
 */
async function sweepSessions(sessionIds, { platform = process.platform, list = listSessions, kill = (pid) => process.kill(pid, 'SIGKILL'), graceMs = SWEEP_GRACE_MS, pollMs = SWEEP_POLL_MS } = {}) {
  const ids = (sessionIds || []).filter((id) => Number.isInteger(id) && id > 0);
  if (platform !== 'linux' || !ids.length) return { killed: 0 };
  const left = async () => procTable.sessionMembers(procTable.parseRows(await list(), ['pid', 'sess']), ids);
  const deadline = Date.now() + graceMs;
  let members = await left();
  while (members.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    members = await left();
  }
  let killed = 0;
  for (const pid of members) {
    try { kill(pid); killed += 1; } catch (_) { /* gone in the meantime */ }
  }
  return { killed };
}

const BOOT = crypto.randomBytes(3).toString('hex');
const toServerId = (id) => (id && id.startsWith(LOCAL_PREFIX) ? serverTerminalId(id.slice(LOCAL_PREFIX.length), BOOT) : id);
// An id of another boot names no terminal here.
const toLocalId = (id) => {
  const p = parseServerTerminalId(id);
  if (!p) return id;
  return p.boot === BOOT ? `${LOCAL_PREFIX}${p.n}` : `${LOCAL_PREFIX}gone-${p.n}`;
};

/**
 * Wire terminals into the server: `shim` is the installed electron shim,
 * `registerMethods` / `broadcast` come from the server entry.
 */
function setup({ shim, registerMethods, broadcast, sweep = sweepSessions }) {
  const ptyManager = require('../main/ptyManager');
  const sessionRestore = require('../main/sessionRestore');
  const { HOME_KEY } = require('../main/sessionRestoreStore');
  ptyManager.init(shim.fakeWindow);
  const meta = new Map(); // srv id → { projectPath, workspaceId, cwd, createdAt, mirror, process }

  shim.onSend((channel, payload) => {
    if (!payload || !payload.terminalId) return;
    const terminalId = toServerId(payload.terminalId);
    const m = meta.get(terminalId);
    if (channel === IPC.TERMINAL_OUTPUT_ID) {
      if (m) m.mirror.write(payload.data);
      broadcast('terminal.output', { terminalId, data: payload.data });
    } else if (channel === IPC.TERMINAL_PROCESS_DATA) {
      const p = { terminalId, processName: payload.processName, shellName: payload.shellName, commandLine: payload.commandLine };
      if (m) m.process = p;
      broadcast('terminal.process', p);
    } else if (channel === IPC.TERMINAL_DESTROYED) {
      if (m) { m.mirror.dispose(); meta.delete(terminalId); }
      broadcast('terminal.destroyed', { terminalId, exitCode: payload.exitCode });
    }
  });

  const describe = (terminalId, m) => ({
    terminalId,
    projectPath: m.projectPath,
    workspaceId: m.workspaceId,
    home: !!m.home,
    lead: !!m.lead,
    // A terminal the server Chief opened (work-queue T11): a queue item's in
    // the project's clone, adopted under that project's main; one for its own
    // work in a server workspace, adopted under that workspace's row
    // (chief-delegation-without-the-queue T05).
    ...(m.queue ? { queue: true, name: m.name || null } : {}),
    homeFor: m.homeFor || null,
    homeWorkspace: m.homeWorkspace || null,
    cwd: m.cwd,
    createdAt: m.createdAt,
    ...m.mirror.size,
    process: m.process || null
  });

  const need = (terminalId) => {
    const m = meta.get(terminalId);
    if (!m || !ptyManager.hasTerminal(toLocalId(terminalId))) throw new Error(`No server terminal ${terminalId}`);
    return m;
  };

  /**
   * One terminal on this server. `queue` + `name` (work-queue T11): a queue
   * item's terminal opened by the server Chief — never from a desktop call.
   */
  function create({ projectPath = null, workspaceId = 'main', cwd = null, cols = 80, rows = 24, shell = null, extraEnv = null, home = false, homeFor = null, homeWorkspace = null, lead = false } = {}, { queue = false, name = null } = {}) {
    // A home terminal (server-onboarding): the user's home folder, no
    // project or workspace here; `homeFor` names the desktop project it was
    // opened from so a reconnecting desktop can adopt it there.
    if (home === true) {
      projectPath = null;
      workspaceId = null;
      cwd = os.homedir();
    }
    // A server Chief (lead-agent T11): one per server project path, enforced
    // by ptyManager here, outside the cap, in the project's server clone.
    const isLead = lead === true && home !== true && !!projectPath;
    const localId = ptyManager.createTerminal(cwd, projectPath, shell, extraEnv, workspaceId || 'main', { lead: isLead });
    const terminalId = toServerId(localId);
    const mirror = createMirror({ cols, rows });
    meta.set(terminalId, { projectPath, workspaceId, lead: isLead, home: home === true, homeFor: home === true && typeof homeFor === 'string' ? homeFor : null, homeWorkspace: home === true && typeof homeWorkspace === 'string' ? homeWorkspace : null, ...(queue ? { queue: true, name: name || null } : {}), cwd: (ptyManager.getTerminalInfo(localId) || {}).cwd || cwd, createdAt: Date.now(), mirror, process: null });
    if (cols !== 80 || rows !== 24) ptyManager.resizeTerminal(localId, cols, rows);
    // What it takes to open it as the same kind after a restart.
    const m = meta.get(terminalId);
    if (m.home) sessionRestore.setPlace(localId, { key: HOME_KEY, place: { terminalId, home: true, homeFor: m.homeFor, homeWorkspace: m.homeWorkspace } });
    else if (m.queue) sessionRestore.setPlace(localId, { place: { terminalId, queue: true, name: m.name } });
    return { terminalId, cols, rows };
  }

  /**
   * Close one terminal; `why` is logged next to ptyManager's "Destroyed
   * terminal" so a vanished terminal is traceable. The PTY's exit sends
   * terminal.destroyed (ptyManager → fake window).
   */
  function destroy(terminalId, why) {
    if (meta.has(terminalId)) {
      logger.info('terminals', `Close requested for ${terminalId} ${why}`);
      ptyManager.destroyTerminal(toLocalId(terminalId));
    }
    const m = meta.get(terminalId);
    if (m) { m.mirror.dispose(); meta.delete(terminalId); }
  }

  registerMethods({
    // The shells that exist on this machine (server-linux-readiness): a
    // server workspace's "+" menu lists these, not the desktop's.
    'terminals.shells': async () => ptyManager.getAvailableShells(),
    'terminals.create': async (opts = {}) => create(opts),
    'terminals.input': async ({ terminalId, data }) => {
      need(terminalId);
      if (typeof data === 'string' && data) {
        ptyManager.noteUserInput(toLocalId(terminalId), data);
        ptyManager.writeToTerminal(toLocalId(terminalId), data);
      }
      return null;
    },
    'terminals.resize': async ({ terminalId, cols, rows }) => {
      const m = need(terminalId);
      if (cols > 0 && rows > 0) {
        ptyManager.resizeTerminal(toLocalId(terminalId), cols, rows);
        m.mirror.resize(cols, rows);
      }
      return null;
    },
    'terminals.destroy': async ({ terminalId, reason = null }) => {
      // The desktop says why (its closeTerminal callers).
      destroy(terminalId, `by the desktop: ${typeof reason === 'string' && reason ? reason.slice(0, 500) : 'no reason given (older desktop)'}`);
      return null;
    },
    'terminals.list': async ({ projectPath = null } = {}) => {
      const out = [];
      for (const [terminalId, m] of meta) {
        if (!ptyManager.hasTerminal(toLocalId(terminalId))) continue;
        if (projectPath && m.projectPath !== projectPath) continue;
        out.push(describe(terminalId, m));
      }
      return out.sort((a, b) => a.createdAt - b.createdAt);
    },
    'terminals.attach': async ({ terminalId }) => {
      const m = need(terminalId);
      const snap = await m.mirror.snapshot();
      return { ...describe(terminalId, m), screen: snap.screen, cols: snap.cols, rows: snap.rows };
    },
    // The name a desktop window shows for the terminal ("2nd Terminal", a
    // rename), sent when it changes: this server's Chief lists terminals by
    // it. With several desktops, the last one to say wins.
    'terminals.label': async ({ terminalId, name = null } = {}) => {
      const m = meta.get(terminalId);
      if (m) {
        m.label = cleanLabel(name);
        sessionRestore.setName(toLocalId(terminalId), m.label);
      }
      return null;
    }
  });

  return {
    // For the server Chief (src/server/lead.js).
    ptyManager,
    terminalsOf(projectPath) {
      const out = [];
      for (const [terminalId, m] of meta) {
        if (m.projectPath !== projectPath || !ptyManager.hasTerminal(toLocalId(terminalId))) continue;
        out.push({ id: terminalId, projectPath: m.projectPath, workspace: m.workspaceId || 'main', cwd: m.cwd, home: !!m.home, lead: !!m.lead, name: m.label || null, ...(m.queue ? { queue: true } : {}) });
      }
      return out;
    },
    metaOf(terminalId) {
      return meta.get(terminalId) || null;
    },
    // A terminal the server Chief opens for its work (work-queue T11): under
    // main for a queue item, under the Chief's workspace for a delegation
    // (chief-delegation-without-the-queue T05).
    createQueueTerminal({ projectPath, workspaceId = 'main', cwd, name = null }) {
      const where = typeof workspaceId === 'string' && workspaceId ? workspaceId : 'main';
      return create({ projectPath, workspaceId: where, cwd }, { queue: true, name }).terminalId;
    },
    /**
     * Open the terminal a saved session ran in again, after a restart
     * (restore-server-sessions-on-restart); `lead` for the project's Chief.
     */
    restoreTerminal({ projectPath = null, workspaceId = 'main', cwd = null, name = null, place = null, lead = false }) {
      const p = place || {};
      const { terminalId } = create(
        { projectPath, workspaceId, cwd, lead, home: !!p.home, homeFor: p.homeFor, homeWorkspace: p.homeWorkspace },
        { queue: !!p.queue, name: p.name || null }
      );
      meta.get(terminalId).label = cleanLabel(name);
      return terminalId;
    },
    /** Every live terminal as the session probe wants it. */
    probeList() {
      const out = [];
      for (const [terminalId, m] of meta) {
        const localId = toLocalId(terminalId);
        const shellPid = ptyManager.getShellPid(localId);
        if (shellPid) out.push({ terminalId: localId, shellPid, cwd: m.cwd, known: sessionRestore.sessionOf(localId) });
      }
      return out;
    },
    /**
     * Close every terminal of one workspace of a project — its agents and
     * their tests with them — and kill what the close left behind
     * (server-memory-and-test-load). The server calls it when the workspace
     * is archived, so nothing depends on a desktop being connected. `main`
     * is never a target: the project's Chief lives there.
     * Resolves `{ closed, killed }`.
     */
    async closeWorkspace(projectPath, workspaceId, reason = null) {
      if (!projectPath || typeof workspaceId !== 'string' || !workspaceId || workspaceId === 'main') return { closed: 0, killed: 0 };
      const ids = [];
      for (const [terminalId, m] of meta) {
        if (m.home || m.projectPath !== projectPath || m.workspaceId !== workspaceId) continue;
        ids.push(terminalId);
      }
      if (!ids.length) return { closed: 0, killed: 0 };
      const sessions = ids.map((id) => ptyManager.getShellPid(toLocalId(id))).filter(Boolean);
      for (const id of ids) destroy(id, `by the server: ${reason || 'its workspace is going'}`);
      let killed = 0;
      try { ({ killed } = await sweep(sessions)); } catch (err) { logger.warn('terminals', `leftover sweep failed: ${err.message}`); }
      if (killed) logger.info('terminals', `Killed ${killed} process(es) left behind by ${ids.length} closed terminal(s) of ${workspaceId}`);
      return { closed: ids.length, killed };
    },
    stop() {
      for (const m of meta.values()) m.mirror.dispose();
      meta.clear();
      ptyManager.destroyAll();
    }
  };
}

module.exports = { setup, toServerId, toLocalId, BOOT, sweepSessions };
