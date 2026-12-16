/**
 * Analytics UI switch (src/shared/analyticsUi.js): the UI is shown, the
 * notice is due once, Settings offers both switches, and what is sent does
 * not depend on the switch. Loads analytics.js with the SDKs replaced by
 * recorders.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('module');
const { ANALYTICS_UI_HIDDEN } = require('../src/shared/analyticsUi');
const { NOTICE_VERSION } = require('../src/main/analyticsEvents');

const INSTALL_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

/** A fresh analytics.js over the given stored settings and switch position. */
function load(stored, { hidden = ANALYTICS_UI_HIDDEN } = {}) {
  const sent = [];
  const settings = { ...stored };
  const stubs = {
    '@aptabase/electron/main': { initialize: () => {}, trackEvent: (n) => sent.push(`aptabase:${n}`) },
    'posthog-node': { PostHog: class { capture(e) { sent.push(`posthog:${e.event}`); } shutdown() { return Promise.resolve(); } } },
    electron: { app: { getVersion: () => '0.0.0' } },
    '../shared/analyticsUi': { ANALYTICS_UI_HIDDEN: hidden },
    './userSettings': {
      get: (k) => (k in settings ? settings[k] : null),
      set: (k, v) => { if (v === null || v === undefined) delete settings[k]; else settings[k] = v; },
      loadFailed: () => false
    }
  };
  const file = require.resolve('../src/main/analytics');
  delete require.cache[file];
  const loadOriginal = Module._load;
  Module._load = function (request, ...rest) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
    return loadOriginal.call(this, request, ...rest);
  };
  try {
    const analytics = require(file);
    analytics.init();
    return { analytics, sent, settings };
  } finally {
    Module._load = loadOriginal;
  }
}

test('the analytics UI is shown', () => {
  assert.equal(ANALYTICS_UI_HIDDEN, false);
});

test('a fresh install is due the notice, and not again once it is dismissed', () => {
  const first = load({});
  const { show, version } = first.analytics.noticeState();
  assert.equal(show, true);
  assert.equal(version, NOTICE_VERSION);
  // What analyticsNotice.js stores on dismiss, read back by the next launch.
  const next = load({ ...first.settings, analyticsNoticeVersion: version });
  assert.equal(next.analytics.noticeState().show, false);
});

test('someone who dismissed the current notice before the UI was hidden is not shown it again', () => {
  assert.equal(load({ analyticsNoticeVersion: NOTICE_VERSION }).analytics.noticeState().show, false);
  assert.equal(load({ analyticsNoticeVersion: NOTICE_VERSION - 1 }).analytics.noticeState().show, true);
});

test('asking whether the notice is due changes no stored setting', () => {
  const stored = { analyticsEnabled: false, errorReportingEnabled: true };
  const { analytics, settings } = load(stored);
  analytics.noticeState();
  assert.deepEqual(settings, stored);
});

test('defaults: usage stats on, error reports off; a stored opt-out stays off', () => {
  const fresh = load({}).analytics;
  assert.equal(fresh.isEnabled(), true);
  assert.equal(fresh.isErrorReportingEnabled(), false);
  const optedOut = load({ analyticsEnabled: false });
  optedOut.analytics.trackAppStarted();
  assert.equal(optedOut.analytics.isEnabled(), false);
  assert.deepEqual(optedOut.sent, []);
});

test('the switch decides the notice only: the same events are sent shown or hidden', () => {
  for (const hidden of [false, true]) {
    const { analytics, sent } = load({ analyticsInstallId: INSTALL_ID }, { hidden });
    assert.equal(analytics.noticeState().show, !hidden);
    analytics.trackAppStarted();
    assert.deepEqual(sent, ['aptabase:app_started', 'posthog:app_started']);
  }
});

test('Settings markup offers both switches under "Privacy & Analytics"', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /id="settings-privacy-title">Privacy &amp; Analytics</);
  assert.match(html, /for="settings-analytics-toggle">Send anonymous usage stats</);
  assert.match(html, /for="settings-error-reporting-toggle">Send error reports</);
});
