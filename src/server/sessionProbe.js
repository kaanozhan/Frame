/**
 * Which Claude Code or Codex session runs in which terminal, read from the
 * outside (restore-server-sessions-on-restart, D9).
 *
 * On the desktop a SessionStart hook reports it. On a server that hook is
 * often missing: the Claude one sits in a settings file a clone may not carry,
 * the Codex one in the user's own CODEX_HOME, which Frame Server does not
 * write to. So the server also looks, every few seconds, with one `ps`:
 *
 *  - **Claude** keeps `<config>/sessions/<pid>.json` while it runs, with the
 *    current session id; `/clear` changes it in place (measured, 2.1.358).
 *    Internal to Claude Code, so anything unexpected is no answer.
 *  - **Codex** names its session nowhere while it runs. Its rollout's first
 *    line has the folder and the thread's start time. A Codex that was
 *    always alone in its folder has the newest thread since it started; one
 *    that ever had company there, only the thread that began with it.
 *    Otherwise no answer — a wrong conversation is worse than none.
 *
 * `createProbe().look(terminals)` does the reading; the rules above it are
 * pure and exported for the tests.
 */

const fs = require('fs');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { isSessionId } = require('../main/sessionRestoreStore');
const { transcriptPathFromSession } = require('../shared/leadTranscript');

// Clocks: `ps` tells a process's age in whole seconds.
const START_SLACK_MS = 3000;
// A thread that began this soon after its process is the one it opened with.
const FIRST_THREAD_MS = 20 * 1000;
const HEAD_BYTES = 256 * 1024; // the first rollout line carries the instructions too

/** Codex subcommands that hold no conversation to come back to. */
const CODEX_NOT_A_SESSION = new Set(['exec', 'e', 'review', 'login', 'logout', 'mcp', 'mcp-server', 'app-server', 'app', 'completion', 'sandbox', 'debug', 'apply', 'a', 'cloud', 'features', 'update', 'help', 'execpolicy']);

/** `[[dd-]hh:]mm:ss` (ps etime) → milliseconds, or null. */
function parseEtime(text) {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(String(text || '').trim());
  if (!m) return null;
  const [, d = 0, h = 0, min, s] = m;
  return ((((Number(d) * 24) + Number(h)) * 60 + Number(min)) * 60 + Number(s)) * 1000;
}

/** Rows of `ps -A -ww -o pid=,pgid=,tpgid=,etime=,args=`. */
function parseTable(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*)$/.exec(line);
    const age = m && parseEtime(m[4]);
    if (!m || age === null) continue;
    rows.push({ pid: Number(m[1]), pgid: Number(m[2]), tpgid: Number(m[3]), age, args: m[5].trim() });
  }
  return rows;
}

/** The processes of the job in a terminal's foreground; [] at the shell's own prompt. */
function foregroundJob(rows, shellPid) {
  const shell = rows.find((r) => r.pid === shellPid);
  if (!shell || shell.tpgid <= 0 || shell.tpgid === shell.pgid) return [];
  return rows.filter((r) => r.pgid === shell.tpgid);
}

/**
 * An interactive Codex command line: `{ resumeId }`, or null. The binary or
 * its npm wrapper (`node …/bin/codex.js …`).
 */
function codexCommand(args) {
  const words = String(args || '').split(/\s+/);
  const at = /(^|\/)node$/.test(words[0]) ? 1 : 0;
  if (!/(^|\/)codex(\.js)?$/.test(words[at] || '')) return null;
  const rest = words.slice(at + 1);
  if (rest.some((w) => w === '--help' || w === '--version')) return null;
  const sub = rest.find((w) => !w.startsWith('-'));
  if (sub && CODEX_NOT_A_SESSION.has(sub)) return null;
  const id = sub === 'resume' ? rest.find((w) => isSessionId(w)) : null;
  return { resumeId: id || null };
}

/**
 * The rollout of one Codex process, or null when it cannot be told.
 *
 * @param {object} proc       `{ startedAt, cwd, resumeId }`
 * @param {object[]} rollouts `{ sessionId, cwd, createdAt, file }`, no subagents
 * @param {object} ctx        `peers`: start times of every other Codex process
 *                            seen in the same folder while this one ran, also
 *                            those that have ended (their threads remain);
 *                            `taken`: session ids known to run in other
 *                            terminals
 */
function pickRollout(proc, rollouts, { peers = [], taken = new Set() } = {}) {
  const mine = rollouts
    .filter((r) => r.cwd === proc.cwd && r.createdAt >= proc.startedAt - START_SLACK_MS && !taken.has(r.sessionId))
    .sort((a, b) => b.createdAt - a.createdAt);
  const resumed = proc.resumeId ? rollouts.find((r) => r.sessionId === proc.resumeId) || null : null;
  if (!peers.length) return mine[0] || resumed;
  if (resumed) return resumed;
  if (peers.some((p) => Math.abs(p - proc.startedAt) < FIRST_THREAD_MS)) return null;
  const first = mine.filter((r) => r.createdAt - proc.startedAt < FIRST_THREAD_MS);
  return first.length === 1 ? first[0] : null;
}

// ─── reading ──────────────────────────────────────────────

function listProcesses() {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-ww', '-o', 'pid=,pgid=,tpgid=,etime=,args='], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => resolve(err ? '' : String(out || '')));
  });
}

const real = (dir) => { try { return fs.realpathSync(dir); } catch (_) { return dir; } };

/** The folder a process works in: Linux tells it; elsewhere the terminal's own. */
function cwdOf(pid, fallback) {
  try { return fs.readlinkSync(`/proc/${pid}/cwd`); } catch (_) { return fallback ? real(fallback) : null; }
}

/** A rollout's `{ sessionId, cwd, createdAt, file }`, or null for one that is no user's conversation. */
async function readRolloutHead(file) {
  let handle;
  try {
    handle = await fsp.open(file, 'r');
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const text = buffer.toString('utf8', 0, bytesRead);
    const end = text.indexOf('\n');
    if (end < 0) return undefined; // not written yet
    const record = JSON.parse(text.slice(0, end));
    const meta = record.type === 'session_meta' && record.payload;
    if (!meta) return null;
    if (meta.thread_source === 'subagent' || (meta.source && typeof meta.source === 'object') || meta.source === 'exec') return null;
    const sessionId = meta.id || meta.session_id;
    const createdAt = Date.parse(meta.timestamp || record.timestamp);
    if (!isSessionId(sessionId) || typeof meta.cwd !== 'string' || !Number.isFinite(createdAt)) return null;
    return { sessionId, cwd: real(meta.cwd), createdAt, file };
  } catch (_) {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** The day folders (`YYYY/MM/DD`, the server's local time) from `since` until now. */
function dayFolders(since, now) {
  const out = [];
  const d = new Date(since);
  d.setHours(12, 0, 0, 0);
  for (; d.getTime() <= now + 24 * 3600 * 1000 && out.length < 400; d.setDate(d.getDate() + 1)) {
    out.push(path.join(String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')));
  }
  return out;
}

function createProbe({ ps = listProcesses, now = Date.now, claudeDir = null, codexDir = null } = {}) {
  const claudeHome = () => claudeDir || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const codexHome = () => codexDir || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const heads = new Map(); // rollout file → its head; it never changes
  const company = new Map(); // `pid:cwd` of a Codex → Map(peer pid → its start)

  /**
   * Note who else runs Codex in `c`'s folder now, and answer everyone seen
   * there since `c` started. Outside Frame's terminals the folder is known
   * on Linux only.
   */
  function peersOf(c, codex, rows) {
    const key = `${c.pid}:${c.cwd}`;
    if (!company.has(key)) company.set(key, new Map());
    const seen = company.get(key);
    const mine = new Set(codex.flatMap((o) => o.pids));
    for (const o of codex) if (o !== c && o.cwd === c.cwd) seen.set(o.pid, o.startedAt);
    for (const r of rows) {
      if (mine.has(r.pid) || !codexCommand(r.args) || cwdOf(r.pid, '') !== c.cwd) continue;
      seen.set(r.pid, now() - r.age);
    }
    return [...seen.values()];
  }

  function claudeTranscript(session) {
    const projectsDir = path.join(claudeHome(), 'projects');
    const { encodeProjectPath } = require('../main/claudeSessionsManager');
    const usual = transcriptPathFromSession(session, { projectsDir, encodeProjectPath, join: path.join });
    if (usual && fs.existsSync(usual)) return usual;
    // Started in another folder than the one it is in now.
    let dirs = [];
    try { dirs = fs.readdirSync(projectsDir); } catch (_) { /* none yet */ }
    const found = dirs.map((d) => path.join(projectsDir, d, `${session.sessionId}.jsonl`)).find((f) => fs.existsSync(f));
    return found || usual;
  }

  function claudeIn(job) {
    for (const p of job) {
      let s;
      try { s = JSON.parse(fs.readFileSync(path.join(claudeHome(), 'sessions', `${p.pid}.json`), 'utf8')); } catch (_) { continue; }
      if (!s || s.pid !== p.pid || !isSessionId(s.sessionId) || (s.kind && s.kind !== 'interactive')) continue;
      // Left behind by an earlier process that had this pid.
      if (Number.isFinite(s.startedAt) && s.startedAt < now() - p.age - START_SLACK_MS) continue;
      const transcriptPath = claudeTranscript(s);
      if (transcriptPath) return { tool: 'claude', pid: p.pid, sessionId: s.sessionId, transcriptPath, cwd: s.cwd };
    }
    return null;
  }

  async function rolloutsSince(since) {
    const out = [];
    for (const day of dayFolders(since, now())) {
      const dir = path.join(codexHome(), 'sessions', day);
      let names = [];
      try { names = await fsp.readdir(dir); } catch (_) { continue; }
      for (const name of names) {
        if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
        const file = path.join(dir, name);
        if (!heads.has(file)) {
          const head = await readRolloutHead(file);
          if (head === undefined) continue;
          heads.set(file, head);
        }
        if (heads.get(file)) out.push(heads.get(file));
      }
    }
    return out;
  }

  /**
   * What runs in each of `terminals` (`{ terminalId, shellPid, cwd, known }`,
   * `known` = the session already recorded there): a list of `{ terminalId,
   * tool, pid, pids, sessionId, transcriptPath, cwd }`. Terminals it cannot
   * tell are left out.
   */
  async function look(terminals) {
    const rows = parseTable(await ps());
    if (!rows.length) return [];
    const found = [];
    const codex = [];
    for (const t of terminals) {
      const job = foregroundJob(rows, t.shellPid);
      if (!job.length) continue;
      const pids = job.map((r) => r.pid);
      const claude = claudeIn(job);
      if (claude) { found.push({ terminalId: t.terminalId, pids, ...claude }); continue; }
      const p = job.find((r) => codexCommand(r.args));
      if (p) codex.push({ t, pids, pid: p.pid, startedAt: now() - p.age, cwd: cwdOf(p.pid, t.cwd), ...codexCommand(p.args) });
    }
    const running = new Set(codex.map((c) => `${c.pid}:${c.cwd}`));
    for (const key of [...company.keys()]) if (!running.has(key)) company.delete(key);
    if (!codex.length) return found;
    const rollouts = await rolloutsSince(Math.min(...codex.map((c) => c.startedAt)));
    for (const c of codex) {
      const others = codex.filter((o) => o !== c);
      const taken = new Set(others.map((o) => o.t.known).filter((k) => k && k.tool === 'codex').map((k) => k.sessionId));
      const r = pickRollout(c, rollouts, { peers: peersOf(c, codex, rows), taken });
      if (r) found.push({ terminalId: c.t.terminalId, tool: 'codex', pid: c.pid, pids: c.pids, sessionId: r.sessionId, transcriptPath: r.file, cwd: c.cwd });
    }
    return found;
  }

  return { look };
}

module.exports = { createProbe, parseEtime, parseTable, foregroundJob, codexCommand, pickRollout, dayFolders };
