/**
 * chiefDom — the few DOM helpers the Chief's screen, cards and side list
 * share (chief-chat-screen), on top of the chat view's own.
 */

const { lucideIcon } = require('../dock');
const { el, button } = require('../chat/chatDom');
const { House } = require('lucide');
const { workspaceColor } = require('../workspaces/deskModel');

/** A lucide icon as a node: Frame's own markup, never an agent's. */
function icon(data, size = 14) {
  const holder = el('span', 'chief-icon');
  holder.setAttribute('aria-hidden', 'true');
  holder.innerHTML = lucideIcon(data, size);
  return holder;
}

function iconButton(data, label, onClick, size = 16) {
  const b = button('chief-icon-btn', null, onClick);
  b.setAttribute('aria-label', label);
  b.title = label;
  b.append(icon(data, size));
  return b;
}

/** A terminal as the user knows it: its workspace's color and name, then its own name. */
function terminalName(t, { onOpen } = {}) {
  const node = onOpen ? button('chief-who', null, onOpen) : el('span', 'chief-who');
  if (t.workspaceName) {
    if (t.workspaceId === 'main') node.append(icon(House, 13));
    else {
      const swatch = el('span', 'ws-swatch');
      swatch.style.setProperty('--ws-color', workspaceColor(t.workspaceName));
      node.append(swatch);
    }
    node.append(el('span', 'chief-who-ws', t.workspaceName));
  }
  if (t.name) node.append(el('span', 'chief-who-name', t.name));
  return node;
}

/** Enter decides, without the key reaching the terminal shortcuts; an IME's Enter does not. */
function onEnter(input, fn) {
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    fn();
  });
}

/**
 * An agent's options to pick from. `options` are chiefModel.answerOptions';
 * one that needs typing is answered in its terminal. `suggested`: the Chief's.
 */
function optionList(options, { name, picked, suggested = null, onPick }) {
  const group = el('div', 'chief-ask-options');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Answer');
  const mark = (n) => { for (const row of group.children) row.classList.toggle('on', Number(row.dataset.n) === n); };
  for (const o of options) {
    const row = el('label', 'chief-ask-option');
    row.dataset.n = o.n;
    const radio = el('input');
    radio.type = 'radio';
    radio.name = name;
    radio.dataset.id = `${name}-${o.n}`;
    radio.checked = o.n === picked;
    radio.disabled = !!o.typed;
    radio.dataset.off = String(!!o.typed);
    radio.addEventListener('change', () => { mark(o.n); onPick(o.n); });
    row.append(radio, el('span', null, o.label));
    if (o.typed) { row.classList.add('off'); row.append(el('em', null, 'Answer this one in the terminal')); }
    else if (o.n === suggested) row.append(el('em', null, "Chief's pick"));
    group.append(row);
  }
  mark(picked);
  return group;
}

/** A question as its screen shows it: kept in lines when it has them. */
const questionText = (text) => (text.includes('\n') ? el('pre', 'chief-ask-code', text) : el('p', null, text));

module.exports = { el, button, icon, iconButton, terminalName, onEnter, optionList, questionText };
