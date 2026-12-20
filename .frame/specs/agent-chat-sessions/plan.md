# Plan — Agent chat sessions without a terminal

## Architecture

### Resolved plan-time decisions

Business

- **D1 · Default permission policy → read plus ask.** The CLI's own read-only tools run (it auto-allows reads and searches in the folder), and the rules the user already saved in their own Claude Code settings still apply. Anything else reaches the host as a `permission` event and runs only if the host answers allow. A host can widen the policy with `allow` rules and narrow it with `deny` rules, both in Claude Code's rule syntax. Rejected: *read and search only* (the agent could never even ask; a host that wants it answers deny), and *the CLI's own settings* (a user's `defaultMode` of auto or bypass would skip the host, which breaks S5). (auto-decided — full auto)
- **D2 · Codex → later, behind an adapter boundary.** Everything specific to Claude's headless protocol lives in one pure module (`src/shared/claudeHeadless.js`): argv, stdin encoding, decoding stream lines into session events, and the permission and question replies. A session record carries `tool: 'claude'`, and the host picks the adapter by that id, so a Codex adapter is one more module. Rejected: *Codex in v1*, which would double the protocol to pin while no host needs it yet. (auto-decided — full auto)
- **D3 · Remote mode → desktop only in v1.** The session host is Node-only and adapter-injected, as `leadHost.js` is, so a Frame Server can run it later without changes. Rejected: *running sessions on the connected Frame Server now*, which needs server RPC and a desktop bridge that no host needs yet. (auto-decided — full auto)
- **D4 · Resume → the CLI's session id plus Frame's own event log.** Frame pre-assigns the id with `--session-id <uuid>` at start and continues with `--resume <uuid>`; that UUID is also Frame's session id. Every normalized event is appended to `<userData>/agent-sessions/<id>/events.jsonl`, so a view can redraw a session without the CLI. Rejected: *the CLI's id only*, where a redraw would have to parse the CLI's own undocumented transcript. (auto-decided — full auto)
- **D5 · Sending while the agent works → refused as `busy`.** The spec promises delivery only after a turn ends. Queuing mid-turn input is CLI behavior that was not verified. (silent)
- **D6 · Sessions still working when Frame quits → stopped without a prompt.** Frame's live-agent quit prompt counts terminals only. There is no session screen yet, and a resume continues the conversation (verified on 2.1.341 after a SIGTERM mid-turn). The screen part can add a prompt. (silent)

Technical

- **D7 · Headless route → `claude -p --input-format stream-json --output-format stream-json --verbose`, with one long-lived process per running session.** Verified against the installed 2.1.341: each stdin line `{"type":"user","message":{"role":"user","content":"…"}}` starts a turn. Stdin stays open across turns, every turn ends in a `result` line, and closing stdin while idle exits cleanly. Rejected: *one process per turn with `--resume`*, which pays the CLI and relay startup on every message. (auto-decided — full auto)
- **D8 · Host tools reach the CLI → a per-session stdio MCP relay.** `src/templates/agentSession/session-mcp.js` is passed with `--mcp-config`, and `--strict-mcp-config` makes the session's tools exactly the built-ins plus the host's. The relay reaches the host over a local socket with a per-session token, as lead-agent D8 does: a Unix socket in a `0700` directory or a named pipe, and the token only in the `0600` config file. Rejected: *an HTTP MCP endpoint in main*, a new transport to hand-roll on a localhost port that any process could reach; and *also loading the user's own MCP servers*, which gives an unpredictable tool surface and starts claude.ai connectors on every session. (auto-decided — full auto)
- **D9 · Permissions and questions → `--permission-prompt-tool mcp__frame-session__permission_prompt`, with `--permission-mode default`.** Verified on 2.1.341. The CLI calls the tool with `{ tool_name, input, tool_use_id }` for anything that would prompt. A reply of `{"behavior":"allow","updatedInput":…}` runs the tool, and `{"behavior":"deny","message":…}` returns an error result to the agent. `AskUserQuestion` arrives through the same tool: the layer turns it into one `question` event, and the pick goes back as `allow` with `updatedInput.answers` keyed by question text. The permission tool is also passed in `--disallowedTools`, which hides it from the model and still lets the CLI call it (verified). `--permission-mode default` overrides a user's `defaultMode`. Rejected: *`--permission-prompts none`*, which would deny AskUserQuestion too, and *the Agent SDK's stdin control protocol*, which is undocumented outside the SDK. (auto-decided — full auto)
- **D10 · Missing or signed-out `claude` → a pre-check before spawning, plus an in-stream fallback.** The pre-check runs `claude auth status --json` and reads only `loggedIn` and `authMethod`. Nothing else from that output is kept or logged, and no token is ever involved. Only `loggedIn: false` with `authMethod: "none"` counts as signed out, so an unfamiliar auth setup is not blocked. An `ENOENT` gives `notInstalled`. In the stream, an assistant message with `error: "authentication_failed"` gives `signedOut` as well. Frame never runs `/login` or `claude auth login`. Rejected: *in-stream only*, where start would succeed and fail one turn later. (auto-decided — full auto)
- **D11 · Unknown CLI events → logged, never emitted or stored.** The decoder returns `{ type: 'unknown', key: '<type>/<subtype>' }` for anything it does not model (for example `rate_limit_event`, `system/thinking_tokens`). The host logs each key once per process and keeps the session running. Thinking blocks are known and skipped. (silent)
- **D12 · Layout → two pure shared modules, a Node host and a thin Electron shell, with no IPC.** This follows C3 and the `cloudShape.js`/`cloudShapeService.js` and `leadHost.js`/`leadManager.js` splits. Hosts are main-process modules, so this spec adds no IPC channel and no renderer code; screens belong to `shape-chat-screen`. (silent)
- **D13 · Framing → reuse `src/shared/leadProtocol.js` unchanged.** It provides the line reader, tokens, host request validation and MCP helpers, and it is materialized next to the relay as `lead-mcp.js` does. A permission request travels as a host `call` to the reserved tool name `permission_prompt`. The ~25-line socket setup is duplicated in the session host rather than extracted from `leadHost.js`, so the Chief's code stays untouched (C6). (silent)
- **D14 · Long waits → `MCP_TOOL_TIMEOUT=86400000` in the CLI's environment.** A permission, question or host-tool call can wait up to 24 hours for a person. Under `--strict-mcp-config` the relay is the only MCP server it applies to. (silent)
- **D15 · Storage → `<userData>/agent-sessions/`.** It holds `sessions.json` (records), `<id>/events.jsonl`, `<id>/mcp.json` (`0600`, deleted on stop), `relay/` (the materialized relay and protocol) and `run/` (the socket, falling back to a short temp directory past 100 bytes, as leadHost does). Records and logs idle for 90 days are pruned on load, as `cloudShape.MAX_AGE_MS` does. Nothing is written into the user's repo. (silent)
- **D16 · Protocol pinning → captured lines as a data module.** The lines are captured from 2.1.341 through a `frame-session` relay in a scratch folder and scrubbed to `/tmp/demo-project`, with the user's connectors, skills, plugins and account removed. The fixture's header records the recipe, as `test/fixtures/claudePrompts.js` and `claudeStreams.js` do, and there is no capture script. (silent)
- **D17 · Drift.** The spec says nothing uses `claude -p` or stream-json. `scripts/eval/run-eval.js:63-66` does use them for the eval harness, but it is output only, has no stdin protocol and is not part of the app. The shape of the work is unchanged and the layer does not reuse it. (silent)
- **D18 · Test posture → everything testable.** This is the project's convention: the pure modules, the relay script against a stub host (as `test/leadMcp.test.js`), and the Node host against a fake `claude` (as `test/leadHost.test.js` drives its host against stubs). The Electron shell is skipped, per the testing record. Rejected: *pure logic only*, which would leave the cross-process paths behind S3–S6 unproven. (auto-decided — full auto)

### Components

```
host (main-process module, e.g. Shape later)
  │ start / send / answer* / stop / resume / subscribe
  ▼
agentSessionsService.js ── Electron shell: userData, PATH, Frame's node, quit
  ▼
agentSessionHost.js ── Node only: processes, socket, store, event log
  │ uses agentSessionCore.js (pure) + claudeHeadless.js (pure adapter)
  │ spawn: claude -p … (cwd = folder)          ◀── stdout: stream-json lines
  │                    │ --mcp-config
  │                    ▼
  │            session-mcp.js (stdio MCP relay) ──socket + token──▶ host socket
```

- **`claudeHeadless.js`** (pure; the Claude adapter, D2). It provides:
  - `args({ sessionId, resume, mcpConfigPath, allow, deny, hostTools })` → argv. Each rule is its own argv entry after `--allowedTools` / `--disallowedTools`, followed by a non-variadic flag.
  - `encodeUserMessage(text)` → a stdin line.
  - `decodeLine(obj)` → an array of session events.
  - `permissionRequest(args)` → `{ kind: 'question', toolUseId, questions } | { kind: 'permission', toolUseId, tool, input }`.
  - `permissionReply({ allow, message, input })` and `questionReply(input, answers)` → the permission tool's reply text.
  - `authStatusArgs` and `parseAuthStatus(stdout)` → `'signedIn' | 'signedOut' | 'unknown'`.
  - `hostToolName(name)` / `fromHostToolName(mcpName)` for `mcp__frame-session__<name>`.
  - `CAPTURED_VERSION = '2.1.341'`.
- **`agentSessionCore.js`** (pure). It provides:
  - The store: `emptyStore`, `addSession`, `updateSession`, `pruneSessions` (90 days idle), and `settleOnLoad` (a record left `working`/`idle` by a quit becomes `stopped`).
  - Validation: `validateHostTools` (names `^[a-z][a-z0-9_]{0,40}$`, never `permission_prompt`, a string description, an object `inputSchema`), `normalizePolicy`, and `validateStart`.
  - `nextStatus(status, event)`, plus `REASON_MESSAGES` and `messageFor(reason, detail)`.
- **`agentSessionHost.js`** (Node). `createAgentSessionHost({ baseDir, nodePath, command = { file: 'claude', args: [] }, env, spawn, logger, randomUUID, now })` returns the host API below plus `close()`. It owns the running processes (`Map<id, { child, token, pending }>`), the socket server and the relay requests (`hello` → server info, `list` → the host's tools plus the hidden permission tool, `call` → a `tool_call` or a permission/question event that waits on its answer). It also owns the store file and the event logs.
- **`session-mcp.js`** (stdio relay). It is `lead-mcp.js`'s shape with `FRAME_SESSION_SOCKET` / `FRAME_SESSION_TOKEN`, server name `frame-session`, and a session-neutral "Frame is not reachable" message. `initialize`, `tools/list` and `tools/call` are relayed, and a host error becomes an `isError` result.
- **`agentSessionsService.js`** (Electron shell). `init()` builds the host with `baseDir = userData/agent-sessions`, `nodePath = process.execPath` (the relay runs with `ELECTRON_RUN_AS_NODE=1`) and `env = envPath.childEnv() + MCP_TOOL_TIMEOUT`. `shutdown()` runs on `will-quit`. The host API is re-exported for main-process hosts.

### Host API (main process)

```
start({ host, folder, prompt, tools = [], policy = { allow: [], deny: [] } })
      → Promise<{ ok: true, sessionId } | { ok: false, reason, message }>
send(sessionId, text)                         → { ok } | { ok: false, reason: 'busy'|'notRunning'|'unknownSession', message }
answerToolCall(sessionId, requestId, { result } | { error })
answerPermission(sessionId, requestId, { allow, message? })
answerQuestion(sessionId, requestId, answers)   // { [question text]: label | label[] }; arrays are joined with ", "
stop(sessionId)                               → Promise<{ ok }>
resume(sessionId)                             → Promise<{ ok } | { ok: false, reason, message }>
get(sessionId) · list(host) · events(sessionId)
subscribe(host, listener)                     → unsubscribe   // listener(event), for every session of that host
```

The layer knows no host by name (C2). `host` is an opaque string that routes events, and tools, prompt, policy and folder all come from the call. Tool calls are answered by id rather than through stored callbacks, so a host re-attaches after a restart with `subscribe` alone.

### Data shapes

Record in `sessions.json` (`{ version: 1, sessions: { <uuid>: record } }`):

```
{ host, tool: 'claude', folder, createdAt, updatedAt,
  status: 'working' | 'idle' | 'stopped',
  tools: [{ name, description, inputSchema }], policy: { allow: [], deny: [] },
  lastError: { reason, message } | null }
```

Events go to the host's listener and to `events.jsonl`, each `{ seq, at, sessionId, type, … }`:

```
started     { model }                                  first init line of each process
user        { text }                                   what the host sent
text        { text }                                   one assistant text block
tool_use    { toolUseId, name, input, hostTool }       hostTool: the name is the host's own, without the mcp__ prefix
tool_result { toolUseId, text, isError }
tool_call   { requestId, name, input }                 waits for answerToolCall
permission  { requestId, toolUseId, tool, input }      waits for answerPermission
question    { requestId, toolUseId, questions: [{ question, header, multiSelect, options: [{ label, description }] }] }
answer      { requestId, kind, allow?, answers?, isError? }
turn_end    { ok, stopReason, text }
error       { reason, message }                        notInstalled · signedOut · exited · cliError
stopped     { reason }                                 host · quit · exited
resumed     {}
```

Reasons and the sentences a host can show (`REASON_MESSAGES`):

- `notInstalled` — "Claude Code is not installed, or Frame cannot find `claude` on your PATH. Install it, then try again."
- `signedOut` — "Claude Code is not signed in. Run `claude` in a terminal, sign in there, then try again."
- `folderMissing` — "The session's folder is not there any more."
- `busy` — "The agent is still working on the last message."
- `notRunning` — "The session is stopped. Resume it first."
- `unknownSession` — "Frame does not know this session."
- `badRequest` — "The session could not start: <field>."
- `exited` — "Claude Code stopped unexpectedly (exit <code>). Resume the session to continue."

### Lifecycle

1. **Start.** Run `validateStart` (the folder exists and is a directory, the prompt is non-empty, the tools and policy are valid). Then run the auth pre-check (D10). After that: `ensureServer`, materialize the relay, write `<id>/mcp.json` with a fresh token, and spawn with `--session-id <id>` and `cwd = folder`. Write the first user message, set the status to `working` and append `user`.
2. **Stream.** Each stdout line goes through `claudeHeadless.decodeLine`. The events are appended, emitted and folded into the status (`turn_end` gives `idle`). An `unknown` event is logged once per key.
3. **Send.** This is allowed only when `idle`. It writes the line, appends `user` and sets the status to `working`.
4. **Relay call.** A host tool raises `tool_call`, and its answer is resolved through `hostOk` or `hostError`. A `permission_prompt` call goes through `permissionRequest`: a question raises `question`, and anything else raises `permission`. The answer is returned through `permissionReply`/`questionReply` and appended as `answer`.
5. **Stop.** An idle session has its stdin ended (SIGTERM after 3 s), and a working one gets SIGTERM. Pending requests are answered with deny or an error ("The session stopped."), the token is revoked and `mcp.json` is deleted. The status becomes `stopped` and `stopped { reason: 'host' }` is appended.
6. **Unexpected exit.** The status becomes `stopped` with `lastError = exited`, and `error` plus `stopped { reason: 'exited' }` are appended. An in-stream `authentication_failed` ends the process with `lastError = signedOut`.
7. **Resume.** The record must be `stopped` and its folder must exist. Issue a new token, rewrite `mcp.json` and spawn with `--resume <id>`. The status becomes `idle` and `resumed` is appended; the next `send` starts a turn in the same conversation.
8. **Quit.** `close()` sends SIGTERM to every process, writes `stopped { reason: 'quit' }` synchronously and closes the socket. On the next load, `settleOnLoad` stops anything left `working`/`idle`.

## Files

- `src/shared/claudeHeadless.js` — **New.** The pure Claude adapter: argv, stdin encoding, stream-line decoding into session events, permission/question translation, auth-status parsing.
- `src/shared/agentSessionCore.js` — **New.** The pure session core: store and prune, status transitions, host-tool and policy validation, reason sentences.
- `src/templates/agentSession/session-mcp.js` — **New.** The stdio MCP relay that the CLI starts for a session; it relays to the session host over the socket with the token.
- `src/main/agentSessionHost.js` — **New.** The Node-only session host: spawns `claude`, runs the socket, keeps the store and event logs, and exposes the host API.
- `src/main/agentSessionsService.js` — **New.** The thin Electron shell: userData base directory, repaired PATH, Frame's node binary, shutdown on quit, and the host API for main-process hosts.
- `src/main/index.js` — **Modified.** `agentSessionsService.init()` in `init()`, `agentSessionsService.shutdown()` in `will-quit`.
- `test/fixtures/claudeHeadless.js` — **New.** Stream-json lines and permission-tool calls captured from Claude Code 2.1.341 (scrubbed), plus `auth status` outputs.
- `test/fixtures/fake-claude.js` — **New.** A scripted stand-in for `claude` (`auth status --json`, and `-p` stream-json driven by the message text, calling the relay from its `--mcp-config` the way the CLI does), with a per-session state file so resume can be proven.
- `test/claudeHeadless.test.js` — **New.** Pins the adapter on the captured lines.
- `test/agentSessionCore.test.js` — **New.** Store, prune, settle-on-load, status transitions, validation, sentences.
- `test/agentSessionMcp.test.js` — **New.** The real relay script against a stub host on a local socket.
- `test/agentSessionHost.test.js` — **New.** The session host end to end against `fake-claude.js` and the real relay.

## Footprint

- src/shared/claudeHeadless.js
- src/shared/agentSessionCore.js
- src/templates/agentSession/session-mcp.js
- src/main/agentSessionHost.js
- src/main/agentSessionsService.js
- src/main/index.js
- test/fixtures/claudeHeadless.js
- test/fixtures/fake-claude.js
- test/claudeHeadless.test.js
- test/agentSessionCore.test.js
- test/agentSessionMcp.test.js
- test/agentSessionHost.test.js

## Dependencies

None. Node built-ins only (`child_process`, `net`, `fs`, `crypto`), the existing `src/shared/leadProtocol.js`, `src/main/fsSafe.js` and `src/main/envPath.js`, and the user's installed `claude`.

## Sequencing

1. **Claude adapter, pinned on captured lines.** Capture 2.1.341 stream-json lines in a scratch folder through a `frame-session` relay. Cover:
   - a plain turn, a host-tool turn, a Write that is allowed and a Bash that is denied, an AskUserQuestion, a resumed init and a signed-out turn;
   - the permission-tool arguments as the relay received them;
   - signed-in and signed-out `auth status --json`.

   Scrub the capture into `test/fixtures/claudeHeadless.js` with a header recording the recipe. Write `src/shared/claudeHeadless.js` and `test/claudeHeadless.test.js`. The tests cover decoding every fixture into the expected events, unknown types becoming `unknown`, argv for start and resume, permission and question replies, and auth parsing.
2. **Session core.** Write `src/shared/agentSessionCore.js` (store, prune, `settleOnLoad`, `nextStatus`, `validateHostTools`, `normalizePolicy`, `validateStart`, `REASON_MESSAGES`/`messageFor`) with `test/agentSessionCore.test.js`.
3. **Relay script.** Write `src/templates/agentSession/session-mcp.js` on `leadProtocol.js`, and `test/agentSessionMcp.test.js` spawning it against a stub host. The tests cover `initialize` and `tools/list` relayed, `tools/call` relayed with the token, a host error becoming `isError`, and an unreachable host reported without hanging.
4. **Session host: start, stream, send.** Write `src/main/agentSessionHost.js` with:
   - validation, the auth pre-check, the socket, materializing the relay, `mcp.json` and the spawn;
   - stream decoding into the event log and subscribers, status folding and `send` with `busy`;
   - `notInstalled` and `signedOut` (pre-check and in-stream), and unknown events logged once;
   - `list`, `get`, `events` and `subscribe`.

   Write `test/fixtures/fake-claude.js` and `test/agentSessionHost.test.js` covering S1, S2, S7 and S8.
5. **Session host: stop, resume, exit, close.** Add `stop` (end stdin or SIGTERM, settle pending requests, revoke the token), unexpected exit, `resume` with `--resume`, `close()` for quit, and `settleOnLoad` with pruning at construction. Extend `test/agentSessionHost.test.js` with S6: stop while idle and while working, resume continuing the fake's per-session history, a restart after `close()`, and an unexpected exit.
6. **Session host: host tools, permissions, questions.** Add relay `hello`/`list`/`call` handling: host tools as `tool_call` answered by `answerToolCall`, `permission_prompt` as `permission` or `question` answered by `answerPermission` / `answerQuestion`, the hidden permission tool, and the `allow`/`deny` policy rules in argv. Extend `test/agentSessionHost.test.js` with S3, S4 and S5 through the real relay.
7. **Electron shell and wiring.** Write `src/main/agentSessionsService.js` (`init`, `shutdown`, re-exported API, `envPath.childEnv` plus `MCP_TOOL_TIMEOUT`, `process.execPath`) and wire `src/main/index.js`: `init()` beside the other services, `shutdown()` in `will-quit`.
