/**
 * chatView — a chat with an agent session, for any host (shape-chat-screen T05).
 *
 * The DOM half of the chat; chatTranscript.js is the pure half. It knows the
 * session layer's events and nothing of the host: the host hands it events
 * and an adapter that carries the user's messages and answers to main.
 *
 *   const view = createChatView(container, {
 *     send(text)                         → Promise<{ ok, message? }>
 *     answerQuestion(requestId, answers) → Promise<{ ok, message? }>   (answers null = skip)
 *     answerPermission(requestId, allow) → Promise<{ ok, message? }>
 *     toolLabel?(item)                   → string | null   (null: the default label)
 *     onState?({ status, working, live })                 after each draw
 *     placeholder?, emptyText?
 *   });
 *   view.setEvents(events); view.addEvent(event);
 *   view.setLocked(text | null); view.setNotice(text | null); view.focus(); view.destroy();
 *
 * A host that wants more of the chat says so (chief-chat-screen T06); without
 * these it is as above:
 *
 *     opening: true              the first message is the user's, and is drawn
 *     rows?(items)               → the rows to draw instead of the transcript's items
 *     draw?(row)                 → a node for a row kind of the host's, or null for the default
 *     fillText?(node, text, row) an agent's text as rich nodes instead of plain text
 *     stop?()                    a Stop button while the agent works; messages may be written meanwhile
 *     takeBack?(heldId)          → Promise<{ ok, text? }> for a message shown by view.setHeld
 *     status?({ status, working, live }) → { text, working? } in place of the default line
 *     onState also says `blank`: nothing to draw yet
 *
 *   view.setHeld([{ id, text }], note)  messages that wait to go out, below the last row
 *   view.dock, view.intro               empty elements of the host's: above the message box, and
 *                                       in place of the conversation while it is empty
 *   view.setPhase(status)               the session's status as the host knows it ('starting', …)
 *   view.setDraft(text), view.draft()   what is in the message box; view.redraw()
 *
 * Agent and user text are plain text (textContent, pre-wrapped): never HTML.
 * Items are keyed by the seq of the event that made them, so an event that
 * arrives twice is drawn once, and only a changed item is drawn again.
 */

const T = require('./chatTranscript');
const { toolDetail } = require('./toolDetail');

const SCROLL_SLACK = 48;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function button(className, text, onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function defaultToolLabel(item) {
  const detail = toolDetail(item.input);
  return detail ? `${item.name} · ${detail}` : item.name;
}

function createChatView(container, adapter = {}) {
  const events = new Map(); // seq → event
  const rendered = new Map(); // key → { sig, node }
  const picks = new Map(); // requestId → { [question]: label[] }
  let current = T.transcript([]);
  let locked = null;
  let sending = false;
  let destroyed = false;
  let held = [];
  let phase = null; // the host's own word on the session, over the transcript's

  container.classList.add('chat-view');
  const list = el('div', 'chat-view-list');
  list.setAttribute('role', 'log');
  list.setAttribute('aria-live', 'polite');
  const empty = el('div', 'chat-view-empty', adapter.emptyText || '');
  const intro = el('div', 'chat-view-intro');
  const waiting = el('div', 'chat-view-held');
  const dock = el('div', 'chat-view-dock');
  const status = el('div', 'chat-view-status');
  const notice = el('div', 'chat-view-notice');
  notice.hidden = true;
  const noticeText = el('span', 'chat-view-notice-text');
  notice.append(noticeText, button('chat-view-notice-close', '×', () => setNotice(null)));
  notice.lastChild.setAttribute('aria-label', 'Dismiss');

  const composer = el('form', 'chat-view-composer');
  const input = el('textarea', 'chat-view-input');
  input.rows = 1;
  input.placeholder = adapter.placeholder || 'Message the agent…';
  const sendBtn = el('button', 'chat-view-send', 'Send');
  sendBtn.type = 'submit';
  composer.append(input);
  const stopBtn = adapter.stop ? button('chat-view-btn chat-view-stop', 'Stop', () => act([stopBtn], () => adapter.stop())) : null;
  if (stopBtn) composer.append(stopBtn);
  composer.append(sendBtn);
  container.replaceChildren(list, empty, intro, status, notice, dock, composer);

  // ─── Drawing ────────────────────────────────────────────────

  function nearBottom() {
    return list.scrollHeight - list.scrollTop - list.clientHeight < SCROLL_SLACK;
  }

  function setNotice(text) {
    noticeText.textContent = text || '';
    notice.hidden = !text;
  }

  /** Run an adapter call with the given controls disabled; a refusal shows its sentence. */
  async function act(controls, fn) {
    for (const c of controls) c.disabled = true;
    let result;
    try {
      result = await fn();
    } catch (err) {
      result = { ok: false, message: err && err.message };
    }
    if (destroyed) return result;
    if (!result || !result.ok) {
      setNotice((result && result.message) || 'That did not go through. Try again.');
      for (const c of controls) c.disabled = false;
    } else {
      setNotice(null);
    }
    return result;
  }

  function drawText(item) {
    const node = el('div', `chat-view-msg chat-view-msg-${item.kind}`);
    const rich = item.kind === 'agent' && adapter.fillText;
    const body = el('div', `chat-view-msg-text${rich ? ' chat-view-rich' : ''}`, rich ? null : item.text);
    if (rich) adapter.fillText(body, item.text, item);
    node.append(body);
    return node;
  }

  function drawActivity(item) {
    const label = (adapter.toolLabel && adapter.toolLabel(item)) || defaultToolLabel(item);
    const node = el('div', `chat-view-activity chat-view-activity-${item.state}`);
    node.append(el('span', 'chat-view-activity-dot'), el('span', 'chat-view-activity-label', label));
    if (item.state === 'error' && item.resultText) node.title = item.resultText;
    return node;
  }

  function drawNotice(item) {
    return el('div', `chat-view-line chat-view-line-${item.kind}`, item.text);
  }

  function drawPermission(item) {
    const node = el('div', 'chat-view-card chat-view-permission');
    const detail = toolDetail(item.input);
    if (!item.live) {
      const verdict = item.allow === true ? 'Allowed' : item.allow === false ? 'Denied' : 'Not answered';
      node.classList.add('chat-view-card-settled');
      node.append(el('div', 'chat-view-card-title', `${verdict}: ${item.tool}${detail ? ` · ${detail}` : ''}`));
      return node;
    }
    node.append(el('div', 'chat-view-card-title', `The agent wants to use ${item.tool}`));
    if (detail) node.append(el('pre', 'chat-view-card-detail', detail));
    const row = el('div', 'chat-view-card-actions');
    const allow = button('chat-view-btn chat-view-btn-primary', 'Allow', () => act([allow, deny], () => adapter.answerPermission(item.requestId, true)));
    const deny = button('chat-view-btn', 'Deny', () => act([allow, deny], () => adapter.answerPermission(item.requestId, false)));
    row.append(allow, deny);
    node.append(row);
    return node;
  }

  function drawQuestion(item) {
    const node = el('div', 'chat-view-card chat-view-question');
    if (!item.live) {
      node.classList.add('chat-view-card-settled');
      const lines = item.answers === undefined ? ['Not answered'] : T.answerLines(item.questions, item.answers);
      for (const q of item.questions) node.append(el('div', 'chat-view-card-title', q.question));
      for (const line of lines) node.append(el('div', 'chat-view-answer', line));
      return node;
    }
    const chosen = picks.get(item.requestId) || {};
    picks.set(item.requestId, chosen);
    const oneClick = T.answersOnClick(item.questions);
    const controls = [];
    const typed = new Map(); // question → input
    const send = (answers) => act(controls, () => adapter.answerQuestion(item.requestId, answers));

    for (const q of item.questions) {
      const block = el('div', 'chat-view-q');
      if (q.header) block.append(el('div', 'chat-view-q-header', q.header));
      block.append(el('div', 'chat-view-card-title', q.question));
      const options = el('div', 'chat-view-options');
      for (const opt of q.options) {
        const b = button('chat-view-option', '', () => {
          if (oneClick) {
            send({ [q.question]: opt.label });
            return;
          }
          const now = chosen[q.question] || [];
          const on = now.includes(opt.label);
          chosen[q.question] = q.multiSelect
            ? (on ? now.filter((l) => l !== opt.label) : [...now, opt.label])
            : (on ? [] : [opt.label]);
          for (const sibling of options.children) {
            sibling.setAttribute('aria-pressed', String((chosen[q.question] || []).includes(sibling.dataset.label)));
          }
        });
        b.dataset.label = opt.label;
        b.setAttribute('aria-pressed', String((chosen[q.question] || []).includes(opt.label)));
        b.append(el('span', 'chat-view-option-label', opt.label));
        if (opt.description) b.append(el('span', 'chat-view-option-desc', opt.description));
        options.append(b);
        controls.push(b);
      }
      block.append(options);
      const own = el('input', 'chat-view-q-input');
      own.type = 'text';
      own.placeholder = 'Or type your own answer';
      own.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        const answers = T.questionAnswers(item.questions, chosen, Object.fromEntries([...typed].map(([k, v]) => [k, v.value])));
        if (answers) send(answers);
      });
      typed.set(q.question, own);
      controls.push(own);
      block.append(own);
      node.append(block);
    }

    const row = el('div', 'chat-view-card-actions');
    if (!oneClick) {
      const submit = button('chat-view-btn chat-view-btn-primary', 'Send answers', () => {
        const answers = T.questionAnswers(item.questions, chosen, Object.fromEntries([...typed].map(([k, v]) => [k, v.value])));
        if (answers) send(answers);
        else setNotice('Pick an option or type an answer first, or skip the question.');
      });
      controls.push(submit);
      row.append(submit);
    }
    const skip = button('chat-view-btn', 'Skip', () => send(null));
    controls.push(skip);
    row.append(skip);
    node.append(row);
    return node;
  }

  function drawHeld() {
    waiting.replaceChildren(...held.map((m) => {
      const node = el('div', 'chat-view-msg chat-view-msg-user chat-view-msg-held');
      node.append(el('div', 'chat-view-msg-text', m.label || m.text));
      if (adapter.takeBack) {
        const back = button('chat-view-link', 'Take back', async () => {
          const r = await act([back], () => adapter.takeBack(m.id));
          if (!r || !r.ok || !r.text || destroyed) return;
          setDraft(input.value.trim() ? `${r.text}\n\n${input.value}` : r.text);
          input.focus();
        });
        node.append(back);
      }
      return node;
    }));
    if (held.length && held.note) waiting.append(el('div', 'chat-view-held-note', held.note));
  }

  function draw(item) {
    const own = adapter.draw && adapter.draw(item);
    if (own) return own;
    if (item.kind === 'user' || item.kind === 'agent') return drawText(item);
    if (item.kind === 'activity') return drawActivity(item);
    if (item.kind === 'permission') return drawPermission(item);
    if (item.kind === 'question') return drawQuestion(item);
    return drawNotice(item);
  }

  function statusText(t) {
    if (locked) return locked;
    if (t.live.length) return 'Waiting for your answer.';
    if (t.working) return 'The agent is working…';
    if (t.status === 'stopped') return 'The session is stopped. Send a message to pick it up again.';
    return '';
  }

  function render() {
    if (destroyed) return;
    const stick = nearBottom();
    current = T.transcript([...events.values()], { opening: Boolean(adapter.opening) });
    if (phase) current = { ...current, status: phase, working: phase === 'working' && current.live.length === 0 };
    const rows = adapter.rows ? adapter.rows(current.items) : current.items;
    const keys = new Set(rows.map((i) => i.key));
    for (const [key, entry] of rendered) {
      if (!keys.has(key)) {
        entry.node.remove();
        rendered.delete(key);
      }
    }
    let previous = null;
    for (const item of rows) {
      const sig = JSON.stringify(item);
      const had = rendered.get(item.key);
      let node = had && had.node;
      if (!had || had.sig !== sig) {
        node = draw(item);
        node.dataset.key = String(item.key);
        if (had) had.node.replaceWith(node);
        rendered.set(item.key, { sig, node });
      }
      const want = previous ? previous.nextSibling : list.firstChild;
      if (want !== node) list.insertBefore(node, want);
      previous = node;
    }
    for (const requestId of [...picks.keys()]) if (!current.live.includes(requestId)) picks.delete(requestId);
    if (waiting.childNodes.length) list.append(waiting); else waiting.remove();

    const blank = rows.length === 0 && held.length === 0;
    empty.hidden = !blank || !adapter.emptyText;
    intro.hidden = !blank || !intro.childNodes.length;
    list.hidden = !intro.hidden;
    const line = !locked && adapter.status ? (adapter.status({ status: current.status, working: current.working, live: current.live }) || {}) : { text: statusText(current), working: current.working };
    status.textContent = line.text || '';
    status.hidden = !line.text;
    status.classList.toggle('chat-view-status-working', Boolean(line.working) && !locked);
    const busy = current.status === 'working' || current.status === 'starting';
    if (stopBtn) {
      stopBtn.hidden = !busy;
      if (!busy) stopBtn.disabled = false; // ready for the next turn
    }
    sendBtn.disabled = Boolean(locked) || sending || (busy && !adapter.stop);
    input.disabled = Boolean(locked);
    composer.hidden = Boolean(locked);
    if (stick) list.scrollTop = list.scrollHeight;
    if (adapter.onState) adapter.onState({ status: current.status, working: current.working, live: current.live, blank });
  }

  // ─── The composer ──────────────────────────────────────────

  function grow() {
    input.style.height = 'auto';
    const border = input.offsetHeight - input.clientHeight; // scrollHeight leaves it out
    input.style.height = `${Math.min(input.scrollHeight + border, 200)}px`;
  }

  /** With messages waiting in a conversation at rest, an empty box lets them go. */
  function canSend(text) {
    return Boolean(text) || (held.length > 0 && current.status !== 'working' && current.status !== 'starting');
  }

  function setDraft(text) {
    input.value = text || '';
    grow();
  }

  async function submit() {
    const text = input.value.trim();
    if (sendBtn.disabled || !canSend(text)) return;
    sending = true;
    render();
    // A host that takes messages at any time clears the box now; a refusal brings the text back.
    if (adapter.stop) setDraft('');
    const result = await act([], () => adapter.send(text));
    sending = false;
    if (destroyed) return;
    if (result && result.ok) {
      if (!adapter.stop) setDraft('');
      else list.scrollTop = list.scrollHeight;
    } else if (adapter.stop) {
      setDraft(input.value.trim() ? `${text}\n\n${input.value}` : text);
    }
    render();
    input.focus();
  }

  composer.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  input.addEventListener('input', grow);

  // ─── The host's handle ─────────────────────────────────────

  return {
    /** Replace every event (a fresh load). */
    setEvents(list_) {
      events.clear();
      for (const e of T.orderEvents(list_)) events.set(e.seq, e);
      render();
      list.scrollTop = list.scrollHeight;
    },
    /** One more event (a push); one already held is ignored. */
    addEvent(event) {
      const [e] = T.orderEvents([event]);
      if (!e || events.has(e.seq)) return;
      events.set(e.seq, e);
      render();
    },
    /** Close the composer with a line saying why (null opens it again). */
    setLocked(text) {
      locked = text || null;
      render();
    },
    setNotice,
    /** Messages that wait to go out, oldest first; `note` says when they will. */
    setHeld(messages, note = '') {
      held = [...(messages || [])];
      held.note = note;
      drawHeld();
      render();
    },
    setPhase(value) {
      phase = value || null;
      render();
    },
    setDraft,
    draft: () => input.value,
    setPlaceholder(text) { input.placeholder = text; },
    redraw: render,
    dock,
    intro,
    state() {
      return { status: current.status, working: current.working, live: current.live };
    },
    focus() {
      if (!input.disabled) input.focus();
    },
    destroy() {
      destroyed = true;
      container.replaceChildren();
      container.classList.remove('chat-view');
    },
  };
}

module.exports = { createChatView, toolDetail };
