/**
 * screenMirror — what a server terminal looks like right now
 * (server-workspaces spec, T4; 2026-11-09 persistence decision).
 *
 * Every server PTY's output is also written into a headless xterm of the
 * same size. When a desktop (re)attaches, the mirror is serialized into an
 * escape-sequence snapshot that the renderer's xterm replays to the exact
 * screen — cursor, colours, the alternate screen of a full-screen TUI like
 * Claude Code — instead of replaying a cut-off byte log that would garble it.
 *
 * Same parser generation as the renderer (`xterm` 5.3 ↔ `xterm-headless` 5.3).
 */

/**
 * xterm-headless 5.3 decides it runs in Node from `typeof navigator`, at load.
 * Node 21+ has a global `navigator`, so it takes the browser path, touches
 * `window` and throws — Frame Server died at start on a Node 22 host (field
 * test, 2026-11-11). Hide the global while the modules load, then put it back.
 */
function loadXterm() {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const hide = !!(desc && desc.configurable);
  if (hide) delete globalThis.navigator;
  try {
    return { Terminal: require('xterm-headless').Terminal, SerializeAddon: require('xterm-addon-serialize').SerializeAddon };
  } finally {
    if (hide) Object.defineProperty(globalThis, 'navigator', desc);
  }
}
const { Terminal, SerializeAddon } = loadXterm();
const { bufferLineText } = require('../shared/promptAnswer');

const DEFAULT_SCROLLBACK = 1000;

function createMirror({ cols = 80, rows = 24, scrollback = DEFAULT_SCROLLBACK } = {}) {
  const term = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  const serializer = new SerializeAddon();
  term.loadAddon(serializer);
  let disposed = false;

  return {
    write(data) {
      if (!disposed && data) term.write(data);
    },
    resize(c, r) {
      if (disposed || !(c > 0) || !(r > 0)) return;
      if (c === term.cols && r === term.rows) return;
      term.resize(c, r);
    },
    /**
     * Snapshot after every pending write has been parsed:
     * `{ screen, cols, rows }`, `screen` being what to write into a reset xterm.
     */
    snapshot() {
      if (disposed) return Promise.resolve({ screen: '', cols, rows });
      return new Promise((resolve) => {
        term.write('', () => {
          resolve({ screen: serializer.serialize({ scrollback }), cols: term.cols, rows: term.rows });
        });
      });
    },
    /**
     * The bottom `lines` of the screen as plain text, up to the cursor's
     * line, after pending writes are parsed (lead-agent T11: what a server
     * Chief reads).
     */
    text({ lines = 60, full = false, dropDim = false } = {}) {
      if (disposed) return Promise.resolve('');
      return new Promise((resolve) => {
        term.write('', () => {
          try {
            const buf = term.buffer.active;
            // To the cursor's line by default; `full` reads to the last row —
            // Claude's choice prompts park the cursor on the selected option
            // (chief-single-point-of-contact).
            const bottom = full ? buf.baseY + term.rows - 1 : buf.baseY + buf.cursorY;
            const want = Math.max(1, Math.min(scrollback + term.rows, Number(lines) || 60));
            const out = [];
            for (let y = Math.max(0, bottom - want + 1); y <= bottom; y++) {
              // `dropDim`: without Claude's dim placeholder text, so a real draft shows.
              out.push(bufferLineText(buf.getLine(y), { dropDim }));
            }
            while (out.length && !out[out.length - 1].trim()) out.pop();
            resolve(out.join('\n'));
          } catch (_) {
            resolve('');
          }
        });
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try { term.dispose(); } catch (_) { /* already gone */ }
    },
    get size() {
      return { cols: term.cols, rows: term.rows };
    }
  };
}

module.exports = { createMirror, DEFAULT_SCROLLBACK };
