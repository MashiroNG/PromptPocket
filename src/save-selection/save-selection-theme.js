(() => {
  function applyTheme(theme) {
    document.documentElement.classList.toggle('theme-light', theme !== 'dark');
  }

  applyTheme(new URLSearchParams(location.search).get('theme'));
  let receivedChange = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.sidepanelTheme) {
      receivedChange = true;
      applyTheme(changes.sidepanelTheme.newValue);
    }
  });
  chrome.storage.local.get({ sidepanelTheme: 'light' })
    .then(({ sidepanelTheme }) => {
      if (!receivedChange) applyTheme(sidepanelTheme);
    })
    .catch(() => {});
})();
