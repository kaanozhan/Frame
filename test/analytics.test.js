/**
 * Analytics policy tests — fail-closed opt-out decision.
 * Runs with Node's built-in runner: `npm test` (node --test test/).
 *
 * Targets the pure policy module (src/main/analyticsEvents.js); the Electron
 * side of analytics.js is a thin wrapper over it.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { EVENTS, normalizeTool, validateEvent, effectiveEnabled, resolveInstallId, createActiveTimer, planLegacyMigration, LEGACY_SETTING_KEYS, sanitizeException, NOTICE_VERSION, shouldShowNotice, createRateLimiter, DEFAULT_RATE_LIMIT } = require('../src/main/analyticsEvents');

// ─── effectiveEnabled — the re-opt-in regression ──────────

test('never-set value on a healthy load defaults ON (opt-out semantics)', () => {
  assert.equal(effectiveEnabled({ value: null, loadFailed: false }), true);
});

test('explicit opt-out on a healthy load stays off', () => {
  assert.equal(effectiveEnabled({ value: false, loadFailed: false }), false);
});

test('explicit opt-in on a healthy load stays on', () => {
  assert.equal(effectiveEnabled({ value: true, loadFailed: false }), true);
});

test('failed settings load fails CLOSED regardless of the cached value', () => {
  // The re-opt-in bug: an unrecoverable user-settings.json used to reset the
  // cache to {} so `null !== false` re-enabled analytics for opted-out users.
  assert.equal(effectiveEnabled({ value: null, loadFailed: true }), false);
  assert.equal(effectiveEnabled({ value: true, loadFailed: true }), false);
  assert.equal(effectiveEnabled({ value: false, loadFailed: true }), false);
});

// ─── resolveInstallId — one stable id, and no id at all ───

const UUID_A = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const mintB = () => '9f8e7d6c-5b4a-4938-8271-615243342516';

test('no stored id mints one and asks for it to be written', () => {
  const r = resolveInstallId({ stored: null, enabled: true }, mintB);
  assert.equal(r.id, mintB());
  assert.equal(r.write, 'set');
});

test('a stored id is reused and needs no write', () => {
  const r = resolveInstallId({ stored: UUID_A, enabled: true }, mintB);
  assert.equal(r.id, UUID_A);
  assert.equal(r.write, null);
});

test('a malformed stored id is replaced rather than sent', () => {
  for (const bad of ['', 'not-a-uuid', 42, {}, 'hostname-of-this-mac']) {
    const r = resolveInstallId({ stored: bad, enabled: true }, mintB);
    assert.equal(r.id, mintB(), `${JSON.stringify(bad)} should be replaced`);
    assert.equal(r.write, 'set');
  }
});

test('analytics off yields no id and asks for the stored one to be deleted', () => {
  const r = resolveInstallId({ stored: UUID_A, enabled: false }, mintB);
  assert.equal(r.id, null);
  assert.equal(r.write, 'delete');
});

test('analytics off with nothing stored writes nothing', () => {
  const r = resolveInstallId({ stored: null, enabled: false }, mintB);
  assert.equal(r.id, null);
  assert.equal(r.write, null);
});

test('a minted id is a random UUID, not derived from the machine', () => {
  const a = resolveInstallId({ stored: null, enabled: true });
  const b = resolveInstallId({ stored: null, enabled: true });
  assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a.id, b.id);
});

// ─── opt-out leaves no identifier behind ──────────────────
//
// The composition is the point: whatever decides analytics is off — an
// explicit opt-out or a settings file that could not be read — must also
// leave no install id on disk. Testing the two functions separately would
// miss a wiring that consulted the wrong one.

const idFor = (state) =>
  resolveInstallId({ stored: state.stored, enabled: effectiveEnabled(state) }, mintB);

test('an explicit opt-out yields no id and deletes the stored one', () => {
  const r = idFor({ value: false, loadFailed: false, stored: UUID_A });
  assert.equal(r.id, null);
  assert.equal(r.write, 'delete');
});

test('an unreadable settings file yields no id, whatever was cached', () => {
  for (const value of [null, true, false]) {
    const r = idFor({ value, loadFailed: true, stored: UUID_A });
    assert.equal(r.id, null, `loadFailed with cached ${value} must send nothing`);
    assert.equal(r.write, 'delete');
  }
});

test('turning analytics back on mints a new id, not the old one', () => {
  const off = idFor({ value: false, loadFailed: false, stored: UUID_A });
  assert.equal(off.write, 'delete');
  // The delete has landed, so the re-enable sees nothing stored.
  const on = idFor({ value: true, loadFailed: false, stored: null });
  assert.equal(on.write, 'set');
  assert.notEqual(on.id, UUID_A);
});

test('a healthy default-on install keeps its id across launches', () => {
  const first = idFor({ value: null, loadFailed: false, stored: null });
  assert.equal(first.write, 'set');
  const second = idFor({ value: null, loadFailed: false, stored: first.id });
  assert.equal(second.id, first.id);
  assert.equal(second.write, null);
});

// ─── sanitizeException — the opt-in channel's safety ──────

test('an absolute POSIX path in a message is reduced to its basename', () => {
  const r = sanitizeException(
    new Error("ENOENT: no such file or directory, open '/Users/someone/their-startup/src/billing.js'")
  );
  assert.equal(r.message, "ENOENT: no such file or directory, open 'billing.js'");
  assert.ok(!r.message.includes('someone'));
  assert.ok(!r.message.includes('their-startup'));
});

test('a Windows path is reduced the same way', () => {
  const r = sanitizeException({ message: String.raw`open 'C:\Users\someone\their-startup\billing.js'` });
  assert.equal(r.message, "open 'billing.js'");
});

test('stack frames keep the file and line, lose the tree above it', () => {
  const stack = [
    'Error: boom',
    '    at thing (/Users/someone/their-startup/src/thing.js:10:5)',
    '    at run (/Applications/Frame.app/Contents/Resources/app/src/main/index.js:42:1)'
  ].join('\n');
  const r = sanitizeException({ message: 'boom', stack });
  assert.ok(r.stack.includes('at thing (thing.js:10:5)'));
  assert.ok(r.stack.includes('at run (index.js:42:1)'));
  assert.ok(!r.stack.includes('their-startup'));
});

test('a URL survives — it is not somebody\'s filesystem', () => {
  const r = sanitizeException({ message: 'POST https://eu.i.posthog.com/batch failed with 503' });
  assert.equal(r.message, 'POST https://eu.i.posthog.com/batch failed with 503');
});

test('secret shapes are redacted before anything else happens', () => {
  const r = sanitizeException({ message: 'auth failed token=abcdef123456 using sk-ant-abcdefghijklmno' });
  assert.ok(!r.message.includes('abcdef123456'));
  assert.ok(!r.message.includes('sk-ant-abcdefghijklmno'));
  assert.ok(r.message.includes('[REDACTED]'));
});

test('sanitizeException never throws and never returns undefined fields', () => {
  for (const input of [undefined, null, {}, { message: 42 }, new Error()]) {
    const r = sanitizeException(input);
    assert.equal(typeof r.name, 'string');
    assert.equal(typeof r.message, 'string');
    assert.equal(typeof r.stack, 'string');
  }
});

// ─── shouldShowNotice — a disclosure that can change ──────

test('a fresh install sees the notice', () => {
  assert.equal(shouldShowNotice({ storedVersion: undefined, legacyShown: undefined }), true);
});

test('a client that only stored the old boolean sees the new notice once', () => {
  // It read *a* disclosure — the one without an install id — so it counts as
  // version 1 and the current version is still ahead of it.
  assert.equal(shouldShowNotice({ storedVersion: undefined, legacyShown: true }), true);
  assert.equal(shouldShowNotice({ storedVersion: undefined, legacyShown: true, currentVersion: 1 }), false);
});

test('a client that has seen the current version is left alone', () => {
  assert.equal(shouldShowNotice({ storedVersion: NOTICE_VERSION }), false);
});

test('a stored version ahead of the current one does not re-show', () => {
  assert.equal(shouldShowNotice({ storedVersion: NOTICE_VERSION + 1 }), false);
});

test('a garbage stored version is treated as never seen', () => {
  for (const junk of ['2', null, {}, NaN, 1.5]) {
    assert.equal(shouldShowNotice({ storedVersion: junk }), true, `${String(junk)} should re-show`);
  }
});

// ─── planLegacyMigration — the rename must not lose a choice ──

test('an explicit opt-out survives the telemetry→analytics rename', () => {
  // The whole point: read as "never set", false would default back ON.
  const writes = planLegacyMigration({ telemetryEnabled: false });
  assert.deepEqual(writes, [{ key: 'analyticsEnabled', value: false }]);
});

test('the install id carries over, so one user does not become two', () => {
  const writes = planLegacyMigration({ telemetryInstallId: UUID_A });
  assert.deepEqual(writes, [{ key: 'analyticsInstallId', value: UUID_A }]);
});

test('a seen notice version carries over, so nobody is interrupted twice', () => {
  const writes = planLegacyMigration({ telemetryNoticeVersion: 2 });
  assert.deepEqual(writes, [{ key: 'analyticsNoticeVersion', value: 2 }]);
});

test('a value already set under the new name is never overwritten', () => {
  const writes = planLegacyMigration({ analyticsEnabled: true, telemetryEnabled: false });
  assert.deepEqual(writes, []);
});

test('a fresh install has nothing to migrate', () => {
  assert.deepEqual(planLegacyMigration({}), []);
  assert.deepEqual(planLegacyMigration(undefined), []);
});

test('every legacy key maps to a distinct current key', () => {
  const current = Object.keys(LEGACY_SETTING_KEYS);
  const legacy = Object.values(LEGACY_SETTING_KEYS);
  assert.equal(new Set(current).size, current.length);
  assert.equal(new Set(legacy).size, legacy.length);
  for (const k of legacy) assert.ok(k.startsWith('telemetry'), `${k} should be an old-name key`);
  for (const k of current) assert.ok(k.startsWith('analytics'), `${k} should be a new-name key`);
});

// ─── The registry is enum-only ────────────────────────────

test('every registry prop is a fixed enum or a declared number — never free-form', () => {
  for (const [event, schema] of Object.entries(EVENTS)) {
    for (const [prop, spec] of Object.entries(schema)) {
      if (Array.isArray(spec)) {
        assert.ok(spec.length > 0, `${event}.${prop} enum must not be empty`);
        for (const v of spec) {
          assert.equal(typeof v, 'string', `${event}.${prop} values must be strings`);
        }
        continue;
      }
      // The only other shape allowed. A number cannot carry a path, a
      // project name or a prompt, which is what the enum rule protected.
      assert.equal(typeof spec, 'object', `${event}.${prop} must be an enum array or a numeric spec`);
      assert.equal(spec.type, 'number', `${event}.${prop} numeric spec needs type:'number'`);
      assert.equal(typeof spec.max, 'number', `${event}.${prop} numeric spec needs a max`);
    }
  }
});

test('analytics_disabled is registered and carries nothing but its name', () => {
  assert.deepEqual(EVENTS.analytics_disabled, {});
  assert.deepEqual(validateEvent('analytics_disabled', { setting: 'analytics', id: 'x' }), {});
});

test('a numeric prop takes a number in range and refuses everything else', () => {
  assert.deepEqual(validateEvent('app_session_ended', { active_seconds: 1830.7 }), { active_seconds: 1831 });
  assert.deepEqual(validateEvent('app_session_ended', { active_seconds: 0 }), { active_seconds: 0 });
  for (const junk of ['/Users/someone/project/a.js', '600', NaN, Infinity, -1, 86401, null, {}, true]) {
    assert.deepEqual(
      validateEvent('app_session_ended', { active_seconds: junk }),
      {},
      `${String(junk)} must be dropped`
    );
  }
});

test('createActiveTimer counts ticks, not elapsed clock time', () => {
  // The distinction is the point: the caller's interval is paused while the
  // app is hidden, so only fired ticks may become active seconds.
  const t = createActiveTimer({ tickMs: 30000 });
  assert.equal(t.seconds(), 0);
  t.tick(); t.tick();
  assert.equal(t.seconds(), 60);
});

test('an active timer that never ticks reports zero, not null', () => {
  const t = createActiveTimer();
  assert.equal(t.seconds(), 0);
  assert.deepEqual(validateEvent('app_session_ended', { active_seconds: t.seconds() }), { active_seconds: 0 });
});

// ─── validateEvent ────────────────────────────────────────

test('unregistered event returns null', () => {
  assert.equal(validateEvent('made_up_event', {}), null);
});

test('registered event with no props passes with empty props', () => {
  assert.deepEqual(validateEvent('spec_created', undefined), {});
});

test('unknown props are stripped', () => {
  assert.deepEqual(
    validateEvent('spec_phase_advanced', { phase: 'planned', projectPath: '/Users/x/secret' }),
    { phase: 'planned' }
  );
});

test('out-of-enum values are stripped', () => {
  assert.deepEqual(validateEvent('spec_phase_advanced', { phase: 'not-a-phase' }), {});
  assert.deepEqual(validateEvent('error_occurred', { category: 'stack: at foo()' }), {});
});

// ─── spec_created origin (new-spec-agent-handoff T07) ─────
//
// The property is the difference between "specs are being created" and "the
// New Spec launcher is being used". It degrades in one direction only: a
// failed attribution must land on today's bare event, never on a wrong value.

test('every spec_created origin the code can send is accepted', () => {
  for (const origin of ['button', 'agent', 'conductor']) {
    assert.deepEqual(validateEvent('spec_created', { origin }), { origin });
  }
});

test('an unknown origin is dropped, leaving the bare event', () => {
  assert.deepEqual(validateEvent('spec_created', { origin: 'modal' }), {});
  assert.deepEqual(validateEvent('spec_created', { origin: '/Users/x/specs/secret' }), {});
});

test('an absent origin is still a valid spec_created', () => {
  assert.deepEqual(validateEvent('spec_created', {}), {});
  assert.deepEqual(validateEvent('spec_created', undefined), {});
  assert.deepEqual(validateEvent('spec_created', { origin: undefined }), {});
});

test('the origin enum matches PRIVACY.md', () => {
  const fs = require('fs');
  const path = require('path');
  const row = fs.readFileSync(path.join(__dirname, '..', 'PRIVACY.md'), 'utf8')
    .split('\n')
    .find((line) => line.startsWith('| `spec_created`'));
  assert.ok(row, 'PRIVACY.md must carry a spec_created row');
  for (const origin of EVENTS.spec_created.origin) {
    assert.ok(row.includes(`\`${origin}\``), `PRIVACY.md must document origin ${origin}`);
  }
});

// ─── The Chief, servers and workspaces ────────────────────

const CHIEF_SERVER_WORKSPACE_EVENTS = {
  chief_started: { machine: ['local', 'server'], mode: ['user-guided', 'full-auto'] },
  chief_work_started: { how: ['delegate', 'task', 'spec'] },
  chief_approval_decided: { decision: ['approved', 'rejected', 'edited'] },
  server_connected: {},
  server_installed: { action: ['install', 'update', 'rollback'] },
  workspace_created: { location: ['local', 'server'], origin: ['new_branch', 'existing_branch', 'spec', 'chief', 'cloud'] }
};

test('the Chief, server and workspace events accept exactly their registered values', () => {
  for (const [event, schema] of Object.entries(CHIEF_SERVER_WORKSPACE_EVENTS)) {
    assert.deepEqual(EVENTS[event], schema, event);
    assert.deepEqual(validateEvent(event, {}), {}, `${event} without properties`);
    for (const [prop, values] of Object.entries(schema)) {
      for (const v of values) assert.deepEqual(validateEvent(event, { [prop]: v }), { [prop]: v });
      for (const bad of ['/Users/someone/project', 'box.example.com', '', null, 3, ['local']]) {
        assert.deepEqual(validateEvent(event, { [prop]: bad }), {}, `${event}.${prop} must refuse ${JSON.stringify(bad)}`);
      }
    }
  }
});

test('names, hosts, paths and ids never get through on the Chief, server and workspace events', () => {
  const leak = { name: 'blue', host: 'box', path: '/Users/x', id: 'srv-1', text: 'hi', branch: 'ws/blue', serverKey: 'k1' };
  for (const event of Object.keys(CHIEF_SERVER_WORKSPACE_EVENTS)) assert.deepEqual(validateEvent(event, leak), {}, event);
});

test('PRIVACY.md documents every registered event with every value it can carry', () => {
  const lines = require('fs').readFileSync(require('path').join(__dirname, '..', 'PRIVACY.md'), 'utf8').split('\n');
  for (const [event, schema] of Object.entries(EVENTS)) {
    const row = lines.find((line) => line.startsWith(`| \`${event}\` |`));
    assert.ok(row, `PRIVACY.md must carry a ${event} row`);
    if (event === 'error_occurred') continue; // its row gives the categories as examples
    for (const [prop, spec] of Object.entries(schema)) {
      assert.ok(row.includes(`\`${prop}\``), `${event} row must name ${prop}`);
      for (const v of Array.isArray(spec) ? spec : []) assert.ok(row.includes(`\`${v}\``), `${event} row must list ${v}`);
    }
  }
});

test('tool props are normalized before the enum check', () => {
  assert.deepEqual(validateEvent('agent_run_started', { tool: 'claude-code' }), { tool: 'claude' });
  assert.deepEqual(validateEvent('ai_tool_selected', { tool: 'my-secret-tool' }), { tool: 'custom' });
});

// ─── normalizeTool ────────────────────────────────────────

test('normalizeTool collapses everything outside the built-ins to custom', () => {
  assert.equal(normalizeTool('claude'), 'claude');
  assert.equal(normalizeTool('codex'), 'codex');
  assert.equal(normalizeTool('gemini'), 'gemini');
  assert.equal(normalizeTool('claude-code'), 'claude');
  assert.equal(normalizeTool('aider'), 'custom');
  assert.equal(normalizeTool(''), 'custom');
  assert.equal(normalizeTool(undefined), 'custom');
  assert.equal(normalizeTool(null), 'custom');
});

// ─── Rate limiting — the quota is finite ──────────────────

test('normal use is never rate limited', () => {
  const limiter = createRateLimiter();
  // A busy minute of real user activity: every event goes out.
  for (let i = 0; i < DEFAULT_RATE_LIMIT.perWindow; i++) {
    assert.equal(limiter.check(1000 + i * 100).allowed, true, `event ${i} sent`);
  }
  assert.equal(limiter.stats().suppressed, 0);
});

test('a burst past the window cap is dropped, and says so once', () => {
  // Two Frames on one project: the older build walks spec phases back, this
  // one reconciles them forward, and the loop bills the analytics quota.
  const limiter = createRateLimiter();
  for (let i = 0; i < DEFAULT_RATE_LIMIT.perWindow; i++) limiter.check(1000);

  const first = limiter.check(1000);
  assert.equal(first.allowed, false, 'over the cap');
  assert.match(first.notice, /rate limit reached/, 'and it is reported');

  const next = limiter.check(1001);
  assert.equal(next.allowed, false);
  assert.equal(next.notice, null, 'but not reported per dropped event');

  assert.equal(limiter.stats().suppressed, 2);
});

test('the window rolls: a quiet minute restores the budget', () => {
  const limiter = createRateLimiter();
  for (let i = 0; i < DEFAULT_RATE_LIMIT.perWindow; i++) limiter.check(1000);
  assert.equal(limiter.check(1000).allowed, false);

  const later = 1000 + DEFAULT_RATE_LIMIT.windowMs;
  assert.equal(limiter.check(later).allowed, true, 'the old window has expired');
});

test('the session ceiling holds even when every window is under the cap', () => {
  // A slow loop — one event every few seconds, forever — stays under the
  // per-minute cap, so the session ceiling is what bounds it.
  const limiter = createRateLimiter({ perWindow: 1000, perSession: 5 });
  for (let i = 0; i < 5; i++) {
    assert.equal(limiter.check(i * 10_000).allowed, true);
  }
  const over = limiter.check(6 * 10_000);
  assert.equal(over.allowed, false);
  assert.match(over.notice, /this run has sent 5 events/);
});

// ─── diffSpecLifecycle — spec_created / spec_phase_advanced ─

const { diffSpecLifecycle, renameSpecLifecycle } = require('../src/main/analyticsEvents');

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-09-14T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const spec = (slug, phase, extra) => Object.assign(
  { slug, phase, authored: true, created_at: iso(T0 - 24 * HOUR), last_phase_at: iso(T0 - 24 * HOUR) },
  extra
);

function seed(specs) {
  return diffSpecLifecycle(null, specs, T0).state;
}

test('the first look seeds without counting anything already on disk', () => {
  const r = diffSpecLifecycle(null, [spec('a', 'done'), spec('b', 'planned')], T0);
  assert.deepEqual(r.created, []);
  assert.deepEqual(r.advanced, []);
});

test('a spec authored now counts once, and not again after leaving and returning', () => {
  let state = seed([]);
  const now = T0 + 60_000;
  const fresh = spec('a', 'specified', { created_at: iso(now) });
  let r = diffSpecLifecycle(state, [fresh], now);
  assert.deepEqual(r.created, ['a']);
  state = r.state;
  // branch switched away (spec gone), then back
  state = diffSpecLifecycle(state, [], now + 1000).state;
  r = diffSpecLifecycle(state, [fresh], now + 2000);
  assert.deepEqual(r.created, [], 'a returning spec is not a new one');
});

test('a spec.md added to a slug already seen counts regardless of its created_at', () => {
  let state = seed([spec('a', 'draft', { authored: false })]);
  const r = diffSpecLifecycle(state, [spec('a', 'draft')], T0 + 60_000);
  assert.deepEqual(r.created, ['a']);
});

test('a checked-out or pulled spec stamped before the last look does not count', () => {
  const state = seed([]);
  const r = diffSpecLifecycle(state, [spec('old', 'done')], T0 + 60_000);
  assert.deepEqual(r.created, []);
  assert.deepEqual(r.advanced, []);
});

test('an unreadable or date-only created_at counts — Frame cannot tell it is old', () => {
  const state = seed([]);
  const r = diffSpecLifecycle(state, [
    spec('x', 'draft', { created_at: null }),
    spec('y', 'draft', { created_at: '2026-01-01' })
  ], T0 + 60_000);
  assert.deepEqual(r.created, ['x', 'y']);
});

test('a phase counts only past the furthest one seen — regressions and ping-pong do not', () => {
  let state = seed([spec('a', 'planned')]);
  const now = T0 + 60_000;
  let r = diffSpecLifecycle(state, [spec('a', 'tasks_generated', { last_phase_at: iso(now) })], now);
  assert.deepEqual(r.advanced, [{ slug: 'a', phase: 'tasks_generated' }]);
  r = diffSpecLifecycle(r.state, [spec('a', 'planned', { last_phase_at: iso(now) })], now + 1000);
  assert.deepEqual(r.advanced, []);
  r = diffSpecLifecycle(r.state, [spec('a', 'tasks_generated', { last_phase_at: iso(now + 2000) })], now + 2000);
  assert.deepEqual(r.advanced, [], 'returning to a phase already counted');
});

test('a phase jump stamped before the last look (checkout) does not count', () => {
  const state = seed([spec('a', 'planned')]);
  const r = diffSpecLifecycle(state, [spec('a', 'done')], T0 + 60_000);
  assert.deepEqual(r.advanced, []);
});

test('a spec that never had a readable phase is not advancing when it gets one', () => {
  const state = seed([spec('a', null)]);
  const r = diffSpecLifecycle(state, [spec('a', 'draft', { last_phase_at: iso(T0 + 1000) })], T0 + 1000);
  assert.deepEqual(r.advanced, []);
});

test('a rename carries history — the new slug is not a created spec', () => {
  const state = renameSpecLifecycle(seed([spec('old-name', 'planned', { created_at: iso(T0) })]), 'old-name', 'new-name');
  const r = diffSpecLifecycle(state, [spec('new-name', 'planned', { created_at: iso(T0) })], T0 + 1000);
  assert.deepEqual(r.created, []);
  assert.deepEqual(r.advanced, []);
});
