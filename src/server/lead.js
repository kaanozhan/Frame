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
 * Two ways to talk to it (chief-chat-screen T11). A desktop with the Chief's
 * screen uses the conversation: the same chiefChatHost the desktop runs, over
 * agent sessions kept in this server's home, so the Chief goes on while no
 * desktop is connected and any desktop finds the conversation as it is now.
 * An older desktop opens a terminal for it and uses the `lead.*` methods,
 * which stay as they were; approvals of both go through `lead.decide`.
 *
 * Conversation: chief.<method> for every method of shared/chiefChat; a server
 *               without them answers "Unknown method", which is how a desktop tells
 *               chief.event { projectPath, event } · chief.state { projectPath, state }
 * Methods: lead.start · lead.stop · lead.mode · lead.notes · lead.pending · lead.decide · lead.queueStart
 * Event:   lead.approvals { chiefId, projectPath, machine, pending[] }
 *          lead.answered { chiefId, projectPath, machine, target, question, answer } — a full-auto answer
 *          lead.terminalOpened { projectPath } — the Chief opened a queue
 *          item's terminal; a connected desktop re-adopts the project's terminals
 *
 * The work queue (work-queue T11): this server's queue of a project lives in
 * its clone (queueStore); the Chief opens queue terminals here, so the queue
 * keeps moving while no desktop is connected.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLeadHost } = require('../main/leadHost');
const { createChiefChatHost } = require('../main/chiefChatHost');
const agentSessions = require('../main/agentSessionsService');
const { METHODS, callChief } = require('../shared/chiefChat');
const transcript = require('../shared/leadTranscript');
const claudeSessionsManager = require('../main/claudeSessionsManager');
const { toServerId, toLocalId } = require('./terminals');
const logger = require('../main/logger');
const queueStore = require('../main/queueStore');

function claudeConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/**
 * @param {object} o
 * @param {Function} o.registerMethods
 * @param {Function} o.broadcast
 * @param {object} o.terminals  what src/server/terminals.js setup() returned
 * @param {object} [o.sessions] the agent sessions behind the conversation; tests bring their own
 */
function setup({ registerMethods, broadcast, terminals, sessions = null }) {
  const pty = terminals.ptyManager;
  let chats = null;

  // No sessionRestore on a server: a terminal's transcript comes from the
  // Claude CLI's own session file, by its pid (plan D16).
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
    onApprovalsChanged: (chief, pending) => broadcast('lead.approvals', { ...chief, pending }),
    // A full-auto answer to an agent's prompt; connected desktops show a notice (chief-single-point-of-contact T09).
    onAnswered: (chief, info) => broadcast('lead.answered', { ...chief, ...info }),
    // The conversation keeps a line of every decision (chief-chat-screen T7).
    onApprovalSettled: (chief, record) => { if (chats) chats.approvalSettled(chief, record); }
  };

  const host = createLeadHost({ machine: 'server', machineLabel: `server ${os.hostname()}`, adapter, logger });

  // The Chief as a conversation. Its sessions and the list of them are in the
  // server's home (userData), each session in the project's clone.
  if (!sessions) agentSessions.init();
  chats = createChiefChatHost({
    machine: 'server',
    sessions: sessions || agentSessions,
    lead: host,
    storeFile: path.join(require('electron').app.getPath('userData'), 'chief-chats.json'),
    emit: (name, payload) => broadcast(`chief.${name}`, payload),
    logger
  });

  /** Items whose terminal is gone (a server restart) are interrupted (D19). */
  function reconcileQueue(projectPath) {
    try { queueStore.reconcile(projectPath, new Set(terminals.terminalsOf(projectPath).map((t) => t.id))); } catch (e) { logger.warn('lead', `queue reconcile failed: ${e.message}`); }
  }
  const reconciled = new Set(); // projects looked at since this server started

  /** Before the Chief works in this run, the queue must not show items of the last one as running. */
  function chiefMethod(method) {
    return (params) => {
      const projectPath = params && params.projectPath;
      if ((method === 'send' || method === 'queueStart') && typeof projectPath === 'string' && !reconciled.has(projectPath)) {
        reconciled.add(projectPath);
        reconcileQueue(projectPath);
      }
      return callChief(chats, { ...params, method });
    };
  }
  registerMethods(Object.fromEntries(Object.keys(METHODS).map((method) => [`chief.${method}`, chiefMethod(method)])));

  pty.onTerminalExit((localId) => {
    try { host.terminalGone(toServerId(localId)); } catch (e) { logger.warn('lead', `terminalGone failed: ${e.message}`); }
  });

  registerMethods({
    'lead.start': async ({ terminalId } = {}) => {
      const m = terminals.metaOf(terminalId);
      if (!m || !m.lead) throw new Error('Not a Chief terminal on this server');
      reconcileQueue(m.projectPath);
      const res = await host.startChief({ chiefId: terminalId, projectPath: m.projectPath, platform: process.platform });
      return { command: res.command, mode: res.mode };
    },
    'lead.stop': async ({ terminalId } = {}) => ({ stopped: host.stopChief(terminalId, { reason: 'The Chief session ended.' }) }),
    'lead.mode': async ({ projectPath, mode } = {}) => (mode ? host.setMode(projectPath, mode) : host.getMode(projectPath)),
    // Event notes into this server's Chief (chief-single-point-of-contact T07).
    'lead.notes': async ({ projectPath, on } = {}) => (typeof on === 'boolean' ? host.setNotes(projectPath, on) : host.getNotes(projectPath)),
    'lead.pending': async ({ projectPath = null } = {}) => host.chiefsFor(projectPath).map((c) => ({ ...c, pending: host.pending(c.chiefId) })),
    // The server is the authority: the first desktop to decide wins (D17).
    'lead.decide': async ({ approvalId, decision, text = null, reason = null } = {}) => host.decide(approvalId, { decision, text, reason }),
    // The Start queue button on a desktop (work-queue T12).
    'lead.queueStart': async ({ terminalId } = {}) => host.queueStart(terminalId)
  });

  return {
    // Cards that end now still leave their line in the conversation, so it goes first.
    stop() {
      chats.close();
      host.close();
      if (!sessions) agentSessions.shutdown();
    }
  };
}

module.exports = { setup };
