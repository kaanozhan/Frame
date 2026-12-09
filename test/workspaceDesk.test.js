/**
 * Desk rules — the agent desk's pure model (sidebar-redesign-agent-desk T01).
 *
 * Pinned: every workspace color name has a square and a numbered name keeps
 * its color; status groups rank waiting agents over working ones over a PR
 * ready to merge; the row's activity line puts live agent states before the
 * PR and the git state; grouping orders the groups, keeps the project folder
 * first and leaves empty groups out; the next step follows the delivery
 * order and never offers the project folder a PR action; Needs you counts
 * approvals, questions and Chief cards, and lists ready PRs and queue reviews
 * without counting them.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { COLORS } = require('../src/shared/workspaceNames');
const {
  COLOR_HEX, FALLBACK, NEUTRAL, workspaceColor, statusOf, activityOf, groupRows, nextAction, needsYou
} = require('../src/renderer/workspaces/deskModel');

const busy = (o = {}) => ({ terminals: 1, approval: 0, input: 0, working: 0, dot: 'idle', ...o });
const pr = (o = {}) => ({ number: 241, title: 'Queue: review and PR', state: 'open', ready: false, checks: { passing: 0, failing: 0, pending: 0 }, ...o });

// ─── workspaceColor ───────────────────────────────────────

test('every workspace color name has its own square', () => {
  for (const name of COLORS) {
    assert.match(COLOR_HEX[name] || '', /^#[0-9a-f]{6}$/, name);
    assert.equal(workspaceColor(name), COLOR_HEX[name]);
  }
});

test('a numbered or capitalised color name keeps its color', () => {
  assert.equal(workspaceColor('teal-2'), COLOR_HEX.teal);
  assert.equal(workspaceColor('Violet'), COLOR_HEX.violet);
});

test('a non-color name gets a stable pick from the fallback palette', () => {
  const a = workspaceColor('checkout-fix');
  assert.ok(FALLBACK.includes(a));
  assert.equal(workspaceColor('checkout-fix'), a, 'stable across calls');
  assert.equal(workspaceColor(''), NEUTRAL);
  assert.equal(workspaceColor(null), NEUTRAL);
});

// ─── statusOf ─────────────────────────────────────────────

test('agents waiting for approval outrank working ones, which outrank a ready PR', () => {
  assert.equal(statusOf({ summary: busy({ approval: 1, working: 2 }), pr: pr({ ready: true }) }), 'needs');
  // A finished turn idling at the input box is not "needs you" (2026-12-09).
  assert.equal(statusOf({ summary: busy({ input: 1 }) }), 'idle');
  assert.equal(statusOf({ summary: busy({ input: 1, working: 1 }) }), 'working');
  assert.equal(statusOf({ summary: busy({ input: 1 }), pr: pr({ ready: true }) }), 'ready');
  assert.equal(statusOf({ summary: busy({ working: 1 }), pr: pr({ ready: true }) }), 'working');
  assert.equal(statusOf({ summary: busy(), pr: pr({ ready: true }) }), 'ready');
  assert.equal(statusOf({ summary: busy(), pr: pr({ ready: false }) }), 'idle');
  assert.equal(statusOf({ pr: pr({ state: 'draft', ready: true }) }), 'idle', 'a draft is never ready');
  assert.equal(statusOf({}), 'idle');
});

test('an offline or missing workspace is idle whatever its last state', () => {
  assert.equal(statusOf({ summary: busy({ approval: 1 }), ws: { offline: true } }), 'idle');
  assert.equal(statusOf({ summary: busy({ working: 1 }), ws: { missing: true } }), 'idle');
});

// ─── activityOf ───────────────────────────────────────────

test('live agent states come before the PR and the git state', () => {
  assert.deepEqual(activityOf({ summary: busy({ approval: 1 }), pr: pr() }), { text: 'Waiting for approval', tone: 'approval' });
  assert.deepEqual(activityOf({ summary: busy({ input: 1 }) }), { text: 'Awaiting input', tone: 'input' });
  assert.deepEqual(activityOf({ summary: busy({ working: 1 }), pr: pr() }), { text: 'Working', tone: 'working' });
});

test('an open PR shows its number and title', () => {
  assert.deepEqual(activityOf({ pr: pr() }), { text: 'PR #241 · Queue: review and PR', tone: 'info' });
  assert.equal(activityOf({ pr: pr({ ready: true }) }).tone, 'ready');
  assert.equal(activityOf({ pr: pr({ checks: { failing: 2 } }) }).tone, 'warn');
  assert.equal(activityOf({ pr: pr({ state: 'draft', title: '' }) }).text, 'PR #241 (draft)');
  assert.equal(activityOf({ pr: pr({ state: 'merged' }), git: { dirty: 0, unpushed: 0 } }).text, 'No changes', 'a merged PR is history');
});

test('the git state reads as changes, unpushed commits or nothing', () => {
  assert.equal(activityOf({ git: { dirty: 1 } }).text, '1 change');
  assert.equal(activityOf({ git: { dirty: 12, unpushed: 2 } }).text, '12 changes');
  assert.equal(activityOf({ git: { dirty: 0, unpushed: 2 } }).text, '2 commits not pushed');
  assert.equal(activityOf({ git: { dirty: 0, unpushed: 0 } }).text, 'No changes');
  assert.equal(activityOf({ git: { merging: true, dirty: 3 } }).text, 'Update stopped on conflicts');
  assert.equal(activityOf({}).text, '', 'the project folder has no git row state');
});

test('a missing folder and an offline server say so', () => {
  assert.deepEqual(activityOf({ ws: { missing: true }, summary: busy({ working: 1 }) }), { text: 'Folder missing', tone: 'warn' });
  assert.deepEqual(activityOf({ ws: { offline: true } }), { text: 'Offline', tone: 'muted' });
});

// ─── groupRows ────────────────────────────────────────────

const rows = [
  { id: 'rose', name: 'rose', status: 'idle', machine: 'srv1' },
  { id: 'teal', name: 'teal', status: 'needs', machine: 'srv1' },
  { id: 'violet', name: 'violet', status: 'working', machine: 'local' },
  { id: 'main', name: 'Project folder', status: 'idle', machine: 'local' },
  { id: 'amber', name: 'amber', status: 'ready', machine: 'local' },
  { id: 'lime', name: 'lime', status: 'idle', machine: 'srv2' }
];

test('status groups come in desk order, project folder first, then names', () => {
  const groups = groupRows(rows, { by: 'status' });
  assert.deepEqual(groups.map((g) => g.label), ['Needs you', 'Working', 'Ready to merge', 'Idle']);
  assert.deepEqual(groups[3].rows.map((r) => r.id), ['main', 'lime', 'rose']);
});

test('empty status groups are left out', () => {
  const groups = groupRows([{ id: 'main', name: 'Project folder', status: 'idle', machine: 'local' }]);
  assert.deepEqual(groups.map((g) => g.key), ['idle']);
});

test('machine groups put this Mac first, then servers in saved order', () => {
  const groups = groupRows(rows, { by: 'machine', machines: [{ key: 'srv2', label: 'gpu-box' }, { key: 'srv1', label: 'devbox-1' }] });
  assert.deepEqual(groups.map((g) => g.label), ['This Mac', 'gpu-box', 'devbox-1']);
  assert.deepEqual(groups[0].rows.map((r) => r.id), ['main', 'amber', 'violet']);
});

test('a server with no rows is left out, this Mac never is; an unsaved server still shows', () => {
  const groups = groupRows([{ id: 'x', name: 'x', status: 'idle', machine: 'gone', machineLabel: 'old-box' }], { by: 'machine', machines: [{ key: 'srv1', label: 'devbox-1' }] });
  assert.deepEqual(groups.map((g) => g.label), ['This Mac', 'old-box']);
});

// ─── nextAction ───────────────────────────────────────────

const ws = (o = {}) => ({ id: 'teal', name: 'teal', location: 'local', ...o });

test('the project folder never gets a PR action', () => {
  assert.equal(nextAction({ ws: { id: 'main' }, git: { dirty: 4 } }), null);
});

test('an offline server comes first, then files the server lacks', () => {
  assert.deepEqual(nextAction({ ws: ws({ location: 'server', offline: true, host: 'gpu-box' }) }), { id: 'connect', label: 'Connect gpu-box' });
  assert.deepEqual(nextAction({ ws: ws({ location: 'server' }), git: { dirty: 3 }, missingFiles: 2 }), { id: 'send-files', label: 'Send 2 files' });
  assert.equal(nextAction({ ws: ws({ location: 'local' }), git: { dirty: 3 }, missingFiles: 2 }).id, 'pr:review', 'only server workspaces send files');
});

test('then the delivery order: conflicts, review, create, and the PR itself', () => {
  assert.equal(nextAction({ ws: ws(), git: { merging: true } }).id, 'update:resolve');
  assert.equal(nextAction({ ws: ws(), git: { dirty: 12, unpushed: 2 } }).id, 'pr:review');
  assert.equal(nextAction({ ws: ws(), git: { dirty: 0, unpushed: 2 } }).id, 'pr:create');
  assert.equal(nextAction({ ws: ws(), git: { dirty: 0, unpushed: 0, hasUpstream: true } }).id, 'pr:create', 'pushed but no PR');
  assert.deepEqual(nextAction({ ws: ws(), pr: pr({ ready: true }) }), { id: 'pr:merge', label: 'Merge PR #241' });
  assert.equal(nextAction({ ws: ws(), pr: pr({ checks: { failing: 1 } }) }).id, 'pr:fix');
  assert.deepEqual(nextAction({ ws: ws(), pr: pr() }), { id: 'pr:open', label: 'Open PR #241' });
});

test('nothing to deliver gives no primary', () => {
  assert.equal(nextAction({ ws: ws(), git: { dirty: 0, unpushed: 0 } }), null);
  assert.equal(nextAction({ ws: ws(), pr: pr({ state: 'merged' }), git: { dirty: 0, hasUpstream: true } }), null);
  assert.equal(nextAction({ ws: ws({ missing: true }), git: { dirty: 1 } }), null);
  assert.equal(nextAction({}), null);
});

// ─── needsYou ─────────────────────────────────────────────

test('Needs you counts approvals and Chief cards — not agents idle at their input box', () => {
  const summaries = new Map([
    ['teal', busy({ input: 1 })],
    ['violet', busy({ approval: 2, working: 1 })],
    ['main', busy({ working: 1 })]
  ]);
  const out = needsYou({
    workspaces: [{ id: 'main', name: 'Project folder' }, { id: 'teal', name: 'teal' }, { id: 'violet', name: 'violet' }],
    summaries,
    chiefPending: 1
  });
  assert.equal(out.count, 3);
  assert.deepEqual(out.items.map((i) => i.kind), ['chief', 'approval']);
  assert.equal(out.items[1].workspaceId, 'violet');
  assert.equal(out.items[1].detail, '2 agents wait for approval');
  assert.ok(!out.items.some((i) => i.workspaceId === 'teal'), 'teal only has a finished agent');
});

test('ready PRs and queue reviews are listed but not counted', () => {
  const out = needsYou({
    workspaces: [{ id: 'amber', name: 'amber' }, { id: 'lime', name: 'lime', offline: true }],
    prs: { amber: pr({ ready: true }), lime: pr({ ready: true }) },
    queueReview: 2
  });
  assert.equal(out.count, 0);
  assert.deepEqual(out.items, []);
  assert.deepEqual(out.later.map((i) => i.kind), ['ready', 'queue']);
  assert.equal(out.later[0].detail, 'PR #241 is ready to merge');
  assert.equal(out.later[1].detail, '2 items to review');
});

test('offline and missing workspaces are not counted', () => {
  const out = needsYou({
    workspaces: [{ id: 'teal', name: 'teal', offline: true }, { id: 'rose', name: 'rose', missing: true }],
    summaries: new Map([['teal', busy({ approval: 1 })], ['rose', busy({ input: 1 })]])
  });
  assert.equal(out.count, 0);
});
