/**
 * Analytics UI — one switch for whether the analytics UI is offered. It is
 * shown; from 2026-11-17 until this was set back to false it was hidden.
 * Sending is not affected either way: src/main/analytics.js follows the
 * stored setting.
 *
 * Setting it to true:
 *   - makes the first-run notice never due (analytics.noticeState), so it
 *     does not show and the guided tour does not wait for it;
 *   - hides "Send anonymous usage stats" and "Send error reports" in
 *     Settings (frameSettingsModal.js).
 * Stored settings are left alone, so the notice and the switches always come
 * back with the user's choices as they were.
 */

const ANALYTICS_UI_HIDDEN = false;

module.exports = { ANALYTICS_UI_HIDDEN };
