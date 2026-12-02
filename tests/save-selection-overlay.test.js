const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const manifest = JSON.parse(source('manifest.json'));

class Element extends EventTarget {
  constructor(tagName) {
    super();
    this.children = [];
    if (tagName === 'iframe') this.contentWindow = {};
  }
  attachShadow() { return this.shadowRoot = new Element(); }
  setAttribute() {}
  append(...children) { children.forEach(child => this.appendChild(child)); }
  appendChild(child) { this.children.push(child); child.parentElement = this; }
  remove() { this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); }
  click() { this.dispatchEvent(new Event('click', { bubbles: true })); }
}

async function run() {
  const document = new EventTarget();
  document.documentElement = new Element();
  document.createElement = tagName => new Element(tagName);
  document.getElementById = id => document.documentElement.children.find(node => node.id === id);
  const window = new EventTarget();
  let receive;
  let preparation;
  let prepared = { success: true, theme: 'dark' };
  const runtime = {
    id: 'test',
    getURL: file => `chrome-extension://test/${file}`,
    onMessage: { addListener(listener) { receive = listener; } },
    sendMessage(message, respond) {
      if (message.action === 'prepareSaveSelection') {
        preparation = message.text;
        respond(prepared);
      }
    }
  };
  const context = vm.createContext({
    document, window, URL, setTimeout: fn => { fn(); },
    location: { hostname: 'example.com', pathname: '/', href: 'https://example.com/' },
    chrome: { runtime, storage: { onChanged: { addListener() {} } } }
  });
  const scripts = manifest.content_scripts.find(entry => entry.js.includes('src/content.js')).js;
  for (const script of scripts) vm.runInContext(source(script), context, { filename: script });

  // The page can register its own handlers after injection but before the first save.
  const stopLaterListeners = event => event.stopImmediatePropagation();
  window.addEventListener('message', stopLaterListeners);
  document.addEventListener('keydown', stopLaterListeners, true);

  const host = () => document.getElementById('simplest-prompt-save-modal');
  const backdrop = () => host().shadowRoot.children[1];
  const frame = () => backdrop().children[0].children[0];
  const open = async () => {
    let response;
    assert.equal(receive({ action: 'showSaveSelection', text: '  draft  ' }, {}, value => { response = value; }), true);
    await new Promise(setImmediate);
    return response;
  };
  const postClose = (sender, action = 'close') => window.dispatchEvent(Object.assign(new Event('message'), {
    source: sender, data: { source: 'promptpocket-save-selection', action }
  }));

  assert.equal((await open()).success, true);
  assert.equal(preparation, 'draft');
  assert.equal(frame().src, 'chrome-extension://test/src/save-selection/save-selection.html?theme=dark&embedded=1');
  const previousFrame = frame().contentWindow;

  prepared = { success: true, theme: 'unknown' };
  assert.equal((await open()).success, true);
  assert.equal(frame().src, 'chrome-extension://test/src/save-selection/save-selection.html?theme=light&embedded=1');
  postClose(previousFrame);
  assert.ok(host(), 'a replaced iframe cannot dismiss the current dialog');
  postClose(frame().contentWindow, 'unrelated');
  assert.ok(host(), 'a different action from the current iframe cannot dismiss the dialog');
  postClose(frame().contentWindow);
  assert.equal(host(), undefined, 'the current iframe can dismiss before a later page message listener stops propagation');

  await open();
  backdrop().click();
  assert.equal(host(), undefined);
  await open();
  document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(host(), undefined, 'Escape dismisses before a later page capture listener stops propagation');

  await open();
  delete runtime.id;
  document.dispatchEvent(new Event('selectionchange'));
  assert.equal(host(), undefined, 'selection handling removes the overlay after runtime invalidation');
  assert.equal((await open()).success, false, 'the content script must allow the background to fall back');
  assert.equal(host(), undefined);
  console.log('save selection overlay tests passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
