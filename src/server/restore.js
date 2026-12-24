/**
 * Bringing the sessions back after Frame Server restarts
 * (restore-server-sessions-on-restart).
 *
 * The terminals, their agents and the Chiefs end with the server process: an
 * update, a reboot, a crash. The record of what ran is kept all along
 * (sessionRestore, in the server's own folder; hook reports and the session
 * probe feed it), and the next start brings it back with no desktop needed:
 *
 *  1. `open()` — in the same tick the server's socket starts to listen, so
 *     before any desktop is served: every terminal is opened at once, the
 *     Chiefs' too, each standing for its saved session. A desktop therefore
 *     only ever adopts them; it never finds a Chief missing and opens one.
 *  2. `run()` — one session at a time, Chiefs first: wait for the shell's
 *     prompt, type the resume command, wait until the CLI is up. One that does
 *     not come up leaves its terminal at the shell.
 *
 * Nothing else is typed: no prompt, no answer, no queue start; notes to the
 * Chiefs are held meanwhile. Whoever types in a waiting terminal has it.
 *
 * A server that keeps crashing (restoreRules.nextBoot) opens the terminals
 * with the command typed and not run, and leaves the Chief to Start Chief.
 */

const fs = require('fs');
const path = require('path');
const sessionRestore = require('../main/sessionRestore');
const { HOME_KEY } = require('../main/sessionRestoreStore');
const fsSafe = require('../main/fsSafe');
const logger = require('../main/logger');
const rules = require('./restoreRules');
const { createProbe } = require('./sessionProbe');
const { toLocalId } = require('./terminals');

const BOOT_FILE = 'session-boot.json';
const TIMING = {
  shellReadyMs: 6000,   // a prompt that never says it is ready (an old bash)
  shellBusyMs: 15000,   // programs a shell profile still runs
  startMs: 8000,        // the CLI in the foreground after typing
  settleMs: 3000,       // and staying there: it is up
  pollMs: 400,
  probeMs: 5000,
  endDelayMs: 3000      // an agent that ends with the server is no exit (D15)
};
// Every workspace of a project counts here, unlike on the desktop.
const MAX_SESSIONS = 200;
const MAX_PROJECTS = 200;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isDir = (dir) => { try { return fs.statSync(dir).isDirectory(); } catch (_) { return false; } };

/**
 * @param {object} o
 * @param {object} o.terminals  what src/server/terminals.js setup() returned
 * @param {object} o.lead       what src/server/lead.js setup() returned
 * @param {string} o.home       the server's state folder
 * @param {string} o.version    this Frame Server's version
 */
function setup({ terminals, lead, home, version, timing = {}, probe = createProbe() }) {
  const pty = terminals.ptyManager;
  const T = { ...TIMING, ...timing };
  const bootFile = path.join(home, BOOT_FILE);
  const jobs = []; // { terminalId, key, session, chief, openedAt }
  let opened = false;
  let resume = true;
  let stopped = false;
  let probeTimer = null;

  const log = (text) => logger.info('restore', text);
  const nameOf = (s) => `${s.tool || 'claude'} session ${s.sessionId}`;

  function writeBoot(record) {
    try { fsSafe.writeFileAtomic(bootFile, `${JSON.stringify(record)}\n`); } catch (e) { logger.warn('restore', `could not write ${bootFile}: ${e.message}`); }
  }

  /** The project's workspaces that are open and on disk. */
  function workspacesOf(projectPath) {
    const records = require('../main/projectRegistry').getWorkspaceRecords(projectPath) || [];
    return new Set(require('../shared/workspaceRegistry').activeOf(records).filter((w) => w.path && isDir(w.path)).map((w) => w.id));
  }

  function openOne(key, session, chief) {
    try {
      const terminalId = terminals.restoreTerminal(chief
        ? { projectPath: key, cwd: key, lead: true }
        : { projectPath: key === HOME_KEY ? null : key, workspaceId: session.workspaceId, cwd: session.cwd, name: session.name, place: session.place });
      if (chief) lead.setComingBack(terminalId, resume);
      else sessionRestore.claim(toLocalId(terminalId), { ...session, awaiting: true });
      jobs.push({ terminalId, key, session, chief, openedAt: Date.now() });
      return terminalId;
    } catch (e) {
      logger.warn('restore', `no terminal for ${nameOf(session)} in ${key}: ${e.message}`);
      return null;
    }
  }

  /** Queue items follow their agents to the new terminals; a held start leaves them to be interrupted. */
  function retieQueue(projectPath, moved) {
    if (!moved.size || !resume) return;
    const res = require('../main/queueStore').update(projectPath, (q) => require('../shared/queueRules').rebindTerminals(q, moved));
    for (const it of res.rebound || []) lead.trackQueueTerminal(it.terminalId, { projectPath, itemId: it.itemId });
  }

  function openProject(key, known) {
    if (key !== HOME_KEY && (!known.has(key) || !isDir(key))) {
      log(`${key} is no longer a project here; its sessions are not brought back`);
      sessionRestore.forget(key);
      return;
    }
    const chief = key === HOME_KEY ? null : sessionRestore.savedChief(key);
    const { sessions } = sessionRestore.take(key);
    if (!chief && !sessions.length) { sessionRestore.forget(key); return; }
    if (chief) openOne(key, chief, true);
    const workspaces = key === HOME_KEY ? new Set() : workspacesOf(key);
    const moved = new Map();
    for (const s of sessions) {
      const why = rules.refusal(s, { workspaces, isDir });
      if (why) { log(`${nameOf(s)} is not brought back: ${why}`); continue; }
      const terminalId = openOne(key, s, false);
      if (terminalId && s.place && s.place.queue && s.place.terminalId) moved.set(s.place.terminalId, terminalId);
    }
    sessionRestore.restoreDone(key); // from here on the record is what is open
    try { retieQueue(key, moved); } catch (e) { logger.warn('restore', `queue items not re-tied: ${e.message}`); }
  }

  /** Synchronous, and never throws: a broken record must not keep the server from starting. */
  function open() {
    opened = true;
    try {
      const boot = rules.nextBoot(fsSafe.readJsonWithRecovery(bootFile).data, { now: Date.now(), version });
      resume = boot.resume;
      writeBoot(boot.record);
      sessionRestore.init({ base: home, maxProjects: MAX_PROJECTS, maxRestore: MAX_SESSIONS, endDelay: T.endDelayMs });
      const known = new Set(require('../main/projectRegistry').getProjects().map((p) => p.path));
      for (const key of sessionRestore.savedKeys()) {
        try { openProject(key, known); } catch (e) { logger.error('restore', `${key} not restored: ${e.message}`); }
      }
      if (jobs.length) log(resume ? `bringing back ${jobs.length} session(s)` : `Frame Server ended unexpectedly ${boot.record.crashes.length} times within an hour: ${jobs.length} session(s) are ready in their terminals but not resumed`);
    } catch (e) {
      logger.error('restore', `sessions not restored: ${e.message}`);
    }
  }

  const alive = (local) => !stopped && pty.hasTerminal(local);

  /** At the prompt (bracketed paste on, nothing in front), or waited long enough. */
  async function shellReady(job) {
    const local = toLocalId(job.terminalId);
    for (;;) {
      if (!alive(local) || pty.getLastUserInputAt(local)) return;
      const waited = Date.now() - job.openedAt;
      if (waited >= T.shellBusyMs) return;
      if ((pty.pasteMode(local) || waited >= T.shellReadyMs) && !(await pty.getForegroundPid(local))) return;
      await sleep(Math.min(T.pollMs, 200));
    }
  }

  // Closing the terminal of a Chief that is still to come back is a no to it.
  // Late, as every end here: a service manager stops the shells with the server.
  pty.onTerminalExit((local) => {
    const job = jobs.find((j) => j.chief && toLocalId(j.terminalId) === local);
    if (!job || !sessionRestore.savedChief(job.key)) return;
    const timer = setTimeout(() => { if (!stopped) sessionRestore.settleChief(job.key); }, T.endDelayMs);
    if (timer.unref) timer.unref();
  });

  /** Whether the CLI just typed came up: in front within `startMs`, and still there after `settleMs`. */
  async function cameUp(local) {
    const typedAt = Date.now();
    let since = null;
    while (alive(local)) {
      const pid = await pty.getForegroundPid(local);
      if (pid) {
        since = since || Date.now();
        if (Date.now() - since >= T.settleMs) return true;
      } else if (since || Date.now() - typedAt >= T.startMs) return false;
      await sleep(T.pollMs);
    }
    return true; // closed meanwhile: nothing to clean up
  }

  function lose(job, note) {
    if (job.chief) lead.chiefLost(job.terminalId);
    else {
      sessionRestore.drop(toLocalId(job.terminalId));
      lead.queueTerminalLost(job.terminalId, note);
    }
  }

  async function runJob(job) {
    const local = toLocalId(job.terminalId);
    await shellReady(job);
    if (!alive(local)) return;
    if (!resume) {
      // The saved Chief stays saved: Start Chief resumes it.
      if (job.chief || pty.getLastUserInputAt(local)) { if (!job.chief) sessionRestore.release(local); return; }
      sessionRestore.resumed(local);
      pty.writeToTerminal(local, rules.resumeCommand(job.session));
      return;
    }
    if (pty.getLastUserInputAt(local)) {
      log(`${job.terminalId} is in use: ${nameOf(job.session)} is not resumed there`);
      if (!job.chief) { sessionRestore.release(local); lead.queueTerminalLost(job.terminalId, 'Its session was not resumed.'); }
      return;
    }
    const command = job.chief ? (await lead.resumeChief(job.terminalId, job.session)).command : rules.resumeCommand(job.session);
    if (!alive(local)) return;
    if (!job.chief) sessionRestore.resumed(local);
    pty.writeToTerminal(local, `${command}\r`);
    if (await cameUp(local)) { log(`${job.chief ? 'Chief' : nameOf(job.session)} is back in ${job.terminalId}`); return; }
    logger.warn('restore', `${job.chief ? 'Chief' : nameOf(job.session)} did not come back in ${job.terminalId}`);
    lose(job, 'Its session did not come back after the server restarted.');
  }

  async function run() {
    if (!opened) return;
    if (jobs.length) {
      if (resume) lead.holdNotes(true);
      try {
        for (const job of [...jobs.filter((j) => j.chief), ...jobs.filter((j) => !j.chief)]) {
          if (stopped) return;
          try { await runJob(job); } catch (e) { logger.error('restore', `${nameOf(job.session)}: ${e.message}`); }
          if (job.chief) lead.setComingBack(job.terminalId, false);
        }
      } finally {
        if (!stopped) lead.holdNotes(false);
      }
    }
  }

  /** Keep the record true: what runs in the terminals now. Nothing is asked of the system while every terminal is at its shell. */
  function watch() {
    const tick = async () => {
      try {
        const busy = terminals.probeList().filter((t) => {
          const s = pty.agentStatus(t.terminalId);
          return s.status !== 'ready' || s.agent;
        });
        if (busy.length) for (const found of await probe.look(busy)) if (!stopped) sessionRestore.observe(found);
      } catch (e) {
        logger.warn('restore', `session probe failed: ${e.message}`);
      }
      if (!stopped) { probeTimer = setTimeout(tick, T.probeMs); if (probeTimer.unref) probeTimer.unref(); }
    };
    probeTimer = setTimeout(tick, T.probeMs);
    if (probeTimer.unref) probeTimer.unref();
  }

  return {
    open,
    run() { if (opened) watch(); return run(); },
    stop() {
      stopped = true;
      clearTimeout(probeTimer);
      if (opened) writeBoot(rules.cleanStop(version));
    }
  };
}

module.exports = { setup, BOOT_FILE, TIMING };
