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
