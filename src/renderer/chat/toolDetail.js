/** toolDetail — what a tool was used on, in one line; shared by the chat view and its hosts' pure models. */

const str = (value) => (typeof value === 'string' ? value : '');

/** The one input field that says what a tool was used on. */
function toolDetail(input) {
  const i = input && typeof input === 'object' ? input : {};
  for (const key of ['file_path', 'path', 'command', 'pattern', 'url', 'query', 'description']) {
    if (str(i[key])) return i[key].length > 120 ? `${i[key].slice(0, 117)}…` : i[key];
  }
  return '';
}

module.exports = { toolDetail };
