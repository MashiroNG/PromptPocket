const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
const savePage = 'chrome-extension://test/src/save-selection/save-selection.html';
const sidePanel = 'chrome-extension://test/src/sidepanel/sidepanel.html';
const site = 'https://chatgpt.com/';
const folder = (id, name = id, prompts = []) => ({ id, name, prompts });

function fixture(initial) {
  const state = structuredClone(initial);
  const writes = [];
  const popups = [];
  const openWindows = new Set();
  const session = {};
  let windowRemoved;
  let closeDuringCreate = false;
  let refuseNextWrite = false;
  let refusePopup = false;
  let now = Date.parse('2026-12-02T12:00:00Z');
  let id = 0;

  function startWorker() {
    const onMessage = {};
    const event = () => ({ addListener() {} });
    const worker = vm.createContext({
      console, URL, clearTimeout, setTimeout: () => 1,
      Date: class extends Date { static now() { return now; } },
      crypto: { randomUUID: () => `generated-${++id}` },
      chrome: {
        runtime: {
          getURL: file => `chrome-extension://test/${file}`,
          onMessage: { addListener(fn) { onMessage.receive = fn; } },
          onConnect: event(), onInstalled: event()
        },
        storage: {
          local: {
            async get(defaults) {
              if (defaults === null) return structuredClone(state);
              return structuredClone(Object.fromEntries(Object.keys(defaults).map(key => [
                key, Object.hasOwn(state, key) ? state[key] : defaults[key]
              ])));
            },
            async set(values) {
              if (refuseNextWrite) {
                refuseNextWrite = false;
                throw new Error('storage quota');
              }
              const copy = structuredClone(values);
              writes.push(copy);
              Object.assign(state, copy);
            }
          },
          session: {
            async get(key) { return { [key]: session[key] }; },
            async set(values) { Object.assign(session, values); },
            async remove(key) { delete session[key]; }
          },
          onChanged: event()
        },
        sidePanel: { onOpened: event(), onClosed: event() },
        contextMenus: { onClicked: event() },
        windows: {
          onRemoved: { addListener(fn) { windowRemoved = fn; } },
          async get(id) {
            if (!openWindows.has(id)) throw new Error('window closed');
            return { id };
          },
          getCurrent: async () => ({}),
          async create(popup) {
            popups.push(popup.url);
            if (refusePopup) throw new Error('popup blocked');
            const id = popups.length;
            if (closeDuringCreate) await windowRemoved(id);
            else openWindows.add(id);
            return { id };
          }
        }
      }
    });
    worker.self = worker;
    worker.importScripts = (...files) => files.forEach(file => vm.runInContext(source(file), worker, { filename: file }));
    vm.runInContext(source('background.js'), worker, { filename: 'background.js' });
    return function send(action, fields, url = sidePanel) {
      return new Promise(resolve => {
        const sender = { url, ...(url === site ? { tab: { url, title: 'Source' } } : {}) };
        const handled = onMessage.receive({ action, ...fields }, sender, result => resolve(structuredClone(result)));
        if (!handled) resolve(undefined);
      });
    };
  }

  return {
    startWorker, writes, popups, state,
    failWrite: () => { refuseNextWrite = true; },
    closePopup: async id => {
      assert.equal(openWindows.delete(id), true);
      await windowRemoved(id);
    },
    closeOnCreate: () => { closeDuringCreate = true; },
    blockPopup: () => { refusePopup = true; },
    advance: ms => { now += ms; }
  };
}

async function checkBackups() {
  const original = [folder('original')];
  const data = fixture({
    storageSchemaVersion: 1, foldersRevision: 3, folders: original,
    promptBackups: Array.from({ length: 20 }, (_, i) => ({
      id: `old-${19 - i}`, createdAt: `2099-01-${String(20 - i).padStart(2, '0')}T00:00:00Z`, folders: []
    }))
  });
  const send = data.startWorker();
  const replacement = [folder('replacement')];
  await send('getFolders');
  assert.equal(data.writes.length, 0);

  const commit = expectedRevision => send('commitFolders', {
    expectedRevision, folders: replacement, backupSource: 'import'
  });
  assert.equal((await commit(2)).conflict, true);
  assert.equal(data.writes.length, 0);
  data.failWrite();
  assert.match((await commit(3)).error, /storage quota/);
  assert.equal(data.state.foldersRevision, 3);
  assert.deepEqual(data.state.folders, original);
  assert.equal(data.state.promptBackups.some(backup => backup.source === 'import'), false);

  const [imported, manual, deleted] = await Promise.all([
    commit(3), send('createPromptBackup'), send('deletePromptBackup', { backupId: 'old-19' })
  ]);
  assert.equal(imported.revision, 4);
  assert.deepEqual(data.writes[0].folders, replacement);
  assert.deepEqual(data.writes[0].promptBackups.find(backup => backup.source === 'import').folders, original);
  assert.equal(data.writes[0].promptBackups.length, 20, 'clock rollback cannot evict the only pre-change backup');
  assert.deepEqual(manual.backups.find(backup => backup.source === 'manual').folders, replacement);
  assert.equal(manual.backups.some(backup => backup.id === 'old-19'), true);
  assert.equal(deleted.backups.some(backup => backup.id === 'old-19'), false);
  assert.equal(deleted.backups.some(backup => backup.source === 'import'), true);
}

async function checkDrafts() {
  const legacy = { id: 'legacy', text: 'pre-upgrade draft', timestamp: '2026-12-02T10:00:00Z' };
  const data = fixture({ storageSchemaVersion: 1, folders: [folder('inbox', 'Inbox')], foldersRevision: 8, pendingPromptSave: legacy });
  const send = data.startWorker();
  const get = (draftId, worker = send) => worker('getSaveSelectionDraft', { draftId }, savePage);
  const discard = draftId => send('discardSaveSelectionDraft', { draftId }, site);
  const save = (draft, worker = send) => worker('savePromptDraft', { draft }, `${savePage}?theme=dark`);
  const prepare = (text, isolated = true) => send('prepareSaveSelection', { text, isolated }, site);

  const [a, b, c] = await Promise.all([prepare('  first\nselection  '), prepare('second'), prepare('cancel me')]);
  assert.notEqual(a.draftId, b.draftId);
  assert.equal((await get(a.draftId)).draft.text, 'first\nselection');
  assert.equal((await get(b.draftId)).draft.text, 'second');
  assert.deepEqual((await get()).draft, legacy);
  assert.equal((await get('')).success, false);
  assert.equal(await send('getSaveSelectionDraft', { draftId: a.draftId }, site), undefined);

  await discard(c.draftId);
  assert.equal((await get(c.draftId)).success, false);
  const first = { ...(await get(a.draftId)).draft, text: 'final edit', sourceUrl: 'https://incorrect.example', pinned: true };
  assert.match((await save({ ...first, folderId: 'deleted' })).error, /目标文件夹已删除/);
  assert.equal(data.state.foldersRevision, 8);
  data.failWrite();
  assert.match((await save(first)).error, /storage quota/);
  assert.equal((await get(a.draftId)).draft.text, 'first\nselection');
  assert.equal(data.state.foldersRevision, 8);
  assert.deepEqual(await Promise.all([save(first), save(first)]), [{ success: true }, { success: true }]);
  await discard(a.draftId);
  const restarted = data.startWorker();
  assert.equal((await save(first, restarted)).success, true);
  assert.equal(data.state.foldersRevision, 9);
  assert.deepEqual(data.state.folders[0].prompts.map(prompt => [prompt.text, prompt.sourceUrl, prompt.pinned]), [['final edit', site, true]]);
  assert.equal((await get(a.draftId, restarted)).success, false);
  assert.equal((await get(b.draftId, restarted)).draft.text, 'second');
  assert.equal((await save(legacy, restarted)).success, true);
  assert.equal((await get(undefined, restarted)).success, false);

  const fromOldContent = await prepare('older content script', false);
  assert.equal((await get()).draft.id, fromOldContent.draftId);
  const oldPopup = await send('openSaveSelection', { text: 'legacy popup' }, site);
  assert.equal(oldPopup.success, true);
  let popupId = new URL(data.popups.at(-1)).searchParams.get('draft');
  assert.equal((await get(popupId)).draft.text, 'legacy popup');
  const newWorker = data.startWorker();
  await data.closePopup(data.popups.length);
  assert.equal((await get(popupId, newWorker)).success, false);
  assert.equal((await get(b.draftId, newWorker)).draft.text, 'second');

  data.closeOnCreate();
  assert.equal((await newWorker('openSaveSelection', { text: 'quick close' }, site)).success, true);
  popupId = new URL(data.popups.at(-1)).searchParams.get('draft');
  assert.equal((await get(popupId, newWorker)).success, false);

  data.blockPopup();
  assert.equal((await send('openSaveSelection', { text: 'blocked popup' }, site)).success, false);
  popupId = new URL(data.popups.at(-1)).searchParams.get('draft');
  assert.equal((await get(popupId)).success, false);

  data.advance(24 * 60 * 60 * 1000);
  assert.equal((await get(b.draftId)).success, false);
  assert.equal((await get()).success, false);
  await prepare('new selection');
  assert.equal(Object.hasOwn(data.state.saveSelectionDrafts, b.draftId), false);
}

async function checkLegacyFolders() {
  const data = fixture({
    foldersRevision: 4,
    folders: [folder('old folder', 'Inbox', [{ id: 'original', text: 'Preserved', extra: true }])],
    quickPromptScopeFolderId: 'old folder',
    pendingPromptSave: { id: 'legacy', folderId: 'old folder', timestamp: '2026-12-02T10:00:00Z' }
  });
  const send = data.startWorker();
  const first = await send('getFolders');
  const inbox = first.folders[0];
  assert.equal(inbox.name, 'Inbox');
  assert.notEqual(inbox.id, 'old folder');
  assert.equal(inbox.prompts[0].pinned, false);
  assert.equal(inbox.prompts[0].extra, true);
  assert.equal(data.state.quickPromptScopeFolderId, inbox.id);
  assert.equal((await send('getSaveSelectionDraft', {}, savePage)).draft.folderId, inbox.id);
  assert.equal(first.revision, 5);
  assert.equal(data.writes.length, 1);
  assert.deepEqual(await data.startWorker()('getFolders'), first);
  assert.equal(data.writes.length, 1);

  const empty = fixture({ storageSchemaVersion: 1, folders: [] });
  const newLibrary = await empty.startWorker()('getFolders');
  assert.equal(newLibrary.folders[0].name, '收件箱');
  assert.equal(empty.writes.length, 1);
  const reset = await send('commitFolders', { folders: [], expectedRevision: 5, backupSource: 'import' });
  assert.equal(reset.folders[0].name, '收件箱');
  assert.deepEqual(data.writes.at(-1).promptBackups[0].folders, first.folders);
}

async function checkFullStorage() {
  const oldFolders = [folder('original', 'Existing', [{ id: 'legacy', text: 'Export this text' }])];
  const data = fixture({
    storageSchemaVersion: 1, foldersRevision: 3, folders: oldFolders,
    promptBackups: [{ id: 'backup', folders: oldFolders, createdAt: '2026-01-01T00:00:00Z' }]
  });
  data.failWrite();
  const send = data.startWorker();
  const before = await send('getFolders');
  assert.deepEqual(before.folders, oldFolders, 'quota failure leaves previously saved text available to export');
  assert.equal(before.revision, 3);
  assert.deepEqual(await send('deletePromptBackup', { backupId: 'backup' }), { success: true, backups: [] });
  assert.deepEqual(data.state.folders, oldFolders);
  const repaired = await data.startWorker()('getFolders');
  assert.equal(repaired.revision, 4);
  assert.equal(repaired.folders[0].prompts[0].sourceUrl, '');
}

async function run() {
  await checkBackups();
  await checkDrafts();
  await checkLegacyFolders();
  await checkFullStorage();
  console.log('library background transaction tests passed');
}

const deadline = setTimeout(() => { throw new Error('background request did not settle'); }, 2000);
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(deadline));
