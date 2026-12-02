/* PromptPocket side panel shared runtime helpers. */

let sidepanelTheme = 'light';

function sendFolderMessage(message) {
  return PromptPocketRuntimeRequest(chrome.runtime, message);
}

function formatStorageError(error) {
  const message = error && (error.message || String(error)) || '未知错误';
  const quotaHint = /quota|exceed|storage/i.test(message)
    ? '\n\n可能是本地存储空间不足。建议先导出备份，再使用“清理数据”删除空内容或重复提示词。'
    : '';
  return message + quotaHint;
}

function notifyStorageError(title, error) {
  alert(title + '：\n' + formatStorageError(error));
}

function applyTheme(theme) {
  sidepanelTheme = theme === 'dark' ? 'dark' : 'light';
  document.body.classList.toggle('theme-light', sidepanelTheme === 'light');
  const button = document.getElementById('themeToggle');
  if (button) {
    const nextLabel = sidepanelTheme === 'light' ? '切换为黑色主题' : '切换为白色主题';
    button.setAttribute('aria-label', nextLabel);
    button.title = nextLabel;
  }
}

async function loadTheme() {
  const { sidepanelTheme: savedTheme } = await chrome.storage.local.get({ sidepanelTheme: 'light' });
  applyTheme(savedTheme);
}

async function toggleTheme() {
  const nextTheme = sidepanelTheme === 'light' ? 'dark' : 'light';
  applyTheme(nextTheme);
  await chrome.storage.local.set({ sidepanelTheme: nextTheme });
}

async function loadAutoPasteState() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: 'getAutoPaste' }, (r) => {
      resolve(r && r.autoPaste);
    });
  });
}

function renderVersion() {
  const versionEl = document.getElementById('appVersion');
  if (!versionEl) return;
  const manifest = chrome.runtime.getManifest();
  const version = manifest.version_name || manifest.version || 'unknown';
  versionEl.textContent = '(' + version + ')';
}
