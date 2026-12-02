const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function run() {
  const copy = value => JSON.parse(JSON.stringify(value));
  const folder = (id, prompts = []) => [{ id, name: id, prompts }];
  const prompt = (id, title, text) => ({
    id, title, text, timestamp: '2025-01-01T00:00:00Z',
    sourceUrl: '', sourceTitle: '', pinned: false, pinnedAt: '', quickAt: ''
  });
  const first = prompt('first', 'First', 'Same text');
  const duplicates = [first, prompt('second', 'Second', ' same TEXT '), prompt('third', 'Third', 'Same  text')];
  const imported = folder('imported', [prompt('empty', 'Empty', ''), ...duplicates]);
  const afterEmptyCleanup = folder('imported', duplicates);
  const afterDuplicateCleanup = folder('imported', [first]);
  let folders = folder('current');
  let revision = 7;
  let promptBackups = Array.from({ length: 21 }, (_, i) => ({
    id: `old-${i + 1}`, source: 'manual', createdAt: `2025-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
    folderCount: 1, promptCount: 0, folders: folder('restored')
  }));
  const events = [];
  const alerts = [];
  const scopeWrites = [];
  const quickScope = { quickPromptScopeMode: '__proto__', quickPromptScopeFolderId: 42 };
  let conflictingFolders;
  let holdBackupWrites = false;
  let pendingBackupWrite;
  let id = 0;
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 2, 3, 4, 5])); }
  }
  const nodes = new Map();
  const element = (hidden = false) => {
    const classes = new Set(hidden ? ['hidden'] : []);
    return {
      dataset: {}, style: { setProperty() {} }, classList: {
        add: name => classes.add(name), remove: name => classes.delete(name),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
        contains: name => classes.has(name)
      },
      appendChild() {}, setAttribute(name, value) { this[name] = value; }, querySelector: () => null,
      addEventListener(event, listener) { this[event] = listener; },
      get innerHTML() { return this.html ?? this.textContent ?? ''; },
      set innerHTML(value) { this.html = value; }
    };
  };
  const node = name => {
    if (!nodes.has(name)) nodes.set(name, element(/^modal|^quickScope(?:ModeMenu|FolderMenu|FolderPicker)$/.test(name)));
    return nodes.get(name);
  };
  const document = {
    body: element(), getElementById: node, addEventListener() {}, querySelectorAll: () => [],
    querySelector: selector => {
      if (selector === '.quick-scope-settings') return node('quickScopeSettings');
      if (selector === 'input[name="importMode"]:checked') return { value: 'replace' };
      return null;
    },
    createElement: tag => tag === 'a' ? {
      click() { events.push(['download', this.download, JSON.parse(this.href)]); }
    } : element()
  };
  const context = vm.createContext({
    document, Date: FixedDate, crypto: { randomUUID: () => `new-${++id}` },
    Blob: class { constructor([json]) { this.json = json; } },
    URL: { createObjectURL: blob => blob.json, revokeObjectURL() {} },
    FileReader: class { readAsText(file) { this.onload({ target: { result: file.json } }); } },
    confirm: () => true, alert: message => alerts.push(message), console: { error() {} },
    chrome: {
      storage: {
        onChanged: { addListener() {} },
        local: {
          async get(defaults) {
            if ('quickPromptScopeMode' in defaults) return { ...defaults, ...quickScope };
            if ('promptBackups' in defaults) return { promptBackups: copy(promptBackups) };
            return defaults;
          },
          async set(values) {
            if ('quickPromptScopeMode' in values) {
              scopeWrites.push(copy(values));
              Object.assign(quickScope, values);
              return;
            }
            const next = values.promptBackups;
            events.push(['local', next[0].source, copy(next[0].folders)]);
            if (holdBackupWrites) {
              try {
                await new Promise((resolve, reject) => { pendingBackupWrite = { resolve, reject }; });
              } catch (error) {
                events.push(['local rejected']);
                throw error;
              }
            }
            promptBackups = copy(next);
            if (holdBackupWrites) events.push(['local saved']);
          }
        }
      },
      runtime: {
        getManifest: () => ({}),
        sendMessage(message, reply) {
          if (message.action === 'commitFolders') {
            events.push(['commit', message.expectedRevision, copy(message.folders)]);
            if (conflictingFolders) {
              folders = conflictingFolders;
              conflictingFolders = undefined;
              revision++;
              reply({ success: true, conflict: true, folders: copy(folders), revision });
              return;
            }
            folders = copy(message.folders);
            revision++;
          }
          reply({ success: true, folders: copy(folders), revision });
        }
      }
    }
  });
  for (const file of ['shared/prompt-library.js', 'shared/storage-migrations.js', 'sidepanel/sidepanel-save-logic.js',
    'shared/runtime-request.js', 'sidepanel/sidepanel-runtime.js', 'sidepanel/sidepanel.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8'), context, { filename: file });
  }
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const clickBackup = (backupAction, backupId) => node('backupList').click({
    target: { closest: () => ({ dataset: { backupAction, backupId } }) }
  });
  const assertBackupPending = async (source, label, original) => {
    await settle();
    assert.ok(pendingBackupWrite, `${source} should start a local backup write`);
    assert.deepEqual(events.splice(0), [
      ['download', `PromptPocket-${label}前备份-2026-12-02-030405.json`, original],
      ['local', source, original]
    ], `${source} must not commit while the local backup write is pending`);
    const write = pendingBackupWrite;
    pendingBackupWrite = undefined;
    return write;
  };
  await settle();
  assert.equal(node('quickScopeModeLabel').textContent, '全部提示词', 'invalid old mode falls back to all');
  assert.equal(node('quickScopeFolderPicker').classList.contains('hidden'), true);
  assert.deepEqual(scopeWrites, [], 'reading invalid settings does not rewrite them');
  node('quickScopeModeButton').click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(node('quickScopeModeButton')['aria-expanded'], 'true');
  const modeOption = node('quickScopeModeMenu').innerHTML.match(/data-quick-scope-mode="(folder)"><span>指定文件夹<\/span>/);
  assert.ok(modeOption, 'folder choice is available in the opened sidebar menu');
  node('quickScopeModeMenu').click({ target: { closest: selector =>
    selector === '[data-quick-scope-mode]' ? { dataset: { quickScopeMode: modeOption[1] } } : null
  } });
  await settle();
  assert.equal(node('quickScopeModeButton')['aria-expanded'], 'false');
  assert.equal(node('quickScopeModeLabel').textContent, '指定文件夹');
  assert.equal(node('quickScopeFolderPicker').classList.contains('hidden'), false);
  assert.equal(node('quickScopeFolderLabel').textContent, 'current', 'invalid old folder falls back to the current folder');
  assert.deepEqual(scopeWrites, [{ quickPromptScopeMode: 'folder', quickPromptScopeFolderId: 'current' }]);
  assert.deepEqual([promptBackups.length, promptBackups.at(-1).id], [20, 'old-2']);
  events.length = 0;
  holdBackupWrites = true;

  node('importFile').change({ target: { files: [{ name: 'import.json', json: JSON.stringify(imported) }] } });
  await settle();
  node('confirmImport').click();
  const importWrite = await assertBackupPending('import', '导入', folder('current'));
  importWrite.resolve();
  await settle();
  assert.deepEqual(events.splice(0), [['local saved'], ['commit', 7, imported]]);
  assert.deepEqual([promptBackups.length, promptBackups.at(-1).id], [20, 'old-3']);

  node('cleanupEmpty').click();
  const emptyCleanupWrite = await assertBackupPending('cleanup', '清理', imported);
  emptyCleanupWrite.reject(new Error('storage quota'));
  await settle();
  assert.deepEqual(events.splice(0), [['local rejected'], ['commit', 8, afterEmptyCleanup]]);
  assert.equal(promptBackups[0].source, 'import');

  node('cleanupDuplicates').click();
  const duplicateCleanupWrite = await assertBackupPending('cleanup', '清理', afterEmptyCleanup);
  duplicateCleanupWrite.resolve();
  await settle();
  assert.deepEqual(events.splice(0), [['local saved'], ['commit', 9, afterDuplicateCleanup]]);
  assert.equal(promptBackups[0].source, 'cleanup');
  assert.deepEqual(promptBackups[0].folders, afterEmptyCleanup);

  clickBackup('replace', 'old-21');
  const restoreWrite = await assertBackupPending('restore', '恢复', afterDuplicateCleanup);
  restoreWrite.resolve();
  await settle();
  clickBackup('export', 'old-21');
  node('exportBtn').click();
  assert.deepEqual(events, [
    ['local saved'],
    ['commit', 10, folder('restored')],
    ['download', 'PromptPocket-备份-2025-01-21T00-00-00.json', { storageSchemaVersion: 1, folders: folder('restored') }],
    ['download', `PromptPocket-${new FixedDate().toISOString().slice(0, 10)}.json`, folder('restored')]
  ]);

  // A concurrent change replaces the local snapshot; a retry uses its new revision.
  const latest = folder('other-window');
  alerts.length = 0;
  conflictingFolders = latest;
  node('addFolder').click();
  node('folderName').value = 'new folder';
  node('saveFolder').click();
  await settle();
  assert.deepEqual(alerts, ['数据已在其他窗口更新，请重新操作']);
  assert.equal(node('modalFolder').classList.contains('hidden'), false);
  assert.equal(node('quickScopeFolderLabel').textContent, 'other-window');
  assert.equal(quickScope.quickPromptScopeFolderId, 'other-window', 'deleted scope folder is replaced in storage');
  node('exportBtn').click();
  assert.deepEqual(events.at(-1)[2], latest, 'conflict renders the authoritative snapshot, not the rejected edit');
  node('saveFolder').click();
  await settle();
  assert.deepEqual(events.at(-1).slice(0, 2), ['commit', 12]);
  assert.equal(folders[1].name, 'new folder');
  assert.equal(node('modalFolder').classList.contains('hidden'), true);
  console.log('sidepanel backup tests passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
