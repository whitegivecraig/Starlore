# 更新日志（Changelog）

本文件记录 **星语剧场（Starlore / textai）** 各版本的变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

> **升级前请先读「⚠️ 破坏性变更」**：涉及自托管代理与局域网调试的用户需要按迁移步骤调整配置，否则相关功能会直接不可用。

---

## [0.8.1] - 2026-12-31

> **版本焦点：剧场与 AI 管家 UI 全面改版（VN 舞台、挂机剧场导演台、AI 管家两栏工作台）与阅读列加宽，并修复四轮线上反馈；同时首次打包 v0.8.0 的对话稳态加固与 Feed v2 示范源**

### 剧场主界面与消息阅读

- **顶栏收敛与响应式折行**：左侧只留角色头像 + 角色名 + 世界书金胶囊 + 副标题，右侧为分段切换「对话流｜舞台｜挂机剧场」+ 带文字的「AI 管家」按钮 + 设置，其余入口收进「更多玩法」菜单（文案精简为「显示全部工具 / 精简顶栏（只看核心）」）；顶栏成为容器查询容器，容器宽度 `< 1080px` 时左右两组自动折成两行，标题与金胶囊防溢出，修复停靠态标题被挤成竖线或盖住右侧按钮的问题。
- **场景状态条与命名去重**：好感度升级为进度条 + 数值 + 心情徽标，单行紧凑；原「舞台」改名「立绘舞台」（立绘 / VRM / Live2D 窗口），菜单「VN 剧场模式」徽标改为「未开启 / 开启中」；清理 `--ink`（不存在）等无效颜色类。
- **消息气泡升级**：角色消息左侧圆形头像 + 姓名行（名字 +「AI 扮演」+ 时间），动作 / 心理描写暖金斜体；用户气泡限宽右对齐。
- **阅读列加宽与对齐**：阅读宽度「标准」档列宽 `56 → 68rem`、气泡上限 `46 → 58rem`，「宽」档 `76rem / 66rem`；输入区、接话条、已激活世界书条统一使用 `--reading-column-max` 令牌，1920 停靠态左右留白约 135px → 54px，世界书条与输入框左缘对齐。
- **离线提示降噪**：全宽橙色横幅改为顶栏下方淡金色细提示条。
- **头像裂图兜底**：`Avatar` 增加 `onError` 回退 ✨。
- **用户短消息折行回归修复**：上一版给消息外层新增的 `flex-col` 内列按 max-content 收缩，导致「好的」等短消息被压窄折行——内列改为 `flex-1 min-w-0` 占满行宽（仅改布局，未动 `.bubble-user` 上限）。

### VN 视觉小说舞台

- **夜色舞台与站位**：无场景图时用夜色渐变 + 聚光 + 暗角，有图用真实场景图；最多 3 位在场角色圆形立绘徽章 / 真立绘，当前发言者高亮微放大；立绘或头像加载失败回退圆形徽章（emoji 或 ✨），不留裂图。
- **出口去重**：右上角只保留「隐藏界面」与唯一出口「回到对话」（Esc / 安卓返回键同样退出），移除 X 与对话框底部重复按钮。
- **对话框与可读性**：毛玻璃大圆角对话框 + 左紫竖线 + 说话人 + 情绪徽标 +「发言中」；新增 `.vn-stage` 深色令牌作用域，浅色主题下正文、人名与按钮不再变黑，舞台底固定深夜色。

### 挂机剧场「导演台」

- **浮动导演台**：由细长工具条改为浮于输入区上方的导演台卡片（桌面右上 `27rem`，移动端流内全宽展开），保留底部控制条，未开演时收起即回到对话。
- **进度可视化**：展示「第 N / 共 N 轮」、当前节奏阶段（`resolveTheaterBeat`）与进度条。
- **表单重排**：导演提示 textarea、出场角色 chips（自动轮换 / 各配角）、轮数分段、间隔分段、「等语音播完」开关，底部「仅演一轮」+ 主按钮「开拍 / 喊卡」。

### AI 管家（工作台）

- **两栏工作台**：弹窗加宽至约 960px，左侧 2/3 对话区占主高度，右侧 1/3「推荐开启」侧栏（桌面端）；移动端推荐折叠为顶部一条、输入框吸底常驻；标题栏新增模式胶囊（在线模型 / 离线规则模式）。
- **对话卡片化**：新增 `WorkbenchTurnCard`（逐条勾选 +「原值 → 新值」+ 通栏「应用所选」+ 已应用 / 已撤销徽标 + 可折叠手册依据）与 `WorkbenchRecommendations` 侧栏；快捷指令胶囊贴输入框上方横滑一行。
- **细节修复**：修掉关闭按钮默认蓝色粗焦点环（`Overlay`）；在线引擎失败文案改为「在线规划没成功（…），已自动改用离线规则处理」。
- 仅调整显示层并抽出展示组件，规划 / 应用 / 撤销 / store 写入路径未改动。

### 预算与验证

- 首屏字节预算经评审小幅上调：入口 JS **94.3 / 95.0 KB**、CSS **14.8 / 15.0 KB**、首屏同步 JS **172.6 / 174.0 KB**。
- `oxlint` 0 warnings / 0 errors｜`check:arch` PASS｜`tsc -b && vite build` 通过｜`npm test` **1,366 全绿**｜`npm run test:e2e` ALL PASSED。

---

## [0.8.0] - 2026-12-31

> **版本焦点：对话稳态加固（截断治理、长距召回与防标记泄漏）与 Feed v2 示范源闭环**

### 对话稳态与记忆召回

- **默认输出上限提升**：`DEFAULT_API_CONFIG.maxTokens` 从 1536 提升至 2048，为沉浸剧场正文 + 角色 / NPC 标记 + `<UpdateVariable>` 结算留出收尾空间（针对 300 轮实测暴露的截断问题）。
- **未闭合 `<UpdateVariable>` 全链路剥离**：`macroRegistry` 支持带属性的 `<UpdateVariable ...>` 与流式前缀剥离；`macroEngine` 兼容未闭合块及末尾半截标签（如 `<UpdateVar`）；`affectionHistory` 摘要摘录同步剥离未闭合尾巴。
- **永恒记忆优先级排序**：`memoryPrompt` 的常驻事实索引、相关事实详情、锚点速览统一按 pinned → active → 非 guard → 最近命中排序后再填入预算，避免事实很多时关键锚点被低优噪声挤出。
- **内部变量键不入事实账本**：`factStore` 过滤被模型误抽成事实的好感 / 心情变量键、`ext_ctx:*` 与 `__global__:*`。

### Feed v2 与工程

- **Feed v2 示范源**：新增 `packs/feed.v2.json`（`schemaVersion: 2`、`sha256`、`sizeBytes`、`summary`）与 `npm run build:feed` 重建脚本，保留旧版 `packs/tide-below.feed.json` 向后兼容。
- **回归测试**：新增 `tests/v080StabilityAndFeed.test.ts` 覆盖截断剥离、记忆排序、事实过滤与 Feed v2 校验。

---

## [0.7.6] - 2026-12-29

> **版本焦点：Android 原生 APK 手机端体验全面升级、自适应空闲预热、设置工坊重组瘦身，以及酒馆稳健性与 DeepSeek 300 轮实测加固**

### Android 原生与移动端体验

- **修复双倍顶部安全区（「超绝发际线」）**：`MainActivity.kt` 返回 `WindowInsetsCompat.CONSUMED`，前端识别 `window.StarloreAndroid` 后归零 CSS 安全区变量。
- **原生返回键分层拦截、状态栏配色同步与触觉反馈**：新增 `androidBackStack.ts`（子菜单 → 弹窗 → 抽屉 LIFO 消费返回键，栈空才双击退出）；`setSystemBarTheme` 随深色 / 浅色 / 琥珀羊皮卷实时切换系统栏底色与图标明暗；新增 `haptics.ts` 轻震动反馈。
- **底部 Sheet、界面任意位置左右滑与操作条降噪**：移动端 Modal（存档、设置、AI 管家等）升级为带拖拽条的底部抽屉并支持下拉关闭；聊天区支持任意位置**右滑开存档 / 左滑开本场档案**（避开 Android 全面屏边缘返回与输入框/代码块/沙盒 iframe）；AI 气泡操作条收敛为「继续写 / 接话 / `···`」+ 底部 Action Sheet。
- **扩展状态迷你胶囊条与「去电脑编辑」接力**：手机端状态条下方支持展示 `ext_ctx:*` 胶囊并点击直达档案扩展区；世界书 / 预设编排 / 扩展面板顶部仅在移动端显示「去电脑编辑」同步引导（仅聚焦导出区，绝不自动导出 API Key）。

### 性能、设置与 AI 管家

- **本地习惯学习 + 空闲预热**：新增 `prefetchHabits.ts`（纯本地 `localStorage`，零上报）与 `useIdlePrefetch.ts`，首屏稳定后按点击频次与近期使用顺序在空闲切片逐个预热 8 个高频分块，省流/2G 自动跳过。
- **设置工坊重构（4 组 3/3/2/3）与视觉修复**：重组为「角色与世界 / 剧场与规则 / 模型与媒体 / 外观与系统」，精简顶栏并折叠低频卡片（`CollapsibleCard`）；`ApiPanel` 右栏在大屏（`>= 1024px`）默认展开；修复手机 9:20 剧场背景预览偏小一截，以及琥珀羊皮卷/浅色主题下 3 处 `bg-accent-soft + text-accent-fg` 低对比度问题；同步更新 `manualKnowledge.ts`、`settingsIndex.ts` 等全仓库路径。
- **AI 管家对齐新功能**：补齐 `replyLengthChars`、`antiRepeat`、`firstTokenTimeoutSec`、`idleTimeoutSec`、`autoWorldState`、`autoFactGuard`、`relayMode` 与 `immersive_strict` 预设模板；修复离线指令 `apply_prompt_template` 字段错误及误切剧场视图问题。

### 酒馆稳健性与网络压测

- **空包防护、密钥易用性与预设强遵守**：新增 `emptyReplyGuard.ts`（彻底空包静默重试 1 次，仅输出思考时明确提示）、`ApiSecretField.tsx`（明文显隐/一键粘贴/失焦去空格）及智谱 GLM / 通义千问 / OpenRouter 预设；新增 `immersive_strict` 模板、4 个快捷强化块（含 `@D=0` assistant 预填）、DeepSeek `/beta` 自动 `prefix: true` 与不支持预填接口的 400 自动降级。
- **MVU 变量微回执、防爆护栏与截断抢救**：新增 `varDiff.ts` / `VarDiffChips.tsx` / `varSidecarSync.ts`（单轮好感波动 ±12 夹紧、AI 补算状态、内联增删改）；抢救 `max_tokens` 截断的未闭合 `<UpdateVariable>`；加强 NPC 身份归一化去重。
- **Rust 原生 HTTP IPv4 优先**：`src-tauri/src/net_proxy.rs` 新增 `Ipv4FirstResolver` 解决部分云端接口 IPv6 超时黑洞；完成硅基流动 `DeepSeek-V4.1-Flash` 300 轮真实对话压测（299/300 成功，`buildPromptMessages` 均值 8.33 ms / P95 15.98 ms）。

### 验证

- `oxlint`：**0 warnings / 0 errors**（571 files）｜`check:arch`：**PASS（391 files）**｜`tsc -b && vite build`：**0 错误**｜`check:budget`：入口 JS **93.8 / 94.0 KB**、CSS **13.7 / 14.0 KB**、首屏同步 JS **172.0 / 174.0 KB**｜`npm test`：**1,356+ 全绿**｜真机 `V2527A` 验证通过。

---

## [0.7.5] - 2026-12-27

> **版本焦点：扩展平台 v2 与核心架构插件化收口（Manifest/Bridge v2 + 独立 IDB KV + 双槽位 + 纯函数注册表 + 静态 Feed v2），并大幅补齐与 SillyTavern / RisuAI 站外生态的数据兼容性**

### 扩展运行时与安全加固

- **存量 Bug 与权限漏洞修复**：修复《潮汐之下》内置状态栏同步调用 `Starlore.getVars()` 崩溃、示范扩展 `prompt()` 改内联输入；聊天气泡内联 HTML 卡片默认降权为 `['vars:read']`（需写变量时逐卡授权）；`sandboxBridge.ts` 统一 `sanitizeSingleVar` / `sanitizeVarPatch` 拦截原型污染与 `NaN`/`Infinity`；新增 `starlore-error` 沙箱错误捕获通道与外框折叠报错徽标；`StageDock` 接入专用 `STAGE_CSP`；补齐 `packLinter` 扩展静态体检并在 `ModulePackModal` 导入前自动预检。
- **Extension Manifest v2 / Bridge v2 / 独立 KV / 双槽位**：新增 `extensionManifestV2.ts`（兼容 v1、`vars:write:<prefix>` 前缀写权限、升级权限 diff 二次确认）、独立 IndexedDB KV `extensionKv.ts`（`starlore-ext-kv`，单扩展上限 256 KB，不入 `PersistedState` 与 LLM 上下文）、`Bridge v2` 异步 RPC（`storage.*` / `ui.toast` / `ui.dialog` / `bus.*`、`directive:send` 1 次/3 秒限流）与轻量 `ExtensionSlot`（`composer-bar` 透传指令发送、`message-footer` 仅挂最新一条 AI 回复防并发 iframe）。

### 核心架构插件化与包体瘦身

- **五大超长文件毕业（≤500 行）**：`src/types/index.ts`（563 → 6 行，按域拆分全量兼容导出）、`SandboxFrame.tsx`（606 → 365→498 行）、`promptBuilder.ts`（859 → 484 行，抽出 `promptStages.ts`）、`llmClient.ts`（523 → 474 行，收口 `LLM_PROTOCOL_ADAPTERS`）、`DiscoverModal.tsx`（545 → 469 行）；基线由 42 降至 **37 条**。
- **统一注册表与事件总线**：新增零 DOM 强类型 `eventBus.ts`（双向桥接 `workbenchEvents.ts`）、接通 `TurnPostHookRegistry`；新增单一数据源 `macroRegistry.ts`（`MacroDef` + `ReplyDirective`，`macroEngine.ts` 204 → 106 行）；合并 `modelDialects.ts`、收口 `VaultAdapter`（`vaultAdapter.ts`）与 `MediaProviderAdapter`（消除 `mediaSpeech`/`mediaImage` 厂商硬编码）；预留首屏 0 B `toolHooks.ts` / `createWebhookBridge`、联机游标 `getEventsAfterCursor` / `packHint`、环境音离线覆盖 `setAmbientSourceOverride`，并产出 [docs/extensibility.md](docs/extensibility.md)。
- **首屏优化**：`usePricingPhase` 彻底改为动态按需加载 `pricingCatalog` 与 `pricingClock`（消除 Vite 动态导入告警，入口 JS gzip 维持 **93.4 / 94.0 KB**）。

### 站外生态与资产包兼容

- **SillyTavern 原生 World Info / Lorebook 无损兼容**：`cardImport.ts` 与 `worldbookMatch.ts` 补齐单数 `key`/`keysecondary`、`disable: true`、`selective: false`、`useProbability: false`、驼峰 `caseSensitive`/`matchWholeWords`/`scanDepth`/`preventRecursion`/`excludeRecursion` 与 `group` 互斥组；修复 `promptBuilder.ts` 提前将历史转小写导致 `case_sensitive` 失效的问题，并支持关键词内展开 `{{char}}`/`{{user}}`。
- **`.jsonl` 聊天记录与 `.charx` 容器导入**：新增 `jsonlImport.ts` 支持 SillyTavern / TavernAI / AgnAI `.jsonl` 聊天记录导入（保留 `swipes`/`swipe_id`）及独立 `regex_scripts` JSON 解析；新增零依赖懒加载 `charxImport.ts`（原生 `DecompressionStream('deflate-raw')`、8 MB 单文件 / 32 MB 总解压防炸弹硬限、路径穿越拦截、音频自动映射 `bgmUrl`、头像压缩），已接通文件导入与三处选择器。
- **宏、正则作用域、角色卡与预设增强**：修复 `{{Char}}`/`{{User}}` 大小写不敏感并保持无参宏先于 `{{setvar}}` 求值，补齐 `{{newline}}`/`{{trim}}`/`{{isotime}}`/`{{isodate}}`/`{{persona}}`/`{{scenario}}`/`{{original}}`/`{{getglobalvar}}` 等社区高频宏；`TextRule` 支持 `placement`/`markdownOnly`/`promptOnly`/`minDepth`/`maxDepth`/`trimStrings`/`substituteRegex`（状态栏 `maxDepth: 0` 仅作用于最新楼层）；运行期消费角色卡 `extensions.depth_prompt`；PNG `ccv3` 损坏时自动回退 `chara`；ST Preset 保留带正文占位符、按 `injection_order` 排序、提取 `samplingPatch` 并支持反向导出 `exportStPromptPresetJson`；`starlorePack` 升级 v2（纯世界书/主题/预设/扩展包、`bgmUrl` 去重、`customTheme` 禁外链、独立 `packLedger` 台账）与静态订阅源 `Feed v2`（HTTPS + SHA-256 + `minAppVersion` + `scripts/build-feed.mjs`）。

### 验证

- `oxlint`：**0 warnings / 0 errors**（546 files）｜`check:arch`：**PASS（37/37 基线）**｜`tsc -b && vite build`：**0 错误 0 告警**｜`check:budget`：入口 JS **93.4 / 94.0 KB**、CSS **13.2 / 14.0 KB**、首屏同步 JS **171.5 / 174.0 KB**｜`npm test`：**1,313 / 1,313**｜`bench:perf`：全过（千楼 `buildPromptMessages` **31.0 ms**）｜`test:csp`：**PASS(strict)**｜`test:e2e`：**ALL PASSED（0 page errors）**。

---

## [0.7.4] - 2026-12-27

> **版本焦点：把 v0.7.3 的持久化加固外化成用户看得见的安心（上一版回滚 / 恢复诊断 / 跨标签页只读 / 存档体检），首屏主包再瘦 23 KB，并补上草稿保护、复读轻提醒与存档置顶**

### 存档安心（M1）

- **分片「上一版」回滚**：新增 `shardRotation.ts`（`.prev` 命名 / 5 分钟窗口节流 / 回滚计划）与 `shardPrevVault.ts`（OPFS 私有镜像与绑定备份文件夹通用的 `.prev.json` 轮转读写）。覆盖前保留一代 `.prev`；「同步与关于 → 整包数据备份」新增「上一版存档」卡片，二次确认后回滚并重载。回滚会先把结果直写 IndexedDB / OPFS 分片（`opfsPrevRollback.ts`），避免重载后被更新的旧层盖回去。原生保险库（Rust）轮转不在本版范围（本机无 cargo，需另验），`restoreFromBackupDirectory({ fromPrev: true })` 已留好回滚读取能力。
- **启动恢复诊断**：`recoveryDiag.ts` + `chat/RecoveryBanner.tsx`。水合时记录「来自哪一层 / 比另一层新多久 / 跳过几个坏分片」；只在跳过分片或从次级层（OPFS / 原生保险库 / 旧版）恢复时出现首屏横幅，可「知道了」或导出诊断 JSON，正常冷启动保持静默。`loadShardedState` / `loadOpfsVaultState` 现在会带回被跳过的分片清单。
- **跨标签页只读 / 接管**：`writerLease.ts` + `chat/WriterLeaseBanner.tsx`。优先 `navigator.locks`（`steal` 接管 + `BroadcastChannel` 通知被抢窗口），退回 localStorage 心跳，再退回「不支持 = 保持可写」。非 leader 窗口不写任何一层，并在顶部提示「另一个窗口正在使用这份存档」，二次确认即可接管。
- **存档体检卡片**：`storageHealth.ts` + `settings/StorageHealthCard.tsx`。列出本地快照 / IndexedDB / OPFS / 原生保险库 / 备份文件夹各层最后写入时间、占用与存档数，上次备份距今天数；good / warn / risk 三档结论 + 建议，可重新体检、导出报告 JSON。
- 顺手把独立保险库镜像泵抽成 `store/vaultMirror.ts`（行为不变），给 `useStorePersistence.ts` 腾出行数；`persistGuards.ts` 新增 `collectSkippedShardIds` / `withTimeout`、`persistStore.ts` 新增 `getShardedVaultInfo`。

### 首屏减重（M2）

- `SessionsDrawer` / `SessionsPanel`（`App.tsx`）、`TopBar`、`ChatStageLayer`、`ChatOverlays`（`ChatView.tsx`）改 `lazyWithRetry` 按需加载；窄屏首屏后空闲预取存档列表分块；`SessionImportPreview` 从 `SessionsDrawer` 抽出独立成组件。
- 实测：入口 JS gzip **115.1 → 91.6 KB**、首屏同步 JS **193.0 → 169.7 KB**；`scripts/bundleBudget.ts` 棘轮收紧 **116 → 94 KB**（首屏 200 → 174 KB）。
- E2E 补上懒加载分块的等待（输入区 / 顶栏 / 联机入口），并新增第 19 步「输入框草稿刷新后仍能恢复」。

### 日常手感（M3）

- **输入框草稿保护**：`draftStore.ts` + `chat/useDrafts.ts`。草稿按会话存本机 `uiPrefs`（不进存档 / 不进同步包）：400 ms 节流写、20k 字符上限、14 天过期自动丢弃，刷新 / 崩溃 / 切窗口后再切回来还能接着写。
- **长线复读轻提醒**：`repetitionHint.ts` + `chat/RepetitionHintBar.tsx`。生成结束后对最新一条 assistant 回复做一次重复度检测（自身重复 ∪ 与上一条重复），命中给非阻塞提示：「开启强防复读」（把已有 `antiRepeat` 切到 strong）/「重新生成」/「忽略」。
- **存档置顶 / 只看置顶**：`sessionPrefs.ts` + `SessionPins.tsx` + `sessionPinsStore.ts`。置顶只存本机偏好（200 条上限），同组内置顶优先，提供「只看置顶」筛选，已删除的存档自动剔出。

### 验证

- `oxlint`：**0 warnings / 0 errors**｜`check:arch`：通过｜`tsc -b && vite build`：0 错误｜`check:budget`：入口 JS **91.6 / 94.0 KB**、入口 CSS **13.1 / 14.0 KB**、首屏同步 JS **169.7 / 174.0 KB**｜`bench:perf`：四项全 PASS｜`npm test`：**1,228 / 1,228**（新增 `tests/dailyUX.test.ts` 9 项、`tests/storageHardeningUX.test.ts` 15 项）｜`npm run test:e2e`：**19 步全过，0 page errors**。

## [0.7.3] - 2026-12-26

> **版本焦点：存档持久化加固（写入串行化、失败不推进基线、脏存档读写防护）与 API / 代理链路加固（出站请求护栏、SSRF 边界补齐、路径穿越与令牌比较、大小限制与 no-store）**

### 存档机制加固

- **持久化写入串行化与基线推进修复（`src/store/useStorePersistence.ts` / `src/utils/persistGuards.ts`）**：新增 `createSerialWriteQueue` 与 `createSerialBaselineWriter`，IndexedDB 分片写入改为串行执行，且只有事务成功才推进「已确认基线」；写入失败保留旧基线，下一次保存自动重写差异；保险库恢复回写（reseed）失败清空基线迫使下次全量写入——修复此前失败后仍按已推进基线做增量 diff 导致丢分片的隐患。
- **脏存档读写防护（`src/utils/persistStore.ts` / `src/utils/persistGuards.ts`）**：分片写入前跳过缺 id / `messages` 非数组的坏记录并按 id 去重，单条坏数据不再拖垮整次事务；`loadShardedState` 读取时同样收敛并加 `try/catch` 兜底，避免事务回调异常卡到超时；配图剥离/还原移入 `persistGuards.ts` 并对坏会话不抛错。
- **localStorage 快照原子回滚（`src/utils/persistStore.ts`）**：`saveLocalSnapshot` 正文与时间戳成对生效，写一半失败回滚到旧值；`loadLocalSnapshot` 拒绝非字符串脏值。

### API 接口与代理加固

- **客户端出站请求护栏（`src/utils/apiRequestGuard.ts` / `src/utils/llmClient.ts` / `src/utils/apiParamCompat.ts`）**：请求头值清洗 CR/LF/控制字符防注入；Base URL 仅放行 `http/https` 并拒绝内嵌凭据 / 控制字符 / 非 http 协议，代理地址拒绝 `//` 协议相对地址；错误详情截断 4,000 字符（非 JSON 报错改为保留不再被吞），SSE 未换行缓冲超 1 MB 丢弃；`formatApiError` 兜底文案同样截断。
- **同步请求超时（`src/utils/syncClient.ts`）**：上传同步包 60s、拉取同步码 30s 超时信号，避免弱网下无限挂起。
- **代理 / 中转三端加固（`workers/all-in-one-worker.js`、`workers/llm-proxy.js`、`workers/sync-worker.js`、`scripts/devProxyPlugin.ts`、`server/sync-relay.py`）**：SSRF 边界补齐拦截 `::ffff:` IPv4 映射地址、`127.x`、`0.x`、`100.64/10`、尾点伪装、凭据与查询参数；子路径拒绝 `..` / 编码穿越 / 反斜杠 / `//`；令牌比较改为常量时间；声明超长 `Content-Length` 提前 413；同步响应加 `Cache-Control: no-store` 与 `nosniff`，代理响应剥离 `set-cookie`。
- **新增回归测试**：`tests/persistenceHardening.test.ts`、`tests/apiHardening.test.ts`、`tests/proxyHardening.test.ts` 共 23 项（含 fake IndexedDB 读写 / 坏数据、Worker / dev 代理 / Python 中转同口径校验）。

### 验证

- `oxlint`：**0 warnings / 0 errors**｜`check:arch`：通过｜`tsc -b && vite build`：0 错误｜`check:budget`：入口 JS **115.1 / 116.0 KB**、入口 CSS **13.1 / 14.0 KB**、首屏同步 JS **193.0 / 200.0 KB**｜`npm test`：**1,204 / 1,204**（新增持久化 / API / 代理加固 23 项全绿，含 Python 中转契约组）。

---

## [0.7.2] - 2026-12-26

> **版本焦点：新增跨模型 HTTP 400/422 参数自适应兼容层，修复 Kimi K3（`k3`）等推理模型与中转站因 `temperature` / `max_tokens` / `reasoning_effort` / `top_p` 限制导致的连接与对话失败**

### 修复与增强

- **跨模型 HTTP 400 / 422 参数自适应兼容层（`src/utils/apiParamCompat.ts`）**：因中转站常给模型起自定义别名（如 `k3`），改为「报错精确解析 + 多轮有限原地重试（最多 4 次）+ 会话级规则缓存（按 `protocol + baseUrl + model` 记忆）」：
  - **固定 / 不支持 `temperature`**：修复 Kimi K2.5/K3（如 `invalid temperature: only 1 is allowed for this model`）、OpenAI o1/o3/o4/gpt-5（`Only the default (1) value is supported`）等模型在「测试对话连接」（`temperature: 0`）与主对话（默认 `0.75`）下的 400 失败；自动改写为允许值或移除字段并缓存。
  - **`max_tokens` → `max_completion_tokens`**：适配 OpenAI o1/o3/o4/gpt-5 及严格中转站（含 `deprecated in favor of` 与中文报错）。
  - **互斥与思考控制参数降级**：适配 Anthropic Claude 4.x/5.x 的 `temperature` 与 `top_p` 互斥（保留 `temperature` 移除 `top_p`）、Gemini `thinkingBudget: 0` 不可关闭（移除 `generationConfig.thinkingConfig`）、强制思考模型的 `reasoning_effort` / `thinking` / `enable_thinking` / `chat_template_kwargs` / `think` / `reasoning` 被拒，以及严格云端模型拒绝可选采样/惩罚字段（`top_p`、`top_k`、`min_p`、`presence_penalty`、`frequency_penalty`、`repeat_penalty`、`repetition_penalty`、`repeat_last_n`、`dry_*`）。
  - **中转站报错兼容加固**：`readApiErrorDetail` 支持 `{ error: { message } }`、`{ error: "..." }`、`{ message }`、`{ msg }`、`{ detail }` 及嵌套转义 JSON 字符串（LiteLLM / New-API 套壳报错）；支持 HTTP `422`（FastAPI / vLLM / Pydantic）；补齐中文报错及 OpenAI `Unrecognized request argument supplied` 措辞，并修复 `valid value` 子串误匹配 `Invalid value` 的边界 Bug。
- **统一接入流式与非流式链路（`src/utils/llmClient.ts`）**：`streamChatCompletion` 与 `requestChatCompletion` 共用 `postChatWithParamCompat`（主对话、测试对话连接、旁路模型测试与全部后台任务一并生效）；`formatApiError` 同步补充 `400` / `422` 参数限制中文指引。
- **补充已知强制思考模型跳过（`src/utils/thinkingControl.ts`）**：将 OpenAI `o1` / `o3` / `o4` 与通义千问 `qwq` 纳入 `isForcedThinkingModel`，并兼容 `[官转]o3-mini`、`[特价]k3`、`openai/o3-pro` 等渠道前缀，首包避免注入 `reasoning_effort: 'none'`。
- **仓库卫生与地址统一**：已将全仓（源码 / 配置 / 文档 / 模板 / 单测）旧仓库地址 `whitegivecraig/textai` 统一更新为 `whitegivecraig/Starlore`；归档 `v0.5.0`–`v0.7.0` 历史计划书至 `docs/archive/`；修复 `scripts/sandbox-csp-check.mjs` 将临时浏览器配置目录移至系统 `os.tmpdir()` 并在退出后带重试清理。

### 验证

- `oxlint`：**0 warnings / 0 errors**｜`check:arch`：通过｜`tsc -b && vite build`：0 错误｜`check:budget`：入口 JS **114.8 / 116.0 KB**、入口 CSS **13.1 / 14.0 KB**、首屏同步 JS **192.6 / 200.0 KB**｜`npm test`：**1,181 / 1,181**（新增 `tests/apiParamCompat.test.ts` 11 项全绿）。

---

## [0.7.1] - 2026-12-25

> **版本焦点：修复 Windows 下 WebView2 GPU 进程崩溃（如 RX 7900 XT + 虚拟显示器）导致的启动白屏，新增三级兼容渲染模式与自动降级兜底**

### 修复与加固

- **Windows WebView2 GPU 崩溃三级降级兜底（`src-tauri/src/gpu_fallback.rs`）**：针对部分显卡驱动与虚拟显示器（如 GameViewer 虚拟显示器）冲突引发的 `0x80000003` / `GPU process isn't usable. Goodbye.` 白屏问题，新增 `Hardware` → `DisableGpu`（`--disable-gpu --disable-gpu-sandbox`）→ `SwiftShader`（`--use-angle=swiftshader --enable-unsafe-swiftshader`）三级渲染模式。
- **启动参数显式合并与手动开关**：改为在 `setup()` 中通过 `WebviewWindowBuilder::from_config` 创建主窗口并显式合并 `wry` 默认参数（`--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`、`--autoplay-policy=no-user-gesture-required`）与 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`（引号感知切分、去重合并）；支持 CLI 参数 `--safe-gpu` / `--disable-gpu`、`--software-render` / `--swiftshader`、`--reset-gpu-mode` / `--hardware-gpu` 及环境变量 `STARLORE_SAFE_GPU=1` / `STARLORE_DISABLE_GPU=1` / `STARLORE_RENDER_MODE`。
- **Crashpad 崩溃检测与一键重启**：启动时写入 `startup-probe.txt`，React 挂载后由 `src/main.tsx` 调用 `app_ready` 清除；若启动前 30 秒内或上次启动期间 `EBWebView\Crashpad\reports` 新增 `.dmp` 崩溃转储，自动升级 `render-mode.txt` 并弹出原生提示框引导一键重启（`--gpu-restart-wait` 避免单实例锁竞态）。
- **深色窗口底色与首帧前兜底**：`tauri.conf.json` 增加 `backgroundColor: "#07080d"` 消除未出帧时的白底闪烁；`index.html` 新增 React 挂载前 `error` / `unhandledrejection` 兜底错误卡片，并将 WebView `< 111` 版本提示扩展至 Windows Edge WebView2。
- **E2E 与 CI 稳定性**：`scripts/e2e-browser.mjs` 第 16 步改为等待 `Page.reload` 后的全新文档再读取阅读偏好，消除 Linux CI 竞态；补齐跨平台 `clippy` 零警告约束（`#![cfg_attr(not(target_os = "windows"), allow(dead_code))]`）。

### 验证

- `oxlint`：**0 warnings / 0 errors**｜`check:arch`：通过｜`tsc -b && vite build`：0 错误｜`check:budget`：入口 JS **114.8 / 116.0 KB**｜`npm test`：**1,160 / 1,160**｜`test:csp`：**PASS(strict)**｜`test:e2e`：**18 / 18 通过、0 page errors**｜Rust `clippy --lib -- -D warnings`：0 警告｜`cargo test --lib`：**37 / 37**。
- 本机 Release `app.exe` 8 场景实测（默认硬件 / 环境变量合并 / `--safe-gpu` / `STARLORE_SAFE_GPU=1` / `--software-render` / 两级 Crashpad 自动升级 / `--reset-gpu-mode`）全部通过。

---

## [0.7.0] - 2026-12-25

> **版本焦点：记忆引擎 3.0（索引 / 剧情弧 / 四段预算）、真实 500 轮压测与 13.3× 召回提速、联机退避重连与离线队列、UI 偏好统一收口与操作效率/无障碍升级**

### 记忆引擎 3.0 与性能飞跃（M1）

- **BM25 与 RAG 召回热路径提速**：`ragMemory.ts` 引入有界 FIFO 分词缓存（`TOKEN_CACHE_MAX = 4000`）并在分词前跳过 `system` 消息；`bm25.ts`（`scoreBm25`）改为仅针对查询词的单遍稀疏倒排计数并预计算 `weightedIdf` 与分母常量。真实 1,001 条消息存档（`docs/qa/gemma12b-qat-real-session.json`）热态 `buildPromptMessages` 从 **159.52 ms → 11.97 ms（13.3×）**，`retrieveRelevantHistory` 从 **61.79 ms → 9.21 ms（6.7×）**；千楼合成基准 `retrieveRelevantHistory` **12.0 ms → 2.2 ms**，`buildPromptMessages` **46.9 ms → 32.5 ms**。
- **增量倒排索引接入事实召回**：新增 `src/utils/memory/recallIndex.ts`（CJK bigram + ASCII 词项倒排索引，支持增量更新与 `maxMsgIndex` 过滤），并在 `memoryPrompt.ts` 中通过 `WeakMap` 缓存为大账本（>24 条事实）预筛候选，再精确校验 `subject / aliases`，零误召且避免每轮全表扫描。
- **剧情弧分层归档**：新增 `src/utils/memory/storyArc.ts` 并接入 `memoryPrompt.ts`，每累计 8 幕已归档幕志压缩为不可变剧情弧速览，仅在锚点速览之后的剩余预算内注入，不挤占核心锚点。
- **四段硬预算与可视化**：`src/utils/sessionMemory/budget.ts` 新增 `computeFourSegmentBudget`，并在 `ContextInspectorModal.tsx` 接入 `FourSegmentBudgetCard.tsx` 直观展示静态底座 / 原文窗 / 永恒记忆 / 世界书与召回四段配额。
- **`summarize.ts` 拆瘦**：抽离 `src/utils/sessionMemory/summarizeParse.ts`，`summarize.ts` 从 **579 行降至 418 行**（≤ 500 行线）。
- **500 轮真实双智能体狗食与向量回归**：本地 LM Studio（`gemma-4-12b-it-qat`）完成 **500 轮 / 1,001 条消息 / 62 幕志** 真实对话（4h 21m，0 错误，报告见 `docs/qa/gemma12b-qat-500-report.md`），并修复实测暴露的 2 处真实缺陷：`entityScanner.ts` 扩充引号噪词过滤、`promptBuilder.ts` 仅在多 AI 发言人场景注入 `[角色发言]` 前缀（1,001 条历史泄漏标记 **489 → 0**）。62 幕志真向量回归（`text-embedding-nomic-embed-text-v1.5`）实测 Recall@3：纯 BM25 **4/6**、纯向量 **2/6**、混合 RRF **5/6**。

### 持久化减层与首屏拆分（M2）

- **轻量 UI 偏好统一收口**：新增 `src/utils/uiPrefs.ts`（带容错与布尔/数字/JSON 解析），迁移 `App.tsx`、`ChatView.tsx`、`ChatOverlays.tsx`、`MemoryReminderModal.tsx`、`useChatWorkbenchEvents.ts`、`useEnterBehavior.ts`、`useTheme.ts` 的全部直接 `localStorage` 读写，组件与 hook 内业务偏好直连 `localStorage` 归零（仅保留 `ErrorBoundary.tsx` 崩溃救援兜底读取）。
- **预设数据异步化与引导按需加载**：拆分 `src/data/defaults.ts` 与异步 `src/utils/presetSeed.ts`（`presets` 独立 20.52 KB gzip 懒 chunk），`OnboardingTour.tsx`（3.85 KB gzip）改为按需加载；入口 JS gzip 降至 **114.9 KB / 预算 116.0 KB**（首屏同步 JS **192.8 / 200.0 KB**）。

### 生态兼容与联机加固（M3）

- **联机断线退避重连与离线指令队列接入**：新增 `src/utils/roomReconnect.ts`（指数退避 `nextReconnectDelayMs` + 幂等 `OutboundCommandQueue`），并正式接入 `src/utils/roomPeerClient.ts`：轮询改为动态退避 `setTimeout`（故障时指数退避封顶、恢复即重置），连续/离线发送多条指令不再覆盖前一条，回执后按序补发。
- **ST V3 角色卡导出兼容**：`cardExport.ts` 补齐 `group_only_greetings` 群聊专属开场白与 `emotionAvatars` → `assets` 多资产无损往返导出。

### 操作效率、无障碍与引导升级（并入原 v0.6.6）

- **设置搜索与全局快捷键**：`SettingsModal.tsx` 新增搜索（`/` 聚焦、空状态提示），新增 `ShortcutHelpModal.tsx` 统一监听 `Ctrl/Cmd+K`、`Ctrl/Cmd+F`、`?`。
- **消息菜单懒加载与手势优化**：从 `MessageItem.tsx` 拆出 `useMessageMoreMenu.ts`、`MessageMoreMenu.tsx`、懒加载 `MessageMoreMenuPopup.tsx` 与 `VisibilityPicker.tsx`。
- **无障碍与触控体验**：`Overlay.tsx` 补齐焦点陷阱/还原与 `aria-labelledby`；新增 `LiveRegion.tsx` + `announce.ts`、`motionPrefs.ts`（减少动态效果）、粗指针 `36px` `.starlore-touch-target`；优化首次上手教程与设置页快速接入向导（`setupWizardState.ts`）。

### 门禁与实测

- `oxlint src tests`：**0 warnings / 0 errors**（458 文件）｜`check:arch`：**通过**（325 文件，0 违规）｜`build`：**592 ms**，TypeScript 0 错误｜`check:budget`：入口 JS **114.9 / 116.0 KB**｜`npm test`：**1,158 / 1,158 通过**｜`npm run test:e2e`：**全部 18 步通过、0 page errors**。
- 版本号全位对齐 `0.7.0`（`package.json` / `package-lock.json` / `src-tauri/Cargo.toml` / `src-tauri/Cargo.lock` / `src-tauri/tauri.conf.json`）。

---

## [0.6.5] - 2026-12-21

### 阅读舒适度 2.0（M1）

- **正文阅读偏好可调**：设置 → 模型与引擎 → 界面与正文新增「正文阅读」小节（`reading-prefs` 锚点），支持字号（13–22px 步进与 5 档预设）、行高（紧凑 / 标准 / 宽松）、阅读宽度（标准 / 宽 / 铺满）与字体（系统 / 衬线），带实时预览与「恢复默认」。默认值与原版逐像素一致；偏好仅存本机 `localStorage`（`starlore-reading-prefs-v1`），不随存档导出或同步。
- **快捷调节入口**：顶栏「更多操作 / 更多玩法」新增紧凑的「阅读字号 A− / A+」行（按需加载），聊天区支持 `Alt + +` / `Alt + −`；阅读偏好 CSS 变量在首帧前应用，刷新保持且不闪烁。

### 等待与生成可控（M2）

- **分阶段等待反馈**：流式首字前按连接 / 处理 / 慢响应 / 长时间等待分档提示；超过阈值给出可点「去放宽等待上限」，一键直达设置「常用生成与上下文预算」并高亮。
- **停止与截断可继续**：停止生成后保留已输出内容并显示「已停止生成」提示，提供「继续写 / 重新生成」；长度截断提示新增可点「继续写下去」。
- **连接错误一键排查**：连不上本地服务 / 接口、鉴权失败、找不到接口或模型等错误卡片新增「检查接口连接」按钮，直达设置并自动执行一次连接探测；「还没选模型」提示同步改为可点入口。
- **设置锚点直达与路径文案统一**：设置弹窗支持指定锚点打开并高亮（`reading-prefs` / `api-connection` / `api-generation` 等）；清理全仓 13 个文件 20 处过时设置路径文案，统一指向重组后的真实入口。

### 工程收口

- 合并 `App.tsx` 中重复 6 遍的 `urlPairInvite` 清理 effect；新增阅读偏好、等待阶段、连接错误与锚点纯函数单测 24 条（全量单测 1096 / 1096），E2E 扩至 17 步；等待 / 停止 / 阅读快捷行与快捷键安装改为按需加载，入口 JS gzip 115.4 KB（预算 116 KB）。
- 版本号全位对齐 `0.6.5`（`package.json` / `package-lock.json` / `src-tauri/Cargo.toml` / `src-tauri/Cargo.lock` / `src-tauri/tauri.conf.json`）。

---

## [0.6.4] - 2026-12-19

### 轻量收口与质量校准

- **事实账本淘汰语义对齐**：`factStore.ts` 中 `normalizeSessionFacts` / `retentionScore` 的两处注释与 `tests/memoryFactStore.test.ts` 用例名此前误写「同级越旧越先淘汰」，现统一对齐为实际实现与断言语义——同级保留最早建立的条目（避免早期核心锚点被后续流水挤掉）、越新越先淘汰，绝不淘汰 `pinned`。
- **千轮记忆探针口径校准与版本读取**：`scripts/dogfood-memory-probe.ts` 的报告 `version` 改为动态读取 `package.json`（修正历史报告误标 `0.6.0` 的元数据偏差）；`--resume` 续跑允许同一模型不同加载实例后缀（如 `xxx:2`）；红线报告新增 `platformMin`、`platformDelta`（第 40→末轮峰值−谷值）与 `tail200Delta`（末 200 轮波动），将记忆泄漏与正常回复长度解耦。同步归档 `gemma-4-12b-it` 千轮真机回归报告（`docs/qa/dogfood-v063-memory-1k-gemma12b.md`）与竞品对比文档（`docs/competitor-comparison-2026-12.md`）。
- **版本号全位对齐**：`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json` 统一收口至 `0.6.4`，并刷新 `ROADMAP.md` 顶部当前版本说明。

---

## [0.6.3.1] - 2026-12-18

### 记忆层修复

- **零费事实捕捉（guard 轨道）不再顶掉幕志封存水位**：此前仅开启「零费事实捕捉」（`autoFactGuard=true`、`autoSummary=false`）时，guard 轨道捕获到事实会把 `session.memoryWatermark` 推进到扫描窗口末尾，而 `pendingEpisodeRange` 以 `max(最大摘要 toIndex, memoryWatermark)` 作为封存起点，导致中间未总结的对话段被永久跳过，且卡片顶部「待总结 N 条」（`pendingSummaryStats`）与实际封存区间口径不一致。修复：将事实扫描游标拆分为独立字段 `factScanCursor`，guard 轨道仅推进 `factScanCursor`；`normalizePersistedState` 为 0.6.3 老存档做一次性回填（将旧水位迁至 `factScanCursor` 并把 `memoryWatermark` 回退到最大摘要 `toIndex`）；统一 `pendingSummaryStats` 与 `pendingEpisodeRange` 口径；补全截图场景与老存档回填回归用例。

---

## [0.6.3] - 2026-12-16

### 联机修复

- **私密回合事件不再被并发写入抹掉（修复 Release 流水线偶发失败）**：v0.6.2 的 Release `build-web` 在 `npm test` 中偶发挂掉「战争迷雾」用例——槽位存在却解不出 `msg-fog`。定位到真实竞态而非测试问题：`RelayHost.flushFog()` 在**调用时**就快照批次，而 host 每轮 tick 都会触发一次 flush；tick 捕获的「空批次」与 `pushTurnEnd` 刚写入的「含事件批次」两个 PUT 同时在途时，旧空批次可能后落地，把私密事件覆盖为空（生产环境表现为成员偶发收不到私密投递）。修复：新增 [`roomFogSlot.ts`](src/utils/roomFogSlot.ts) 承接私密槽位写入，写入按调用顺序串行、批次在链内执行时才读取；清空（踢人 / 超时）排到链尾，保证晚于在途旧批次落地。同一竞态经对照压测确认（旧实现 200 次复现 1 次、新实现 400 次 0 失败），并补确定性回归用例（人为让空批次 PUT 更慢：旧实现必挂、新实现通过）；全量单测 **1,079 / 1,079 通过**，`tsc -b --force` / `oxlint` / `check:arch` 全绿。

---

## [0.6.2] - 2026-12-16

### 用户反馈直修

- **本地慢模型「总结剧情」不再被 30 秒掐断**：真机复现（LM Studio + gemma-4-12b，完整五段式总结）单次请求 **76.4 s**，而桌面端 / Android 的非流式请求统一走 Rust `net_proxy` 的 **30 s 总超时**，到点即断。修复：`nativeHttp` 新增 `timeoutMs` 透传（`NativeFetchInit.timeoutMs`），`requestChatCompletion` 默认总超时抬到 **300 s**（与 `net_proxy::MAX_TIMEOUT_MS` 对齐，调用方可显式覆盖），旁路任务（摘要 / 建卡等）经 `sidecarClient` 一致透传；模型列表拉取等短请求仍沿用 30 s 缺省，不会变慢失败。端到端验证：模拟 net_proxy 超时语义后，旧行为 30.0 s 截断报错、新行为正常完成（热态 28 s / 冷态 76 s 均 < 300 s）；新增 `tests/nonstreamTimeout.test.ts`（4 条），全量单测 **1,068 / 1,068 通过、fail 0**。

---

## [0.6.1] - 2026-12-16

### 用户反馈直修（M0）

- **控制每次 AI 回复字数**：`ApiConfig` 新增 `replyLengthChars`（60–3000 字，`stateNormalizer` 自动收敛），在提示词 `scene_rules` 注入 `【回复篇幅】` 自然收尾引导；设置页「常用生成与上下文预算」新增「每次回复字数」预设（不限 / 简短 ~180 字 / 适中 ~350 字 / 长文 ~700 字 / 超长 ~1200 字），并自动抬高 `maxTokens` 下限防半句掐断。
- **中转站 API 一键对话连通性检测**：新增 [`apiConnectionTest.ts`](src/components/settings/apiConnectionTest.ts) 与 [`ApiConnectionProbe.tsx`](src/components/settings/ApiConnectionProbe.tsx)（接入 `ApiPanel`），发 16 token 真对话握手并测量延迟，分步诊断地址格式、缺 Key/模型、缺 `/v1`（支持一键修正并重测）、401/403/404、协议错配与 Web CORS 拦截。

### 记忆引擎 2.1（旧存档迁移 / 本地防爆 / 测试稳定）

- **旧摘要一键迁入事实账本**：`MemoryFactsSection` 新增「从旧摘要提取锚点」按钮，对 legacy 滚动摘要按句切段后复用 `scanDialogueEntities` 提取引号专名，零 LLM 调用生成初始 `SessionFact` 卡片；大小写去重、幂等可重复点击，guard 来源不覆盖 manual/llm 已确立陈述，解决老存档升级后没有【锚点速览】的问题（纯函数 `src/utils/memory/legacyMigrate.ts` + 7 条回归）。
- **本地模型上下文防爆一键修复**：上下文透视面板在检测到本地 Base URL 且估算提示词超过 6,500 token 时给出「一键收紧本地窗口」，直接写入 `contextWindow: 14` + `maxTokens: 320`（`local-prefill-8k` 诊断卡片携带 `applyContextWindow` 载荷），已应用后按钮置灰并回显参数，避免 LM Studio 8K 模型卡在 PROCESSINGPROMPT。
- **`npm test` 稳定性收口**：`roomStep2` / `relayHost` 计时敏感用例改为条件轮询（`waitFor`）与确定性 `pollOnce()`，消除硬编码 sleep；`RelayHost.publish/publishSoon` 增加运行态守卫，`stop()/handoverTo()` 后在途 tick 不再写快照（异步清理竞态）；`package.json` 的 `test` 固定为串行 `--test-concurrency=1`，用例数不再随并行调度抖动。连续 10 次全量 **1,070 / 1,070 通过、fail 0**，日志见 `docs/qa/test-stability-10x-v061.log`。
- **千轮级真机回归（qwen06b 全量 GPU，1,000 轮 / 26.1 min）**：事实账本留存 **12/12**、推翻状态 **resolved**、提示词峰值 **10,153 字 ≤ 10,500**（第 40 轮后进入平台期）、同义转述 **4/4** 经锚点速览命中；末轮拼装 **46.21 ms**，收尾 100 轮均值 50.53 / P95 59.27 ms（P95 逼近 60 ms 门禁线，已列为观察项）。报告见 [`docs/qa/dogfood-v061-memory-1k.md`](docs/qa/dogfood-v061-memory-1k.md)。
- **上下文透视面板拆分**：新增 `src/components/ContextDiagnosticAction.tsx` 承接诊断卡片的快捷操作（一键收紧窗口 / 跳转设置页）与「已应用」反馈态，`ContextInspectorModal.tsx` 从 608 行回落到 568 行（原 562 基线 + 容差内），避免继续在原文件堆叠。
- **架构基线说明（显式放宽）**：`src/utils/relayHost.ts` 因新增并发守卫（`publishSoon/publish` 运行态判断）与测试钩子 `pollOnce()` 增至 833 行，超过基线 820 + 容差 10；已按 `arch-guard --update-baseline` 的既定流程把该文件基线更新为 833，在此说明原因（改动仅 4 行守卫 + 6 行测试钩子，暂无自然拆分缝）。
- **160 条上限的 store 路径压力回归**：新增用例向真实 store 写路径注入 201 条事实（pinned + 早期 active + 后期 resolved），断言账本收敛到 `MAX_SESSION_FACTS`、pinned 与 40 条早期 active 关键事实全部留存、名额不足时优先挤掉 resolved（`tests/memoryStoreActions.test.ts`）。
- **待确认：淘汰方向注释与实现相反**：`factStore.ts` 两处注释与既有用例名均称「同级越旧越先淘汰」，实现与该用例断言却是「同级保留最早、越新越先淘汰」。仅影响账本超 160 时的取舍，0.6.x 全部真机跑批（18 / 24 条）未触发，本轮未擅自改动，需确认预期语义后统一（见 QA 报告第三节）。

### 移动端安全区、同步引导与发版瘦身（M2 / M3）

- **全局安全区与移动端适配**：`src/index.css` 定义 `--safe-top` / `--safe-bottom`，`TopBar`、`SessionsDrawer` 顶部、`Composer` 与 `Overlay` 底部统一消费安全区变量；`SyncModal` 离线同步码超出 2900 字符二维码上限时主动将「存为文件（推荐）」置为主按钮。
- **Rust Release 瘦身与 E2E 扩充**：`src-tauri/Cargo.toml` 补齐 `[profile.release]`（`opt-level = "s"` / `lto = true` / `codegen-units = 1` / `strip = true` / `panic = "abort"`）；`scripts/e2e-browser.mjs` 扩至 **15 步**（新增设置页连通性/回复字数控件校验与 375×740 移动端无溢出、顶栏/输入区不重叠校验）。
- **最终门禁实测**：`check:arch` 通过；`oxlint` 0 warning / 0 error；`tsc -b` 0 error；`npm test` **1,074 / 1,074**；入口 JS gzip **114.3 KB / 116.0 KB**；`bench:perf` 中位 **39.5 ms**；`npm run test:e2e` **15 / 15、0 page error**。

---

## [0.6.0] - 2026-12-15

### 记忆引擎 2.0（封存 / 账本 / 召回）

- **幕志封存与事实账本**：每 16 条消息由 `sealEpisode` 封存一幕不可变幕志，同步产出结构化 `SessionFact`（主锚点 / 别名 / 状态 / 来源）。
- **代码级防漏门禁修复**：锚点只在幕志散文里被顺带提及、没进结构化 `factsAdd` 时，旧逻辑视为「已覆盖」，导致该锚点永远入不了账本、幕志滚出常驻区后从提示词彻底消失（v0.6.0 探针真机实测复现）。现在只按 `factsAdd` 判定，缺卡强制补 guard 事实。
- **代码级状态推翻守卫**：模型漏发 `factsResolve` 时，「锚点 + 终结词同句共现」（失火 / 歇业 / 坍塌 / 取消……）自动结清事实，避免「客栈失火」永远停在 active。
- **嵌套引号扫描修复**：轨 A 扫描器旧正则会被外层弯引号吞掉内层直角引号（`“…「霜盐」…”`），导致锚点完全漏检；现按引号族分别匹配、重叠取更短内层。
- **常驻注入进入平台期**：`buildEverMemorySection` 只保留最近 2 幕 + 事实索引 / 命中详情，各段预算合计硬封顶；「锚点速览」在剩余预算内全量列出已入账主锚点词（active + resolved），保证锚点即使滚出上下文窗口、或已被结清，也确定性可见。
- **深层召回链路**：事实别名扩展查询串 + 往期幕志挑选 + BM25 命中窗口外消息；线上预取与提示词拼装共用同一链路。

### 长剧情探针与实测（LM Studio 真机；最终跑批 Qwen3-1.7B，对照 qwen4b）

- `scripts/dogfood-memory-probe.ts` 重写为双模式并调用应用真实新链路（`sealEpisode` + `buildEverMemorySection` + `retrieveRelevantHistory` + `buildPromptMessages`）：`--mode 60` 复跑原 4 暗号，`--mode 200` 覆盖 12 类事实 / 状态推翻 / 同义转述 / 平台期曲线。
- **mode 60（Qwen3-1.7B 全量 GPU）**：4 暗号提示词存活率 **4/4 = 100%**（0 真空、0 丢失），采样 10,498 → 10,199 → 10,652 字。
- **mode 200（Qwen3-1.7B）**：账本留存 **12/12 = 100%**；「铁锚客栈」第 80 轮推翻后 **resolved**；平台期峰值 **9,938 字 ≤ 10,500**；同义转述 **4/4** 全部经锚点速览命中。qwen4b 对照（修复前跑批）峰值 12,991 超线的口径讨论见 [`docs/qa/dogfood-v060-memory.md`](docs/qa/dogfood-v060-memory.md)。
- **mode 10k（Qwen3-0.6B，万轮压测）**：探针新增 `--mode 10k` 与每 500 轮检查点落盘；真机连续 10,000 轮、封存 1,250 幕、耗时 4 h 41 min；24 个埋点（原 12 条 + 每 800 轮一个追加暗号）账本留存 **24/24 = 100%**，推翻 **resolved**，平台峰值 **10,322 字 ≤ 10,500**（21 个采样点全在界内），同义转述 **4/4**；小模型自产 5 条额外事实不计入埋点口径，明细见 [`docs/qa/dogfood-v060-memory.md`](docs/qa/dogfood-v060-memory.md) 第七节。
- 跑批共暴露四个真实缺陷（霜盐真空 ×2、铁锚客栈推翻未生效、嵌套引号漏检、过度结清致锚点消失），均已修复并补回归测试。

### 工程收口与并入的原 v0.5.9 打磨项

- **首屏减重与字节预算门禁**：联机协议分层抽离 `roomCode.ts` / `roomShared.ts`；`SandboxFrame`（`MessageContent.tsx`）、场景音频（`sceneAudioPrefs.ts` / `sceneAudioRuntime.ts`）与本地地址判定（`localInference.ts`）按需加载/抽薄；新增 `scripts/bundleBudget.ts`（`npm run check:budget`），入口 JS gzip 从 122.0 KB 降至 **114.0 KB**（预算上限 116.0 KB）。
- **痛点修复与后台收敛**：修复 `extractRoomInviteFromUrl` 解析裸 `RM-` 邀请码返回 `null` 的缺陷；新增 `visibilityInterval.ts`，自动总结、自动精修卡、余额与峰谷价轮询在页面隐藏时暂停、回前台补跑；`App.tsx` 与 `ChatOverlays.tsx` 迁至细粒度 Store 切片；新增 200 轮延迟压测脚本与报告 [`docs/qa/dogfood-200-2026-12-15.md`](docs/qa/dogfood-200-2026-12-15.md)。
- **自建中转增强**：新增二合一 Cloudflare Worker（`workers/all-in-one-worker.js` + `wrangler.jsonc`）、`render.yaml` 部署模板及 `.github/workflows/relay-image.yml` 镜像构建工作流。
- **版本号与全量门禁**：版本号全位收口到 0.6.0（`package.json` / `package-lock.json` / `src-tauri/Cargo.toml` / `Cargo.lock` / `tauri.conf.json`，含 wix 版本）；oxlint 0 warning / 0 error；`tsc -b --noEmit` 0 error；单测 1,055 / 1,055；架构护栏通过；`buildPromptMessages` 中位 **41.0 ms**（红线 60 ms）；E2E 13/13、0 page error。Rust 侧 `clippy` / `test --lib` 本机无工具链，需 CI `rust-verify` 复跑。

---

## [0.5.8] - 2026-12-15

> **版本焦点：全链路中转站免 CORS、修复移动端/Safari 导出与软键盘遮挡、聊天热路径与大文件导入提速**

### 修复与优化
- **桌面端 / Android APK 全链路免 CORS**：升级 Rust 原生 HTTP 底座（`net_proxy.rs`）与 `nativeHttp.ts` 支持二进制响应（图片/音频 base64 还原）与 `FormData` multipart 上传；余额查询、向量记忆 Embeddings、生图/拉图、语音 TTS/STT 与更新检测全部接入 `nativeFetch` 并统一中转站 Base URL 规范化。
- **修复 8 处导出下载提前回收隐患**：抽离统一 `fileDownload.ts`（DOM 挂载触发 + 延迟 10 秒回收 ObjectURL + 跨平台非法文件名清洗），替换角色卡、世界书、存档备份、Markdown 剧本、离线同步文件与崩溃急救快照全部 9 处导出路径，避免 Safari / 移动端 WebView 静默失败或产出 0 字节文件。
- **移动端主聊天视口对齐软键盘**：主容器（`App.tsx`、`ChatView.tsx`）统一采用 `var(--app-vv-h, 100dvh)`，与弹窗视口逻辑一致，减少 iOS Safari / 移动端 WebView 弹软键盘遮挡输入框的问题。
- **聊天热路径与大文件导入提速**：顶栏（`TopBar`）、横幅（`Banners`）及聊天辅助 Hooks 迁离全量 `useAppStore()`，流式吐字不再每 48ms 触发顶栏与横幅重渲染；`parseImportFile` 正式接通 `parseImportTextAsync`（≥64KB 大文档/世界书自动移交 Web Worker 解析）。
- **发版门禁与边界测试补齐**：发版流水线新增按标签 `concurrency` 自动去重与 `check:arch` + `bench:perf` 门禁；前端单测增至 **987 项**（补齐更新器与酒馆角色卡 PNG/JSON 边界矩阵），Rust 单测增至 **25 项**，全端门禁与 13 步真浏览器 E2E 全绿。

---

## [0.5.7] - 2026-12-14

> **版本焦点：彻底解决第三方中转站拉取模型与直连失败问题（含桌面/安卓端原生免 CORS）**

### 修复与优化
- **桌面端 / Android APK 原生直连中转站免 CORS**：在 Tauri 端新增纯 Rust（`rustls`）原生 HTTP 代理命令（支持非流式 `/models` 与 SSE 流式对话），Windows 安装包、绿色单文件版与 Android APK 访问未开放 CORS 跨域头的中转站不再被 WebView 拦截，无需自建 Worker 代理即可直连；Web 端透明回退浏览器 `fetch`。
- **中转站 Base URL 智能兼容与 `/v1` 自动补全**：自动清洗误粘贴的 `/chat/completions`、`/messages`、`/models` 尾缀；当填写中转站根域名导致 `/models` 返回 404 或 HTML 控制台页面时，自动回退试一次 `/v1/models`，成功后自动把规范化的 `/v1` 地址写回配置，让后续聊天也一次跑通。
- **多协议模型列表与多格式兼容**：拉取模型列表现按所选协议发送对应鉴权头（OpenAI `Bearer` / Claude `x-api-key` + `anthropic-version` / Gemini `x-goog-api-key`），统一解析 `{ data }`、`{ models }`（自动去 `models/` 前缀）与纯数组格式；生图/语音模型拉取同步支持 `/v1` 回退与全局代理透传。
- **可读的错误诊断与引导**：设置页主接口、旁路模型与多媒体接口统一呈现结构化排查提示（区分 CORS、缺 `/v1`、返回网页 HTML、401/403 鉴权与协议错配），支持一键补 `/v1` 重试，并隐藏桌面端/生产环境下无效的 `/__llm_proxy` 按钮。
- **测试**：前端单测增至 **896 项**，Rust 单测增至 **20 项**（含 `net_proxy` 协议/头过滤/重定向/超时校验），`check:arch` / `oxlint` / `cargo clippy` / 13 步真浏览器 E2E 全绿。

---

## [0.5.6] - 2026-12-14

> **版本焦点：全链路提速、界面减负、M2 媒体去重与可靠性收口**（含 v0.5.5 全部新特性：新手教程、聚光灯分角接力、导演 2.0、跨存档记忆 2.0、环境声景与外部平台模组适配）

### 性能与存储优化
- **流式吐字更顺滑**：拆分应用全局状态订阅粒度（`Actions / Config / Entities / Sessions / SessionMeta`），流式回复刷帧不再拖累侧栏、后台任务与重型弹窗一起重渲染。
- **跨端同步媒体哈希去重（M2 收口）**：多端同步时按 `media://sha256/<hash>` 协商去重，对端已持有的立绘、头像与配图不再重复传输，只补传缺失分片，大幅减少带图同步体积并向后兼容旧包。
- **OPFS 本地媒体池保守 GC**：支持后台限流清理孤立媒体分片（带撤销窗口保护集，防误删），长期游玩不再持续堆积本地磁盘占用。
- **大包解析与加解密移入 Web Worker**：≥64KB 的 ChaCha20 加密/解密（Transferable 零拷贝移交）与大存档文档解析自动走后台 Worker，消除手机与低端机同步/导入掉帧。

### 体验与可靠性修复
- **界面渐进式披露**：全新用户默认精简顶栏与状态栏，已启用玩法（跑团 / 舞台 / 联机 / 剧场等）自动显露，设置导航补充清晰分组，支持一键切换「精简 / 全部工具」。
- **修复深链入房被教程遮挡**：通过 `#room=` / `#sync=` / `#pair=` 邀请链接首启或已有弹窗打开时，新手教程不再强行盖在最上层挡住入房/同步流程。
- **三端中转协议对齐与加固**：新增 Cloudflare Worker / Vite 局域网 / Python 自托管三端统一契约测试，同步修齐路径穿越校验、413 超大载荷状态码与 Python HTTP/1.1 keep-alive 提前返回连接错位问题。
- **全栈工程门禁收口**：全仓库清零超千行单体文件与架构豁免；新增千楼长剧情性能基准（`npm run bench:perf`，千楼提示词组装 < 40ms）；CI 接入架构护栏、Rust 单元测试与 `cargo clippy` 零告警门禁，**858 项前端单测 + 13 项 Rust 单测 + 13 步真浏览器 E2E 全绿**。

---

## [0.5.5] - 2026-12-13

> **版本焦点：长线跑团的「记得人、记得事」+ 新用户零门槛上手**

### 新增
- **新手教程**：首次启动自动弹出六步引导（接模型 → 选角色 → 世界书 / 长期记忆 → 导入导出 → AI 管家体检），跳过或走完不再打扰，「设置 → 关于」可随时重看。
- **AI 管家「推荐开启」清单**：按当前配置现算还能开启的实用功能（接口、自动摘要、空闲精修、自动朗读、排版规则、世界书等），只列未开启项，支持一键跳设置或直接打开开关，全部开好后显示「都开好了」。
- **聚光灯分角接力（`relayMode`）**：多人同场时每轮挑出 1–2 位真正需要开口的角色单独生成短气泡——@点名 / 对话直接指向者优先，其次照顾连续 3 轮以上沉默的配角，全场刚开过口时不硬凑台词；可选小模型旁路，失败 / 非法结果自动回退规则。
- **异构多模型导演 2.0**：每个角色可单独绑定接口配置档；发言前可先输出仅自己可见的 1–2 句动机与局势判断（私密内心独白）；整场戏按计划轮数推进「日常 → 伏笔 → 冲突 → 高潮」节奏。
- **长线配角自动唤醒**：`pickActiveCast` 升级为带提示的排序引擎（场上角色、最近消息提及、离队待办、记忆里的未解悬念加权），活跃配角上限 5 名，旧调用不传 hints 时行为不变。
- **离队去向与返程约定（`pendingTasks`）**：世界演化可写入「角色暂离去做什么、预计何时回来」，提示词独立成段提醒模型到点自然带人回来，归来后自动销账；整包导入时按角色名把待办重绑到新 id。
- **跨存档记忆 2.0**：跨存档共享区分「世界观共享记忆 / 往事 / 平行线参考背景」，未来时间线硬屏蔽防剧透并记录原因，最多 4 个候选、总预算 2600 字；新增「本轮实际注入 / 未注入屏蔽」明细与 chronicle 截断提示；存档可填纪年序数与时期标签作为时间线锚点。
- **环境声景层**：独立于 BGM 的第二音轨，雨声 / 壁炉 / 风声 / 酒馆真实录音双声部循环，按世界状态的天气与地点自动切换，音量互不影响。
- **外部平台模组包适配**：工坊可直接安装 SillyTavern / TavernAI V1、V2/V3 角色卡（含卡内 `character_book`、正则脚本）与独立 Lorebook JSON，统一转成标准 `.starlorepack` 走既有安装 / 版本检测 / lint 链路。
- **《潮汐之下》内置预设**：一本世界书 + 导演卡 + 7 位 NPC + 玩家面具组成完整开团环境，新装设备打开即可开团；同步提供可分享的 `.starlorepack`（含正文清洗正则与只读状态栏扩展）。

### 修复与优化
- **长剧情记忆稳定**：折叠摘要的 `shareable` 取交集避免把不愿共享的内容带进归档；分支回溯时正确清空 / 深拷贝未来世界状态，父子存档不共享引用。
- **界面整合**：账户余额与峰谷定价合并为一卡并置底；发现页去掉已过时的示例包标签页，改为纯工坊流；设置页宽屏与空态文案打磨。
- **BGM 播放内核重构**：场景 BGM 解析与环境声景分层管理，减少重复实现。
- **时间线输入体验**：纪年序数 / 时期标签改为本地草稿，输入负数与带空格标签不被打断，失焦才落库；共同角色统计按 id 去重。
- **持久化健壮性**：脏时间线字段（字符串、NaN、纯空白）在读取存档时彻底清除，合法值无损保留；旧存档继续兼容。
- **离队归队链路加固**：小模型常把世界补丁写成多个相连 JSON 对象，旧解析器只取第一个会静默丢弃 `pendingTasksAdd / pendingTasksDone`（待办建不起来或永不核销）；现全量提取合并（先到优先、数组按内容去重并集、坏对象跳过），并补 5 条回归单测。世界演化提示词同步明确「角色已回到现场必须输出 `pendingTasksDone` 核销」。真机探针（gemma-4-12b-it）六项判定全绿：待办建立 → 提醒段注入 → activeCast 提前唤醒 → 自然归来 → 核销 → 提醒清除。

### 测试
- 新增覆盖聚光灯、导演 2.0、待办生命周期、跨存档共享、外部包适配、新手教程、AI 管家推荐、活跃配角唤醒、记忆引擎 2.0、万轮压测等测试；全量 **1060 项测试通过**（含边界专项 149 项），oxlint / tsc / 生产构建 / E2E 13 项 / CSP 冒烟全绿；Android arm64 APK 本地出包并通过 `apksigner` 验签（versionName 0.6.0，native-code arm64-v8a）。

---

## [0.5.1] - 2026-12-13

### 新增
- **一次配对 · 多端自动同步（异步 + 准实时）**：在「同步弹窗」新增设备配对卡片，生成 `SLP-...` 配对码或 `#pair=` 链接绑定多台设备后，每台设备独立写入自己的 `R<pairId>#d/<deviceId>` 加密槽位，双方在线每 12 秒及切回前台准实时拉取，离线时保留 7 天异步接力，自动保留各自本机 API 与语音设置；含图超 11MB 时自动降级纯文字同步，避免 413 卡死。

### 修复与优化
- **同步安全与合并语义**：`inheritApiSecrets` 增加同协议校验并拦截 `lm-studio` / `ollama` 等占位 Key 跨地址继承导致 401；世界书、面具与扩展在智能合并模式下改为按时间戳保留较新版本。
- **关系图谱细节修复**：图例明确标注「知情共现（私密/迷雾）」；设定边按名字长度降序匹配并屏蔽已命中片段、过滤 `旅人们` 复数后缀与英文词边界；同一对节点间多条边自动法向平行偏移防重叠；同名角色好感边优先匹配本场登场卡。
- **移动端安全区**：聊天输入栏底部补齐 `env(safe-area-inset-bottom)`，防止 iPhone 手势条遮挡。

---
## [0.5.0.1] - 2026-12-13

### 新增与接通
- **清空全部本地数据入口**：「设置 → 同步与关于」新增二次确认「清空全部本地数据」按钮（调用 `clearAllSnapshots`），重置本地存档与配置并刷新页面。
- **角色卡精修读取剧本上下文**：`refineCharacterCard`（含后台自动优化）接入当前存档的 `plot` 与地点信息，减少精修脱离当前剧本背景的情况。
- **开场白徽标**：消息列表真实首条开场白展示「开场白」徽标。
- **离线压缩码文件互通**：支持「存为文件」导出 `.txt` 及「从文件读取」导入，跨端免粘贴 1.2 万字符。

### 体验优化
- **关系图谱**：无关系边时给出「关系边不足」说明，「未匹配设定」支持点击展开查看具体角色与原文。
- **宽屏设置布局**：设置弹窗在宽屏下放宽至 `max-w-6xl` / `max-w-7xl`，接口页自动双栏排布。
- **导入默认安全策略**：同步码导入默认改为「智能合并 + 保留本机 API/语音设置」，选择全量覆盖时需二次确认。
- **角色舞台空态**：未配置差分立绘时在舞台主体给出「配置差分立绘 / 3D 模型」主操作按钮。

---
## [0.5.0] - 2026-12-13

> **版本焦点：长剧情不崩 + 熟人零门槛带团**

### 新增
- **熟人零门槛一键入房**：房主端新增「复制邀请链接」，将邀请码与可选自建中转一并写入 URL fragment（`#room=...&relay=...`，不经服务端日志）；好友点开链接（或直接把链接粘贴进输入框）即可自动打开面板、填入房间码与中转地址，填昵称直接进房。
- **联机面板内置自建中转配置与测速**：无需跳转设置页，在房间入口即可填写自己的 Cloudflare Worker / Docker / Python 中转并一键探测连通性；同时提供 [docs/deploy-relay.md](docs/deploy-relay.md) 及 `server/Dockerfile`、`docker-compose.yml`、`starlore-sync.service`、`nginx-sync-relay.conf` 一键部署模板，避免所有房间集中在默认服务器。
- **当前存档内聊天记录检索**：顶栏新增「搜索聊天记录」入口（窄屏与「更多」菜单同步可达），展开查找栏后输入即搜——基于展示态文本匹配，命中的消息在正文里以 `<mark>` 高亮，并显示「第 x / y 条 · 共 N 处」；Enter / Shift+Enter 或上下按钮在命中消息间循环跳转，复用剧情图那套 anchor 渲染窗口定位，跳到很早的消息也不会为整段历史挂载 DOM。检索严格限定在当前存档内：不跨会话、不落盘、不改写任何原文。
- **存档面板搜索框增强**：原搜索只匹配存档名与角色名，现在同时匹配消息正文；靠正文召回的会话在列表里带「N 处命中」徽标，点击后带着该关键词直接打开当前存档的查找栏。

### 修复与稳定
- **长剧情防崩与防偏离**：角色自动演化（`cardRefiner`）保护手写暗线与核心设定、拦截「暗线尚未展开」类覆盖借口并剥离混入性格的一次性事件；RAG 召回区块增加防重复提示；修复关系图谱（`StoryGraphModal`）力导向布局被无关边拉偏及连线无 `stroke` 隐身的问题；兼容带 `{ version, state }` 外壳的整包备份 JSON 导入。
- **联机房间可靠性**：修复断线重连 / 移交后角色认领丢失、跨端时钟偏差误踢、Host `sendDirective` 不可达、跨存档回合串播及 12 小时房间通道自动过期清理。

### 测试
- 新增 `tests/chatSearch.test.ts` 5 项：匹配区间与重叠计数、大小写不敏感、高亮片段切分、按消息聚合与总处数、上下文片段折叠、标题 / 角色 / 消息三路召回过滤。

---

## [0.5.0-alpha.1] - 2026-12-12

> **alpha 预览版**：聚焦「可审视 + 可同场」两条主线（M1 / M3）。OPFS 媒体池 GC、同步哈希去重与前端继续瘦身（M2）、断线重连等仍属后续里程碑，不在本版本内。

### 新增
- **关系图谱可视化（M1）**：新增纯逻辑层 `src/utils/relationGraph.ts`，把角色卡人际关系原文、好感变量快照、消息发言人 × 知情范围共现聚合成一张关系图；`StoryGraphModal` 新增「关系」标签页——手写 SVG 力导向布局（无第三方图库），超过 30 节点自动退化为分组列表；支持按角色筛选（含图例与孤儿引用计数）、点击节点查看该角色的好感汇总与关系列表，证据消息可一键「定位」跳回原文。设定边携带 `relationships` 原文，不做 NLP 抽取；被战争迷雾隔离的单向关系以虚线表达。旧存档（v0.4.2 及更早）字段缺失时按空账本处理，无需迁移直接出图。
- **联机同房跑团（M3 主体）**：邀请码（`RM-<房间>.<密钥>`）建房 / 加入，DM 与玩家双上下文成员表；玩家指令上行进入 DM 收件箱，可「填入输入框」继续；房主可一键移交控制帧给任意成员接管。房间协议扩展 `room:read` 沙盒权限，世界账本演化只在房主端执行。

### 变更
- **战争迷雾协议层隔离**：`visibleToCharacterIds` 进入联机同步载荷，guest 侧按知情范围过滤，被隔离消息不再对无权限角色可见；`room:read` 成为独立扩展权限。

### 修复
- **Windows MSI 打包**：预发布版本号 `0.5.0-alpha.1` 含非数字标识，会被 WiX（MSI）拒绝；为 MSI 单独指定数字版本 `bundle.windows.wix.version = 0.5.0.1`，应用版本、产物命名与更新通道仍保持 `0.5.0-alpha.1` 语义。

### 测试
- 新增 `tests/relationGraph.test.ts`（7 项）与 `tests/relationGraph.boundary.test.ts`（11 项）：共现归一化、权重 clamp、孤儿引用、空会话、设定原文透传、脏 id 解析、冻结入参一致性等。
- `tests/relayHost.test.ts` / `tests/roomProtocol.test.ts` / `tests/extensionRegistry.test.ts` 扩充双上下文与权限用例。
- E2E 扩到 13 步：新增关系标签页筛选与证据跳转（11b）、双浏览器上下文经真实 HTTP 中转联机全链路（13）；设置 `E2E_RELAY_URL` 可直连 Cloudflare Worker 做真网压测。

---

## [0.4.2] - 2026-12-12

### 新增
- **接话选项：卡壳时让 AI 给三条候选**：每条 AI 回复的操作条新增「帮我想几条接话」，按当前剧情产出三条玩家视角的候选（台词 / 动作），以胶囊贴在输入框上方；点一条只填进输入框，改完再发，不会自动发送。不满意可「换一批」；离线演示或没配接口时给三条示例候选并标注来源，请求失败显示可重试的降级文案。默认跟随主接口，配了旁路小模型即可在「旁路模型」里把「接话选项」任务分给小模型（新增 `replySuggest` 任务分档）。
- **消息操作条可自定义（显隐 + 排序）**：「模型与引擎 → 界面与正文 → 消息操作条」里勾选要显示的按钮，拖动行或按 ↑ ↓ 调整顺序（继续写、接话选项、重新生成、朗读、配图、知情范围、编辑、复制、分叉、删除等）。偏好存入 `actionBarPrefs`，随存档导出与多端同步；「恢复默认」一键还原。脏数据由 `stateNormalizer` 统一收敛。
- **继续写常驻入口**：操作条固定提供播放按钮，任意一条 AI 回复都能从断点接着往下写；被长度上限截断时保留「回复被长度上限截断」提示，但不再单独挂按钮。

### 变更
- **移动端适配**：消息操作条按钮在窄屏自动换行，不再撑出横向滚动；接话胶囊支持两行内折行并限高滚动，长候选不会把消息区挤没；设置里的操作条列表在手机上隐藏说明文字，只留勾选框、名称与箭头。

### 测试
- 新增 `tests/messageActionBar.test.ts` 11 项：默认顺序与旧版一致、脏数据回落、未知/重复 id 收敛、显隐与上下移动、拖拽下标夹取、接话提示词与候选解析（编号 / 引号 / 代码围栏 / 限长 / 去重）、离线兜底候选。
- E2E 增加两步：9e 校验「继续写」常驻播放按钮与接话入口（候选或降级提示，点选后只填入不发送），9f 校验操作条拖动属性齐全、隐藏「编辑」后消息下方不再渲染该按钮且偏好落盘。

---

## [0.4.1] - 2026-12-12

### 性能
- **长对话滚动与流式输出不再掉帧**：流式分片只定位并复制当前会话里的那一条消息，正文没变时直接复用原状态；说话人与隔离消息统计合并为一次扫描并延迟到空闲时计算；地点卡只在展开时解析历史地点标记；屏幕外消息用 `content-visibility` 跳过排版与绘制。
- **加载更早消息不再跳位**：插入历史后按高度差回填滚动位置，眼前那条消息保持不动；剧情图「定位到这条」只渲染目标前后各 20 条并提供「回到最新消息」，不再为一条旧消息挂载整段后续历史。

### 修复
- **检查更新在移动网络下报「连不上更新服务」**：`api.github.com` 在部分移动网络/境内网络不可达，而原实现超时只有 6 秒且无兜底。现在主通道超时放宽到 12 秒，失败后自动回退到 jsDelivr 上的版本清单，并按固定产物名拼出各平台下载直链；「关于」页新增「打开 Releases」按钮，失败提示写明可能原因。CDN 兜底按 `silent` 处理，不会凭空弹更新提示。jsDelivr 对分支文件有缓存，发布后最迟约半天内可读到新版本号。

### 测试
- 新增 `tests/chatHistoryView.test.ts` 4 项：最近窗口、跳转窗口边界、非法目标回退、向前扩展。
- `tests/sessionVariables.test.ts` 增加流式更新引用稳定性用例：其他会话与其他消息保持原引用，目标不存在时状态不变。
- E2E 扩到 12 步：注入 260 条长会话，验证首屏只渲染最近一页、加载更早后视口顶部消息不跳动、可收起至最近 50 条。

---

## [0.4.0] - 2026-12-11

### 新增
- **两段式内心独白（导演 2.0）**：开启后，当前角色发言前先单独写 1–2 句只有自己知道的动机与判断，再据此生成正文。独白只作为本次发言的隐藏上下文，不进入其他角色上下文；气泡下方可折叠查看。可在「设置 → 接口 → 进阶参数与自动化」中开启（默认关闭，会多一次模型调用）。
- **沙盒桥接 API v2**：在严格 CSP 下向卡片与扩展暴露只读的 `window.Starlore.getWorldState()`、`getCast()` 与 `onTurnEnd(cb)`，均需 `session:read` 权限；卡片拿到的只是快照，改不动主站存档。
- **世界账本自动演化**：每轮回复落库后，模型（或旁路小模型，任务名 `worldEvolve`）只输出这一轮真正发生变化的增量，自动更新地点、时间、天气、在场人物与关键物品，不再只靠手动编辑。演化失败/超时静默跳过，不影响正文；可在「设置 → 接口 → 进阶参数与自动化」关闭（默认开启）。
- **声景 2.0 混音**：`bgmPlayer.ts` 新增独立于 BGM 的环境白噪音层（雨声 / 壁炉 / 风声 / 酒馆，全部本地实时合成），带独立音量与偏好持久化，并按世界状态里的天气 / 地点自动切换音色；在「设置 → 媒体 → 环境声景」里单层音量与总音量分开调。
- **Discover 模组工坊**：订阅源支持 `packs` 索引，可直接安装 `.starlorepack`（内联包或下载地址）；带语义化版本检测（新包 / 可更新 / 已最新 / 本地版本更高）与硬件预设向导（8G 显存本地档 / 云端省流档一键套用）。
- **一键反馈 + 脱敏诊断**：「设置 → 关于 → 反馈与诊断」与接口报错弹窗新增「反馈问题 / 提建议」和「复制脱敏环境信息」：标题自动带版本号与平台，诊断只含版本、平台、浏览器、协议、模型名与开关状态，严格剔除 API Key、接口地址与聊天内容。无外网时自动降级为复制完整反馈模板，并支持导出 `.md` 离线保存。

### 修复
- **重抽「最早产生变量的那条回复」时好感重复叠加**：变量基线改为只取该消息之前的快照；本场第一条带变量回复重抽时从零重算，不再把它自己的旧值当基线（表现为越抽好感越高/越低）。导入变量或续写等场景仍沿用存档最新值。
- **删除消息后 6 秒内撤销，好感停在回退值**：撤销插回消息时会同步把存档变量恢复到「最后一条带快照的消息」，界面与提示词立即一致（好感变化记录原本就由消息快照推导，撤销后自动恢复）。
- **侧边抽屉内容超高时拖不出来**：`Drawer` 之前没有滚动容器，世界账本等面板内容超过一屏后底部（好感度记录、操作按钮）被直接裁掉。现在抽屉主体是独立滚动区（`min-h-0 + overflow-y-auto`）并补上内边距；存档抽屉保持全高 flex 布局不受影响。
- **世界账本新增行在窄屏溢出**：「世界标记 / 关键物品」的输入行改用网格分列，不再被输入框自带的 `w-full` 撑出卡片、裁掉「添加」按钮。
- **窄屏气泡与卡片防溢出**：气泡对长英文串 / URL 强制换行，关键物品胶囊与卡片标题在窄屏自动折行。
- **手机比例适配**：9:20（360×800）与 3:4（600×800）下聊天页、抽屉与世界账本均无横向滚动。
- **「重复惩罚」此前从未真正生效**：旧实现统一发 `repetition_penalty`，而 llama.cpp / LM Studio / Ollama 认的是 `repeat_penalty`，未知字段被静默忽略——设置里写着 1.05，实际等同关闭。现在按后端分派字段名，并补上回看窗口（`repeat_last_n`）、`presence_penalty` / `frequency_penalty`，llama.cpp 额外启用 DRY 采样器（专治整句整段复读）。
- 新增「抗复读强度」三档（关 / 温和 / 强，默认温和）：按后端映射成各自支持的字段，选「关」时一个惩罚字段都不发。
- 新增「采样后端」选择（自动 / llama.cpp / LM Studio / Ollama / vLLM / 云端），自动按端口识别，识别错可手动指定；面板实时显示当前实际发送的字段。
- `min_p` 传 `0` 现在会真正下发（Qwen3 官方要求关闭），不再被当作「未设置」跳过。

### 测试
- 新增 `tests/samplingParams.test.ts` 12 项：截获真实请求体验证四种后端的字段名、云端零方言字段、档位映射、手动覆盖优先级。
- 新增 `tests/worldEvolve.test.ts` 7 项（提示词组装、代码围栏 JSON 解析、角色名映射、脏数据收敛、离场替换），`stageBgm` 扩 4 项声景用例，`discoverFeed` 扩 5 项模组包/版本/硬件预设用例。
- 新增 `tests/feedback.test.ts` 6 项：脱敏字段白名单（含密钥/地址/聊天内容不泄露断言）、Issue 链接预填、离线完整模板与导出文件名。
- E2E 补全为 11 步：第 4 步先清空接口地址以保证离线判定可复现（本机开着在线服务不再误判），新增 VN 舞台、模组体检标签页、战争迷雾私密发言三组用例，以及 9:20 / 3:4 两种手机比例的横向溢出回归。

---

## [0.3.13] - 2026-12-11

> 版本策略：`silent`（静默更新，不打扰正在使用的人）。

### 修复
- **流式等待上限不再是写死的 45 秒**：过去首字到达前与出字以后共用同一个 45 秒空闲判定。核显/低配跑本地模型时，加载模型加长提示词预填充经常超过一分钟，一个字还没吐就被当作「卡死」截停。现在拆成两个可调上限：
  - **首字等待上限**：默认 120 秒（原 45 秒），判定从发出请求到收到第一个字（含思考过程）；
  - **字间空闲上限**：默认 45 秒，判定已经开始出字后两个字之间允许的最长间隔；
  - 都在「设置 → 接口 → 流式等待上限」里，填 `0` 表示一直等、只靠手动停止；
  - 与接口配置档一起保存，本地档可以放宽、云端档保持严格，不用来回改；
  - 超时提示会写明当前上限、去哪里调，并说明「已写出的内容会留在气泡里，不会丢」；
  - 首字等待超过 8 秒时气泡会显示「已等 N 秒」，长预填充不再看着像卡死。

### 安全
- **外来剧本的外链默认拦截**：模型输出的状态栏卡片（以及侧栏扩展）现在跑在带 CSP 的沙盒 iframe 里，`connect-src 'none'`、`img-src/font-src` 只放 `data:`/`blob:`，别处的图片字体脚本一律不发请求。卡片真要用外链装饰时，卡片上方会出现「这一张引用了 N 处外部资源」的提示，点「允许加载」后按域名记住，同一域名不再重复打扰。
  - 即使放行，`connect-src` 仍为 `none`：能拉图片，不能用 `fetch`/`XHR` 把会话变量拼进 URL 批量外发。
  - 拦截与放行都只影响那个 iframe，主界面本来就没有 `innerHTML` 注入点。
- **导入角色卡不再自动启用卡内正则**：`extensions.regex_scripts` 过去按 `disabled !== true` 判定，等于卡作者写什么就立刻生效，能在显示层任意改写正文（包括插入一段 HTML）。现在一律以 `enabled: false` 导入，导入提示里写明「默认未启用」，由用户在「正文显示」里自己开。
- **卡内外链立绘不再导入**：V3 `assets[].uri` 只接受 `data:`，`http(s)` 一律丢弃并在导入提示里报数量。外链立绘会让浏览器在打开卡片、切表情时向卡作者的域名发请求，等于把 IP、时间与使用情况送出去；需要的话可以手动填地址，那属于你自己的选择。
- **同步码不再携带接口密钥**：导出时会清空 `apiKey` / `proxyToken` / `embeddingApiKey`、旁路模型密钥、各配置档密钥，以及生图与语音的密钥；接收端用本机同配置档的密钥补回，所以既不会把 key 传出去，也不会因为收别人的包把本机 key 抹掉。
- 外链头像统一 `referrerPolicy="no-referrer"`，老存档里已有的外链立绘至少不外带 referer。

### 文档
- 手册新增「外来剧本 / 角色卡的安全边界」，说明哪些属于内容层风险、哪些被沙盒挡住、以及三个新开关的行为。

### 测试
- 新增 `tests/cardSecurity.test.ts`：覆盖默认 CSP 与外链探测（纯文本里的网址不算）、CSP 注入位置、域名授权记忆、外链立绘丢弃、卡内正则默认关闭、同步密钥剥离与本机补回。
- 新增 `tests/streamTimeout.test.ts`：秒数收敛（缺省/脏值/`0=不限`/上下限夹取）、默认值与自定义值透传、旧存档与各配置档载入时的补齐、超时文案；另有两例真实 SSE 卡流——首字前卡住用「首字上限」截停、出字后卡住切到「字间上限」且已生成内容不丢。全量 416 项通过。
- 新增 `scripts/sandbox-csp-check.mjs`（`npm run test:csp`）：真实浏览器里跑对照组实验——不带 CSP 的卡片发出 4 个请求全部命中，带 CSP 的 0 个；放行模式下图片/样式照常加载、`fetch` 仍被拦。

---

## [0.3.12] - 2026-12-11

本版以 `silent` 策略发布：修掉长剧情下「摘要被截断 / 早期剧情被跳过」的老问题，摘要字数上限也交给你自己调。

### 新增
- **摘要字数上限可自行调整**：「剧情记忆」面板新增滑杆（1200–6000 字，默认 3000）。调大能记住更多细节，但每次生成都会多带 Token；调小更省上下文。五段标题始终保留，超出部分按比例裁剪；模型提示词里的目标字数、`max_tokens` 预算、折叠早期摘要的上限都会跟着这个设置走。
  - 配置项 `apiConfig.summaryCharLimit` 会随接口配置档一起保存；旧存档或脏数据在载入时自动收敛到合法区间，不会因为手改 localStorage 把摘要撑爆或压没。

### 修复
- **剧情总结不再写到一半被截断**：`summarizeSession` 原先固定 `max_tokens: 1400`，但摘要输出上限是 3000 字，且提示词要求「旧摘要必须保留」——从第二次总结起预算必然不够，输出被 `finish_reason=length` 掐断。
  - 输出预算改为按旧摘要长度动态计算（2600–4096 token，上限对齐 GLM / Qwen 这类单次输出 4096 的接口），并在提示词里明确「全文 2000 字以内、每段 3–6 条短句」。
  - 非流式请求 `requestChatCompletion` 之前直接丢弃 `finish_reason`，被截断的摘要会被当成正常结果写进长期记忆。现在会把结束原因回调给调用方：命中 `length` 时自动扩容重试一次，并附带「必须压短、五段齐全」的补充要求。
  - 重试后仍被截断时，丢弃残缺的末段（半句话不进长期记忆），自动总结与手动总结会分别提示「已尽量精简」。
  - `parseSessionSummary` 末尾的 `slice(0, 3000)` 改为按行/句号边界裁剪，不再把标题或句子劈成两半、也不再整段丢掉【世界变化】。
- **摘要截断量不再随机**：反馈显示「每次截断的部分不一，有时截很多有时截一点」。根因是模型单次输出长度本身在变（思考型模型的推理也占输出），命中上限的位置自然每次都不同；超长时又从开头硬切，切点落在哪一段也随内容浮动。
  - 新增「缺段补写」：主请求被截断时先扩容重试，仍缺段则把已写好的段落 + 新剧情一起发回，只请模型补写缺失的标题（最多两轮），补回后按五段顺序合并；补写没有进展就立即停止，不无限烧钱。
  - 新增 `fitSummarySections`：超长时按各段实际长度**按比例分配字数预算**后分别裁剪，五段标题永远齐全、总长稳定在 3000 字附近，不再出现「这段全没了、那段被砍一半」。
  - 每段都切在句号/换行边界，杜绝半句话进入长期记忆；模型重复输出已有段落时会自动去重。
- **长期记忆改为按时间顺序增量推进**：原来把待总结的整段区间一次性标记为「已总结」，但 9000 字预算装不下时会从最新往回取、丢掉更早的消息——这些消息既没进摘要，也不会再被总结，属于永久丢失。
  - 现在从最旧一条开始按顺序喂模型，只把水位（`toIndex`）推进到真正读过的位置；剩下的留到下一轮继续，区间首尾相接、不跳段。
  - 空消息与纯省略号不喂模型，但水位照常推进，避免卡住后面的剧情；`pendingSummaryStats` 新增 `firstIndex`，跳过开头的空消息后水位才不会算偏。
  - 自动总结会在提示里告知「已总结 N 条，还有 M 条待总结」，批量导入长剧情后自动连跑几轮追上进度；手动总结同样提示剩余条数，可再点一次继续。
  - 「重总结最近 12 条」仍覆盖到最新一条（旧摘要本就包含到末尾），不会因为区间变短而抢不到「最新摘要」的位置。
- 手册新增「排错：剧情总结被截断 / 摘要没写完」条目，并补充增量总结的说明。

### 测试
- 新增 `tests/summaryTruncation.test.ts`：覆盖预算随旧摘要增长与 4096 上限、按行边界裁剪、截断末段丢弃、命中 `length` 后扩容重试与二次仍截断的标记。
- 新增 `tests/summaryIncremental.test.ts`：覆盖超预算批次只覆盖最旧消息、下一轮从水位接续、占位消息推进水位、多轮增量区间首尾相接覆盖全存档、`firstIndex` 跳过开头空消息。全量 386 项单测通过。
- 新增 `tests/summaryCompleteness.test.ts`：覆盖任意一段超长时五段仍齐全且总长贴近预算、段内不出现半句话、超长输出解析后不丢段、缺段自动补写与补写无进展时干净退出、用户自定义上限端到端生效。全量 395 项单测通过。

---

## [0.3.11] - 2026-12-11

本版以 `silent` 策略发布：做了一轮全功能边界测试，并修掉 4 个由边界用例暴露出的真实缺陷。

### 修复
- **损坏存档不再导致启动白屏**：`characters` / `worldbooks` / `personas` 被外部工具改成非数组时，归一化会直接 `existing.map is not a function` 抛错。现在先收敛成合法数组再合并内置预设。
- **摘要区间不再出现负索引**：`normalizeSummary` 对 `fromIndex` / `toIndex` / `messageCount` 统一收敛为非负整数，避免脏数据把「待总结区间」算反。
- **地点登记不再产生垃圾词条**：`【新地点：】` 曾被登记成名字是「：」的地点；`【新地点：|描述】` 会把描述错当成名字。现在空名直接丢弃，首字段为空也不再错位取值。
- **同一段文本里先写后读变量可生效**：`{{setvar::hp::10}}{{getvar::hp}}` 原本读不到刚写入的值（多条 replace 串行导致顺序错乱），改为单遍按出现顺序求值；`addvar` / `incvar` / `decvar` 同样受益。

### 测试
- 新增 4 个边界测试文件，覆盖同步链路（无 `crypto.subtle` 全链路、密文损坏/截断/篡改、基准丢失、空增量、删除集合、换通道、连续多轮增量）、存档归一化、接口配置档、好感度数值与档位分界、提示词预设清洗、上下文预算极值、NPC/地点标记解析、正文规则 ReDoS、宏替换、厂商识别与余额格式化。
- 全量 376 项单测通过，TypeScript 0 错误、oxlint 0 警告、生产构建成功、浏览器 E2E 7/7 且 0 页面错误。

## [0.3.10] - 2026-12-10

本版修复自托管 http 站点上的摘要崩溃，并以 `notice` 策略推送客户端更新提示。

### 修复
- **http 个人站不再报 `Cannot read properties of undefined (reading 'digest')`**
  - 问题自 v0.3.6 引入：星语模组包的媒体去重与同步增量哈希直接调用 `crypto.subtle.digest`，而 `crypto.subtle` 只在 https / localhost 等安全上下文存在，用 `http://<host>/rp/` 访问个人站时该对象为 `undefined`。
  - 新增 `src/utils/sha256.ts`：优先使用原生 Web Crypto，缺失或异常时自动回退到纯 JS SHA-256（与既有 ChaCha20 兜底思路一致）。模组包与同步链路共用该实现，密钥处理逻辑不变。
  - 新增 4 项回归测试，覆盖标准摘要向量、中文/多分块与 Node 实现对齐、无 `crypto.subtle` 环境回退，以及该环境下模组包媒体去重仍正常。全量 299 项测试通过，类型检查、lint、构建与浏览器 E2E 7/7 均无错误。

## [0.3.9] - 2026-12-10

本版聚焦**多接口配置档**：同一台设备可以并存多套 DeepSeek / OpenAI 兼容接口（不同中转、不同 Key、不同模型），一键切换，不再「有多个却只能用一个」。

### 新增与优化
- **接口配置档**
  - 「接口与模型 → 接口连接」顶部新增配置档切换条：可「另存为新档」「重命名」「删除」，并在下拉框中直接切换。每档完整保存协议、Base URL、Key、模型、代理、采样参数与旁路配置。
  - 编辑任意接口参数会自动回写当前档位；切换档位时先保存当前修改，再整组载入目标档位，多个 DeepSeek / OpenAI 中转之间来回切换互不污染。
  - 切换后自动清除上一接口的模型列表与状态提示，避免串台；余额提示仍按接口地址校验，不会把旧接口的余额显示到新接口上。
  - 旧存档首次启动自动生成「当前配置」档位；配置档随既有 JSON 导出、同步包、原生保险库与 OPFS 一起持久化，密钥仍只保存在本机。

### 兼容性
- 运行时代码仍只读顶层 `apiConfig`，旧配置、同步协议与 API 请求格式均未变化；旧版客户端可正常读取新版导出的存档（忽略配置档字段）。
- 新增 `tests/apiProfiles.test.ts`（8 项）与一项真实浏览器端到端用例（另存 → 切换 → 刷新持久化）。全量测试 295 项通过，类型检查、lint、构建与 E2E 7/7 均无错误。

## [0.3.8] - 2026-12-10

本版聚焦**总结稳定性与多厂商兼容**：修复第三方中转（如 DeepSeek 1017）因思考开关参数不对、以及模型输出格式变化导致的「长剧情摘要未按要求返回」问题，并把关闭思考参数从 DeepSeek 专项扩成覆盖主流厂商的通用方言策略。

### 修复
- **摘要不再因模型输出格式误判失败**
  - `sessionMemory.ts` 的 `parseSessionSummary()` 现在先识别 JSON 输出（裸 JSON、```json 代码块、顶层对象/数组、`{summary:{...}}` 包装、英文别名键），再回退到宽松五段式文本解析，兼容 `**【关键事件】**`、`## 关键事件`、`[关键事件]` 等 Markdown 标题变体。
  - 保留原有「至少 3 段」门槛与 3000 字上限，避免脏摘要写入；失败时错误信息会带上模型原始输出前 300 字，一眼定位接口到底返回了什么。

### 新增与优化
- **关闭思考参数通用化（多厂商方言）**
  - 新增 `src/utils/thinkingControl.ts`：`resolveDisableThinking()` 按「协议 + 模型族 + baseUrl 网关」自动选择正确开关——DeepSeek V4/Flash/1017、智谱 GLM、Kimi K2.5/2.6、MiniMax M3 发 `thinking:{type:'disabled'}`；Qwen3 发 `chat_template_kwargs:{enable_thinking:false}`（百炼走顶层）；OpenRouter 发 `reasoning:{effort:'none'}`；Ollama 发 `think:false`；Gemini 原生发 `thinkingConfig.thinkingBudget=0`；Anthropic 原生无需补丁；其余本地服务沿用 `reasoning_effort:'none'`。
  - **强制思考型号自动跳过**：GLM-5.3/5.4、Kimi K3 / k2.7-code、Claude Opus 5.5 / Sonnet 5.5、MiniMax M2.x、deepseek-reasoner 等型号收到 `disabled` 会被上游以 400 拒绝，策略会跳过注入，避免把原本可用的总结变成接口报错。
  - 流式对话与摘要等非流式旁路请求统一在三协议分支后注入补丁；`disableThinking:false` 时全部跳过，保持用户显式开启思考的意图。

### 兼容性
- 五段式摘要格式、SyncBundle 加密与代理令牌鉴权规则均未改动；旧五段式输出与既有 API 配置继续有效。新增 `tests/summaryRobustness.test.ts`（14 项），全量测试 287 项通过。

## [0.3.7] - 2026-12-10

本版聚焦**同步闭环、异步 RAG 与模组体验打磨**：增量同步接通端到端链路，BM25 检索彻底移出主线程并支持摘要文档召回，模组包可一键带走皮肤与预设，同时对两个大文件做了零行为变更的拆分瘦身。

### 新增与优化
- **增量同步 2.0 端到端闭环**
  - `syncClient.ts` / `syncBundle.ts` 新增**同步基准本地持久化**：按中转通道（或房间）维度在 `localStorage` 记录上次成功的 `SyncManifest`，受限环境自动降级为无基准。
  - 发送时若存在有效基准，优先用 `computeSyncDelta` 生成 `starlore-sync-delta` 增量包，复用既有 ChaCha20-Poly1305 加密通道上传；首次同步或勾选「强制全量同步」时走原全量 `SyncBundle`。新增通用载荷打包/解包入口，离线压缩码与云端短码同样受益。
  - 接收端解密后自动识别 `format === 'starlore-sync-delta'` 并调用 `applySyncDelta` **安全合并**（保留本地未改动会话与 API Key），完全向后兼容旧全量包；无需改动 `sync-worker.js` 与 `sync-relay.py` 协议。
  - 同步弹窗新增**同步类型徽标**（「增量同步 · 仅传 N 个变更会话」/「全量同步」）与「强制全量同步」开关；`useAppStore` 暴露 `prepareSyncPayload` 供界面预览载荷形态。
  - 新增 `tests/v037SyncDeltaPipeline.test.ts`：覆盖全量首传 → 修改单会话 → 二次增量 → 解密合并，以及旧全量包兼容。
- **RAG 全链路异步化 + SQLite Schema v2**
  - `hybridMemory.ts` 在原生 SQLite 未命中或 Web 端改用 `retrieveRelevantHistoryAsync`，BM25 重计算移入 Web Worker；`useChatGeneration.ts` 在构建提示词前的异步准备阶段接入，继续保留 `precomputedRagHits` 传入 `promptBuilder.ts`。
  - `memory_db.rs` 升级 **Schema v2**：`memory_docs` 增加 `doc_type` 区分 `message` / `summary`，旧库经平滑 `ALTER TABLE` 迁移且保留已有索引；长对话折叠归档后的摘要现可被 FTS5 + CJK bigram 检索召回。`cargo test` 3 项通过（含迁移与摘要召回测试）。
- **模组包体验补全**
  - `starlorePack.ts` 支持可选携带 `PromptPreset`、激活的 `uiSkinId` 与 `trpgPreset`；新增 `summarizeStarlorePack` 生成导入确认摘要。
  - 设置页新增「模组包（.starlorepack）」入口（`ModulePackModal.tsx`，懒加载）：可多选角色/世界书/规则/扩展并勾选皮肤、提示词预设、TRPG 规则；导入前以清单展示角色数、世界书数、媒体去重次数及是否附带皮肤/规则。
  - 新增 `tests/v037ModulePack.test.ts` 覆盖预设携带、媒体去重统计与旧包兼容。
- **大文件拆分瘦身（零行为变更）**
  - `agentWorkbench.ts`（1168 行）按职责拆为 `agentWorkbench/` 下的 types / schema / validation / offlineParser / executor 五个子模块，原文件保留统一 re-export 门面，所有既有 import 路径与单测零改动。
  - `ChatView.tsx` 的消息发言人解析逻辑下沉至 `chat/messageSpeaker.ts` 纯函数。

### 兼容性
- 同步协议、ChaCha20-Poly1305 加密与代理令牌鉴权规则均未改动；旧版全量同步包与旧版 `.starlorepack` 均可正常导入。SQLite Schema v2 对旧库为原地升级，不丢已有索引。

## [0.3.6] - 2026-12-10

本版聚焦**模组生态互通、增量同步与工程自动化**：新增一键模组包、SillyTavern V3 情绪差分卡导入、会话级增量同步，把重计算搬进 Web Worker，并补齐真实浏览器 E2E 与三端自动发布流水线。

### 新增与优化
- **一键模组包（`.starlorepack`）**
  - 新增 `src/utils/starlorePack.ts`：把角色卡、世界书、会话与媒体资源打包成单个 `.starlorepack` 文件（格式标识 `starlorepack`、版本 1）。
  - 媒体资源按 **SHA-256 内容哈希去重**，包内以 `media://sha256/...` 引用，同一张图在包内只存一份，导出体积不再随图片重复膨胀。
  - 「会话」抽屉新增「导出模组包」，设置页「角色」面板与角色编辑器新增配套导入，`importAssets.ts` 负责还原媒体引用；导入前校验格式标识与版本，非法或异版本内容安全拒绝，不污染现有存档。
- **SillyTavern V3 角色卡生态互通**
  - `cardImport.ts` 支持 V3 卡 `assets` 字段中的**情绪差分立绘**自动映射到 `emotionAvatars`，「舞台」6 种情绪可直接沿用原卡资源，无需手工重绑。
  - 保留 `group_only_greetings`（仅群聊开场白），群聊角色导入后不再丢失仅在群聊中生效的开场设定。
- **增量同步 2.0**
  - 新增 `src/utils/syncDelta.ts`：`buildSyncManifest` 按会话 `updatedAt` 与实体内容哈希生成清单，`computeSyncDelta` 只计算真正变化的最小差异与删除集，`applySyncDelta` 落地应用，避免整库全量传输。
  - **冲突保护**：不覆盖本地未修改过的会话，不触碰同步凭据与脱敏字段；删除集只在「对端已删除且本地未再修改」时生效，本地新增内容不会被远端删除。
- **重计算迁入 Web Worker**
  - 新增 `src/workers/computeWorker.ts` 与 `src/utils/workerBridge.ts`：BM25 历史检索（RAG）与世界书无损瘦身移入独立 Worker，大世界书场景下主线程不再卡顿。
  - 已接入世界书面板；在不支持 Worker 的环境（Node 测试链路、受限 WebView）自动回退同步执行，结果与主线程版本保持一致。
- **工程自动化与质量门禁**
  - 新增 `scripts/e2e-browser.mjs`（`npm run test:e2e`）：**零外部依赖、直连 CDP** 的真实浏览器回归，覆盖首屏挂载 → 新建存档 → 导入世界书 JSON → AI 管家离线改浅色主题并应用 → 刷新验证持久化 → 上下文透视花费诊断台，全程断言并采集 `pageerror`。
  - `.github/workflows/ci.yml` 在 build 后自动执行 E2E；新增 `.github/workflows/release.yml`：推送 `v*` tag 或手动 dispatch 即自动构建三端（Web zip / Windows Portable + Setup + MSI / Android arm64 APK）、生成 `SHA256SUMS.txt`、从本文件提取发布说明，并按 `<!-- starlore:policy=silent|notice|force -->` 决定更新提示策略后发布 GitHub Release。
  - 新增 `tests/v036EcosystemAndSync.test.ts`；全量测试 263 项通过，类型检查、lint、构建与 E2E 6/6 均无错误。

### 兼容性
- `.starlorepack` 是新增格式，仅本版及以后可导入；既有存档、角色卡（含 V3）与世界书格式保持兼容，无需迁移。

## [0.3.5] - 2026-12-10

### 新增与优化
- **百轮长剧场与成本闭环**
  - **上下文透视器升级为「花费诊断台」**：支持区分本地推理（¥0）与云端模型估算档位，展示单轮与百轮估算费用，并针对世界书超标/被裁剪、长剧情未绑定旁路模型、已裁剪历史未开 RAG 等给出可一键直达修复的诊断建议。
  - **记忆分级折叠（卷/幕级归档）**：多轮自动总结时自动从早期快照打捞去重后的关键事件与世界变化作为「往期幕纲要」注入；「剧情记忆」支持将过多早期摘要一键折叠合并，保留最近 2 份完整摘要。
  - **百轮长对话渲染防卡顿**：展开更早消息后支持「收起至最近 50 条」，并为消息气泡启用原生 CSS `content-visibility: auto`。
  - **角色卡自演化防幻觉校验**：拦截占位词（「无变化」「同上」「暂无」）、拒绝回复、仅标点空白差异的无效写入以及长设定被截断的情况。

## [0.3.4] - 2026-12-10

### 新增与优化
- **超大世界书压缩与安全提炼（支持 80 万字+ 巨型卡）**
  - 新增 `0 Token 瘦身另存`（无损压缩空白、注释与冗余结构）与 `AI 分批提炼另存`（基于旁路模型分批总结、支持实时进度与中断）。
  - 始终另存为新副本（`（精简版）` / `（提炼版）`），绝不覆盖或修改原世界书内容。
  - 补齐全边界保护：拒绝回复/过短输出/反向膨胀拦截、单批失败自动降级保留原文片段、无标点中文条目 bigram 关键词兜底提取。

## [0.3.3] - 2026-12-10

本版聚焦**对话体验打磨、AI 管家模糊匹配、插件接入与多套 UI 方案**。

### ✨ 新增与体验升级
- **对话体验与记忆管理**：
  - 候选回复数默认改为 1（直接覆盖旧回复），并在「接口与模型」支持自定义 `maxSwipes`；
  - 新增 4 套一键采样预设（`细腻剧情` / `严谨跑团` / `脑洞发散` / `极速省流`）；
  - 移动端底部快捷操作合并进「动作」菜单，解决窄屏发送按钮溢出；
  - 长剧情（≥ 30 轮）且未启用旁路模型时温和推荐绑定旁路小模型，「记忆管理」支持一键开启自动总结；
  - `记忆接力 +N` 与上下文透视联动，正文段落行距与舞台 6 种情绪匹配优化。
- **AI 管家模糊词与口语匹配**：
  - 手册检索支持错别字/口语近义词归一化与字符级模糊兜底（如「傍路莫型」「好感渡」「怎么省钱」）；
  - 离线工作台新增自动摘要、RAG 历史检索、禁用思考、好感度追踪等口语开关与设置页直达；
  - 输入框上方新增「猜你想找」实时模糊联想直达条。
- **插件（扩展）接入与适配**：
  - 支持单文件 `.html`/`.htm`、拆分字段 JSON（`template`/`style`/`script`）导入，并支持拖拽批量安装；
  - 沙盒桥接新增实时主题/皮肤同步、`getSessionInfo()` Promise 支持（含好感与心情）、`triggerSlash` / `getVariables` 兼容垫片，打通侧栏 `directive:send` 真实链路；
  - 扩展面板支持点击切换 4 项权限与页内实时预览。
- **UI 方案与双端素材**：
  - 新增 **「琥珀羊皮卷」**、**「樱花玻璃」** 2 套完整暗/亮双模式 UI 方案；
  - 开放自定义 `.css` / `.json` 主题包导入与 `window.StarloreUI` 外部接入接口；
  - 新增 **4:3 PC / 9:20 手机** 双端独立剧场壁纸素材导入、遮罩浓度与虚化调节，修复壁纸层级遮挡与沙盒配色同步问题。

---

## [0.3.2] - 2026-12-10

本版以**安全加固**与**数据可靠性**为主，无新增重型功能。

### ⚠️ 破坏性变更

**1. 自托管 LLM 代理必须配置访问令牌，否则自动禁用**

此前 `workers/llm-proxy.js` 与 `server/sync-relay.py` 在未设置令牌时会作为**开放代理**转发任意请求，存在被滥用为流量跳板的风险。现在三端（本地 dev 中间件 / Cloudflare Worker / Python 中转）统一改为**失败关闭**：

| 场景 | 之前 | 现在 |
| --- | --- | --- |
| 未配置 `PROXY_AUTH_TOKEN` | 正常转发 | `/llm-proxy` 返回 **503**（同步中转接口不受影响） |
| 配置令牌但前端未填写 | — | 返回 **401** |

**迁移步骤**：
1. 在 Worker / relay 服务的环境变量中设置 `PROXY_AUTH_TOKEN=<长随机字符串>`；
2. 打开 **设置 → 模型与数据 → CORS 跨域代理**，在新增的「代理访问令牌」中填入**同一个**值；
3. 令牌只通过 `X-Proxy-Token` 请求头发送，不会拼进 URL，也不会出现在同步包摘要里。

> 如果你此前填的是别人的公开 Worker，该 Worker 若已启用令牌校验，你需要向对方索取令牌，或改为自己部署。

**2. 本地开发服务默认不再暴露到局域网**

`npm run dev` 现在只监听 `127.0.0.1`。需要手机同 Wi-Fi 联调时显式开启：

- 仅同步存档：`VITE_LAN_SYNC=1 npm run dev`
- 还需要局域网 LLM 代理：`VITE_LAN_LLM_PROXY=1 VITE_DEV_PROXY_TOKEN=<长随机令牌> npm run dev`，并在前端填写同一令牌

**3. 同步链接改为 `#sync=` 片段**

解密密钥不再出现在 `?query` 中，因而不会随首次页面请求发送到服务器、不进入服务端访问日志与 Referer 头。**旧 `?sync=` 链接仍可正常打开**，读取后会立即从地址栏清除。

### 新增

- 设置面板新增「代理访问令牌」输入项（仅非本地接口显示）。
- 独立保险库写入失败时，顶部横幅会明确提示「将会自动重试，请尽快导出 JSON 备份」，不再静默失败。
- 桌面端引入单实例保护：重复双击启动只会恢复并聚焦已有窗口，规避 WebView2 多实例初始化导致的 `0x8007139F` 崩溃。
- WebView 初始化失败时弹出 Windows 原生错误提示（提示更新 WebView2 Runtime 并检查残留进程），不再留白。

### 修复

- 独立保险库写入改为**串行队列**：任一分片失败不推进增量基准，下次保存自动补写，避免「一次失败后永久漏写」。
- `vault_delete_shard` 删除失败不再被静默忽略。
- 同步包导入合并时保留 `extensions`（扩展）与 `seededPresetIds`（初始预设种子标记），修复同步后扩展丢失、预设重复播种的问题。
- Agent 工作台的敏感字段黑名单补入 `proxyToken`，禁止其被读取或修改。

### 工程

- `npm test` 改为 `node --test "tests/**/*.test.ts"`，不再依赖 shell 展开 glob（原写法在 cmd 等非 bash 终端下会直接失败）；新增 `engines.node >= 22.18`。
- 统一全部相对 import 的扩展名（471 处），使测试链路不再需要手工补后缀；构建产物哈希与改前完全一致。
- 新增 `tests/devProxy.test.ts`，覆盖跨域拦截、私网目标与超大请求体拒绝、同源 preflight 与不跟随重定向。
- `docs/v0.3.0-plan.md` 归档至 `docs/archive/`，ROADMAP 同步至真实交付状态。

---

## [0.3.1] - 2026-12-09

- 移动端顶栏收纳、场景状态栏重排，新增余额入口。

## [0.3.0] - 2026-12-09

- **Agent 工作台**：Action 白名单 + 敏感字段硬黑名单 + 越界 clamp + 双层 Undo 快照，支持离线规则兜底。
- **内置使用手册**与一句话调设置。
- **上下文透视器**：分块展示 Token 占比，并暴露因预算被裁剪的条目。
- **分包瘦身**：vendor 独立 chunk 长期缓存，设置面板与重模态懒加载。
