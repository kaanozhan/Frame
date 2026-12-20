/**
 * decisionCard — one thing that waits on the user, drawn (chief-chat-screen T08).
 *
 * The same card in the screen's dock and in the sidebar's popover. It shows
 * exactly what will happen (chiefModel.decision), with one button that does
 * it and says so, and Reject, which may carry a reason back to the Chief.
 * What the user changed in a card — an edited message, another option, a
 * reason half written — is kept by the decision's id, so stepping to another
 * card, or the list changing, loses nothing.
 *
 *   decisionCard(d, { decide({ decision, text, reason, answers }) → { ok, message? },
 *                     openTerminal?(id), problem(text), blocked? })
 */

const { TriangleAlert, ChevronLeft, ChevronRight } = require('lucide');
const M = require('./chiefModel');
const { questionForm } = require('../chat/questionForm');
const { el, button, icon, iconButton, onEnter, optionList, questionText } = require('./chiefDom');

const edits = new Map(); // decision id → { text?, choice?, rejecting?, reason?, chosen? }

function editOf(id) {
  if (!edits.has(id)) edits.set(id, {});
  return edits.get(id);
}

/** Forget the edits of everything that no longer waits. */
function keepEdits(ids) {
  for (const id of [...edits.keys()]) if (!ids.has(id)) edits.delete(id);
}

const time = (at) => (at ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

function decisionCard(d, { decide, openTerminal = null, problem, blocked = '' }) {
  const edit = editOf(d.id);
  const card = el('article', `chief-ask kind-${d.kind}`);
  card.tabIndex = -1;
  const head = el('header', 'chief-ask-head');
  head.append(el('span', 'chief-ask-verb', d.verb));
  if (d.target) head.append(openTerminal ? button('chief-who', d.target.label, () => openTerminal(d.target.id)) : el('span', 'chief-who', d.target.label));
  card.setAttribute('aria-label', [d.verb, d.target && d.target.label].filter(Boolean).join(' '));
  head.append(el('span', 'chief-gap'), el('time', null, time(d.at)));
  const body = el('div', 'chief-ask-body');
  const foot = el('footer', 'chief-ask-foot');
  card.append(head, body, foot);

  let sending = false;
  async function finish(reply) {
    if (sending) return;
    sending = true;
    card.classList.add('deciding');
    if (card.contains(document.activeElement)) card.focus(); // a disabled control would drop the focus to the page
    for (const c of card.querySelectorAll('button, input, textarea')) c.disabled = true;
    const r = await decide(reply);
    if (r && r.ok) return; // the list changes and takes the card with it
    sending = false;
    problem((r && r.message) || 'That did not go through. Try again.');
    card.classList.remove('deciding');
    for (const c of card.querySelectorAll('button, input, textarea')) c.disabled = c.dataset.off === 'true';
    drawFoot();
  }

  // ── what will happen
  const primary = { label: d.yes || '', enabled: true, reply: () => ({ decision: 'approved' }) };
  let warning = null;
  const warn = (text) => {
    if (!warning) { warning = el('p', 'chief-ask-warning'); warning.append(icon(TriangleAlert), el('span')); body.append(warning); }
    warning.hidden = !text;
    warning.lastChild.textContent = text || '';
  };

  if (d.kind === 'send' || d.kind === 'shell') {
    const area = el('textarea', d.kind === 'shell' ? 'mono' : '');
    area.value = edit.text === undefined ? d.text : edit.text;
    area.rows = Math.min(8, Math.max(2, area.value.split('\n').length));
    area.spellcheck = false;
    area.setAttribute('aria-label', d.kind === 'shell' ? 'Command to run' : 'Message to send');
    const changed = () => {
      const now = area.value !== d.text;
      primary.label = d.kind === 'shell' ? (now ? 'Run edited command' : 'Run command') : (now ? 'Send edited' : 'Send');
      primary.enabled = !!area.value.trim();
      primary.reply = () => (now ? { decision: 'edited', text: area.value } : { decision: 'approved' });
    };
    area.addEventListener('input', () => { edit.text = area.value; changed(); drawFoot(); });
    changed();
    body.append(area);
  } else if (d.kind === 'answer') {
    if (d.question) body.append(questionText(d.question));
    const picked = () => (edit.choice === undefined ? d.choice : edit.choice);
    const follow = () => {
      const b = M.answerButton(d.options, picked());
      Object.assign(primary, { label: b.label, enabled: b.enabled, reply: () => (picked() === d.choice ? { decision: 'approved' } : { decision: 'edited', text: String(picked()) }) });
      warn(b.warning);
    };
    body.append(optionList(d.options, { name: `chief-answer-${d.id}`, picked: picked(), suggested: d.choice, onPick: (n) => { edit.choice = n; follow(); drawFoot(); } }));
    follow();
  } else if (d.kind === 'work') {
    const list = el('dl', 'chief-ask-facts');
    for (const [k, v] of d.facts) if (v) list.append(el('dt', null, k), el('dd', null, v));
    body.append(list);
  } else if (d.kind === 'permission') {
    if (d.say) body.append(el('p', null, d.say));
    if (d.command) body.append(el('pre', 'chief-ask-code', d.command));
  } else if (d.kind === 'question') {
    edit.chosen = edit.chosen || {};
    body.append(questionForm(d.questions, { chosen: edit.chosen, problem, send: (answers) => finish({ answers }) }));
  }
  if (d.warning) warn(d.warning);

  // ── the decision
  function reject() {
    const reason = (edit.reason || '').trim();
    finish({ decision: 'rejected', ...(reason ? { reason } : {}) });
  }

  function drawFoot({ focus = null } = {}) {
    const nodes = [];
    if (blocked) nodes.push(el('span', 'chief-ask-blocked', blocked));
    else if (d.kind !== 'question' && edit.rejecting) {
      const why = el('input');
      why.type = 'text';
      why.value = edit.reason || '';
      why.placeholder = 'Tell the Chief why (optional)';
      why.maxLength = 2000;
      why.setAttribute('aria-label', 'Why not');
      why.addEventListener('input', () => { edit.reason = why.value; });
      onEnter(why, reject);
      nodes.push(why, button('chief-btn danger', 'Reject', reject), button('chief-btn', 'Back', () => { edit.rejecting = false; drawFoot({ focus: '.reject' }); }));
    } else if (d.kind !== 'question') {
      const yes = button('chief-btn primary', primary.label, () => finish(primary.reply()));
      yes.disabled = !primary.enabled;
      nodes.push(yes, button('chief-btn reject', 'Reject', () => { edit.rejecting = true; drawFoot({ focus: 'input' }); }));
    }
    if (d.target && openTerminal && !edit.rejecting) nodes.push(el('span', 'chief-gap'), button('chief-link', 'Open terminal', () => openTerminal(d.target.id)));
    foot.hidden = !nodes.length;
    foot.replaceChildren(...nodes);
    const to = focus && foot.querySelector(focus);
    if (to) to.focus();
  }
  drawFoot();
  return card;
}

/**
 * Everything that waits, one card at a time, the oldest first; ‹ › steps and
 * deciding brings the next one. The card on screen is kept while its decision
 * does not change, so a redraw never drops what is being typed.
 *
 *   createDeck(holder, { list() → decisions, decide(d, reply), openTerminal?(d, id),
 *                        problem(text), blocked?(d) → text, note?(d) → text })
 *   draw(scope) · focus()       `scope`: which list this is (a project and machine)
 */
function createDeck(holder, { list, decide, openTerminal = null, problem, blocked = () => '', note = () => '' }) {
  const looking = new Map(); // scope → id of the decision on screen
  let shown = null;          // { scope, id, sig, node, at }

  function draw(scope = '') {
    const all = list();
    if (!all.length) {
      shown = null;
      looking.delete(scope);
      holder.replaceChildren();
      return;
    }
    let at = all.findIndex((d) => d.id === looking.get(scope));
    if (at < 0) at = Math.min(shown && shown.scope === scope ? shown.at : 0, all.length - 1);
    const d = all[at];
    looking.set(scope, d.id);
    const had = holder.contains(document.activeElement);
    const why = blocked(d);
    const sig = JSON.stringify([d, why]);
    if (!shown || shown.scope !== scope || shown.id !== d.id || shown.sig !== sig || shown.node.classList.contains('deciding')) {
      shown = { scope, id: d.id, sig, node: decisionCard(d, { decide: (reply) => decide(d, reply), openTerminal: openTerminal && ((id) => openTerminal(d, id)), problem, blocked: why }) };
    }
    shown.at = at;
    const head = el('div', 'chief-dock-head');
    head.append(el('span', 'chief-dot tone-approval'), el('h2', null, 'Waiting on you'));
    if (all.length > 1) head.append(el('span', 'chief-dock-at', `${at + 1} of ${all.length}`));
    if (note(d)) head.append(el('span', 'chief-dock-at', note(d)));
    if (all.length > 1) {
      const step = (by, id) => { looking.set(scope, all[(at + by + all.length) % all.length].id); draw(scope); holder.querySelector(`[data-id=${id}]`).focus(); };
      const before = iconButton(ChevronLeft, 'Previous', () => step(-1, 'before'), 14);
      const next = iconButton(ChevronRight, 'Next', () => step(1, 'next'), 14);
      before.dataset.id = 'before';
      next.dataset.id = 'next';
      head.append(el('span', 'chief-gap'), before, next);
    }
    if (holder.lastChild !== shown.node) {
      holder.replaceChildren(head, shown.node);
      // The next card, not its button: a second Enter must not decide it too.
      if (had) shown.node.focus();
    } else holder.firstChild.replaceWith(head);
  }

  return { draw, focus: () => { if (shown) shown.node.focus(); } };
}

module.exports = { createDeck, keepEdits };
