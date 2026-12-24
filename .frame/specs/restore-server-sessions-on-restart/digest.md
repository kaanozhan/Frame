---
keywords: frame server, restart, restore, resume, chief, claude, codex, update, reboot, crash loop, session probe
related: restore-ai-sessions-on-relaunch, lead-agent, multi-server-connections, server-workspaces, server-hardening, work-queue
---
When Frame Server starts again (update, reboot, crash) it brings back, with no desktop connected, the Claude Code and Codex sessions that were running and each project's Chief: same conversation, same project, workspace and folder. `src/server/restore.js` opens every terminal in the tick the socket is won, then resumes one session at a time, Chiefs first, by typing the resume command. The record is the desktop's own (`sessionRestore` / `sessionRestoreStore`), kept in the server's home. Because a server often has no SessionStart hook, `sessionProbe.js` also reads the CLIs' files every 5 s.
Why this path: opening all terminals before serving means a desktop only adopts them, so nothing appears twice and no second Chief is started. Codex names its session nowhere while it runs, so its rollout is matched by folder and start time, and left out when it cannot be told: a wrong conversation is worse than none. An ended session leaves the file 3 s late, because a service manager stops the agents together with the server.
Rules for future work: restoring only resumes; it never sends a prompt, answers, or starts the queue, and Chief notes are held meanwhile (`leadHost.holdNotes`). A restored Chief goes through `leadHost.startChief`, never a plain `claude --resume`. Three unclean ends within an hour stop the automatic resume (`restoreRules.nextBoot`); commands are then typed, not run. The desktop calls `sessionRestore.init()` with no options and its file must not change.
Gaps: CLI flags are not repeated; Codex after `/new` in a folder it shared may resume the earlier thread; custom desktop tab names are the desktop's and are not kept; systemd, a real reboot and Linux were not run.

Chain: spec.md → plan.md → tasks.md → outcome.md
