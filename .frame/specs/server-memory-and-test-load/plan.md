# Plan — Frame Server memory overflow containment and test load

## Architecture

### Resolved plan-time decisions

Business

- **D1 · How wide is "one heavy job at a time"?** The whole machine, across
  every user's Frame Server, through one lock in a shared folder
  (`/tmp/frame-server-heavy`). Rejected: one lock per Frame Server home. The
  measured host is shared by two users and RAM is the machine's, so a per-user
  lock would let the two collide exactly as measured. A lock that cannot be
  taken (folder not writable) never blocks: the job runs and says so.
  (auto-decided — full auto)
- **D2 · How long may a heavy job wait?** 10 minutes by default
  (`FRAME_HEAVY_WAIT_SECONDS` changes it), then it runs anyway and says it did
  not get the machine to itself. Rejected: 30 minutes. The measured suites end
  in about a minute; ten covers a slow full run, and a longer wait mostly
  outlives the agent's own command timeout. The note tells the agent to give
  the command a long timeout. (auto-decided — full auto)
- **D3 · How many workers does Frame suggest?**
  `max(1, min(floor(cores / 2), floor(memory GiB / 2)))`, computed from the
  machine each time. On the measured host (4 cores, 7.6 GB) that is 2, the
  value measured to cost no time and 425 MB less. Rejected: `cores - 1`, the
  tools' own default, which is what produced the 1,255 MB peak.
  (auto-decided — full auto)
- **D4 · Does the note go on every prompt Frame sends to a server lane, or
  only on the one that starts the agent?** Every prompt Frame dispatches to a
  lane of a server workspace. Rejected: first start only. Later spec commands
  reuse a lane whose conversation may have been compacted; the note is one
  paragraph and conditional, so repeating it costs little.
  (auto-decided — full auto)

Technical

- **D5 · Where does the note join a prompt the desktop sends?** In
  `agentDispatch.dispatch()`, the one door every task run and spec command
  already goes through: for a lane of a server workspace it asks that
  workspace's server for the note (`machine.note`) and appends it. Rejected:
  building it into `specs.stage` and into the task list on the server, which
  needs two server changes plus plumbing through the task panel and still
  misses other dispatches. A local lane never asks, so the Mac's prompts are
  unchanged byte for byte. An older server answers "Unknown method" and a slow
  one times out after 3 s: the prompt goes without the note.
  (auto-decided — full auto)
- **D6 · Where does the note join a prompt the server Chief sends?** In
  `leadHost.startAgent`, through an optional `adapter.startNote()`. Only
  `src/server/lead.js` provides it; the desktop's adapter does not, so the
  Mac's Chief is unchanged. Rejected: adding it in `agentRunPrep.prepareIn`,
  which is shared with the Mac and would need a machine switch.
  (auto-decided — full auto)
- **D7 · Where does the server close an archived workspace's terminals?** In
  `workspaceManager.archive`, through a hook (`setArchiveHook`) called after
  the dirty and head-off gates have passed and before anything is removed.
  Only Frame Server sets the hook. Rejected: closing in the server's
  `workspaces.archive` handler before calling `archive`, which cannot know
  whether the answer will be dirty or head-off and so would break C4. The
  merge flow's archive (`archiveQueued`) gets it too, with no desktop needed.
  (auto-decided — full auto)
- **D8 · Is closing the terminals enough for "no process left"?** No: after
  closing, on Linux the server waits up to 2 s and sends SIGKILL to whatever
  still belongs to those terminals' sessions (`ps -A -o pid=,sess=`).
  Rejected: closing only. A PTY close is a hang-up signal, and an agent or
  test worker that ignores it would keep its RAM, which is the leak the spec
  measured. A process that started its own session is not found; that is
  accepted. (auto-decided — full auto)
- **D9 · How is a job's peak memory measured?** By sampling `ps` once a second
  and summing the resident memory of the job's process tree. Rejected: the
  cgroup's `memory.peak`, which needs the job in its own cgroup (out of
  scope) and a recent kernel. `ps` works on Linux and on the Macs the tests
  run on. (auto-decided — full auto)
- **D10 · How does the command know memory was the reason?** It reads the
  `oom_kill` counter of its own cgroup (`memory.events`) before and after. A
  failed job with a higher counter is reported as killed for memory. Without
  a readable counter, a job ended by SIGKILL or exit code 137 is reported as
  most likely killed for memory. Rejected: reading the kernel log, which
  needs rights the server user may not have. (auto-decided — full auto)
- **D11 · What form does the command take?** A subcommand of the server's own
  launcher: `frame-server heavy -- <command>`, a thin line in
  `src/server/bin/frame-server` that runs `src/server/heavyJob.js` with the
  package's Node. The note names it by absolute path, because
  `~/.frame-server/bin` is not on PATH. Rejected: a script staged into each
  workspace's `.frame/bin`, which would differ per project and reach the
  tracked tooling copies. Nothing is written into the workspace.
  (auto-decided — full auto)
- **D12 · Does the unit need a systemd version check?** No. `OOMPolicy=continue`
  is written always; systemd older than 243 logs an unknown key and ignores
  it. Rejected: probing the version in the installer, which adds a branch for
  no change in behaviour. (auto-decided — full auto)
- **D13 · Two footprint files sit in a dormant spec's footprint**
  (`src/renderer/agentDispatch.js` and `src/main/ptyManager.js`, in
  `audit-q3-cross-platform`, planned 2026-07-20 and untouched since). Proceed
  with the smallest possible edits there (one block, one accessor). Rejected:
  routing around them, which would move the note out of the single dispatch
  door. (auto-decided — full auto)
- **D14 · Test posture: everything testable.** The testing record covers
  `src/main`, `src/shared`, `src/server` and `scripts`, one test file per
  module, pure modules first. The rules are written as pure modules and
  tested; the installer and the command are tested by running them;
  `dispatch()` is tested in the existing stub harness of
  `test/chiefStart.test.js`. (auto-decided — full auto)

### The four parts

**1 · The unit.** `write_unit` in `scripts/install-frame-server.sh` gains one
line under `[Service]`: `OOMPolicy=continue`. `start_server` rewrites the unit
on every install, update, rollback and `--service-only`, and the desktop
streams its own copy of the installer, so an updated server gets the line with
the update the user already confirms. No restart is added. A detached server
has no unit and is untouched.

**2 · Archive closes the terminals on the server.**

```
workspaceManager.archive(projectPath, id, opts)
  record checks → dirty gate → head-off gate        (unchanged; may return early)
  → archiveHook({ projectPath, id })                 (new; only set on Frame Server)
  → handBack → remove worktree → registry → notify   (unchanged)
```

- `workspaceManager.setArchiveHook(fn)`: one optional async function. It also
  runs when the folder is already gone. A hook that throws is logged and the
  archive goes on.
- `src/server/terminals.js` returns `closeWorkspace(projectPath, workspaceId,
  reason)`: every terminal whose `projectPath` and `workspaceId` match is
  destroyed the way `terminals.destroy` does it (one shared local function),
  then the session sweep of D8 runs. Resolves `{ closed, killed }`. No match:
  resolves at once.
- `ptyManager.getShellPid(terminalId)`: the PTY's pid, which is its session id.
- `src/server/projects.js` takes `terminals` in `setup` and sets the hook;
  `src/server/index.js` passes it.
- `src/shared/procTable.js` (pure): `parseRows(psText, columns)`,
  `sessionMembers(rows, sessionIds)`, `treeRssKb(rows, rootPid)`.

**3 · The machine note.**

```
facts  = { cores, memoryGb, workers }            from os.availableParallelism / os.totalmem
note   = one paragraph: the machine, shared, "does not ask you to run or
         write tests", "if you run tests, a build or a type-check": at most
         <workers> workers, only the tests of touched files while working, a
         full run once at the end through `<command> -- <your command>`, may
         wait up to <minutes> minutes
```

- `src/shared/machineNote.js` (pure): `suggestWorkers(cores, totalBytes)`,
  `facts({ cores, totalBytes })`, `startNote(facts, { command, waitMinutes })`,
  `runHeader(facts)`, `withNote(prompt, note)` (the prompt itself when the
  note is empty).
- `src/server/machine.js`: `current()` reads the machine and resolves the
  command (`<server home>/bin/frame-server heavy` when installed, else
  `<node> <path>/src/server/heavyJob.js`); method `machine.note` →
  `{ note, cores, memoryGb, workers, command }`.
- Server Chief and server queue: `lead.js` gives `adapter.startNote`;
  `leadHost.startAgent` sends `withNote(prompt, adapter.startNote())`.
- Desktop: `workspaceManager.machineNote(workspaceId)` (the `provision`
  pattern: server location → connected link → `machine.note` with a 3 s
  timeout → `{ note }`, or `{ note: null }` for a local workspace, an older or
  unreachable server), behind a new channel `WORKSPACE_MACHINE_NOTE`.
  `dispatch()` asks only when the lane's workspace is not `main`, and injects
  `withNote(prompt, note)`.

**4 · The heavy-job command.** `frame-server heavy [--] <command> [args…]`
(one argument is run through `sh -c`).

```
print header (machine, suggested workers)                        → stderr
take the lock  <lock dir>/lock  { pid, childPid, uid, startedAt, command }
  held by a live pid → say who, wait (poll 2 s), up to the limit
  holder dead        → take it over
  limit reached / lock dir unusable → run anyway, say so
read oom_kill → run the job (stdio inherited) → sample ps each second
job ends → read oom_kill → memory verdict → advice → append record → release → exit with the job's code
```

- `src/shared/heavyJobRules.js` (pure): `parseCommand(argv)`,
  `lockVerdict(lock, { alive, now })`, `parseOomKills(text)`,
  `cgroupEventsPath(procSelfCgroup)`, `memoryVerdict({ code, signal,
  oomBefore, oomAfter })` → `confirmed | likely | null`, the wording
  (`waitingLine`, `ranAnywayLine`, `memoryAdvice(workers)`), `exitCodeFor`,
  `record(...)`, `trimRecords(lines)`.
- `src/server/heavyJob.js`: the runner. Lock folder
  `FRAME_HEAVY_LOCK_DIR` or `/tmp/frame-server-heavy` (mode 0777, so a dead
  holder of another user can be taken over); wait limit
  `FRAME_HEAVY_WAIT_SECONDS` or 600. SIGINT and SIGTERM go to the job and
  release the lock. The lock names the job's pid too, so a killed wrapper
  whose job still runs still holds it.
- Record, one JSON line in `<server home>/heavy-jobs.jsonl` (0600, kept to the
  last 500 lines): `{ at, command, cwd, durationMs, peakRssMb, exitCode,
  signal, memory, waitedMs, alone }`. Nothing is sent anywhere.
- Memory advice, printed after the job's own output: memory was the reason,
  do not run the same command again unchanged, use fewer workers than
  `<workers>` or run fewer test files.

## Files

- `scripts/install-frame-server.sh` — **Modified** — `OOMPolicy=continue` in the unit.
- `src/main/workspaceManager.js` — **Modified** — `setArchiveHook` and its call in `archive`; `machineNote(id)` and its IPC handler.
- `src/main/ptyManager.js` — **Modified** — `getShellPid(terminalId)`.
- `src/main/leadHost.js` — **Modified** — `startAgent` appends `adapter.startNote()`.
- `src/server/terminals.js` — **Modified** — `closeWorkspace` with the session sweep; one shared destroy.
- `src/server/projects.js` — **Modified** — takes `terminals`, sets the archive hook.
- `src/server/index.js` — **Modified** — passes `terminals` to projects, adds the machine part.
- `src/server/lead.js` — **Modified** — `adapter.startNote`.
- `src/server/machine.js` — **New** — the machine's facts, the command path, `machine.note`.
- `src/server/heavyJob.js` — **New** — the heavy-job runner.
- `src/server/bin/frame-server` — **Modified** — the `heavy` subcommand and its help line.
- `src/server/README.md` — **Modified** — the OOM policy, archive closing terminals, the note and the command.
- `src/shared/procTable.js` — **New** — pure `ps` table rules.
- `src/shared/machineNote.js` — **New** — pure note rules and wording.
- `src/shared/heavyJobRules.js` — **New** — pure heavy-job rules and wording.
- `src/shared/ipcChannels.js` — **Modified** — `WORKSPACE_MACHINE_NOTE`.
- `src/renderer/agentDispatch.js` — **Modified** — the note on a prompt to a server workspace's lane.
- `test/installScript.test.js` — **Modified** — the unit carries the policy after install and after an update over an old unit; a detached install has no unit; the real-systemd case reads the policy back.
- `test/procTable.test.js` — **New** — rows, session members, tree memory.
- `test/workspaceArchiveHook.test.js` — **New** — the hook runs on a clean archive, not on a dirty or head-off answer; a throwing hook does not stop the archive; no hook, no change.
- `test/serverTerminalsClose.test.js` — **New** — `closeWorkspace` closes only the matching workspace's terminals and announces them.
- `test/machineNote.test.js` — **New** — workers, facts, the note's required words, `withNote`.
- `test/serverMachine.test.js` — **New** — `machine.note` answers this machine's numbers and a command.
- `test/heavyJobRules.test.js` — **New** — lock verdicts, counters, memory verdict, exit codes, records.
- `test/heavyJob.test.js` — **New** — the command, run for real: header, exit code, two at once, wait limit, SIGKILL advice, the record.
- `test/leadHost.test.js` — **Modified** — a start with `startNote` sends the note; without it the prompt is unchanged.
- `test/serverArchived.test.js` — **Modified** — `machineNote` for a server workspace, a local one, an older server.
- `test/chiefStart.test.js` — **Modified** — `dispatch()` to a server workspace's lane appends the note; a local lane's prompt is unchanged.

## Footprint

- scripts/install-frame-server.sh
- src/main/workspaceManager.js
- src/main/ptyManager.js
- src/main/leadHost.js
- src/server/terminals.js
- src/server/projects.js
- src/server/index.js
- src/server/lead.js
- src/server/machine.js
- src/server/heavyJob.js
- src/server/bin/frame-server
- src/server/README.md
- src/shared/procTable.js
- src/shared/machineNote.js
- src/shared/heavyJobRules.js
- src/shared/ipcChannels.js
- src/renderer/agentDispatch.js
- test/installScript.test.js
- test/procTable.test.js
- test/workspaceArchiveHook.test.js
- test/serverTerminalsClose.test.js
- test/machineNote.test.js
- test/serverMachine.test.js
- test/heavyJobRules.test.js
- test/heavyJob.test.js
- test/leadHost.test.js
- test/serverArchived.test.js
- test/chiefStart.test.js

## Dependencies

None.

## Sequencing

1. Add `OOMPolicy=continue` to the unit in `scripts/install-frame-server.sh`,
   and extend `test/installScript.test.js`: the unit carries it after an
   install on a systemd host, an update over a unit without it rewrites it, a
   detached install writes no unit, and the real-systemd case reads the policy
   back from systemd.
2. Add `src/shared/procTable.js` (`parseRows`, `sessionMembers`, `treeRssKb`)
   with `test/procTable.test.js`.
3. Add `setArchiveHook` to `src/main/workspaceManager.js` and call it in
   `archive` after the dirty and head-off gates and before removal (also when
   the folder is gone), with `test/workspaceArchiveHook.test.js`.
4. Add `getShellPid` to `src/main/ptyManager.js` and `closeWorkspace` (shared
   destroy, session sweep on Linux) to `src/server/terminals.js`, with
   `test/serverTerminalsClose.test.js`.
5. Wire it: `src/server/projects.js` takes `terminals` and sets the archive
   hook; `src/server/index.js` passes `terminals`.
6. Add `src/shared/machineNote.js` (`suggestWorkers`, `facts`, `startNote`,
   `runHeader`, `withNote`) with `test/machineNote.test.js`.
7. Add `src/shared/heavyJobRules.js` with `test/heavyJobRules.test.js`.
8. Add `src/server/heavyJob.js` and the `heavy` subcommand in
   `src/server/bin/frame-server`, with `test/heavyJob.test.js`.
9. Add `src/server/machine.js` (`current`, `machine.note`) and register it in
   `src/server/index.js`, with `test/serverMachine.test.js`.
10. Server Chief and queue starts carry the note: `adapter.startNote` in
    `src/server/lead.js`, `startAgent` in `src/main/leadHost.js`, and the case
    in `test/leadHost.test.js`.
11. Desktop prompts to a server workspace carry the note:
    `WORKSPACE_MACHINE_NOTE` in `src/shared/ipcChannels.js`, `machineNote` and
    its handler in `src/main/workspaceManager.js` (case in
    `test/serverArchived.test.js`), and the block in
    `src/renderer/agentDispatch.js` (cases in `test/chiefStart.test.js`).
12. Document the four parts in `src/server/README.md`.
