# 项目路线图（Roadmap）

本文档记录 **星语剧场（Starlore / textai）** 接下来的演进方向。欢迎在 [Issues](https://github.com/whitegivecraig/textai/issues) 中补充建议或认领感兴趣的方向。

> **当前版本：v0.3.2**。已发布能力见「已完成」，未完成项按版本归入「近期」与「中长期」。

---

## 已完成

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

---

## 近期计划（v0.3.x）

- [ ] **Playwright E2E 落地**：覆盖「新建会话 → 导入大文档 / PNG 角色卡 → Agent 工作台一句话改配置 → 刷新验证持久化」主链路。当前只有 `node --test` 纯逻辑层测试，端到端与组件级验证仍空缺。
- [ ] **推送 tag 自动全端构建发布**：`.github/workflows/` 目前只有 `ci.yml`（test / lint / build），尚无 `v*` tag 触发 Web + Windows + Android 的自动产出与 Releases 归档，发布仍靠手工打包。
- [ ] **模块持续瘦身与测试补全**：继续拆分 `agentWorkbench.ts`（1134 行）、`AppStoreProvider.tsx`（968 行）、`ChatView.tsx`（965 行）以及 `vite.config.ts` 内联的 dev 代理插件，进一步扩充单元测试覆盖面。

## 中长期探索（v0.4+）

- [ ] **`.starlorepack` 统一模组包**：角色卡 + 世界书 + 预设 + 正则 + 扩展 + TRPG 规则 + 立绘/BGM 打包导入，媒体资源按内容哈希去重。
- [ ] **增量同步 2.0**：基于 `session.updatedAt` 与媒体哈希做差异传输。注意中转三处（`vite.config.ts` 的局域网中转、`workers/sync-worker.js`、`server/sync-relay.py`）目前都是整包 payload，需同步改造协议。
- [ ] **Web Worker 化重计算**：把 `ragMemory.ts` 的 BM25/向量计算与 `importAssets.ts` 的大文档切分移出主线程；改造时需保持现有单测的同步 import 路径可用。
- [ ] **SQLite 摘要检索（Schema v2）**：现有 `memory_docs` 主键为 `(session_id, msg_index)`，而 `SessionSummary` 没有 `msg_index`，需新增 `doc_type` 列或独立摘要表，并重定义 `max_msg_index` 的过滤语义。
- [ ] **更多酒馆生态规范**：完善 V3 角色卡扩展字段（`assets` 多资产差分、`group_only_greetings` 群聊专属开场白）的导入导出与预设兼容。
- [ ] **鸿蒙 / iOS 跨端探索**：在保持个人站 Web 优先的前提下，探索 ArkWeb / Capacitor 等轻量封装方案。
