<p align="center">
  <img src="assets/icon.png" alt="Frame" width="96" />
</p>

<h1 align="center">Plan, run and ship with a team of coding agents.</h1>

<p align="center">Frame is an open-source desktop workspace for <b>Claude Code</b> and <b>Codex</b>.</p>

<p align="center">
  <a href="https://github.com/kaanozhan/Frame/releases/latest">Download</a>
  &nbsp;·&nbsp;
  <a href="https://frame.cool">frame.cool</a>
  &nbsp;·&nbsp;
  <a href="https://frame.cool/blog/">Blog</a>
  &nbsp;·&nbsp;
  <a href="#self-hosted">Self-hosting</a>
</p>

<p align="center">
  <a href="https://github.com/kaanozhan/Frame/releases"><img src="https://img.shields.io/github/v/release/kaanozhan/Frame?color=38946e" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/kaanozhan/Frame?color=38946e" alt="License"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20app%20%7C%20Linux%20server-38946e" alt="Platform: macOS app, Linux server">
</p>

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="assets/readme/multi-agent.svg" width="24" height="24" alt=""><br>
      <b>Multi-agent</b><br>
      Claude Code and Codex side by side, a workspace and branch each.
    </td>
    <td width="33%" valign="top">
      <img src="assets/readme/chief.svg" width="24" height="24" alt=""><br>
      <b>Chief agent</b><br>
      One lead agent watches every terminal and hands out the work.
    </td>
    <td width="33%" valign="top">
      <img src="assets/readme/spec-driven.svg" width="24" height="24" alt=""><br>
      <b>Spec-driven</b><br>
      Specs become the plan, then the memory every new session starts with.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="assets/readme/self-hosted.svg" width="24" height="24" alt=""><br>
      <b>Self-hosted</b><br>
      Agents run on your own Linux server and keep going when the laptop closes.
    </td>
    <td width="33%" valign="top">
      <img src="assets/readme/own-keys.svg" width="24" height="24" alt=""><br>
      <b>Your own keys</b><br>
      The Claude Code and Codex logins you already have. No account, no proxy, no markup.
    </td>
    <td width="33%" valign="top">
      <img src="assets/readme/open-source.svg" width="24" height="24" alt=""><br>
      <b>Open source</b><br>
      Apache-2.0, with everything Frame writes as plain files in your repo.
    </td>
  </tr>
</table>

<p align="center">
  <img src="assets/demo.gif" alt="Frame: Claude Code and Codex running side by side, then sessions, specs and tasks" width="860" />
</p>

---

## Get started

1. **Download Frame** for macOS (Apple Silicon) from
   [Releases](https://github.com/kaanozhan/Frame/releases/latest).
2. **Have an agent ready.** Install [Claude Code](https://claude.ai/claude-code)
   or [Codex CLI](https://github.com/openai/codex) and sign in. Frame runs the
   CLIs you already use.
3. **Open a project folder.** Frame offers to set it up: rules, notes, tasks
   and specs go into `.frame/`, and you choose whether that folder is shared
   with the repo or kept local to you.
4. **Start working.** `⌘K` starts an agent in the current workspace. `⌘⇧N`
   creates a new workspace on its own branch.

You also need `git`. Pull requests, checks and issues use the
[`gh`](https://cli.github.com) CLI when it is installed.

---

## Multi-agent

Every workspace is a branch with its own git worktree, kept outside your repo,
and its own terminals. Run Claude Code in one, Codex in another and a plain
shell beside them, in tabs or a grid of up to nine real terminals.

- **Review before you ship.** `⌘⌥R` lists every file the workspace changed
  since its base, with split or unified diffs. Comment on lines and send the
  comments to the agent.
- **Push and open a pull request** from the workspace (`⌘⌥P`). Its row shows
  uncommitted and unpushed work, the PR and its checks.
- **Sessions come back.** Quit and relaunch Frame, and your Claude Code and
  Codex sessions resume where they were.
- **GitHub beside your agents.** Issues, pull requests and branches in the
  same window.

## Chief agent

Every project gets a **Chief**: a pinned Claude Code session that can see every
terminal on its machine. You talk to the Chief instead of ten terminals.

- **It sees the work.** It reads each agent's screen and status: working,
  waiting on you, done.
- **It acts for you.** It sends instructions to agents, answers their
  permission prompts and questions, and creates and delegates new tasks.
- **It works through a queue.** Queue tasks and specs, and the Chief starts
  each one in its own worktree and branch, watches it and marks it for review.
  Agents never push: Frame pushes and opens the pull request when you click.
- **You decide how much it does alone.** In user-guided mode (the default),
  every send and every answer waits for your approval on a card. In full auto
  it goes ahead and tells you. An answer that would leave a lasting
  permission, such as "always allow", always asks you first.

A server has its own Chief, so the work goes on while your laptop is closed.

## Spec-driven

For work that won't fit in one session, Frame ships a spec workflow. Each spec
is four markdown files:

```
.frame/specs/<slug>/
  spec.md      what we're building
  plan.md      how we'll build it
  tasks.md     the work, in order
  outcome.md   what actually shipped
```

Describe what you want and the agent drafts the spec. In Claude Code,
`/spec.plan` writes the plan, `/spec.tasks` breaks it into tasks and
`/spec.implement` works through them. After each task the agent adds a few
sentences to `outcome.md`: what shipped, what changed from the plan, what to
follow up.

Plans tell you intent and code tells you reality. `outcome.md` keeps the story
between them, written while the agent still remembers it.

### The memory every session starts with

| File | Purpose |
|------|---------|
| `.frame/AGENTS.md` | Project rules and instructions |
| `.frame/PROJECT_NOTES.md` | Decisions and context that persist across sessions |
| `.frame/tasks.json` | Tasks with status, context and acceptance criteria |
| `.frame/specs/` | Specs, plans, tasks and outcomes |

Claude Code loads `.claude/rules/frame.md`, a copy Frame keeps in sync with
`.frame/AGENTS.md`. Codex gets the same rules through Frame's session-start
hook. No launch flags, no wrappers.

**Git commits are the anchor.** A commit is the one moment you know something
real was finished, so that is when tasks and notes are brought up to date. The
next session reads them first. Commit often: small commits keep the context
accurate.

New projects start with spec-driven development on. Project Settings →
Workflow turns it off, and your specs stay on disk.

> **Upgrading from an older Frame:** update Frame before pulling a repository
> that was migrated to `.frame/`. Older versions look for the files at the
> project root and report the project as empty.

## Self-hosted

Put a workspace on **your own Linux server**. Its terminals and agents run
there and keep running when you close your laptop. Open Frame again and you
are back in the same live sessions, with the screen as the agent left it.

- **Your machine, your SSH.** Frame Server listens only on localhost and
  accepts connections only through an SSH tunnel with a private token. Nothing
  goes through a Frame cloud.
- **Installed and updated from the app.** Add a server with `⌘⌥N`. Frame
  connects over SSH, installs Frame Server (linux-x64 and linux-arm64), checks
  the download and keeps it running, as a systemd user service where
  available. A failed update rolls back on its own. A check-up lists anything
  missing on the server (an agent CLI, `git`, `gh`) and opens a terminal with
  the fix typed in.
- **Send a project in one step.** Frame sends the project's committed git
  history. Uncommitted changes and secrets stay on your Mac. Files git doesn't
  carry, such as `.env`, go only if you pick them.
- **Same workflow as local.** File tree, changes, review, push, pull requests,
  update from base, specs, tasks, the queue and the Chief all work on the
  server.
- **Many servers.** Connect as many as you like. Each workspace shows its
  host, and an offline server says so instead of quietly falling back to your
  Mac.

Requirements: a Linux server (x86_64 or arm64, glibc 2.28+) you can reach with
an SSH key, with Claude Code or Codex installed. To install Frame Server by
hand:

```bash
curl -fsSL https://github.com/kaanozhan/Frame/releases/latest/download/install-frame-server.sh | bash
```

## Your own keys

Frame starts the `claude` and `codex` CLIs as they are, signed in the way you
already use them: a Claude plan or an Anthropic API key, a ChatGPT plan or an
OpenAI API key.

- **No Frame account.** There is nothing to sign up for.
- **No proxy.** Model traffic goes from the CLI straight to Anthropic or
  OpenAI. Frame does not store your keys and adds no markup.
- **On a server, the server's login.** Agents on Frame Server use the CLI
  login on that machine.

## Open source

Frame is Apache-2.0. Everything it writes is markdown and JSON under `.frame/`,
plus `.claude/rules/frame.md`.

- **Files over databases.** Any tool can read them without Frame, any teammate
  can grep them, git versions them and pull requests review them.
- **Your root stays yours.** An existing `CLAUDE.md`, `AGENTS.md` or
  `.cursorrules` is never read, moved or replaced.
- **Leaves no trace.** Remove Frame and nothing it wrote stays behind.

---

## Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| `⌘K` | Start an agent |
| `⌘⇧N` | New workspace |
| `⌘⌥R` | Review changes |
| `⌘⌥P` | Create pull request |
| `⌘⌥N` | Add server |
| `⌘⇧T` / `⌘⇧W` | New / close terminal |
| `⌘⇧S` | Specs |
| `⌘⇧D` | Tasks |
| `⌘⇧P` | Command palette |
| `⌘⇧K` | All shortcuts |

## Build from source

Requires Node.js 20+.

```bash
git clone https://github.com/kaanozhan/Frame.git
cd Frame
npm install
npm run dev
```

`npm test` runs the test suite. `npm run typecheck` runs the TypeScript checker over the JavaScript and fails when a file gains type errors; the errors the code already had are counted per file in `scripts/type-baseline.json`, and that count may only go down. `npm run verify` runs both and is the check to pass before a pull request.

## Tech stack

| Part | Technology |
|------|-----------|
| Desktop app | Electron |
| Terminals | xterm.js, node-pty |
| Bundler | esbuild |
| UI | HTML, CSS, JavaScript |
| Frame Server | Node.js, reached over an SSH tunnel |

## Roadmap

- [ ] Talk to your Chief from a browser or phone, through your own server

## Contributing

1. Fork the repo
2. Create a feature branch: `git checkout -b feature/your-feature`
3. Commit: `git commit -m 'Add your feature'`
4. Push: `git push origin feature/your-feature`
5. Open a pull request

## License

Apache-2.0. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).

---

*Built with Frame, using Claude Code.*
*frame.cool*
