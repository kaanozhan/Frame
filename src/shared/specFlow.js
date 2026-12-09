/**
 * specFlow — the rules behind a spec's flow mode (full-auto-spec-flow spec).
 *
 * A spec's `status.json` may carry `flow_mode`:
 *   - "step-by-step" — today's flow: the user drives plan, tasks and implement
 *     from the next-action button, one phase per click.
 *   - "full-auto"    — the rest of the spec runs start to finish in one new
 *     session launched with the autonomous permission flags (`spec.auto`).
 * Absent means step by step, exactly as before the key existed.
 *
 * Pure: no filesystem, no DOM, no IPC. Shared by the renderer (trigger, button,
 * locked bar) and main.
 */

const FLOW_STEP_BY_STEP = 'step-by-step';
const FLOW_FULL_AUTO = 'full-auto';
const FLOW_MODES = [FLOW_STEP_BY_STEP, FLOW_FULL_AUTO];

// Phases a full-auto run still has work in. `draft` has no spec.md yet and
// `done` has nothing left, so neither is ever resumed.
const RESUMABLE_PHASES = new Set(['specified', 'planned', 'tasks_generated', 'implementing']);

/**
 * The flow mode a status (or a SPEC_DATA list entry) declares, or null when it
 * declares none or an unknown value. Null means "behave as today".
 */
function normalizeFlowMode(status) {
  const mode = status && typeof status.flow_mode === 'string' ? status.flow_mode : null;
  return FLOW_MODES.includes(mode) ? mode : null;
}

// What Frame does about a spec's live switch to full auto.
const FULL_AUTO_START = 'start';
const FULL_AUTO_OFFER = 'offer';

/**
 * What Frame does when a spec switches to full auto while this window watches
 * (full-auto-start-for-outside-written-specs).
 *
 * Only a transition this window saw happen counts: the previous snapshot of
 * the spec did not say full auto, the new one does, and the spec is still at
 * `specified`. A spec that arrives already in full auto — a project opened or
 * switched to — has no previous snapshot and gets nothing.
 *
 * - `'start'` — the slug is bound to a lane in this window (the Spec Creator
 *   lane that just wrote it): start the run, as before.
 * - `'offer'` — not bound (a `/spec.new` typed elsewhere, a `git pull`,
 *   another window): show the Start / Not now notice. A file write alone must
 *   not launch an agent with elevated permissions — the click is the guard.
 * - `null` — no live transition, a run was already started for the slug this
 *   session, or its notice was already shown (once per spec per session).
 *
 * @param {object|null} prevEntry - the spec in the previous SPEC_DATA push (null when it was not in it)
 * @param {object|null} nextEntry - the spec in the current push
 * @param {{bound?: boolean, started?: boolean, offered?: boolean}} [seen]
 * @returns {'start'|'offer'|null}
 */
function fullAutoTransitionAction(prevEntry, nextEntry, { bound = false, started = false, offered = false } = {}) {
  if (started) return null;
  if (!prevEntry || !nextEntry) return null;
  if (normalizeFlowMode(prevEntry) === FLOW_FULL_AUTO) return null;
  if (normalizeFlowMode(nextEntry) !== FLOW_FULL_AUTO) return null;
  if (nextEntry.phase !== 'specified') return null;
  if (bound) return FULL_AUTO_START;
  return offered ? null : FULL_AUTO_OFFER;
}

/**
 * Whether Frame should start a full-auto run now: a live transition (see
 * fullAutoTransitionAction) on a slug bound to a lane in this window.
 *
 * @param {object|null} prevEntry - the spec in the previous SPEC_DATA push (null when it was not in it)
 * @param {object|null} nextEntry - the spec in the current push
 * @param {boolean} isBound - the slug is bound to a lane in this window
 */
function shouldStartFullAuto(prevEntry, nextEntry, isBound) {
  return fullAutoTransitionAction(prevEntry, nextEntry, { bound: !!isBound }) === FULL_AUTO_START;
}

/**
 * The next action for a full-auto spec with no live run, or null when the
 * spec is not in full auto, has nothing left, or a run is live (the bar shows
 * the locked state instead).
 *
 * The "…" signals the flow modal: resuming opens it with Full auto
 * preselected, so the same door also leads back to step by step.
 */
function fullAutoResumeAction(status, laneAlive) {
  if (normalizeFlowMode(status) !== FLOW_FULL_AUTO) return null;
  if (!status || !RESUMABLE_PHASES.has(status.phase)) return null;
  if (laneAlive) return null;
  return {
    command: 'spec.auto',
    label: 'Resume Full Auto…',
    hint: 'Frame continues this spec in full auto from where it stopped.'
  };
}

/**
 * Whether Start on the full-auto notice may launch the run now
 * (full-auto-start-for-outside-written-specs). The notice can sit on screen
 * while things change, so the click re-checks what the offer assumed:
 * the window is still on the project the notice was for (the launch reads the
 * current project), no run was started for the spec this session, and the
 * spec still has a full-auto run to resume with none live — the same rule
 * behind Resume Full Auto…, so the two surfaces never disagree.
 *
 * @param {object} args
 * @param {object|null} args.entry - the spec's latest SPEC_DATA entry
 * @param {boolean} args.sameProject - the window is on the notice's project
 * @param {boolean} args.started - a run was started for the slug this session
 * @param {boolean} args.laneAlive - a live full-auto lane holds the spec
 */
function canStartOfferedRun({ entry = null, sameProject = false, started = false, laneAlive = false } = {}) {
  if (!sameProject || started) return false;
  return !!fullAutoResumeAction(entry, laneAlive);
}

/**
 * The heading of the locked bar while a full-auto run is live.
 *
 * @param {string} phase - the spec's current phase
 * @param {{completed:number,total:number}|null} counts - the spec's task counts
 * @param {string|null} laneStatus - the lane's status; 'agent-input' means the
 *   agent finished its turn and is waiting at the prompt, which in a run that
 *   never checks in means it hit a stop condition and needs the user
 */
function fullAutoStageLabel(phase, counts, laneStatus) {
  if (laneStatus === 'agent-input') return 'Full auto · needs you';
  if (laneStatus === 'agent-approval') return 'Full auto · waiting for permission';
  switch (phase) {
    case 'specified':
      return 'Full auto · planning';
    case 'planned':
      return 'Full auto · tasks';
    case 'tasks_generated':
    case 'implementing':
      return counts && counts.total > 0
        ? `Full auto · implementing ${counts.completed}/${counts.total}`
        : 'Full auto · implementing';
    default:
      return 'Full auto';
  }
}

module.exports = {
  FLOW_STEP_BY_STEP,
  FLOW_FULL_AUTO,
  FLOW_MODES,
  FULL_AUTO_START,
  FULL_AUTO_OFFER,
  normalizeFlowMode,
  fullAutoTransitionAction,
  shouldStartFullAuto,
  fullAutoResumeAction,
  canStartOfferedRun,
  fullAutoStageLabel
};
