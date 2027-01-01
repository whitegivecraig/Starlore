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

> **星语剧场（Starlore）是一个本地优先、隐私安全的多角色 AI 互动剧场与角色扮演应用（Web / Windows / Android）。**
>
> 导入角色卡、建一个世界，就能和一群有性格、有记忆的角色同场开演：多人同场、视觉小说舞台、自动演戏、长期记忆与关系变化都在一个应用里完成。所有角色卡、世界书、剧情存档与 API Key 都只保存在你的设备上。
>
> **▶ [在线试玩（免安装，打开即用）](https://whitegivecraig.github.io/Starlore/)** ｜ **[下载 Windows / Android 客户端](https://github.com/whitegivecraig/Starlore/releases/latest)**
>
> *(Web 版支持自带 DeepSeek / 硅基流动 / Gemini / OpenRouter 等允许 CORS 的接口直接体验；如需无 CORS 限制直连任意中转站或使用本地模型，推荐下载 Windows / Android 原生版。)*
> **🛡️ 长期维护**：路线图公开、每次提交过 CI 门禁、存档可导出可回滚、MIT 开源无锁定 —— 详见下方「长期维护与可靠交付」。

---

## 🖼️ 界面预览

| 剧场主界面 · 星夜（深色） | 剧场主界面 · 晨雾（浅色） |
| :---: | :---: |
| ![剧场主界面 · 星夜（深色）](docs/screenshots/main-theater.png) | ![剧场主界面 · 晨雾（浅色）](docs/screenshots/main-theater-light.png) |
| **视觉小说舞台（VN）** | **AI 管家 · 内置手册** |
| ![视觉小说舞台](docs/screenshots/vn-stage.png) | ![AI 管家](docs/screenshots/agent-butler.png) |

<p align="center">
  <img src="docs/screenshots/mobile-main.png" width="300" alt="手机端主界面（390px）" />
  <br /><sub>手机端 · 390px 自适应</sub>
</p>

---

## 🎯 为什么是星语剧场？

- **比酒馆轻**：不用折腾 Docker、插件和预设——装好就有完整跑团预设《潮汐之下》（导演 + 7 位 NPC + 世界书 + 三幕大纲），打开即可开聊；Windows 绿色版双击即用，安卓装 APK 即用。
- **比轻度聊天前端深**：多人同场、视觉小说舞台、自动演戏、长期记忆、超大世界书、加密联机，一个应用全包。
- **数据归你**：本地优先、随时导出，MIT 开源，可自托管、可自建中转，不绑定任何一家模型厂商。

---

## ✨ 核心亮点

- **📖 长剧情记得住**：聊到一千楼也不串戏、不忘设定；自动总结 + 长期记忆 + 事实账本，角色会记得你们之间的经历，重要伏笔不会丢。
- **🎭 多人同场，像真的在演戏**：多个角色同场互动，AI 自动判断谁在说话；支持视觉小说舞台、自动演戏（挂机剧场）、内心独白与关系图谱，也可以指定发言人、用旁白跳时间或切场景。
- **📚 超大世界书也塞得下**：80 万字+ 的世界书可以安全导入并压缩（无损瘦身或 AI 提炼另存，绝不改原书），内置上下文透视器看清每一份 Token 花在哪。
- **🤖 一句话调设置、做内容**：内置 AI 管家（`Ctrl/Cmd+K`），说人话就能改设置、做预设、写角色卡、搭世界观——先预览、确认后应用，可一键撤销。
- **🎲 熟人开团零门槛**：房主一个人配好模型，复制一键邀请链接发给朋友，点开就能入房；支持战争迷雾私密剧情、暗骰、端到端加密与免费自建中转。
- **🔐 数据只在你手里**：所有角色卡、世界书、存档与 API Key 都存在本地；支持加密短码、同 Wi-Fi 局域网与多端同步。
- **🎨 声音、画面与皮肤**：文本模型可自动分镜配图、推断音色朗读；支持角色情绪立绘舞台、沙盒 HTML 状态卡，以及自定义 PC / 手机背景与 CSS/JSON 皮肤。
- **📜 兼容酒馆生态**：可导入导出 SillyTavern 角色卡（PNG / JSON）、内嵌世界书、正则脚本、预设与扩展插件；原生支持 OpenAI 兼容 / Claude / Gemini 三大协议与本地推理（LM Studio / Ollama）。

<details>
<summary>展开查看技术细节与完整功能清单（给想深挖的人）</summary>

- **记忆与检索**：五段式长期摘要 + 前端 BM25 / SQLite FTS5 混合记忆 + 三道上下文预算防线；角色自动演化严格保护用户**暗线剧情**与手工设定，拦截一次性事件写入性格，防止长对话反复重演旧事件。
- **世界书压缩与旁路模型（Sidecar）**：**0 Token 无损瘦身另存**与 **AI 分批提炼另存**；分块、摘要、角色卡优化等杂活可交给低成本旁路模型。
- **多协议**：OpenAI 兼容 / Anthropic Claude（Prompt Caching）/ Google Gemini。
- **流式输出与分支**：思考型模型 reasoning 单独计数；支持随时中断、截断就地续写（自动去重）、swipe 多版本重生成、从任意消息派生分支、6 秒误删撤销。
- **AI 一句话建卡**：输入自然语言描述即可生成带外在习惯、内心执念与反差记忆点的立体角色卡。
- **展示层清洗规则**：按顺序执行字面量/正则查找替换，只改显示不改存档原文。
- **双主题与响应式**：内置「星夜（深色）」与「晨雾（浅色）」双主题，刷新不闪白；宽屏常驻侧栏、移动端自动适配抽屉与安全区。
- **纯前端容错存储**：`localStorage` 优先，超过 5MB 自动转存分片 `IndexedDB`（配图独立剥离）；内置全局与单卡 `ErrorBoundary`，支持抢救导出本地快照。
- **扩展接口**：沙盒 HTML 状态卡（`window.Starlore` 与 `window.StarloreUI`）。
- **加密与同步**：ChaCha20-Poly1305 加密短码、离线压缩码、同 Wi-Fi 零配置局域网中转。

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
