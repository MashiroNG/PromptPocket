(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PromptPocketStorageMigrations = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  const CURRENT_STORAGE_SCHEMA_VERSION = 1;
  const STORAGE_SCHEMA_VERSION_KEY = 'storageSchemaVersion';

  function normalizeRevision(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }

  function normalizeSchemaVersion(value) {
    if (value === undefined) return 0;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Invalid storage schema version: ${String(value)}`);
    }
    return value;
  }

  function isObjectRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function validateSanitizedFolders(folders, sanitizedFolders, isSafeId) {
    if (!Array.isArray(sanitizedFolders) || sanitizedFolders.length !== folders.length) {
      throw new Error('Sanitized folders length does not match source folders length');
    }

    const folderIds = new Set();
    const promptIds = new Set();
    sanitizedFolders.forEach((folder, folderIndex) => {
      if (!isObjectRecord(folder)) {
        throw new Error(`Sanitized folder at index ${folderIndex} must be an object`);
      }
      if (!isSafeId(folder.id)) {
        throw new Error(`Sanitized folder at index ${folderIndex} has an invalid ID`);
      }
      if (folderIds.has(folder.id)) {
        throw new Error(`Sanitized folder at index ${folderIndex} has a duplicate ID`);
      }
      folderIds.add(folder.id);

      if (!Array.isArray(folder.prompts)) {
        throw new Error(`Sanitized folder at index ${folderIndex} must have a prompts array`);
      }
      const sourceFolder = folders[folderIndex];
      const sourcePromptCount = isObjectRecord(sourceFolder) && Array.isArray(sourceFolder.prompts)
        ? sourceFolder.prompts.length
        : 0;
      if (folder.prompts.length !== sourcePromptCount) {
        throw new Error('Sanitized prompts length does not match source prompts length');
      }

      folder.prompts.forEach((prompt, promptIndex) => {
        if (!isObjectRecord(prompt)) {
          throw new Error(
            `Sanitized prompt at folder ${folderIndex} index ${promptIndex} must be an object`
          );
        }
        if (!isSafeId(prompt.id)) {
          throw new Error(
            `Sanitized prompt at folder ${folderIndex} index ${promptIndex} has an invalid ID`
          );
        }
        if (promptIds.has(prompt.id)) {
          throw new Error(
            `Sanitized prompt at folder ${folderIndex} index ${promptIndex} has a duplicate ID`
          );
        }
        promptIds.add(prompt.id);
      });
    });
  }

  function applySanitizedIds(folders, sanitizedFolders) {
    return folders.map((folder, folderIndex) => {
      const sanitizedFolder = sanitizedFolders[folderIndex];
      if (!isObjectRecord(folder)) return sanitizedFolder;

      const nextFolder = { ...folder, id: sanitizedFolder.id };
      if (Array.isArray(folder.prompts)) {
        nextFolder.prompts = folder.prompts.map((prompt, promptIndex) => ({
          ...(isObjectRecord(prompt) ? prompt : sanitizedFolder.prompts[promptIndex]),
          id: sanitizedFolder.prompts[promptIndex].id
        }));
      }
      return nextFolder;
    });
  }

  function haveFoldersChanged(sourceFolders, folders, sanitizedFolders) {
    if (!Array.isArray(sourceFolders)) return true;
    return folders.some((folder, folderIndex) => {
      const sanitizedFolder = sanitizedFolders[folderIndex];
      if (!isObjectRecord(folder) || folder.id !== sanitizedFolder.id) return true;
      if (!Array.isArray(folder.prompts)) return false;
      return folder.prompts.some((prompt, promptIndex) => (
        !isObjectRecord(prompt) ||
        prompt.id !== sanitizedFolder.prompts[promptIndex].id
      ));
    });
  }

  function remapFolderReferences(snapshot, folders, migratedFolders, changes) {
    function remap(id) {
      if (typeof id !== 'string' || !id) return id;
      const index = folders.findIndex(folder => folder?.id === id);
      return index < 0 ? id : migratedFolders[index].id;
    }

    const scopeFolderId = remap(snapshot.quickPromptScopeFolderId);
    if (scopeFolderId !== snapshot.quickPromptScopeFolderId) changes.quickPromptScopeFolderId = scopeFolderId;
    const draft = snapshot.pendingPromptSave;
    if (draft) {
      const folderId = remap(draft.folderId);
      if (folderId !== draft.folderId) changes.pendingPromptSave = { ...draft, folderId };
    }
  }

  function createVersionZeroMigration(sanitizeFolders, isSafeId) {
    return function migrateVersionZero(snapshot) {
      const folders = Array.isArray(snapshot.folders) ? snapshot.folders : [];
      const normalized = sanitizeFolders(folders);
      validateSanitizedFolders(folders, normalized.folders, isSafeId);
      const migratedFolders = applySanitizedIds(folders, normalized.folders);
      const foldersChanged = haveFoldersChanged(
        snapshot.folders,
        folders,
        normalized.folders
      );
      const revision = normalizeRevision(snapshot.foldersRevision);
      const revisionChanged = revision !== snapshot.foldersRevision;
      const changes = {};

      if (foldersChanged) {
        changes.folders = migratedFolders;
        changes.foldersRevision = revision + 1;
        remapFolderReferences(snapshot, folders, migratedFolders, changes);
      } else if (revisionChanged) {
        changes.foldersRevision = revision;
      }
      return changes;
    };
  }

  function getMigrationSteps(migrations, sanitizeFolders, isSafeId) {
    return migrations === undefined
      ? { 0: createVersionZeroMigration(sanitizeFolders, isSafeId) }
      : migrations;
  }

  function getMigrationStart(snapshot, currentVersion) {
    const stored = isObjectRecord(snapshot) ? snapshot : {};
    const storedVersion = normalizeSchemaVersion(stored[STORAGE_SCHEMA_VERSION_KEY]);
    const saved = {
      folders: [],
      foldersRevision: 0,
      ...stored,
      [STORAGE_SCHEMA_VERSION_KEY]: storedVersion
    };

    if (storedVersion > currentVersion) {
      throw new Error(
        `Storage schema version ${storedVersion} is newer than supported version ${currentVersion}`
      );
    }

    return { storedVersion, saved };
  }

  function requireMigration(steps, version) {
    const migration = steps[version];
    if (typeof migration !== 'function') {
      throw new Error(`Missing storage migration from version ${version} to ${version + 1}`);
    }
    return migration;
  }

  function applyMigrationStep(state, version, stepChanges) {
    state.changes = {
      ...state.changes,
      ...stepChanges,
      [STORAGE_SCHEMA_VERSION_KEY]: version + 1
    };
    state.snapshot = { ...state.snapshot, ...state.changes };
  }

  function migrateStorageSnapshot({
    snapshot,
    sanitizeFolders,
    isSafeId,
    currentVersion = CURRENT_STORAGE_SCHEMA_VERSION,
    migrations
  }) {
    const { storedVersion, saved } = getMigrationStart(snapshot, currentVersion);
    if (storedVersion === currentVersion) {
      return {
        snapshot: saved,
        changes: {},
        migrated: false,
        storageSchemaVersion: currentVersion
      };
    }

    const migrationSteps = getMigrationSteps(migrations, sanitizeFolders, isSafeId);
    const state = { snapshot: saved, changes: {} };
    for (let version = storedVersion; version < currentVersion; version += 1) {
      const migrate = requireMigration(migrationSteps, version);
      applyMigrationStep(state, version, migrate(state.snapshot));
    }

    return {
      ...state,
      migrated: Object.keys(state.changes).length > 0,
      storageSchemaVersion: currentVersion
    };
  }

  function normalizeImportedData({
    data,
    sanitizeFolders,
    isSafeId,
    currentVersion = CURRENT_STORAGE_SCHEMA_VERSION,
    migrations
  }) {
    if (!Array.isArray(data) && !isObjectRecord(data)) {
      throw new Error('Invalid import format: expected a folders array or PromptPocket backup object');
    }

    const sourceSnapshot = Array.isArray(data) ? { folders: data } : data;
    const migrated = migrateStorageSnapshot({
      snapshot: sourceSnapshot,
      sanitizeFolders,
      isSafeId,
      currentVersion,
      migrations
    });
    const folders = Array.isArray(migrated.snapshot.folders)
      ? migrated.snapshot.folders
      : [];
    const normalized = sanitizeFolders(folders);
    validateSanitizedFolders(folders, normalized.folders, isSafeId);
    const snapshot = {
      ...migrated.snapshot,
      folders: normalized.folders,
      [STORAGE_SCHEMA_VERSION_KEY]: currentVersion
    };

    return {
      folders: normalized.folders,
      snapshot,
      migrated: migrated.migrated || normalized.changed,
      storageSchemaVersion: currentVersion
    };
  }

  function repairStoredFolders(state, sanitizeFolders, isSafeId, createDefaultFolder) {
    const snapshot = state.snapshot;
    const folders = Array.isArray(snapshot.folders) ? snapshot.folders : [];
    const normalized = sanitizeFolders(folders);

    const revision = normalizeRevision(snapshot.foldersRevision);
    if (folders.length > 0 && !normalized.changed) {
      if (revision !== snapshot.foldersRevision) state.changes.foldersRevision = revision;
      return;
    }
    validateSanitizedFolders(folders, normalized.folders, isSafeId);
    if (!Object.hasOwn(state.changes, 'folders')) state.changes.foldersRevision = revision + 1;
    state.changes.folders = folders.length ? normalized.folders : [createDefaultFolder()];
    remapFolderReferences(snapshot, folders, normalized.folders, state.changes);
  }

  function createStorageMigrator({
    storage,
    sanitizeFolders,
    isSafeId,
    createDefaultFolder,
    currentVersion = CURRENT_STORAGE_SCHEMA_VERSION,
    migrations
  }) {
    let inFlight = null;
    let migrated = false;

    async function migrate() {
      const stored = await storage.getAll();
      const { storedVersion, saved } = getMigrationStart(stored, currentVersion);

      const migrationSteps = getMigrationSteps(migrations, sanitizeFolders, isSafeId);
      const state = { snapshot: saved, changes: {} };
      for (let version = storedVersion; version < currentVersion; version += 1) {
        const migrate = requireMigration(migrationSteps, version);
        applyMigrationStep(state, version, await migrate(state.snapshot));
      }
      if (createDefaultFolder) {
        const repair = { snapshot: state.snapshot, changes: { ...state.changes } };
        repairStoredFolders(repair, sanitizeFolders, isSafeId, createDefaultFolder);
        if (Object.keys(repair.changes).some(key => repair.changes[key] !== state.changes[key])) {
          try {
            await storage.set(repair.changes);
            return;
          } catch (error) {
            // Existing libraries must stay readable so users can export or free storage.
            if (!/quota/i.test(error?.message || String(error))) throw error;
          }
        }
      }
      if (Object.keys(state.changes).length) await storage.set(state.changes);
    }

    function ensureMigrated() {
      if (migrated) return Promise.resolve();
      if (inFlight) return inFlight;

      inFlight = migrate().then(
        () => {
          migrated = true;
          inFlight = null;
        },
        (error) => {
          inFlight = null;
          throw error;
        }
      );
      return inFlight;
    }

    return { ensureMigrated };
  }

  return {
    CURRENT_STORAGE_SCHEMA_VERSION,
    STORAGE_SCHEMA_VERSION_KEY,
    migrateStorageSnapshot,
    normalizeImportedData,
    createStorageMigrator
  };
});
