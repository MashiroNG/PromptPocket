# PromptPocket 架构

PromptPocket 是本地优先的 Chrome MV3 扩展。仓库根目录就是可加载的扩展，使用普通脚本、原生 DOM/CSS 和 Chrome API。`manifest.json` 声明 Chrome 142 起的运行环境、扩展入口和浏览器权限。没有应用服务器、第三方 npm 依赖和编译步骤。

## 运行依赖

```mermaid
flowchart LR
  Manifest --> Worker[后台 service worker]
  Manifest --> Content[网页脚本]
  Manifest --> Panel[侧栏]
  Worker --> Save[保存表单]
  Content --> Overlay[网页保存弹窗]
  Overlay --> Save
  Content --> Selection[选区快照和确认替换]
  Content --> Routing[输入注入协议]
  Content --> Requests[运行时请求]
  Content --> Logic[提示词库规则]
  Content --> Platforms[平台识别与定位]
  Worker --> Routing
  Worker --> Logic
  Worker --> FolderMessages[文件夹消息]
  Worker --> Store[文件夹、备份和草稿写入队列]
  Worker --> Migrations[存储迁移]
  Worker --> Enhancement[增强设置与请求]
  Panel --> PanelRuntime[侧栏存储和消息]
  PanelRuntime --> Requests
  Panel --> Logic
  Panel --> Migrations
  Panel --> EnhancementSettings[增强设置表单]
  EnhancementSettings --> Enhancement
  EnhancementSettings --> Requests
  Save --> Requests
  Save --> SaveTheme[保存页首帧主题]
  Routing --> Platforms
  Enhancement --> Provider[用户配置的模型服务]
```

图中的页面到后台请求走 Chrome 消息。两端共享数据和消息合同。后台用 `importScripts`，网页用 manifest，扩展页面用 HTML 的 `script` 顺序加载。测试从相同代码的 CommonJS 导出或 Chrome API 替身进入。运行脚本的登记位置由实际入口决定。

| 模块 | 职责和调用接口 |
| --- | --- |
| `src/background.js` | Chrome 事件入口。注册菜单、文件夹消息、侧栏事件、选区保存、剪贴板、输入注入和模型请求处理。 |
| `src/content.js` | 注入到允许的网站和框架。管理快捷浮窗、选区工具条和网页编辑器适配器，通过 `open`、`close` 和 `ownsTarget` 调用保存弹窗。 |
| `src/selection-enhancement.js` | 捕获、校验、替换原选区并展示增强预览。按端口生命周期取消请求。 |
| `src/shared/folder-store.js` | `read`、`mutate`、`commitSnapshot`、`runExclusive`。对文件夹快照做版本检查，并让备份与草稿共享后台写入顺序。 |
| `src/shared/folder-message-contract.js` | `getFolders`、`commitFolders`、`addFolder`、`savePromptDraft` 消息及其响应。冲突返回最近的快照和版本，调用方负责重试交互。 |
| `src/shared/storage-migrations.js` | 迁移已存快照和导入格式。后台启动时补齐旧字段和无效 ID，同步更新仍可识别的文件夹引用，并初始化空库。导入保留原有两种格式和未知字段。 |
| `src/shared/prompt-library.js` | 文件夹与提示词规范化、关键词匹配、排序、合并、备份及清理。选区指令的模板规则供后台和网页脚本共用。 |
| `src/shared/composer-platform.js` | 平台主机和会话识别、快捷入口几何计算。运行时由后台和网页脚本加载，DOM 查找和编辑器事件留在网页脚本。 |
| `src/shared/injection-routing.js` | 按 URL 选择平台，创建请求 ID、执行限定次数的标签页消息重试，在接收端以请求 ID 去重。 |
| `src/shared/prompt-enhancement.js` | 配置校验、访问权限、密钥管理、模型列表和 SSE 流式请求。设置消息来自侧栏，增强端口来自受支持网页。 |
| `src/sidepanel/` | `sidepanel.js` 持有编辑快照、快捷范围和选中文本设置。`sidepanel-runtime.js` 提供 Chrome 请求与主题操作，冲突规则由 `sidepanel-save-logic.js` 提供。 |
| `src/save-selection/save-selection-overlay.js` | 每个网页 frame 独立持有嵌入弹窗与 iframe。处理 Esc、遮罩和来自当前 iframe 的关闭消息。 |
| `src/save-selection/save-selection.js` | iframe 与独立窗口共用表单。按打开时的 ID 读取草稿，在页面持有编辑内容，再通过后台写入文件夹。 |
| `src/shared/runtime-request.js` | `sendRuntimeRequest(runtime, message, defaultError)` 统一解释 `success` 响应和 Chrome 传输错误。侧栏、网页脚本与保存表单共用。 |

## 状态和数据合同

| 状态 | 写入方与持久位置 | 读取与协调 |
| --- | --- | --- |
| `folders`、`foldersRevision`、`storageSchemaVersion` | 后台文件夹队列和迁移模块，`chrome.storage.local` | 侧栏持编辑快照，按版本提交；网页快捷列表订阅变化；保存页通过消息读文件夹。 |
| `promptBackups` | 后台，与文件夹共用写入队列，`chrome.storage.local` | 侧栏读取和显示。导入、清理与恢复把改动前快照和新文件夹状态一起写入，保留最近生成的 20 份备份。普通导出和自动下载用数组，备份中心可导出带版本的对象。 |
| `saveSelectionDrafts`、`pendingPromptSave` | 后台，`chrome.storage.local` | 新弹窗通过 ID 读取草稿。旧网页脚本仍可使用 `pendingPromptSave`。成功保存时同批写入提示词并标记草稿已提交。 |
| `autoPaste` | 后台，`chrome.storage.local` | 侧栏发送切换消息。后台按来源、目标标签和框架执行粘贴或复制。 |
| `quickPromptScopeMode`、`quickPromptScopeFolderId` | 侧栏，`chrome.storage.local` | `prompt-library.js` 定义模式和默认值，侧栏和网页快捷列表监听更新。指定文件夹跟随该文件夹的展示顺序。 |
| `aiOnSelectionEnabled`、`aiTargets`、`selectionPrompts` | 侧栏设置，`chrome.storage.local` | 后台生成右键子菜单，网页读指令并提供浮窗。指令模板、模型增强模板是独立功能。 |
| `sidepanelTheme` | 侧栏，`chrome.storage.local` | 保存页先按 URL 设首帧主题，再按存储和变化事件更新。侧栏和保存页各持当前页样式。 |
| `sidePanelOpen:<windowId>` | 后台监听侧栏事件，`chrome.storage.session` | 后台在 session 中无记录时用 `runtime.getContexts` 判断。网页接收本窗口消息，迟到的初始查询不得覆盖事件。 |
| `saveSelectionPopup:<windowId>` | 后台通过 `chrome.storage.session` 记录独立窗口对应的草稿 ID | 窗口关闭后清理未保存草稿。浏览器或网页异常退出的草稿由过期机制清理。 |
| `promptEnhancementConfig`、访问密钥 | 增强模块。公开设置在 `chrome.storage.local`，密钥在扩展 IndexedDB | 设置队列保护读到的配置和密钥的对应关系。密钥按服务 origin 复用，保留旧 session 密钥的惰性迁移。备份与导出不包含密钥。 |
| 编辑器引用、选区、预览、注入请求和菜单队列 | 各网页框架或后台进程的内存 | 页面和后台有独立生命周期。增强取消随端口断开，注入请求在接收端去重。 |

## 运行合同

- `commitFolders` 以 `expectedRevision` 检查快照。冲突返回 `success: true`、`conflict: true` 和最新快照。带 `backupSource` 的请求只在版本一致时生成备份，同一次存储写入提交备份与文件夹。
- `prepareSaveSelection` 为每次打开创建草稿并返回主题和 ID。`showSaveSelection` 请求网页嵌入，网页不可用时使用独立窗口。显式取消只清除当前草稿。草稿和已保存标记在 24 小时后失效，下次准备草稿时清理。iframe 发送关闭或取消信号，宿主校验当前 iframe 的窗口身份。
- `usePrompt` 返回实际投递是否成功，`useSelectionCommand` 保留独立 `pasted`、`copied` 标志。右键和选区操作传入原 frame，标签页消息重试复用同一个请求 ID。
- 后台自动粘贴优先当前聚焦的编辑器。否则按平台标记选出唯一候选，多个候选无法区分时走剪贴板。网页快捷浮窗继续用自己的编辑器定位。
- `getSidePanelState` 和 `sidePanelStateChanged` 传当前窗口的 `open` 值。侧栏打开只影响网页编辑器旁的快捷入口和列表。
- 模型设置请求来自侧栏。增强请求从受支持网页建立 `promptpocket-enhancement` 连接，接收 `delta`、`done` 或 `error`，关闭连接时取消。

## 改动位置

- 提示词展示和查找修改共享规则。右键菜单可截断结果，侧栏管理显示完整结果，空正文的置顶记录仍可管理。全局快捷排序可受 `quickAt` 影响，文件夹快捷排序跟随文件夹展示顺序。
- 文件夹和备份写入走后台队列。侧栏根据 `revision` 处理冲突，保存窗口增量追加。快捷范围引用失效时，侧栏和网页暂用第一个文件夹。保存时目标文件夹被删除，表单保留编辑内容并重新载入可选目录。
- Chrome API 留在各入口或平台适配层。浏览器自动化输入和替换要保留 ChatGPT、Gemini 适配及原生撤销。设计规则可共享，侧栏布局、保存页布局和网页隔离样式分别维护。
- 模型服务错误经增强模块转成用户可见原因。请求受超时、权限和取消状态控制，增强不自动重试。网页输入注入允许有限重试，由接收端防止重复插入。
- 发行版本以归档内的 `manifest.json` 为准，发布脚本将 ZIP、标签和远端目标绑定到同一提交。PowerShell 可用 `PROMPTPOCKET_NODE` 指定 Node。应用从 Chrome 存储和设置界面取配置。
- `tests/run.js` 检查清单和网页引用的本地路径、普通脚本语法、后台静态 `importScripts` 的循环，以及保存页是否对内容脚本匹配的网站开放。它同时是 `npm test`、CI 和发布前归档验证的执行入口。
