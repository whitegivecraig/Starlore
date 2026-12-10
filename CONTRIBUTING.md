# 参与贡献（Contributing）

感谢你关注并愿意参与 **星语剧场（Starlore / textai）** 的开发！无论是修一个错别字、反馈 Bug、完善文档，还是提交新功能 PR，都非常欢迎。

---

## 一、快速搭建本地开发环境

前置要求：**Node.js >= 22.18**（项目直接使用 Node 原生 TypeScript 类型剥离运行 `.ts` 测试，无需额外测试框架；22.18 起该能力默认开启）

```bash
git clone https://github.com/whitegivecraig/textai.git
cd textai
npm install
npm run dev        # 启动本地开发服务，默认 http://localhost:5173
```

本地开发服务内置了零配置跨域代理（`/__llm_proxy`）和局域网同步中转（`/__lan_sync`），可直接连接本地或云端模型测试。

---

## 二、提交前必跑检查

每次提交 PR 前，请确保以下三项全部通过：

```bash
npm test           # 运行核心纯逻辑单元测试（node --test）
npm run lint       # 代码规范检查（oxlint，要求 0 warning / 0 error）
npm run build      # TypeScript 类型检查 + Vite 生产构建
```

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

## 四、如何反馈 Bug 或提需求

- 提交 Bug 时请尽量附上：**运行形态（Web / Windows EXE / Android APK）**、**所用模型与接口类型**、**复现步骤**及控制台/页面报错截图。
- 欢迎优先认领标有 [`good first issue`](https://github.com/whitegivecraig/textai/labels/good%20first%20issue) 的任务，在 Issue 下留言即可开干。

---

## 五、PR 提交流程

1. Fork 本仓库并从 `main` 拉出新分支（如 `feat/xxx` 或 `fix/xxx`）。
2. 完成修改并确保 `npm test && npm run lint && npm run build` 全部通过。
3. 提交 Pull Request，简要说明改动原因、测试方式及界面截图（如有 UI 调整）。
