## T01 — Add the pure desk rules in `src/renderer/workspaces/deskModel.js` with `test/workspaceDesk.test.js`

Added `deskModel.js`. It has `workspaceColor`, which maps all 72 workspaceNames colors to a hex, ignores a `-N` suffix, and gives other names a stable pick from an 8-color fallback. It also has `statusOf`, `activityOf`, `groupRows`, `nextAction` and `needsYou`, all pure. Diverged from plan D4's wording: the activity line ranks live agent states (approval > input > working) above an open PR, then the git state. `nextAction` also returns `update:resolve` for a stopped update and `pr:open` / `pr:fix` for a PR that is not ready, which the plan did not spell out. Covered by `test/workspaceDesk.test.js` (20 tests).

_Captured: 2026-12-06 · 2 file change(s)_

---
## T02 — Read pull request titles

Added `title` to `PR_FIELDS` in `src/main/workspaceGitState.js`, and made `mapPrView` in `src/shared/prFlow.js` return it (`''` when gh sends none). `test/prFlow.test.js` pins both cases. No divergence from plan.md.

_Captured: 2026-12-06 · 3 file change(s)_

---
## T03 — Redraw workspace rows; the main checkout reads "Project folder"

Rewrote the row markup in `src/renderer/workspaceSection.js` (`rowHtml`, new `mainRowHtml`, `deskFacts`, `statusWordHtml`, `machineHtml`, `branchHtml`). Each row is now color square + name + status word, with activity or "PR #n · title" plus ⎇ branch on the second line, and the machine (laptop mark, or the server's name) on the right. The collapsed header and archived rows use the same anatomy, and inline rename edits the name in place of the name and the branch in place of the branch. Added the row styles and the shared `ws-tone-*` colors to `workspaces.css`. The per-row status dot gave way to the status word; the collapsed header keeps its dot until the desk list (T09) replaces that header.

_Captured: 2026-12-06 · 2 file change(s)_

---
## T04 — Draw each terminal's workspace color square on its top-bar chip

`_terminalChip` in `src/renderer/terminalTabBar.js` prepends the workspace's square from `deskModel.workspaceColor` and puts the workspace name in the chip's title. A new `_workspaceOf` reads `workspaceSection.getWorkspaces()`, required lazily to stay out of a require cycle. The project folder's terminals and the Chief carry no square. The chip-size rule went into `workspaces.css` beside `.ws-swatch` rather than terminal CSS, a small deviation from plan.md's Files list.

_Captured: 2026-12-06 · 2 file change(s)_

---
## T05 — Host Files, Changes and GitHub in the center; add Checks

Added `HOSTED_VIEWS` (files, changes, github) to `src/renderer/multiTerminalUI.js` with `showWorkspaceView`, `showHostedView`, `showChecks`, `_renderHostedView` (idempotent; moves the element in and records its home) and `_detachHosted` (runs before any other render). Added the Checks view `src/renderer/workspaceChecks.js`: PR, checks, mergeability and git line, with `workspacePr.menuItems` as buttons. The top bar gained Changes (live count off `GIT_STATUS_DATA`) · Files · Checks chips; Checks is hidden for the project folder. `revealSidebarTab` routes files, changes and github to the center, so the rail buttons, `focus.fileTree`, `sidebar.github` and View › GitHub land there with no command change, and it no longer hides a hosted element. GitHub's section is now "Other worktrees" (D6): the main worktree and workspace rows are filtered out in `githubPanel.js`, so `rowModels` and its tests are unchanged.

_Captured: 2026-12-06 · 9 file change(s)_

---
## T06 — Retire the icon rail: one sidebar panel, the foot, the strip and the parking block

Rebuilt the sidebar body in `index.html` as one panel: switcher, `#project-rows` (the Chief slot and the current project nav), `#workspace-section`, `#machines-bar` (empty until T10), the update banner, then `#sidebar-foot`. The foot has Settings (`#frame-settings-btn`), Help (`#guide-btn`) and ⋯ with Plugins / Send feedback / Keyboard shortcuts. `#sidebar-strip` shows its expand button for now; T11 fills the workspace squares. The Files, Changes and GitHub elements moved to a hidden `#center-parking`. `index.js` dropped the rail and its Add Server / Plugins / Feedback buttons and gained `setupSidebarMoreMenu` and the strip's expand wiring. `sidebar-desk.css` is new, `layout.css` lost the rail rules, and the tour's settings step, six guide pages and the shell sketch were updated to match. Followup: `specDrivenHint.js` anchors to `#project-settings-btn`, which disappears with T08's project rows, so the hint needs a new anchor (the file is outside plan.md's list).

_Captured: 2026-12-06 · 8 file change(s)_

---
## T07 — Split the project switcher; Project settings in the project menu

Replaced the switcher markup in `index.html` with a row:
- `#sidebar-project-home`: avatar letter, name and "Project"; runs `lane.home`.
- `#sidebar-current-project`: the arrows; the same id, so `setupProjectSwitcher` still owns the menu.
- `#sidebar-search-btn`: runs `palette.open`.
- `#sidebar-new-workspace-btn`: runs `workspace.new`.

`index.js` sets the avatar letter and adds "Project settings…" (`settings.openProject`) after the project list when a project is open. `project-section.css` styles the row, and the guide's switcher and Project Settings sentences point at the menu. The search button opens the Command Palette (⌘P): no ⌘K command exists in the registry, unlike what the palette-jump spec's title suggests.

_Captured: 2026-12-06 · 4 file change(s)_

---
## T08 — Project rows: Needs you, Chief, Queue and the Specs · Tasks · Sessions · GitHub tiles

- **projectListUI.js:** the Work/Context groups, the Terminals row and the Project Settings row became the Queue row (still `queueView.acceptDrops`) and four tiles. `revealNavItem` just finds the row or tile now.
- **chiefLane.js:** draws the Chief as a row that opens it on the remembered machine, with a chevron for the location menu. It emits on every redraw and exports `pendingCount`, `onChange` and `openPending`.
- **needsYou.js (new):** the row plus a popover jump list, from `deskModel.needsYou`. Items select the workspace (and show its terminals or Checks), open the Chief with pending cards, or open the Queue.
- **workspaceSection.js:** gained `onListChange` and `selectById` for it.
- **Tour and guide:** terminals now falls back to the selected desk row, specs and tasks point at their tiles, and the switcher copy was updated (missed in T07). `test/tourSteps.test.js` is updated and gained a test. The guide's sidebar page, Sessions sentence and shell sketch describe the rows.

Followup: `specDrivenHint.js` anchored to `#project-settings-btn`, which this task removed, so the spec-driven hint cannot show until it gets a new anchor (the Specs tile fits). The file is outside plan.md's list, so it was not touched.

_Captured: 2026-12-06 · 13 file change(s)_

---
## T09 — Group the desk list by status or machine

Rewrote `render()` in `src/renderer/workspaceSection.js` as the desk:
- **Head:** `headHtml` with "Workspaces", a ? note on what a workspace and the Project folder are, and the Status / Machine toggle (localStorage `frame-ws-group`).
- **Groups:** from `deskModel.groupRows` over `deskRows`. In machine mode the heads come from `machineGroups`, with Connect / Set up for a server that is down.
- **Empty and archived:** an empty desk explains workspaces with a New workspace button; Archived stays behind its toggle.
- **Removed:** the collapsible "Workspace" header (and its stored open state), the Remote group with its per-server sections, the in-list "+ New workspace" / "+ Add server…" rows, and the dot helpers.
- **Exports:** `openMenuFor(id, x, y)` (the row menu, for the header) and `focusList`.

The tour's workspaces step points at `.desk-head`; its copy had to drop to two sentences (validate's rule). The guide's workspaces, new-workspace and remote pages and the workspaces sketch were rewritten. Divergence: Add server lives only in File ▸ Add Server…, ⌘⌥N and the status bar's server item until T10's machines bar.

_Captured: 2026-12-06 · 6 file change(s)_

---
## T10 — The machines bar

Added `src/renderer/machinesBar.js`, initialized in `index.js` after Needs you. It draws this Mac plus a chip per saved server (dot; state in words from `serverConnect.LABELS` when not connected) and "+ Add" (`server.add`). A server chip's menu offers:
- Send files to the selected workspace, when it runs on that server (`sendFilesModal`, as the row menu does);
- Connect… or Disconnect;
- Settings and updates… (`serverConnect.open({ key })`).

Divergence: serverConnect's exported `disconnect` drops every server, so the menu sends `SERVER_DISCONNECT { key }` itself, as the dialog's own per-server disconnect does. Styles went into `sidebar-desk.css`; the tour's servers step targets `#machines-bar`, falling back to the status bar's server item, and the guide's servers page gained the Machines line.

_Captured: 2026-12-06 · 5 file change(s)_

---
## T11 — The collapsed strip

`workspaceSection.js` gained `renderStrip`, called from `render()` with the desk's groups, and `onStripClick` (`selectById`). The strip has one square per workspace in desk order (the house for the Project folder), with a dot for needs-you (approval or input tone) or working, and the activity in the tooltip. Styles went into `sidebar-desk.css`; the strip's show/hide CSS already landed in T06. `sidebarResize.js` docs and the guide's collapse sentence describe the strip; the module's logic did not change.

_Captured: 2026-12-06 · 4 file change(s)_

---
## T12 — The workspace header, the missing-files banner and `workspace.sendFiles`

Added `src/renderer/workspaceHeader.js`. `multiTerminalUI` mounts it in a new container above the top bar and calls `setSurface(getActiveSurface())` on every state change. It shows only on terminals, files, changes, checks, `section:diff` and `section:review`, with:
- identity: square and name, ⎇ branch, and machine with its state in words;
- `deskModel.nextAction` as the primary button (New workspace for the Project folder);
- up to two enabled `workspacePr.menuItems`, and ⋯ through `workspaceSection.openMenuFor`.

The banner runs `SEND_FILES_LIST` → `sendFilesModel.defaultSelection` for a connected server workspace: on selection, on focus at most once a minute, and forced after a send. It offers Send N files / Not now; Not now lasts for the session. Registered `workspace.sendFiles` in `index.js`, available when the selected workspace is on a server. `workspaceSection.js` exports `mainBranchLabel` for the header. Styles went into `workspace-header.css`; the guide's workspaces and remote pages mention the header and the banner.

_Captured: 2026-12-06 · 6 file change(s)_

---
## Follow-up (user review, 2026-12-06) — Files and Changes back in the sidebar; Project settings visible; Machine by default

The user's review overturned three plan decisions:
- **Files and Changes (overturns D1/D10):** after the user's "kim files ı orada arar? tree yi niye kocaman ekranda gösteriyoruz, solda kalmalı", they are sidebar tabs again, labelled Project · Files · Changes under the switcher, with the change count on the Changes tab. `HOSTED_VIEWS` keeps only GitHub, and the top bar keeps only the Checks chip.
- **Project settings (overturns D5):** after "project settingsi asla göremiyorum", it is a visible row under the tiles. It is `#project-settings-btn` again, so the spec-driven hint has its anchor back.
- **Grouping:** the desk groups by Machine by default; Status only when picked.

The tour's settings copy and the guide's switcher, sidebar, settings and workspaces sentences follow. Still open: the row ⋯ menu stays undiscoverable. The user asked for a principled design rather than more buttons, and it is being proposed before any code.

_Captured: 2026-12-06 · 10 file change(s)_

---
## Follow-up (user review, 2026-12-06) — the selected workspace opens its actions in place

The user rejected both the hidden ⋯ menu and one-off buttons: "o açılır menünün bir şekilde görünür olması lazım… prensipleri terkedip kafamıza göre oraya buton buraya buton da koymayalım". They picked "the selected row opens", one of three options: the row opens in place, an Overview tab, or an "Actions ▾" button. In `workspaceSection.js`, `actionGroups(ws)` is now the one action list: Deliver (`workspacePr.menuItems`), then This workspace (Send files to <host>…, Rename…, Rename branch…, Archive…). The selected row renders it under itself (`actionsPanelHtml`); right-click and the header's ⋯ show the same list as a menu. `runWorkspaceAction` serves both, and the rows lost their ⋯. Styles went into `workspaces.css`; the guide's workspaces page describes it.

_Captured: 2026-12-06 · 3 file change(s)_

---
## Follow-up (user review, 2026-12-06): everything the old sidebar had is back

The user asked "is there anything we removed from the old screen that doesn't show here?", then answered the audit with "hepsini geri getir, 6'yı da düzelt" (bring all of it back, and fix 6 too).
- **Folding:** clicking "Workspaces" folds the whole list, and each group heading (a machine or a status) folds its rows. Both are kept in localStorage (`frame-ws-folded`, `frame-ws-folded-groups`, keyed per grouping); Enter/Space work on headings. (`workspaceSection.js`)
- **Terminals row:** back as the first project row, with the selected workspace's terminal count and the ◆ running agents chip, marked when one waits. (`projectListUI.js`)
- **Foot:** Plugins and Feedback are visible buttons next to Settings and Help, and the foot's ⋯ menu is gone. Keyboard shortcuts stays in Help and the palette.
- **Collapsed strip (⌘B):** Project, Files, Changes and GitHub buttons on top (the first three open the sidebar on that tab, GitHub opens in the center); then the workspace squares; then Project settings, Frame Settings, Help, Plugins and Feedback at the bottom.

The guide no longer says "under ⋯".

_Captured: 2026-12-06 · 6 file change(s)_

---
