const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const manifest = JSON.parse(source('manifest.json'));

async function run() {
  const location = { hostname: 'example.com', pathname: '/', href: 'https://chatgpt.com/' };
  const listeners = new Map();
  let candidates = [];
  const anchor = {
    contains: () => false,
    getBoundingClientRect() { assert.fail('background injection read the shortcut launcher geometry'); }
  };
  let receive;
  let observeChanges;
  let expireWait;
  let requestId = 0;
  const document = {
    activeElement: null,
    addEventListener(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
    },
    removeEventListener(name, listener) { listeners.get(name).delete(listener); },
    getElementById(id) { return id === 'simplest-prompt-quick-launcher' ? anchor : null; },
    querySelectorAll(selector) { return candidates.filter(candidate => candidate.matches(selector)); },
    createElement() { return { textContent: '' }; }
  };
  function editor({ blocked = false, id = '', testId = '', rich = false, quill = rich } = {}) {
    const form = {
      querySelector: () => ({}),
      querySelectorAll: () => [{ getAttribute: key => key === 'aria-label' ? 'Send' : null }],
      closest: () => null
    };
    const selectors = quill ? ['.ql-editor', '[contenteditable="true"]'] : ['form textarea', 'textarea'];
    if (rich && quill) selectors.push('rich-textarea .ql-editor');
    if (rich && !quill) selectors.push('rich-textarea :is(textarea, input, [contenteditable="true"])');
    if (id) selectors.push('#' + id);
    if (testId) selectors.push(`[data-testid="${testId}"]`);
    return {
      id, nodeType: 1, tagName: quill ? 'DIV' : 'TEXTAREA', isContentEditable: quill, isConnected: true,
      value: '', selectionStart: 0, selectionEnd: 0, textContent: '',
      matches: selector => selectors.includes(selector) || selector.split(/, (?![^()]*\))/).some(part => selectors.includes(part)),
      closest(selector) {
        if (blocked && selector.startsWith('article,')) return {};
        if (rich && selector === 'rich-textarea') return { contains: el => el === this };
        if (selector === 'form') return form;
        return this.matches(selector) ? this : null;
      },
      getBoundingClientRect() { return { left: 10, top: 100, right: 310, bottom: 150, width: 300, height: 50 }; },
      focus() { document.activeElement = this; },
      click() {},
      dispatchEvent() {},
      set innerHTML(value) { this.textContent = value; },
      appendChild(child) { this.textContent += child.textContent; }
    };
  }
  const context = vm.createContext({
    document, location,
    window: { addEventListener() {}, getComputedStyle: () => ({ display: 'block' }) },
    Node: { ELEMENT_NODE: 1 },
    InputEvent: class { constructor(type, { data }) { this.type = type; this.data = data; } },
    MutationObserver: class {
      constructor(callback) { observeChanges = callback; }
      observe() {}
      disconnect() { observeChanges = null; }
    },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    setTimeout(callback, delay) { if (delay > 1000) expireWait = callback; },
    clearTimeout(callback) { if (expireWait === callback) expireWait = null; },
    chrome: {
      runtime: { id: 'test', onMessage: { addListener(fn) { receive = fn; } }, sendMessage() {} },
      storage: { onChanged: { addListener() {} } }
    }
  });
  const scripts = manifest.content_scripts.find(entry => entry.js.includes('src/content.js')).js;
  for (const file of scripts) vm.runInContext(source(file), context, { filename: file });
  location.hostname = 'chatgpt.com';
  const send = (text, platform = 'chatgpt') => new Promise(resolve => {
    const message = { action: 'injectPrompt', platform, requestId: String(++requestId), text };
    assert.equal(receive(message, {}, resolve), true);
  });
  const emit = (name, target) => listeners.get(name).forEach(listener => listener({ target }));

  const recent = editor({ testId: 'composer-input' });
  const explicit = editor({ id: 'prompt-textarea' });
  candidates = [recent, explicit];
  emit('input', recent);
  document.activeElement = recent;
  assert.equal((await send('focused')).success, true);
  assert.equal(recent.value, 'focused');
  document.activeElement = null;
  explicit.value = 'ab';
  explicit.selectionStart = explicit.selectionEnd = 1;
  assert.equal((await send('!')).success, true);
  assert.equal(explicit.value, 'a!b');
  assert.equal(recent.value, 'focused');

  const other = editor({ id: 'prompt-textarea' });
  const blocked = editor({ id: 'prompt-textarea', blocked: true });
  candidates = [recent, explicit, other, blocked];
  document.activeElement = null;
  const ambiguous = send('do not paste');
  observeChanges();
  expireWait();
  assert.equal((await ambiguous).success, false);
  assert.equal(recent.value, 'focused');
  assert.equal(explicit.value, 'a!b');
  assert.equal(other.value, '');

  const lateFocus = send('late focus');
  document.activeElement = other;
  emit('focusin', other);
  assert.equal((await lateFocus).success, true);
  assert.equal(other.value, 'late focus');

  const generic = editor();
  candidates = [recent, generic, explicit, other];
  document.activeElement = null;
  const lateUnique = send('late unique');
  candidates = [generic, other, blocked];
  observeChanges();
  assert.equal((await lateUnique).success, true);
  assert.equal(other.value, 'late focuslate unique');
  assert.equal(generic.value, '');

  candidates = [generic, editor()];
  document.activeElement = null;
  const ambiguousGeneric = send('do not paste in generic editors');
  expireWait();
  assert.equal((await ambiguousGeneric).success, false);
  assert.equal(generic.value, '');
  candidates = [generic];
  assert.equal((await send('unique generic')).success, true);
  assert.equal(generic.value, 'unique generic');

  location.hostname = 'gemini.google.com';
  const gemini = editor({ rich: true });
  const bareQuill = editor({ quill: true });
  gemini.textContent = 'existing Gemini draft';
  document.activeElement = null;
  candidates = [bareQuill, gemini];
  assert.equal((await send('replacement', 'gemini')).success, true);
  assert.equal(gemini.textContent, 'replacement');
  assert.equal(bareQuill.textContent, '');

  const otherGemini = editor({ rich: true });
  candidates.push(otherGemini);
  document.activeElement = null;
  const ambiguousGemini = send('do not replace', 'gemini');
  expireWait();
  assert.equal((await ambiguousGemini).success, false);
  assert.equal(gemini.textContent, 'replacement');
  assert.equal(otherGemini.textContent, '');

  const nativeGemini = editor({ rich: true, quill: false });
  nativeGemini.value = 'existing native draft';
  candidates = [nativeGemini];
  assert.equal((await send('native replacement', 'gemini')).success, true);
  assert.equal(nativeGemini.value, 'native replacement');
  assert.equal(nativeGemini.selectionStart, nativeGemini.value.length);
  console.log('composer lookup tests passed');
}

const deadline = setTimeout(() => { throw new Error('composer lookup did not settle'); }, 1000);
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(deadline));
