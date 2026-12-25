# 参与贡献（Contributing）

感谢你关注并愿意参与 **星语剧场（Starlore / textai）** 的开发！无论是修一个错别字、反馈 Bug、完善文档，还是提交新功能 PR，都非常欢迎。

---

## 一、快速搭建本地开发环境

前置要求：**Node.js >= 22.18**（项目直接使用 Node 原生 TypeScript 类型剥离运行 `.ts` 测试，无需额外测试框架；22.18 起该能力默认开启）

```bash
git clone https://github.com/whitegivecraig/Starlore.git
cd textai
npm install
npm run dev        # 启动本地开发服务，默认 http://localhost:5173
```

本地开发服务内置了零配置跨域代理（`/__llm_proxy`）和局域网同步中转（`/__lan_sync`），可直接连接本地或云端模型测试。

---

## 二、提交前必跑检查

每次提交 PR 前，请确保以下四项全部通过：

```bash
npm test           # 运行核心纯逻辑单元测试（node --test）
npm run lint       # 代码规范检查（oxlint，要求 0 warning / 0 error）
npm run check:arch # 架构护栏：行数棘轮 / 分层反向依赖 / PersistedState Schema 守门
npm run build      # TypeScript 类型检查 + Vite 生产构建
```

发版硬门槛还包括 `npm run test:e2e`（真实浏览器回归，详见第五节）。

---

## 三、目录结构速览

```text
src/
  store/
    AppStoreProvider.tsx      # 状态协调与持久化水合层
    stateNormalizer.ts        # 初始化与状态归一化
    domains/                  # 纯函数领域模块（session / character / worldbook / persona&summary）
  components/
    chat/                     # 聊天主视图、输入区、流式生成钩子
    settings/                 # 角色卡 / 世界书 / 面具 / 剧情玩法 / 记忆 / API / 媒体面板
    ui/                       # 基础 UI 组件库（Button / Modal / Drawer / Form 等）
    ErrorBoundary.tsx         # 全局与单卡错误边界
  utils/                      # 提示词组装、世界书匹配、宏引擎、RAG、生图/语音导演、加密同步
tests/                        # 单元测试
docs/                         # 深度功能与部署文档
workers/                      # Cloudflare Workers 代理与同步中转脚本
server/                       # Python 自托管同步中转服务
src-tauri/                    # Windows 桌面端 / Android 端 Tauri 工程
```

### 编码约定
1. **领域逻辑尽量纯函数化**：涉及存档/角色/世界书状态变更的逻辑，优先放在 `src/store/domains/` 或 `src/utils/`，并补充单元测试到 `tests/`。
2. **复用基础 UI 组件与设计令牌**：新增界面优先使用 `src/components/ui/` 组件及 `src/index.css` 中的主题变量，不在组件内写死 `#hex` 颜色，保证「星夜 / 晨雾」双主题正常切换。
3. **保护用户隐私与数据安全**：不要在代码、测试或文档中写入真实的 API Key、公网服务器 IP 或个人密钥。

---

## 四、架构护栏与功能分层（Tier 0 / Tier 1 / Tier 2）

代码库按「变更频率 × 出错代价」分为三层，维护策略各不相同。新增代码前先判断它属于哪一层，再决定能改什么、不能改什么。

### Tier 0 · 核心内核（冻结区）

`src/store/domains/*`、`src/store/stateNormalizer.ts`、`src/store/useAppStore.ts` 的 `PersistedState`、`src/types/*`，以及 `src/utils/` 下无 UI 依赖的纯逻辑（id、加密、BM25、世界书匹配、提示词组装等）。这一层只接受缺陷修复与向后兼容的增量：修改字段或行为必须同步更新归一化逻辑并补充单测；新增持久化字段会被 `check:arch` 的 Schema 守门拦截，确属纯内存 / 运行期字段时用注释白名单显式豁免。

### Tier 1 · 核心差异化（受控演进区）

世界书压缩 / 匹配、RAG 与剧情记忆、导演引擎、TRPG 引擎、媒体导演等 `src/utils/` 领域模块。可以演进，但必须保持纯函数化：不得引入 React / 组件反向依赖（`check:arch` 会拦截），并随功能补充 `tests/` 单元测试。

### Tier 2 · 冻结扩容区

`src/components/settings/*` 设置面板、顶栏入口与各类 UI 扩展。默认策略是「复用而不是新增」：新设置项先并入既有面板；确需新面板或新顶栏入口时，必须在 PR 描述里说明无法并入的原因。每个面板单文件不得超过 500 行，行数棘轮会直接拦截新增超长文件。

---

## 五、AI 辅助开发反膨胀约定

为防止代码库在 AI 批量生成下反弹回「千行单体」，约定如下：

1. **Schema 冻结，优先复用**：新增数据前先检查 `PersistedState` 与 `src/types/*` 是否已有承载字段，禁止随手往持久化结构里加字段。确需新增时，必须同步修改 `stateNormalizer.ts` 处理旧存档缺省，并通过 `npm run check:arch` 的 Schema 守门。
2. **不轻易新增顶栏 / 设置项**：优先合并进现有面板与 `src/components/ui/` 基础组件；新增入口需在 PR 中给出「为什么不能并入既有位置」的说明。
3. **单文件 ≤ 500 行**：新增文件超过 500 行会被行数棘轮直接拦截；存量超长文件记录在 `scripts/arch-baseline.json`，只允许缩小，不允许超过基线 +10 行。确实需要刷新基线时运行 `node scripts/arch-guard.mjs --update-baseline`，并在 PR 中说明原因。
4. **发版硬门槛**：`npm run check:arch` 与 `npm run test:e2e` 是发版硬门禁（已接入 CI `verify` job）；PR 合并前至少通过 `npm test`、`npm run lint`、`npm run check:arch` 与 `npm run build`。
5. **AI 生成代码自查**：提交前检查 diff 是否引入了新的第三方依赖、新的顶层面板 / 入口或新的持久化字段——这三类是历史上代码库膨胀返工的主要来源。

---

## 六、如何反馈 Bug 或提需求

- 提交 Bug 时请尽量附上：**运行形态（Web / Windows EXE / Android APK）**、**所用模型与接口类型**、**复现步骤**及控制台/页面报错截图。
- 欢迎优先认领标有 [`good first issue`](https://github.com/whitegivecraig/Starlore/labels/good%20first%20issue) 的任务，在 Issue 下留言即可开干。

---

## 七、PR 提交流程

1. Fork 本仓库并从 `main` 拉出新分支（如 `feat/xxx` 或 `fix/xxx`）。
2. 完成修改并确保 `npm test && npm run lint && npm run check:arch && npm run build` 全部通过。
3. 提交 Pull Request，简要说明改动原因、测试方式及界面截图（如有 UI 调整）。
