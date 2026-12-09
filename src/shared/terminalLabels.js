/**
 * terminalLabels — the name a terminal shows on screen, for the Chief.
 *
 * The renderer owns terminal names: a user's rename (`customName`) wins,
 * else the per-workspace ordinal ("2nd Terminal") it renumbers when a
 * terminal closes. It tells main each change (IPC.TERMINAL_LABELS); main
 * keeps the label on the local PTY (ptyManager) or passes it to the
 * terminal's server (`terminals.label`), so the Chief's listings name a
 * terminal the way the user sees it.
 */

const MAX_LABEL = 120;

/** One line of plain text, or null: no control characters, at most MAX_LABEL long. */
function cleanLabel(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
  return s || null;
}

/** The label a terminal's renderer state shows: its rename, else its current name. */
function displayLabel(state) {
  if (!state) return null;
  return cleanLabel(state.customName || state.name);
}

/**
 * The labels to send: those that differ from what was sent last, and the
 * new record of what was sent (closed terminals drop out of it).
 *
 * @param {Map<string, string|null>|null} sent  id → label last sent
 * @param {object[]} states                     renderer terminal states
 * @returns {{ changes: Object<string, string|null>, sent: Map<string, string|null> }}
 */
function labelChanges(sent, states) {
  const next = new Map();
  const changes = {};
  for (const s of Array.isArray(states) ? states : []) {
    if (!s || typeof s.id !== 'string' || !s.id) continue;
    const label = displayLabel(s);
    next.set(s.id, label);
    if (!sent || !sent.has(s.id) || sent.get(s.id) !== label) changes[s.id] = label;
  }
  return { changes, sent: next };
}

module.exports = { MAX_LABEL, cleanLabel, displayLabel, labelChanges };
