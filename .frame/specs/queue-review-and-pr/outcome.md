## T01 — Queue agents commit; the worktree records its base

Added opts.queue to src/renderer/tasks/runPrompt.js (commit on the branch, never push; Play unchanged), passed it from src/main/queueRunner.js, recorded worktree.base there (git rev-parse --abbrev-ref HEAD, null when detached, kept on reuse) and kept base in queueRules.normalizeItem. Beyond the plan's file list for this step, queueRules.js changed to keep base. Spec items need no change: spec.implement already commits per task.

_Captured: 2026-11-30 · 4 file change(s)_

---

