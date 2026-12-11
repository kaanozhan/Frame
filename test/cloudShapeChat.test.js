/**
 * cloudShapeChat tests — the pure core of the Shape screen (shape-chat-screen T02).
 *
 * Pinned: the chat store (one chat per brief, proposals by revision, shaped,
 * pruning), the tool and policy the session starts with (accepted by the
 * session layer's own checks), the session prompt keeping today's shaping
 * rules, proposal and Approve checks, what the board and screen see, and the
 * sentences.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/main/cloud/cloudShapeChat');
const shape = require('../src/main/cloud/cloudShape');
const sessions = require('../src/shared/agentSessionCore');

const S1 = '65dd2782-34f5-4d2e-8a1c-dc3c39ba5439';
const S2 = '0b9f8a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const AT = '2026-12-10T12:00:00.000Z';
const LATER = '2026-12-10T13:00:00.000Z';
const NOW = Date.parse('2026-12-10T14:00:00.000Z');
const CHAT = { folderPath: '/work/app', number: 7, title: 'Offline mode', at: AT };
const PART = { title: 'Offline store', key: 'offline-store', shape: 'spec', type: 'feature', definition: '## Problem\nPlanes.' };
const TASK = { title: 'Docs', shape: 'task', type: 'docs', definition: '## Description\nWrite it.' };

// ─── The store ────────────────────────────────────────────────

test('addChat records a chat that getChat and chatFor read back', () => {
  const store = C.addChat(C.emptyStore(), S1, CHAT);
  assert.deepEqual(C.getChat(store, S1), {
    folderPath: '/work/app', number: 7, title: 'Offline mode', createdAt: AT, updatedAt: AT,
    proposal: null, shaped: null, closeAfterTurn: false,
  });
  assert.equal(C.chatFor(store, '/work/app', 7).sessionId, S1);
  assert.equal(C.chatFor(store, '/work/app', 8), null);
  assert.equal(C.chatFor(store, '/other', 7), null);
});

test('addChat refuses a bad session id or a malformed chat, and getChat does not reach the prototype', () => {
  assert.deepEqual(C.addChat(C.emptyStore(), 'nope', CHAT).chats, {});
  assert.deepEqual(C.addChat(C.emptyStore(), S1, { ...CHAT, number: 0 }).chats, {});
  assert.deepEqual(C.addChat(C.emptyStore(), S1, { ...CHAT, folderPath: '' }).chats, {});
  assert.deepEqual(C.addChat(C.emptyStore(), S1, { ...CHAT, at: 'soon' }).chats, {});
  assert.equal(C.getChat({ chats: {} }, 'constructor'), null);
  assert.equal(C.getChat(null, S1), null);
});

test('chatFor gives the most recently touched chat of a brief, and chatsOf lists a folder\'s', () => {
  let store = C.addChat(C.emptyStore(), S1, CHAT);
  store = C.addChat(store, S2, { ...CHAT, at: LATER });
  assert.equal(C.chatFor(store, '/work/app', 7).sessionId, S2);
  assert.deepEqual(C.chatsOf(store, '/work/app').map((e) => e.sessionId), [S2, S1]);
  assert.deepEqual(C.chatsOf(store, '/elsewhere'), []);
});

test('setProposal keeps validated parts and bumps the revision each time', () => {
  let store = C.addChat(C.emptyStore(), S1, CHAT);
  const first = C.setProposal(store, S1, [{ ...PART, title: '  Offline store ' }], LATER);
  assert.deepEqual(first.proposal, { rev: 1, at: LATER, parts: [PART] });
  store = first.store;
  const second = C.setProposal(store, S1, [PART, TASK], LATER);
  assert.equal(second.proposal.rev, 2);
  assert.deepEqual(C.getChat(second.store, S1).proposal.parts, [PART, TASK]);
  assert.equal(C.getChat(second.store, S1).updatedAt, LATER);
});

test('setProposal leaves the store as it was for invalid parts or an unknown chat', () => {
  const store = C.addChat(C.emptyStore(), S1, CHAT);
  const bad = C.setProposal(store, S1, [{ ...PART, type: 'chore' }], LATER);
  assert.equal(bad.proposal, null);
  assert.equal(C.getChat(bad.store, S1).proposal, null);
  assert.equal(C.setProposal(store, S2, [PART], LATER).proposal, null);
});

test('markShaped, setCloseAfterTurn and removeChat change only their chat', () => {
  let store = C.addChat(C.emptyStore(), S1, CHAT);
  store = C.addChat(store, S2, { ...CHAT, number: 8 });
  store = C.markShaped(store, S1, { at: LATER, count: 2 });
  store = C.setCloseAfterTurn(store, S1, true, LATER);
  assert.deepEqual(C.getChat(store, S1).shaped, { at: LATER, count: 2 });
  assert.equal(C.getChat(store, S1).closeAfterTurn, true);
  assert.equal(C.getChat(store, S2).shaped, null);
  store = C.removeChat(store, S1);
  assert.equal(C.getChat(store, S1), null);
  assert.ok(C.getChat(store, S2));
});

test('pruneChats drops chats idle for 90 days, malformed ones, and ones whose session is gone', () => {
  const old = new Date(NOW - C.MAX_AGE_MS - 1000).toISOString();
  const store = {
    version: 1,
    chats: {
      [S1]: { ...C.getChat(C.addChat(C.emptyStore(), S1, CHAT), S1) },
      [S2]: { ...C.getChat(C.addChat(C.emptyStore(), S2, CHAT), S2), updatedAt: old },
      'not-an-id': { folderPath: '/x' },
    },
  };
  assert.deepEqual(Object.keys(C.pruneChats(store, [S1, S2], NOW).chats), [S1]);
  assert.deepEqual(Object.keys(C.pruneChats(store, [S2], NOW).chats), []);
  assert.deepEqual(C.pruneChats(null, null, NOW), C.emptyStore());
});

// ─── What the session starts with ─────────────────────────────

test('the propose_parts tool and the policy pass the session layer\'s own checks', () => {
  const tools = sessions.validateHostTools([C.PROPOSE_TOOL]);
  assert.equal(tools.ok, true);
  assert.equal(tools.tools[0].name, 'propose_parts');
  const items = C.PROPOSE_TOOL.inputSchema.properties.parts.items;
  assert.deepEqual(items.properties.shape.enum, shape.PART_SHAPES);
  assert.deepEqual(items.properties.type.enum, shape.PART_TYPES);
  assert.deepEqual(items.required, ['title', 'shape', 'type', 'definition']);
  const policy = sessions.normalizePolicy(C.SHAPE_POLICY);
  assert.equal(policy.ok, true);
  assert.deepEqual(policy.policy.deny, ['Write', 'Edit', 'NotebookEdit']);
  const start = sessions.validateStart({ host: C.HOST, folder: '/work/app', prompt: 'x', tools: [C.PROPOSE_TOOL], policy: C.SHAPE_POLICY });
  assert.equal(start.ok, true);
});

const BRIEF = {
  number: 7, title: 'Offline mode', body: 'Let people work on a plane.',
  attachments: [], comments: [{ id: 'c1', authorId: 'u-other', text: 'Sync first', createdAt: '2026-09-06T10:00:00.000Z' }],
};
const EVENTS = [{ id: 'e2', at: '2026-09-02T10:00:00.000Z', event: 'discussion-recorded', data: { summary: 'Settled on SQLite', provider: 'Codex CLI' } }];

test('the session prompt keeps today\'s shaping rules and the brief as fenced data', () => {
  const prompt = C.buildShapeSessionPrompt({ brief: BRIEF, events: EVENTS, meId: 'u-me' });
  for (const line of [...shape.briefBlock(BRIEF, EVENTS, 'u-me'), ...shape.readAndDecideSteps(), ...shape.partFieldLines()]) {
    assert.ok(prompt.includes(line), line.slice(0, 60));
  }
  assert.match(prompt, /Frame Cloud work brief #7/);
  assert.match(prompt, /Settled on SQLite/);
  assert.match(prompt, /do not question the user first/);
  assert.match(prompt, /Never rewrite the brief's description/);
  assert.match(prompt, /Do not write the parts, or anything else, to a file in the repository/);
  assert.match(prompt, /ready to run, and stop there/);
});

test('the session prompt proposes through propose_parts, asks with options, and names no command', () => {
  const prompt = C.buildShapeSessionPrompt({ brief: BRIEF, events: [] });
  assert.match(prompt, /`propose_parts`/);
  assert.match(prompt, /AskUserQuestion/);
  assert.match(prompt, /Approve in Frame/);
  assert.doesNotMatch(prompt, /FRAME_NODE|shape-brief\.js|<<'/);
  assert.doesNotMatch(prompt, /only on their yes, write/);
});

// ─── Proposals ────────────────────────────────────────────────

test('receiveProposal takes valid parts and words a refusal for the agent', () => {
  assert.deepEqual(C.receiveProposal({ parts: [PART, TASK] }), { ok: true, parts: [PART, TASK] });
  const bad = C.receiveProposal({ parts: [PART, { ...TASK, type: 'chore' }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.field, 'type');
  assert.equal(bad.index, 1);
  assert.match(bad.message, /^Not shown: part 2 needs a type of /);
  assert.match(bad.message, /send the whole set again\.$/);
  assert.match(C.receiveProposal({}).message, /^Not shown: send the parts/);
  assert.match(C.receiveProposal(null).message, /^Not shown: /);
});

test('proposalToolResult tells the agent to wait for Approve or a change', () => {
  assert.match(C.proposalToolResult(1), /these 1 part to the user/);
  assert.match(C.proposalToolResult(3), /these 3 parts/);
  assert.match(C.proposalToolResult(3), /approve the set in Frame, or tell you here what to change/);
});

// ─── Approve ──────────────────────────────────────────────────

test('approveRefusal lets only the latest revision through, and not mid-turn', () => {
  const store = C.setProposal(C.addChat(C.emptyStore(), S1, CHAT), S1, [PART], LATER).store;
  const chat = C.getChat(store, S1);
  assert.equal(C.approveRefusal({ chat, rev: 1, sessionStatus: 'idle' }), null);
  assert.equal(C.approveRefusal({ chat, rev: 1, sessionStatus: 'stopped' }), null);
  assert.equal(C.approveRefusal({ chat, rev: 1, sessionStatus: 'working' }), 'agentWorking');
  assert.equal(C.approveRefusal({ chat, rev: 2, sessionStatus: 'idle' }), 'staleProposal');
  assert.equal(C.approveRefusal({ chat: null, rev: 1 }), 'noChat');
  assert.equal(C.approveRefusal({ chat: C.getChat(C.addChat(C.emptyStore(), S1, CHAT), S1), rev: 1 }), 'noProposal');
  const shaped = C.getChat(C.markShaped(store, S1, { at: LATER, count: 1 }), S1);
  assert.equal(C.approveRefusal({ chat: shaped, rev: 1, sessionStatus: 'idle' }), 'alreadyShaped');
});

test('approvedMessage tells the agent the brief was shaped, with its count', () => {
  assert.equal(C.approvedMessage(7, 2), 'I approved the proposed parts in Frame, and Frame shaped brief #7 into 2 parts.');
  assert.match(C.approvedMessage(7, 1), /into 1 part\.$/);
});

// ─── What the renderer sees ───────────────────────────────────

test('chatSummary says when the chat waits on the user', () => {
  const plain = C.getChat(C.addChat(C.emptyStore(), S1, CHAT), S1);
  const proposed = C.getChat(C.setProposal(C.addChat(C.emptyStore(), S1, CHAT), S1, [PART], LATER).store, S1);
  assert.deepEqual(C.chatSummary(plain, { status: 'working', pending: [] }), { number: 7, status: 'working', needsYou: false, hasProposal: false, shaped: false });
  assert.equal(C.chatSummary(plain, { status: 'working', pending: [{ requestId: 'r', kind: 'question' }] }).needsYou, true);
  assert.equal(C.chatSummary(proposed, { status: 'idle', pending: [] }).needsYou, true);
  assert.equal(C.chatSummary(proposed, { status: 'working', pending: [] }).needsYou, false);
  assert.equal(C.chatSummary(plain, null).status, 'stopped');
});

test('chatView carries the proposal by revision and the events, never the session id', () => {
  const store = C.setProposal(C.addChat(C.emptyStore(), S1, CHAT), S1, [PART], LATER).store;
  const view = C.chatView(C.getChat(store, S1), { sessionId: S1, status: 'idle', lastError: null }, [{ seq: 1, type: 'text', text: 'Hi' }]);
  assert.deepEqual(view, {
    number: 7, title: 'Offline mode', status: 'idle', lastError: null,
    proposal: { rev: 1, parts: [PART] }, shaped: null, events: [{ seq: 1, type: 'text', text: 'Hi' }],
  });
  assert.ok(!JSON.stringify(view).includes(S1));
});

test('messageFor words the screen\'s own reasons, then the write\'s', () => {
  assert.match(C.messageFor('staleProposal'), /proposal changed/);
  assert.match(C.messageFor('agentWorking'), /still working/);
  assert.equal(C.messageFor('notWork'), shape.replyMessage({ ok: false, reason: 'notWork' }));
  assert.equal(C.messageFor('network'), shape.replyMessage({ ok: false, reason: 'network' }));
  assert.match(C.messageFor('badRequest', { field: 'title', index: 0 }), /part 1 needs a title/);
});
