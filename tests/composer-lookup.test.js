const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const manifest = JSON.parse(source('manifest.json'));

async function run() {
  const location = { hostname: 'example.com', pathname: '/', href: 'https://chatgpt.com/' };
  const inputListeners = [];
  const editorEvents = [];
  let candidates = [];
  let anchor;
  let receive;
  let observeChanges;
  let requestId = 0;
  const document = {
    activeElement: null,
    addEventListener(name, listener) { if (name === 'input') inputListeners.push(listener); },
    getElementById(id) { return id === 'simplest-prompt-quick-launcher' ? anchor : null; },
    querySelectorAll(selector) { return selector.includes('h1') ? [] : candidates; }
  };
  function editor(name, top, { blocked = false } = {}) {
    return {
      name, nodeType: 1, tagName: 'TEXTAREA', isConnected: true, value: '', selectionStart: 0, selectionEnd: 0,
      matches: selector => selector === '[data-testid="composer-input"]',
      closest(selector) {
        if (blocked && selector.startsWith('article,')) return {};
        if (selector.startsWith('#prompt-textarea,')) return this;
        return null;
      },
      getBoundingClientRect() {
        if (!this.isConnected) return { width: 0, height: 0 };
        return { left: 10, top, right: 310, bottom: top + 50, width: 300, height: 50 };
      },
      focus() { document.activeElement = this; },
      click() {},
      dispatchEvent(event) { editorEvents.push([name, event.type, event.data]); }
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
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout: () => 1, clearTimeout() {},
    chrome: {
      runtime: { id: 'test', onMessage: { addListener(fn) { receive = fn; } }, sendMessage() {} },
      storage: { onChanged: { addListener() {} } }
    }
  });
  const scripts = manifest.content_scripts.find(entry => entry.js.includes('src/content.js')).js;
  for (const file of scripts) vm.runInContext(source(file), context, { filename: file });
  location.hostname = 'chatgpt.com';
  const send = text => new Promise(resolve => {
    const message = { action: 'injectPrompt', platform: 'chatgpt', requestId: String(++requestId), text };
    assert.equal(receive(message, {}, resolve), true);
  });
  const remember = target => inputListeners.forEach(listener => listener({ target }));

  const top = editor('top', 100);
  const lower = editor('lower', 400);
  candidates = [top, lower];
  remember(top);
  document.activeElement = lower;
  assert.equal((await send('active')).success, true);
  document.activeElement = null;
  assert.equal((await send('preferred')).success, true);

  top.isConnected = false;
  const nearby = editor('nearby', 140);
  candidates = [lower, nearby, editor('blocked', 132, { blocked: true })];
  anchor = { getBoundingClientRect: () => ({ left: 320, top: 130, bottom: 184 }) };
  document.activeElement = null;
  assert.equal((await send('near the launcher')).success, true);
  anchor = null;
  document.activeElement = null;
  assert.equal((await send('lowest candidate')).success, true);

  candidates = [];
  document.activeElement = null;
  const pending = send('after mounting');
  assert.equal(typeof observeChanges, 'function');
  const mounted = editor('mounted', 280);
  candidates = [lower, mounted];
  remember(mounted);
  observeChanges();
  assert.equal((await pending).success, true);
  assert.deepEqual(editorEvents, [
    ['lower', 'input', 'active'], ['top', 'input', 'preferred'],
    ['nearby', 'input', 'near the launcher'], ['lower', 'input', 'lowest candidate'],
    ['mounted', 'input', 'after mounting']
  ]);
  console.log('composer lookup tests passed');
}

const deadline = setTimeout(() => { throw new Error('composer lookup did not settle'); }, 1000);
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(deadline));
