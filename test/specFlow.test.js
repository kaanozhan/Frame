/**
 * specFlow — the flow-mode rules (full-auto-spec-flow spec, T01).
 * Pinned: unknown or missing flow_mode behaves as today, a run starts only on
 * a live transition of a bound spec at `specified`, resume is offered only
 * with no live run and work left, and the locked bar names the stage.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const F = require('../src/shared/specFlow');

test('normalizeFlowMode accepts the two modes and nothing else', () => {
  assert.equal(F.normalizeFlowMode({ flow_mode: 'full-auto' }), 'full-auto');
  assert.equal(F.normalizeFlowMode({ flow_mode: 'step-by-step' }), 'step-by-step');
  assert.equal(F.normalizeFlowMode({ flow_mode: 'autonomous' }), null);
  assert.equal(F.normalizeFlowMode({}), null);
  assert.equal(F.normalizeFlowMode(null), null);
});

test('shouldStartFullAuto fires only on a live transition of a bound spec at specified', () => {
  const before = { slug: 'a', phase: 'specified' };
  const after = { slug: 'a', phase: 'specified', flow_mode: 'full-auto' };
  assert.equal(F.shouldStartFullAuto(before, after, true), true);
  assert.equal(F.shouldStartFullAuto({ ...before, flow_mode: 'step-by-step' }, after, true), true);
});

test('shouldStartFullAuto never fires for an unbound slug, a first sight, or a spec already in full auto', () => {
  const before = { slug: 'a', phase: 'specified' };
  const after = { slug: 'a', phase: 'specified', flow_mode: 'full-auto' };
  assert.equal(F.shouldStartFullAuto(before, after, false), false, 'not bound in this window');
  assert.equal(F.shouldStartFullAuto(null, after, true), false, 'first sight (project opened, pull)');
  assert.equal(F.shouldStartFullAuto(after, after, true), false, 'already full auto before');
  assert.equal(F.shouldStartFullAuto(before, { ...after, phase: 'planned' }, true), false, 'past specified');
  assert.equal(F.shouldStartFullAuto(before, { ...before, flow_mode: 'step-by-step' }, true), false);
});

test('fullAutoTransitionAction starts a bound spec and offers an unbound one (full-auto-start-for-outside-written-specs)', () => {
  const before = { slug: 'a', phase: 'specified' };
  const after = { slug: 'a', phase: 'specified', flow_mode: 'full-auto' };
  assert.equal(F.fullAutoTransitionAction(before, after, { bound: true }), F.FULL_AUTO_START);
  assert.equal(F.fullAutoTransitionAction(before, after, { bound: false }), F.FULL_AUTO_OFFER);
  assert.equal(F.fullAutoTransitionAction(before, after), F.FULL_AUTO_OFFER, 'unbound by default');
  assert.equal(F.fullAutoTransitionAction({ ...before, flow_mode: 'step-by-step' }, after, {}), F.FULL_AUTO_OFFER);
});

test('fullAutoTransitionAction offers once per session and never after a start', () => {
  const before = { slug: 'a', phase: 'specified' };
  const after = { slug: 'a', phase: 'specified', flow_mode: 'full-auto' };
  assert.equal(F.fullAutoTransitionAction(before, after, { offered: true }), null, 'notice already shown');
  assert.equal(F.fullAutoTransitionAction(before, after, { started: true }), null, 'unbound, run already started');
  assert.equal(F.fullAutoTransitionAction(before, after, { bound: true, started: true }), null, 'bound, run already started');
  assert.equal(F.fullAutoTransitionAction(before, after, { bound: true, offered: true }), F.FULL_AUTO_START,
    'an earlier notice does not stop a bound start');
});

test('fullAutoTransitionAction does nothing without a live transition at specified', () => {
  const before = { slug: 'a', phase: 'specified' };
  const after = { slug: 'a', phase: 'specified', flow_mode: 'full-auto' };
  for (const bound of [true, false]) {
    assert.equal(F.fullAutoTransitionAction(null, after, { bound }), null, 'first sight (project opened or switched)');
    assert.equal(F.fullAutoTransitionAction(before, null, { bound }), null, 'spec gone');
    assert.equal(F.fullAutoTransitionAction(after, after, { bound }), null, 'already full auto before');
    assert.equal(F.fullAutoTransitionAction(before, { ...after, phase: 'planned' }, { bound }), null, 'past specified');
    assert.equal(F.fullAutoTransitionAction(before, { ...before, flow_mode: 'step-by-step' }, { bound }), null, 'step by step');
    assert.equal(F.fullAutoTransitionAction(before, before, { bound }), null, 'no flow_mode');
  }
});

test('fullAutoResumeAction offers spec.auto only for a full-auto spec with work left and no live run', () => {
  for (const phase of ['specified', 'planned', 'tasks_generated', 'implementing']) {
    const action = F.fullAutoResumeAction({ phase, flow_mode: 'full-auto' }, false);
    assert.equal(action && action.command, 'spec.auto', phase);
    assert.equal(action.label, 'Resume Full Auto…');
  }
  assert.equal(F.fullAutoResumeAction({ phase: 'done', flow_mode: 'full-auto' }, false), null);
  assert.equal(F.fullAutoResumeAction({ phase: 'draft', flow_mode: 'full-auto' }, false), null);
  assert.equal(F.fullAutoResumeAction({ phase: 'planned', flow_mode: 'full-auto' }, true), null, 'live run');
  assert.equal(F.fullAutoResumeAction({ phase: 'planned', flow_mode: 'step-by-step' }, false), null);
  assert.equal(F.fullAutoResumeAction({ phase: 'planned' }, false), null, 'no flow_mode behaves as today');
});

test('canStartOfferedRun lets Start launch only what Resume Full Auto… would', () => {
  const entry = { slug: 'a', phase: 'specified', flow_mode: 'full-auto' };
  const ok = { entry, sameProject: true, started: false, laneAlive: false };
  assert.equal(F.canStartOfferedRun(ok), true);
  for (const phase of ['planned', 'tasks_generated', 'implementing']) {
    assert.equal(F.canStartOfferedRun({ ...ok, entry: { ...entry, phase } }), true, `moved on to ${phase}: resumes from there`);
  }
});

test('canStartOfferedRun refuses a switched project, a started or live run, and a spec no longer waiting', () => {
  const entry = { slug: 'a', phase: 'specified', flow_mode: 'full-auto' };
  const ok = { entry, sameProject: true, started: false, laneAlive: false };
  assert.equal(F.canStartOfferedRun({ ...ok, sameProject: false }), false, 'window switched project');
  assert.equal(F.canStartOfferedRun({ ...ok, started: true }), false, 'run already started this session');
  assert.equal(F.canStartOfferedRun({ ...ok, laneAlive: true }), false, 'a full-auto lane is live');
  assert.equal(F.canStartOfferedRun({ ...ok, entry: { ...entry, flow_mode: 'step-by-step' } }), false, 'switched back to step by step');
  assert.equal(F.canStartOfferedRun({ ...ok, entry: { ...entry, phase: 'done' } }), false, 'nothing left');
  assert.equal(F.canStartOfferedRun({ ...ok, entry: null }), false, 'spec gone');
  assert.equal(F.canStartOfferedRun(), false, 'no arguments');
});

test('fullAutoStageLabel names the stage and a waiting agent', () => {
  assert.equal(F.fullAutoStageLabel('specified', null, 'agent-working'), 'Full auto · planning');
  assert.equal(F.fullAutoStageLabel('planned', null, 'agent-working'), 'Full auto · tasks');
  assert.equal(F.fullAutoStageLabel('implementing', { completed: 3, total: 7 }, 'agent-working'), 'Full auto · implementing 3/7');
  assert.equal(F.fullAutoStageLabel('tasks_generated', { completed: 0, total: 0 }, 'agent-working'), 'Full auto · implementing');
  assert.equal(F.fullAutoStageLabel('implementing', { completed: 3, total: 7 }, 'agent-input'), 'Full auto · needs you');
  assert.equal(F.fullAutoStageLabel('planned', null, 'agent-approval'), 'Full auto · waiting for permission');
});
