# Frame Server

Frame Server runs your **server workspaces** on a machine you own: a Linux VPS, a Mac mini or a home server. Their terminals and agents run there and keep running while your laptop sleeps. Frame on your Mac connects over your own SSH and shows those workspaces in the same window as local ones.

Nothing runs as root, and nothing runs in Docker. Frame Server runs as your user, with your shell, your tools and your logins.

## Install from Frame (recommended)

1. Make sure `ssh <host> true` works **without a password prompt**. Frame runs SSH in batch mode, so keys, ssh-agent, `~/.ssh/config` and Tailscale SSH all work, but typed passwords and host-key questions do not.
2. In Frame, choose **File ▸ Add Server…**, pick the host and press **Connect**.
3. If Frame Server is not there, Frame says so. Press **Install Frame Server**. Frame then:
   - detects the server's platform (Linux x86_64 or aarch64);
   - has the server download the matching package from the GitHub release and verify its SHA-256. If the server cannot reach GitHub, Frame downloads the package and sends it over SSH;
   - unpacks it under `~/.frame-server/versions/<version>` and points `current` at it;
   - starts it as a systemd user service with linger, so it survives logout. Where systemd user services are not available, it starts a background process, and Frame restarts that process whenever it finds it stopped;
   - checks that the new version is running, then connects.
4. After connecting, the dialog shows a **server check-up**:
   - Claude Code / Codex installed and signed in;
   - GitHub CLI signed in;
   - git;
   - whether Frame Server keeps running after logout.

   Every missing item comes with the command to run on the server.

A Frame running **from source** (development) cannot use a release package. Instead it sends `git archive HEAD` and the server builds it with its own Node 18+. If build tools are missing, Frame names the command to install them.

## Updates and rollback

- When Frame is newer than the server, the dialog offers **Update Frame Server**. If agents are running on the server, Frame lists them and asks before updating, because an update restarts Frame Server and ends its terminals. Claude Code and Codex sessions come back by themselves (see [After a restart](#after-a-restart)); other programs do not.
- A new version that does not start is rolled back automatically.
- **Roll back to <version>** returns to the previous installed version. The last three versions are kept.
- A Frame and a Frame Server that speak different protocols cannot connect. Frame then offers the update, and nothing else.

## After a restart

Frame Server's terminals end with it: on an update, a reboot or a crash. When it starts again it brings back, with no desktop connected:

- the Claude Code and Codex sessions that were running, each with its conversation, in the terminal's project, workspace and folder;
- each project's running Chief, with its conversation, Frame's tools and its send mode.

It opens the terminals at once and resumes one session after the other, Chiefs first. It only resumes: no prompt is sent, no question is answered, and the queue is not started. An agent that was in the middle of a turn waits for you. Codex may still show that turn as "Working"; nothing is running, press Esc.

Not brought back: sessions you exited or whose terminal you closed, sessions of archived or missing workspaces, sessions with no message yet, and other programs. A session that cannot be resumed leaves a normal terminal; for the Chief, **Start Chief** is there.

If Frame Server ends unexpectedly three times within an hour, it stops resuming by itself. The terminals open with the resume command typed but not run, so press Enter in the ones you want; **Start Chief** continues the Chief's conversation. A clean stop, an update or an hour without a crash ends this.

Limits:

- A session is resumed with `claude --resume` or `codex resume` and the default options. Flags you started it with (such as a permission mode or a model) are not repeated.
- After `/new` in Codex, in a folder where several Codex sessions ran, the earlier conversation may come back.
- A `CLAUDE_CONFIG_DIR` or `CODEX_HOME` that is set only in your shell profile is not seen by Frame Server.
- The first update from a version without this feature brings nothing back: that version did not record its sessions.

## Install without the desktop

```bash
curl -fsSL https://github.com/kaanozhan/Frame/releases/latest/download/install-frame-server.sh | bash
```

The script installs the latest release with the same layout and service. Then use the `frame-server` command (`~/.frame-server/bin/frame-server`):

| Command | What it does |
|---|---|
| `frame-server status [--json]` | installed versions, current and previous, service mode, running state |
| `frame-server logs` | the last lines of the server log |
| `frame-server update [VERSION]` | install VERSION (default: the latest release) |
| `frame-server rollback` | switch back to the previous version |
| `frame-server install-service` | (re)create the service for the current version and start it |
| `frame-server run` | run in the foreground (what the service runs) |
| `frame-server heavy [--] COMMAND…` | run a full test suite, a build or a type-check while no other heavy job runs on the machine (see [Memory and test load](#memory-and-test-load)) |

Installer options for special cases are `--package-file FILE --checksum HEX`, `--from-source FILE --version V`, `--service systemd|detached|none` and `--home DIR`. See the header of `scripts/install-frame-server.sh`.

## Requirements on the server

- Linux x86_64 or aarch64 with **glibc 2.28 or newer** — the floor of the bundled Node 20. That is Debian 10+, Ubuntu 20.04+, RHEL / Rocky / Alma 8+, Fedora, and Amazon Linux 2023. Packages are built on glibc 2.28 and tested on Rocky Linux 8, Debian 11 and Ubuntu 20.04. Amazon Linux 2, CentOS 7 and musl systems (Alpine) are not supported; the installer stops with exit code 14 and says why. A macOS server works with the manual install below.
- `curl` or `wget`, `tar`, and `sha256sum` or `shasum`. Packages bundle Node 20 and a prebuilt `node-pty`, so no compiler is needed.
- The agent CLIs you use, installed and **signed in on the server as your user**. Frame never handles model credentials.
- Git access to your repositories, through an SSH key or `gh auth setup-git`, because the server clones from your remote.
- For "keeps running after logout": `loginctl enable-linger $USER`. This may need root once.

## Specs in server workspaces

A spec written in a server workspace lives in that worktree and rides its branch, as it does locally. Frame lists it on the Specs board with the workspace's chip (`name · host`), opens it, and runs New Spec, Plan, Tasks and Implement for it on the server:

- **Staging on the server.** Frame Server builds the command's prompt from its own templates and writes it under the worktree's `.frame/runtime/prompts/`. Before that it puts Frame's hook scripts, command templates and spec index (`.frame/bin`, `.frame/runtime/commands`, `.frame/index`, all gitignored) into the clone and the worktree, so the agent there gets the same hooks as locally. The templates follow the server's version; Connect offers an update when it differs from the desktop.
- **Task state** of a server spec lives in the server clone's `.frame/tasks.json`, never on the branch. The spec card shows its progress; once the branch is merged and pulled on the Mac, the tasks are imported as completed.
- **Live updates.** The server watches each listed worktree's `.frame/specs/` and tells the desktop when a status, plan or report changes.
- **Offline.** The board keeps the spec's last known name, marked offline, and opening it says the host is offline.
- **Not yet.** Renaming or deleting a server spec from the desktop. Projects in `local` git-sharing mode (Frame files kept out of git) cannot run specs on a server, because an uncommitted spec would be lost with the workspace.

Methods: `specs.list`, `specs.get`, `specs.report`, `specs.status` (phase, implement mode and flow mode only), `specs.stage`, `specs.watch` / `specs.unwatch`; event `specs.changed { root }`. Every call names a server project and one of its workspaces (or the clone itself); anything else is refused.

## Memory and test load

Frame Server itself is light. A server runs out of memory in short bursts, when several agents run tests at the same time. Four things keep a burst small and its damage local.

- **An overflow stays with the process that overflowed.** The server, its terminals, their agents and their tests are one systemd service. The unit sets `OOMPolicy=continue`, so when the kernel kills one process for memory, systemd leaves the rest running. Without it one killed test stopped the server and every terminal. systemd older than 243 ignores the line, and a server run as a background process has no unit; both behave as before. An existing server gets the line with its next update from the desktop. A hand-run `frame-server update` runs the installer of the version that was installed, so there the new unit is written by the next `frame-server install-service` or the next update from the desktop.
- **Archiving a workspace closes its terminals on the server.** Frame Server closes them itself, before the folder goes, whether or not a desktop is connected. On Linux it then waits up to two seconds and kills what is still left of those terminals' sessions. An archive that answers "uncommitted changes" or "commits no branch holds" closes nothing.
- **An agent is told about the machine.** Every prompt Frame sends to an agent in a server workspace ends with a short note: the machine's cores and memory, that other agents share it, the most workers to use, and the command below. The numbers are read from the machine: half the cores, and no more than one worker per 2 GB of memory. The note applies *if* the agent runs tests, a build or a type-check, and says that it does not ask for tests to be run or written. It is never written into a project file. A terminal you open by hand gets no note, and neither do agents on your own computer.
- **`frame-server heavy` runs one heavy job at a time.** An agent wraps a full test run, a build or a type-check in it:

  ```bash
  ~/.frame-server/bin/frame-server heavy -- npm test -- --maxWorkers=2
  ~/.frame-server/bin/frame-server heavy 'npm run build && npm run typecheck'
  ```

  It prints the machine and the suggested workers first, then waits while another heavy job runs on the machine, for any user. After the wait limit it runs anyway and says that it does not have the machine to itself. The job keeps its own output and exit code; the command's own lines start with `frame-server heavy:` and go to stderr. When the job was killed for memory, the command says so and what to change before the next run, so the failure is not taken for a broken test.

  | Setting | Meaning |
  |---|---|
  | `FRAME_HEAVY_WAIT_SECONDS` | how long to wait for the machine; default 600. `0` means do not wait. |
  | `FRAME_HEAVY_LOCK_DIR` | where the lock lives; default `/tmp/frame-server-heavy`, shared by every user of the machine |

  Each run adds one line to `~/.frame-server/heavy-jobs.jsonl`: the command, its folder, duration, peak memory, exit code or signal, whether memory killed it, how long it waited and whether it ran alone. The file is cut back to its last 500 runs once it passes 1,000, is readable only by you, and is sent nowhere.

Method: `machine.note` → `{ note, cores, memoryGb, workers, command, waitMinutes }`.

## Security

- **Access is your SSH.** Frame stores no SSH passwords or keys and runs your own `ssh`.
- **A private socket, no port.** Frame Server listens on the Unix socket `~/.frame-server/server.sock` (folder 0700, socket 0600), so no other user on the server can connect to it or take its place while it is down, and two users on one host do not clash. Frame forwards to it with `ssh -L <local socket>:<server socket>`, which needs `AllowStreamLocalForwarding yes` in the server's sshd (the OpenSSH default); Frame names the setting when it is off. `--port N` (with `--bind <address>`, which prints a warning) listens on TCP instead for manual setups.
- **Token.** A random 256-bit token is created on first run in `~/.frame-server/token` (mode 0600) and is required on every connection. To rotate it, delete the file and restart.
- **No browsers.** Connections that carry a browser `Origin` are refused.
- **Verified packages.** A package is installed only after its SHA-256 matches the release's checksum file. A failed or partial download never replaces a working version.

## Files

| Path | What |
|---|---|
| `~/.frame-server/versions/<v>/` | installed versions (`node/`, `app/`, `bin/frame-server`, `VERSION`) |
| `~/.frame-server/current`, `previous` | symlinks to the running and the previous version |
| `~/.frame-server/bin/frame-server` | the `frame-server` command |
| `~/.frame-server/token`, `connection.json` | access token and, while running, socket path (or port), token and version (both 0600); `server.sock` is the socket itself (0600) |
| `~/.frame-server/session-restore.json`, `session-boot.json` | the sessions to bring back after a restart, and whether the last run ended cleanly |
| `~/.frame-server/server.log` | log when running as a background process (systemd: `journalctl --user -u frame-server`) |
| `~/.frame-server/heavy-jobs.jsonl` | one line per `frame-server heavy` run: duration, peak memory, how it ended (0600, cut back to the last 500 runs past 1,000) |
| `/tmp/frame-server-heavy/lock` | held while a heavy job runs; shared by every user of the machine |
| `~/.config/systemd/user/frame-server.service` | the user service |
| `~/frame/projects/<repo>` | the server's clone of each project |
| `~/frame/workspaces/<repo>/<name>` | server workspaces (git worktrees) |

## Manual install (fallback)

If you would rather not use packages, for example on a macOS server or to run a branch, run from a checkout:

```bash
git clone https://github.com/kaanozhan/Frame.git ~/frame-server/Frame
cd ~/frame-server/Frame
npm ci --omit=dev --ignore-scripts   # skip Electron and its rebuild step
npm rebuild node-pty                 # needs build-essential and python3
node src/server/index.js --help
```

Run `node src/server/index.js` under your own service manager. Frame connects to a server started this way and leaves it alone if its version matches. It offers the managed install when Frame is newer.
