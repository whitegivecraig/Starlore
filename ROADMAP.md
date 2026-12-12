# 项目路线图（Roadmap）

本文档记录 **星语剧场（Starlore / textai）** 接下来的演进方向。欢迎在 [Issues](https://github.com/whitegivecraig/textai/issues) 中补充建议或认领感兴趣的方向。

> **当前版本：v0.5.0-alpha.1（alpha 预览）**。已发布能力见「已完成」，未完成项按版本归入「近期」与「中长期」。
> **v0.5.0 细化任务书**：[`docs/v0.5.0-plan.md`](docs/v0.5.0-plan.md)（里程碑 / 交付物 / 验收标准）。

---

## 已完成

### v0.5.0-alpha —— 可审视、可同场

- [x] **关系图谱可视化（M1）**：`relationGraph.ts` 纯逻辑层 + `StoryGraphModal`「关系」标签页；设定原文边、好感净变化边、共现知情边三类信号，支持筛选、节点明细与证据定位；旧存档零迁移出图。
- [x] **联机同房跑团（M3 主体）**：邀请码建房/加入、双上下文成员表、指令上行与收件箱、房主移交；`room:read` 权限与战争迷雾知情范围进入同步协议。

> M2（OPFS 媒体池 GC、同步哈希去重、前端继续瘦身）、联机断线重连与发布链验收不在 alpha 范围内，按「近期」推进。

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

## 近期计划（v0.5.0）

> 细化任务书见 [`docs/v0.5.0-plan.md`](docs/v0.5.0-plan.md)；里程碑 M1→M4 顺序推进，M3（联机房）若拖期可顺延为 v0.5.1，不阻塞其余交付。

- [ ] **关系图谱可视化（M1）**：把角色设定、好感度变化、共现互动聚合成可缩放关系图，支持按角色筛选「谁知道谁、谁恨谁」，并直接从图上跳到证据消息；纯派生自现有字段，旧存档零改动。底层新增 `src/utils/relationGraph.ts`，视图落在 `StoryGraphModal` 新标签页。
- [ ] **媒体外置收尾（M2）**：OPFS 媒体池补引用索引与保守 GC（当前只写不删），保存落盘按引用缓存省掉全量遍历；同步包按哈希协商、仅补传缺失分片，接收端合并后重建索引。
- [ ] **模块持续瘦身与测试补全（M2）**：继续拆 `useChatGeneration.ts`（905 行）、`sessionMemory.ts`（878 行）与 `vite.config.ts` 内联 dev 代理插件（抽至 `scripts/devProxyPlugin.ts`）；同步 / 导入 / 更新器补齐单测矩阵。
- [ ] **联机同房跑团（M3，beta）**：前置已就绪（`syncDelta.ts` 会话级 diff + `syncClient.ts` 加密通道）；新增 `relayHost.ts`（host 权威状态、房间生命周期、回合事件广播）与 peer 客户端、房间面板 UI。只同步消息增量与知情范围，不做全量存档广播；房主移交 / 断线重连 / guest 越权拒绝需有测试。**进度**：协议层（`roomProtocol.ts`）、host 状态机（`relayHost.ts`）、guest 客户端（`roomPeerClient.ts`）、React 绑定（`useRoomChannel.ts`）与房间面板（`RoomModal.tsx`，顶栏入口）已落地；三处中转已支持房间键的覆盖写与前缀列举；`roomProtocol.test.ts` / `relayHost.test.ts` 通过，另完成浏览器双标签页真机验收（开房 → 加入 → 指令回填 → 关房）。房主移交、断线重连、扩展侧 `room:read` 权限为顺延项。

## 中长期探索（v0.6+）

- [ ] **Web Worker 化重计算**：把 `ragMemory.ts` 的 BM25/向量计算与 `importAssets.ts` 的大文档切分移出主线程；改造时需保持现有单测的同步 import 路径可用。
- [ ] **SQLite 摘要检索（Schema v2）**：现有 `memory_docs` 主键为 `(session_id, msg_index)`，而 `SessionSummary` 没有 `msg_index`，需新增 `doc_type` 列或独立摘要表，并重定义 `max_msg_index` 的过滤语义。
- [ ] **更多酒馆生态规范**：完善 V3 角色卡扩展字段（`assets` 多资产差分、`group_only_greetings` 群聊专属开场白）的导入导出与预设兼容。
- [ ] **鸿蒙 / iOS 跨端探索**：在保持个人站 Web 优先的前提下，探索 ArkWeb / Capacitor 等轻量封装方案。
