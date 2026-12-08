/**
 * laneSignals — what a lane's output says about the agent in it
 * (agent-ready-never-quiet-terminal).
 *
 * Frame read a quiet agent as "waiting for input" after 1.8 s with no output
 * at all. Claude Code asks the terminal for its cursor position several times
 * a second even when idle, and the answer makes it redraw, so that silence
 * never came and every dispatch to a cold-started CLI gave up. Two signals
 * replace raw silence:
 *
 *  - Claude Code's own OSC 7501 report (idle / working / blocked), read by
 *    the same scanner the Chief uses (programStatus) — only observed here;
 *    the PTY owner answers the probes (lead-agent D14).
 *  - For a CLI that sends no report: silence of *content*. A chunk with no
 *    printable character once escape sequences and control characters are
 *    removed — cursor queries, cursor moves, line erases, mode switches,
 *    titles — is chatter and never counts as activity.
 *
 * Pure: strings and numbers in, plain values out. laneStatus (renderer) feeds
 * it every output chunk of a lane, local or server.
 */

const programStatus = require('./programStatus');
const { mapProgramState } = require('./leadRules');

// How long an agent's output must hold no content before a lane without a
// report reads as waiting for input.
const QUIET_MS = 1800;

// Escape sequences that draw nothing themselves: CSI (cursor moves, erases,
// modes, queries), OSC (titles, hyperlink targets, 7501), DCS/SOS/PM/APC
// strings, and the short two-byte forms.
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]/g;
// C0 controls and DEL: \r, \n, \b, \t, BEL … move or ring, they write nothing.
const CONTROLS = /[\x00-\x1f\x7f]/g;
// An escape sequence still open at the end of a chunk (split across two).
const OPEN_TAIL = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[PX^_][^\x1b]*\x1b?|[ -/]*)?$/;
const MAX_CARRY = 4096;

// Chatter is small (a query, a cursor move, a line erase). A chunk this long
// is a redraw or real output: content, without scanning it.
const CHATTER_MAX = 4096;

/** True when a chunk writes no printable character: terminal protocol chatter. */
function isChatter(chunk) {
  const s = typeof chunk === 'string' ? chunk : '';
  if (s.length > CHATTER_MAX) return false;
  return s.replace(ESCAPES, '').replace(CONTROLS, '').length === 0;
}

/**
 * One lane's running picture: the program's last main-session report, its
 * bracketed-paste mode (null until it declares one), and when content — not
 * chatter — last arrived. An escape split across two chunks is held back so
 * its tail never reads as text.
 */
function createLaneModel() {
  const scanner = programStatus.createScanner();
  let report = null;
  let pasteMode = null;
  let lastContentAt = null;
  let carry = '';

  return {
    /**
     * Take one output chunk at time `now`.
     * @returns {{ content: boolean, report: object|null }} whether it was
     *   content, and the report it carried (null when none)
     */
    feed(chunk, now = Date.now()) {
      const data = typeof chunk === 'string' ? chunk : '';
      let seen = null;
      try { seen = scanner.feed(data); } catch (_) { seen = null; }
      let fresh = null;
      if (seen) {
        if (seen.reports.length) report = fresh = seen.reports[seen.reports.length - 1];
        if (seen.pasteMode !== undefined) pasteMode = seen.pasteMode;
      }
      let text = carry + data;
      carry = '';
      const open = OPEN_TAIL.exec(text);
      if (open && open[0] && open[0].length <= MAX_CARRY) {
        carry = open[0];
        text = text.slice(0, open.index);
      }
      const content = !isChatter(text);
      if (content) lastContentAt = now;
      return { content, report: fresh };
    },
    /** The program is gone (the shell is back): its report and paste mode no longer hold. */
    forget() {
      report = null;
      pasteMode = null;
      try { scanner.reset(); } catch (_) { /* nothing held */ }
      carry = '';
    },
    snapshot() {
      return { report, pasteMode, lastContentAt };
    }
  };
}

/**
 * A lane's status (the terminals-home-agents vocabulary, unchanged).
 *
 *  - No agent: `running` while output flows or a program other than the
 *    shell has the terminal, else `idle` (once quiet at the shell).
 *  - An agent that reports (Claude Code's OSC 7501): the report decides at
 *    once — blocked → `agent-approval`, working → `agent-working`, idle /
 *    done / clear / error → `agent-input`. Ready also needs the input box to
 *    take a paste: when the program has declared bracketed paste off, it is
 *    not ready by its report and the quiet rule decides (the Chief's
 *    delivery gate, lead-agent D14).
 *  - An agent without a usable report: `QUIET_MS` with no content →
 *    `agent-approval` when a prompt is on screen, else `agent-input`;
 *    otherwise `agent-working`. Chatter never breaks the quiet.
 *
 * @param {object} s
 * @param {boolean} s.agentMode          an agent owns the lane (process name or screen)
 * @param {boolean} [s.shellForeground]  the shell is at its prompt
 * @param {object|null} [s.report]       the program's last main-session report
 * @param {boolean|null} [s.pasteMode]   its bracketed-paste mode, null when undeclared
 * @param {number|null} [s.quietFor]     ms since the last content; null when none was seen
 * @param {number} [s.quietMs]
 * @param {boolean} [s.approvalOnScreen] a permission or choice prompt is on screen
 * @returns {'idle'|'running'|'agent-working'|'agent-approval'|'agent-input'}
 */
function statusFrom({ agentMode, shellForeground = false, report = null, pasteMode = null, quietFor = null, quietMs = QUIET_MS, approvalOnScreen = false } = {}) {
  // Timer slack: within one frame of quiet counts as quiet.
  const quiet = quietFor === null || quietFor >= quietMs - 16;
  if (!agentMode) return quiet && shellForeground ? 'idle' : 'running';
  if (report) {
    const { status } = mapProgramState(report);
    if (status === 'approval') return 'agent-approval';
    if (status === 'working') return 'agent-working';
    if (status === 'ready' && pasteMode !== false) return 'agent-input';
  }
  if (!quiet) return 'agent-working';
  return approvalOnScreen ? 'agent-approval' : 'agent-input';
}

/**
 * An agent's TUI on screen — the agent detection used where the foreground
 * process name cannot tell (Windows always; a wrapper process on Unix). Not a
 * readiness signal: the report and the quiet rule decide that.
 *
 * Claude Code before ~2.1.270 drew its input inside a `╭─` frame with a
 * `│ >` prompt; the current TUI draws a `❯` line between rules and a mode line
 * under it ("⏸ manual mode on · ? for shortcuts", "⏵⏵ auto mode on
 * (shift+tab to cycle)"). `❯` alone is never enough: shell prompts such as
 * Starship's use it too.
 */
const AGENT_PATTERNS = [
  /╭─/,                         // Claude Code input box / dialog frame (older CLIs)
  /│\s*>/,                      // Claude Code prompt line inside the box (older CLIs)
  /esc to interrupt/i,          // Claude Code while working
  /✻/,                          // Claude Code spinner/notice glyphs
  /⏺/,                          // Claude Code tool-call bullet
  /\? for shortcuts/,           // Claude Code's mode line (current TUI)
  /(?:⏵⏵|⏸) [a-z-]+ mode on/i,   // …its permission-mode indicator
  /shift\+tab to cycle/i        // …and its hint
];

/** Whether a screen tail shows an agent's TUI (see AGENT_PATTERNS). */
function isAgentScreen(tail) {
  const s = typeof tail === 'string' ? tail : '';
  return !!s && AGENT_PATTERNS.some((re) => re.test(s));
}

module.exports = { QUIET_MS, isChatter, createLaneModel, statusFrom, AGENT_PATTERNS, isAgentScreen };
