---
keywords: sidebar, navigation, workspace list, status groups, workspace header, needs you, send files, machines, naming
related: workspaces, multi-server-connections, server-copy-files, server-workspace-panels, workspace-pr-flow, workspace-review, update-from-base, dock-panel-readonly-views, shell-chrome-app-header-collapsible-panels, sidebar-nav-groups, project-dropdown, lead-agent, work-queue, queue-review-and-pr, github-view-tree-layout, first-run-guided-tour, how-to-use-frame-guide
---

# Sidebar redesign — agent desk

## Problem

The left sidebar works, but people cannot read it. A developer on the team did
not know "Send files to server…" exists: it lives only in a workspace row's ⋯
menu, next to Review, Push, Create PR and Merge, the whole delivery flow. Rows
under "Workspace" are labelled with branch names; the workspace's own name shows
only sometimes, and "main" is both a row and a branch. Project ▾, Chief ▾ and
Workspace ▾ look like one kind of control although they are a scope, a terminal
and a list. Servers are list headers inside the workspace list, Add server lives
in three places, the rail is nine unlabelled icons, and nothing says which views
follow the selected workspace. Every surface Frame adds (Chief, Queue, servers)
makes this worse unless the structure explains itself.

The audit and the three prototypes are on the design canvas "Frame — Sol menü
prototipleri"; the user chose option B, "agent desk", and accepted the defaults
below (2026-12-06).

## Goal

Option B, shipped in three steps that each work on their own:

1. **Names and rows.** One vocabulary: Project, Project folder, Workspace,
   Branch, Machine, Server, Chief, Files from this Mac. A workspace row is
   color square + name (sans) + a status word, with ⎇ branch (mono) and the
   machine under it; an open PR shows on that second line as "PR #n · title".
   The main checkout's row reads "Project folder". Terminal tab chips carry
   their workspace's color square.
2. **Sidebar structure.** Top to bottom: the project switcher (its name opens
   Home, the project overview; its chevron opens the project menu) with search
   and + New workspace; project rows — Needs you, Chief, Queue, then Specs ·
   Tasks · Sessions · GitHub; the workspace list grouped by status (Needs you /
   Working / Ready to merge / Idle) with a Status ↔ Machine toggle and Archived
   behind a link; machines as chips at the foot (status dot, a menu per server,
   + Add server); Frame settings, Help and ⋯ (Plugins, Feedback) last. The icon
   rail retires. Needs you counts only Chief approvals and agents' questions;
   PRs ready to merge and queue items waiting for review are listed in a second
   section without counting. Collapsed (⌘B), the sidebar is a thin strip of
   workspace color squares with their status dots.
3. **Workspace header and tabs.** With a workspace selected, the center shows
   its header — name, ⎇ branch picker, machine and connection state — and its
   actions as buttons, the next step primary (Send files when a server lacks
   files → Review changes → Create PR → Merge), the rest under ⋯. Below it,
   tabs Terminals · Changes · Files · Checks; Files and Changes leave the
   sidebar. A server workspace missing files that git leaves out shows a banner
   naming them with "Send N files". The center shows either a workspace (header
   + tabs) or a project page (Home, Needs you, Chief, Queue, Specs, Tasks,
   Sessions, GitHub). GitHub's Worktrees section goes: the workspace list
   already shows them.

## Constraints

- The project switcher stays at the top of the sidebar (PROJECT_NOTES
  2026-10-22, which overturned shell-chrome-app-header-collapsible-panels D1).
- Deliberately overturned: sidebar-nav-groups' Work / Context groups;
  dock-panel-readonly-views' GitHub rail tab (GitHub becomes a project row and
  page); the rail itself. The 2026-09-14 decision "the sidebar collapses to its
  rail, not to nothing" is kept in intent: collapsed still leaves a strip.
- The workspace model does not change (workspaces): color names (D4), branches
  `<prefix>/<color>`, the Project folder row is the main checkout with terminals
  and no PR flow, worktrees outside the repo, archive never auto-commits. Only
  labels, layout and where actions appear change.
- Server behavior does not change (multi-server-connections, server-copy-files,
  server-workspace-panels): every saved server stays visible with its state;
  Send files reuses `sendFilesModal` and its rules (only ticked files, never
  deletes, the secrets warning, Remember → Files to copy). A server's
  connection state is written next to its name ("Reconnecting to X…",
  "Disconnected from X"), not only in a toast.
- The Chief stays one per (project, machine) (lead-agent); its row opens it and
  offers the machine; approval cards and toasts stay.
- The Queue row stays a drop target for task tiles and spec cards (work-queue,
  `queueView.acceptDrops`).
- Every command keeps working with its shortcut — `panel.toggleSidebar` ⌘B,
  `workspace.new` ⌘⇧N, `server.add` ⌘⌥N, the `workspace.*` PR actions,
  `sidebar.github` (now opens the GitHub page) — and the palette gains
  `workspace.sendFiles`.
- The guided tour (`tour/tourSteps.js` targets) and the How to Use Frame guide
  (`guide/guideContent.js`, `guide/guideSketches.js`) change in the same step as
  what they point at.
- Status is a word plus a color, never color alone. Text meets 4.5:1 in all four
  themes (dark, light, Dark+, Light+). Every control is reachable by keyboard.
- Orchestration stays hidden (PROJECT_NOTES 2026-11-09). No new dependencies:
  vanilla JS and CSS, lucide icons, as today.

## Success Criteria

Step 1 — names and rows
- When the sidebar lists workspaces, then each row shows the name with its color
  square and, under it, ⎇ and the branch in mono; a branch is never a row's name.
- When the project's own checkout is listed, then its row reads "Project folder"
  with ⎇ and the branch it is on.
- When a workspace runs on a server, then its row names that server; a row on
  this Mac shows the laptop mark.
- When a workspace has an open pull request, then its second line shows "PR #n"
  and the PR title.
- When a terminal belongs to a workspace, then its tab chip shows the same color
  square.

Step 2 — sidebar structure
- When a project is open, then the sidebar shows, top to bottom: switcher (with
  search and + New workspace), Needs you, Chief, Queue, Specs · Tasks · Sessions
  · GitHub, the workspace list, machines, Frame settings · Help · ⋯ — and no
  icon rail.
- When an agent anywhere in the project asks for input or approval, then Needs
  you counts and lists it, and clicking the item selects that workspace (or opens
  the Chief).
- When the user switches Status ↔ Machine, then the list regroups and the choice
  is remembered.
- When a server disconnects, then its chip and its rows say so in words.
- When the sidebar is collapsed, then a strip shows one color square per
  workspace with its status dot, and clicking a square selects that workspace.
- When a task tile or spec card is dropped on Queue, then it is queued as today.
- When the user clicks the project name, then Home opens; the chevron opens the
  project menu.

Step 3 — workspace header and tabs
- When a workspace is selected, then the center shows its header (name, ⎇
  branch picker, machine and state) with the next step as the primary button and
  the remaining actions under ⋯.
- When a server workspace lacks files matching Files to copy, then a banner names
  them; "Send N files" opens the send-files modal, and after a send the banner
  is gone.
- When the user opens Files or Changes, then they open as tabs of the selected
  workspace; the sidebar has no Files or Changes view.
- When the Project folder is selected, then no PR action is offered.
- When the user runs `workspace.sendFiles` from the palette on a server
  workspace, then the send-files modal opens for it.

## Out of Scope

- Orchestration returning to the navigation
- Moving a workspace between machines (hand off)
- An all-projects workspace view
- Hover cards on workspace rows
- A redesign of the New workspace dialog beyond labels
