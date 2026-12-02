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

function createSaveForm(search, onParentMessage) {
  const requests = [];
  const nodes = new Map();
  const document = new EventTarget();
  document.createElement = tagName => new Element(tagName);
  document.getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, Object.assign(new Element(), { value: '', style: {}, focus() {} }));
    return nodes.get(id);
  };
  let closed = false;
  const window = { close() { closed = true; } };
  window.parent = onParentMessage ? { postMessage: onParentMessage } : window;
  const runtime = { sendMessage(message, respond) { requests.push({ message, respond }); } };
  const context = vm.createContext({ document, window, URLSearchParams, location: { search }, chrome: { runtime } });
  for (const script of ['src/shared/prompt-library.js', 'src/shared/runtime-request.js', 'src/save-selection/save-selection.js']) {
    vm.runInContext(source(script), context, { filename: script });
  }
  return { document, requests, nodes, closed: () => closed };
}

async function testForms() {
  const actions = [];
  const embedded = createSaveForm('?embedded=1&draft=draft%2F2', data => actions.push(data.action));
  const legacy = createSaveForm('');
  const settle = () => new Promise(setImmediate);
  const pressSaveShortcut = form => {
    form.document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter', ctrlKey: true }));
  };

  for (const [form, id] of [[embedded, 'draft/2'], [legacy, 'legacy']]) {
    const [lookup, getFolders] = form.requests;
    assert.equal(lookup.message.action, 'getSaveSelectionDraft');
    assert.equal(lookup.message.draftId, form === embedded ? id : undefined);
    assert.equal(Object.hasOwn(lookup.message, 'draftId'), form === embedded);
    assert.equal(getFolders.message.action, 'getFolders');
    form.nodes.get('promptText').value = 'edited while loading';
    pressSaveShortcut(form);
    assert.equal(form.requests.length, 2, 'loading prevents saving via the keyboard');
    lookup.respond({ success: true, draft: { id, title: 'Title', text: id } });
    if (form === embedded) getFolders.respond({ success: true, folders: [{ id: 'inbox', name: '收件箱' }] });
  }
  await settle();
  assert.equal(embedded.nodes.get('promptText').value, 'draft/2');

  embedded.nodes.get('promptText').value = 'edited';
  embedded.nodes.get('saveBtn').click();
  pressSaveShortcut(embedded);
  assert.equal(embedded.requests.length, 3, 'a pending save prevents a second submission');
  const firstSave = embedded.requests[2];
  assert.equal(firstSave.message.action, 'savePromptDraft');
  assert.equal(firstSave.message.draft.id, 'draft/2');
  firstSave.respond({ success: false, error: '保存失败，请重试' });
  await settle();
  assert.equal(embedded.nodes.get('errorText').textContent, '保存失败，请重试');
  assert.equal(embedded.requests[3].message.action, 'getFolders');
  embedded.nodes.get('folderSelect').value = 'new-choice';
  embedded.requests[3].respond({ success: true, folders: [{ id: 'alternate', name: 'Inbox' }, { id: 'new-choice', name: '用户新选择' }] });
  await settle();
  pressSaveShortcut(embedded);
  const retry = embedded.requests[4];
  assert.equal(retry.message.draft.text, 'edited');
  assert.equal(retry.message.draft.folderId, 'new-choice');
  retry.respond({ success: true });
  await settle();
  assert.deepEqual(actions, ['close']);

  legacy.document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(legacy.requests[2].message.action, 'discardSaveSelectionDraft');
  assert.equal(legacy.requests[2].message.draftId, 'legacy');
  legacy.requests[1].respond({ success: true, folders: [{ id: 'inbox', name: '收件箱' }] });
  legacy.requests[2].respond({ success: false, error: 'cleanup failed' });
  await settle();
  assert.equal(legacy.closed(), true);

  const legacyEmbedded = createSaveForm('?embedded=1', data => actions.push(data.action));
  legacyEmbedded.requests[0].respond({ success: true, draft: { id: 'old-iframe', text: 'Old selection' } });
  legacyEmbedded.requests[1].respond({ success: true, folders: [{ id: 'inbox', name: 'Inbox' }] });
  await settle();
  legacyEmbedded.nodes.get('cancelBtn').click();
  assert.equal(legacyEmbedded.requests[2].message.draftId, 'old-iframe');
  legacyEmbedded.requests[2].respond({ success: true });
  await settle();
  assert.deepEqual(actions, ['close', 'close'], 'old iframe hosts can dismiss the current form');

  const expired = createSaveForm('?draft=expired');
  expired.requests[0].respond({ success: false, error: '草稿已过期' });
  expired.requests[1].respond({ success: true, folders: [] });
  await settle();
  assert.equal(expired.nodes.get('errorText').textContent, '草稿已过期');
  pressSaveShortcut(expired);
  assert.equal(expired.requests.length, 2);
}

async function run() {
  const document = new EventTarget();
  document.documentElement = new Element();
  document.createElement = tagName => new Element(tagName);
  document.getElementById = id => document.documentElement.children.find(node => node.id === id);
  const window = new EventTarget();
  let receive;
  const preparations = [];
  const discarded = [];
  const runtime = {
    id: 'test',
    getURL: file => `chrome-extension://test/${file}`,
    onMessage: { addListener(listener) { receive = listener; } },
    sendMessage(message, respond) {
      if (message.action === 'prepareSaveSelection') {
        preparations.push({ ...message });
        const draftId = `draft/${preparations.length}`;
        respond({ success: true, theme: preparations.length === 1 ? 'dark' : 'unknown', draftId });
      } else if (message.action === 'discardSaveSelectionDraft') {
        discarded.push(message.draftId);
        respond({ success: false, error: 'cleanup failed' });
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
  const postClose = (sender, action) => window.dispatchEvent(Object.assign(new Event('message'), {
    source: sender, data: { source: 'promptpocket-save-selection', action }
  }));

  assert.equal((await open()).success, true);
  assert.deepEqual(preparations, [{ action: 'prepareSaveSelection', text: 'draft', isolated: true }]);
  assert.equal(frame().src, 'chrome-extension://test/src/save-selection/save-selection.html?theme=dark&embedded=1&draft=draft%2F1');
  const previousFrame = frame().contentWindow;

  assert.equal((await open()).success, true);
  assert.equal(new URL(frame().src).searchParams.get('theme'), 'light');
  assert.equal(new URL(frame().src).searchParams.get('draft'), 'draft/2');
  assert.deepEqual(discarded, ['draft/1'], 'replacement discards only the old draft');
  postClose(previousFrame, 'cancel');
  assert.ok(host(), 'a replaced iframe cannot dismiss the current dialog');
  postClose(frame().contentWindow, 'unrelated');
  assert.ok(host(), 'a different action from the current iframe cannot dismiss the dialog');
  postClose(frame().contentWindow, 'close');
  assert.equal(host(), undefined, 'the current iframe can dismiss before a later page message listener stops propagation');
  assert.deepEqual(discarded, ['draft/1'], 'successful save closes without discarding');

  await open();
  postClose(frame().contentWindow, 'cancel');
  assert.equal(host(), undefined);
  assert.deepEqual(discarded, ['draft/1', 'draft/3']);

  await open();
  backdrop().click();
  assert.equal(host(), undefined);
  assert.deepEqual(discarded, ['draft/1', 'draft/3', 'draft/4']);
  await open();
  document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(host(), undefined, 'Escape dismisses before a later page capture listener stops propagation');
  assert.deepEqual(discarded, ['draft/1', 'draft/3', 'draft/4', 'draft/5']);

  await open();
  delete runtime.id;
  document.dispatchEvent(new Event('selectionchange'));
  assert.equal(host(), undefined, 'selection handling removes the overlay after runtime invalidation');
  assert.deepEqual(discarded, ['draft/1', 'draft/3', 'draft/4', 'draft/5'], 'runtime invalidation leaves the draft to background expiry');
  assert.equal((await open()).success, false, 'the content script must allow the background to fall back');
  assert.equal(host(), undefined);
  await testForms();
  console.log('save selection overlay tests passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
