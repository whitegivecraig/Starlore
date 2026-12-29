# Starlore 拓展开发者指南

本文档汇整 Starlore 已落地的 P0 / P1 / P2 拓展体系与安全边界，供插件作者、模组打包者与内部功能开发者参考。

## 1. 架构硬约束

- **本地优先与零新依赖**：核心拓展协议均基于纯 TypeScript 与 Web 标准 API 实现，不引入第三方运行时依赖。
- **首屏预算红线**：新拓展能力（尤其是沙盒、适配器、`charx`、`toolHooks`）必须落在懒加载 chunk 或按需导入模块中，不得抬高 `entryGzip`（94 KB）与 `cssGzip`（14 KB）。
- **状态存储隔离**：扩展私有数据、订阅源列表、包台账等不得随意扩充 `PersistedState`，应使用独立 IndexedDB 或 `uiPrefs` / 独立存储键。
- **文件体量棘轮**：遵循 `scripts/arch-guard.mjs` 约束，新模块保持 ≤ 500 行且不突破基线文件行数。

---

## 2. 扩展插件体系（Manifest v2 / Bridge v2 / 独立 KV / 多槽位）

核心模块：
- `src/utils/extensionManifestV2.ts`：Manifest v2 规范、权限表、v1→v2 自动升级、提权 diff 与变量前缀作用域校验。
- `src/utils/extensionKv.ts`：扩展私有 KV 存储。
- `src/utils/sandboxBridge.ts`：`BRIDGE_API_SPEC` 唯一数据源、`starlore-ext/2` 协议信封与受控事件总线。
- `src/components/SandboxFrame.tsx` & `src/components/ExtensionSlot.tsx`：隔离沙盒容器与按需懒加载槽位。
- `src/utils/extensionLinter.ts` / `src/utils/packLinter.ts` / `src/utils/packPrecheck.ts`：静态体检与导入预检。

### 2.1 Manifest v2 与挂载槽位

v2 Manifest 向后兼容 v1 `StarloreExtension`，可通过 `normalizeExtensionManifest(ext)` 自动升级。支持的挂载槽位（`EXTENSION_MOUNT_SLOTS`）：

| 槽位 | 说明 |
| --- | --- |
| `side-panel` | 本场档案侧栏（PC 右侧停靠 / 移动端抽屉） |
| `composer-bar` | 输入栏上方快捷条（无启用扩展时返回 `null`，零 DOM） |
| `message-footer` | AI 回复非流式消息底部 |

### 2.2 权限表（`ExtensionPermissionV2`）

| 权限 | 敏感 | 说明 |
| --- | --- | --- |
| `vars:read` | 否 | 读取当前存档变量快照 |
| `vars:write` | 是 | 写入任意变量（已过滤原型污染键与 `NaN`/`Infinity`） |
| `vars:write:<prefix>` | 是 | 仅允许写入指定前缀的变量（由 `isVarWriteAllowed` / `canWriteVarKey` 校验） |
| `storage:read` | 否 | 读取独立 IndexedDB 私有 KV |
| `storage:write` | 是 | 写入或删除独立 IndexedDB 私有 KV |
| `session:read` | 否 | 读取会话摘要（不含 API Key）；v1 兼容放行 `world:read` 与 `cast:read` |
| `world:read` | 否 | 只读世界状态快照 |
| `cast:read` | 否 | 只读登场角色列表 |
| `room:read` | 否 | 只读公开联机房间状态（不含私密剧情） |
| `directive:send` | 是 | 发送旁白指令（强制 **1 次 / 3 秒** 频控） |
| `ui:toast` | 否 | 展示非阻塞轻提示 |
| `ui:dialog` | 是 | 请求宿主弹出确认/输入对话框（替代被 `allow-scripts` 沙盒禁用的 `prompt()`） |
| `bus:pub` | 是 | 向 `ext:*` 隔离命名空间广播消息 |
| `bus:sub` | 否 | 订阅受控宿主事件或 `ext:*` 扩展事件 |

升级已有 ID 扩展时，`ExtensionsPanel` 通过 `diffExtensionPermissions(prev, next)` 检测新增敏感权限并弹出二次确认，防止静默提权。

### 2.3 Bridge v2 RPC（`window.Starlore`）

消息信封格式：`{ proto: 'starlore-ext/2', id, reqId?, type, payload }`（同时向后兼容 v1 消息）。

- **同步/状态读取**：`getVars()`、`getWorldState()`、`getCast()`、`getRoomInfo()`、`getTheme()`
- **变量写入**：`setVar(key, value)`、`updateVars(patch)`（强制执行 `vars:write:<prefix>` 作用域校验与原型污染过滤）
- **异步 RPC**：`getSessionInfo()`、`storageGet(key)`、`storageSet(key, value)`、`storageDelete(key)`、`toast(message, tone?)`、`dialog(options)`
- **指令与协作**：`sendDirective(text)`（1 次 / 3 秒限流）、`busPublish(event, payload?)`
- **订阅接口**：`onVarsChange(fn)`、`onTurnEnd(fn)`、`onRoomChange(fn)`、`onThemeChange(fn)`、`busSubscribe(event, fn)`，均返回 `unsubscribe()`
- **报错可观测**：沙盒内置 `starlore-error` 通道捕获 `window.error` / `unhandledrejection` 与回调异常，外框折叠展示徽标

### 2.4 扩展私有 KV（`extensionKv`）

- 独立 IndexedDB 数据库 `starlore-ext-kv`（store `kv`），无 IndexedDB 环境（如 Node 单测）自动退回内存 `Map`。
- 按 `extId` + 可选 `sessionId` 双重隔离。
- 单扩展总容量上限 **256 KB**（UTF-8 字节计，超限抛 `ExtensionKvQuotaError`）。
- **绝不写入 `PersistedState`，绝不注入 LLM 上下文**。

### 2.5 轻量状态回传主上下文（`ext_ctx:<模块名>`）

扩展面板里的复杂结构化状态（背包、属性表、地图等）应存于私有 KV `extensionKv`；若希望用户的 0 Token 本地操作在下一轮主对话中自动对 AI 可见，可将精简摘要写入以 `ext_ctx:` 为前缀的会话变量：

```js
window.Starlore.setVar('ext_ctx:行囊', '持有：火折子x2、银两 35 两；状态：轻伤');
```

- **最小权限**：Manifest v2 只需声明 `vars:write:ext_ctx:`（无需放开全局 `vars:write`）。
- **硬预算护栏**：`buildExtContextSection()` 自动收集非空 `ext_ctx:*` 条目并注入场景规则区，最多 6 条、单条上限 120 字、总预算上限 480 字；未写入时 0 开销。
- **防噪音**：`ext_ctx:*` 键不会出现在聊天气泡底部的变量微回执（`VarDiffChips`）中，在「本场档案」侧栏会以 `面板同步 · <模块名>` 展示并支持点击就地编辑或删除。

---

## 3. 核心内部扩展点

### 3.1 `PromptStage` 提示词管线

核心模块：`src/utils/promptStages.ts`、`src/utils/promptBuilder.ts`

- 提示词组装由可编排的 `PromptStage` 阶段函数组成，通过 `runPromptStages(stages, ctx)` 调度执行。
- `DEFAULT_PROMPT_STAGES` 保持现有 `buildPromptMessages()` 的签名、宏求值顺序与输出兼容。
- 适合在不膨胀主文件的前提下插入自定义上下文段或进行单元测试。

### 3.2 `MacroDef` 与 `ReplyDirective` 单一数据源注册表

核心模块：`src/utils/macroRegistry.ts`、`src/utils/macroEngine.ts`、`src/components/chat/turnPipeline.ts`

- `MacroDef`（`name`、`aliases?`、`argSyntax?`、`eval`、`applyUpdate?`）：经 `registerMacro` 注册，统一派生单遍求值正则、流式隐藏正则与内联变量指令；保留 `{{setvar}}{{getvar}}` 单遍顺序语义。
- `ReplyDirective`（`id`、`pattern`、`streamingPrefixRe?`、`parse`、`order?`）：经 `registerReplyDirective` 注册，对于 `<Tag>...</Tag>` 形式自动推导未闭合流式前缀隐藏正则（`deriveStreamingPrefixRe`），1 处注册同时覆盖流式防闪烁隐藏与结算剥离。

### 3.3 `eventBus` 与 `TurnPostHookRegistry`

核心模块：`src/utils/eventBus.ts`、`src/utils/workbenchEvents.ts`、`src/components/chat/turnPipeline.ts`

- `eventBus`：零 DOM 依赖强类型事件总线，支持 `on` / `once` / `emit` / `clear` / `listenerCount`，单监听器抛错自动隔离；支持 `turn:end`、`session:changed`、`message:appended`、`vars:updated`、`world:updated`、`room:directive`、`view:toggle`、`find:request`。
- `installWorkbenchBridge()` 提供与旧 `window CustomEvent` 的幂等双向桥接（防回环）。
- `TurnPostHookRegistry`（`turnPostHookRegistry`）：通过 `id` 唯一覆盖、`priority` 升序稳定排序、`register` 返回注销函数；`settleTurn` 支持透传 `extraHooks` / `registry`，单钩子异常由 `runTurnPostHooks` 隔离。

### 3.4 `VaultAdapter` 与 `MediaProviderAdapter`

- **`VaultAdapter`（`src/utils/vaultAdapter.ts`）**：统一收口 `native`（Tauri 独占）、`directory`（浏览器备份目录）、`opfs`（OPFS 镜像），支持 `registerVaultAdapter` / `getAvailableVaultAdapters`。`src/store/vaultMirror.ts` 按适配器独立维护基线与失败隔离。
- **`modelDialects.ts`（`src/utils/modelDialects.ts`）**：集中维护本地/局域网判定、端口→后端映射与模型族检测，供 `samplingProfile.ts` 与 `thinkingControl.ts` 共用。
- **`MediaProviderAdapter`（`src/utils/mediaProviders.ts`）**：收口音色映射、TTS/生图请求构造、400 字段剥离重试（`findStripField`）与 STT 配置。通过 `registerMediaProviderAdapter` 即可即插即用新增供应商，无需修改 `mediaSpeech.ts` / `mediaImage.ts`。

---

## 4. 生态互通与静态分发

### 4.1 `starlorepack v2` 与独立台账

核心模块：`src/utils/starlorePack.ts`、`src/utils/packLedger.ts`、`src/utils/uiSkins.ts`

- `schemaVersion: 2` 完全向后只读兼容 v1 包。
- `characters` 允许为空，支持纯世界书 / 纯主题 / 纯预设 / 纯扩展包。
- `mediaPool` 自动去重收集角色与世界书级 `bgmUrl` 及 `media://sha256/...` 引用。
- 支持携带 `customTheme`；导入导出双端经 `sanitizeCustomThemeCss` 严格过滤 `@import`、外链 `url()`、`javascript:` 与 `expression()`（仅允许 `#fragment` 与常见位图 `data:image/...;base64,...`）。
- 安装台账通过 `packLedger.ts`（`buildInstalledPackRecord`、`removeInstalledPackEntities`）独立存于 `uiPrefs`（`starlore.packs.ledger.v2`），支持按包卸载而不污染 `PersistedState`。
- 外部格式兼容（P2-1）：支持 SillyTavern V3 导出选项（`specVersion: 'v3'`，`chara_card_v3` / `spec_version: '3.0'`，`regex_scripts` flags 与 `placement` 保留）、Lorebook `case_sensitive` / `match_whole_words` / `group` 互斥组增强，以及懒加载 RisuAI `.charx` 解析器（`detectForeignPackFormat` / `loadCharxAdapter()`，`DecompressionStream('deflate-raw')`，单文件 ≤ 8 MB / 总解压 ≤ 32 MB，拦截路径穿越与 ZIP 解压炸弹，首屏 0 B）。

### 4.2 `Feed v2` 无后端静态订阅源

核心模块：`src/utils/discoverFeed.ts`、`scripts/build-feed.mjs`（P2-2）

- 完全兼容 v1 `items` / `packs` 结构。
- 多源订阅 URL 列表仅存 `uiPrefs` / 独立 `localStorage`，不扩 `PersistedState`。
- 强校验 HTTPS（仅允许 `https://` 或 `http://localhost` / `127.0.0.1`）。
- 下载后强制校验包级 `sha256` 完整性，篡改直接拒装；支持 `minAppVersion` semver 校验与 `dependencies` 缺失提示。
- 严禁静默后台轮询或自动执行远程脚本，全部拉取与安装由用户手动触发。
- `scripts/build-feed.mjs` 可将指定目录的 `.starlorepack.json` 构建为可托管于 GitHub Pages / Cloudflare Pages / Gitee 的静态 Feed v2 JSON。

---

## 5. `ToolHook` 与 Webhook / MCP-lite 安全边界

核心模块：`src/utils/toolHooks.ts`（**首屏 0 B，零副作用空注册表**）

### 5.1 轻量注册表 API

- `ToolHook`：`{ name, description, inputSchema, timeoutMs?, invoke(args, ctx) }`
- `registerToolHook(hook)` / `unregisterToolHook(name)` / `listToolHooks()` / `invokeToolHook(name, args, ctx, options)`
- 返回统一的 `ToolHookResult`（`{ ok: true, data, durationMs }` 或 `{ ok: false, code: 'NOT_FOUND' | 'INVALID_ARGS' | 'TIMEOUT' | 'THROW' | 'DISABLED', error, durationMs }`）。
- 内置超时中止（默认 5000 ms，夹紧在 10–60000 ms）与同步/异步异常隔离。

### 5.2 Webhook / MCP-lite 桥接（`createWebhookBridge`）

必须遵守以下默认安全边界：
1. **默认关闭**：`enabled` 默认为 `false`，未显式启用时返回 `code: 'DISABLED'` 且绝不调用 `fetch`。
2. **传输层限制**：`isAllowedWebhookUrl` 仅允许 `https://` 或 loopback（`localhost` / `127.0.0.1` / `::1`），禁止内嵌 URL 用户名/密码。
3. **禁止默认携带凭证与全量存档**：
   - 不读取主站 API Key；默认剥离 `Authorization`、`Proxy-Authorization`、`X-API-Key`、`Cookie` 请求头（除非用户显式设 `explicitAuthHeaders: true`）。
   - `allowedFields` 默认空数组 `[]`；仅提取显式授权的顶层字段，并递归剔除敏感字段（`apiKey`、`token`、`secret`、`password`、`fullSave`、`persistedState` 等）与原型污染键。
4. 可通过 `bridge.asToolHook()` 无缝注册到 `toolHookRegistry`，继承统一的超时与异常隔离。

---

## 6. 联机游标与离线环境音覆盖

### 6.1 联机事件游标与 `packHint`（`src/utils/roomProtocol.ts`）

- `getRoomEventCursor(event)` / `getLatestEventCursor(events)`：生成稳定事件游标 ID。
- `getEventsAfterCursor(events, cursor)`：增量拉取游标之后的事件（空游标返回全量；string 游标未命中时说明已被上限裁剪，安全退回全量；number 游标按 `at > cursor` 过滤）。
- `RoomSnapshot.packHint?: { id: string; sha256?: string; name?: string }`：仅携带轻量资产包 Hash 引导信息，`normalizePackHint` 会主动丢弃任何非白名单大字段，**不做大包随房上传**，保护免费 KV 12 MB 配额。

### 6.2 离线环境音覆盖（`src/utils/bgmPlayer.ts`）

- 4 种默认远程环境音（`rain` / `fire` / `wind` / `tavern`）已收敛至 `DEFAULT_AMBIENT_SOURCES`，默认行为不变。
- 可通过 `AMBIENT_SOURCE_OVERRIDES` / `setAmbientSourceOverride(id, url | null)` / `resetAmbientSourceOverrides()` 替换为离线资源包或本地 `data:audio/`、`blob:`、`asset:`、相对路径地址，拒绝 `javascript:` 等不安全协议。
- 播放时通过 `resolveAmbientSourceUrl(kind)` 解析，传 `null` 或空串立即还原默认源。
