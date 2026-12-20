/**
 * claudeHeadless — the Claude adapter of agent sessions (agent-chat-sessions,
 * plan D2 / D7 / D9 / D10).
 *
 * Everything that knows Claude Code's headless protocol lives here, so a
 * session host stays CLI-neutral and a Codex adapter is one more module:
 *
 *   claude -p --input-format stream-json --output-format stream-json --verbose
 *
 * One stdin line per user message starts a turn; stdout is one JSON object
 * per line, and every turn ends in a `result` line. Host tools come from a
 * per-session stdio MCP server named `frame-session`, and the same server's
 * `permission_prompt` tool answers anything the CLI would prompt for,
 * AskUserQuestion included (`--permission-prompt-tool`). That tool is also
 * disallowed, so the model never sees it while the CLI still calls it.
 *
 * Pure: no process, file or clock. Pinned against lines captured from
 * Claude Code 2.1.341 (test/fixtures/claudeHeadless.js).
 */

const CAPTURED_VERSION = '2.1.341';

const SERVER_KEY = 'frame-session';
const PERMISSION_TOOL = 'permission_prompt';
const MCP_PREFIX = `mcp__${SERVER_KEY}__`;

/** The command that tells whether the CLI is signed in, without Frame touching a credential. */
const AUTH_STATUS_ARGS = ['auth', 'status', '--json'];

const ASK_USER_QUESTION = 'AskUserQuestion';

function obj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/** A host tool's name as the agent sees it. */
function hostToolName(name) {
  return `${MCP_PREFIX}${name}`;
}

/** The host tool behind an MCP tool name, or null when the tool is not the session's. */
function fromHostToolName(mcpName) {
  return typeof mcpName === 'string' && mcpName.startsWith(MCP_PREFIX) && mcpName.length > MCP_PREFIX.length
    ? mcpName.slice(MCP_PREFIX.length)
    : null;
}

const PERMISSION_TOOL_NAME = hostToolName(PERMISSION_TOOL);

/**
 * The argv after `claude` for one session process. A new session pins its id
 * with `--session-id`; a stopped one continues with `--resume`. Each rule is
 * its own argv entry: rules may hold spaces (`Bash(git *)`), and the
 * variadic tool flags end at the next flag.
 *
 * `instructions` are the host's role text, added to the CLI's own system
 * prompt. Only a new session gets them: the CLI keeps what the conversation
 * began with and ignores the flag on `--resume` (measured on 2.1.353, MCP
 * instructions alike), while it does list the tools anew.
 *
 * `mode` is the CLI's permission mode, always passed so a user's own default
 * never decides for the host. `default` sends everything the CLI would
 * prompt for to the permission tool; with `auto` the CLI judges that itself,
 * while AskUserQuestion still arrives there. A resume takes the mode it is
 * given, whatever the conversation began with (both measured on 2.1.353).
 */
function args({ sessionId, resume = false, mcpConfigPath, hostTools = [], allow = [], deny = [], mode = 'default', instructions = '' } = {}) {
  const out = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    resume ? '--resume' : '--session-id', sessionId,
    '--mcp-config', mcpConfigPath, '--strict-mcp-config',
    '--permission-mode', mode,
    '--permission-prompt-tool', PERMISSION_TOOL_NAME,
  ];
  if (!resume && str(instructions).trim()) out.push('--append-system-prompt', instructions);
  const allowed = [...hostTools.map(hostToolName), ...allow];
  if (allowed.length) out.push('--allowedTools', ...allowed);
  out.push('--disallowedTools', PERMISSION_TOOL_NAME, ...deny);
  return out;
}

/** One user message as the stdin line that starts a turn. */
function encodeUserMessage(text) {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: String(text) } })}\n`;
}

/** The text of a tool result's content: a string, text blocks, or the tools a ToolSearch loaded. */
function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => {
    const b = obj(block);
    if (b.type === 'text') return str(b.text);
    if (b.type === 'tool_reference') return str(b.tool_name);
    return '';
  }).filter(Boolean).join('\n');
}

function unknown(type, subtype) {
  return { type: 'unknown', key: `${type || 'invalid'}/${subtype || ''}` };
}

function decodeAssistant(line) {
  const message = obj(line.message);
  const content = Array.isArray(message.content) ? message.content : [];
  if (line.error) {
    if (line.error === 'authentication_failed') return [{ type: 'error', reason: 'signedOut' }];
    return [{ type: 'error', reason: 'cliError', message: resultText(content) || String(line.error) }];
  }
  const events = [];
  for (const block of content) {
    const b = obj(block);
    if (b.type === 'text') {
      if (str(b.text)) events.push({ type: 'text', text: b.text });
    } else if (b.type === 'tool_use') {
      const host = fromHostToolName(b.name);
      events.push({ type: 'tool_use', toolUseId: str(b.id), name: host || str(b.name), input: obj(b.input), hostTool: Boolean(host) });
    } else if (b.type !== 'thinking' && b.type !== 'redacted_thinking') {
      events.push(unknown('assistant', b.type));
    }
  }
  return events;
}

function decodeUser(line) {
  const content = obj(line.message).content;
  if (!Array.isArray(content)) return [];
  const events = [];
  for (const block of content) {
    const b = obj(block);
    if (b.type === 'tool_result') {
      events.push({ type: 'tool_result', toolUseId: str(b.tool_use_id), text: resultText(b.content), isError: b.is_error === true });
    } else {
      events.push(unknown('user', b.type));
    }
  }
  return events;
}

/**
 * One parsed stdout line → the session events it carries, in order. An
 * assistant line may hold several blocks; `system/init` comes once per turn,
 * so the host keeps only a process's first `started`. Anything this adapter
 * does not model comes back as `{ type: 'unknown', key }` for the host to log.
 */
function decodeLine(line) {
  const l = obj(line);
  switch (l.type) {
    case 'system':
      return l.subtype === 'init' ? [{ type: 'started', cliSessionId: str(l.session_id), model: str(l.model) }] : [unknown(l.type, l.subtype)];
    case 'assistant':
      return decodeAssistant(l);
    case 'user':
      return decodeUser(l);
    case 'result':
      return [{ type: 'turn_end', ok: l.is_error !== true, stopReason: str(l.stop_reason) || null, text: str(l.result) }];
    default:
      return [unknown(l.type, l.subtype)];
  }
}

function normalizeQuestions(questions) {
  return (Array.isArray(questions) ? questions : []).map((q) => {
    const o = obj(q);
    return {
      question: str(o.question),
      header: str(o.header),
      multiSelect: o.multiSelect === true,
      options: (Array.isArray(o.options) ? o.options : []).map((opt) => ({ label: str(obj(opt).label), description: str(obj(opt).description) })),
    };
  });
}

/**
 * What the CLI asked through `permission_prompt` (`{ tool_name, input,
 * tool_use_id }`): a question with options, or a tool waiting to be allowed.
 */
function permissionRequest(callArgs) {
  const a = obj(callArgs);
  const tool = str(a.tool_name);
  if (!tool) return { kind: 'invalid' };
  const toolUseId = str(a.tool_use_id);
  if (tool === ASK_USER_QUESTION) return { kind: 'question', toolUseId, questions: normalizeQuestions(obj(a.input).questions) };
  return { kind: 'permission', toolUseId, tool, input: obj(a.input) };
}

/** The permission tool's reply: run the tool as asked, or refuse it with a message the agent reads. */
function permissionReply({ allow, message, input } = {}) {
  if (allow) return JSON.stringify({ behavior: 'allow', updatedInput: obj(input) });
  return JSON.stringify({ behavior: 'deny', message: str(message) || 'The user did not allow this.' });
}

/**
 * The reply to an AskUserQuestion: allowed, with the picks in
 * `updatedInput.answers`, keyed by question text. A multi-select pick is a
 * list, joined with ", ". No answers → refused, so the agent goes on without.
 */
function questionReply(input, answers) {
  if (!answers || typeof answers !== 'object') return permissionReply({ allow: false, message: 'The user did not answer.' });
  const picked = {};
  for (const [question, value] of Object.entries(answers)) {
    if (Array.isArray(value)) picked[question] = value.map(String).join(', ');
    else if (typeof value === 'string') picked[question] = value;
  }
  return JSON.stringify({ behavior: 'allow', updatedInput: { ...obj(input), answers: picked } });
}

/**
 * `claude auth status --json` → 'signedIn' | 'signedOut' | 'unknown'. Only
 * `loggedIn` and `authMethod` are read; nothing else in the output is kept.
 * Signed out means exactly no login at all, so an auth setup this adapter
 * has not seen is let through and caught in the stream instead.
 */
function parseAuthStatus(stdout) {
  let status;
  try {
    status = JSON.parse(String(stdout));
  } catch {
    return 'unknown';
  }
  const s = obj(status);
  if (s.loggedIn === true) return 'signedIn';
  if (s.loggedIn === false && s.authMethod === 'none') return 'signedOut';
  return 'unknown';
}

module.exports = {
  CAPTURED_VERSION,
  SERVER_KEY,
  PERMISSION_TOOL,
  PERMISSION_TOOL_NAME,
  AUTH_STATUS_ARGS,
  hostToolName,
  fromHostToolName,
  args,
  encodeUserMessage,
  decodeLine,
  permissionRequest,
  permissionReply,
  questionReply,
  parseAuthStatus,
};
