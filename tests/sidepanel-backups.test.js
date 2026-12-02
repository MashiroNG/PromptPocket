const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const promptLibrary = require('../src/shared/prompt-library.js');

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
  const panelBackupWrites = [];
  const quickScope = { quickPromptScopeMode: '__proto__', quickPromptScopeFolderId: 42 };
  let conflictingFolders;
  let pendingCommit;
  let storageChanged;
  let id = 0;
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 2, 3, 4, 5])); }
  }
  const addBackup = source => {
    promptBackups = promptLibrary.addPromptBackup(promptBackups, folders, source, {
      now: () => new FixedDate().toISOString(), idFactory: () => `backup-${++id}`
    }).backups;
  };
  const notifyBackupsChanged = () => storageChanged({ promptBackups: {} }, 'local');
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
        onChanged: { addListener(listener) { storageChanged = listener; } },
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
            if ('promptBackups' in values) panelBackupWrites.push(copy(values));
          }
        }
      },
      runtime: {
        getManifest: () => ({}),
        async sendMessage(message, reply) {
          if (message.action === 'commitFolders') {
            const { expectedRevision, backupSource } = message;
            const proposed = copy(message.folders);
            events.push(['commit', expectedRevision, proposed, backupSource]);
            if (backupSource) {
              const error = await new Promise(resolve => { pendingCommit = resolve; });
              if (error) {
                reply({ success: false, error });
                return;
              }
            }
            if (conflictingFolders) {
              folders = conflictingFolders;
              conflictingFolders = undefined;
              revision++;
            }
            if (revision !== expectedRevision) {
              reply({ success: true, conflict: true, folders: copy(folders), revision });
              return;
            }
            if (backupSource) addBackup(backupSource);
            folders = proposed;
            revision++;
            if (backupSource) notifyBackupsChanged();
          } else if (message.action === 'createPromptBackup' || message.action === 'deletePromptBackup') {
            events.push(copy(message));
            if (message.action === 'createPromptBackup') addBackup('manual');
            else promptBackups = promptLibrary.deletePromptBackup(promptBackups, message.backupId);
            notifyBackupsChanged();
            reply({ success: true, backups: copy(promptBackups) });
            return;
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
  const assertCommitPending = async (source, label, expectedRevision, original, next) => {
    await settle();
    assert.ok(pendingCommit, `${source} should attempt a backed folder commit`);
    assert.deepEqual(events.splice(0), [
      ['download', `PromptPocket-${label}前备份-2026-12-02-030405.json`, original],
      ['commit', expectedRevision, next, source]
    ]);
    node('exportBtn').click();
    assert.deepEqual(events.pop()[2], original, `${source} must not change the panel snapshot before commit`);
    const reply = pendingCommit;
    pendingCommit = undefined;
    return reply;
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
  node('backupCenter').click();
  await settle();
  assert.deepEqual(panelBackupWrites, [], 'normalizing the backup list does not persist it');
  assert.equal(promptBackups.length, 21);
  assert.match(node('backupSummary').innerHTML, /<strong>20<\/strong>本地备份/);
  assert.doesNotMatch(node('backupList').innerHTML, /data-backup-id="old-1"/);
  events.length = 0;

  node('importFile').change({ target: { files: [{ name: 'import.json', json: JSON.stringify(imported) }] } });
  await settle();
  node('confirmImport').click();
  const failedImport = await assertCommitPending('import', '导入', 7, folder('current'), imported);
  failedImport('storage quota');
  await settle();
  assert.match(alerts.at(-1), /^导入失败：.*storage quota/s);
  assert.equal(node('modalImport').classList.contains('hidden'), false);
  assert.equal(node('confirmImport').disabled, false, 'the failed import can be retried without choosing the file again');
  node('confirmImport').click();
  const importCommit = await assertCommitPending('import', '导入', 7, folder('current'), imported);
  importCommit();
  await settle();
  assert.deepEqual([promptBackups.length, promptBackups.at(-1).id], [20, 'old-3']);
  assert.ok(node('backupList').innerHTML.includes(`data-backup-id="${promptBackups[0].id}"`),
    'the backup center refreshes after an automatic backup is persisted');

  node('cleanupData').click();
  node('cleanupEmpty').click();
  const failedCleanup = await assertCommitPending('cleanup', '清理', 8, imported, afterEmptyCleanup);
  failedCleanup('storage quota');
  await settle();
  assert.match(alerts.at(-1), /^清理失败[：:].*storage quota/s);
  assert.equal(promptBackups[0].source, 'import');
  assert.deepEqual(folders, imported);
  node('exportBtn').click();
  assert.deepEqual(events.pop()[2], imported, 'failed cleanup leaves the panel snapshot available for retry');
  node('rescanCleanup').click();
  assert.equal(node('cleanupEmpty').disabled, false, 'the failed deletion is still listed');

  node('cleanupEmpty').click();
  const emptyCleanup = await assertCommitPending('cleanup', '清理', 8, imported, afterEmptyCleanup);
  emptyCleanup();
  await settle();
  assert.equal(node('cleanupEmpty').disabled, true);
  assert.deepEqual(promptBackups[0].folders, imported);

  node('cleanupDuplicates').click();
  const duplicateCleanup = await assertCommitPending('cleanup', '清理', 9, afterEmptyCleanup, afterDuplicateCleanup);
  duplicateCleanup();
  await settle();
  assert.equal(node('cleanupDuplicates').disabled, true);
  assert.equal(promptBackups[0].source, 'cleanup');
  assert.deepEqual(promptBackups[0].folders, afterEmptyCleanup);

  clickBackup('replace', 'old-21');
  const failedRestore = await assertCommitPending('restore', '恢复', 10, afterDuplicateCleanup, folder('restored'));
  failedRestore('storage quota');
  await settle();
  assert.match(alerts.at(-1), /^恢复失败：.*storage quota/s);
  assert.equal(node('modalBackupCenter').classList.contains('hidden'), false);
  clickBackup('replace', 'old-21');
  const restoreCommit = await assertCommitPending('restore', '恢复', 10, afterDuplicateCleanup, folder('restored'));
  restoreCommit();
  await settle();
  clickBackup('export', 'old-21');
  node('exportBtn').click();
  assert.deepEqual(events, [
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
  assert.equal(quickScope.quickPromptScopeFolderId, 'current', 'displaying a fallback does not overwrite the saved choice');
  node('exportBtn').click();
  assert.deepEqual(events.at(-1)[2], latest, 'conflict renders the authoritative snapshot, not the rejected edit');
  node('saveFolder').click();
  await settle();
  assert.deepEqual(events.at(-1).slice(0, 2), ['commit', 12]);
  assert.equal(folders[1].name, 'new folder');
  assert.equal(node('modalFolder').classList.contains('hidden'), true);

  // Manual backups use the latest background state even if the panel has not yet reloaded it.
  folders = folder('background-latest');
  node('manualBackup').click();
  await settle();
  assert.deepEqual(events.at(-1), { action: 'createPromptBackup' });
  const manualId = promptBackups[0].id;
  clickBackup('export', manualId);
  assert.deepEqual(events.at(-1)[2].folders, folder('background-latest'));
  clickBackup('delete', manualId);
  await settle();
  assert.deepEqual(events.at(-1), { action: 'deletePromptBackup', backupId: manualId });
  assert.ok(!node('backupList').innerHTML.includes(`data-backup-id="${manualId}"`));
  assert.deepEqual(panelBackupWrites, [], 'the panel never writes backup storage directly');
  console.log('sidepanel backup tests passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
