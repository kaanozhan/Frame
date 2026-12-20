/**
 * richText — an agent's Markdown as nodes, never as HTML (chief-chat-screen T05).
 *
 * Pinned: the blocks and inline marks a reply uses, raw HTML shown as text,
 * only web and mail links being links, and terminal names becoming refs.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toTree, toDom } = require('../src/renderer/chat/richText');

/** A tree without the noise: strings and [tag, …children]. */
const flat = (tree) => tree.map((n) => (typeof n === 'string' ? n : [n.tag, ...flat(n.children)]));

test('paragraphs, marks, lists, code and tables', () => {
  assert.deepEqual(flat(toTree('Two **bold** and `code`.\nNext line.\n\nSecond.')), [
    ['p', 'Two ', ['strong', 'bold'], ' and ', ['code', 'code'], '.', ['br'], 'Next line.'], ['p', 'Second.'],
  ]);
  assert.deepEqual(flat(toTree('# Title\n\n- one\n- *two*\n  1. deep')), [
    ['h', 'Title'], ['ul', ['li', ['span', 'one']], ['li', ['span', ['em', 'two']], ['ol', ['li', ['span', 'deep']]]]],
  ]);
  assert.deepEqual(flat(toTree('```js\nconst a = 1 < 2;\n```')), [['pre', 'const a = 1 < 2;']]);
  assert.deepEqual(flat(toTree('| a | b |\n|---|--:|\n| 1 | **2** |')), [['table', ['tr', ['th', 'a'], ['th', 'b']], ['tr', ['td', '1'], ['td', ['strong', '2']]]]]);
  const [ol] = toTree('3. three\n4. four');
  assert.deepEqual([ol.tag, ol.start], ['ol', 3]);
  const [todo] = toTree('- [x] done\n- [ ] open');
  assert.deepEqual(todo.children.map((li) => li.checked), [true, false]);
  assert.deepEqual(toTree(''), []);
  assert.deepEqual(toTree(null), []);
});

test('raw HTML is text, and only web and mail links are links', () => {
  assert.deepEqual(flat(toTree('hi <img src=x onerror=alert(1)> there')), [['p', 'hi ', '<img src=x onerror=alert(1)>', ' there']]);
  assert.deepEqual(flat(toTree('<script>alert(1)</script>')), [['p', '<script>alert(1)</script>']]);
  const links = toTree('[a](https://example.com) [b](javascript:alert(1)) [c](src/x.js) [d](file:///etc/passwd) ![pic](https://example.com/p.png)')[0].children.filter((n) => n.tag);
  assert.deepEqual(links.map((n) => [n.tag, n.href]), [['a', 'https://example.com'], ['a', 'https://example.com/p.png']]);
  assert.deepEqual(flat(toTree('a &lt;b&gt; &amp; c')), [['p', 'a <b> & c']]);
});

test('a host turns names into refs, in prose and code but not inside a link or a code block', () => {
  const links = (text) => text.split(/(sage)/).map((t) => (t === 'sage' ? { text: t, ref: 'term-1' } : { text: t }));
  assert.deepEqual(flat(toTree('ask **sage** or `sage` [sage](https://x.y)', { links })), [['p', 'ask ', ['strong', ['ref', 'sage']], ' or ', ['code', ['ref', 'sage']], ' ', ['a', 'sage']]]);
  assert.deepEqual(flat(toTree('```\nsage\n```', { links })), [['pre', 'sage']]);
});

test('very deep nesting ends as text instead of a stack overflow', () => {
  const tree = toTree(`${'> '.repeat(60)}deep`);
  assert.ok(JSON.stringify(tree).includes('deep'));
});

test('the DOM is made of elements and text nodes alone', () => {
  const made = [];
  const doc = {
    createTextNode: (text) => ({ text }),
    createElement: (tag) => { const el = { tag, kids: [], attrs: {}, on: {}, style: {}, append: (n) => el.kids.push(n), setAttribute: (k, v) => { el.attrs[k] = v; }, addEventListener: (k, fn) => { el.on[k] = fn; } }; made.push(el); return el; },
  };
  const root = doc.createElement('root');
  const opened = [];
  toDom(toTree('see **sage** at [x](https://x.y) <b>raw</b>', { links: (t) => (t === 'sage' ? [{ text: t, ref: 'term-1' }] : [{ text: t }]) }), root, { doc, onRef: (id) => opened.push(id) });
  assert.deepEqual(made.map((el) => el.tag), ['root', 'p', 'strong', 'button', 'a']);
  assert.ok(made.every((el) => !('innerHTML' in el)));
  made.find((el) => el.tag === 'button').on.click();
  assert.deepEqual(opened, ['term-1']);
  assert.equal(made.find((el) => el.tag === 'a').attrs.href, 'https://x.y');
});
