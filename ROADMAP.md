---
AIGC:
  Label: "1"
  ContentProducer: 001191340100MA8QP9WJ5400000
  ProduceID: 21bfc9a5-c5c2-4d9a-beca-03f60e76bee4:569da645-4c2d-4d20-b3d4-0244a2f3d566
  ReservedCode1: ""
  ContentPropagator: 001191340100MA8QP9WJ5400000
  PropagateID: 21bfc9a5-c5c2-4d9a-beca-03f60e76bee4:569da645-4c2d-4d20-b3d4-0244a2f3d566
  ReservedCode2: ""
---
# 项目路线图（Roadmap）

本文档记录 **星语剧场（Starlore / textai）** 接下来的演进方向。欢迎在 [Issues](https://github.com/whitegivecraig/Starlore/issues) 中补充建议或认领感兴趣的方向。

> **当前版本：v0.8.1**（2026-12-31）。已发布能力见「已完成」，后续计划见下方「后续版本规划（v0.8.2 → v1.0.0）」；已收口的打磨窗口记录归入「历史阶段记录」与「中长期探索」。
> **v0.8.x 任务书与发布说明**：[`docs/v0.8.0-plan.md`](docs/v0.8.0-plan.md)（M0 预算与文档清账 / M1 截断·召回·泄漏加固 / M2 Feed v2 生态闭环，已随 v0.8.1 首次打包；v0.8.1 追加剧场与 AI 管家 UI 改版，详见 `CHANGELOG.md`）。
> **v0.6.5 细化任务书**：[`docs/archive/v0.6.5-plan.md`](docs/archive/v0.6.5-plan.md)（M1 + M2 已在 v0.6.5 落地）。
> **v0.7.4 细化任务书**：[`docs/v0.7.4-plan.md`](docs/v0.7.4-plan.md)（存档安心 / 首屏减重 / 日常手感，已落地）。
> **v0.6.6 细化任务书**：[`docs/archive/v0.6.6-plan.md`](docs/archive/v0.6.6-plan.md)（M3 操作效率 + M4 无障碍与感知性能，已并入 v0.7.0）。
> **v0.7.0 细化任务书**：[`docs/archive/v0.7.0-plan.md`](docs/archive/v0.7.0-plan.md)（记忆引擎 3.0 / 持久化减层 / 生态兼容，核心切片已落地）。
> **v0.6.0 细化任务书**：[`docs/archive/v0.6.0-plan.md`](docs/archive/v0.6.0-plan.md)（记忆引擎 2.0 / 探针升级 / 工程收口）。
> **v0.5.0 细化任务书**：[`docs/archive/v0.5.0-plan.md`](docs/archive/v0.5.0-plan.md)（里程碑 / 交付物 / 验收标准）。

---

## 已完成

### v0.8.1 / v0.8.0 —— 剧场与 AI 管家 UI 改版 · 对话稳态加固

- [x] **v0.8.1 UI 改版**：顶栏收敛与容器查询折行、场景状态条好感进度条、消息头像与暖金动作描写、阅读列 68rem、VN 舞台夜色化与出口去重（`.vn-stage` 作用域修复浅色主题可读性）、挂机剧场浮动导演台、AI 管家两栏工作台，以及四轮线上截图反馈修复；详见 `CHANGELOG.md`。
- [x] **v0.8.0 稳态加固**：`maxTokens` 1536 → 2048、未闭合 `<UpdateVariable>` 全链路剥离、永恒记忆优先级排序、内部变量键不入事实账本、Feed v2 示范源（`packs/feed.v2.json` + `build:feed`）；详见 [`docs/v0.8.0-plan.md`](docs/v0.8.0-plan.md)。

### v0.6.5 —— 阅读舒适度 2.0 与等待 / 生成可控

- [x] **正文阅读偏好（M1）**：设置「界面与正文 → 正文阅读」（`reading-prefs` 锚点）支持字号 / 行高 / 阅读宽度 / 字体四类偏好与实时预览、恢复默认；默认值与 v0.6.4 视觉一致，偏好只存本机 `localStorage` 不随存档同步；「更多」菜单提供 A− / A+ 快捷行，支持 `Alt + +/−` 快捷键，按需加载不增首屏体积。
- [x] **等待分阶段与慢模型直达（M2）**：流式首字前分连接 / 处理 / 慢响应 / 长等待四阶段提示，达阈值提供可点「去放宽等待上限」并锚点直达设置；占位气泡与快速操作按需渲染。
- [x] **停止 / 截断后的下一步**：停止后保留内容并提示「已停止生成」+「继续写 / 重新生成」；长度截断提示增加可点「继续写下去」。
- [x] **错误卡片可操作与锚点直达**：连接类报错新增「检查接口连接」按钮并自动探测；设置弹窗支持锚点直达高亮（`reading-prefs` / `api-connection` / `api-generation`）；清理全仓 20 处过时设置路径文案。
- [x] **质量门禁**：全量单测 1096/1096、E2E 17 步、oxlint / tsc / `check:arch` / `check:budget` / `bench:perf` 全绿；个人站部署与线上浏览器复查通过。

### v0.6.4 —— 轻量收口与探针口径校准

- [x] **事实账本淘汰语义与注释对齐**：统一 `factStore.ts` 注释与 `memoryFactStore.test.ts` 用例名，明确同级保留最早条目、越新越先淘汰且绝不淘汰 `pinned`。
- [x] **记忆探针稳态波动指标与动态版本**：`dogfood-memory-probe.ts` 动态读取 `package.json` 版本、支持 `:序号` 实例续跑，新增 `platformMin` / `platformDelta` / `tail200Delta` 波动指标，解耦模型回复长度与记忆泄漏；归档 `gemma-4-12b-it` 千轮真机报告与竞品对比文档。
- [x] **版本与路线图收口**：全端版本号统一对齐 `0.6.4`（含 v0.6.3.1 `factScanCursor` 水位隔离修复与 v0.6.3 `roomFogSlot` 竞态修复）。

### v0.6.1 —— 用户反馈直修、记忆引擎 2.1 与安全区/发版收口

- [x] **回复字数控制与中转站对话探测（M0）**：`ApiConfig.replyLengthChars` 软约束 + `maxTokens` 下限联动；`ApiConnectionProbe` 支持 16 token 真实对话握手与 `/v1`/CORS/鉴权分步诊断。
- [x] **记忆引擎 2.1 与测试稳定（M1）**：旧版 `legacy` 摘要零 LLM 提取事实账本（`legacyMigrate.ts`）、本地 8K 窗口一键收紧（`ContextDiagnosticAction.tsx`）、`qwen06b` 千轮探针通过（峰值 10,153 字）、`roomStep2` / `relayHost` 去抖（10 次连跑全绿）。
- [x] **安全区、同步引导与发版瘦身（M2 / M3）**：`--safe-top` / `--safe-bottom` 全局接入、`SyncModal` 超长同步码主推「存为文件」、`Cargo.toml` 补齐 `[profile.release]`、E2E 扩至 15 步（含 375×740 移动端布局校验）。

### v0.6.0 —— 记忆引擎 2.0（封存 / 账本 / 召回三段式）

- [x] **幕志封存与事实账本**：每 16 条消息由 `sealEpisode` 封存一幕不可变幕志，同步产出结构化 `SessionFact`（主锚点 / 别名 / 状态 / 来源）；模型漏锚点时代码级 guard 强制补卡（**只在幕志散文里顺带提及不算入账**），模型漏 `factsResolve` 时「锚点 + 终结词同句共现」自动结清；轨 A 扫描器的嵌套引号漏检（`“…「霜盐」…”` 被外层吞掉内层）一并修复——均来自真机探针实测缺陷并配回归测试。
- [x] **常驻注入进入稳态平台期**：`buildEverMemorySection` 只保留最近 2 幕 + 事实索引 / 命中详情，各段预算合计硬封顶，提示词不再随轮数线性膨胀；另设「锚点速览」在剩余预算内列出全部已入账主锚点词（active + resolved），保证锚点即使滚出上下文窗口、或已被结清，也确定性可见（真机探针实测真空后的兜底）。
- [x] **深层召回链路**：`expandRecallQueryWithFacts` 用事实别名扩展查询串，`pickArchivedSummariesForRecall` 挑出不在常驻区的往期幕志，`retrieveRelevantHistory` 以 BM25 命中窗口外消息与往期幕志；线上 `prefetchRagHits` 与提示词拼装共用同一链路。
- [x] **长剧情探针升级**：`scripts/dogfood-memory-probe.ts` 改为走应用真实新链路，双模式（60 暗号存活 / 200 全维度），报告落 `docs/qa/memory-probe-v060-report*.json`；最终跑批（Qwen3-1.7B 全量 GPU）mode 60 达标（4/4、0 真空），mode 200 账本留存 100%、推翻已结清、同义转述 4/4、平台期峰值 9,938 字达标；qwen4b 对照峰值 12,991 超线的口径讨论见 [`docs/qa/dogfood-v060-memory.md`](docs/qa/dogfood-v060-memory.md)。新增 `--mode 10k`（Qwen3-0.6B 真机万轮压测，24 埋点）：账本 24/24、推翻 resolved、峰值 10,322 字 ≤ 10,500、转述 4/4，耗时 4 h 41 min。
- [x] **首屏字节门禁收口**：异步路径按需加载后入口 gzip **114.0 KB / 预算 116.0 KB**，`check:budget` 接入本地与发版链路；千楼基准 `buildPromptMessages` 中位 41.0ms（红线 60ms）。

### v0.5.0-alpha —— 可审视、可同场

- [x] **关系图谱可视化（M1）**：`relationGraph.ts` 纯逻辑层 + `StoryGraphModal`「关系」标签页；设定原文边、好感净变化边、共现知情边三类信号，支持筛选、节点明细与证据定位；旧存档零迁移出图。
- [x] **联机同房跑团（M3 主体）**：邀请码建房/加入、双上下文成员表、指令上行与收件箱、房主移交；`room:read` 权限与战争迷雾知情范围进入同步协议。

> M2（OPFS 媒体池 GC、同步哈希去重、前端继续瘦身）、联机断线重连与发布链验收不在 alpha 范围内，按「近期」推进。

### v0.5.0 / v0.5.1 / v0.5.5 —— 长剧记得住、带团零门槛

- [x] **v0.5.0 熟人零门槛一键入房**：邀请链接把房间码与可选自建中转写进 `#room=...&relay=...`（不经服务端日志），好友点开或粘贴即自动填入并可直接进房；联机面板内置自建中转配置与一键测速，配套 `docs/deploy-relay.md` 及 Docker / systemd / nginx 部署模板。
- [x] **v0.5.0 当前存档内聊天记录检索**：顶栏查找栏按展示态文本匹配，命中正文 `<mark>` 高亮并支持循环跳转与上下文折叠；严格限定当前存档、不落盘、不改写原文。存档面板搜索同时召回消息正文并显示命中徽标。
- [x] **v0.5.1 一次配对 · 多端自动同步**：`SLP-...` 配对码 / `#pair=` 链接绑定多端，每台设备写入自己的 `R<pairId>#d/<deviceId>` 加密槽位；在线每 12 秒及切回前台准实时拉取，离线保留 7 天异步接力；含图超 11MB 自动降级纯文字，避免 413。
- [x] **v0.5.1 同步安全与合并语义**：`inheritApiSecrets` 同协议校验并拦截占位 Key 跨地址继承；世界书 / 面具 / 扩展在智能合并下按时间戳保留较新版本；关系图谱边渲染细节与移动端底部安全区一并修复。
- [x] **v0.5.5 新手教程与 AI 管家推荐**：首启六步引导（接模型 → 选角色 → 世界书 / 长期记忆 → 导入导出 → 管家体检），跳过不再打扰且可随时重看；AI 管家按现算列出还能开启的实用功能，支持一键跳转或直接打开开关。
- [x] **v0.5.5 聚光灯分角接力（`relayMode`）**：多人同场时每轮挑出 1–2 位真正需要开口的角色单独生成短气泡，@点名 / 直接指向者优先，其次照顾连续 3 轮以上沉默的配角；可选小模型旁路，失败 / 非法结果自动回退规则。
- [x] **v0.5.5 异构多模型导演 2.0**：每个角色可单独绑定接口配置档；发言前可先产出仅自己可见的 1–2 句动机与局势判断（私密内心独白）；整场戏按计划轮数推进节奏。
- [x] **v0.5.5 跨存档记忆 2.0**：跨存档共享区分「世界观共享 / 往事 / 平行线参考背景」，未来时间线硬屏蔽防剧透并记录原因，最多 4 个候选、总预算 2600 字；提供本轮实际注入 / 未注入明细与 chronicle 截断提示，存档可用纪年序数与时期标签做时间线锚点。
- [x] **v0.5.5 长线配角自动唤醒与离队约定**：`pickActiveCast` 升级为带提示的排序引擎（场上角色、最近提及、离队待办、记忆悬念加权），活跃上限 5 名；世界演化可写「暂离去向 / 预计返程」，到点自然带人回来并自动销账。
- [x] **v0.5.5 环境声景层**：独立于 BGM 的第二音轨，雨声 / 壁炉 / 风声 / 酒馆真实录音双声部循环，按世界状态的天气与地点自动切换，音量互不干扰。
- [x] **v0.5.5 外部平台模组包适配**：工坊直装 SillyTavern / TavernAI V1、V2/V3 角色卡（含 `character_book`、正则脚本）与独立 Lorebook JSON，统一转成标准 `.starlorepack` 走既有安装 / 版本检测 / lint；另附《潮汐之下》完整开团预设。

### 工程与记忆底座

- [x] **SQLite 摘要检索 Schema v2**（v0.3.7 落地）：`memory_db.rs` 为 `memory_docs` / FTS 增加 `doc_type`（`message` / `summary`），旧库原地 ALTER / 重建平滑迁移且保留已有索引，折叠摘要可经 FTS5 + CJK bigram 召回；`cargo test --lib` 覆盖迁移幂等、摘要召回与 `max_msg_index` 过滤。
- [x] **Rust 验证与零告警 Clippy 进入 CI**：`.github/workflows/ci.yml` 新增独立 `rust-verify` job（Ubuntu + Tauri 系统依赖 + Cargo 缓存），与前端 `verify` 并行执行 `cargo clippy --lib -- -D warnings`（0 warnings）与 `cargo test --lib`（13/13 通过）。
- [x] **状态订阅粒度拆分**：`AppStoreProvider` 拆分为 `Actions / Config / Entities / Sessions / SessionMeta` 细粒度 Context 切片并保留 `useAppStore()` 向后兼容，全量常驻后台 Hook 与重型弹窗已迁移，消除流式吐字期间的全局重渲染。
- [x] **OPFS 媒体池保守 GC 与同步媒体哈希去重（M2 收口）**：`opfsVault.ts` 落地 `deleteOpfsMedia` / `gcOpfsMedia`（限流 + 保护集防误删），`mediaVault.ts` 补齐媒体引用扫描与对象级缓存；`syncMediaDedup.ts` / `syncDelta.ts` / `autoSyncChannel.ts` 落地跨端 `mediaHashes` 协商去重与缺失补传，向后兼容旧版同步包。
- [x] **全仓库零千行单体、架构棘轮与三端契约测试（M2 收口）**：`vite.config.ts` 代理抽离至 `scripts/devProxyPlugin.ts`；`sessionMemory.ts`、`RoomModal.tsx`、`ChatView.tsx`、`useChatGeneration.ts`、`SceneStatusDrawer.tsx`、`useRoomChannel.ts` 全部完成模块化拆瘦（零超千行文件）；`scripts/arch-guard.mjs` 架构护栏（行数棘轮 / 分层红线零豁免 / Schema 守门）接入 CI；`tests/relayContract.test.ts` 对 Worker / Vite / Python 三端中转执行统一协议契约回归。
- [x] **Web Worker 重计算通道与千楼性能基准**：`computeWorker.ts` / `workerBridge.ts` 承接 BM25 召回、世界书无损压缩、≥64KB ChaCha20 加解密（Transferable）与大文档解析（Node 环境无缝同步回退）；新增 `npm run bench:perf`（`scripts/perf-bench.ts`）对 1,000 楼 + 50 万字世界书存档做自动化性能回归。
- [x] **渐进式披露与深链竞态修复**：`featureVisibility.ts` 对顶栏/状态栏与设置导航做渐进式披露；`shouldAutoOpenOnboarding` 根治 `#room/#sync/#pair` 深链与已有弹窗被首启教程覆盖的竞态。

### v0.2.0 —— 核心剧场能力成型

- [x] **多协议大模型适配**：在 `llmClient.ts` / `llmProtocols.ts` 中补齐 Anthropic Claude 原生协议（Prompt Caching + Prefill）及 Google Gemini 原生接口支持。
- [x] **沙盒交互卡片桥接**：为 `SandboxFrame.tsx` 增加基于白名单 `postMessage` 的 `window.Starlore` 安全桥接，支持读写当前会话变量。
- [x] **角色与世界观自动化升级**：常驻配角自动转正补全、重要物品/势力/规则自动入世界书、角色关系现状自动追踪、导入/深层分支提前生成前情提要。
- [x] **防上下文爆炸三道预算防线**：总字符预算 + 世界书 3600 字预算 + 活跃配角最多 5 位，并优化跨存档共享记忆优先摘录世界变化与关键事件。
- [x] **移动端与媒体体验打磨**：修复 Android APK 状态栏与安全区、移动端软键盘视口自适应、TTS 流水线预合成消除句间卡顿。

### v0.2.5 ~ v0.2.9 —— 记忆体系与多端能力

- [x] **v0.2.5 Tauri SQLite 记忆检索**：`memory_db.rs` 落地 FTS5 + CJK bigram 分词 + Embedding 缓存 + `memory_stats`，含 10 万条 bench。
- [x] **v0.2.6 世界书与存档体系**：世界书字数/Token 双预算与条目竞价截断（`worldbookTokenBudget`、`budgetMode: 'tokens'`）、SillyTavern `@D` 预设、存档包导入导出、面具 AI 生成与头像。
- [x] **v0.2.7 本地存储、语义检索与安全**：OPFS 本地库、语义向量检索（`embeddingCache.ts` / `hybridMemory.ts`，保留零依赖 BM25 兜底）、新手角色包、扩展沙盒、VRM 舞台、安全加固与 Android WebView 兜底检查。
- [x] **v0.2.8 玩法扩展**：Sidecar 模型路由、剧情图谱、剧场自动播放、TRPG 模式、AI 扩展与情感立绘生成、移动端 UI 打磨。
- [x] **v0.2.9 稳定性**：大文档分块导入（`MAX_IMPORT_CHARS`）、删除二次确认、若干 UX 打磨与边界测试。

### v0.3.0 ~ v0.3.1 —— Agent 工作台与分包瘦身

- [x] **Agent 工作台**：`agentWorkbench.ts` 纯逻辑层，敏感字段硬黑名单 + Action 白名单 + 越界 clamp + 双层 Undo 快照（store 与 `localStorage`），并带离线规则兜底。
- [x] **内置使用手册**：`manualKnowledge.ts` 手册切片 + 复用中文 BM25 检索，支持一句话改设置。
- [x] **上下文透视器**：按 System / 角色设定 / 世界书 / RAG / 摘要 / 历史分块展示 Token 占比，并暴露因预算被裁剪的条目。
- [x] **分包瘦身**：vendor（react / react-dom）独立 chunk 长期缓存，11 个设置面板与重模态懒加载（`lazyWithRetry`）。
- [x] **v0.3.1 移动端打磨**：顶栏收纳、场景状态栏重排、余额入口。

### v0.3.2 —— 安全加固与数据可靠性

- [x] **同步密钥不入 URL**：同步链接改用 `#sync=` 片段承载解密密钥，不再随页面请求进入服务端日志与 Referer；旧 `?sync=` 链接保留兼容读取，读取后立即从地址栏清除。
- [x] **代理令牌强制（失败关闭）**：本地 dev 中间件、Cloudflare Worker、Python 中转三端统一要求 `PROXY_AUTH_TOKEN`，未配置返回 503；令牌仅经 `X-Proxy-Token` 头传递，服务端用 `hmac.compare_digest` 比较。
- [x] **本地服务默认不暴露局域网**：`npm run dev` 仅监听 `127.0.0.1`，局域网同步与 LLM 代理均需显式开启。
- [x] **保险库写入可靠性**：独立保险库改为串行写队列，失败不推进增量基准并自动补写，失败时提示导出 JSON 备份。
- [x] **桌面单实例与启动兜底**：重复启动只聚焦已有窗口，规避 WebView2 多实例崩溃；初始化失败改用原生对话框给出可读提示。
- [x] **同步包字段补全**：`extensions` / `seededPresetIds` 随同步包与 IndexedDB meta 往返，修复扩展与预设种子丢失。

### v0.4.0 ~ v0.4.1 —— 长剧情可控性与上手门槛

- [x] **导演 2.0：内心独白**：角色发言前先产出 1–2 句私密动机，只对本人可见、不进其他角色上下文；单角色可单独开关（`resolveInnerThoughtEnabled`），长剧情的动机连续性靠它兜底。
- [x] **世界账本自动演化 + 战争迷雾**：每轮增量提取地点、在场角色、天气与标记；消息可挂 `visibleToCharacterIds`，被隔离的消息不进入其他角色的上下文，消息操作条里能逐条勾选知情范围。
- [x] **旁路优先**：内心独白与世界账本增量提取优先路由到 Sidecar 小模型（可按任务分档），避免主模型每次发言翻倍等待与消耗。
- [x] **移动端 v0.4 打磨**：VN 舞台在 360–430px 竖屏下的 2–3 人站位与对话框高度、世界账本抽屉与管家面板在软键盘弹出时的视口、TTS / 环境声在前后台切换时的暂停恢复。
- [x] **场景 / 硬件一键预设**：8G 显存均衡、核显防超时、云端省流、CoC 调查跑团、DND 冒险跑团五档，一键配齐采样、超时与旁路策略。
- [x] **模组体检一键修复**：`packLinter.ts` 覆盖未启用正则、死词条、`getvar` 缺省值等可修复项，先给差异预览再写回。
- [x] **内置示例模组包**：两套 MIT 原创 `.starlorepack`（雾港回声 / 青锋客栈），带情绪差分、条件词条与状态栏扩展，可直接当二创模板。
- [x] **v0.4.1 E2E 回归**：自研 CDP 脚本覆盖 12 步主链路（含 VN 舞台、模组体检、五档预设、手机比例、长对话分页），本版追加导演绑档与示例包直装两步。

### v0.4.x 复杂度消化（本版收口）

- [x] **按职责拆薄前端**：`ChatView.tsx` 拆出 `chat/useSceneAudio`、`chat/useMessageHistoryWindow`、`chat/useSceneScan`、`chat/useMessageDisplay`、`chat/useMessageActions` 与 `chat/MessageList`；`AppStoreProvider.tsx` 拆出 `store/useStorePersistence` 与 `store/domains/actionBundles`（会话 / 实体 / 配置 / 同步四组）。
- [x] **大体积媒体默认沉降至 OPFS**：立绘差分、BGM 与消息配图改存 `media://sha256/<hash>` 引用，内容按哈希去重进 `opfsVault.ts` 的 media 分片；采用「写前确认」策略，只剥离已确认落盘的哈希，冷启动按需回填。
- [x] **E2E 增补**：导演绑档（角色绑定专属接口配置档 + 单独开启内心独白）与内置示例包一键直装进入自动化回归。
- [x] **文档刷新**：`ROADMAP.md` 与本手册补齐 v0.4.x 能力条目，为 v0.5.0 的关系图谱与联机同房跑团打好底盘。

### 玩家辅助三件套（本版新增）

- [x] **继续写常驻**：操作条固定提供播放按钮，任意一条 AI 回复都能从断点续写；被长度上限截断时保留「回复被长度上限截断」提示，但不再单独挂一个按钮。
- [x] **接话选项**：卡壳时一键让 AI 产出三条玩家视角候选（台词 / 动作），以胶囊贴在输入框上方；点一条只填入不发送，失败 / 离线演示都给降级文案与「换一批」重试。模型默认跟随主接口，配了 Sidecar 可路由到小模型（新增 `replySuggest` 任务分档）。
- [x] **操作条自定义**：「界面与正文 → 消息操作条」可勾选显隐并用 ↑ ↓ 排序，偏好存进 `actionBarPrefs` 随存档导出 / 同步；脏数据在 `stateNormalizer` 统一收敛（`src/utils/messageActionBar.ts`）。

### 工程自动化（先行落地）

- [x] **增量同步 2.0**：`src/utils/syncDelta.ts` 提供 `buildSyncManifest` / `computeSyncDelta` / `applySyncDelta`，按会话 `updatedAt` 与内容哈希只传最小差异；同步弹窗带类型徽标与「强制全量」开关；`tests/v037SyncDeltaPipeline.test.ts` 覆盖首传 → 增量 → 合并与旧包兼容。
- [x] **tag 触发全端发布**：`.github/workflows/release.yml` 已实现 `v*` tag 触发的 Web + Windows + Android 构建与 GitHub Releases 归档（softprops/action-gh-release），并支持 `workflow_dispatch` 的 `silent / notice / force` 更新策略；v0.5.0 只需按任务书 M4 验收。

---

## 后续版本规划（v0.8.2 → v1.0.0）

> 制定日期：2027-01-01　基线版本：v0.8.1（commit `8259ab9`）
> 基线指标：单测 1366 全绿 · 入口 JS gzip 94.2 / 95.0 KB · 入口 CSS gzip 14.8 / 15.0 KB · 首屏同步 JS 172.5 / 174.0 KB · E2E 与 Rust 门禁全绿
> 规划原则：延续 [CONTRIBUTING.md](CONTRIBUTING.md) 的 Tier 0/1/2 分层与「Schema 冻结、复用优先、单文件 ≤ 500 行」约定；每个版本都带明确验收门禁，不设没有验收标准的空头项。
> 平台边界：官方只支持 **Web / Windows / Android** 三端；**iOS / 鸿蒙明确不做**（没有设备验证，且两个平台都需要版号才能上架应用市场供下载安装），不在后续规划内。

### v0.8.2 —— 发布后收口、门面收敛与可信度对齐（补丁版 · 预计 3–4 天）

**目标**：把 v0.8.0 / v0.8.1 的改动坐实，让文档、截图、QA 数据与新版本对齐；同时按外部评审意见做一轮「门面收敛」——先让路人 10 秒看懂并愿意留下。

- [ ] **M1 DeepSeek 300 轮复测**：沿用同一脚本与口径复测，验证 v0.8.0 加固效果。基线：截断 147/299（49%）、标记泄漏 4 次、长距暗号注入 3/4 · 正文命中 2/4（[报告](docs/qa/deepseek-300-report.md)）。目标：截断率明显下降、标记泄漏 0、正文命中 ≥ 3/4；未达标项顺延进 v0.9.0 M4。
- [ ] **M2 对外材料对齐**：README / docs 的 4 张界面截图更新为 v0.8.1 新 UI（现截图摄于 2026-12-30，早于改版）；`docs/qa/` 增加索引页，把千轮探针、300 轮真实模型、E2E 门禁、`bench:perf` 整理成固定的「可信度」栏目。
- [ ] **M3 遗留小项清账**：
  - [ ] Issue #1：为 `worldbookMatch` 与 `speakerMarker` 补单元测试（`good first issue`）。
  - [ ] 清理 `data/tideBelow` 剩余静态引用（当前 `presets.ts` 仍静态 import，仅靠 `presetSeed` 动态加载才未入首屏），并把 Windows 安装包 / Android APK 体积基线写入发版报告。
  - [ ] 剩余 27 处直接 `localStorage` 调用出清单（按行统计，不含 `uiPrefs`）：标注哪些收进 `uiPrefs.ts`、哪些保留，本版只评估不改行为。
- [ ] **M4 门面收敛（吸收外部评审意见）**：
  - [ ] README 首屏重排：首屏即放 v0.8.1 新 UI 的清晰截图（当前 4 张截图摄于改版前），「在线试玩 / 下载」按钮紧随其后；首屏只回答「是什么、长什么样、怎么 3 分钟用上」。
  - [ ] 术语降噪：宏、扫描深度、MVU、Sidecar、BM25 等极客词从首屏亮点里移入折叠区或进阶文档，保留一句人话解释。
  - [ ] 修正文档里的本地路径残留（如 `docs/cross-session-memory-analysis.md` 的 `cd /d/textai`）。
  - [ ] 定位一句话说清：明确「比酒馆轻、比轻度产品深」的差异点，避免夹在 SillyTavern 与轻度聊天前端之间模糊不清。
- **非目标**：不新增功能、不改数据 schema、不新增顶栏入口。
- **验收**：`npm test` / `lint` / `check:arch` / `build` / `test:e2e` 全绿；`check:budget` 不破 95 / 15 / 174 KB；复测报告入库。

### v0.9.0 —— 角色阅历 · 跨存档记忆 3.0（次版本 · 预计 1–2 周）

**目标**：补齐跨存档记忆的最后一块——现状共享的是「世界大事」，而不是「人与人的经历」（[问题解析](docs/cross-session-memory-analysis.md)）。时间闸、关系现状摘录、跳过原因可见、`chronicle` 预算与折叠隐私已落地，本版只做剩余项。

- [ ] **M1 角色私人记忆层（评审方案 R3-lite）**：按 `(worldbookId, characterId)` 归集的「角色阅历」摘要，带来源存档 provenance；角色被带入另一条时间线时注入「他记得另一条线里的你」，按世界书开关、默认关闭。新增可选持久化字段须同步 `stateNormalizer` 缺省处理并通过 `check:arch` Schema 守门，旧存档零迁移。
- [ ] **M2 跨世界观角色（方案 C3 优先）**：角色级「随身设定」——允许从原世界书摘几条随角色走（能力 / 禁忌等），其余仍归世界；UI 明确提示「这位角色来自原世界书，本存档使用另一套设定」。C2 多世界书绑定列为后续评估。
- [ ] **M3 时间线语义（方案 T3/T4）**：存档可标注时间线关系（同源分支默认共享、异源默认仅标注不硬屏蔽），把当前「future 硬屏蔽 + 其余照注入」升级为玩家可配置。
- [ ] **M4 长距召回续修**：针对 T120「注入未复现」与 T260「未注入」两条漏网补召回链路与回归用例，目标 300 轮复测 4/4 注入 · ≥3/4 命中。
- **验收**：`probe-cross-memory.ts` 扩测三问；`npm test` 全绿；记忆探针 60 / 200 双模式不退化；旧存档兼容测试通过；首屏预算不破。

### v0.10.0 —— 提示词编排工作台与酒馆生态补全（次版本 · 预计 2 周）

**目标**：补竞品对比里「对手强、我们弱」的提示词编排颗粒度与生态兼容（[对比结论](docs/competitor-comparison-2026-12.md)），策略是兼容而非对标。

- [ ] **M1 提示词编排可视化**：`PromptStage` 管线可视化 + 条目级开关 / 排序 / 预览 diff（复用上下文透视器）；预设导入导出与 SillyTavern 预设字段对齐。
- [ ] **M2 酒馆生态剩余**：RisuAI `.risum` 迁移评估（`.charx` 已落地）；ST V3 剩余字段、正则脚本 / 扩展兼容边界补齐；往返兼容单测。
- [ ] **M3 Feed v2 生态**：示范源扩充（新增官方示范包或社区投稿流程文档），`build:feed` 与校验纳入 CI。
- [ ] **M4 扩展开发者体验**：更新 [docs/extensibility.md](docs/extensibility.md) + 示例扩展模板；扩展 API 冻结前做最后一次清理。
- **验收**：ST 预设往返测试通过；E2E 增补 1–2 步；bundle 预算不破；不新增 npm 依赖。

### v1.0.0 —— 稳定契约与可信度资产化（主版本 · 时间待定）

**目标**：把「可靠」变成可验证的承诺。

- [ ] **M1 1.0 稳定契约**：存档 schema 冻结 + 兼容承诺、扩展 API（Manifest v2 / Bridge v2）冻结、迁移与回滚工具；发布说明模板与 `SHA256SUMS.txt` 校验流程固化。
- [ ] **M2 三端体积基线入 CI**：Windows 安装包 / 绿色单文件版 / Android APK 体积随版本记录并设阈值。
- [ ] **M3 可信度资产化**：QA 报告、`bench:perf`、E2E 门禁整理为固定对外栏目（README / docs 入口）。
- **验收**：1.0 发布检查清单全过；旧存档升级兼容测试通过；文档站与截图更新。

---

## 历史阶段记录：质量打磨窗口（v0.5.9 – v0.7.4，已收口）

> v0.5.0 计划书中的 M1（关系图谱）、M2（媒体外置 GC / 同步去重 / 模块瘦身）、M3（联机同房）与工程护栏均已全面收口。v0.5.5 至 v0.5.8 完成「记得住人」「零门槛上手」「免 CORS 直连」三轮交付后，进入**功能冻结的打磨窗口**（Tier 2 暂停扩容，见 [`CONTRIBUTING.md`](CONTRIBUTING.md)）。
> 本窗口已随 v0.6.0 收口（M1 / M3 完成，M2 / M4 顺延），归档与验收口径见 [`docs/archive/v0.6.0-plan.md`](docs/archive/v0.6.0-plan.md)。

### v0.5.9 —— 装得下、跑得顺、摸得着（M1 / M3 已收口，M2 / M4 顺延）

- [x] **首屏减重与启动提速（M1，v0.6.0 收口）**：异步路径改按需加载（动态 import），主包 gzip 进入 **114.0 KB**（棘轮预算 116 KB），`check:budget` 本地 / 发版双链路常驻；演示包挪出首屏留给后续版本。
- [x] **真实痛点狗食清单（M3，v0.6.0 收口）**：裸 `RM-` 邀请码解析等真实痛点修复，长剧情可测性由升级后的记忆探针（60 / 200 双模式）兜底，实测记录见 [`docs/qa/dogfood-v060-memory.md`](docs/qa/dogfood-v060-memory.md)。
- [x] **移动端 / 桌面体验收口（M2，v0.6.1 收口）**：全局安全区变量（`--safe-top` / `--safe-bottom`）、顶栏与抽屉刘海适配、375px 移动端无溢出 E2E 校验、超长同步码「存为文件」主按钮引导。
- [x] **包体基线与发版门禁（M4，v0.6.1 部分收口）**：`Cargo.toml` 补齐 `[profile.release]`，E2E 扩至 15 步（Windows/APK 实测体积基线与演示包剥离留给后续版本）。

### v0.7.4 —— 看得见的安心、开得快、手感顺

> 任务书：[`docs/v0.7.4-plan.md`](docs/v0.7.4-plan.md)。基线为 v0.7.3（1,204 单测 / E2E 18 步 / 入口 gzip 115.1 KB），不新增 Schema 字段、不扩设置面板、不引入依赖。

- [x] **M1 存档安心**：Web 侧分片「上一版」回滚（`shardRotation.ts` + `shardPrevVault.ts` + `opfsPrevRollback.ts`，OPFS / 绑定文件夹轮转 + 「上一版存档」卡片）、启动恢复诊断横幅（`recoveryDiag.ts` + `RecoveryBanner.tsx`，来源 / 时间差 / 跳过几个坏分片，可导出）、跨标签页只读 / 接管（`writerLease.ts` + `WriterLeaseBanner.tsx`，Web Locks → 心跳 → 不支持）、存档体检卡片（`storageHealth.ts` + `StorageHealthCard.tsx`）；Rust 原生层轮转不排（本机无 cargo，需另验）。
- [x] **M2 首屏减重**：`SessionsDrawer` / `SessionsPanel`、`TopBar` / `ChatStageLayer` / `ChatOverlays` 改 `lazyWithRetry` 按需加载 + 空闲预取；`entryGzip` 实测 **115.1 → 91.6 KB**，棘轮 116 → **94 KB**（首屏同步 193.0 → **169.7 / 174 KB**）。
- [x] **M3 日常手感**：输入框草稿保护（`draftStore.ts` + `chat/useDrafts.ts`，仅 `uiPrefs`）、长线复读轻提醒（`repetitionHint.ts` + `RepetitionHintBar.tsx`，命中给「开启强防复读 / 重新生成」非阻塞选项，不改 Schema）、存档置顶 / 只看置顶（`sessionPrefs.ts` + `SessionPins.tsx`）。
- [x] **M4 验收收口**：单测 1,204 → **1,228**；E2E 18 → **19 步**（新增草稿恢复一步，并补懒加载分块等待）；四检 + `check:arch` / `check:budget` / `bench:perf` 全绿。

### 待办（后续版本评估）

- [x] **v0.6.6（M3 操作效率 + M4 无障碍与感知性能，已并入 v0.7.0 落地）**：消息操作条「主操作 + 更多」分层与长按 / 右键菜单、全局快捷键与速查弹窗、设置搜索全量化与锚点补齐、弹窗焦点圈闭 / 归还、`aria-live` 播报、全局减少动效、触控目标放大、懒加载骨架与悬停预取；详见 [`docs/archive/v0.6.6-plan.md`](docs/archive/v0.6.6-plan.md)。
- [x] **v0.7.0（记忆引擎 3.0 + 持久化减层 + 生态兼容，已落地，细项见 `CHANGELOG.md`）**：增量检索索引（千轮 `buildPromptMessages` P95 ≤ 60 ms）、剧情弧分层归档、语义/别名深层召回接棒、分项硬预算、`uiPrefs` 统一收口、ST V3 扩展字段往返、RisuAI `.charx` 导入与联机断线退避重连；详见 [`docs/archive/v0.7.0-plan.md`](docs/archive/v0.7.0-plan.md)。
- [ ] **新手演示包剥离首屏与三端体积基线**：将 `data/tideBelow` 剩余静态引用彻底清理（当前 `presets.ts` 仍静态 import，靠 `presetSeed` 动态加载才未入首屏），并在 CI 发版链路记录 Windows 安装包与 Android APK 体积降幅。→ 已排入 **v0.8.2 M3**。

### 打磨窗口的长期议题（已归入 v0.7.0 评估）

- [x] **持久化层减层（已随 v0.7.0 M2 大幅收口）**：Web 端状态真相源收敛至 IndexedDB，`localStorage` 直接调用由 53 处降至 **27 处**（2027-01-01 按行复核，不含 `uiPrefs`）；剩余 27 处的清单化评估 → 已排入 **v0.8.2 M3**。

## 中长期探索（v0.7+）

- [x] **V3 扩展字段**：`assets` 多资产差分与 `group_only_greetings` 群聊专属开场白的导入导出已落地（`cardImport.ts` / `cardExport.ts`，v0.7.0 起）。
- [x] **RisuAI `.charx` 导入**：懒加载 ZIP 薄解析器已落地（`charxImport.ts`，零第三方依赖）。
- [ ] **酒馆生态剩余**：RisuAI `.risum` 迁移评估、ST V3 剩余字段与正则脚本 / 扩展兼容边界补齐。→ 已排入 **v0.10.0 M2**。
- [x] **鸿蒙 / iOS 跨端：明确不做（2027-01-01 决策）**：没有设备验证，且两个平台都需要版号才能上架应用市场供下载安装；官方支持范围固定为 Web / Windows / Android 三端，不再评估 ArkWeb / Capacitor 等封装方案。
