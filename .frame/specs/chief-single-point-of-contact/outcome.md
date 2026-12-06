# Outcome — Chief as the single point of contact

## T01 — Re-check every delivery before writing

Added `leadRules.deliveryRefusal(item, target, ctx)`: right before every write the pump now re-runs `sendRefusal` and cancels an item that was asked for an agent when the terminal has none any more, so a later-approved or queued message is never typed into the shell an exited Claude left behind. `enqueueDelivery` gained `{ expectAgent, system }`; `terminal_send` passes the agent seen at request time (the approval path delivers minutes later), and the Start-queue prompt and the queue-start prompt are `system` items (allowed into the Chief itself, still caught by the agent-gone check). Verified with a scratch host: a send queued behind a working Claude was cancelled with zero writes after the shell came back, and a later send to a ready Claude was delivered.

_Captured: 2026-12-06 · 3 file changes_

---

## T02 — Require a card for sends to plain shells in every mode

`leadRules.needsApproval(action, mode, { shellTarget })` now returns true for a shell target in every mode (an action that opts out, such as a read, still never asks). `terminal_send` treats a target with no agent as a shell target, so full auto still raises a card there; the card's summary ends with "— runs as a shell command" and its payload carries `shell: true` for the renderer. Verified with a scratch host in full auto: a send to a ready Claude was delivered at once, a send to a ready shell returned `pending_approval` with one card.

_Captured: 2026-12-06 · 3 file changes_

---

