---
keywords: sidebar, navigation, workspace list, status groups, workspace header, needs you, send files, machines, naming
related: workspaces, multi-server-connections, server-copy-files, dock-panel-readonly-views, sidebar-nav-groups, shell-chrome-app-header-collapsible-panels, lead-agent, work-queue, github-view-tree-layout
---
**What changed.** The left sidebar is now an "agent desk", option B of three prototypes. It is one panel, top to bottom:
- **Switcher row:** the name opens Home; the arrows open the project menu (with Project settings…); then search and + New workspace.
- **Project rows:** Needs you; the Chief as a row; the Queue; then Specs · Tasks · Sessions · GitHub tiles.
- **The desk:** workspaces grouped by status (or by machine). Each row is color square + name + status word, with activity or "PR #n · title" plus ⎇ branch, and the machine.
- **Machines and foot:** a machines bar with states in words; Settings · Help · ⋯ at the foot. Collapsed, a strip of workspace squares remains.

**Center.** The icon rail retired. Files, Changes and GitHub are hosted in the center (multiTerminalUI `HOSTED_VIEWS`), with Changes · Files · Checks chips in the top bar and a Checks view. A workspace header shows the next step as a button. Server workspaces get a missing-files banner, and `workspace.sendFiles` is a command.

**Why this path.** A (tidy tree) was cheaper but stayed long. C (context card) was calm but hid the overview. B scales with parallel agents and puts each action where the workspace is.
- `PANEL_REGISTRY` was rejected for hosting: its `.visible` observer does not fit these modules.
- GitHub's Worktrees section stayed as "Other worktrees", because it also shows queue and hand-made worktrees.

**Rules from here on:**
- One vocabulary: Project, Project folder, Workspace, Branch (⎇, mono), Machine, Server, Chief, Files from this Mac.
- A branch is never a row's name. The color square is identity; status is always a word plus a color.
- The rules live in `workspaces/deskModel.js` (tested).
- The center shows either a workspace (header + chips) or a project page.
- The tour and guide change in the same step as what they point at.

**Open followups:** `specDrivenHint.js` still anchors to the removed `#project-settings-btn`. `workspaces.css` keeps dead `.ws-switch` / `.ws-server-head` rules. Nothing was verified visually in a running app.

Chain: spec.md → plan.md → tasks.md → outcome.md
