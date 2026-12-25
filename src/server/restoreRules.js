/**
 * The rules of bringing sessions back after a Frame Server restart
 * (restore-server-sessions-on-restart). Pure: no files, no clock, no PTYs;
 * src/server/restore.js does the work.
 */

const { isSessionId } = require('../main/sessionRestoreStore');

const HOUR_MS = 60 * 60 * 1000;
/** This many unclean ends within an hour: the server no longer resumes by itself. */
const CRASH_LIMIT = 3;

/**
 * What the boot file (`{ running, version, crashes }`, as the last start left
 * it) means for this start: `{ record, resume }`. `record` is what to write
 * now; `running` stays true until a clean stop, so a server that finds it true
 * ended uncleanly. Another version starts with a clean count: the crash may
 * be what it fixes.
 */
function nextBoot(previous, { now, version }) {
  const p = previous && typeof previous === 'object' ? previous : {};
  const past = p.version === version && Array.isArray(p.crashes) ? p.crashes : [];
  const crashes = past.filter((t) => Number.isFinite(t) && t <= now && now - t < HOUR_MS);
  if (p.running === true && p.version === version) crashes.push(now);
  return { record: { running: true, version, crashes }, resume: crashes.length < CRASH_LIMIT };
}

/** The boot file after a clean stop. */
function cleanStop(version) {
  return { running: false, version, crashes: [] };
}

// The CLI's own name, as leadHost uses it: a server knows no per-user command.
const RESUME = {
  claude: (id) => `claude --resume ${id}`,
  codex: (id) => `codex resume ${id}`
};

/** The command that resumes a saved session, or null. The id reaches a command line: a UUID, nothing else. */
function resumeCommand({ tool, sessionId } = {}) {
  return Object.prototype.hasOwnProperty.call(RESUME, tool) && isSessionId(sessionId) ? RESUME[tool](sessionId) : null;
}

/**
 * Why a saved session does not come back, or null when it does.
 *
 * @param {object} s     the saved session (`workspaceId`, `cwd`, `place`)
 * @param {object} ctx   `workspaces`: ids of the project's workspaces that are
 *                       open and on disk; `isDir(path)`
 */
function refusal(s, { workspaces = new Set(), isDir }) {
  if (!resumeCommand(s)) return 'its record is unreadable';
  const home = !!(s.place && s.place.home);
  const ws = s.workspaceId || 'main';
  if (!home && ws !== 'main' && !workspaces.has(ws)) return 'its workspace is archived or gone';
  // Claude finds a conversation by the folder it ran in: another one is no substitute.
  if (!s.cwd || !isDir(s.cwd)) return 'its folder is gone';
  return null;
}

module.exports = { CRASH_LIMIT, HOUR_MS, nextBoot, cleanStop, resumeCommand, refusal };
