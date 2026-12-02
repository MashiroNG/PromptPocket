/* PromptPocket background service worker. */

importScripts(
  'shared/prompt-library.js',
  'shared/storage-migrations.js',
  'shared/folder-store.js',
  'shared/folder-message-contract.js',
  'shared/composer-platform.js',
  'shared/injection-routing.js',
  'shared/prompt-enhancement.js'
);

const MENU_ROOT = 'rcp_root';
const AI_MENU_ROOT = 'ai_selection_root';
const SAVE_SELECTION_ID = 'rcp_save_selection';
const PINNED_PROMPT_PREFIX = 'pin_prompt_';
const PROMPT_PREFIX = 'prompt_';
const MAX_FOLDERS = 25;
const MAX_PROMPTS_PER_FOLDER = 30;
const MAX_PINNED_PROMPTS = 12;
const SAVE_POPUP_WIDTH = 640;
const SAVE_POPUP_HEIGHT = 650;
const SAVE_PAGE_PATH = 'src/save-selection/save-selection.html';
const SAVE_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const BACKUP_SOURCES = new Set(['import', 'cleanup', 'restore']);

const rawStorage = {
  getAll: () => chrome.storage.local.get(null),
  get: keys => chrome.storage.local.get(keys),
  set: changes => chrome.storage.local.set(changes)
};

const storageMigrator = PromptPocketStorageMigrations.createStorageMigrator({
  storage: {
    getAll: rawStorage.getAll,
    set: rawStorage.set
  },
  sanitizeFolders: folders => PromptPocketPromptLibrary.sanitizeFolders(folders),
  createDefaultFolder: () => PromptPocketPromptLibrary.createInbox(createId),
  isSafeId: id => PromptPocketPromptLibrary.isSafeId(id)
});

function ensureStorageMigrated() {
  return storageMigrator.ensureMigrated();
}

ensureStorageMigrated().catch((error) => {
  console.warn('PromptPocket storage migration failed:', error);
});

const migratedStorage = {
  get: async (keys) => {
    await ensureStorageMigrated();
    return rawStorage.get(keys);
  },
  set: async (changes) => {
    await ensureStorageMigrated();
    return rawStorage.set(changes);
  }
};

async function readStoredFolderState() {
  const saved = await migratedStorage.get({ folders: [], foldersRevision: 0 });
  return { folders: saved.folders, revision: saved.foldersRevision };
}

async function writeFolderState({ folders, revision }, changes = {}) {
  try {
    await migratedStorage.set({ ...changes, folders, foldersRevision: revision });
  } catch (error) {
    if (Object.hasOwn(changes, 'promptBackups')) {
      throw new Error(`操作前的本地备份未保存，提示词数据未修改：${error.message || error}`);
    }
    throw new Error(formatStorageError(error));
  }
}

const folderStore = promptPocketFolderStore.createFolderStore({
  readState: readStoredFolderState,
  writeState: state => writeFolderState(state)
});

async function addStoredBackup(folders, source) {
  const { promptBackups } = await migratedStorage.get({ promptBackups: [] });
  return PromptPocketPromptLibrary.addPromptBackup(promptBackups, folders, source).backups;
}

function commitFolders({ folders, expectedRevision, backupSource }) {
  if (!Array.isArray(folders) || folders.length === 0) {
    folders = [PromptPocketPromptLibrary.createInbox(createId)];
  }
  if (backupSource === undefined) return folderStore.commitSnapshot(folders, expectedRevision);
  if (!BACKUP_SOURCES.has(backupSource)) throw new Error('无效的备份来源');
  return folderStore.commitSnapshot(folders, expectedRevision, async (state, current) => {
    const promptBackups = await addStoredBackup(current.folders, backupSource);
    await writeFolderState(state, { promptBackups });
  });
}

function updateStoredBackups(message) {
  return folderStore.runExclusive(async () => {
    let backups;
    if (message.action === 'createPromptBackup') {
      const { folders } = await readStoredFolderState();
      backups = await addStoredBackup(folders, 'manual');
    } else {
      const { promptBackups } = await migratedStorage.get({ promptBackups: [] });
      backups = PromptPocketPromptLibrary.deletePromptBackup(promptBackups, message.backupId);
    }
    await migratedStorage.set({ promptBackups: backups });
    return { success: true, backups };
  });
}

async function getFolderState() {
  return folderStore.read();
}

async function getFolders() {
  const state = await getFolderState();
  return state.folders;
}

async function addFolder(name) {
  const folderName = String(name || '').trim();
  if (!folderName) throw new Error('文件夹名称不能为空。');

  const state = await folderStore.mutate((folders) => {
    const folder = { id: createId(), name: folderName, prompts: [] };
    folders.push(folder);
    return folder;
  });
  return { folder: state.result, folders: state.folders, revision: state.revision };
}

function formatStorageError(error) {
  const message = error && (error.message || String(error)) || '未知错误';
  const quotaHint = /quota|exceed|storage/i.test(message)
    ? ' 可能是本地存储空间不足，请先导出备份并清理重复或空内容。'
    : '';
  return '保存失败：' + message + quotaHint;
}

function createId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

function normalizePromptText(text) {
  return String(text || '').replace(/\s+\n/g, '\n').replace(/\n\s+/g, '\n').trim();
}

function makePromptTitle(text) {
  const normalized = normalizePromptText(text).replace(/\s+/g, ' ');
  if (!normalized) return '未命名提示词';
  return normalized.length > 32 ? normalized.slice(0, 32) + '...' : normalized;
}

function getOrCreateInbox(folders) {
  let inbox = PromptPocketPromptLibrary.findInbox(folders);
  if (!inbox) {
    inbox = PromptPocketPromptLibrary.createInbox(createId);
    folders.unshift(inbox);
  }
  return inbox;
}

function applyPopupCenterFromGeometry(popupOptions, geometry) {
  if (!geometry) return false;
  const left = Number(geometry.left);
  const top = Number(geometry.top);
  const width = Number(geometry.width);
  const height = Number(geometry.height);
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return false;

  popupOptions.left = Math.max(0, Math.round(left + (width - SAVE_POPUP_WIDTH) / 2));
  popupOptions.top = Math.max(0, Math.round(top + (height - SAVE_POPUP_HEIGHT) / 2));
  return true;
}

function readSaveDrafts() {
  return migratedStorage.get({ saveSelectionDrafts: {}, pendingPromptSave: null, sidepanelTheme: 'light' });
}

function getSaveDraft(saved, draftId = saved.pendingPromptSave?.id) {
  if (!PromptPocketPromptLibrary.isSafeId(draftId)) return null;
  if (Object.hasOwn(saved.saveSelectionDrafts, draftId)) {
    const entry = saved.saveSelectionDrafts[draftId];
    return entry.expiresAt > Date.now() ? entry : null;
  }
  const draft = saved.pendingPromptSave;
  if (draft?.id !== draftId) return null;
  const expiresAt = Date.parse(draft.timestamp) + SAVE_DRAFT_TTL_MS;
  return expiresAt > Date.now() ? { draft, expiresAt } : null;
}

function discardSaveDraft(draftId) {
  return folderStore.runExclusive(async () => {
    if (!PromptPocketPromptLibrary.isSafeId(draftId)) return;
    const saved = await readSaveDrafts();
    if (!getSaveDraft(saved, draftId)?.draft) return;
    delete saved.saveSelectionDrafts[draftId];
    const changes = { saveSelectionDrafts: saved.saveSelectionDrafts };
    if (saved.pendingPromptSave?.id === draftId) changes.pendingPromptSave = null;
    await migratedStorage.set(changes);
  });
}

async function prepareSaveSelectionDraft(selectionText, tab, isolated = true) {
  const text = normalizePromptText(selectionText);
  if (!text) {
    showToast('没有可保存的选中文本');
    return null;
  }

  return folderStore.runExclusive(async () => {
    const saved = await readSaveDrafts();
    const now = Date.now();
    const draftId = createId();
    const draft = {
      id: draftId,
      title: makePromptTitle(text),
      text,
      sourceUrl: tab?.url || '',
      sourceTitle: tab?.title || '',
      timestamp: new Date(now).toISOString()
    };
    const saveSelectionDrafts = Object.fromEntries(Object.entries(saved.saveSelectionDrafts).filter(
      ([, entry]) => entry.expiresAt > now
    ));
    saveSelectionDrafts[draftId] = { draft, expiresAt: now + SAVE_DRAFT_TTL_MS };
    const changes = { saveSelectionDrafts };
    if (!isolated) changes.pendingPromptSave = draft;
    else if (saved.pendingPromptSave && !getSaveDraft(saved)) changes.pendingPromptSave = null;
    try {
      await migratedStorage.set(changes);
    } catch (error) {
      throw new Error(formatStorageError(error));
    }
    return { draftId, theme: saved.sidepanelTheme === 'dark' ? 'dark' : 'light' };
  });
}

async function discardClosedSavePopup(windowId) {
  const key = `saveSelectionPopup:${windowId}`;
  const saved = await chrome.storage.session.get(key);
  if (!saved[key]) return;
  await discardSaveDraft(saved[key]);
  await chrome.storage.session.remove(key);
}

chrome.windows.onRemoved.addListener(windowId => discardClosedSavePopup(windowId).catch(error => {
  console.warn('PromptPocket save popup cleanup failed:', error);
}));

async function openSaveSelectionWindow(selectionText, tab, geometry) {
  const prepared = await prepareSaveSelectionDraft(selectionText, tab);
  if (!prepared) return false;

  const popupUrl = new URL(chrome.runtime.getURL(SAVE_PAGE_PATH));
  popupUrl.searchParams.set('theme', prepared.theme);
  popupUrl.searchParams.set('draft', prepared.draftId);
  const popupOptions = {
    url: popupUrl.href,
    type: 'popup',
    width: SAVE_POPUP_WIDTH,
    height: SAVE_POPUP_HEIGHT,
    focused: true
  };

  if (!applyPopupCenterFromGeometry(popupOptions, geometry)) {
    try {
      const sourceWindow = tab && tab.windowId
        ? await chrome.windows.get(tab.windowId)
        : await chrome.windows.getCurrent();
      applyPopupCenterFromGeometry(popupOptions, sourceWindow);
    } catch (e) {
      // If window geometry is unavailable, Chrome will choose the default position.
    }
  }

  let popup;
  try {
    popup = await chrome.windows.create(popupOptions);
  } catch (error) {
    await discardSaveDraft(prepared.draftId).catch(() => {});
    throw error;
  }
  try {
    await chrome.storage.session.set({ [`saveSelectionPopup:${popup.id}`]: prepared.draftId });
    // A quick close can fire onRemoved before the window association is stored.
    await chrome.windows.get(popup.id).catch(() => discardClosedSavePopup(popup.id));
  } catch (error) {
    console.warn('PromptPocket save popup tracking failed:', error);
  }
  return true;
}

function openSaveSelectionInTab(selectionText, tab) {
  if (!tab || !Number.isInteger(tab.id)) return Promise.resolve(false);
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(
      tab.id,
      { action: 'showSaveSelection', text: selectionText || '' },
      { frameId: 0 },
      (response) => {
        const error = chrome.runtime.lastError;
        resolve(!error && !!(response && response.success));
      }
    );
  });
}

function getFolderForDraft(folders, folderId) {
  if (!folderId) return getOrCreateInbox(folders);
  const folder = folders.find(item => item.id === folderId);
  if (!folder) throw new Error('目标文件夹已删除，请重新选择文件夹。');
  return folder;
}

function isSaveSelectionPage(sender) {
  return sender?.url?.split('?')[0] === chrome.runtime.getURL(SAVE_PAGE_PATH);
}

async function savePromptDraftToFolder(draft, sender) {
  if (!isSaveSelectionPage(sender)) throw new Error('无法从当前页面保存草稿');
  const text = normalizePromptText(draft?.text);
  if (!text) throw new Error('提示词内容不能为空');

  await folderStore.mutate(async (folders) => {
    const saved = await readSaveDrafts();
    const entry = draft.id && getSaveDraft(saved, draft.id);
    if (!entry) throw new Error('草稿已失效，请重新选择要保存的文本。');
    if (!entry.draft) return false;

    const targetFolder = getFolderForDraft(folders, draft.folderId);
    targetFolder.prompts.unshift(PromptPocketPromptLibrary.createPrompt({
      id: createId(),
      title: String(draft.title || '').trim() || makePromptTitle(text),
      text,
      sourceUrl: entry.draft.sourceUrl || '',
      sourceTitle: entry.draft.sourceTitle || '',
      pinned: draft.pinned
    }));
    saved.saveSelectionDrafts[draft.id] = { expiresAt: entry.expiresAt };
    const changes = { saveSelectionDrafts: saved.saveSelectionDrafts };
    if (saved.pendingPromptSave?.id === draft.id) changes.pendingPromptSave = null;
    return changes;
  }, writeFolderState);
}

function findPromptById(folders, promptId) {
  for (const folder of folders) {
    const prompt = (folder.prompts || []).find(p => p.id === promptId);
    if (prompt) return { folder, prompt };
  }
  return null;
}

async function getAiSelectionConfig() {
  const { aiOnSelectionEnabled, aiTargets, selectionPrompts } = await migratedStorage.get({
    aiOnSelectionEnabled: true,
    aiTargets: [],
    selectionPrompts: []
  });
  return {
    aiOnSelectionEnabled: aiOnSelectionEnabled !== false,
    aiTargets: Array.isArray(aiTargets) ? aiTargets : [],
    selectionPrompts: Array.isArray(selectionPrompts) ? selectionPrompts : []
  };
}

let contextMenuBuildQueue = Promise.resolve();

function clearRuntimeError() {
  return chrome.runtime.lastError && chrome.runtime.lastError.message || '';
}

function removeAllContextMenus() {
  return new Promise((resolve) => {
    try {
      chrome.contextMenus.removeAll(() => {
        clearRuntimeError();
        resolve();
      });
    } catch (error) {
      console.warn('PromptPocket context menu remove failed:', error);
      resolve();
    }
  });
}

function createContextMenu(item) {
  return new Promise((resolve) => {
    try {
      chrome.contextMenus.create(item, () => {
        const message = clearRuntimeError();
        if (message && !/duplicate id/i.test(message)) {
          console.warn('PromptPocket context menu create failed:', message, item && item.id);
        }
        resolve(!message);
      });
    } catch (error) {
      console.warn('PromptPocket context menu create failed:', error, item && item.id);
      resolve(false);
    }
  });
}

function buildContextMenu() {
  contextMenuBuildQueue = contextMenuBuildQueue
    .catch(() => {})
    .then(rebuildContextMenu);
  return contextMenuBuildQueue;
}

async function rebuildContextMenu() {
  await removeAllContextMenus();
  await createContextMenu({ id: MENU_ROOT, title: 'PromptPocket 提示词口袋', contexts: ['all'] });
  await createContextMenu({ id: SAVE_SELECTION_ID, parentId: MENU_ROOT, title: '保存选中内容为提示词', contexts: ['selection'] });
  await createContextMenu({ id: 'rcp_save_sep', type: 'separator', parentId: MENU_ROOT, contexts: ['selection'] });

  const folders = await getFolders();
  const pinnedPrompts = PromptPocketPromptLibrary.getPinnedPromptEntries(folders).slice(0, MAX_PINNED_PROMPTS);
  for (const { prompt } of pinnedPrompts) {
    await createContextMenu({
      id: PINNED_PROMPT_PREFIX + prompt.id,
      parentId: MENU_ROOT,
      title: '★ ' + (prompt.title || '未命名提示词').substring(0, 48),
      contexts: ['all']
    });
  }
  if (pinnedPrompts.length > 0) {
    await createContextMenu({ id: 'rcp_pinned_sep', type: 'separator', parentId: MENU_ROOT, contexts: ['all'] });
  }

  const withPrompts = folders.filter(f => f.prompts && f.prompts.length > 0);

  if (withPrompts.length === 0) {
    await createContextMenu({ id: 'rcp_open_panel', parentId: MENU_ROOT, title: '打开面板添加提示词...', contexts: ['all'] });
  } else {
    const sliceFolders = withPrompts.slice(0, MAX_FOLDERS);
    for (const folder of sliceFolders) {
      await createContextMenu({
        id: 'folder_' + folder.id,
        parentId: MENU_ROOT,
        title: folder.name,
        contexts: ['all']
      });
      const prompts = (folder.prompts || []).slice(0, MAX_PROMPTS_PER_FOLDER);
      for (const p of prompts) {
        await createContextMenu({
          id: PROMPT_PREFIX + p.id,
          parentId: 'folder_' + folder.id,
          title: (p.title || '未命名提示词').substring(0, 50),
          contexts: ['all']
        });
      }
      if ((folder.prompts || []).length > MAX_PROMPTS_PER_FOLDER) {
        await createContextMenu({
          id: 'more_' + folder.id,
          parentId: 'folder_' + folder.id,
          title: '更多内容请在面板中查看',
          contexts: ['all']
        });
      }
    }
    if (withPrompts.length > MAX_FOLDERS) {
      await createContextMenu({ id: 'rcp_more_folders', parentId: MENU_ROOT, title: '更多文件夹请在面板中查看', contexts: ['all'] });
    }
  }

  await createContextMenu({ id: 'rcp_sep1', type: 'separator', parentId: MENU_ROOT, contexts: ['all'] });
  await createContextMenu({ id: 'rcp_open_panel_2', parentId: MENU_ROOT, title: '打开管理面板', contexts: ['all'] });
  await createContextMenu({ id: 'rcp_refresh', parentId: MENU_ROOT, title: '刷新菜单', contexts: ['all'] });

  await buildAiOnSelectionMenu();
}

async function buildAiOnSelectionMenu() {
  const { aiOnSelectionEnabled, aiTargets, selectionPrompts } = await getAiSelectionConfig();
  if (!aiOnSelectionEnabled) return;

  await createContextMenu({ id: AI_MENU_ROOT, title: '选中文本发送给 AI', contexts: ['selection'] });

  if (selectionPrompts.length === 0) {
    await createContextMenu({
      id: 'ai_open_panel_empty_prompts',
      parentId: AI_MENU_ROOT,
      title: '在面板中添加选中文本指令...',
      contexts: ['selection']
    });
    return;
  }

  if (aiTargets.length === 0) {
    await createContextMenu({
      id: 'ai_open_panel_empty_targets',
      parentId: AI_MENU_ROOT,
      title: '在面板中添加 AI 目标...',
      contexts: ['selection']
    });
    return;
  }

  for (const sp of selectionPrompts) {
    const promptId = 'ai_prompt_' + sp.id;
    await createContextMenu({
      id: promptId,
      parentId: AI_MENU_ROOT,
      title: (sp.name || '未命名指令').substring(0, 50),
      contexts: ['selection']
    });
    for (const target of aiTargets) {
      await createContextMenu({
        id: `ai_target__${sp.id}__${target.id}`,
        parentId: promptId,
        title: (target.name || 'AI').substring(0, 50),
        contexts: ['selection']
      });
    }
  }

  await createContextMenu({
    id: 'ai_open_panel',
    parentId: AI_MENU_ROOT,
    title: '打开管理面板',
    contexts: ['selection']
  });
}

function isInternalPage(url) {
  return /^(chrome|chrome-extension|devtools|edge|about|centbrowser):/i.test(url || '');
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function showToast(message, success = true) {
  const showBadge = () => {
    chrome.action.setBadgeText({ text: success ? '✓' : '!' });
    chrome.action.setBadgeBackgroundColor({ color: success ? '#22c55e' : '#dc2626' });
    setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2000);
  };
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (clearRuntimeError()) return;
    const tab = tabs[0];
    if (!tab || !tab.id) return;
    if (isInternalPage(tab.url)) {
      showBadge();
      return;
    }
    chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (msg) => {
        const el = document.createElement('div');
        el.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#1e293b;color:#fff;padding:10px 16px;border-radius:8px;z-index:2147483647;font-size:14px;box-shadow:0 4px 12px rgba(0,0,0,0.3);';
        el.textContent = msg;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 2500);
      },
      args: [message]
    }).catch(showBadge);
  });
}

async function copyToClipboard(text) {
  const tab = await getActiveTab();
  if (tab && tab.id && tab.url && !isInternalPage(tab.url)) {
    try {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async (t) => {
          if (typeof navigator.clipboard?.writeText !== 'function') return false;
          await navigator.clipboard.writeText(t);
          return true;
        },
        args: [text]
      });
      if (injection?.result === true) return true;
    } catch (e) {
      // The page can reject clipboard access; try the worker clipboard next.
    }
  }
  try {
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    return false;
  }
}

async function tryAutoPasteInTab(tabId, text, frameId, url) {
  if (!tabId) return false;
  const request = PromptPocketInjectionRouting.createInjectionRequest(url, text);
  if (!request) return false;
  return sendMessageWithRetry(tabId, request.message, 8, 600, frameId);
}

function buildTargetUrl(baseUrl, queryParam, text) {
  if (!baseUrl) return null;
  const trimmed = String(baseUrl).trim();
  const paramRaw = (queryParam || '').toString().trim();
  if (!paramRaw) return trimmed;
  try {
    const url = new URL(trimmed);
    const key = paramRaw.includes('=') ? paramRaw.split('=')[0] : paramRaw;
    if (key) {
      url.searchParams.set(key, text);
      return url.toString();
    }
  } catch (e) {
    // fallback to string concat
  }
  const joiner = trimmed.includes('?') ? (trimmed.endsWith('?') || trimmed.endsWith('&') ? '' : '&') : '?';
  const prefix = paramRaw.endsWith('=') ? paramRaw : (paramRaw + '=');
  return trimmed + joiner + prefix + encodeURIComponent(text);
}

function waitForTabLoad(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (canPaste) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve(canPaste);
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') finish(true);
    };
    const onRemoved = id => {
      if (id === tabId) finish(false);
    };
    // The page may accept the paste even if it hasn't finished loading.
    const timeout = setTimeout(() => finish(true), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then(tab => {
      if (tab.status === 'complete') finish(true);
    }, () => finish(false));
  });
}

async function handleAiOnSelectionClick(promptId, targetId, selectionText) {
  const { aiTargets, selectionPrompts } = await getAiSelectionConfig();
  const prompt = selectionPrompts.find(p => p.id === promptId);
  const target = aiTargets.find(t => t.id === targetId);
  if (!prompt || !target) return;

  const composed = PromptPocketPromptLibrary.applySelectionTemplate(prompt.template, selectionText);
  const usePasteFallback = !!target.usePasteFallback;
  const baseUrl = target.baseUrl || '';

  if (usePasteFallback) {
    const copied = await copyToClipboard(composed);
    const tab = await chrome.tabs.create({ url: baseUrl, active: true });
    const pasted = tab?.id && await waitForTabLoad(tab.id, 15000)
      && await tryAutoPasteInTab(tab.id, composed, undefined, baseUrl);
    if (pasted) showToast('已粘贴');
    else showCopyResult(copied);
    return;
  }

  const url = buildTargetUrl(baseUrl, target.queryParam || 'q=', composed);
  if (!url) return;
  await chrome.tabs.create({ url, active: true });
}

function sendMessageWithRetry(tabId, message, attempts, delayMs, frameId) {
  return PromptPocketInjectionRouting.sendInjectionMessageWithRetry(
    {
      tabs: chrome.tabs,
      runtime: chrome.runtime,
      schedule: setTimeout
    },
    { tabId, message, attempts, delayMs, frameId }
  );
}

function showCopyResult(copied) {
  showToast(copied ? '已复制，请按 Ctrl+V 粘贴' : '复制失败', copied);
}

async function deliverPrompt(text, tab, frameId) {
  const { autoPaste } = await migratedStorage.get({ autoPaste: false });
  const url = tab?.url;
  if (isInternalPage(url)) {
    showToast('浏览器内部页面不可用，请切换到普通网页', false);
    return { pasted: false, copied: false };
  }
  if (autoPaste && await tryAutoPasteInTab(tab?.id, text, frameId, url)) {
    showToast('已粘贴');
    return { pasted: true, copied: false };
  }
  const copied = await copyToClipboard(text);
  showCopyResult(copied);
  return { pasted: false, copied };
}

async function getSidePanelState(windowId) {
  const key = `sidePanelOpen:${windowId}`;
  const saved = await chrome.storage.session.get(key);
  if (typeof saved[key] === 'boolean') return { open: saved[key] };
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['SIDE_PANEL'],
    windowIds: [windowId]
  });
  return { open: contexts.length > 0 };
}

async function notifySidePanelState({ windowId }, open) {
  await chrome.storage.session.set({ [`sidePanelOpen:${windowId}`]: open });
  const tabs = await chrome.tabs.query({ windowId });
  await Promise.all(tabs.map(tab => chrome.tabs.sendMessage(tab.id, {
    action: 'sidePanelStateChanged', open
  }).catch(() => {})));
}

chrome.sidePanel.onOpened.addListener(info => notifySidePanelState(info, true));
chrome.sidePanel.onClosed.addListener(info => notifySidePanelState(info, false));

let debounceTimer;
function debouncedRebuild() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => buildContextMenu().catch(error => {
    console.warn('PromptPocket context menu rebuild failed:', error);
  }), 300);
}

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await buildContextMenu();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.folders || changes.aiTargets || changes.selectionPrompts || changes.aiOnSelectionEnabled))
    debouncedRebuild();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = info.menuItemId;
  if (id === 'rcp_open_panel' || id === 'rcp_open_panel_2' || id === 'rcp_more_folders') {
    if (tab && tab.id) chrome.sidePanel.open({ tabId: tab.id });
    return;
  }
  if (id === 'rcp_refresh') {
    await buildContextMenu().then(
      () => showToast('菜单已刷新'),
      () => showToast('菜单刷新失败', false)
    );
    return;
  }
  if (id === SAVE_SELECTION_ID) {
    const text = info.selectionText || '';
    const openedInPage = await openSaveSelectionInTab(text, tab);
    if (!openedInPage) await openSaveSelectionWindow(text, tab);
    return;
  }
  if (id === 'ai_open_panel' || id === 'ai_open_panel_empty_prompts' || id === 'ai_open_panel_empty_targets') {
    if (tab && tab.id) chrome.sidePanel.open({ tabId: tab.id });
    return;
  }
  if (id.startsWith('ai_target__')) {
    const parts = id.split('__');
    const promptId = parts[1];
    const targetId = parts[2];
    if (promptId && targetId) {
      await handleAiOnSelectionClick(promptId, targetId, info.selectionText || '');
    }
    return;
  }
  if (id.startsWith('more_')) {
    if (tab && tab.id) chrome.sidePanel.open({ tabId: tab.id });
    return;
  }
  const promptMatch = id.startsWith(PINNED_PROMPT_PREFIX)
    ? id.slice(PINNED_PROMPT_PREFIX.length)
    : (id.startsWith(PROMPT_PREFIX) && id.slice(PROMPT_PREFIX.length));
  if (promptMatch) {
    const folders = await getFolders();
    const found = findPromptById(folders, promptMatch);
    if (found) {
      await deliverPrompt(found.prompt.text, tab, info.frameId);
    }
  }
});

const folderMessageHandler = PromptPocketFolderMessageContract.createFolderMessageHandler({
  folderStore,
  commitFolders,
  addFolder,
  savePromptDraft: savePromptDraftToFolder,
  onFoldersChanged: debouncedRebuild
});

const promptEnhancementHandler = PromptPocketEnhancement.createMessageHandler({ chrome });
chrome.runtime.onConnect.addListener(promptEnhancementHandler.handleConnect);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (promptEnhancementHandler(msg, sender, sendResponse)) return true;
  if (folderMessageHandler(msg, sender, sendResponse)) return true;
  if (msg.action === 'getSidePanelState' && sender.tab) {
    getSidePanelState(sender.tab.windowId)
      .then(sendResponse)
      .catch(() => sendResponse({ open: false }));
    return true;
  }
  if (msg.action === 'createPromptBackup' || msg.action === 'deletePromptBackup') {
    if (sender?.url !== chrome.runtime.getURL('src/sidepanel/sidepanel.html')) return false;
    updateStoredBackups(msg).then(sendResponse, error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (msg.action === 'getSaveSelectionDraft') {
    if (!isSaveSelectionPage(sender)) return false;
    readSaveDrafts().then(saved => {
      const draft = getSaveDraft(saved, msg.draftId)?.draft;
      sendResponse(draft
        ? { success: true, draft }
        : { success: false, error: '草稿已失效，请重新选择要保存的文本。' });
    }, error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (msg.action === 'discardSaveSelectionDraft') {
    discardSaveDraft(msg.draftId)
      .then(() => sendResponse({ success: true }), error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (msg.action === 'openSaveSelection') {
    const tab = sender && sender.tab || null;
    openSaveSelectionWindow(msg.text || '', tab, msg.geometry)
      .then(success => sendResponse({ success }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
  if (msg.action === 'prepareSaveSelection') {
    const tab = sender && sender.tab || null;
    prepareSaveSelectionDraft(msg.text || '', tab, msg.isolated === true)
      .then(result => sendResponse(result
        ? { success: true, ...result }
        : { success: false, error: '没有可保存的选中文本' }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }
  if (msg.action === 'usePrompt') {
    getActiveTab().then(tab => deliverPrompt(msg.text || '', tab))
      .then(({ pasted, copied }) => sendResponse({ success: pasted || copied }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }
  if (msg.action === 'useSelectionCommand') {
    const tab = sender && sender.tab || null;
    Promise.resolve(tab || getActiveTab()).then(target => deliverPrompt(msg.text || '', target, sender && sender.frameId))
      .then(result => sendResponse({ success: true, ...result }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }
  if (msg.action === 'rebuildMenu') {
    buildContextMenu().then(() => sendResponse({ success: true }))
      .catch(e => sendResponse({ success: false, error: e.message }));
    return true;
  }
  if (msg.action === 'enableAutoPaste') {
    migratedStorage.set({ autoPaste: true }).then(() => sendResponse({ success: true })).catch(e => sendResponse({ success: false, error: formatStorageError(e) }));
    return true;
  }
  if (msg.action === 'disableAutoPaste') {
    migratedStorage.set({ autoPaste: false }).then(() => sendResponse({ success: true })).catch(e => sendResponse({ success: false, error: formatStorageError(e) }));
    return true;
  }
  if (msg.action === 'getAutoPaste') {
    migratedStorage.get({ autoPaste: false }).then(o => sendResponse({ autoPaste: o.autoPaste }))
      .catch(e => sendResponse({ autoPaste: false, error: e.message }));
    return true;
  }
});
