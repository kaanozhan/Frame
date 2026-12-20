/**
 * chiefDom — the few DOM helpers the Chief's screen, cards and side list
 * share (chief-chat-screen). Text always goes in as textContent.
 */

const { lucideIcon } = require('../dock');
const { House } = require('lucide');
const { workspaceColor } = require('../workspaces/deskModel');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function button(className, label, onClick) {
  const b = el('button', className, label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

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

module.exports = { el, button, icon, iconButton, terminalName, onEnter };
