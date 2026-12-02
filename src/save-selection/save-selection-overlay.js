/* Host for the embedded save-selection page in each content-script frame. */
const PromptPocketSaveSelectionOverlay = (() => {
  const HOST_ID = 'simplest-prompt-save-modal';
  const MESSAGE_SOURCE = 'promptpocket-save-selection';
  let activeHost = null;
  let activeFrame = null;
  let activeDraftId = null;

  function close() {
    if (!activeHost) return;
    activeHost.remove();
    activeHost = null;
    activeFrame = null;
    activeDraftId = null;
  }

  function cancel() {
    const draftId = activeDraftId;
    close();
    if (draftId) {
      PromptPocketRuntimeRequest(chrome.runtime, { action: 'discardSaveSelectionDraft', draftId }).catch(() => {});
    }
  }

  function onMessage(event) {
    if (!activeFrame) return;
    const data = event.data;
    if (!data || data.source !== MESSAGE_SOURCE) return;
    const frameWindow = activeFrame.contentWindow;
    if (!frameWindow || event.source !== frameWindow) return;
    if (data.action === 'cancel') cancel();
    if (data.action === 'close') close();
  }

  function onKeyDown(event) {
    if (activeHost && event.key === 'Escape') cancel();
  }

  function open(theme, draftId) {
    cancel();

    const safeTheme = theme === 'dark' ? 'dark' : 'light';
    const host = document.createElement('div');
    host.id = HOST_ID;
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      display: block;
      font-family: "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
    }
    .backdrop {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      padding: 14px;
      background: rgba(2, 2, 2, 0.44);
      backdrop-filter: blur(3px);
      animation: backdrop-in 160ms ease-out both;
    }
    .dialog {
      width: min(640px, calc(100vw - 28px));
      height: min(618px, calc(100vh - 28px));
      overflow: hidden;
      border: 1px solid rgba(248, 248, 248, 0.16);
      border-radius: 18px;
      background: ${safeTheme === 'light' ? '#f3f6fa' : '#111315'};
      box-shadow: 0 30px 90px rgba(0, 0, 0, 0.32), 0 8px 28px rgba(0, 0, 0, 0.2);
      animation: dialog-in 190ms cubic-bezier(.2,.85,.25,1) both;
    }
    iframe {
      width: 100%;
      height: 100%;
      display: block;
      border: 0;
      background: transparent;
    }
    @keyframes backdrop-in {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    @keyframes dialog-in {
      from { transform: translateY(10px) scale(0.985); }
      to { transform: translateY(0) scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .backdrop,
      .dialog { animation-duration: 0.01ms; }
    }
  `;

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';
    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', '保存提示词');
    const frame = document.createElement('iframe');
    frame.title = '保存提示词';
    const frameUrl = new URL(chrome.runtime.getURL('src/save-selection/save-selection.html'));
    frameUrl.searchParams.set('theme', safeTheme);
    frameUrl.searchParams.set('embedded', '1');
    frameUrl.searchParams.set('draft', draftId);
    frame.src = frameUrl.href;

    dialog.appendChild(frame);
    backdrop.appendChild(dialog);
    shadow.append(style, backdrop);
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop && activeHost === host) cancel();
    });
    document.documentElement.appendChild(host);
    activeHost = host;
    activeFrame = frame;
    activeDraftId = draftId;
  }

  function ownsTarget(element) {
    return activeHost?.contains(element) ?? false;
  }

  // Register before opening so later page listeners cannot block dismissal.
  window.addEventListener('message', onMessage);
  document.addEventListener('keydown', onKeyDown, true);

  return Object.freeze({ open, close, ownsTarget });
})();
