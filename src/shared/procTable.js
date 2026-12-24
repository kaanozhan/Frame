/**
 * procTable — reading a `ps` process table (server-memory-and-test-load).
 *
 * Pure: the callers run `ps` and hand the text over. Two users:
 *  - Frame Server, after it closed an archived workspace's terminals, finds
 *    what is still alive in those terminals' sessions (`sessionMembers`);
 *  - the heavy-job command sums the memory of its job's process tree
 *    (`treeRssKb`).
 *
 * The table is asked for without headers and with integer columns only, e.g.
 * `ps -A -o pid=,ppid=,rss=`. A line that does not hold exactly one integer
 * per column is dropped, so a platform that prints something else in a column
 * (macOS prints a pointer for `sess`) yields no rows and never a wrong match.
 */

/**
 * `[{ pid, ppid, rss }, …]` from `ps` output; `columns` names the columns in
 * the order they were asked for.
 */
function parseRows(text, columns) {
  const names = Array.isArray(columns) ? columns : [];
  const rows = [];
  if (!names.length) return rows;
  for (const line of String(text || '').split('\n')) {
    const cells = line.trim().split(/\s+/);
    if (cells.length !== names.length || !cells.every((c) => /^\d+$/.test(c))) continue;
    const row = {};
    names.forEach((name, i) => { row[name] = Number(cells[i]); });
    rows.push(row);
  }
  return rows;
}

/** The pids whose session (`sess`) is one of `sessionIds`. */
function sessionMembers(rows, sessionIds) {
  const wanted = new Set((sessionIds || []).filter((id) => Number.isInteger(id) && id > 0));
  if (!wanted.size) return [];
  return (rows || []).filter((r) => r && wanted.has(r.sess) && Number.isInteger(r.pid) && r.pid > 0).map((r) => r.pid);
}

/**
 * Resident memory (KiB) of `rootPid` and everything below it, following
 * `ppid`. 0 when the root is not in the table.
 */
function treeRssKb(rows, rootPid) {
  const list = rows || [];
  const children = new Map();
  let root = null;
  for (const r of list) {
    if (!r) continue;
    if (r.pid === rootPid) root = r;
    if (!children.has(r.ppid)) children.set(r.ppid, []);
    children.get(r.ppid).push(r);
  }
  if (!root) return 0;
  let total = 0;
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const r = stack.pop();
    if (seen.has(r.pid)) continue; // a table read mid-change can loop
    seen.add(r.pid);
    total += Number(r.rss) || 0;
    for (const kid of children.get(r.pid) || []) stack.push(kid);
  }
  return total;
}

module.exports = { parseRows, sessionMembers, treeRssKb };
