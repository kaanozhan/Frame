/**
 * chiefPeek — what waits on the user over every machine's Chief, in a popover
 * beside the sidebar (chief-chat-screen T10): decide without leaving the
 * workspace you are in. Opened from the count on the Chief row, from the same
 * count in the collapsed strip, and from the notice of a new card.
 *
 *   createPeek({ list, decide, openTerminal, blocked, note, openChief, anchor, onToggle })
 *   → { open(), close(), toggle(), draw(), isOpen() }
 *
 * `anchor()` is the element it stands beside; the cards are the dock's own.
 */

const { createDeck } = require('./decisionCard');
const { el, button } = require('./chiefDom');

const GAP = 8;

function createPeek({ list, decide, openTerminal, blocked, note, openChief, anchor, onToggle }) {
  let node = null;
  let deck = null;
  let trouble = null;

  function place() {
    const at = anchor();
    if (!node || !at) return;
    const r = (at.closest('.desk-row') || at).getBoundingClientRect(); // beside the whole row, so the number stays in view
    node.style.left = `${Math.round(Math.min(r.right + GAP, window.innerWidth - node.offsetWidth - GAP))}px`;
    node.style.top = `${Math.round(Math.max(GAP, Math.min(r.top - 6, window.innerHeight - node.offsetHeight - GAP)))}px`;
  }

  function build() {
    node = el('div', 'chief-peek');
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-label', 'What the Chief waits on you for');
    const holder = el('div');
    trouble = el('p', 'chief-peek-trouble');
    trouble.setAttribute('role', 'alert');
    trouble.hidden = true;
    const foot = el('div', 'chief-peek-foot');
    foot.append(button('chief-link', 'Open the Chief', () => { close(); openChief(); }));
    node.append(holder, trouble, foot);
    deck = createDeck(holder, {
      list, blocked, note,
      decide: (d, reply) => { trouble.hidden = true; return decide(d, reply); },
      openTerminal: (d, id) => { close(); openTerminal(d, id); },
      problem: (text) => { trouble.textContent = text; trouble.hidden = !text; place(); },
    });
    node.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
      const at = anchor();
      if (at) at.focus();
    });
    document.body.append(node);
  }

  const outside = (e) => { if (node && !node.contains(e.target) && !e.target.closest('[data-chief-peek]')) close(); };

  function open() {
    if (node || !list().length) return;
    build();
    deck.draw();
    place();
    deck.focus();
    document.addEventListener('mousedown', outside, true);
    window.addEventListener('resize', place);
    onToggle();
  }

  function close() {
    if (!node) return;
    document.removeEventListener('mousedown', outside, true);
    window.removeEventListener('resize', place);
    node.remove();
    node = null;
    onToggle();
  }

  return {
    open,
    close,
    toggle: () => (node ? close() : open()),
    isOpen: () => !!node,
    /** Something waiting changed. Nothing left: it closes. */
    draw() {
      if (!node) return;
      if (!list().length) { close(); return; }
      deck.draw();
      place();
    },
  };
}

module.exports = { createPeek };
