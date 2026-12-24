/**
 * Server Chief — the Frame Server side of the Chief (lead-agent spec, T11).
 *
 * The same leadHost the desktop runs, wired to this server's PTYs: a server
 * Chief lives in a project's server clone and sees that project's terminals
 * on this server — never a desktop terminal (spec C4: the access direction
 * stays desktop → server). It keeps working while no desktop is connected;
 * in user-guided mode its approvals wait until a desktop connects and shows
 * them (`lead.approvals` event, `lead.pending` on reconnect, `lead.decide`).
 *
 * Terminal ids are the server's own `srv-<boot>-<n>`; ptyManager underneath
 * still knows them as `term-<n>`.
 *
 * Methods: lead.start · lead.stop · lead.mode · lead.notes · lead.pending · lead.decide · lead.queueStart
 * Event:   lead.approvals { chiefId, projectPath, machine, pending[] }
 *          lead.answered { chiefId, projectPath, machine, target, question, answer } — a full-auto answer
 *          lead.terminalOpened { projectPath } — the Chief opened a queue
 *          item's terminal; a connected desktop re-adopts the project's terminals
 *
 * The work queue (work-queue T11): this server's queue of a project lives in
 * its clone (queueStore); the Chief opens queue terminals here, so the queue
 * keeps moving while no desktop is connected.
 *
 * After a server restart src/server/restore.js brings the Chief back through
 * `resumeChief` — the launch Start Chief uses, with the conversation it had.
 * Until that is settled `lead.start` is refused: it would start a second one.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLeadHost } = require('../main/leadHost');
const transcript = require('../shared/leadTranscript');
const claudeSessionsManager = require('../main/claudeSessionsManager');
const { toServerId, toLocalId } = require('./terminals');
const logger = require('../main/logger');
const queueStore = require('../main/queueStore');
const sessionRestore = require('../main/sessionRestore');

function claudeConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/**
 * @param {object} o
 * @param {Function} o.registerMethods
 * @param {Function} o.broadcast
 * @param {object} o.terminals  what src/server/terminals.js setup() returned
 */
function setup({ registerMethods, broadcast, terminals }) {
  const pty = terminals.ptyManager;

  // A terminal's transcript comes from the Claude CLI's own session file, by
  // its pid (plan D16), so it is right between two looks of the restore's probe.
  async function transcriptFor(id) {
    const pid = await pty.getForegroundPid(toLocalId(id));
    if (!pid) return null;
    try {
      const sessionFile = JSON.parse(fs.readFileSync(path.join(claudeConfigDir(), 'sessions', `${pid}.json`), 'utf8'));
      const file = transcript.transcriptPathFromSession(sessionFile, {
        projectsDir: claudeSessionsManager.projectsDir(),
        encodeProjectPath: claudeSessionsManager.encodeProjectPath,
        join: path.join
      });
      return file && fs.existsSync(file) ? file : null;
    } catch (_) {
      return null;
    }
  }

  const adapter = {
    // Each with the name a desktop window shows for it (terminals.label);
    // null until a desktop has adopted it.
    listTerminals: (projectPath) => terminals.terminalsOf(projectPath),
    workspaceName: (projectPath, id) => require('../main/workspaceManager').nameOf(projectPath, id),
    status: (id) => pty.agentStatus(toLocalId(id)),
    pasteMode: (id) => pty.pasteMode(toLocalId(id)),
    lastUserInputAt: (id) => pty.getLastUserInputAt(toLocalId(id)),
    readScreen: async (id, lines, { full = false, dropDim = false } = {}) => {
      const m = terminals.metaOf(id);
      return m ? m.mirror.text({ lines, full: !!full, dropDim: !!dropDim }) : null;
    },
    transcriptFor,
    write: (id, data) => pty.writeToTerminal(toLocalId(id), data),
    orchestrationIds: () => [], // no conductor runs on a server
    createTerminal: async ({ projectPath, workspaceId = 'main', cwd, name = null } = {}) => {
      const terminalId = terminals.createQueueTerminal({ projectPath, workspaceId, cwd, name });
      broadcast('lead.terminalOpened', { projectPath, terminalId });
      return terminalId;
    },
    queue: {
      load: (projectPath) => queueStore.load(projectPath),
      change: (projectPath, fn) => queueStore.update(projectPath, fn) // queue.watch tells the desktops
    },
    setTaskStatus: (projectPath, taskId, status) => require('../main/tasksManager').updateTask(projectPath, taskId, { status }),
    // Delegation (chief-single-point-of-contact T11): the task lands in this server's clone; tasks.watch tells the desktops.
    createTask: (projectPath, task) => require('../main/tasksManager').addTask(projectPath, task),
    // A Chief start's own place and run (chief-delegation-without-the-queue
    // T06): a workspace in this server's clone, shown to desktops under this
    // server, and the queue's run preparation — the same rules as the desktop's.
    // Its base is the queue's choice (gitBranchesManager.queueBase), as on the desktop.
    createWorkspace: async (projectPath, { nameHint = null, base = null, task = null } = {}) => {
      const from = base || (await require('../main/gitBranchesManager').queueBase(projectPath)).base;
      if (!from) return { error: 'Could not tell which branch to start from — the project has no main, master or default branch.' };
      return require('../main/workspaceManager').createQueued(projectPath, { from: 'new', nameHint, base: from, task });
    },
    // The workspace a spec already lives in on this server (B4), as on the desktop.
    specWorkspace: (projectPath, slug) => {
      const loc = require('../main/specManager').specLocation(projectPath, slug);
      const ws = loc && loc.workspace;
      if (!ws) return null;
      if (ws.queue) return { queue: true };
      return { id: ws.id, name: ws.name, branch: ws.branch || null, path: loc.root };
    },
    prepareRun: (projectPath, { kind, ref, flowMode = null, cwd, key = null, created = false } = {}) => {
      const prep = require('../main/agentRunPrep');
      return prep.prepareIn(projectPath, {
        kind, ref, flowMode, cwd, key,
        hideTooling: !!created,
        copySpec: !!created,
        settingsDir: created ? prep.runtimeDir(projectPath, prep.AGENTS_DIR) : null
      });
    },
    // What an agent started here is told about this machine: its cores and
    // memory, that it is shared, the worker maximum and the heavy-job command
    // (server-memory-and-test-load). Only this adapter has it.
    startNote: () => require('./machine').note(),
    onApprovalsChanged: (chief, pending) => broadcast('lead.approvals', { ...chief, pending }),
    // A full-auto answer to an agent's prompt; connected desktops show a notice (chief-single-point-of-contact T09).
    onAnswered: (chief, info) => broadcast('lead.answered', { ...chief, ...info })
  };

  const host = createLeadHost({ machine: 'server', machineLabel: `server ${os.hostname()}`, adapter, logger });

  pty.onTerminalExit((localId) => {
    try { host.terminalGone(toServerId(localId)); } catch (e) { logger.warn('lead', `terminalGone failed: ${e.message}`); }
  });

  // Chief terminals whose saved conversation is still being brought back.
  const comingBack = new Set();

  /** Register the Chief of a Chief terminal, fresh or resuming `session`, and answer the command that launches it. */
  async function launch(terminalId, session) {
    const m = terminals.metaOf(terminalId);
    if (!m || !m.lead) throw new Error('Not a Chief terminal on this server');
    // Items whose terminal is gone (a server restart) are interrupted (D19).
    try { queueStore.reconcile(m.projectPath, new Set(terminals.terminalsOf(m.projectPath).map((t) => t.id))); } catch (e) { logger.warn('lead', `queue reconcile failed: ${e.message}`); }
    const res = await host.startChief({ chiefId: terminalId, projectPath: m.projectPath, platform: process.platform, resumeSessionId: session ? session.sessionId : null });
    sessionRestore.chiefStarted(toLocalId(terminalId), m.projectPath, session);
    return { command: res.command, mode: res.mode };
  }

  registerMethods({
    'lead.start': async ({ terminalId } = {}) => {
      if (comingBack.has(terminalId)) throw new Error('Frame Server is bringing this Chief back with its last conversation. Try again in a moment if it does not appear.');
      const m = terminals.metaOf(terminalId);
      // A conversation the restart could not bring back by itself (the server
      // kept crashing) comes back with the first Start; after that, a fresh one.
      return launch(terminalId, m && m.lead ? sessionRestore.savedChief(m.projectPath) : null);
    },
    'lead.stop': async ({ terminalId } = {}) => {
      const stopped = host.stopChief(terminalId, { reason: 'The Chief session ended.' });
      if (stopped) sessionRestore.chiefStopped(toLocalId(terminalId)); // also one whose resume never came up
      return { stopped };
    },
    'lead.mode': async ({ projectPath, mode } = {}) => (mode ? host.setMode(projectPath, mode) : host.getMode(projectPath)),
    // Event notes into this server's Chief (chief-single-point-of-contact T07).
    'lead.notes': async ({ projectPath, on } = {}) => (typeof on === 'boolean' ? host.setNotes(projectPath, on) : host.getNotes(projectPath)),
    'lead.pending': async ({ projectPath = null } = {}) => host.chiefsFor(projectPath).map((c) => ({ ...c, pending: host.pending(c.chiefId) })),
    // The server is the authority: the first desktop to decide wins (D17).
    'lead.decide': async ({ approvalId, decision, text = null } = {}) => host.decide(approvalId, { decision, text }),
    // The Start queue button on a desktop (work-queue T12).
    'lead.queueStart': async ({ terminalId } = {}) => host.queueStart(terminalId)
  });

  return {
    stop() { host.close(); },
    // For src/server/restore.js.
    holdNotes: (on) => host.holdNotes(on),
    trackQueueTerminal: (terminalId, item) => host.trackQueueTerminal(terminalId, item),
    queueTerminalLost: (terminalId, note) => host.queueTerminalLost(terminalId, note),
    /** This Chief terminal waits for its conversation (`true`), or that is settled. */
    setComingBack(terminalId, on) { if (on) comingBack.add(terminalId); else comingBack.delete(terminalId); },
    resumeChief: (terminalId, session) => launch(terminalId, session),
    /** The resume did not come up: its token stops working and Start Chief begins a new conversation. */
    chiefLost(terminalId) {
      host.stopChief(terminalId, { reason: 'The Chief could not be resumed.' });
      sessionRestore.chiefStopped(toLocalId(terminalId));
    }
  };
}

module.exports = { setup };
