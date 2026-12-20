/**
 * agentSessionsService — the desktop side of agent sessions (agent-chat-sessions T07).
 *
 * Builds the machine-agnostic agentSessionHost for this machine: sessions
 * live in `<userData>/agent-sessions/`, the CLI gets the repaired login
 * PATH (envPath), and the relay runs on Frame's own binary with
 * ELECTRON_RUN_AS_NODE=1. Hosts are main-process modules (Shape first), so
 * there is no IPC here: they call this API directly (plan D12).
 */

const path = require('path');
const { app } = require('electron');
const { createAgentSessionHost } = require('./agentSessionHost');
const envPath = require('./envPath');
const logger = require('./logger');

const DIR_NAME = 'agent-sessions';

let host = null;

/** Build the host. Loading it settles what the last run left running and prunes old sessions. */
function init() {
  if (host) return host;
  try {
    host = createAgentSessionHost({
      baseDir: path.join(app.getPath('userData'), DIR_NAME),
      nodePath: process.execPath,
      env: () => envPath.childEnv(),
      logger,
    });
  } catch (e) {
    logger.warn('agentSessions', `agent sessions are unavailable: ${e.message}`);
    host = null;
  }
  return host;
}

/** Frame is quitting: every running session is recorded as stopped and its process ended. */
function shutdown() {
  if (host) host.close();
  host = null;
}

const UNAVAILABLE = Object.freeze({ ok: false, reason: 'unavailable', message: 'Agent sessions are not available right now.' });

/** Call the host, or answer that there is none (before init, after quit). */
function withHost(fn, fallback) {
  return (...args) => (host ? fn(host, ...args) : fallback);
}

module.exports = {
  init,
  shutdown,
  start: withHost((h, request) => h.start(request), Promise.resolve(UNAVAILABLE)),
  send: withHost((h, id, text, options) => h.send(id, text, options), UNAVAILABLE),
  stop: withHost((h, id) => h.stop(id), Promise.resolve(UNAVAILABLE)),
  resume: withHost((h, id, refresh) => h.resume(id, refresh), Promise.resolve(UNAVAILABLE)),
  answerToolCall: withHost((h, id, requestId, answer) => h.answerToolCall(id, requestId, answer), UNAVAILABLE),
  answerPermission: withHost((h, id, requestId, answer) => h.answerPermission(id, requestId, answer), UNAVAILABLE),
  answerQuestion: withHost((h, id, requestId, answers) => h.answerQuestion(id, requestId, answers), UNAVAILABLE),
  annotate: withHost((h, id, name, data) => h.annotate(id, name, data), UNAVAILABLE),
  get: withHost((h, id) => h.get(id), null),
  list: withHost((h, hostName) => h.list(hostName), []),
  events: withHost((h, id) => h.events(id), []),
  subscribe: withHost((h, hostName, listener) => h.subscribe(hostName, listener), () => {}),
};
