const assert = require('node:assert/strict');
const promptLibrary = require('../src/shared/prompt-library.js');
const composerPlatform = require('../src/shared/composer-platform.js');

function idFactory(prefix = 'safe') {
  let index = 0;
  return () => `${prefix}_${++index}`;
}

function titles(entries) {
  return entries.map(entry => entry.prompt ? entry.prompt.title : entry.title);
}

{
  const { applySelectionTemplate } = promptLibrary;
  assert.equal(applySelectionTemplate('{{text}} / {{ \tTeXt\n }}', '选区'), '选区 / 选区');
  assert.equal(applySelectionTemplate('固定指令 {{other}}', '选区'), '固定指令 {{other}}');
  assert.equal(applySelectionTemplate('A{{ TEXT }}B', "$$/$&/$`/$'/$1"), 'A$/{{ TEXT }}/A/B/$1B');
  assert.equal(applySelectionTemplate('A{{text}}B', undefined), 'AB');
  assert.equal(applySelectionTemplate(42, '选区'), '42');
}

{
  const backups = [];
  const folders = [{
    id: 'folder_a',
    name: 'Source',
    prompts: [{ id: 'prompt_a', title: 'Prompt', text: 'Text' }]
  }];
  const result = promptLibrary.addPromptBackup(backups, folders, 'manual', {
    idFactory: idFactory('backup'),
    now: () => '2026-06-17T10:00:00.000Z',
    maxBackups: 2
  });

  folders[0].name = 'Changed';
  folders[0].prompts[0].text = 'Changed';

  assert.equal(result.backup.id, 'backup_1');
  assert.equal(result.backup.source, 'manual');
  assert.equal(result.backup.folderCount, 1);
  assert.equal(result.backup.promptCount, 1);
  assert.equal(result.backup.folders[0].name, 'Source');
  assert.equal(result.backup.folders[0].prompts[0].text, 'Text');
  assert.equal(result.backups.length, 1);
}

{
  let backups = [];
  for (let i = 0; i < 4; i += 1) {
    backups = promptLibrary.addPromptBackup(backups, [{
      id: `folder_${i}`,
      name: `Folder ${i}`,
      prompts: []
    }], 'auto', {
      idFactory: idFactory(`b${i}`),
      now: () => `2026-06-17T10:00:0${i}.000Z`,
      maxBackups: 3
    }).backups;
  }

  assert.equal(backups.length, 3);
  assert.deepEqual(backups.map(backup => backup.folders[0].id), ['folder_3', 'folder_2', 'folder_1']);
}

{
  const backups = promptLibrary.normalizePromptBackups([
    null,
    { id: 'bad', source: 'x', createdAt: 'bad', folders: 'nope' },
    {
      id: 'backup_a',
      source: 'cleanup',
      createdAt: '2026-06-17T10:00:00.000Z',
      folders: [{ id: 'folder_a', name: 'A', prompts: [{ id: 'p', text: 'x' }] }]
    }
  ]);

  assert.equal(backups.length, 1);
  assert.equal(backups[0].folderCount, 1);
  assert.equal(backups[0].promptCount, 1);
  assert.deepEqual(promptLibrary.deletePromptBackup(backups, 'backup_a'), []);
}

{
  const current = [
    {
      id: 'folder_a',
      name: '淘宝',
      prompts: [
        { id: 'prompt_a', title: '同名提示词', text: '同样内容' }
      ]
    }
  ];
  const imported = [
    {
      id: 'other_folder_id',
      name: '淘宝',
      prompts: [
        { id: 'prompt_a', title: '同名提示词', text: '同样内容' },
        { id: 'prompt_a', title: '新提示词', text: '新内容' }
      ]
    },
    {
      id: 'folder_b',
      name: '主图生成',
      prompts: [
        { id: 'prompt_b', title: '主图', text: '生成主图' }
      ]
    }
  ];

  const result = promptLibrary.mergeImportedFolders(current, imported, idFactory('merged'));
  assert.equal(result.addedFolders, 1);
  assert.equal(result.addedPrompts, 2);
  assert.equal(result.skippedPrompts, 1);
  assert.deepEqual(result.folders.map(folder => folder.name), ['淘宝', '主图生成']);
  assert.deepEqual(result.folders[0].prompts.map(prompt => prompt.id), ['prompt_a', 'merged_1']);
}

{
  const report = promptLibrary.getCleanupReport([
    {
      id: 'folder_a',
      name: '淘宝',
      prompts: [
        { id: 'p1', title: '空', text: '   ' },
        { id: 'p2', title: '重复 1', text: 'Hello   World' },
        { id: 'p3', title: '重复 2', text: 'hello world' }
      ]
    }
  ]);

  assert.equal(report.all.length, 3);
  assert.equal(report.empty.length, 1);
  assert.equal(report.duplicateGroups.length, 1);
  assert.equal(report.duplicateExtras, 1);
}

{
  const folders = [
    {
      id: 'f1',
      name: '淘宝主图',
      prompts: [
        { id: 'p1', title: '优化标题', text: '生成电商主图', pinned: true },
        { id: 'p2', title: '普通文案', text: '写详情页', pinned: false }
      ]
    },
    {
      id: 'f2',
      name: '视频',
      prompts: [
        { id: 'p3', title: '视频脚本', text: '生成主图视频脚本', pinned: true }
      ]
    }
  ];

  assert.deepEqual(
    titles(promptLibrary.getPromptSearchResults({ folders, folderFilterId: 'all', tokens: promptLibrary.getSearchTokens('生成 主图'), pinnedOnly: false })),
    ['优化标题', '视频脚本']
  );
  assert.deepEqual(
    titles(promptLibrary.getPromptSearchResults({ folders, folderFilterId: 'f1', tokens: promptLibrary.getSearchTokens('生成 主图'), pinnedOnly: false })),
    ['优化标题']
  );
  assert.deepEqual(
    titles(promptLibrary.getPromptSearchResults({ folders, folderFilterId: 'all', tokens: [], pinnedOnly: true })),
    ['优化标题', '视频脚本']
  );
}

{
  const prompts = [
    { id: 'new', title: '新加普通', text: '1', timestamp: '2026-06-02T08:00:00.000Z' },
    { id: 'old_pin', title: '旧置顶', text: '2', pinned: true, pinnedAt: '2026-06-01T08:00:00.000Z' },
    { id: 'old', title: '旧普通', text: '3', timestamp: '2026-06-01T07:00:00.000Z' },
    { id: 'new_pin', title: '新置顶', text: '4', pinned: true, pinnedAt: '2026-06-02T08:00:00.000Z' }
  ];
  assert.deepEqual(
    promptLibrary.getPromptDisplayItems(prompts).map(prompt => prompt.title),
    ['新置顶', '旧置顶', '新加普通', '旧普通']
  );
  assert.equal(promptLibrary.getPromptInsertIndex([{ pinned: true }, { pinned: true }, { pinned: false }]), 2);
  assert.equal(promptLibrary.getPromptInsertIndex([{ pinned: false }, { pinned: true }]), 0);

  const reordered = promptLibrary.applyPromptDisplayOrder(
    prompts,
    [prompts[1], prompts[3], prompts[0], prompts[2]],
    Date.parse('2026-06-03T00:00:00.000Z')
  );
  assert.deepEqual(reordered.map(prompt => prompt.title), ['旧置顶', '新置顶', '新加普通', '旧普通']);
  assert.deepEqual(
    promptLibrary.getPromptDisplayItems(reordered).map(prompt => prompt.title),
    ['旧置顶', '新置顶', '新加普通', '旧普通']
  );
}

{
  const folders = [
    { id: 'first', prompts: [
      { id: 'newer', pinned: true, pinnedAt: '2026-06-02T00:00:00.000Z' },
      { id: 'invalid', pinned: true, pinnedAt: 'invalid', timestamp: '2026-06-03T00:00:00.000Z' },
      { id: 'normal', pinned: false },
      null
    ] },
    { id: 'second', prompts: [
      { id: 'tied', pinned: true, timestamp: '2026-06-02T00:00:00.000Z' },
      { id: 'legacy', pinned: true, timestamp: '2026-06-01T00:00:00.000Z' }
    ] }
  ];
  assert.deepEqual(
    promptLibrary.getPinnedPromptEntries(folders).map(({ folder, prompt }) => [folder.id, prompt.id]),
    [['first', 'newer'], ['second', 'tied'], ['second', 'legacy'], ['first', 'invalid']]
  );
}

{
  const folders = [
    {
      id: 'f1',
      name: 'A',
      prompts: [
        { id: 'a1', title: '旧快捷', text: '1', quickAt: '2026-01-01T00:00:00.000Z' },
        { id: 'a2', title: '新快捷', text: '2', quickAt: '2026-02-01T00:00:00.000Z' }
      ]
    },
    {
      id: 'f2',
      name: 'B',
      prompts: [
        { id: 'b1', title: '置顶', text: '3', pinned: true, pinnedAt: '2026-03-01T00:00:00.000Z' },
        { id: 'b2', title: '普通', text: '4' }
      ]
    }
  ];

  assert.deepEqual(
    promptLibrary.getQuickPromptItems(folders, 'all', '').map(item => item.title),
    ['置顶', '新快捷', '旧快捷', '普通']
  );
  for (const scope of [undefined, 'legacy', '__proto__']) {
    assert.deepEqual(
      promptLibrary.getQuickPromptItems(folders, scope, 'f1').map(item => item.title),
      ['置顶', '新快捷', '旧快捷', '普通']
    );
  }
  assert.deepEqual(
    promptLibrary.getQuickPromptItems(folders, 'pinned', '').map(item => item.title),
    ['置顶']
  );
  assert.deepEqual(
    promptLibrary.getQuickPromptItems(folders, 'folder', 'f2').map(item => item.title),
    ['置顶', '普通']
  );
  assert.deepEqual(
    promptLibrary.getQuickPromptItems(folders, 'folder', 'deleted-folder').map(item => item.title),
    ['旧快捷', '新快捷']
  );

  const folderWithNewNormalFirst = [{
    id: 'f3',
    name: 'C',
    prompts: [
      { id: 'c1', title: '刚添加的普通提示词', text: '5', quickAt: '2026-04-01T00:00:00.000Z' },
      { id: 'c2', title: '原有置顶提示词', text: '6', pinned: true, pinnedAt: '2026-03-01T00:00:00.000Z' },
      { id: 'c3', title: '原有普通提示词', text: '7' }
    ]
  }];
  assert.deepEqual(
    promptLibrary.getQuickPromptItems(folderWithNewNormalFirst, 'folder', 'f3').map(item => item.title),
    ['原有置顶提示词', '刚添加的普通提示词', '原有普通提示词']
  );
}

{
  assert.equal(composerPlatform.getPlatformFromHostname('chatgpt.com'), 'chatgpt');
  assert.equal(composerPlatform.getPlatformFromHostname('chat.openai.com'), 'chatgpt');
  assert.equal(composerPlatform.getPlatformFromHostname('gemini.google.com'), 'gemini');
  assert.equal(composerPlatform.getPlatformFromHostname('example.com'), '');
  assert.equal(composerPlatform.isChatGptConversationContext({ hostname: 'chatgpt.com', pathname: '/', hasPlanText: false }), true);
  assert.equal(composerPlatform.isChatGptConversationContext({ hostname: 'chatgpt.com', pathname: '/c/abc', hasPlanText: false }), true);
  assert.equal(composerPlatform.isChatGptConversationContext({ hostname: 'chatgpt.com', pathname: '/g/g-abc/c/def', hasPlanText: false }), true);
  assert.equal(composerPlatform.isChatGptConversationContext({ hostname: 'chatgpt.com', pathname: '/pricing', hasPlanText: false }), false);
  assert.equal(composerPlatform.isChatGptConversationContext({ hostname: 'chatgpt.com', pathname: '/', hasPlanText: true }), false);
}

{
  const position = composerPlatform.computeQuickLauncherPosition({
    composerRect: { left: 88, right: 812, top: 620, bottom: 690, width: 724, height: 70 },
    buttonRect: { width: 92, height: 42 },
    viewport: { width: 1040, height: 820 },
    actionCenterY: 662
  });
  assert.equal(position.left, 828);
  assert.equal(position.top, 641);

  const fallback = composerPlatform.computeQuickLauncherPosition({
    composerRect: { left: 40, right: 960, top: 500, bottom: 650, width: 920, height: 150 },
    buttonRect: { width: 92, height: 42 },
    viewport: { width: 1000, height: 700 }
  });
  assert.equal(fallback.left, 854);
  assert.equal(fallback.top, 593);
}

console.log('logic tests passed');
