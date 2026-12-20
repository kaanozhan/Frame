/**
 * richText — an agent's Markdown as DOM nodes, never as HTML (chief-chat-screen T05).
 *
 * `toTree` is pure: Markdown → a small tree of `{ tag, … }` nodes and strings,
 * from marked's tokens. `toDom` builds it with createElement and text nodes.
 * No HTML string is made at any point, so nothing in an agent's text can run:
 * raw HTML is shown as the text it is, only http(s) and mailto links are
 * links (Frame opens them outside), and an image is a link to it.
 *
 * `links(text)` lets a host turn parts of the prose into buttons:
 * → [{ text, ref? }]; a part with a `ref` is drawn as one and `onRef(ref)` runs on click.
 */

const { marked } = require('marked');

const SAFE_URL = /^(https?:|mailto:)/i;
const MAX_DEPTH = 12;

const plain = (text) => [{ text }];

/** Markdown → [node]. A node is a string or { tag, children, href?, ref?, start?, align?, checked? }. */
function toTree(markdown, { links = plain } = {}) {
  const source = typeof markdown === 'string' ? markdown : '';
  let tokens;
  try {
    tokens = marked.lexer(source, { gfm: true, breaks: true });
  } catch {
    return source ? [{ tag: 'p', children: [source] }] : [];
  }
  return blocks(tokens, links, 0);
}

function text(value, links) {
  return links(value).filter((part) => part && part.text).map((part) => (part.ref === undefined ? part.text : { tag: 'ref', ref: part.ref, children: [part.text] }));
}

function blocks(tokens, links, depth) {
  const out = [];
  for (const t of tokens || []) {
    if (depth > MAX_DEPTH) { if (t.raw) out.push(t.raw); continue; }
    const inner = () => inline(t.tokens, links, depth + 1);
    switch (t.type) {
      case 'space': case 'def': break;
      case 'heading': out.push({ tag: 'h', children: inner() }); break; // one size: a chat has no chapters
      case 'paragraph': out.push({ tag: 'p', children: inner() }); break;
      case 'text': out.push({ tag: 'span', children: t.tokens ? inner() : text(unescape(t.text), links) }); break;
      case 'code': out.push({ tag: 'pre', children: [t.text] }); break;
      case 'blockquote': out.push({ tag: 'blockquote', children: blocks(t.tokens, links, depth + 1) }); break;
      case 'hr': out.push({ tag: 'hr', children: [] }); break;
      case 'list':
        out.push({
          tag: t.ordered ? 'ol' : 'ul', ...(t.ordered && Number(t.start) !== 1 ? { start: Number(t.start) } : {}),
          children: t.items.map((item) => ({ tag: 'li', ...(item.task ? { checked: !!item.checked } : {}), children: blocks(item.tokens.filter((x) => x.type !== 'checkbox'), links, depth + 1) })),
        });
        break;
      case 'table': {
        const row = (cells, tag) => ({ tag: 'tr', children: cells.map((c, i) => ({ tag, ...(t.align[i] ? { align: t.align[i] } : {}), children: inline(c.tokens, links, depth + 1) })) });
        out.push({ tag: 'table', children: [row(t.header, 'th'), ...t.rows.map((r) => row(r, 'td'))] });
        break;
      }
      case 'html': out.push({ tag: 'p', children: [t.text.trim()] }); break;
      default: if (t.raw) out.push({ tag: 'p', children: [t.raw.trim()] });
    }
  }
  return out;
}

function inline(tokens, links, depth) {
  const out = [];
  for (const t of tokens || []) {
    if (depth > MAX_DEPTH) { if (t.raw) out.push(t.raw); continue; }
    const inner = (l = links) => inline(t.tokens, l, depth + 1);
    switch (t.type) {
      case 'text': out.push(...(t.tokens ? inner() : text(unescape(t.text), links))); break;
      case 'escape': out.push(unescape(t.text)); break;
      case 'strong': out.push({ tag: 'strong', children: inner() }); break;
      case 'em': out.push({ tag: 'em', children: inner() }); break;
      case 'del': out.push({ tag: 'del', children: inner() }); break;
      case 'codespan': out.push({ tag: 'code', children: text(unescape(t.text), links) }); break;
      case 'br': out.push({ tag: 'br', children: [] }); break;
      case 'link':
        if (SAFE_URL.test(t.href)) out.push({ tag: 'a', href: t.href, children: inner(plain) });
        else out.push(...inner()); // a file path or an anchor: its words, no dead link
        break;
      case 'image':
        out.push(SAFE_URL.test(t.href) ? { tag: 'a', href: t.href, children: [t.text || t.href] } : (t.text || ''));
        break;
      case 'html': out.push(t.text); break;
      default: if (t.raw) out.push(t.raw);
    }
  }
  return out;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
/** marked escapes nothing in its tokens but a few entities the author wrote. */
function unescape(value) {
  return String(value).replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name]);
}

/** The tree as nodes of `doc`, appended to `parent`. */
function toDom(tree, parent, { onRef = () => {}, doc = document } = {}) {
  for (const node of tree) {
    if (typeof node === 'string') {
      parent.append(doc.createTextNode(node));
      continue;
    }
    const tag = { h: 'p', ref: 'button' }[node.tag] || node.tag;
    const dom = doc.createElement(tag);
    if (node.tag === 'h') dom.className = 'rich-h';
    if (node.tag === 'ref') {
      dom.type = 'button';
      dom.className = 'rich-ref';
      dom.addEventListener('click', () => onRef(node.ref));
    }
    if (node.href) dom.setAttribute('href', node.href);
    if (node.start) dom.setAttribute('start', String(node.start));
    if (node.align) dom.style.textAlign = node.align;
    if (node.checked !== undefined) dom.className = node.checked ? 'rich-done' : 'rich-todo';
    toDom(node.children, dom, { onRef, doc });
    parent.append(dom);
  }
}

module.exports = { toTree, toDom };
