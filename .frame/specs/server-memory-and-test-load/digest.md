---
keywords: frame server, memory, oom, systemd, test load, jest workers, heavy job, archive, terminals
related: server-install-update, server-hardening, server-workspaces, workspaces, workspace-hardening, chief-delegation-without-the-queue
---
A Frame Server no longer loses everything to one memory overflow, and agents on it are told the machine is shared. Four parts:

- **Unit:** `write_unit` in `scripts/install-frame-server.sh` writes `OOMPolicy=continue`. No version check (systemd < 243 ignores the key), no new restart: the desktop streams its own installer, so the line lands with the next update. A hand-run `frame-server update` uses the old installer; `install-service` fixes it.
- **Archive:** `workspaceManager.setArchiveHook`, called in `archive` after the dirty and head-off gates and before removal. Only `src/server/projects.js` sets it, to `terminals.closeWorkspace`, which closes the workspace's terminals and on Linux kills what is left of their sessions after 2 s (`sweepSessions`, `src/shared/procTable.js`). Rejected: closing in the server's `workspaces.archive` handler, which cannot know a dirty or head-off answer is coming.
- **Machine note:** `src/shared/machineNote.js` (workers = min(cores/2, GiB/2), at least 1) and `src/server/machine.js` (`machine.note`). It reaches agents by two doors: `agentDispatch.dispatch()` asks through `workspaceManager.machineNote` (3 s limit) for a server terminal in a workspace, and `leadHost.startAgent` uses `adapter.startNote`, which only `src/server/lead.js` has. Rejected: building it into `specs.stage` / the task list, and into the shared `agentRunPrep`.
- **`frame-server heavy`:** `src/server/heavyJob.js` + `src/shared/heavyJobRules.js`. One machine-wide lock in `/tmp/frame-server-heavy` (across users), a 10-minute wait then "runs anyway", peak memory from `ps` each second, records in `~/.frame-server/heavy-jobs.jsonl`.

Rules for later work:
- The note is appended on the **same line** (`withNote`): a prompt typed outside bracketed paste turns a line break into a key press.
- A dirty or head-off archive answer must never close a terminal; anything new at archive time goes through the hook.
- `closeWorkspace` never targets `main` (the Chief lives there) or a home terminal.
- Mac prompts stay byte-identical: the renderer asks only for a `srv-` terminal id, and the desktop's lead adapter has no `startNote`.
- The heavy lock counts as held while the wrapper **or** its job lives; it must never block for good (dead holder taken over, unusable lock means run).
- Not verified here: a real kernel OOM kill (the `confirmed` verdict, and the service surviving it) and the session sweep on a real Linux host. Both are field checks.

Chain: spec.md → plan.md → tasks.md → outcome.md
