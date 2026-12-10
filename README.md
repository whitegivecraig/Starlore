# 星语剧场（Starlore / textai）

[![CI](https://github.com/whitegivecraig/textai/actions/workflows/ci.yml/badge.svg)](https://github.com/whitegivecraig/textai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/whitegivecraig/textai?label=Download)](https://github.com/whitegivecraig/textai/releases/latest)

> **一个本地优先、隐私安全的多角色 AI 互动剧场与角色扮演应用（Web / Windows / Android）。**
> 所有角色卡、世界书、剧情存档与 API Key 均保存在本地；原生兼容本地推理（LM Studio / Ollama）与 OpenAI / Claude / Gemini 协议，提供 **Web 静态包 / Windows 安装包与绿色单文件版 / Android APK** 全端交付。

---

## ✨ 核心亮点

- **🎭 导演级多人剧场与跑团**：支持 **多人同场（`multi`）/ 单线隔离（`solo`）** 一键切换、**挂机剧场（自动演戏）** 与 **TRPG 跑团判定**；AI 自动判断发言人并匹配气泡，也可手动指定回复人或用旁白指令跳时间、切场景。
- **🌱 剧情自演化与防爆炸记忆**：长对话自动生成 **五段式长期摘要** + 纯前端 **BM25 中文轻量 RAG**；自动微调角色好感/性格与 **关系现状**，常驻薄配角自动转正补全，新地点 / 物品 / 势力 / 规则自动登记入世界书（支持增量更新与三道上下文预算防线）。
- **📚 超大世界书压缩与旁路模型（Sidecar）**：支持 **80 万字+** 巨型世界书安全导入与压缩——提供 **0 Token 无损瘦身另存** 与 **AI 分批提炼另存**（绝不修改原书），并可将分块、摘要、角色卡优化等杂活交给低成本旁路模型；内置 **上下文透视器**，实时查看各部分 Token 消耗。
- **🤖 AI 管家与内置手册工作台**：桌面端（`Ctrl/Cmd+K`）与移动端常驻入口，支持自然语言模糊匹配，根据内置手册直接生成设置变更 JSON，经你确认预览后生效，并支持一键撤销。
- **📜 多协议与酒馆生态兼容**：原生支持 **OpenAI 兼容 / Anthropic Claude（Prompt Caching）/ Google Gemini** 三大协议；兼容导入/导出 **SillyTavern V1/V2/V3 角色卡（PNG / JSON）**、内嵌世界书、正则脚本、预设与扩展插件。
- **🎨 媒体导演、舞台与自定义 UI 皮肤**：文本模型自动分镜生图与推断音色（TTS 流水线预合成）；角色情绪差分舞台与沙盒 HTML 状态卡（支持 `window.Starlore` 与 `window.StarloreUI` 扩展接口）；支持自定义 PC/手机双端背景图与 CSS/JSON 皮肤导入。
- **🔐 端到端加密与多端同步**：支持 **ChaCha20-Poly1305 加密短码**、离线压缩码以及 **同 Wi-Fi 零配置局域网中转**，电脑接本地模型、手机走云端 API，进度无缝合并。

<details>
<summary>展开查看完整功能清单（流式续写、显示清洗、主题与响应式等）</summary>

- **流式输出与分支**：思考型模型 reasoning 单独计数；支持随时中断、截断就地续写（自动去重）、swipe 多版本重生成、从任意消息派生分支、6 秒误删撤销。
- **AI 一句话建卡**：输入自然语言描述即可生成带外在习惯、内心执念与反差记忆点的立体角色卡。
- **展示层清洗规则**：按顺序执行字面量/正则查找替换，只改显示不改存档原文。
- **双主题与响应式**：内置「星夜（深色）」与「晨雾（浅色）」双主题，刷新不闪白；宽屏常驻侧栏、移动端自动适配抽屉与安全区。
- **纯前端容错存储**：`localStorage` 优先，超过 5MB 自动转存分片 `IndexedDB`（配图独立剥离）；内置全局与单卡 `ErrorBoundary`，支持抢救导出本地快照。

</details>

---

## 🚀 快速开始

### 方式一：直接下载安装包（开箱即用）

前往 [GitHub Releases](https://github.com/whitegivecraig/textai/releases/latest) 下载：
- **Windows 绿色单文件版**：`Starlore-Portable-x64.exe`（免安装，双击即用）
- **Windows 安装版**：`Starlore-Setup-x64.exe` / `Starlore-x64.msi`
- **Android 手机端**：`Starlore-Android-arm64.apk`
- **Web 静态包**：`starlore-v<version>-web.zip`

### 方式二：本地开发运行

前置要求：**Node.js >= 22.18**（单元测试直接运行 `.ts`，依赖 Node 原生 TypeScript 类型剥离，22.18 起默认开启）

```bash
git clone https://github.com/whitegivecraig/textai.git
cd textai
npm install
npm run dev        # 默认 http://localhost:5173（仅本机；内置跨域代理与同步中转）
# 手机局域网同步：VITE_LAN_SYNC=1 npm run dev
# 局域网 LLM 代理还需：VITE_LAN_LLM_PROXY=1 VITE_DEV_PROXY_TOKEN=<长随机令牌>
```

常用校验与构建命令：

```bash
npm test           # 运行核心纯逻辑单元测试
npm run lint       # oxlint 代码检查
npm run build      # TypeScript 检查 + 生产包构建（输出至 dist/）
VITE_BASE=rp npm run build   # 部署到 /rp/ 子路径
```

---

## 📚 进阶文档

- [世界书触发、宏引擎与长期记忆机制](docs/worldbook.md)
- [本地推理调优（LM Studio / Ollama / AMD Vulkan）与跨域代理](docs/local-inference.md)
- [媒体导演（生图 / 语音）与多端加密同步 / 自托管中转](docs/media-and-sync.md)
- [项目路线图（Roadmap）](ROADMAP.md)
- [参与贡献指南（Contributing）](CONTRIBUTING.md)

---

## 🤝 参与贡献 & 开源协议

欢迎通过 [Issues](https://github.com/whitegivecraig/textai/issues) 反馈问题或认领 [`good first issue`](https://github.com/whitegivecraig/textai/labels/good%20first%20issue) 提交 PR，详情请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

本项目基于 [MIT License](LICENSE) 开源。
