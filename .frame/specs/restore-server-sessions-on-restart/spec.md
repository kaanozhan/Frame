---
keywords: frame server, restart, session restore, resume, chief, codex resume, crash loop, systemd, reboot
related: restore-ai-sessions-on-relaunch, lead-agent, server-hardening, server-memory-and-test-load, work-queue, server-install-update, server-workspaces
---

# Restore server sessions on restart

## Problem

On a Frame Server the project's Chief and every AI agent run in PTYs owned by
the frame-server process. Closing Frame on the Mac or losing the connection is
fine: they keep running and are adopted again. When frame-server itself
restarts (an update, a machine reboot, a crash) every terminal ends and nothing
brings the sessions back. The Chief shows Start Chief with its conversation
gone, and each agent has to be found and resumed by hand.

The server is meant to run 24/7, so this happens when nobody is watching. An
update is offered with every Frame release, and the update dialog warns that it
ends the agents, so users put updates off.

The desktop already does this for its own sessions
(`restore-ai-sessions-on-relaunch`, and commit 3adb8302 for the local Chief).
The server does not: its `sessionRestore` is never initialised, and what the
desktop relies on to learn which conversation runs where, a SessionStart hook
in the project's settings, is often absent on a server (local sharing mode; the
Codex hook lives in `CODEX_HOME` and needs the user's trust).

## Goal

After frame-server restarts, the server itself, with no desktop connected:

- reopens a terminal for every Claude Code and Codex session that was running
  and resumes the same conversation, in the same project, workspace and folder;
- brings each project's Chief back in its Chief terminal, with the same
  conversation, connected to Frame's tools, in its saved send mode;
- does so gently (one session at a time) and safely (a server that keeps
  crashing stops resuming).

A desktop that connects at any moment sees each session once.

## Constraints

- **C1 · No autonomy.** Restoring never starts the queue, sends a prompt or a
  note to an agent or a Chief, or answers a question.
- **C2 · Teardown is not a close** (`restore-ai-sessions-on-relaunch`). Only a
  user closing the terminal, leaving the CLI or the shell exiting ends a
  session. A stopping, killed or rebooting server never does.
- **C3 · A plain `claude` typed in the Chief terminal is not the Chief**, and a
  Chief is never reopened as an ordinary terminal (`lead-agent` D11 as reversed
  on 2026-12-24).
- **C4 · One Chief per project and machine**, enforced where the PTYs live.
- **C5 · Desktop behaviour is unchanged**: its own restore, and closing and
  reopening Frame with a server connected. Files under `~/.frame` are not used
  by the server for this.
- **C6 · Versions differ.** An older desktop works with the new server, and the
  new desktop with an older server. No protocol bump.
- **C7 · Never write the user's global CLI configuration on the server** to
  learn about sessions.
- **C8 · No new dependency.** Linux and macOS, systemd or a plain process.
- **C9 · Terminal ids of an earlier boot name no terminal** (`server-hardening`
  T3): a resumed Chief must list terminals before using an id.

## Success Criteria

- **S1** When frame-server is stopped cleanly, killed, or its machine reboots,
  then the next start resumes the Claude Code and Codex sessions that were
  running, each with the same conversation in the same project, workspace and
  folder, with no desktop connected.
- **S2** When a server Chief was running, then exactly one Chief per project
  comes back with the same conversation, connected to Frame's tools, in the
  send mode it had.
- **S3** When sessions are restored, then no prompt, note or answer is sent and
  the queue is not started. A queue item whose agent came back stays tied to
  that agent's new terminal.
- **S4** When the user had exited or closed a session, or its project,
  workspace or folder is archived or gone, then it is not restored.
- **S5** When a resume fails, then a usable shell is left in that terminal, and
  for the Chief the Start Chief overlay.
- **S6** When a desktop connects before, during or after the restore, then it
  shows each session and each Chief once.
- **S7** When the server crashes again and again, then it stops resuming by
  itself; the sessions stay one key press away and are not forgotten.
- **S8** When many sessions come back, then they start one after another.
- **S9** When the user updates a server that can restore, then the dialog says
  what comes back and what does not; for an older server it says what it says
  today.
- **S10** When the user presses Start Chief while the Chief is being brought
  back, then no second session starts.

## Out of Scope

- Plain shells, dev servers and other programs. Only the two CLIs resume.
- Continuing an interrupted turn. The conversation comes back at its prompt.
- Restarting a session with the flags it was started with (permission files,
  `--dangerously-skip-permissions`). As on the desktop, a resumed session asks
  for permissions again.
- Custom terminal names in the desktop after a server restart.
- Changing the systemd unit or the installer.
