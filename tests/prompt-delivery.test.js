const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = file => readFileSync(join(__dirname, '..', 'src', file), 'utf8');
const event = () => {
  const listeners = new Set();
  return {
    get size() { return listeners.size; },
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    emit: (...args) => [...listeners].map(listener => listener(...args))
  };
};
const normalTab = { id: 10, url: 'https://chatgpt.com/' };
const newTab = { id: 20 };

function start({ activeTab = normalTab, autoPaste = false, paste, getTab, clipboard, workerClipboard,
  baseUrl = 'https://chatgpt.com/?keep=1#anchor', usePasteFallback = true, failRead } = {}) {
  const onMessage = event();
  const onClicked = event();
  const onUpdated = event();
  const onRemoved = event();
  const scripted = [];
  const sent = [];
  const toasts = [];
  const badges = [];
  const opened = [];
  const timers = new Map();
  const storage = {
    storageSchemaVersion: 1,
    autoPaste,
    folders: [{ id: 'folder', name: 'Folder', prompts: [{ id: 'prompt', title: 'Prompt', text: 'stored text' }] }],
    aiTargets: [{ id: 'target', baseUrl, usePasteFallback, queryParam: 'prompt=' }],
    selectionPrompts: [{ id: 'command', template: 'Explain {{text}}' }]
  };
  const runtime = { onMessage, onInstalled: event(), onConnect: event() };
  const chrome = {
    runtime,
    contextMenus: { onClicked, create: (_item, done) => done(), removeAll: done => done() },
    sidePanel: { onOpened: event(), onClosed: event() },
    windows: { onRemoved: event() },
    storage: {
      local: {
        get: async defaults => {
          if (!defaults) return storage;
          if (failRead && Object.hasOwn(defaults, failRead)) throw new Error('storage unavailable');
          return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, storage[key] ?? value]));
        },
        set: async values => Object.assign(storage, values)
      },
      onChanged: event()
    },
    tabs: {
      onUpdated, onRemoved,
      query: (_filter, done) => done ? done([activeTab]) : Promise.resolve([activeTab]),
      create: async options => { opened.push(options); return newTab; },
      get: async id => getTab(id, { onUpdated, onRemoved }),
      sendMessage: (id, message, options, done) => {
        sent.push({ id, message, frameId: options.frameId });
        const response = paste?.(sent.length);
        if (!response) runtime.lastError = { message: 'not connected' };
        try { done(response); } finally { delete runtime.lastError; }
      }
    },
    scripting: {
      executeScript: async ({ target, func, args }) => {
        let usedClipboard = false;
        const navigator = {
          get clipboard() {
            if (!usedClipboard) scripted.push({ tabId: target.tabId, text: args[0] });
            usedClipboard = true;
            return clipboard;
          }
        };
        const document = { createElement: () => ({ style: {} }), body: { appendChild: el => toasts.push(el.textContent) } };
        const result = await vm.runInNewContext(`(${func})(...args)`, { navigator, document, setTimeout() {}, args });
        return [{ frameId: 0, result }];
      }
    },
    action: { setBadgeText: ({ text }) => badges.push(text), setBadgeBackgroundColor() {} }
  };
  const context = vm.createContext({
    chrome, console, URL, navigator: { clipboard: workerClipboard },
    setTimeout(fn, ms) { const id = Symbol(); timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id)
  });
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(source(file), context, { filename: file }));
  vm.runInContext(source('background.js'), context, { filename: 'background.js' });
  return {
    sent, scripted, toasts, badges, opened, timers, onUpdated, onRemoved,
    request: (message, sender = {}) => new Promise(resolve => {
      assert.ok(onMessage.emit(message, sender, value => resolve({ ...value })).includes(true));
    }),
    click: (info, tab = activeTab) => Promise.all(onClicked.emit(info, tab)),
    runTimer(ms) {
      const pending = [...timers].find(([, timer]) => timer.ms === ms);
      if (!pending) return false;
      timers.delete(pending[0]);
      pending[1].fn();
      return true;
    }
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const written = output => ({ async writeText(text) { output.push(text); } });
const used = { action: 'usePrompt', promptId: 'prompt', text: 'message text' };
const targetClick = { menuItemId: 'ai_target__command__target', selectionText: 'some text' };

async function run() {
  const copy = start();
  assert.deepEqual(await copy.request(used), { success: false });
  assert.deepEqual(copy.toasts, ['复制失败']);

  const missingUrl = start({ activeTab: { id: normalTab.id }, autoPaste: true });
  assert.deepEqual(await missingUrl.request(used), { success: false });
  assert.deepEqual(missingUrl.sent, []);
  assert.deepEqual(missingUrl.scripted, []);
  assert.deepEqual(missingUrl.toasts, ['复制失败']);

  const output = [];
  const copyInPage = start({ clipboard: written(output) });
  assert.deepEqual(await copyInPage.request(used), { success: true });
  assert.deepEqual(output, ['message text']);
  assert.deepEqual(copyInPage.toasts, ['已复制，请按 Ctrl+V 粘贴']);

  const copyInWorker = start({ clipboard: { async writeText() { throw new Error('denied'); } }, workerClipboard: written(output) });
  assert.deepEqual(await copyInWorker.request(used), { success: true });
  assert.deepEqual(output, ['message text', 'message text']);

  const internal = start({ activeTab: { id: 5, url: 'chrome://settings/' }, autoPaste: true, workerClipboard: written(output) });
  assert.deepEqual(await internal.request(used), { success: false });
  assert.deepEqual(internal.scripted, []);
  assert.deepEqual(internal.sent, []);
  assert.ok(!internal.badges.includes('✓'));
  assert.equal(output.length, 2);

  const selectionTab = { id: 13, url: 'https://gemini.google.com/app' };
  const selection = start({ autoPaste: true, paste: () => ({ success: true }) });
  const selectionMessage = { action: 'useSelectionCommand', text: 'from selection' };
  assert.deepEqual(await selection.request(selectionMessage, { tab: selectionTab, frameId: 4 }), {
    success: true, pasted: true, copied: false
  });
  assert.deepEqual(selection.sent.map(({ id, message, frameId }) => [id, message.platform, message.text, frameId]), [
    [13, 'gemini', 'from selection', 4]
  ]);
  assert.deepEqual(selection.scripted, []);
  assert.deepEqual(selection.toasts, ['已粘贴']);

  const rejected = start({ autoPaste: true, paste: () => ({ success: false }) });
  assert.deepEqual(await rejected.request(selectionMessage, { tab: selectionTab, frameId: 4 }), {
    success: true, pasted: false, copied: false
  });
  assert.deepEqual(rejected.scripted, [{ tabId: normalTab.id, text: 'from selection' }]);
  assert.deepEqual(rejected.toasts, ['复制失败']);

  await selection.click({ menuItemId: 'pin_prompt_prompt', frameId: 9 }, selectionTab);
  assert.deepEqual(selection.sent.map(({ id, message, frameId }) => [id, message.text, frameId]), [
    [13, 'from selection', 4], [13, 'stored text', 9]
  ]);

  const checkClean = app => {
    assert.equal(app.onUpdated.size, 0);
    assert.equal(app.onRemoved.size, 0);
    assert.equal(app.runTimer(15000), false);
  };
  const fast = start({
    getTab(id, events) {
      assert.equal(id, newTab.id);
      assert.equal(events.onUpdated.size, 1);
      assert.equal(events.onRemoved.size, 1);
      return { status: 'complete' };
    },
    paste: count => count === 1 ? undefined : { success: true }
  });
  const fastClick = fast.click(targetClick);
  await flush();
  checkClean(fast);
  assert.equal(fast.runTimer(600), true);
  await fastClick;
  assert.deepEqual(fast.sent.map(({ id, message, frameId }) => [id, message.text, frameId]), [
    [20, 'Explain some text', 0], [20, 'Explain some text', 0]
  ]);
  assert.deepEqual(fast.toasts, ['已粘贴']);
  assert.deepEqual(fast.opened.map(({ url, active }) => [url, active]), [['https://chatgpt.com/?keep=1#anchor', true]]);

  const exhaustedOutput = [];
  const exhausted = start({ autoPaste: true, clipboard: written(exhaustedOutput) });
  const exhaustedResult = exhausted.request(used);
  await flush();
  for (let attempt = 1; attempt < 8; attempt++) assert.equal(exhausted.runTimer(600), true);
  assert.deepEqual(await exhaustedResult, { success: true });
  assert.equal(exhausted.sent.length, 8);
  assert.deepEqual(exhaustedOutput, ['message text']);
  assert.deepEqual(exhausted.toasts, ['已复制，请按 Ctrl+V 粘贴']);

  for (const stop of ['complete event', 'close', 'already closed', 'timeout']) {
    const output = [];
    const stalled = start({
      getTab: () => {
        if (stop === 'already closed') throw new Error('Tab not found');
        return { status: 'loading' };
      },
      clipboard: written(output),
      paste: count => stop === 'timeout' && count === 1 ? undefined : { success: true }
    });
    const pending = stalled.click(targetClick);
    await flush();
    if (stop !== 'already closed') {
      stalled.onUpdated.emit(normalTab.id, { status: 'complete' });
      stalled.onUpdated.emit(newTab.id, { status: 'loading' });
      stalled.onRemoved.emit(normalTab.id);
      await flush();
      assert.deepEqual(stalled.sent, []);
      assert.deepEqual(stalled.toasts, []);
    }
    if (stop === 'complete event') stalled.onUpdated.emit(newTab.id, { status: 'complete' });
    if (stop === 'close') stalled.onRemoved.emit(newTab.id);
    if (stop === 'timeout') {
      assert.equal(stalled.runTimer(15000), true);
      await flush();
      checkClean(stalled);
      assert.equal(stalled.runTimer(600), true);
    }
    await pending;
    checkClean(stalled);
    const attempts = stop === 'timeout' ? 2 : Number(stop === 'complete event');
    assert.deepEqual(stalled.sent.map(({ id }) => id), Array(attempts).fill(newTab.id));
    assert.deepEqual(output, ['Explain some text']);
    assert.deepEqual(stalled.toasts, [attempts ? '已粘贴' : '已复制，请按 Ctrl+V 粘贴']);
  }

  const unsupported = start({ baseUrl: 'https://example.org/ai', getTab: () => ({ status: 'complete' }) });
  await unsupported.click(targetClick);
  assert.deepEqual(unsupported.sent, []);
  assert.deepEqual(unsupported.toasts, ['复制失败']);

  const query = start({ baseUrl: 'https://example.org/ai?keep=1#anchor', usePasteFallback: false });
  await query.click(targetClick);
  assert.deepEqual(query.opened.map(({ url }) => url), ['https://example.org/ai?keep=1&prompt=Explain+some+text#anchor']);
  assert.deepEqual(query.scripted, []);

  const settingsReadFailure = start({ failRead: 'autoPaste' });
  assert.deepEqual(await settingsReadFailure.request({ action: 'getAutoPaste' }), { autoPaste: false, error: 'storage unavailable' });
  const foldersReadFailure = start({ failRead: 'folders' });
  assert.deepEqual(await foldersReadFailure.request({ action: 'rebuildMenu' }), { success: false, error: 'storage unavailable' });
}

const deadline = setTimeout(() => { throw new Error('background entry did not finish'); }, 1000);
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(deadline));
