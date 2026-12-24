---
keywords: frame server, memory, oom, systemd, test load, jest workers, heavy job, archive, terminals
related: server-install-update, server-hardening, server-workspaces, workspaces, workspace-hardening, chief-delegation-without-the-queue
---

# Frame Server memory overflow containment and test load

## Problem

A resource analysis of one Frame Server (2026-12-20, a 4-core Linux host with
7.6 GB and no swap, shared by two users) found that the server itself is light
(64–90 MB) and that RAM runs out in short bursts caused by tests running at
the same time. Three things make those bursts expensive:

- **One overflow ends everything.** Frame Server, every terminal, every agent
  and every test run inside one systemd user service. Its unit
  (`scripts/install-frame-server.sh` `write_unit`) sets no OOM policy, so when
  the kernel kills any process of the service, systemd stops the whole
  service. `Restart=on-failure` brings the server back empty. This happened
  twice on 2026-11-23 (`Failed with result 'oom-kill'`).
- **An archived workspace can leave processes behind.** The server's
  `workspaces.archive` removes the folder; the terminals are closed by the
  desktop (`src/renderer/workspaceSection.js`). If the desktop is not
  connected at that moment, the terminals and their agents keep running on the
  server and keep their RAM. A restart that closed 12 old terminals freed
  about 700 MB.
- **Agents do not know the machine is shared.** An agent runs the full test
  suite with the tool's default parallelism, whenever it likes. Measured on a
  small mobile project: one Jest run peaks at 1,255 MB with 3 workers and
  830 MB with 2, with no loss of time. Two agents running the suite at once
  with 3 workers reached 2,263 MB and both failed the same test on a timeout;
  the code was sound. An agent takes such a failure for a real one and starts
  "fixing" it. A test killed for memory only says "Killed", so the agent tends
  to run the same command again.

Tests are the largest consumer in every hosting model discussed for the
server, so this is also the first step toward sizing machines later.

## Goal

- **An overflow stays with the process that overflowed.** The service unit
  tells systemd to carry on when the kernel kills one of its processes. The
  server, the other terminals and their agents keep running. Existing installs
  get it with their next update.
- **The server closes an archived workspace's terminals itself**, before the
  folder goes, whether or not a desktop is connected. The desktop's own close
  stays as it is.
- **An agent Frame starts on a server is told about the machine**, in the
  starting prompt Frame sends: its cores and memory, that it is shared with
  other agents, and how many workers to use at most. The numbers come from
  the machine, not from a constant.
- **The note is conditional and about heavy jobs, not about tests.** It
  applies *if* the agent runs tests, a build or a type-check: only the tests
  of the files it touched while working, a full run once at the end, through
  the command below. It says in words that it does not ask the agent to run
  or write tests. Frame does not detect whether the project has tests.
- **A command for heavy jobs** that an agent wraps a full test run, a build or
  a type-check in. It lets one heavy job run on the machine at a time and
  makes the next one wait, up to a limit; past the limit the job runs anyway
  and the command says so. When the job is killed for memory it says so, and
  says what to change before running it again. It records each run's peak
  memory and duration on the server.
- **The command repeats the machine note in its own output**, at the start of
  every run: the machine and the suggested number of workers. The agent reads
  it at the moment it matters, also after its conversation was compacted.

## Constraints

- **One installer, tested by running it** (server-hardening). The unit change
  goes in `scripts/install-frame-server.sh`; `test/installScript.test.js` is
  extended. No function that prints progress is called inside `$(…)`.
- **An update restarts Frame Server and ends its terminals**, and the desktop
  names running agents and asks first (server-install-update). This spec adds
  no restart of its own; the unit change takes effect with the update the
  user already confirms.
- **`OOMPolicy` needs systemd 243 or newer.** Older systemd ignores the line.
  A server started as a detached process has no unit. Both keep today's
  behaviour, and nothing fails because of it.
- **Archive rules stand** (workspaces, workspace-hardening): never an
  auto-commit, never a worktree removed without `headState`, the branch is
  kept. A dirty or head-off answer must not close any terminal.
- **`workspaceManager` is shared by the desktop and the server**
  (server-workspaces). A local workspace's archive on the desktop keeps its
  behaviour.
- **Nothing machine-specific is written to a tracked project file.** What the
  agent is told must not show as the agent's changes
  (chief-delegation-without-the-queue).
- **The agent commits and never pushes; Frame never handles model
  credentials.** Unchanged.
- **Frame Server sends no analytics.** The recorded peaks stay on the server.
- **CLI-agnostic.** The note travels in the starting prompt and in the
  command's output, and the command works without Claude Code hooks, so Codex
  gets both. A terminal the user opens by hand gets no note (decided
  2026-12-24; a hook or a rules file can cover it later).
- **Frame Server only** (decided 2026-12-24). Agents started on the Mac get no
  note. The analysis measured a server, and the scope stays small.
- **A waiting heavy job never waits forever** (decided 2026-12-24). A stuck
  job must not hold every other agent on the machine.
- **No new dependency.**

## Success Criteria

- When a test in one server terminal is killed by the kernel for memory, then
  Frame Server stays up, the desktop stays connected, and the other terminals
  and their agents keep running.
- When a server on an older version is updated, then its service unit carries
  the new policy afterwards.
- When the server runs systemd older than 243, or as a detached process, then
  install, update and start work as before.
- When a server workspace with running terminals is archived while no desktop
  is connected to finish the close, then no process of that workspace is left
  on the server.
- When archive answers that the workspace is dirty or holds commits no branch
  has, then its terminals are still running.
- When Frame starts an agent on a server for a task or a spec, then what the
  agent receives names the machine's cores and memory, a maximum number of
  workers, and the heavy-job command.
- When that note is read, then it is conditional ("if you run tests, a build
  or a type-check") and says it does not ask for tests to be run or written.
- When Frame starts an agent on the Mac, then its prompt is unchanged.
- When the heavy-job command starts a job, then its first lines name the
  machine and the suggested number of workers.
- When two agents run the heavy-job command at the same time, then the second
  waits until the first ends, and both run.
- When the running job does not end within the wait limit, then the waiting
  job runs anyway and its output says it did not get the machine to itself.
- When a job run through the command is killed for memory, then the agent
  reads that memory was the reason and what to change, not only "Killed".
- When a job run through the command ends, then its peak memory and duration
  are recorded on the server.
- When `git status` is read in the workspace after such a start and run, then
  none of the above shows as a change.

## Out of Scope

- Each terminal in its own systemd scope, and showing a workspace's RAM on
  the desktop.
- Memory limits per terminal or per workspace.
- Stopping idle agents and resuming them.
- Adding swap, or anything else that needs root on the server.
- Enforcing the test rules (hooks, CPU pinning, environment limits).
- The machine note for hand-opened terminals (a session-start hook or an
  untracked rules file), and for agents on the Mac.
- Detecting whether a project has tests.
- Smaller server packages.
- Running tests on another machine; hosted machines and their pricing.
- Letting the Chief start a research agent in the main checkout.
