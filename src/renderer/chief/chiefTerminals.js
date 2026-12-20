/**
 * chiefTerminals — the terminals a Chief sees, as this window shows them
 * (chief-chat-screen).
 *
 * A Chief's host names a terminal by its own machine's id, the window by its
 * desktop id (`srv-<key>.…` for a server's). Rows carry both: `id` as the
 * Chief uses it, `windowId` for opening it here.
 */

const laneStatus = require('../laneStatus');
const { MAIN_WORKSPACE_NAME } = require('../../shared/leadRules');
const { splitDesktopTerminalId } = require('../../shared/serverRouting');

const MAIN_ID = 'main';
// laneStatus's words → the groups of the side list. A plain shell at its prompt is ready.
const STATUS = { 'agent-approval': 'approval', 'agent-working': 'working', running: 'busy', 'agent-input': 'ready', idle: 'ready' };

function ui() {
  try { return require('../terminal').getMultiTerminalUI(); } catch (_) { return null; }
}

/** The project's terminals on one machine (`serverKey` null: this Mac), the Chief's own left out. */
function terminalsOf(projectPath, serverKey = null) {
  const multi = ui();
  if (!multi || !projectPath) return [];
  const workspaces = new Map(require('../workspaceSection').getWorkspaces().map((w) => [w.id, w.name]));
  return multi.getManager().getTerminalStates(true)
    .filter((t) => t.projectPath === projectPath && !t.lead)
    .map((t) => {
      const server = splitDesktopTerminalId(t.id);
      const workspaceId = t.workspaceId || MAIN_ID;
      const lane = laneStatus.getStatus(t.id);
      return {
        id: server ? server.serverTerminalId : t.id, windowId: t.id, serverKey: server ? server.serverKey : null,
        name: t.customName || t.name, workspaceId, workspaceName: workspaceId === MAIN_ID ? MAIN_WORKSPACE_NAME : (workspaces.get(workspaceId) || ''),
        status: STATUS[lane.status] || 'ready', agent: lane.agentName || null, assignment: t.assignment || null,
        command: lane.agentName ? '' : laneStatus.cleanCommand(lane.commandLine) || '', since: lane.lastActivityAt || null,
      };
    })
    .filter((t) => t.serverKey === (serverKey || null));
}

/** Go to a terminal: its workspace first, then the terminal itself. */
function openTerminal(windowId, workspaceId) {
  const multi = ui();
  if (!multi || !multi.getManager().getTerminal(windowId)) return false;
  require('../workspaceSection').selectById(workspaceId || MAIN_ID);
  multi.enterLane(windowId);
  return true;
}

module.exports = { terminalsOf, openTerminal };
