# 更新日志（Changelog）

本文件记录 **星语剧场（Starlore / textai）** 各版本的变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

> **升级前请先读「⚠️ 破坏性变更」**：涉及自托管代理与局域网调试的用户需要按迁移步骤调整配置，否则相关功能会直接不可用。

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
