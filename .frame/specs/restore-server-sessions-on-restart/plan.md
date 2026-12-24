# Plan — Restore server sessions on restart

## Architecture

### Evidence

| Claim | Found |
|---|---|
| The branch contains 3adb8302 | No. Local `main` was this branch plus that one commit; fast-forwarded onto it, `main` untouched |
| The server has no session restore | `ptyManager` already calls `sessionRestore` there (`envFor`, `registerTerminal`, `onForeground`, `onClose`, `freeze`), but without `init` it has no report folder and no file, so it keeps a map in memory and saves nothing |
| A clean stop keeps records | `terminals.stop()` → `destroyAll()` → `freeze()` before any kill |
| Hooks report on a server | Only sometimes: the Claude hook is in the project's settings file (not in a clone in local sharing mode), the Codex one in `CODEX_HOME`, trusted by hand |
| Claude names its session without a hook | Measured, 2.1.358: `~/.claude/sessions/<pid>.json` has `sessionId`, `cwd`, `kind`, `startedAt`, and **follows `/clear`** to the new id in the same process. Removed on exit |
| Codex names its session without a hook | Measured, 0.166.0: no pid file, and neither the rollout nor its lock file is held open. The rollout's first line carries `cwd` and the thread's start time, about 1 s after the process starts; `/new` starts a later thread. The file appears with the first message |
| An older desktop copes with a Chief that already exists | `ensureServers` adopts on `LEAD_EXISTS`; `adoptPlan` drops lanes of an earlier boot |
| Queue items after a restart | Their `terminalId` is of the old boot; `reconcile` marks them interrupted at the next Chief start, and Start queue would then open a second agent in the same worktree |

### Resolved plan-time decisions

Business

- **D1 · Restore without asking?** Yes, always, as the desktop does. Rejected:
  a setting; nobody is there to be asked. (auto-decided — full auto)
- **D2 · What does a crashing server do?** Unclean ends within an hour are
  counted. The first two starts after one still resume; from the third on,
  Frame Server opens the terminals with the resume command typed but **not
  run**, and Start Chief resumes the saved conversation. A clean stop or
  another version clears the count. Rejected: forgetting the sessions (loses
  the user's place), blaming the session that was starting (memory runs out
  minutes later, not at start). (auto-decided — full auto)
- **D3 · An archived or missing workspace, project or folder?** Not restored,
  logged. This differs from the desktop, which falls back to main: the task
  asks for it, and `claude --resume` finds a conversation by its folder.
  (auto-decided — full auto)
- **D4 · Home terminals?** Restored too, with the desktop project they were
  opened for: an agent there is a session like any other. (auto-decided — full
  auto)
- **D5 · A queue item's agent?** It comes back and the item is tied to its new
  terminal, so it reads as running with an idle agent and the Chief can
  continue it. If the resume fails the item becomes interrupted, as today.
  Rejected: marking it interrupted at once, which leads to two agents in one
  worktree. (auto-decided — full auto)
- **D6 · A Chief that never got a message** has no conversation on disk, so it
  shows Start Chief, as on the desktop. (auto-decided — full auto)
- **D7 · Update dialog.** The server says it can restore (`server.info` gains
  `restoresSessions`); only then does the update text say so. Rollback keeps
  today's text: the older version may not restore. (auto-decided — full auto)

Technical

- **D8 · Reuse `sessionRestore` or write a second one?** Reuse, with an own
  base folder (`~/.frame-server`): the rules about reports, nested CLIs, the
  Chief and teardown are the same. The server adds places (home, queue), a
  probe and the restore run. (auto-decided — full auto)
- **D9 · How does the server learn the sessions?** Hook reports where they
  arrive, plus a probe every 5 s: one `ps`, then Claude's pid file or Codex's
  rollout header. A hook report from the same process wins over the probe.
  Codex is matched by folder and start time and only when unambiguous: alone in
  its folder, the newest thread since it started; otherwise the one thread that
  began with it. Never a guess. Rejected: installing hooks on the server (C7),
  matching open files (Codex keeps none). (auto-decided — full auto)
- **D10 · When are terminals opened?** All at once, in the same tick the socket
  starts to listen, before any connection is served; the commands are typed
  afterwards. So a desktop always finds the Chief and every session already
  there (S6) and a second frame-server for the same home, which fails to
  listen, never touches anything. Rejected: opening them one by one with an
  event per terminal, which races `ensureServers`. (auto-decided — full auto)
- **D11 · Pace.** One at a time, Chiefs first: wait for the shell prompt, type,
  wait until the CLI has held the foreground for 3 s or has reported itself. No
  CLI in the foreground after 8 s, or back at the shell, is a failure.
  (auto-decided — full auto)
- **D12 · A user who types first wins.** Input in a terminal still waiting
  means Frame leaves it alone and forgets the claim. (auto-decided — full auto)
- **D13 · Start Chief during the restore** is refused with a message until that
  Chief is up or has failed. (auto-decided — full auto)
- **D14 · Notes are held during the restore**: agents coming back would read as
  news ("waiting", "exited") and be typed into the Chief.
  (auto-decided — full auto)
- **D15 · systemd stops every process of the service at once**, so an agent may
  be gone a moment before the server freezes. On the server an ended session
  leaves the file 3 s later, not at once. (auto-decided — full auto)
- **D16 · Test posture: everything testable**, the project's convention, plus a
  test that starts, stops and kills a real server process with stand-in CLIs.
  It is skipped where `node-pty` is not built (CI installs without scripts).
  (auto-decided — full auto)

### Flow

```
listen() won the socket
  → restore.open()          same tick, nothing served yet
      boot file: unclean ends → resume, or hold (D2)
      sessionRestore.init({ base: ~/.frame-server })
      per project: Chief terminal, session terminals, claims (awaiting)
      queue items re-tied to their new terminals
  → connection.json written, desktops may connect
  → restore.run()           one by one: prompt → type → up | failed
      notes held; Start Chief refused for a Chief still waiting
  → probe every 5 s          keeps the record true from now on
SIGTERM → freeze → boot file { running: false }
```

### Data

```
~/.frame-server/session-restore.json   as on the desktop; a session may carry
   place: { terminalId, home?, homeFor?, homeWorkspace?, queue?, name? }
   home terminals are filed under the key "~home"
~/.frame-server/session-boot.json      { running, version, crashes: [ms…] }
~/.frame-server/session-reports/       hook reports (cleared at every start)
```

## Files

- `src/main/sessionRestoreStore.js` — **Modified**: `place`, `awaiting` claims, observed reports, drop, caps as options
- `src/main/sessionRestore.js` — **Modified**: `init` options (base folder, caps, end delay); `observe`, `setPlace`, `claim`, `resumed`, `release`, `drop`, `projects`, `forget`
- `src/server/sessionProbe.js` — **New**: which Claude/Codex session runs in which terminal, from `ps` and the CLIs' own files
- `src/server/restoreRules.js` — **New**, pure: crash counting, resume commands, what may be restored
- `src/server/restore.js` — **New**: opens, resumes, watches; boot file
- `src/server/terminals.js` — **Modified**: `restoreTerminal`, places and labels to the record, `srv-` ids for restore
- `src/server/lead.js` — **Modified**: record Chief starts and stops, resume a Chief, refuse Start while restoring
- `src/main/leadHost.js` — **Modified**: `holdNotes`, `trackQueueTerminal`, `queueTerminalLost`
- `src/shared/queueRules.js` — **Modified**: `rebindTerminals`
- `src/server/index.js` — **Modified**: open in the listen tick, run, `restoresSessions`
- `src/main/serverLink.js`, `src/renderer/serverConnect.js`, `src/renderer/serverConnectModel.js` — **Modified**: update text (D7)
- `src/server/README.md` — **Modified**
- `test/sessionRestoreStore.test.js`, `test/queueRules.test.js`, `test/leadHost.test.js`, `test/serverConnectModel.test.js` — **Modified**
- `test/sessionProbe.test.js`, `test/serverRestoreRules.test.js`, `test/serverRestore.test.js`, `test/serverRestoreProcess.test.js` — **New**

## Footprint

- src/main/sessionRestoreStore.js
- src/main/sessionRestore.js
- src/main/leadHost.js
- src/main/serverLink.js
- src/shared/queueRules.js
- src/server/sessionProbe.js
- src/server/restoreRules.js
- src/server/restore.js
- src/server/terminals.js
- src/server/lead.js
- src/server/index.js
- src/server/README.md
- src/renderer/serverConnect.js
- src/renderer/serverConnectModel.js
- test/sessionRestoreStore.test.js
- test/queueRules.test.js
- test/leadHost.test.js
- test/serverConnectModel.test.js
- test/sessionProbe.test.js
- test/serverRestoreRules.test.js
- test/serverRestore.test.js
- test/serverRestoreProcess.test.js

## Dependencies

None.

## Sequencing

1. **Record.** Extend the pure store and its wrapper for a server, desktop
   behaviour unchanged, with tests.
2. **Probe.** `sessionProbe.js` with tests on fixture `ps` tables and folders.
3. **Rules.** `restoreRules.js` with tests.
4. **Chief host.** `holdNotes`, queue re-tie, with tests.
5. **Restore run.** `restore.js`, `terminals.js`, `lead.js`, with tests on
   stubbed PTYs: order, claims, failures, Start Chief meanwhile, queue items,
   archived workspaces, held start.
6. **Wire it in** `index.js`, and the real-process test: clean stop, kill,
   repeated kills, a client connecting at once.
7. **Update dialog** wording by capability, with tests.
8. **README**, and the check with the real CLIs.
