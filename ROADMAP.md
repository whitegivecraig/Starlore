# 项目路线图（Roadmap）

本文档记录 **星语剧场（Starlore / textai）** 接下来的演进方向。欢迎在 [Issues](https://github.com/whitegivecraig/textai/issues) 中补充建议或认领感兴趣的方向。

---

## 已完成（v0.2.0）

- [x] **多协议大模型适配**：在 `llmClient.ts` / `llmProtocols.ts` 中补齐 Anthropic Claude 原生协议（Prompt Caching + Prefill）及 Google Gemini 原生接口支持。
- [x] **沙盒交互卡片桥接**：为 `SandboxFrame.tsx` 增加基于白名单 `postMessage` 的 `window.Starlore` 安全桥接，支持读写当前会话变量。
- [x] **角色与世界观自动化升级**：常驻配角自动转正补全、重要物品/势力/规则自动入世界书、角色关系现状自动追踪、导入/深层分支提前生成前情提要。
- [x] **防上下文爆炸三道预算防线**：总字符预算 + 世界书 3600 字预算 + 活跃配角最多 5 位，并优化跨存档共享记忆优先摘录世界变化与关键事件。
- [x] **移动端与媒体体验打磨**：修复 Android APK 状态栏与安全区、移动端软键盘视口自适应、TTS 流水线预合成消除句间卡顿。

## 近期计划（v0.2.x）

- [ ] **模块持续瘦身与测试补全**：继续拆分 `CharactersPanel.tsx`、`ChatView.tsx`、`useChatGeneration.ts` 与 `mediaClient.ts`，进一步扩充单元测试覆盖率。

## 中长期探索（v0.3+）

- [ ] **可选本地语义向量检索**：在保留零依赖 BM25 的前提下，支持接入 Embedding 接口或浏览器端轻量模型提升跨表达回忆召回率。
- [ ] **世界书 Token 预算控制**：引入精确 Token 估算与条目竞价截断，适配小上下文模型。
- [ ] **更多酒馆生态规范**：完善 V3 角色卡扩展字段（如群聊问候语、多资产差分）的导入导出与预设兼容。
- [ ] **鸿蒙 / iOS 跨端探索**：在保持个人站 Web 优先的前提下，探索 ArkWeb / Capacitor 等轻量封装方案。
