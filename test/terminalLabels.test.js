/**
 * terminalLabels — what the window tells main about each terminal's
 * on-screen name, for the Chief (chief-report-each-terminal-by-the-name).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanLabel, displayLabel, labelChanges, MAX_LABEL } = require('../src/shared/terminalLabels');

test('the label is the rename when there is one, else the current name', () => {
  assert.equal(displayLabel({ id: 't1', name: '2nd Terminal', customName: null }), '2nd Terminal');
  assert.equal(displayLabel({ id: 't1', name: '2nd Terminal', customName: 'API server' }), 'API server');
  assert.equal(displayLabel({ id: 't1', name: 'Chief · box', customName: null }), 'Chief · box');
  assert.equal(displayLabel({ id: 't1' }), null);
  assert.equal(displayLabel(null), null);
});

test('a label is one plain line, cut to its limit', () => {
  assert.equal(cleanLabel('  a\u0007b\nc\t d  '), 'a b c d');
  assert.equal(cleanLabel(''), null);
  assert.equal(cleanLabel('   '), null);
  assert.equal(cleanLabel(42), null);
  assert.equal(cleanLabel('x'.repeat(500)).length, MAX_LABEL);
});

test('only changed labels are sent: a new terminal, a renumber after a close, a rename', () => {
  const states = [
    { id: 'a', name: '1st Terminal', customName: null },
    { id: 'b', name: '2nd Terminal', customName: null },
    { id: 'c', name: '3rd Terminal', customName: null }
  ];
  let r = labelChanges(null, states);
  assert.deepEqual(r.changes, { a: '1st Terminal', b: '2nd Terminal', c: '3rd Terminal' });
  assert.deepEqual(labelChanges(r.sent, states).changes, {}, 'nothing changed: nothing sent');

  // The 1st closes; the window renumbers the others.
  r = labelChanges(r.sent, [{ id: 'b', name: '1st Terminal' }, { id: 'c', name: '2nd Terminal' }]);
  assert.deepEqual(r.changes, { b: '1st Terminal', c: '2nd Terminal' });
  assert.deepEqual([...r.sent.keys()], ['b', 'c'], 'the closed one is forgotten');

  r = labelChanges(r.sent, [{ id: 'b', name: '1st Terminal' }, { id: 'c', name: '2nd Terminal', customName: 'Review' }]);
  assert.deepEqual(r.changes, { c: 'Review' });

  // Forgetting an id (a server came back) sends it again.
  r.sent.delete('b');
  assert.deepEqual(labelChanges(r.sent, [{ id: 'b', name: '1st Terminal' }, { id: 'c', customName: 'Review' }]).changes, { b: '1st Terminal' });
});
