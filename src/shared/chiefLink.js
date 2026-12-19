/**
 * chiefLink — is the session in a Chief terminal connected to Frame?
 *
 * Any program can run in a Chief terminal. Only one started with Start Chief
 * has the Chief's tools: the host (`src/main/leadHost.js`) registers it and
 * hands it a token. A plain `claude` typed there has neither, so Frame must
 * not present it as the running Chief.
 *
 * Pure: no I/O, no clocks, no timers. The main process turns a host's list of
 * registered Chiefs into a link (`linkFrom`); the renderer keeps the session's
 * state (`createSession` and the steps below) and draws `viewOf` it.
 *
 * A Chief that is not registered holds no valid token, so `none` is certain.
 * Not being able to ask (server offline, or too old to answer) is `unknown`
 * and never warns.
 */

const { baseName } = require('./leadRules');

const LINK = Object.freeze({
  CONNECTED: 'connected', // registered, and its MCP server is on the host's socket
  STARTING: 'starting',   // registered by Start Chief, its MCP server not seen yet
  LOST: 'lost',           // registered, but the session that used it has gone
  NONE: 'none',           // not registered: not started with Start Chief
  UNKNOWN: 'unknown'      // the host could not be asked
});

/**
 * A `lost` link warns only after this long. When a Chief exits, its socket
 * closes at once but the terminal is seen back at the shell up to a poll
 * (2.5 s) later — that gap is an exit, not an unconnected session.
 */
const LOST_GRACE_MS = 4000;

/**
 * The link of `chiefId` in a host's `chiefsFor()` / `lead.pending` list.
 * A Frame Server from before `link` existed lists registered Chiefs without
 * it: registered is all it can say, and that counts as connected.
 */
function linkFrom(list, chiefId) {
  if (!Array.isArray(list)) return LINK.UNKNOWN;
  const rec = list.find((c) => c && c.chiefId === chiefId);
  if (!rec) return LINK.NONE;
  return [LINK.STARTING, LINK.LOST].includes(rec.link) ? rec.link : LINK.CONNECTED;
}

/** Nothing running: the Start overlay. */
function createSession() {
  return { running: false, seenAgent: false, unlinked: false, lostAt: null };
}

/** Start Chief was pressed and the host registered it. */
function started() {
  return { running: true, seenAgent: false, unlinked: false, lostAt: null };
}

/**
 * The terminal's foreground process changed. A program found running without
 * Start (typed by the user, or a server Chief that kept going while this
 * window was away) shows its terminal at once; the link then tells which.
 * Back at the shell after a program ran: the session ended.
 */
function onForeground(s, { processName = null, shellName = null } = {}) {
  const atShell = !!processName && !!shellName && baseName(processName) === baseName(shellName);
  if (!s.running) return processName && !atShell ? { ...started(), seenAgent: true } : s;
  if (!atShell) return s.seenAgent ? s : { ...s, seenAgent: true };
  return s.seenAgent ? createSession() : s;
}

/** The host's answer for a running session. `unknown` changes nothing. */
function onLink(s, link, now) {
  if (!s.running || link === LINK.UNKNOWN) return s;
  if (link === LINK.NONE) return { ...s, unlinked: true, lostAt: null };
  if (link === LINK.LOST) {
    const lostAt = s.lostAt === null ? now : s.lostAt;
    return { ...s, lostAt, unlinked: s.unlinked || now - lostAt >= LOST_GRACE_MS };
  }
  return { ...s, unlinked: false, lostAt: null };
}

/**
 * What to draw. `agent`: an AI CLI is in the foreground — another program
 * (an editor, a build) is not presented as the Chief either, but gets no notice.
 */
function viewOf(s, { agent = false } = {}) {
  return {
    overlay: !s.running,
    chief: s.running && !s.unlinked,
    notice: s.running && s.unlinked && !!agent
  };
}

/**
 * What a start action (the Start button, the menu's Start item) does when the
 * focused terminal is a Chief. It never types the tool's plain start command:
 *   'start'    — at the shell: start it as a Chief, like Start Chief
 *   'running'  — its Chief is already running: leave it alone
 *   'occupied' — something else runs there: the user exits it first
 */
function startAction(s) {
  if (!s.running) return 'start';
  return s.unlinked ? 'occupied' : 'running';
}

module.exports = { LINK, LOST_GRACE_MS, linkFrom, createSession, started, onForeground, onLink, viewOf, startAction };
