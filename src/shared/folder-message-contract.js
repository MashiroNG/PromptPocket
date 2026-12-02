(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PromptPocketFolderMessageContract = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  const FOLDER_ACTIONS = new Set([
    'getFolders',
    'commitFolders',
    'addFolder',
    'savePromptDraft'
  ]);

  function createFolderMessageHandler({
    folderStore,
    commitFolders = ({ folders, expectedRevision }) => folderStore.commitSnapshot(folders, expectedRevision),
    addFolder,
    savePromptDraft,
    onFoldersChanged
  }) {
    const notifyFoldersChanged = typeof onFoldersChanged === 'function'
      ? onFoldersChanged
      : () => {};

    return function handleFolderMessage(message, sender, sendResponse) {
      if (!message || !FOLDER_ACTIONS.has(message.action)) return false;

      (async () => {
        if (message.action === 'getFolders') {
          const state = await folderStore.read();
          return {
            success: true,
            folders: state.folders,
            revision: state.revision
          };
        }

        if (message.action === 'commitFolders') {
          const result = await commitFolders(message);
          if (!result.conflict) notifyFoldersChanged();
          return { success: true, ...result };
        }

        if (message.action === 'addFolder') {
          const result = await addFolder(message.name);
          notifyFoldersChanged();
          return { success: true, ...result };
        }

        await savePromptDraft(message.draft, sender);
        return { success: true };
      })().then(
        sendResponse,
        (error) => sendResponse({
          success: false,
          error: error && error.message || String(error)
        })
      );

      return true;
    };
  }

  return {
    createFolderMessageHandler
  };
});
