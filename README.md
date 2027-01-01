# 星语剧场（Starlore）

[![CI](https://github.com/whitegivecraig/Starlore/actions/workflows/ci.yml/badge.svg)](https://github.com/whitegivecraig/Starlore/actions/workflows/ci.yml)
[![Web Demo](https://img.shields.io/badge/▶_在线试玩-GitHub_Pages-7b6cf6)](https://whitegivecraig.github.io/Starlore/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/whitegivecraig/Starlore?label=Download)](https://github.com/whitegivecraig/Starlore/releases/latest)

[![总下载量](https://img.shields.io/github/downloads/whitegivecraig/Starlore/total?style=flat-square&label=总下载量)](https://github.com/whitegivecraig/Starlore/releases)
[![最新版下载](https://img.shields.io/github/downloads/whitegivecraig/Starlore/latest/total?style=flat-square&label=最新版下载)](https://github.com/whitegivecraig/Starlore/releases/latest)
[![GitHub Stars](https://img.shields.io/github/stars/whitegivecraig/Starlore?style=flat-square&label=Stars)](https://github.com/whitegivecraig/Starlore/stargazers)
[![月均提交](https://img.shields.io/github/commit-activity/m/whitegivecraig/Starlore?style=flat-square&label=月均提交)](https://github.com/whitegivecraig/Starlore/commits/main)
[![最近发布](https://img.shields.io/github/release-date/whitegivecraig/Starlore?style=flat-square&label=最近发布)](https://github.com/whitegivecraig/Starlore/releases)

> **一个本地优先、隐私安全的多角色 AI 互动剧场与角色扮演应用（Web / Windows / Android）。**
> 所有角色卡、世界书、剧情存档与 API Key 均保存在本地；原生兼容本地推理（LM Studio / Ollama）与 OpenAI / Claude / Gemini 协议，提供 **在线 Web 版 / Windows 安装包与绿色单文件版 / Android APK** 全端交付。
>
> **▶ [在线试玩（免安装，打开即用）](https://whitegivecraig.github.io/Starlore/)** ｜ **[下载桌面端 / Android APK](https://github.com/whitegivecraig/Starlore/releases/latest)**
> *(Web 版支持自带 DeepSeek / 硅基流动 / Gemini / OpenRouter 等允许 CORS 的接口直接体验；如需无 CORS 限制直连任意中转站或使用本地模型，推荐下载 Windows / Android 原生版。)*
> **🛡️ 长期维护**：路线图公开、每次提交过 CI 门禁、存档可导出可回滚、MIT 开源无锁定 —— 详见下方「长期维护与可靠交付」。

---

## 🖼️ 界面预览

| 多角色同场剧场主界面 | 角色卡工坊与导演 2.0 |
| :---: | :---: |
| ![多角色同场剧场主界面](docs/screenshots/main-theater.png) | ![角色卡工坊与导演 2.0](docs/screenshots/character-editor.png) |
| **世界书管理与无损 / AI 提炼** | **上下文透视与花费省流诊断** |
| ![世界书管理与提炼](docs/screenshots/worldbook.png) | ![上下文透视与花费诊断](docs/screenshots/context-inspector.png) |

---

## ✨ 核心亮点

- **📖 长剧情不崩、千楼不断线**：五段式长期摘要 + 前端 BM25 / SQLite FTS5 混合记忆 + 三道上下文预算防线；角色自动演化严格保护用户**暗线剧情**与手工设定，拦截一次性事件写入性格，防止长对话反复重演旧事件。
- **🎲 熟人零门槛同场带团**：只需要 DM 一方配置模型与 API，复制**一键邀请链接**发给朋友即可点开入房（自动带入房间码与中转地址），支持端到端加密、战争迷雾私密剧情、暗骰与免费自建中转（Cloudflare Worker / Docker / Python）。
- **🎭 导演级多人剧场**：支持 **多人同场（`multi`）/ 单线隔离（`solo`）** 一键切换、**挂机剧场（自动演戏）**、内心独白与关系图谱；AI 自动判断发言人并匹配气泡，也可手动指定回复人或用旁白指令跳时间、切场景。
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

## 🛡️ 长期维护与可靠交付

星语剧场会作为**长期项目**持续维护：功能持续迭代，但**稳定性修复与存档兼容永远优先于新功能**。以下不是口号，而是已经落到仓库里的机制：

- **持续发版，进度透明**：自首次发布以来已累计发布 40+ 个版本，每个版本的变更都完整记录在 [`CHANGELOG.md`](CHANGELOG.md)；近期重点与中长期方向全部公开在 [`ROADMAP.md`](ROADMAP.md)，不打哑谜。
- **每次提交都过质量门禁**：GitHub Actions CI 对每次推送与 PR 运行 **单元测试、oxlint、架构护栏（`check:arch`）、生产构建、真实浏览器 E2E**，以及 Rust 侧的 **`clippy -D warnings` 与 `cargo test`**；任一环节失败都会在 CI 中标红。
- **升级不丢档**：存档支持一键导出备份，浏览器存储超限自动分片转存 IndexedDB / OPFS；分片存储带「上一版」回滚与启动恢复诊断，遇到异常还有全局错误边界的抢救导出。旧版本存档保持向后兼容、平滑升级，涉及配置的破坏性变更会在更新日志中提前标注并给出迁移步骤。
- **数据只属于你**：角色卡、世界书、剧情存档与 API Key 默认只保存在本机；多端同步采用端到端加密，中转服务不接触明文；内置同步密钥不入 URL 等安全约束。
- **开源无锁定**：MIT 协议，代码完全公开可审计；Web 端可自托管，同步 / 联机中转可自建（Cloudflare Worker / Docker / Python），模型可接任意 OpenAI / Claude / Gemini 兼容接口或本地推理，不绑定任何一家云服务。
- **反馈有渠道**：内置 Bug 反馈与功能建议模板，路线图中的未完成项欢迎认领，标注 `good first issue` 的条目适合首次贡献；完整流程见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

> 我们承诺：**只要你在用，这个项目就会持续更新**——修复不会停、兼容不会断、你的数据随时可以完整带走。

---

## 🚀 快速开始

### 方式一：在线试玩或下载安装包（开箱即用）

- **在线 Web 试玩（免安装）**：直接打开 [https://whitegivecraig.github.io/Starlore/](https://whitegivecraig.github.io/Starlore/)
- 前往 [GitHub Releases](https://github.com/whitegivecraig/Starlore/releases/latest) 下载原生客户端（免 CORS 限制，支持本地模型与全量持久化）：

| 平台 | 安装包 | 说明 | 累计下载 |
| --- | --- | --- | --- |
| Windows 绿色单文件版 | `Starlore-Portable-x64.exe` | 免安装，双击即用 | [![Windows 绿色版下载](https://img.shields.io/github/downloads/whitegivecraig/Starlore/Starlore-Portable-x64.exe?style=flat-square&label=下载)](https://github.com/whitegivecraig/Starlore/releases) |
| Windows 安装版 | `Starlore-Setup-x64.exe` | 标准安装向导 | [![Windows 安装版下载](https://img.shields.io/github/downloads/whitegivecraig/Starlore/Starlore-Setup-x64.exe?style=flat-square&label=下载)](https://github.com/whitegivecraig/Starlore/releases) |
| Windows MSI | `Starlore-x64.msi` | 适合批量部署 / 系统管理 | [![Windows MSI 下载](https://img.shields.io/github/downloads/whitegivecraig/Starlore/Starlore-x64.msi?style=flat-square&label=下载)](https://github.com/whitegivecraig/Starlore/releases) |
| Android 手机端 | `Starlore-Android-arm64.apk` | arm64 原生安装包 | [![Android 下载](https://img.shields.io/github/downloads/whitegivecraig/Starlore/Starlore-Android-arm64.apk?style=flat-square&label=下载)](https://github.com/whitegivecraig/Starlore/releases) |
| Web 静态包 | `starlore-v<version>-web.zip` | 可部署到任意静态托管 | — |

> 📊 **下载量说明**：以上徽章由 shields.io 实时读取 GitHub Releases 统计，随每次下载自动更新（「总下载量」含 `SHA256SUMS.txt` 校验文件等全部资产）。每个安装包都可与同页的 `SHA256SUMS.txt` 比对校验完整性。

### 方式二：本地开发运行

前置要求：**Node.js >= 22.18**（单元测试直接运行 `.ts`，依赖 Node 原生 TypeScript 类型剥离，22.18 起默认开启）

```bash
git clone https://github.com/whitegivecraig/Starlore.git
cd Starlore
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
- [媒体导演（生图 / 语音）与多端加密同步](docs/media-and-sync.md)
- [自建同步与联机房间中转部署指南（Cloudflare Worker / Docker / Python）](docs/deploy-relay.md)
- [项目路线图（Roadmap）](ROADMAP.md)
- [参与贡献指南（Contributing）](CONTRIBUTING.md)

---

## 🤝 参与贡献 & 开源协议

欢迎通过 [Issues](https://github.com/whitegivecraig/Starlore/issues) 反馈问题或认领 [`good first issue`](https://github.com/whitegivecraig/Starlore/labels/good%20first%20issue) 提交 PR，详情请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

本项目基于 [MIT License](LICENSE) 开源。
