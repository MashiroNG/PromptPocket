(function attachPromptPocketComposerPlatform(global) {
  function getPlatformFromHostname(hostname) {
    const host = String(hostname || '').toLowerCase();
    if (/(^|\.)chatgpt\.com$/i.test(host) || /(^|\.)chat\.openai\.com$/i.test(host)) return 'chatgpt';
    if (/(^|\.)gemini\.google\.com$/i.test(host)) return 'gemini';
    return '';
  }

  function isChatGptPlanPath(pathname) {
    return /\/(?:pricing|plans|upgrade|settings\/subscription)(?:\/|$)/i.test(String(pathname || ''));
  }

  function isChatGptConversationContext({ hostname = '', pathname = '/', hasPlanText = false } = {}) {
    if (getPlatformFromHostname(hostname) !== 'chatgpt') return false;
    if (hasPlanText || isChatGptPlanPath(pathname)) return false;
    const path = String(pathname || '/');
    if (/^\/(?:c|g|gpts|project|projects)\//i.test(path)) return true;
    return path === '/' || path === '';
  }

  function isGeminiConversationContext({ hostname = '' } = {}) {
    return getPlatformFromHostname(hostname) === 'gemini';
  }

  function computeQuickLauncherPosition({
    composerRect,
    buttonRect,
    viewport,
    actionCenterY,
    margin = 10,
    gap = 16,
    bottomInset = 15
  } = {}) {
    if (!composerRect || !buttonRect || !viewport) return null;
    const viewportWidth = Number(viewport.width) || 0;
    const viewportHeight = Number(viewport.height) || 0;
    const buttonWidth = Number(buttonRect.width) || 0;
    const buttonHeight = Number(buttonRect.height) || 0;
    const rectRight = Number(composerRect.right) || 0;
    const rectBottom = Number(composerRect.bottom) || 0;
    const hasRightRoom = rectRight + gap + buttonWidth <= viewportWidth - margin;
    const targetLeft = hasRightRoom ? rectRight + gap : rectRight - buttonWidth - 14;
    const y = Number(actionCenterY);
    const targetTop = Number.isFinite(y) ? y - buttonHeight / 2 : rectBottom - buttonHeight - bottomInset;
    return {
      left: Math.max(margin, Math.min(targetLeft, viewportWidth - buttonWidth - margin)),
      top: Math.max(margin, Math.min(targetTop, viewportHeight - buttonHeight - margin))
    };
  }

  const api = {
    getPlatformFromHostname,
    isChatGptPlanPath,
    isChatGptConversationContext,
    isGeminiConversationContext,
    computeQuickLauncherPosition
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.PromptPocketComposerPlatform = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
