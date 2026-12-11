# Shape in its own chat screen

## Problem
Shape opens a terminal lane. The agent writes its proposed split as text, the user discusses it in the TUI and approves by typing a yes, and the agent then runs the staged `shape-brief.js`. The result of this step is a list of specs and tasks, but there is nowhere to look at it as parts, and a terminal is the wrong place to talk it over (brief #2).

## Goal
Shape opens a screen of its own instead of a terminal lane. The shaping prompt runs in the background on the session layer from part `agent-chat-sessions`. When the agent proposes a split, the screen shows it as parts (title, key, shape, type, definition), and a chat beside it lets the user ask questions and request changes. Approve writes the shape. The chat view is built as a component that Discuss and the Chief can host later, with Shape's own pieces (prompt, proposal card, Approve) kept outside it.

## Constraints
- Shape's write rules stay: one `brief.shape` per approval, validated in main against the same rules as today (`cloudShape.js`, mirroring `shapeBriefInputSchema`). Main re-reads the brief before writing; the renderer is untrusted.
- The brief's description is never rewritten. Shaping never writes a part into the repo: Run, not Shape, turns a part into a spec or task.
- The prompt keeps today's shaping rules: one part by default, split only when too broad, propose without questioning first, definitions as `spec.md` sections or task fields, details left under Open Questions / Notes, the session ends on "ready to run". The proposal reaches Frame through a host tool instead of a staged command.
- A brief has one open session at a time, whatever its purpose, as with lanes today; the brief card and detail keep showing that shaping is in progress and lead back to it.
- Server refusals come back as sentences, as today.

## Success Criteria
- When the user clicks Shape on an open, unshaped work brief, then the Shape screen opens with the brief's number and title, shaping starts in the background, and no terminal lane opens.
- When the agent proposes a split, then the screen shows each part's title, key, shape, type and definition, and the chat stays open.
- When the user asks for a change in the chat, then the agent proposes again and the screen shows the new set in place of the old one.
- When the agent asks a question with options, then the options can be clicked in the chat.
- When the user approves, then Frame calls `brief.shape` once with the parts shown, the screen says the brief is shaped and its parts are ready to run, and the brief card reads "N specs · M tasks".
- When the server refuses the shape, then the screen shows the server's sentence and nothing is written.
- When the user leaves the screen while shaping runs and comes back through the brief, then the conversation and the latest proposal are still there.
- When the Shape screen's code is read, then the chat view and the session layer hold nothing Shape-specific: the prompt, the proposal card and Approve live in Shape's host.

## Out of Scope
- Discuss and the Chief on the chat view (later work that reuses it).
- Start Work's dialog (three places) and the lane it opens for `/spec.plan`.
- Run, which turns a part into a local spec or task.

## Open Questions
- Where the screen lives: among the lanes with a status on Home (option C in the "Brief Arayüzleri" artifact), or as a page of the Briefs view.
- Can the user edit parts directly on the card (title, spec/task, type), or only by asking in the chat (question 2 of the artifact)?
- Is "Open in terminal", the same session resumed in a terminal lane, offered (question 5)?
- When the default AI tool is Codex and the session layer has no Codex adapter yet: the terminal lane as today, or Claude.
- Whether the button keeps the label Shape.
- What happens to the staged `shape-brief.js` and its bus once no lane uses them, and to Shape lanes already open when this ships.
- Does a shaping session come back after Frame restarts.
