/**
 * Tool vocabulary — what each CLI calls the things Frame's hooks care about.
 *
 * A hint script wants to ask "is this an edit?" and "which file does it
 * touch?". Before this module it asked "is `tool_name` one of Edit, Write,
 * NotebookEdit?" and read `tool_input.file_path` — both of which are Claude
 * Code's vocabulary, not a universal one. Adding a second CLI that way would
 * put the same mapping in four scripts and make a third CLI a four-file edit.
 *
 * Three roles cover everything the hooks match on:
 *   edit    — the tool that changes a file on disk
 *   shell   — the tool that runs a command
 *   search  — the tool that looks for a pattern
 *
 * Measured against Codex CLI 0.149.1 (see
 * `.frame/specs/codex-parity/measurements.md`), the vocabulary is far smaller
 * than it first looked:
 *
 *   role     claude-code                 codex
 *   edit     Edit, Write, NotebookEdit   apply_patch     ← the only divergence
 *   shell    Bash                        Bash            ← identical
 *   search   Grep, Glob                  — (shell only)  ← Codex has no search tool
 *
 * Codex names its shell tool `Bash` and passes `tool_input.command`, exactly
 * as Claude Code does, so every shell-driven path ports unchanged. The real
 * work is the edit role: Claude Code hands over `tool_input.file_path`, while
 * Codex hands over a patch envelope and the path has to be read out of it.
 *
 * Pure — no fs, no Electron — so it runs under `node --test` and can be
 * required by the dependency-free scripts that ship into `.frame/bin/`.
 *
 * It lives in `scripts/` rather than `src/shared/` for one reason: the hint
 * scripts are copied into a project's `.frame/bin/` and cannot reach the app
 * tree from there. `redact.js` set the pattern — a sibling `require('./x')`
 * for the shipped scripts, `require('../../scripts/x')` for the app — and it
 * ships through `PARSER_FILES` like the rest.
 */

'use strict';

const CLAUDE = 'claude-code';
const CODEX = 'codex';

/**
 * How much `additionalContext` each host inlines before it stops.
 *
 * Claude Code's is exact and load-bearing: past 2000 characters it writes the
 * text to a file and hands the model a preview plus a path, which turns
 * guaranteed delivery back into optional reading — the failure `docs-hint`'s
 * per-section slicing exists to avoid. Codex showed no truncation at 20 000,
 * so the figure below is a floor, not a measured edge; nothing should be
 * built that needs it to be exact.
 */
const INLINE_CAP = {
  [CLAUDE]: 2000,
  [CODEX]: 20000
};

/**
 * `*** Add File: path`, `*** Update File: path`, `*** Delete File: path` and
 * the `*** Move to: path` that can follow an update. One patch may touch
 * several files, so this yields all of them.
 */
const PATCH_TARGET = /^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/gm;
const PATCH_MOVE = /^\*\*\*\s+Move\s+to:\s*(.+?)\s*$/gm;

function patchPaths(command) {
  const out = [];
  const text = String(command || '');
  for (const re of [PATCH_TARGET, PATCH_MOVE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[1] && !out.includes(m[1])) out.push(m[1]);
    }
  }
  return out;
}

const CLIS = {
  [CLAUDE]: {
    edit: ['Edit', 'Write', 'NotebookEdit'],
    shell: ['Bash'],
    search: ['Grep', 'Glob'],
    editPaths: (input) => {
      const p = input.file_path || input.notebook_path;
      return p ? [String(p)] : [];
    },
    searchPattern: (input) => input.pattern || input.glob || null
  },
  [CODEX]: {
    edit: ['apply_patch'],
    shell: ['Bash'],
    search: [],
    // Codex passes the whole patch in `command`; the paths live in its
    // envelope headers rather than in a field of their own.
    editPaths: (input) => patchPaths(input.command),
    searchPattern: () => null
  }
};

const ROLES = ['edit', 'shell', 'search'];

/** Every tool name any known CLI uses for `role`. */
function toolsFor(role, cli) {
  if (cli) return (CLIS[cli] && CLIS[cli][role]) || [];
  const out = [];
  for (const spec of Object.values(CLIS)) {
    for (const name of spec[role] || []) if (!out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * The role a tool name plays, across every known CLI, or null.
 *
 * The union is unambiguous: no name means one thing to one CLI and something
 * else to another. `Bash` appears in both and means the same in both, which
 * is why a script can ask this without first knowing which CLI it is under.
 */
function roleOf(toolName) {
  if (!toolName) return null;
  for (const role of ROLES) {
    if (toolsFor(role).includes(toolName)) return role;
  }
  return null;
}

/** Which CLI a tool name belongs to, or null when it is shared or unknown. */
function cliOfTool(toolName) {
  const owners = Object.keys(CLIS).filter((cli) =>
    ROLES.some((role) => (CLIS[cli][role] || []).includes(toolName)));
  return owners.length === 1 ? owners[0] : null;
}

/**
 * Which CLI produced a hook payload.
 *
 * An explicit `cli` beats everything: Frame writes the hook config, so it can
 * name the CLI on the command line and nothing has to be inferred. The
 * fallbacks exist for a hand-installed hook — first the tool name when it
 * belongs to exactly one CLI, then the fields only Codex sends. Claude Code
 * is the default because it is the generation of hook config that already
 * exists in the field without a `--cli` flag.
 */
function cliOf(payload, explicit) {
  if (explicit && CLIS[explicit]) return explicit;
  const p = payload || {};
  const byTool = cliOfTool(p.tool_name);
  if (byTool) return byTool;
  if (p.turn_id || p.permission_mode || p.model) return CODEX;
  return CLAUDE;
}

/** Files an edit tool call would write, or [] when it is not an edit. */
function editPaths(toolName, toolInput, explicitCli) {
  if (roleOf(toolName) !== 'edit') return [];
  const cli = cliOfTool(toolName) || cliOf({ tool_name: toolName }, explicitCli);
  const spec = CLIS[cli];
  if (!spec) return [];
  try {
    return spec.editPaths(toolInput || []) || [];
  } catch {
    return [];
  }
}

/** The pattern a search tool call is looking for, or null. */
function searchPattern(toolName, toolInput, explicitCli) {
  if (roleOf(toolName) !== 'search') return null;
  const cli = cliOfTool(toolName) || cliOf({ tool_name: toolName }, explicitCli);
  const spec = CLIS[cli];
  if (!spec) return null;
  try {
    return spec.searchPattern(toolInput || {}) || null;
  } catch {
    return null;
  }
}

/** The command a shell tool call would run, or null. */
function shellCommand(toolName, toolInput) {
  if (roleOf(toolName) !== 'shell') return null;
  const cmd = (toolInput || {}).command;
  return typeof cmd === 'string' && cmd ? cmd : null;
}

/**
 * The `matcher` string for a hook that should fire on these roles under one
 * CLI — the value Frame writes into `.claude/settings.json` or
 * `CODEX_HOME/hooks.json`.
 */
function matcherFor(cli, roles) {
  const names = [];
  for (const role of roles) {
    for (const name of toolsFor(role, cli)) if (!names.includes(name)) names.push(name);
  }
  return names.join('|');
}

/** How much additionalContext this CLI inlines before it truncates. */
function inlineCap(cli) {
  return INLINE_CAP[cli] != null ? INLINE_CAP[cli] : INLINE_CAP[CLAUDE];
}

/**
 * The handful of phrases a command template cannot state tool-neutrally.
 *
 * Measured in T06: across all four templates — 1 062 lines — about six lines
 * are genuinely CLI-specific. Hand-writing a second set would copy 1 056
 * identical lines to change six, and the two would drift the first time the
 * flow changed. So the templates stay one source and these values fill the
 * gaps, delivered through the same `{token}` interpolation the templates
 * already use for slug and title.
 *
 * `ask_mechanism` and `full_auto_offer` are the substantive ones. Claude Code has a structured
 * question tool; the templates' own fallback for a CLI without one is to
 * print a numbered list and wait, which is what Codex gets. Wording is kept
 * close so a diff between the two rendered prompts stays small and readable.
 */
const DIALECT = {
  // Claude Code's phrasing is the text that shipped, character for character:
  // tokenising a line must not reword the flow for the CLI that already had
  // it. Verified by rendering the prompt before and after and diffing.
  [CLAUDE]: {
    tool_id: CLAUDE,
    ask_mechanism: 'the `AskUserQuestion` tool',
    // Line breaks are part of the value: the template's own wrapping is what
    // shipped, and tokenising a sentence must not reflow the document.
    autonomous_handoff: 'Click the\n   implement button on this spec\'s page in Frame and pick Autonomous, or run\n'
      + '   `node .frame/bin/implement-launch.js {slug}` in a fresh terminal — either\n'
      + '   one starts implementing with no further input.',
    // spec.new's closing question (full-auto-spec-flow). Five lines for both
    // CLIs, so the rendered spec.new documents stay line-for-line comparable.
    full_auto_offer: 'Ask once, with the `AskUserQuestion` tool, how the rest of this spec runs:\n'
      + '- **Step by step** — stop here; the user drives plan, tasks and implement from\n'
      + '  Frame\'s spec page, one phase per click.\n'
      + '- **Full auto** — plan, tasks and implement run to the end in one new session\n'
      + '  launched with the autonomous permission flags, with no further questions.'
  },
  [CODEX]: {
    tool_id: CODEX,
    ask_mechanism: 'a numbered list in your reply, then **waiting** for the answer',
    // Codex has `--approve-for-me`, but the launcher that would pass it still
    // resolves claude-code template paths. Saying "not yet" is honest; naming
    // a launcher that cannot serve this CLI would send the user in a circle.
    // Wrapped to the same four lines as Claude Code's, so the two rendered
    // documents stay structurally identical and the drift guard can compare
    // them line for line.
    autonomous_handoff: 'Autonomous is not\n   available for Codex yet: Frame\'s launcher still resolves Claude Code\n'
      + '   paths. Offer **guided** instead — the same task-by-task loop, paced by\n'
      + '   Codex\'s own approval prompts.',
    // Full auto needs the same flagged launch autonomous does, so Codex is
    // not offered it: the closing question collapses to step by step.
    full_auto_offer: 'Do not offer full auto: it needs Claude Code\'s autonomous permission\n'
      + 'flags, which Frame\'s launcher cannot pass to Codex yet. The only option is:\n'
      + '- **Step by step** — stop here; the user drives plan, tasks and implement from\n'
      + '  Frame\'s spec page, one phase per click. Record it without asking.\n'
      + '- (Full auto is not available for Codex.)'
  }
};

/** Phrase values for one CLI, falling back to Claude Code's. */
function dialect(cli) {
  return { ...DIALECT[CLAUDE], ...(DIALECT[cli] || {}) };
}

/**
 * What spec.new tells the user after they pick full auto (issue #224). Which
 * one is true depends on how the session started, not on the CLI, so these
 * are not dialect values: Frame fills `started` when its New spec dispatched
 * spec.new — that lane is bound to the new spec, and Frame starts the run on
 * the transition — and spec-command-hint hands over `unbound` for a
 * `/spec.new` typed into any other session. Frame never starts that one on
 * its own (full-auto-spec-flow D8); it asks, with a notice naming the spec
 * (full-auto-start-for-outside-written-specs), so `unbound` says so and keeps
 * Resume Full Auto… and the bare-CLI launch as the fallbacks.
 */
const FULL_AUTO_HANDOFF = {
  started: '*"Frame starts the full-auto run in a new session now. Without Frame open, '
    + 'run `node .frame/bin/implement-launch.js <slug> --full-auto` in a fresh terminal."*',
  unbound: '*"Frame will ask to start the run: a notice naming this spec appears in Frame '
    + 'with **Start** and **Not now**. If it does not — Frame is not open on this project, '
    + 'or you chose Not now — open the spec\'s page in Frame and click **Resume Full Auto…**, '
    + 'or run `node .frame/bin/implement-launch.js <slug> --full-auto` in a fresh terminal."*'
};

module.exports = {
  FULL_AUTO_HANDOFF,
  CLAUDE,
  CODEX,
  ROLES,
  roleOf,
  cliOf,
  cliOfTool,
  toolsFor,
  editPaths,
  searchPattern,
  shellCommand,
  matcherFor,
  inlineCap,
  patchPaths,
  dialect
};
