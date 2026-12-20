/**
 * deskModel — the agent desk's rules, pure (sidebar-redesign-agent-desk).
 *
 * The sidebar lists a project's workspaces as a work desk: each row is a
 * color square, a name and a status word, with what the workspace is doing
 * and its ⎇ branch under it; rows group by status (or by machine) and the
 * center's header offers the workspace's next step as a button. Every rule
 * behind that lives here, so the surfaces (workspaceSection, needsYou,
 * workspaceHeader, terminalTabBar) only draw:
 *
 *   workspaceColor(name)            → the swatch hex for a workspace's name
 *   statusOf({ summary, pr, ws })   → 'needs' | 'working' | 'ready' | 'idle'
 *   activityOf({ summary, pr, git, ws }) → { text, tone } for the row's second line
 *   groupRows(rows, { by, machines }) → ordered groups of rows
 *   nextAction({ ws, pr, git, missingFiles }) → { id, label } | null
 *   needsYou({ workspaces, summaries, chiefPending, prs, queueReview })
 *                                   → { count, items, later }
 *
 * Inputs are the shapes the app already has: a terminal summary from
 * workspaces/rollup.js (`{ terminals, approval, input, working, dot }`), a
 * PR from shared/prFlow.mapPrView (`{ number, title, state, checks, ready }`),
 * a git row state from main's workspaceGitState (`{ dirty, unpushed, behind,
 * hasUpstream, merging }`) and a workspace record (`{ id, name, branch,
 * location, host, offline, missing }`; the project's own checkout is id
 * `main`). Nothing here reaches the DOM or electron, so it is tested directly
 * (test/workspaceDesk.test.js).
 */

const { COLORS } = require('../../shared/workspaceNames');

const MAIN_ID = 'main';

// One hex per workspace color name (workspaceNames.COLORS, all 72). Mid
// lightness on purpose: the square sits on dark and light sidebars alike, and
// the CSS gives it a hairline ring so the palest ones (ivory, pearl, white)
// still read on a light theme. The square is identity, never status — status
// is always spelled out in words beside it.
const COLOR_HEX = Object.freeze({
  amber: '#f5b041', apricot: '#f8b88b', azure: '#4fa3ff', beige: '#d8c8a8',
  blue: '#5b8def', bronze: '#c08a4a', burgundy: '#b0506a', cerise: '#e0457b',
  charcoal: '#8a8f98', cobalt: '#4a78e0', copper: '#d0814a', coral: '#ff7f6e',
  crimson: '#e5484d', cyan: '#3fc8d8', denim: '#5a7fb8', emerald: '#2fbf87',
  fuchsia: '#d65ad0', garnet: '#b54a5a', gold: '#e7b93a', graphite: '#7d8590',
  green: '#4cc06b', indigo: '#6e6af0', ivory: '#e8e2cc', jade: '#3fb59a',
  khaki: '#c7b77a', lavender: '#b39ddb', lemon: '#e8d84a', lilac: '#c49be0',
  lime: '#a3e635', magenta: '#e04fb3', maroon: '#a8485a', mauve: '#c29bc0',
  mint: '#7fe0b4', mustard: '#d4b03a', navy: '#5470b8', ochre: '#cc8f30',
  olive: '#9aa94a', onyx: '#6f7480', orange: '#f5913e', orchid: '#d27fd6',
  peach: '#f7b38a', pearl: '#d9d6cf', periwinkle: '#8f9cf0', pink: '#f28fb8',
  plum: '#a86aa8', purple: '#9d6ce8', red: '#ef5b5b', rose: '#f47b94',
  ruby: '#d6455f', rust: '#c8643a', saffron: '#f2b13a', sage: '#9cb89a',
  salmon: '#f59a87', sand: '#d6c08f', sapphire: '#3f74d8', scarlet: '#f04a3a',
  sepia: '#a88a6a', sienna: '#c06a45', silver: '#b8bcc4', slate: '#7f8ea3',
  tan: '#cfa77a', tangerine: '#f78a3a', taupe: '#a89a8a', teal: '#2dd4bf',
  topaz: '#e8a94a', turquoise: '#40d0c8', ultramarine: '#5a6cf0', umber: '#9a6a4a',
  vermilion: '#f0603a', violet: '#a78bfa', white: '#e9e9e9', yellow: '#f2d23a'
});

// A renamed workspace whose name is not a color still gets a stable square:
// picked from these by a hash of the name, so it never changes between runs.
const FALLBACK = Object.freeze(['#5b8def', '#2fbf87', '#f5913e', '#a78bfa', '#2dd4bf', '#f47b94', '#e7b93a', '#8f9cf0']);

// The project's own checkout has no color of its own: it reads as neutral.
const NEUTRAL = '#8a8f98';

function hashOf(text) {
  let h = 0;
  for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h;
}

/**
 * The square's hex for a workspace name: its color (a `-2` / `-3` suffix,
 * which workspaceNames adds when every color is taken, is ignored), else a
 * stable pick from FALLBACK. Empty → neutral.
 */
function workspaceColor(name) {
  const raw = String(name || '').trim().toLowerCase();
  if (!raw) return NEUTRAL;
  const base = raw.replace(/-\d+$/, '');
  return COLOR_HEX[base] || FALLBACK[hashOf(raw) % FALLBACK.length];
}

function n(value) {
  return Number(value) || 0;
}

function isMain(ws) {
  return !!ws && (ws.id === MAIN_ID || ws.isMain === true);
}

function openPr(pr) {
  return !!pr && (pr.state === 'open' || pr.state === 'draft');
}

/**
 * Which status group a workspace belongs in. Agents waiting for approval
 * first — that is what the desk exists to surface — then working ones, then
 * a pull request ready to merge. An agent at its input box after a turn is not
 * "needs you": it finished, and nothing tells a question from a done turn
 * (Claude's report says "done" for both); a permission prompt or a question
 * menu is (`agent-approval`). An offline or missing workspace is idle:
 * nothing about it can be acted on from here until it comes back.
 */
function statusOf({ summary, pr, ws } = {}) {
  if (ws && (ws.offline || ws.missing)) return 'idle';
  const s = summary || {};
  if (n(s.approval) > 0) return 'needs';
  if (n(s.working) > 0) return 'working';
  if (openPr(pr) && pr.state === 'open' && pr.ready) return 'ready';
  return 'idle';
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The row's second line, before the ⎇ branch: what the workspace is doing.
 * Live agent states win (approval, then input, then working), then an open
 * pull request ("PR #241 · Queue: review and PR"), then the git state.
 * `tone` names the color the surface paints it in; the words carry the
 * meaning on their own. The project folder has no git row state, so outside
 * an agent state its line is empty and only the branch shows.
 */
function activityOf({ summary, pr, git, ws } = {}) {
  if (ws && ws.missing) return { text: 'Folder missing', tone: 'warn' };
  if (ws && ws.offline) return { text: 'Offline', tone: 'muted' };
  const s = summary || {};
  if (n(s.approval) > 0) return { text: 'Waiting for approval', tone: 'approval' };
  // The status vocabulary's own words (laneStatus.STATUS_LABELS): a finished
  // turn awaits the next prompt, it has not necessarily asked anything.
  if (n(s.input) > 0) return { text: 'Awaiting input', tone: 'input' };
  if (n(s.working) > 0) return { text: 'Working', tone: 'working' };
  if (openPr(pr)) {
    const title = String(pr.title || '').trim();
    const checks = pr.checks || {};
    const tone = pr.ready ? 'ready' : n(checks.failing) > 0 ? 'warn' : 'info';
    return { text: `PR #${n(pr.number)}${pr.state === 'draft' ? ' (draft)' : ''}${title ? ` · ${title}` : ''}`, tone };
  }
  if (!git) return { text: '', tone: 'muted' };
  if (git.merging) return { text: 'Update stopped on conflicts', tone: 'warn' };
  if (n(git.dirty) > 0) return { text: plural(n(git.dirty), 'change', 'changes'), tone: 'muted' };
  if (n(git.unpushed) > 0) return { text: `${plural(n(git.unpushed), 'commit', 'commits')} not pushed`, tone: 'muted' };
  return { text: 'No changes', tone: 'muted' };
}

const STATUS_GROUPS = Object.freeze([
  { key: 'needs', label: 'Needs you', tone: 'approval' },
  { key: 'working', label: 'Working', tone: 'working' },
  { key: 'ready', label: 'Ready to merge', tone: 'ready' },
  { key: 'idle', label: 'Idle', tone: 'muted' }
]);

function byDeskOrder(a, b) {
  if (isMain(a) !== isMain(b)) return isMain(a) ? -1 : 1;
  return String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' });
}

/**
 * Group the desk's rows. Each row carries `status` (statusOf) and `machine`
 * (`'local'` or a server key). `by: 'status'` gives Needs you / Working /
 * Ready to merge / Idle; `by: 'machine'` gives This Mac, then each server in
 * the order of `machines` (`[{ key, label, tone }]`, the saved-server list).
 * Empty groups are left out, except This Mac in machine mode: the project
 * folder always lives there. Inside a group the project folder comes first,
 * then names alphabetically.
 */
function groupRows(rows, { by = 'status', machines = [] } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (by === 'machine') {
    const known = [{ key: 'local', label: 'This Mac', tone: 'muted' }, ...machines.filter((m) => m && m.key && m.key !== 'local')];
    const groups = known.map((m) => ({ key: m.key, label: m.label || m.key, tone: m.tone || 'muted', rows: list.filter((r) => (r.machine || 'local') === m.key).sort(byDeskOrder) }));
    // A row whose server is no longer saved still shows, under its own key.
    const orphans = list.filter((r) => !known.some((m) => m.key === (r.machine || 'local')));
    for (const r of orphans) {
      let g = groups.find((x) => x.key === r.machine);
      if (!g) { g = { key: r.machine, label: r.machineLabel || r.machine, tone: 'muted', rows: [] }; groups.push(g); }
      g.rows.push(r);
    }
    return groups.filter((g) => g.key === 'local' || g.rows.length);
  }
  return STATUS_GROUPS
    .map((g) => ({ key: g.key, label: g.label, tone: g.tone, rows: list.filter((r) => (r.status || 'idle') === g.key).sort(byDeskOrder) }))
    .filter((g) => g.rows.length);
}

/**
 * The workspace's next step — the header's primary button. In order: bring
 * an offline server back; send the files git leaves out when a server
 * workspace lacks them; finish a stopped update; review uncommitted work;
 * then the pull request — create it, fix its checks, merge it or look at
 * it. The project folder has no PR flow (workspaces spec), and a workspace
 * with nothing to deliver gets null: the header then shows no primary.
 * Ids are the row menu's own (workspacePr.runAction), plus `send-files` and
 * `connect`.
 */
function nextAction({ ws, pr, git, missingFiles = 0 } = {}) {
  if (!ws || isMain(ws) || ws.missing) return null;
  if (ws.offline) return { id: 'connect', label: `Connect ${ws.host || 'the server'}` };
  const missing = n(missingFiles);
  if (ws.location === 'server' && missing > 0) return { id: 'send-files', label: `Send ${plural(missing, 'file', 'files')}` };
  const g = git || {};
  if (g.merging) return { id: 'update:resolve', label: 'Resolve conflicts' };
  if (openPr(pr)) {
    if (pr.ready) return { id: 'pr:merge', label: `Merge PR #${n(pr.number)}` };
    if (n((pr.checks || {}).failing) > 0) return { id: 'pr:fix', label: 'Fix failing checks' };
    return { id: 'pr:open', label: `Open PR #${n(pr.number)}` };
  }
  if (n(g.dirty) > 0) return { id: 'pr:review', label: 'Review changes' };
  if (pr && (pr.state === 'merged' || pr.state === 'closed')) return null;
  if (n(g.unpushed) > 0 || g.hasUpstream) return { id: 'pr:create', label: 'Create PR' };
  return null;
}

/**
 * What waits on the user across the project, for the sidebar's Needs you
 * row. `count` is what the badge shows: terminals at a permission prompt or a
 * question menu, and messages the Chief wants to send (approval cards).
 * `items` lists them. An agent idle at its input box after a turn is not
 * listed: it finished, and with readiness detected again (agent-ready-never-
 * quiet-terminal) every finished agent would otherwise read as waiting on the
 * user (the user's decision, 2026-12-09). `later` holds what can wait and
 * does not count: pull requests ready to merge and queue items finished and
 * waiting for review.
 *
 * @param {object} p
 * @param {Array<{id, name}>} p.workspaces   active records plus the main row
 * @param {Map<string, object>} p.summaries  rollup.summarize output
 * @param {number} p.chiefPending            what the Chiefs wait on you for, without answers to an agent's prompt: that agent is counted itself
 * @param {object} p.prs                     workspace id → PR (mapPrView)
 * @param {number} p.queueReview             queue items waiting for review
 */
function needsYou({ workspaces = [], summaries = null, chiefPending = 0, prs = {}, queueReview = 0 } = {}) {
  const urgent = [];
  let count = 0;
  const chief = n(chiefPending);
  if (chief > 0) {
    count += chief;
    urgent.push({ kind: 'chief', label: 'Chief', detail: `${plural(chief, 'decision waits', 'decisions wait')} for you` });
  }
  for (const ws of workspaces) {
    if (!ws || ws.offline || ws.missing) continue;
    const s = (summaries && typeof summaries.get === 'function' ? summaries.get(ws.id) : null) || {};
    const approval = n(s.approval);
    if (approval > 0) {
      count += approval;
      urgent.push({ kind: 'approval', workspaceId: ws.id, label: ws.name, detail: approval === 1 ? 'An agent waits for approval' : `${approval} agents wait for approval` });
    }
  }
  const later = [];
  for (const ws of workspaces) {
    const pr = ws && prs ? prs[ws.id] : null;
    if (pr && pr.state === 'open' && pr.ready && !ws.offline) {
      later.push({ kind: 'ready', workspaceId: ws.id, label: ws.name, detail: `PR #${n(pr.number)} is ready to merge` });
    }
  }
  const review = n(queueReview);
  if (review > 0) later.push({ kind: 'queue', label: 'Queue', detail: `${plural(review, 'item', 'items')} to review` });
  return { count, items: urgent, later };
}

module.exports = {
  MAIN_ID,
  COLOR_HEX,
  FALLBACK,
  NEUTRAL,
  STATUS_GROUPS,
  workspaceColor,
  statusOf,
  activityOf,
  groupRows,
  nextAction,
  needsYou
};
