/**
 * Lane Status Module
 *
 * Per-terminal activity detection for the Lane Orchestrator. Two kinds of
 * lane, five statuses:
 *
 *   Standard terminal (shell in charge):
 *     - 'idle'           — shell at prompt, nothing running
 *     - 'running'        — a foreground process owns the terminal
 *                          (npm run dev, python server, ...), quiet or not
 *
 *   Agent terminal (claude / codex / gemini in the foreground):
 *     - 'agent-working'  — the agent is producing output / thinking
 *     - 'agent-approval' — blocked on a permission prompt (most urgent)
 *     - 'agent-input'    — turn finished, sitting at the input box
 *
 * Signals: a dedicated TERMINAL_OUTPUT_ID listener with a quiet timer
 * (output flow), the PTY's foreground process from ptyManager's poll
 * (running vs idle, agent identity), and buffer-tail pattern tables
 * (approval vs input, agent TUI fingerprints).
 *
 * This module also owns the *presentation* of those statuses — the words, the
 * attention symbols and the small formatters every surface draws them with
 * (Home's cards, the Overview pane header, the Other Terminals rail, the
 * sidebar chip, the status bar slot). One taxonomy, one vocabulary: two
 * label tables drifting apart is what this consolidation ends.
 */

const { ipcRenderer } = require('electron');
const { IPC } = require('../shared/ipcChannels');
const { FileText, CheckSquare, MessagesSquare, Shapes } = require('lucide');

// How long output must hold no content before we classify the buffer — one
// value with the lane rules (agent-ready-never-quiet-terminal).
const laneSignals = require('../shared/laneSignals');
const { QUIET_MS } = laneSignals;
// How many buffer lines (from the bottom) to inspect on classification
const SCAN_LINES = 15;
// While output streams, re-evaluate the flavor at most this often
const FLAVOR_CHECK_MS = 600;

// AI tools we recognize as agents — matched against the foreground
// process / command line. Single table, extend per tool.
const KNOWN_AGENTS = new Set(['claude', 'codex', 'gemini', 'aider']);

// Fingerprints of an agent TUI on screen — backup for when the foreground
// process name is inconclusive (e.g. agent running under a wrapper). They live
// with the other lane rules (agent-ready-never-quiet-terminal T04).
const { AGENT_PATTERNS, isAgentScreen } = require('../shared/laneSignals');

// An agent is quiet AND one of these is on screen → it wants approval.
// Only evaluated in agent mode, so shell-prompt glyphs can't false-match.
const APPROVAL_PATTERNS = [
  /Do you want/i,        // Claude Code permission dialogs
  /\(y\/n\)/i,
  /❯\s*\d+\./,           // selected option in a numbered choice list
  /Esc to cancel/i,
  /Yes, I trust this folder/i // Claude Code's folder-trust dialog (unnumbered since 2.1.330, #222)
];

let manager = null;
let initialized = false;
// Map<terminalId, entry>
const entries = new Map();
const listeners = new Set();

/**
 * Initialize with the TerminalManager (needed to read xterm buffers).
 * Init-once: a re-init must not stack a second set of ipcRenderer listeners.
 */
function init(terminalManager) {
  manager = terminalManager;
  if (initialized) return;
  initialized = true;

  ipcRenderer.on(IPC.TERMINAL_OUTPUT_ID, (event, { terminalId, data }) => {
    _onOutput(terminalId, data);
  });

  // Foreground process updates from ptyManager's poll. Tells a
  // quiet-but-running server from an idle prompt, and identifies agents.
  ipcRenderer.on(IPC.TERMINAL_PROCESS_DATA, (event, { terminalId, processName, shellName, commandLine }) => {
    const entry = _ensureEntry(terminalId);
    entry.foreground = processName;
    entry.shellName = shellName;
    entry.commandLine = commandLine || null;
    // Back at the shell: whatever the program last reported no longer holds,
    // so a later CLI in this lane starts clean (ptyManager.agentStatus's rule).
    // Windows always shows the shell here, so its reports are kept.
    if (FOREGROUND_RELIABLE && _isShellProcess(processName, shellName)) entry.model.forget();
    // Re-classify immediately when the lane is quiet (no pending timer) —
    // e.g. a server that started/stopped without fresh output — or when the
    // program has reported: a CLI that already said it is ready must not wait
    // out the quiet timer once the poll names it.
    if (!entry.quietTimer) _classifyQuiet(terminalId);
    else if (entry.model.snapshot().report) _decide(terminalId, entry);
    // Emit regardless of status change so labels showing the command
    // ("Running · npm run dev") refresh when the command itself changes.
    _emit(terminalId, entry);
  });

  ipcRenderer.on(IPC.TERMINAL_DESTROYED, (event, { terminalId }) => {
    remove(terminalId);
  });
}

/**
 * Subscribe to status changes. Returns an unsubscribe function.
 * Callback signature: (terminalId, statusEntry)
 */
function onChange(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

/**
 * Current status for a terminal.
 * Returns { status, lastActivityAt, foreground, commandLine, agentName }.
 */
function getStatus(terminalId) {
  const entry = entries.get(terminalId);
  if (!entry) {
    return { status: 'idle', lastActivityAt: null, foreground: null, commandLine: null, agentName: null };
  }
  const isShell = _isShellProcess(entry.foreground, entry.shellName);
  return {
    status: entry.status,
    lastActivityAt: entry.lastActivityAt,
    foreground: isShell ? null : entry.foreground,
    commandLine: isShell ? null : entry.commandLine,
    agentName: _agentNameFor(terminalId, entry)
  };
}

// Agent identity for a lane. Process name first (reliable on Unix). On Windows
// that's never available, so fall back to the buffer-tail TUI fingerprint and
// report a generic 'agent' — enough for readiness checks and dispatch (which
// only need a truthy name to know an agent owns the lane). Unix is unchanged:
// the fingerprint branch is gated off, so getStatus does no extra buffer reads.
function _agentNameFor(terminalId, entry) {
  const byProcess = detectAgentName(entry.foreground, entry.commandLine);
  if (byProcess) return byProcess;
  if (!FOREGROUND_RELIABLE) {
    const tail = _readBufferTail(terminalId);
    if (isAgentScreen(tail)) return 'agent';
  }
  return null;
}

/**
 * Which known agent (if any) the foreground process / command line names.
 * Live data only — a failed launch or an exited agent leaves nothing.
 */
function detectAgentName(foreground, commandLine) {
  const tokens = [];
  if (foreground) tokens.push(foreground);
  if (commandLine) tokens.push(...commandLine.trim().split(/\s+/));
  for (const tok of tokens) {
    const base = tok.split('/').pop().toLowerCase().replace(/\.exe$/, '');
    if (KNOWN_AGENTS.has(base)) return base;
  }
  return null;
}

/**
 * Drop tracking for a closed terminal.
 */
function remove(terminalId) {
  const entry = entries.get(terminalId);
  if (entry && entry.quietTimer) {
    clearTimeout(entry.quietTimer);
  }
  entries.delete(terminalId);
}

// ─── Internals ──────────────────────────────────────────────

// Foreground names that mean "nothing is running" — the shell itself.
const SHELL_NAMES = new Set([
  'zsh', 'bash', 'fish', 'sh', 'dash', 'nu', 'nushell',
  'pwsh', 'powershell', 'cmd', 'login'
]);

// Whether the foreground process name reliably reflects what's running.
// On Unix, ptyManager reads the tty foreground process group, so the name
// flips to the agent (claude/codex/…) and back to the shell correctly. On
// Windows node-pty can't do this — `.process` stays the spawned shell and the
// foreground command line is unavailable (ptyManager returns null) — so agent
// detection there can't trust the process name and must lean on the on-screen
// TUI fingerprint instead.
const FOREGROUND_RELIABLE = process.platform !== 'win32';

function _isShellProcess(processName, shellName) {
  if (!processName) return true; // no info — assume idle prompt
  const norm = processName.toLowerCase().replace(/^-/, '').replace(/\.exe$/, '');
  if (shellName && norm === shellName.toLowerCase().replace(/\.exe$/, '')) return true;
  return SHELL_NAMES.has(norm);
}

function _ensureEntry(terminalId) {
  let entry = entries.get(terminalId);
  if (!entry) {
    entry = {
      status: 'idle', lastActivityAt: null, quietTimer: null,
      lastFlavorCheck: 0, foreground: null, shellName: null, commandLine: null,
      // What the output says (agent-ready-never-quiet-terminal): the
      // program's own report, its paste mode, and when content last came.
      model: laneSignals.createLaneModel(),
      createdAt: Date.now()
    };
    entries.set(terminalId, entry);
  }
  return entry;
}

// Agent mode: the foreground process is a known agent, or (fallback)
// the buffer tail carries an agent TUI fingerprint. The fingerprint
// fallback only applies while the foreground is inconclusive (agent under
// a wrapper process, or no process info yet): when the shell itself owns
// the terminal, anything agent-shaped still on screen is a killed agent's
// leftover TUI — without this, a killed agent reads "Awaiting input"
// until 15 fresh lines scroll the remnants away.
function _isAgentMode(entry, tail) {
  if (detectAgentName(entry.foreground, entry.commandLine)) return true;
  // Unix: a shell foreground means no live agent — anything agent-shaped on
  // screen is a killed agent's leftover TUI, so stop here. Windows: the
  // foreground is ALWAYS the shell (node-pty can't see the child), so this
  // short-circuit would suppress every agent — skip it and let the fingerprint
  // decide (accepting that a killed agent's remnants linger until they scroll).
  if (FOREGROUND_RELIABLE && entry.foreground && _isShellProcess(entry.foreground, entry.shellName)) return false;
  return isAgentScreen(tail);
}

function _onOutput(terminalId, data) {
  const entry = _ensureEntry(terminalId);
  const now = Date.now();
  const { content, report } = entry.model.feed(typeof data === 'string' ? data : '', now);

  // The program said what it is doing (Claude Code's OSC 7501): decide now.
  if (report) {
    entry.lastFlavorCheck = now;
    _decide(terminalId, entry, now);
  }
  // Chatter — the cursor-report loop of an idle TUI, cursor moves, mode
  // switches — is not activity: it neither moves the quiet clock nor flips a
  // quiet lane to working.
  if (!content) return;
  entry.lastActivityAt = now;

  // Output is flowing — agent working or plain command running. The
  // buffer read is throttled; most chunks cost nothing.
  const wasActive = entry.status === 'agent-working' || entry.status === 'running';
  if (!report && (!wasActive || now - entry.lastFlavorCheck >= FLAVOR_CHECK_MS)) {
    entry.lastFlavorCheck = now;
    _decide(terminalId, entry, now);
  }

  _armQuietTimer(terminalId, entry);
}

/**
 * The lane's status from what is known now (laneSignals.statusFrom): agent
 * mode from the process or the screen, the program's report and paste mode,
 * and how long the lane has had no content (since it was created, if never).
 */
function _decide(terminalId, entry, now = Date.now()) {
  const tail = _readBufferTail(terminalId);
  const agentMode = _isAgentMode(entry, tail);
  const snap = entry.model.snapshot();
  const next = laneSignals.statusFrom({
    agentMode,
    shellForeground: _isShellProcess(entry.foreground, entry.shellName),
    report: snap.report,
    pasteMode: snap.pasteMode,
    quietFor: now - (snap.lastContentAt === null ? entry.createdAt : snap.lastContentAt),
    quietMs: QUIET_MS,
    approvalOnScreen: agentMode && APPROVAL_PATTERNS.some((re) => re.test(tail))
  });
  if (entry.status !== next) {
    entry.status = next;
    _emit(terminalId, entry);
  }
}

/**
 * Quiet detection without per-chunk timer churn: `lastActivityAt` is the
 * source of truth; one timer per activity burst checks it when it fires and
 * re-arms for the remainder if output kept flowing. Under a busy stream this
 * creates one timer per QUIET_MS window instead of one per chunk.
 */
function _armQuietTimer(terminalId, entry) {
  if (entry.quietTimer) return; // already armed — nothing to reset
  const delay = Math.max(0, QUIET_MS - (Date.now() - entry.lastActivityAt));
  entry.quietTimer = setTimeout(() => {
    entry.quietTimer = null;
    const current = entries.get(terminalId);
    if (!current) return;
    // Timer resolution slack: treat "within one frame of quiet" as quiet.
    if (Date.now() - current.lastActivityAt >= QUIET_MS - 16) {
      _classifyQuiet(terminalId);
    } else {
      _armQuietTimer(terminalId, current);
    }
  }, delay);
}

function _classifyQuiet(terminalId) {
  const entry = entries.get(terminalId);
  if (!entry) return;
  entry.quietTimer = null;
  // Quiet agent: blocked on a permission prompt, or done with its turn and
  // waiting at the input box — unless its own report says otherwise. Quiet
  // non-agent: a server between prints, or the idle shell.
  _decide(terminalId, entry);
}

function _readBufferTail(terminalId) {
  if (!manager) return '';
  const instance = manager.getTerminal(terminalId);
  if (!instance) return '';

  try {
    const buf = instance.terminal.buffer.active;
    const end = buf.baseY + buf.cursorY;
    const start = Math.max(0, end - SCAN_LINES);
    const lines = [];
    for (let y = start; y <= end; y++) {
      const line = buf.getLine(y);
      if (line) lines.push(line.translateToString(true));
    }
    return lines.join('\n');
  } catch (err) {
    return '';
  }
}

function _emit(terminalId, entry) {
  const payload = getStatus(terminalId);
  for (const cb of listeners) {
    try {
      cb(terminalId, payload);
    } catch (err) {
      console.error('laneStatus listener failed:', err);
    }
  }
}

// ─── Presentation ───────────────────────────────────────────
//
// The single source for the status vocabulary. Every surface reads from here,
// so a status can never be called two different things in two places.

// The words. `short` picks the compressed variant where a surface is tight —
// only 'agent-working' differs, the rest are already short enough.
const STATUS_LABELS = {
  'idle': 'Idle',
  'running': 'Running',
  'agent-working': 'Agent working',
  'agent-approval': 'Needs approval',
  'agent-input': 'Awaiting input'
};
const STATUS_LABELS_SHORT = {
  'agent-working': 'Working'
};

// The attention symbols. Only the two statuses that are actually waiting on
// the user get one — approval is the stronger call, which is why it is the
// exclamation; input carries the same agent marker the sidebar chip uses.
// Working, running and idle are not attention: they get nothing, so a surface
// that only draws marks stays quiet until it has something to say.
const ATTENTION_MARKS = {
  'agent-approval': '!',
  'agent-input': '◆'
};

/**
 * The status in words.
 *
 * "Running · npm run dev" beats a bare "Running" when we know what runs, so
 * the running case names the command (falling back to the process name). Pass
 * `agentName` where the surface has no separate agent chip and the name has to
 * ride in the label ("claude · Needs approval"); leave it out where the chip
 * already says it.
 *
 * @param {string} status
 * @param {{agentName?: string, foreground?: string, commandLine?: string, short?: boolean}} [opts]
 */
function statusLabel(status, opts = {}) {
  const { agentName = null, foreground = null, commandLine = null, short = false } = opts;
  const base = (short && STATUS_LABELS_SHORT[status]) || STATUS_LABELS[status];
  if (status === 'running') {
    const what = cleanCommand(commandLine) || foreground;
    return what ? `Running · ${what}` : base;
  }
  if (agentName) return `${agentName} · ${base}`;
  return base;
}

/** The attention symbol for a status, or null when it wants no attention. */
function attentionMark(status) {
  return ATTENTION_MARKS[status] || null;
}

// "/usr/local/bin/node /Users/x/proj/server.js --port 3000"
// → "node server.js --port 3000": basename every path-looking token so the
// label reads like what the user typed, not like absolute-path soup.
function cleanCommand(commandLine) {
  if (!commandLine) return null;
  return commandLine
    .trim()
    .split(/\s+/)
    .map((tok) => (tok.startsWith('/') || tok.startsWith('~') ? tok.split('/').pop() : tok))
    .join(' ');
}

function formatRelativeTime(ts) {
  if (!ts) return 'no activity yet';
  const diff = Date.now() - ts;
  if (diff < 10000) return 'just now';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return `${Math.floor(diff / 1000)}s ago`;
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

// Assignment chip (what the terminal works on): the icon already says spec vs
// task, so spec labels drop the baked-in "spec: " prefix and show the slug.
function assignmentIcon(assignment) {
  if (assignment.kind === 'spec') return FileText;
  if (assignment.kind === 'brief') {
    // A Shape lane (frame-cloud-brief-shape); anything else is a Discuss lane (frame-cloud-brief-discussions).
    return assignment.purpose === 'shape' ? Shapes : MessagesSquare;
  }
  return CheckSquare;
}

function assignmentText(assignment) {
  if (assignment.kind === 'spec') return assignment.ref || assignment.label;
  return assignment.label;
}

module.exports = {
  init, onChange, getStatus, remove, detectAgentName,
  statusLabel, attentionMark, cleanCommand, formatRelativeTime,
  assignmentIcon, assignmentText,
  KNOWN_AGENTS, AGENT_PATTERNS, APPROVAL_PATTERNS,
  STATUS_LABELS, ATTENTION_MARKS
};
