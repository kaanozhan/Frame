# Plan — Sidebar redesign — agent desk

## Architecture

### Resolved plan-time decisions

Business
- **D1 · Where the workspace views live.** Changes · Files · Checks are chips in the center's existing top bar, right after Terminals and its terminal chips, not a second tab row inside the header. A second row would duplicate the Terminals chip; the top bar is already the center's navigation strip (terminalTabBar.js:1-30). (auto-decided — full auto)
- **D2 · Needs you is a jump list, not a page.** It opens as a popover under its row, and each item selects its workspace, opens the Chief or opens the Queue. This differs from the spec's Goal, which lists "Needs you" among center pages: it is a list to act on, not a place to work, and that is how prototype B drew it. (auto-decided — full auto)
- **D3 · Status groups.** *Needs you*: any terminal waiting on approval or input. *Working*: any agent working. *Ready to merge*: an open PR with `ready` true. *Idle*: everything else, including offline and missing workspaces. Within a group the Project folder sorts first, then by name. (auto-decided — full auto)
- **D4 · The row's second line.** An activity phrase ("Waiting for approval", "Waiting for your answer", "Working", "N changes", "No changes", "Offline", "Folder missing") followed by ⎇ branch. An open PR replaces the phrase with "PR #n · title". (auto-decided — full auto)
- **D5 · Project settings.** Moves from the old nav foot into the project menu (the switcher's chevron) and stays in the palette. The sidebar foot carries Frame settings, Help, and ⋯ (Plugins, Send feedback, Keyboard shortcuts). (auto-decided — full auto)
- **D6 · Drift: GitHub's Worktrees section.** The spec says remove it. The evidence pass found it also lists queue worktrees and worktrees made by hand, which no other view shows (github/sectionState.js:17, githubPanel.js). Decision: keep the section as "Other worktrees" and filter out paths that belong to Frame workspaces. (auto-decided — full auto)
- **D7 · When the missing-files banner checks.** For a connected server workspace: on selection, on window focus at most once a minute, and after a send. "Not now" hides it for that workspace until the app restarts. (auto-decided — full auto)
- **D8 · Machine chip menu.** Per server: Connect or Disconnect, "Settings and updates…" (the Servers dialog on that server), and "Send files to <workspace>…" when the selected workspace runs there. "+ Add server" sits after the chips. (auto-decided — full auto)

Technical
- **D9 · Test posture: pure logic only.** This matches the testing record (PROJECT_NOTES `## Testing`: DOM renderer surfaces are not covered, pure modules are). The new pure module `src/renderer/workspaces/deskModel.js` gets `test/workspaceDesk.test.js`; `test/prFlow.test.js` gains the PR title; `test/tourSteps.test.js` and `test/githubSectionState.test.js` change only where their pinned values change. (auto-decided — full auto)
- **D10 · Center hosting.** MultiTerminalUI gains a generic hosted-view path that moves an existing element into `contentContainer` on mount and returns it to its parking slot on detach, calling optional `show()`/`hide()`. It is used for Files, Changes and GitHub; Checks renders its own view. `PANEL_REGISTRY` is not reused: its `.visible`-class MutationObserver contract (multiTerminalUI.js:611-622) does not hold for these modules. (auto-decided — full auto)
- **D11 · Parking.** The Files, Changes and GitHub containers leave the sidebar for a hidden `#center-parking` block in index.html. They keep their ids, so fileTreeUI, gitChangesPanel and githubPanel still bind by id at init (index.js:135-207). (auto-decided — full auto)
- **D12 · New evidence: the PR title.** It is not read today. Add `title` to `PR_FIELDS` (workspaceGitState.js:31) and to `mapPrView` (prFlow.js:46-61). (auto-decided — full auto)
- **D13 · Chief data for Needs you.** chiefLane exports `pendingCount(projectPath)` and `onChange(fn)` (pending cards live in its private `chiefs` map, chiefLane.js:129). chiefLane keeps drawing the Chief row, now into the new row slot. (auto-decided — full auto)
- **D14 · The collapsed strip.** workspaceSection renders it into `#sidebar-strip`, the same data as the rows. `#sidebar.collapsed` shows the strip and hides the panel. sidebarResize's hide/show/drag logic does not change. (auto-decided — full auto)
- **D15 · Styles.** Two new sheets, `components/sidebar-desk.css` and `components/workspace-header.css`, imported in main.css. The rail rules leave layout.css. Row styles stay in workspaces.css. (auto-decided — full auto)
- **D16 · Order.** The center views (Files, Changes, GitHub, Checks) land before the rail retires, so no step leaves a view unreachable. The tour and guide change inside the step that moves what they point at (C8), not in a trailing step. (auto-decided — full auto)

### Shape

**Vocabulary (G1).** Every surface uses one set of names: Project, Project folder, Workspace, Branch, Machine, Server, Chief, Files from this Mac. `deskModel.workspaceColor(name)` maps the 72 color names (workspaceNames.js:14-26, `-N` suffix stripped) to a swatch hex. A renamed workspace with a non-color name gets a stable color from a small palette, chosen by hash. The color square marks the workspace's sidebar row, its top-bar terminal chips, the header and the collapsed strip.

**deskModel (pure, New).** No DOM, no electron; terminal summaries come in from `workspaces/rollup.js`.
- `statusOf({ summary, pr, ws })` → `'needs' | 'working' | 'ready' | 'idle'` (D3).
- `activityOf({ summary, pr, git, ws })` → `{ text, tone }` (D4).
- `groupRows(rows, { by: 'status' | 'machine' })` → ordered groups `{ key, label, tone, rows }`.
- `nextAction({ ws, pr, git, missingFiles })` → `{ id, label }`. The order: Send files (server, files missing) → Review changes (uncommitted or unpushed work, no PR) → Create PR (pushed, no PR) → Merge (PR ready) → Open PR (PR not ready). The Project folder gets null (S16).
- `needsYou({ summaries, workspaces, chiefPending, prs, queueReview })` → `{ count, items, later }`. `count` covers approvals plus input requests plus Chief approvals; `later` holds PRs ready to merge and the queue's review count (spec Goal 2).

**Sidebar (G2).** `#sidebar` holds one panel card (no rail), top to bottom:
1. Switcher row. The project name opens Home (`lane.home`); the chevron opens the project menu: + Add a project…, the projects, Project settings… (D5). Then a search button (opens the palette) and + New workspace (⌘⇧N).
2. `#project-rows`: Needs you (needsYou.js, D2), Chief (chiefLane, D13), Queue (a drop target, queueView.acceptDrops), then four tiles: Specs · Tasks · Sessions · GitHub.
3. `#workspace-section`: the desk list. A Status / Machine toggle (localStorage `frame-ws-group`), group headers, rows, then Archived · N. Rows keep the ⋯ and right-click menu, inline rename, archive and the missing-folder Restore / Remove.
4. `#machines-bar` (machinesBar.js): This Mac plus one chip per saved server. Each chip shows a dot and its state in words, from serverConnect.LABELS ("Reconnecting…", "Not connected"…), with the menu from D8 and + Add server.
5. `#sidebar-foot`: Settings (frameSettingsModal), Help (`help.guide`), ⋯.
6. `#sidebar-strip`: visible only while collapsed (D14).

**Center (G3).** MultiTerminalUI creates a header container above the top bar. `workspaceHeader.js` draws it while the surface is workspace-scoped (`terminals`, `files`, `changes`, `checks`, and `section:diff` / `section:review`) and hides it on project pages. The header shows the color square and name, ⎇ branch, and machine with its connection state. The primary button is `nextAction`; up to two secondary buttons come from workspacePr.menuItems; the rest sit under ⋯ (the workspace row's own menu, exported as `workspaceSection.openMenuFor`). A banner below it covers a connected server workspace whose `SEND_FILES_LIST` result, run through `sendFilesModel.defaultSelection`, is not empty: "N files git leaves out are not on <host>: .env, …" with Send N files / Not now (D7). The top bar gains Changes (count from `gitChangesPanel.getOrderedFiles().length`), Files and Checks chips (D1). The GitHub page is a hosted view (D10). `sidebar.github` and the four GitHub tiles land on it.

**Overturned on purpose (C2).** sidebar-nav-groups' Work / Context groups; dock-panel-readonly-views' GitHub rail tab; the rail itself. The 2026-09-14 rule, collapse to the rail and not to nothing, keeps its intent through the strip. The project switcher stays first in the sidebar (C1, PROJECT_NOTES 2026-10-22).

**Invariants.**
- Workspace records, IPC and the archive, restore and rename flows do not change (C3).
- Send files always goes through `sendFilesModal.open({ projectPath, workspace, context: 'resend' })` (C4).
- One Chief per (project, machine); approval cards and toasts stay in chiefLane (C5).
- The Queue row keeps `acceptDrops` (C6).
- Every listed command keeps its id and shortcut. `workspace.sendFiles` is new (C7).
- Status is always a word plus a color, and every new control is a real button with a label (C9). New CSS uses only variables.css tokens (plus the workspace swatch), so dark, light, Dark+ and Light+ follow without per-theme rules.
- Orchestration stays out of the nav; no dependency is added (C10).

## Files

- **New** `src/renderer/workspaces/deskModel.js`: pure rules for colors, status, activity, grouping, next action and Needs you.
- **New** `test/workspaceDesk.test.js`: tests for deskModel.
- **New** `src/renderer/needsYou.js`: the Needs you row and its popover.
- **New** `src/renderer/machinesBar.js`: machine chips, their menus, + Add server.
- **New** `src/renderer/workspaceHeader.js`: the center workspace header and the missing-files banner.
- **New** `src/renderer/workspaceChecks.js`: the Checks view (PR, checks, mergeability, actions).
- **New** `src/renderer/styles/components/sidebar-desk.css`: switcher row, project rows, desk groups, machines, foot, strip.
- **New** `src/renderer/styles/components/workspace-header.css`: header, banner and the Checks view.
- **Modified** `index.html`: the sidebar skeleton without the rail; `#center-parking` for Files, Changes and GitHub.
- **Modified** `src/renderer/index.js`: switcher split and menu, foot and search/new wiring, rail wiring removed, the commands `sidebar.github`, `focus.fileTree` and `workspace.sendFiles`, init of the new modules.
- **Modified** `src/renderer/workspaceSection.js`: desk rows and groups, the toggle, the strip, the Project folder label, `openMenuFor` export.
- **Modified** `src/renderer/projectListUI.js`: project rows (slots, Queue, tiles) in place of the Work/Context groups; `revealNavItem`.
- **Modified** `src/renderer/chiefLane.js`: the Chief row in the new slot; `pendingCount` and `onChange` exports.
- **Modified** `src/renderer/multiTerminalUI.js`: hosted views (files, changes, github), the checks view, the header container, surface notifications.
- **Modified** `src/renderer/terminalTabBar.js`: Changes · Files · Checks chips; color squares on terminal chips.
- **Modified** `src/renderer/githubPanel.js`: "Other worktrees" (D6); hosted in the center.
- **Modified** `src/renderer/sidebarResize.js`: doc comments for the strip.
- **Modified** `src/renderer/guidedTour.js`: the nav-reveal hook for the new rows.
- **Modified** `src/renderer/tour/tourSteps.js`: targets and copy for the new layout.
- **Modified** `src/renderer/guide/guideContent.js`: sidebar, workspaces and servers pages.
- **Modified** `src/renderer/guide/guideSketches.js`: shell and workspaces sketches.
- **Modified** `src/shared/prFlow.js`: `mapPrView` returns `title`.
- **Modified** `src/main/workspaceGitState.js`: `PR_FIELDS` includes `title`.
- **Modified** `src/renderer/styles/main.css`: imports the two new sheets.
- **Modified** `src/renderer/styles/layout.css`: rail rules removed; the collapsed strip.
- **Modified** `src/renderer/styles/components/workspaces.css`: row anatomy.
- **Modified** `src/renderer/styles/components/project-section.css`: the switcher row.
- **Modified** `src/renderer/styles/components/chief.css`: the Chief row.
- **Modified** `src/renderer/styles/components/github.css`: the GitHub view as a center page.
- **Modified** `test/prFlow.test.js`: the PR title.
- **Modified** `test/tourSteps.test.js`: new targets.
- **Modified** `test/githubSectionState.test.js`: only if the section ids change (expected: no).

## Footprint

- src/renderer/workspaces/deskModel.js
- test/workspaceDesk.test.js
- src/renderer/needsYou.js
- src/renderer/machinesBar.js
- src/renderer/workspaceHeader.js
- src/renderer/workspaceChecks.js
- src/renderer/styles/components/sidebar-desk.css
- src/renderer/styles/components/workspace-header.css
- index.html
- src/renderer/index.js
- src/renderer/workspaceSection.js
- src/renderer/projectListUI.js
- src/renderer/chiefLane.js
- src/renderer/multiTerminalUI.js
- src/renderer/terminalTabBar.js
- src/renderer/githubPanel.js
- src/renderer/sidebarResize.js
- src/renderer/guidedTour.js
- src/renderer/tour/tourSteps.js
- src/renderer/guide/guideContent.js
- src/renderer/guide/guideSketches.js
- src/shared/prFlow.js
- src/main/workspaceGitState.js
- src/renderer/styles/main.css
- src/renderer/styles/layout.css
- src/renderer/styles/components/workspaces.css
- src/renderer/styles/components/project-section.css
- src/renderer/styles/components/chief.css
- src/renderer/styles/components/github.css
- test/prFlow.test.js
- test/tourSteps.test.js
- test/githubSectionState.test.js

## Dependencies

None.

## Sequencing

1. **Desk rules.** Add `src/renderer/workspaces/deskModel.js` (colors, `statusOf`, `activityOf`, `groupRows`, `nextAction`, `needsYou`) with `test/workspaceDesk.test.js`.
2. **PR title.** `prFlow.mapPrView` returns `title`; `PR_FIELDS` asks for it; `test/prFlow.test.js` covers it.
3. **Names and rows.** workspaceSection rows become color square + name + status word, with activity or PR and ⎇ branch on the second line and the machine mark or host; `main` reads "Project folder" (spec step 1). workspaces.css follows.
4. **Terminal chips carry the color.** terminalTabBar draws the workspace's square on each terminal chip.
5. **Center views.** MultiTerminalUI hosted views for Files, Changes and GitHub, plus the Checks view (workspaceChecks.js). The top bar gets the Changes · Files · Checks chips. `sidebar.github` lands on the GitHub page and `focus.fileTree` on Files. GitHub shows "Other worktrees". workspace-header.css starts with the Checks styles; github.css follows.
6. **Sidebar skeleton.** index.html loses the rail and gets the switcher row, `#project-rows`, `#workspace-section`, `#machines-bar`, `#sidebar-foot`, `#sidebar-strip` and `#center-parking`. index.js drops the rail wiring and wires the foot. sidebar-desk.css lands, layout.css loses the rail, main.css imports. In the same step:
   - the tour's settings step keeps `#frame-settings-btn` (now in the foot);
   - the guide's sidebar page and the shell sketch drop the rail.
7. **Switcher row.** The name opens Home, the chevron opens the project menu with Project settings…; the search and + New workspace buttons. project-section.css follows. The guide's project switcher sentence follows.
8. **Project rows.** projectListUI renders the Queue row and the Specs · Tasks · Sessions · GitHub tiles. chiefLane draws the Chief row into its slot and exports `pendingCount`/`onChange`. needsYou.js draws the Needs you row and popover from `deskModel.needsYou`. revealNavItem and guidedTour's reveal hook point at the new rows; chief.css follows. Tour: specs, tasks and terminals targets, plus the pinned values in `test/tourSteps.test.js`.
9. **Desk list.** workspaceSection groups rows with `deskModel.groupRows`: the Status / Machine toggle (remembered), Archived, and the missing and offline rows. Menus, rename and archive are kept, and `openMenuFor` is exported. Tour: the workspaces step targets the list; the guide's workspaces pages and sketch say "Project folder" and show the groups.
10. **Machines.** machinesBar.js: chips with state in words, per-server menus, + Add server. Tour: the servers step targets the machines bar, falling back to the status bar's server item. The guide's servers text follows.
11. **Collapsed strip.** workspaceSection renders `#sidebar-strip`; layout.css shows it under `#sidebar.collapsed`; sidebarResize docs. The guide's "collapses to the rail" sentence becomes the strip.
12. **Workspace header.** workspaceHeader.js: identity, branch, machine and state, the primary next action and secondary buttons, ⋯ through `openMenuFor`. Visible on workspace surfaces only.
13. **Missing-files banner and command.** The banner (D7) and the `workspace.sendFiles` palette command; the banner refreshes after a send. The guide's workspaces chapter mentions the banner and the header actions.
