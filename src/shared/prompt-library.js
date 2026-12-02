(function attachPromptPocketPromptLibrary(global) {
  const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
  const DEFAULT_QUICK_SCOPE_MODE = 'all';
  const QUICK_SCOPE_MODES = Object.freeze([DEFAULT_QUICK_SCOPE_MODE, 'pinned', 'folder']);
  const MAX_PROMPT_BACKUPS = 20;
  const DEFAULT_FOLDER_NAME = '收件箱';

  function defaultIdFactory() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 3 | 8);
      return v.toString(16);
    });
  }

  function normalizeSearch(s) {
    return String(s || '').trim().toLowerCase();
  }

  function getSearchTokens(query) {
    return normalizeSearch(query).split(/\s+/).filter(Boolean);
  }

  function isSafeId(value) {
    return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
  }

  function makeSafeId(value, usedIds = new Set(), idFactory = defaultIdFactory) {
    if (isSafeId(value) && !usedIds.has(value)) {
      usedIds.add(value);
      return value;
    }
    let nextId = idFactory();
    while (!isSafeId(nextId) || usedIds.has(nextId)) nextId = idFactory();
    usedIds.add(nextId);
    return nextId;
  }

  function findInbox(folders) {
    return folders.find(folder => folder.name === DEFAULT_FOLDER_NAME || folder.name === 'Inbox');
  }

  function createInbox(idFactory = defaultIdFactory) {
    return { id: idFactory(), name: DEFAULT_FOLDER_NAME, prompts: [] };
  }

  function createPrompt({ id, title, text, pinned, sourceUrl = '', sourceTitle = '' }) {
    const timestamp = new Date().toISOString();
    return {
      id, title, text, sourceUrl, sourceTitle, pinned: !!pinned, timestamp,
      pinnedAt: pinned ? timestamp : '',
      quickAt: timestamp
    };
  }

  function normalizePromptForStorage(prompt, usedPromptIds, idFactory = defaultIdFactory) {
    const source = prompt && typeof prompt === 'object' ? prompt : {};
    const originalId = source.id;
    const id = makeSafeId(originalId, usedPromptIds, idFactory);
    const value = {
      ...source,
      id,
      title: source.title || '未命名提示词',
      text: source.text || '',
      sourceUrl: source.sourceUrl || '',
      sourceTitle: source.sourceTitle || '',
      pinned: !!source.pinned,
      pinnedAt: source.pinned ? (source.pinnedAt || source.timestamp || new Date().toISOString()) : '',
      quickAt: source.quickAt || '',
      timestamp: source.timestamp || new Date().toISOString()
    };
    return { value, changed: Object.keys(value).some(key => !Object.is(value[key], source[key])) };
  }

  function sanitizeFolders(folderList, idFactory = defaultIdFactory) {
    const usedFolderIds = new Set();
    const usedPromptIds = new Set();
    let changed = false;
    const safeFolders = (folderList || []).map((folder) => {
      const source = folder && typeof folder === 'object' ? folder : {};
      const originalFolderId = source.id;
      const folderId = makeSafeId(originalFolderId, usedFolderIds, idFactory);
      if (folderId !== originalFolderId || !source.name || !Array.isArray(source.prompts)) changed = true;
      const prompts = Array.isArray(source.prompts) ? source.prompts.map((prompt) => {
        const normalized = normalizePromptForStorage(prompt, usedPromptIds, idFactory);
        if (normalized.changed) changed = true;
        return normalized.value;
      }) : [];
      return {
        ...source,
        id: folderId,
        name: source.name || '导入的文件夹',
        prompts
      };
    });
    return { folders: safeFolders, changed };
  }

  function countPromptsInFolders(folderList) {
    return (folderList || []).reduce((sum, folder) => sum + ((folder.prompts || []).length), 0);
  }

  function cloneFoldersForBackup(folderList) {
    return (Array.isArray(folderList) ? folderList : []).map(folder => ({
      ...(folder && typeof folder === 'object' ? folder : {}),
      prompts: Array.isArray(folder && folder.prompts)
        ? folder.prompts.map(prompt => ({ ...(prompt && typeof prompt === 'object' ? prompt : {}) }))
        : []
    }));
  }

  function createPromptBackup(folderList, source, options = {}) {
    const folders = cloneFoldersForBackup(folderList);
    const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString();
    const idFactory = typeof options.idFactory === 'function' ? options.idFactory : defaultIdFactory;
    return {
      id: idFactory(),
      source: source || 'manual',
      createdAt: now(),
      folderCount: folders.length,
      promptCount: countPromptsInFolders(folders),
      folders
    };
  }

  function getBackupLimit(options) {
    return Number.isSafeInteger(options.maxBackups) && options.maxBackups > 0
      ? options.maxBackups
      : MAX_PROMPT_BACKUPS;
  }

  function compareBackupTime(a, b) {
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  }

  function normalizePromptBackups(backups, options = {}) {
    const normalized = (Array.isArray(backups) ? backups : [])
      .filter(backup => (
        backup &&
        typeof backup === 'object' &&
        isSafeId(backup.id) &&
        typeof backup.createdAt === 'string' &&
        Number.isFinite(Date.parse(backup.createdAt)) &&
        Array.isArray(backup.folders)
      ))
      .map(backup => {
        const folders = cloneFoldersForBackup(backup.folders);
        return {
          ...backup,
          source: backup.source || 'manual',
          folderCount: folders.length,
          promptCount: countPromptsInFolders(folders),
          folders
        };
      });
    const limit = getBackupLimit(options);
    if (normalized.length <= limit) return normalized;
    return normalized.sort(compareBackupTime).slice(0, limit);
  }

  function addPromptBackup(backups, folderList, source, options = {}) {
    const backup = createPromptBackup(folderList, source, options);
    const previous = normalizePromptBackups(backups, options).slice(0, getBackupLimit(options) - 1);
    const next = [backup, ...previous];
    return { backup, backups: next };
  }

  function deletePromptBackup(backups, backupId, options = {}) {
    return normalizePromptBackups(backups, options).filter(backup => backup.id !== backupId);
  }

  function normalizeCleanupText(text) {
    return String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function getCleanupReport(folderList) {
    const all = [];
    const empty = [];
    const groups = new Map();
    (folderList || []).forEach((folder, folderIndex) => {
      (folder.prompts || []).forEach((prompt, promptIndex) => {
        const ref = { folder, folderIndex, prompt, promptIndex };
        all.push(ref);
        const key = normalizeCleanupText(prompt && prompt.text);
        if (!key) {
          empty.push(ref);
          return;
        }
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(ref);
      });
    });
    const duplicateGroups = Array.from(groups.values()).filter(group => group.length > 1);
    const duplicateExtras = duplicateGroups.reduce((sum, group) => sum + group.length - 1, 0);
    return {
      all,
      empty,
      duplicateGroups,
      duplicateExtras
    };
  }

  function promptMatchesSearch(prompt, folder, tokens, pinnedOnly) {
    if (pinnedOnly && !prompt.pinned) return false;
    if ((tokens || []).length === 0) return true;
    const haystack = normalizeSearch([
      prompt.title || '',
      prompt.text || '',
      folder && folder.name || ''
    ].join(' '));
    return tokens.every(token => haystack.includes(token));
  }

  function getFilteredFolders(folderList, folderFilterId = 'all') {
    if (!folderFilterId || folderFilterId === 'all') return folderList || [];
    return (folderList || []).filter(folder => folder.id === folderFilterId);
  }

  function getPromptSearchResults({ folders, folderFilterId = 'all', tokens = [], pinnedOnly = false }) {
    const results = [];
    getFilteredFolders(folders, folderFilterId).forEach((folder) => {
      getPromptDisplayItems(folder.prompts || []).forEach((prompt) => {
        if (promptMatchesSearch(prompt, folder, tokens, pinnedOnly)) {
          results.push({ folder, prompt });
        }
      });
    });
    return results;
  }

  function getPromptDisplayItems(prompts) {
    return (prompts || []).map((prompt, index) => ({ prompt, index })).sort((a, b) => {
      const aPinned = !!(a.prompt && a.prompt.pinned);
      const bPinned = !!(b.prompt && b.prompt.pinned);
      if (aPinned !== bPinned) return Number(bPinned) - Number(aPinned);
      if (aPinned && bPinned) {
        const pinnedDiff = getPinnedTime(b.prompt) - getPinnedTime(a.prompt);
        if (pinnedDiff !== 0) return pinnedDiff;
      }
      return a.index - b.index;
    }).map(entry => entry.prompt);
  }

  function getPromptInsertIndex(prompts) {
    const list = Array.isArray(prompts) ? prompts : [];
    const firstNormalIndex = list.findIndex(prompt => !prompt || !prompt.pinned);
    return firstNormalIndex >= 0 ? firstNormalIndex : list.length;
  }

  function applyPromptDisplayOrder(prompts, orderedPrompts, baseTime = Date.now()) {
    const original = Array.isArray(prompts) ? prompts : [];
    const orderedIds = new Set((orderedPrompts || []).map(prompt => prompt && prompt.id).filter(Boolean));
    const ordered = (orderedPrompts || []).filter(Boolean).concat(
      original.filter(prompt => prompt && !orderedIds.has(prompt.id))
    );
    const pinned = ordered.filter(prompt => prompt && prompt.pinned);
    const normal = ordered.filter(prompt => !prompt || !prompt.pinned);
    pinned.forEach((prompt, index) => {
      prompt.pinned = true;
      prompt.pinnedAt = new Date(baseTime - index * 1000).toISOString();
    });
    return pinned.concat(normal);
  }

  function getPinnedTime(prompt) {
    const time = Date.parse(prompt && (prompt.pinnedAt || prompt.timestamp || ''));
    return Number.isFinite(time) ? time : 0;
  }

  function getPinnedPromptEntries(folders) {
    const entries = [];
    for (const folder of folders) {
      for (const prompt of folder.prompts || []) {
        if (prompt && prompt.pinned) entries.push({ folder, prompt });
      }
    }
    return entries.sort((a, b) => getPinnedTime(b.prompt) - getPinnedTime(a.prompt));
  }

  function getQuickTime(prompt) {
    const time = Date.parse(prompt && (prompt.quickAt || ''));
    return Number.isFinite(time) ? time : 0;
  }

  function compareQuickPromptOrder(aPrompt, bPrompt, aFallbackOrder, bFallbackOrder) {
    const aPinned = !!(aPrompt && aPrompt.pinned);
    const bPinned = !!(bPrompt && bPrompt.pinned);
    if (aPinned !== bPinned) return Number(bPinned) - Number(aPinned);
    if (aPinned) {
      const pinnedDiff = getPinnedTime(bPrompt) - getPinnedTime(aPrompt);
      if (pinnedDiff !== 0) return pinnedDiff;
    }
    const quickDiff = getQuickTime(bPrompt) - getQuickTime(aPrompt);
    if (quickDiff !== 0) return quickDiff;
    const aHasQuick = !!(aPrompt && aPrompt.quickAt);
    const bHasQuick = !!(bPrompt && bPrompt.quickAt);
    if (aHasQuick !== bHasQuick) return Number(bHasQuick) - Number(aHasQuick);
    return aFallbackOrder - bFallbackOrder;
  }

  function getQuickPromptEntries(folderList) {
    const entries = [];
    (folderList || []).forEach((folder, folderIndex) => {
      (folder.prompts || []).forEach((prompt, promptIndex) => {
        if (!prompt || !prompt.text) return;
        entries.push({
          folder,
          prompt,
          fallbackOrder: folderIndex * 100000 + promptIndex
        });
      });
    });
    return entries.sort((a, b) => compareQuickPromptOrder(
      a.prompt,
      b.prompt,
      a.fallbackOrder,
      b.fallbackOrder
    ));
  }

  function normalizeQuickScopeMode(mode) {
    return QUICK_SCOPE_MODES.includes(mode) ? mode : DEFAULT_QUICK_SCOPE_MODE;
  }

  function resolveQuickScopeFolderId(folders, folderId) {
    return folders.some(folder => folder.id === folderId) ? folderId : folders[0]?.id || '';
  }

  function getQuickPromptItems(folderList, scopeMode, scopeFolderId = '') {
    const safeScopeMode = normalizeQuickScopeMode(scopeMode);
    const items = [];
    const safeFolders = Array.isArray(folderList) ? folderList : [];
    const selectedFolderId = safeScopeMode === 'folder' ? resolveQuickScopeFolderId(safeFolders, scopeFolderId) : '';
    for (let folderIndex = 0; folderIndex < safeFolders.length; folderIndex += 1) {
      const folder = safeFolders[folderIndex];
      if (safeScopeMode === 'folder' && folder.id !== selectedFolderId) continue;
      const prompts = safeScopeMode === 'folder'
        ? getPromptDisplayItems(folder.prompts || [])
        : (folder.prompts || []);
      for (let promptIndex = 0; promptIndex < prompts.length; promptIndex += 1) {
        const prompt = prompts[promptIndex];
        if (!prompt || !prompt.text) continue;
        if (safeScopeMode === 'pinned' && !prompt.pinned) continue;
        items.push({
          id: prompt.id,
          title: prompt.title || '未命名提示词',
          text: prompt.text || '',
          folderId: folder.id || '',
          folder: folder.name || '未命名文件夹',
          pinned: !!prompt.pinned,
          pinnedAt: prompt.pinnedAt || prompt.timestamp || '',
          quickAt: prompt.quickAt || '',
          order: folderIndex * 100000 + promptIndex
        });
      }
    }
    if (safeScopeMode === 'folder') {
      return items.sort((a, b) => a.order - b.order);
    }
    return items.sort((a, b) => compareQuickPromptOrder(a, b, a.order, b.order));
  }

  function mergeImportedFolders(currentFolders, importedFolders, idFactory = defaultIdFactory) {
    const next = (currentFolders || []).map(folder => ({
      ...folder,
      prompts: Array.isArray(folder.prompts) ? folder.prompts.map(prompt => ({ ...prompt })) : []
    }));
    const usedFolderIds = new Set(next.map(folder => folder.id).filter(Boolean));
    const usedPromptIds = new Set(next.flatMap(folder => (folder.prompts || []).map(prompt => prompt.id).filter(Boolean)));
    let addedFolders = 0;
    let addedPrompts = 0;
    let skippedPrompts = 0;

    (importedFolders || []).forEach((importedFolder) => {
      let target = next.find(folder => folder.id && importedFolder.id && folder.id === importedFolder.id);
      if (!target) {
        target = next.find(folder => normalizeSearch(folder.name) === normalizeSearch(importedFolder.name));
      }
      if (!target) {
        const folderId = makeSafeId(importedFolder.id, usedFolderIds, idFactory);
        target = {
          id: folderId,
          name: importedFolder.name,
          prompts: []
        };
        next.push(target);
        addedFolders += 1;
      }

      const existingPromptKeys = new Set((target.prompts || []).map(prompt => [
        normalizeSearch(prompt.title),
        normalizeSearch(prompt.text)
      ].join('\n')));
      (importedFolder.prompts || []).forEach((prompt) => {
        const promptKey = [normalizeSearch(prompt.title), normalizeSearch(prompt.text)].join('\n');
        if (existingPromptKeys.has(promptKey)) {
          skippedPrompts += 1;
          return;
        }
        const promptId = makeSafeId(prompt.id, usedPromptIds, idFactory);
        existingPromptKeys.add(promptKey);
        target.prompts = target.prompts || [];
        target.prompts.push({ ...prompt, id: promptId });
        addedPrompts += 1;
      });
    });

    return { folders: next, addedFolders, addedPrompts, skippedPrompts };
  }

  function applySelectionTemplate(template, selectedText) {
    const base = (template || '').toString();
    // Selection commands preserve JavaScript replacement tokens in the selected text.
    return base.replace(/{{\s*text\s*}}/gi, selectedText || '');
  }

  const api = {
    DEFAULT_QUICK_SCOPE_MODE,
    QUICK_SCOPE_MODES,
    normalizeQuickScopeMode,
    MAX_PROMPT_BACKUPS,
    findInbox,
    createInbox,
    createPrompt,
    resolveQuickScopeFolderId,
    normalizeSearch,
    getSearchTokens,
    isSafeId,
    makeSafeId,
    normalizePromptForStorage,
    sanitizeFolders,
    countPromptsInFolders,
    createPromptBackup,
    normalizePromptBackups,
    addPromptBackup,
    deletePromptBackup,
    normalizeCleanupText,
    getCleanupReport,
    promptMatchesSearch,
    getFilteredFolders,
    getPromptSearchResults,
    getPromptDisplayItems,
    getPromptInsertIndex,
    applyPromptDisplayOrder,
    getPinnedPromptEntries,
    getQuickPromptEntries,
    getQuickPromptItems,
    mergeImportedFolders,
    applySelectionTemplate
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.PromptPocketPromptLibrary = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
