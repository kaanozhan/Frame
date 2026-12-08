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

// Escape sequences that draw nothing themselves: CSI (cursor moves, erases,
// modes, queries), OSC (titles, hyperlink targets, 7501), DCS/SOS/PM/APC
// strings, and the short two-byte forms.
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]/g;
// C0 controls and DEL: \r, \n, \b, \t, BEL … move or ring, they write nothing.
const CONTROLS = /[\x00-\x1f\x7f]/g;
// An escape sequence still open at the end of a chunk (split across two).
const OPEN_TAIL = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[PX^_][^\x1b]*\x1b?|[ -/]*)?$/;
const MAX_CARRY = 4096;

/** True when a chunk writes no printable character: terminal protocol chatter. */
function isChatter(chunk) {
  const s = typeof chunk === 'string' ? chunk : '';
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

module.exports = { isChatter, createLaneModel };
