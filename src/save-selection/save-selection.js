let currentDraft = null;
let folders = [];
const pageParams = new URLSearchParams(location.search);
const draftIdFromUrl = pageParams.get('draft');
const isEmbeddedSavePage = pageParams.get('embedded') === '1' && window.parent !== window;
const saveButton = document.getElementById('saveBtn');
const newFolderButton = document.getElementById('newFolderBtn');
let closing = false;

async function closeSavePage(action) {
  if (closing) return;
  closing = true;
  saveButton.disabled = true;
  const draftId = currentDraft?.id || draftIdFromUrl;
  if (action === 'cancel' && draftId && (!isEmbeddedSavePage || draftIdFromUrl === null)) {
    await sendFolderMessage({ action: 'discardSaveSelectionDraft', draftId }).catch(() => {});
  }
  if (isEmbeddedSavePage) {
    window.parent.postMessage({
      source: 'promptpocket-save-selection',
      action: draftIdFromUrl === null ? 'close' : action
    }, '*');
    return;
  }
  window.close();
}

function cancelSavePage() {
  closeSavePage('cancel');
}

function sendFolderMessage(message, defaultError) {
  return PromptPocketRuntimeRequest(chrome.runtime, message, defaultError);
}

function updateCharacterCounts() {
  const title = document.getElementById('promptTitle').value;
  const text = document.getElementById('promptText').value;
  document.getElementById('titleCount').textContent = `${Array.from(title).length} 字`;
  document.getElementById('textCount').textContent = `${Array.from(text).length} 字`;
}

function showError(message) {
  const el = document.getElementById('errorText');
  el.textContent = message;
  el.style.display = message ? 'block' : 'none';
}

function formatStorageError(error) {
  const message = error && (error.message || String(error)) || '未知错误';
  const quotaHint = /quota|exceed|storage/i.test(message)
    ? ' 可能是本地存储空间不足，请先导出备份并清理重复或空内容。'
    : '';
  return message + quotaHint;
}

async function loadDraft() {
  const request = { action: 'getSaveSelectionDraft' };
  if (draftIdFromUrl !== null) request.draftId = draftIdFromUrl;
  const draftRequest = sendFolderMessage(request, '读取选中内容失败。').then(({ draft }) => {
    currentDraft = draft;
  });
  const [, folderState] = await Promise.all([
    draftRequest,
    sendFolderMessage({ action: 'getFolders' })
  ]);
  if (closing) return;
  folders = Array.isArray(folderState.folders) ? folderState.folders : [];
  renderFolderOptions();
  document.getElementById('promptTitle').value = currentDraft.title || '';
  document.getElementById('promptText').value = currentDraft.text || '';
  document.getElementById('promptPinned').checked = !!currentDraft.pinned;
  updateCharacterCounts();
  document.getElementById('promptTitle').focus();
  newFolderButton.disabled = false;
  saveButton.disabled = false;
}

function renderFolderOptions(folderId = currentDraft.folderId) {
  const select = document.getElementById('folderSelect');
  select.innerHTML = '';

  for (const folder of folders) {
    const option = document.createElement('option');
    option.value = folder.id || '';
    option.textContent = folder.name || '未命名文件夹';
    select.appendChild(option);
  }

  const fallback = PromptPocketPromptLibrary.findInbox(folders) || folders[0];
  select.value = folders.some(folder => folder.id === folderId) ? folderId : fallback?.id || '';
}

function openNewFolderRow() {
  showError('');
  document.getElementById('newFolderRow').classList.add('open');
  document.getElementById('newFolderName').value = '';
  document.getElementById('newFolderName').focus();
}

function closeNewFolderRow() {
  document.getElementById('newFolderRow').classList.remove('open');
  document.getElementById('newFolderName').value = '';
}

async function addFolder() {
  const name = document.getElementById('newFolderName').value.trim();
  if (!name) {
    showError('请输入文件夹名称。');
    return;
  }

  try {
    const response = await sendFolderMessage({ action: 'addFolder', name });
    folders = Array.isArray(response.folders) ? response.folders : folders;
    currentDraft.folderId = response.folder && response.folder.id || '';
  } catch (error) {
    showError('新建文件夹失败：' + formatStorageError(error));
    return;
  }
  renderFolderOptions();
  closeNewFolderRow();
  showError('');
}

async function saveDraft() {
  if (!currentDraft || saveButton.disabled) return;
  const title = document.getElementById('promptTitle').value.trim();
  const text = document.getElementById('promptText').value.trim();
  const pinned = document.getElementById('promptPinned').checked;
  const folderId = document.getElementById('folderSelect').value;

  if (!text) {
    showError('提示词内容不能为空。');
    return;
  }

  const draft = {
    ...currentDraft,
    title,
    text,
    pinned,
    folderId
  };

  saveButton.disabled = true;
  showError('');
  try {
    await sendFolderMessage({ action: 'savePromptDraft', draft }, '保存失败。');
    closeSavePage('close');
  } catch (error) {
    if (closing) return;
    showError(error.message || '保存失败。');
    try {
      const latest = await sendFolderMessage({ action: 'getFolders' });
      if (closing) return;
      folders = latest.folders;
      renderFolderOptions(document.getElementById('folderSelect').value);
    } catch (refreshError) {
      // Keep the save error and the user's edits if refreshing also fails.
    }
    saveButton.disabled = false;
  }
}

saveButton.disabled = true;
newFolderButton.disabled = true;
saveButton.addEventListener('click', saveDraft);
document.getElementById('cancelBtn').addEventListener('click', cancelSavePage);
document.getElementById('closeBtn').addEventListener('click', cancelSavePage);
document.getElementById('promptTitle').addEventListener('input', updateCharacterCounts);
document.getElementById('promptText').addEventListener('input', updateCharacterCounts);
newFolderButton.addEventListener('click', openNewFolderRow);
document.getElementById('confirmFolderBtn').addEventListener('click', () => {
  addFolder().catch((error) => showError(error.message || '新建文件夹失败。'));
});
document.getElementById('cancelFolderBtn').addEventListener('click', closeNewFolderRow);
document.getElementById('newFolderName').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    addFolder().catch((error) => showError(error.message || '新建文件夹失败。'));
  }
});
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') saveDraft();
  if (event.key === 'Escape') cancelSavePage();
});

loadDraft().catch((error) => showError(error.message || '读取选中内容失败。'));
