/**
 * cloudShapeChat — the pure core of the Shape screen (shape-chat-screen).
 *
 * Shape on a work brief, with Claude as the AI tool, opens a screen of its
 * own instead of a terminal lane: the shaping agent runs on the session layer
 * (agentSessionsService, host `shape`), its proposal arrives through the
 * `propose_parts` host tool and shows as parts beside a chat, and Approve
 * makes main write the stored proposal once through cloudShape.shapeParts —
 * the same write path as the lane's command.
 *
 * This module holds what Shape adds on top of the layer, with no Electron,
 * file or process: the chat store (which session shapes which brief, its
 * latest proposal, whether it was shaped), the tool and the permission
 * policy the session starts with, the session's prompt, what a proposal and
 * an Approve are checked against, and the sentences. cloudShapeChatService.js
 * is the thin shell around it.
 *
 * Store (`<userData>/cloud-shapes/chats.json`):
 *   { version: 1, chats: { <sessionId>: {
 *       folderPath, number, title, createdAt, updatedAt,
 *       proposal: { rev, at, parts } | null,
 *       shaped: { at, count } | null,
 *       closeAfterTurn } } }
 */

const shape = require('./cloudShape');
const { LIMITS } = require('./cloudBriefs');
const { isSessionId } = require('../../shared/agentSessionCore');

/** The session layer's host name for Shape: routes the layer's events here. */
const HOST = 'shape';

/** A chat not touched for this long is forgotten, as the layer forgets its sessions. */
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

const TOOL_NAME = 'propose_parts';

/**
 * The one tool Shape gives its agent. It shows a proposal and writes
 * nothing: the user approves in Frame. Its schema mirrors validateShapeInput,
 * which still checks every call.
 */
const PROPOSE_TOOL = Object.freeze({
  name: TOOL_NAME,
  description: 'Show the user your proposed split of the brief as parts, beside this chat. Send the whole set, in order, ' +
    'every time: it replaces the set shown. This writes nothing; the user approves the set in Frame, and Frame writes it.',
  inputSchema: {
    type: 'object',
    properties: {
      parts: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'A short noun phrase for people.' },
            key: { type: 'string', description: 'A short English name in kebab-case, as you would name its branch.' },
            shape: { type: 'string', enum: shape.PART_SHAPES },
            type: { type: 'string', enum: shape.PART_TYPES },
            definition: { type: 'string', description: 'The part in the format it will take in Frame, as plain text.' },
          },
          required: ['title', 'shape', 'type', 'definition'],
        },
      },
    },
    required: ['parts'],
  },
});

/**
 * What the agent may do beyond the layer's default (read freely, ask for the
 * rest): never write a file. Shaping never writes a part into the repo.
 */
const SHAPE_POLICY = Object.freeze({ allow: [], deny: ['Write', 'Edit', 'NotebookEdit'] });

function obj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function hasOwn(o, key) {
  return Object.prototype.hasOwnProperty.call(o, key);
}

function isIso(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

// ─── The chat store ───────────────────────────────────────────

function emptyStore() {
  return { version: 1, chats: {} };
}

function normalizeProposal(raw) {
  if (!raw) return null;
  const p = obj(raw);
  const valid = shape.validateShapeInput(p.parts);
  if (!Number.isInteger(p.rev) || p.rev < 1 || !isIso(p.at) || !valid.ok) return null;
  return { rev: p.rev, at: p.at, parts: valid.input };
}

function normalizeShaped(raw) {
  if (!raw) return null;
  const s = obj(raw);
  return isIso(s.at) && Number.isInteger(s.count) && s.count > 0 ? { at: s.at, count: s.count } : null;
}

/** A stored chat, or null when anything it needs is missing or malformed. */
function normalizeChat(raw) {
  const c = obj(raw);
  if (!str(c.folderPath) || !Number.isInteger(c.number) || c.number < 1) return null;
  if (!isIso(c.createdAt) || !isIso(c.updatedAt)) return null;
  return {
    folderPath: c.folderPath,
    number: c.number,
    title: str(c.title),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    proposal: normalizeProposal(c.proposal),
    shaped: normalizeShaped(c.shaped),
    closeAfterTurn: c.closeAfterTurn === true,
  };
}

/** The chat of a session, or null. */
function getChat(store, sessionId) {
  if (!isSessionId(sessionId)) return null;
  const chats = obj(obj(store).chats);
  return hasOwn(chats, sessionId) ? normalizeChat(chats[sessionId]) : null;
}

function withChat(store, sessionId, chat) {
  const chats = { ...obj(obj(store).chats) };
  const c = normalizeChat(chat);
  if (isSessionId(sessionId) && c) chats[sessionId] = c;
  return { version: 1, chats };
}

/** The store with one more chat: `chat` is `{ folderPath, number, title, at }`. A bad one leaves it as it was. */
function addChat(store, sessionId, { folderPath, number, title, at }) {
  return withChat(store, sessionId, {
    folderPath, number, title, createdAt: at, updatedAt: at, proposal: null, shaped: null, closeAfterTurn: false,
  });
}

function updateChat(store, sessionId, patch, at) {
  const current = getChat(store, sessionId);
  if (!current) return withChat(store, null, null);
  return withChat(store, sessionId, { ...current, ...patch, updatedAt: at });
}

/** Every chat of a folder, most recently touched first: `[{ sessionId, chat }]`. */
function chatsOf(store, folderPath) {
  const chats = obj(obj(store).chats);
  return Object.keys(chats)
    .map((sessionId) => ({ sessionId, chat: getChat(store, sessionId) }))
    .filter((e) => e.chat && e.chat.folderPath === folderPath)
    .sort((a, b) => Date.parse(b.chat.updatedAt) - Date.parse(a.chat.updatedAt));
}

/** The chat shaping brief `number` in `folderPath` — one per brief — or null. */
function chatFor(store, folderPath, number) {
  return chatsOf(store, folderPath).find((e) => e.chat.number === number) || null;
}

/**
 * The store with `parts` as the chat's latest proposal, one revision on.
 * → `{ store, proposal }`; `proposal` is null when the chat or the parts are not valid.
 */
function setProposal(store, sessionId, parts, at) {
  const chat = getChat(store, sessionId);
  const valid = shape.validateShapeInput(parts);
  if (!chat || !valid.ok || !isIso(at)) return { store: withChat(store, null, null), proposal: null };
  const proposal = { rev: (chat.proposal ? chat.proposal.rev : 0) + 1, at, parts: valid.input };
  return { store: updateChat(store, sessionId, { proposal }, at), proposal };
}

/** The store with the chat's brief recorded as shaped into `count` parts. */
function markShaped(store, sessionId, { at, count }) {
  return updateChat(store, sessionId, { shaped: { at, count } }, at);
}

/** The store with the chat set to stop its session once the agent's current turn ends. */
function setCloseAfterTurn(store, sessionId, closeAfterTurn, at) {
  return updateChat(store, sessionId, { closeAfterTurn: Boolean(closeAfterTurn) }, at);
}

/** The store without the chat. */
function removeChat(store, sessionId) {
  const chats = { ...obj(obj(store).chats) };
  if (hasOwn(chats, sessionId)) delete chats[sessionId];
  return { version: 1, chats };
}

/**
 * Without chats idle past 90 days, malformed ones, or ones whose session the
 * layer no longer has (it prunes its own). Any shape in → a valid store out.
 */
function pruneChats(store, knownSessionIds, now = Date.now(), maxAgeMs = MAX_AGE_MS) {
  const known = new Set(Array.isArray(knownSessionIds) ? knownSessionIds : []);
  const out = emptyStore();
  for (const sessionId of Object.keys(obj(obj(store).chats))) {
    const chat = getChat(store, sessionId);
    if (chat && known.has(sessionId) && now - Date.parse(chat.updatedAt) <= maxAgeMs) out.chats[sessionId] = chat;
  }
  return out;
}

// ─── The session's prompt ─────────────────────────────────────

/**
 * The prompt the Shape screen's session starts with. Today's shaping rules
 * (cloudShape's shared lines), with the proposal sent through `propose_parts`
 * instead of a command, questions asked with options, and the write left to
 * Frame's Approve.
 */
function buildShapeSessionPrompt({ brief, events, meId = '' }) {
  const b = obj(brief);
  return [
    `You are helping the user shape Frame Cloud work brief #${b.number} — work they have decided to do. ` +
      'Your job is to split it into parts that can each be started on their own and agree the split with the user. ' +
      'You are talking with them in Frame\'s Shape screen: your messages appear in a chat, and the parts you propose ' +
      'appear beside it.',
    '',
    ...shape.briefBlock(b, events, meId),
    '',
    'How to run this:',
    ...shape.readAndDecideSteps(),
    `3. Propose it straight away with the \`${TOOL_NAME}\` tool; do not question the user first. Ask only when something ` +
      'would change the shape itself (one part or several, spec or task) and neither the brief nor the code answers it, ' +
      'and then ask with the AskUserQuestion tool, giving the choices as options so the user can pick one. For each part give:',
    ...shape.partFieldLines(),
    `4. Send the whole set to \`${TOOL_NAME}\`, in order. Frame shows it beside the chat, so do not repeat the parts in your ` +
      'message: say in a sentence or two what you proposed and why. When the user asks for a change, call ' +
      `\`${TOOL_NAME}\` again with the whole new set; it replaces the one shown. Never rewrite the brief's description — ` +
      'it is the user\'s.',
    '5. You never write the parts. The user approves the set shown with Approve in Frame, and Frame writes it to the brief, ' +
      'once. Do not write the parts, or anything else, to a file in the repository.',
    '',
    `Each definition is at most ${LIMITS.body} characters. When \`${TOOL_NAME}\` refuses the set, it says which part and why: ` +
      'fix it and send the whole set again.',
    '',
    'When Frame tells you the brief was shaped, this session is done. Tell the user the brief is shaped and its parts are ' +
      'ready to run, and stop there. Do not offer to open, create or start a spec or a task for a part, and do not ' +
      'write one: a part becomes a spec or a task when it is run, not here.',
  ].join('\n');
}

// ─── Proposals ────────────────────────────────────────────────

/**
 * A `propose_parts` call's input → `{ ok: true, parts }`, or `{ ok: false,
 * reason: 'badRequest', field, index?, message }` with the sentence the
 * agent reads as the tool's error.
 */
function receiveProposal(input) {
  const valid = shape.validateShapeInput(obj(input).parts);
  if (valid.ok) return { ok: true, parts: valid.input };
  const message = `${shape.fieldMessage(valid.field, valid.index).replace(/^Not shaped: /, 'Not shown: ')} ` +
    'Fix it and send the whole set again.';
  return { ...valid, message };
}

/** What the agent reads once its proposal is on screen. */
function proposalToolResult(count) {
  return `Frame shows these ${plural(count, 'part')} to the user beside the chat. Wait for them: they approve the set in ` +
    'Frame, or tell you here what to change.';
}

// ─── Approve ──────────────────────────────────────────────────

/**
 * Why Approve cannot write yet, or null when it can: there must be a chat,
 * not shaped, whose latest proposal is the revision the screen shows, and an
 * agent that is not mid-turn (it may be replacing the set that moment).
 */
function approveRefusal({ chat, rev, sessionStatus }) {
  if (!chat) return 'noChat';
  if (chat.shaped) return 'alreadyShaped';
  if (!chat.proposal) return 'noProposal';
  if (rev !== chat.proposal.rev) return 'staleProposal';
  if (sessionStatus === 'working') return 'agentWorking';
  return null;
}

/** The message Frame sends the agent, as the user's, once the shape landed. */
function approvedMessage(number, count) {
  return `I approved the proposed parts in Frame, and Frame shaped brief #${number} into ${plural(count, 'part')}.`;
}

// ─── What the renderer sees ───────────────────────────────────

/**
 * A chat for the board: its status and whether it waits on the user — a
 * question or permission pending, or a proposal waiting while the agent is
 * idle. `session` is the layer's `get()` (null when gone).
 */
function chatSummary(chat, session) {
  const s = session || {};
  const status = s.status || 'stopped';
  const pending = Array.isArray(s.pending) ? s.pending.length : 0;
  const waiting = Boolean(chat.proposal) && !chat.shaped && status === 'idle';
  return {
    number: chat.number,
    status,
    needsYou: pending > 0 || waiting,
    hasProposal: Boolean(chat.proposal),
    shaped: Boolean(chat.shaped),
  };
}

/** Everything the Shape screen draws for a chat. The session id stays in main. */
function chatView(chat, session, events) {
  const s = session || {};
  return {
    number: chat.number,
    title: chat.title,
    status: s.status || 'stopped',
    lastError: s.lastError || null,
    proposal: chat.proposal ? { rev: chat.proposal.rev, parts: chat.proposal.parts } : null,
    shaped: chat.shaped ? { count: chat.shaped.count } : null,
    events: Array.isArray(events) ? events : [],
  };
}

// ─── Sentences ────────────────────────────────────────────────

const CHAT_MESSAGES = {
  noChat: 'Frame has no shaping session for this brief. Start one with Shape.',
  noProposal: 'There is nothing to approve yet: the agent has not proposed parts.',
  staleProposal: 'The proposal changed while you were looking. Review the new one, then approve it.',
  agentWorking: 'The agent is still working. Approve once it has finished.',
  approving: 'Frame is already writing this shape.',
  starting: 'Shaping is already starting for this brief.',
  notShapeable: 'Only open work that has not been shaped yet can be shaped.',
  alreadyShaped: 'This brief is already shaped, and a brief is shaped only once.',
};

/** The sentence for a reason: Shape's screen first, then the write's own ("Not shaped: …"). */
function messageFor(reason, extra = {}) {
  if (hasOwn(CHAT_MESSAGES, reason)) return CHAT_MESSAGES[reason];
  return shape.replyMessage({ ok: false, reason, ...extra });
}

module.exports = {
  HOST,
  MAX_AGE_MS,
  TOOL_NAME,
  PROPOSE_TOOL,
  SHAPE_POLICY,
  CHAT_MESSAGES,
  emptyStore,
  normalizeChat,
  getChat,
  addChat,
  chatsOf,
  chatFor,
  setProposal,
  markShaped,
  setCloseAfterTurn,
  removeChat,
  pruneChats,
  buildShapeSessionPrompt,
  receiveProposal,
  proposalToolResult,
  approveRefusal,
  approvedMessage,
  chatSummary,
  chatView,
  messageFor,
};
