# 星语剧场 v0.5.0 · 深挖报告（代码级）

> 承接上一轮 UI 走查。方法：对纯函数做**真实调用**（Node 直接 import TS 源码，构造最小数据）＋ 关键路径代码追踪；不做猜测性结论。
> 环境：Windows / Chromium 159 / Node 24.21。凡未能在本机复现的，单列在「需真机或真 Key」一节。
> 约定：每条都写清 平台 + 后端 + 触发条件，避免把「某条件下成立」写成通例。

---

## 摘要（按严重度）

| # | 问题 | 档位 | 触发条件 |
| --- | --- | --- | --- |
| A1 | 「共现」关系边默认**完全不出图** | 真·空转 | 所有非「私密发言」场景 |
| A2 | 设定边纯子串匹配，短名/嵌套名误连 | 真·误报 | 角色名 ≤2 字，或名字互为子串 |
| A3 | 双向设定边画成两条重叠直线 | 展示缺陷 | 两人互相在 relationships 提到对方 |
| A4 | 好感边按**名字**归并，同名角色只留一个 | 真·漏数据 | 两个角色卡 name 相同 |
| B1 | merge 时世界书/面具/扩展**一律远端覆盖** | 真·可能丢改动 | 智能合并 + 两端都改过同一本 |
| B2 | 关闭「保留本机 API」后 baseUrl 与 key **跨厂商错配** | 真·会 401 | 两端用的不是同一家服务 |
| C1 | 聊天输入框缺 `safe-area-inset-bottom` | 真·遮挡 | iPhone 刘海/home indicator |
| C2 | 聊天页高度用 `h-dvh`，不吃 `--app-vv-h` | 需真机确认 | iOS Safari 弹软键盘 |

---

## A. 关系图谱

### A1【真·空转】「共现」边在默认路径下恒为 0

**机制**

- `src/utils/relationGraph.ts:262-282`：共现边只从 `message.visibleToCharacterIds` 取端点。
- 该字段只在两处写入：`src/components/chat/useChatGeneration.ts:188-194`

```ts
const visibilityFor = (targetCharacterId?: string) => {
  if (!privateMode && resolveSceneMode(activeSession) !== 'solo') return undefined;
  ...
};
```

即：**只有手动开「私密」或存档是 `solo` 单线隔离时**，消息才带知情列表。

- 而 `solo` 下 `composeVisibleTo` 只回填 `present ∪ target`，其中 `target` 就是发言者自己；`relationGraph.ts:277` 又显式跳过 `target === actor`。所以 solo 实际也几乎产不出边。

**实测**（构造 cast=3 / present=2 的真实会话）

| 场景 | 边数 | 明细 |
| --- | --- | --- |
| 默认 `multi`，未开私密 | 1 | 仅 `setting` |
| `solo` 单线隔离 | 1 | 仅 `setting` |
| 手动私密（在场 2 人） | 2 | `setting` + `interaction` |

**用户可感知**：社区最常见的玩法（多人同场、不点「私密」）打开关系图，永远只有设定边 → 看起来「共现功能坏了」。图例 `StoryGraphModal.tsx:336-339` 却把「共现（互相知情实线/单方虚线）」当成常规能力展示。

**最小修法**（任选其一）

1. **改数据来源（推荐）**：共现边改用 `worldState.presentCharacterIds` 快照 × `speakerId`，即「他说话时谁在场」，与文档注释「谁说话时谁在场（可见）」一致。若存档没有逐消息在场快照，退化为「session 级 present × 每条 assistant 消息」。
2. **不改数据，改预期**：图例与空态文案标注「共现仅在开启私密发言时生成」，并给一条「开启私密发言后可见」的引导。

风险：方案 1 会让边数量显著变多（每条消息 × 在场人数），需配合已有的 `RELATION_GRAPH_FORCE_LAYOUT_LIMIT = 30` 与权重归一化；建议同时把 `interaction` 权重改为按总频次归一，避免长对话里所有边都贴到 1.0。

---

### A2【真·误报】设定边是纯子串匹配

**机制**：`relationGraph.ts:197-206`，`text.toLowerCase()` 里包含 `角色名.toLowerCase()` 就连边，没有任何边界约束。

**实测**

```
[子串] 旅人 -> 旅人们       ← 文本「和旅人们一起旅行」同时含两个名字
[单字] 阿 -> 阿澈, 阿 -> 阿婆 ← 名字只有一个字时，命中率高得离谱
```

**影响**：图上出现并不存在的箭头，且点击边只会跳到该角色卡、无法解释「为什么连」。名字越短越糟（中文单字名、复姓截断）。

**最小修法**：匹配时加两侧边界判定 — 拉丁字母/数字用 `\b`，CJK 用「前后字符不是该名字的延续」启发式；更实际的做法是按名字长度排序后**贪心消费**（命中后把该片段从文本里挖掉，再匹配下一个名字），可同时解决 A2 与「旅人/旅人们」重叠。

改动量：`relationGraph.ts:183-215` 约 20 行。

---

### A3【展示缺陷】双向设定边完全重叠

**机制**：`StoryGraphModal.tsx:466-480` 用 `<line>` 直连两端坐标。甲→乙 与 乙→甲 两条线端点相同、方向相反 → 像素级重叠，后画的盖住前画的；stroke 颜色/宽度也只显示后一条。

**实测**：`甲 relationships='和乙很熟'` + `乙 relationships='和甲很熟'` → `x->y:setting, y->x:setting`，两条边。

**影响**：「这两人互相认识」和「单向提及」在视觉上无法区分，颜色还可能被覆盖成误导色。

**最小修法**：同端点同 kind 的边先在做图阶段合并为一条 `mutual: true`（`RelationEdge` 已有 `mutual` 字段，只是只给 interaction 用）；或渲染时对第二条做 `dy = ±6` 偏移/二次贝塞尔弯曲。

---

### A4【真·漏数据】好感边按名字归并，同名角色只认第一个

**机制**

- `src/utils/affectionHistory.ts:68-70`：`if (name && !seeds.has(name)) seeds.set(name, seed)` —— 以 name 为 key，同名第二个角色被丢弃。
- `relationGraph.ts:251`：`characters.find((c) => c.name?.trim() === summary.name)` —— 只连到第一个同名角色。

**实测**：两张卡都叫「艾琳」，注入 `variables: { '艾琳_好感': 82 }` →

```
edges: affinity:p->__player__(w=1.00)
nodes: p:艾琳, q:艾琳   ← q 永远没有好感边
```

**影响**：导入不同世界书后出现同名角色（很常见：「艾琳」「旅人」这类通用名），第二张卡在本场档案、关系图里的好感永远空白，用户会以为「好感没生效」。

**最小修法**：`buildAffectionHistory` 的 seed key 改为 `id`，展示层再用 `name`；`relationGraph` 按 `speakerId` 反查角色而不是按名字。改动集中在 `affectionHistory.ts:60-95` 与 `relationGraph.ts:238-258`。

> 注：这条也影响「本场档案」面板（同一套 history 数据），属于跨面板问题。

---

### A5【修正上一轮】空态文案其实已经有了

上一轮我说「只有孤点没解释」。实际 `StoryGraphModal.tsx:447-451` 已渲染：

> 当前关系边不足（仅 1 条消息或角色间尚未产生共现、好感变化与互相点名），暂显示为独立节点；继续对话或补充角色关系原文后会自动连线。

**该条撤回**。真正的问题是 A1：文案承诺的「继续对话会自动连线」在默认模式下不会发生。

---

## B. 同步

### B1【真·可能丢改动】merge 时世界书 / 面具 / 扩展一律远端覆盖

**机制**：`src/utils/syncBundle.ts:256-269`

```ts
const characters = mergeById(current.characters, incoming.characters, (a, b) =>
  (b.lastSeenAt ?? b.createdAt) >= (a.lastSeenAt ?? a.createdAt) ? b : a);   // 有时间比较
const worldbooks = mergeById(current.worldbooks, incoming.worldbooks, (_a, b) => b); // 远端一律赢
const personas  = mergeById(current.personas,  incoming.personas,  (_a, b) => b); // 远端一律赢
const extensions = ...                                            (_a, b) => b;   // 远端一律赢
```

**实测**（本机 lastSeenAt=9999 的「本机新改的艾琳」 vs 远端 lastSeenAt=1 的旧版）

```
角色名: 本机新改的艾琳        ← 保留本地 ✅
世界书名: 远端旧世界书        ← 远端覆盖 ❌
```

**用户可感知**：电脑上刚编辑过的世界书，同步一次手机上的旧包就被回滚；角色卡却不会。**同类数据两种语义**，用户无法预期。

**最小修法**：世界书/面具/扩展若已有 `updatedAt` 就按时间比较（与 characters 同构）；没有的话在导入预览里把「即将被覆盖的条目」列出来让用户确认。改动 `syncBundle.ts:260-269` 约 6 行 + 预览区一处列表。

**与文案的冲突**：`SyncModal.tsx:657-659` 写「按 ID 合并，有分歧的存档自动保留副本」—— 副本机制只对 `sessions` 实现（`syncBundle.ts:284-306`），对 worldbooks 等不成立。

---

### B2【真·会 401】关掉「保留本机 API」后，地址与 Key 跨厂商错配

**机制**

- `SyncModal.tsx:82`：`keepLocalConfig` 默认 `true`（好用）。
- 用户手动关掉后 → `syncBundle.ts:322` 走 `inheritApiSecrets(incoming.apiConfig, current.apiConfig)`。
- `syncSecrets.ts:38-53` `fillFromLocal`：**只补空字段**，所以 key 从本机拿，而 `baseUrl` / `model` 用远端（因为导出时 key 被剥离、地址保留）。

**实测**

```
api baseUrl: https://api.deepseek.com/v1 | model: deepseek-chat | key: LOCALKEY
```

即：地址是 DeepSeek，key 是手机端 LM Studio 的占位串。

**用户可感知**：明显是 401/403，但错误信息来自厂商，用户会以为「同步把 key 搞坏了」，很难联想到是「关掉开关」导致的。

**最小修法**：`inheritApiSecrets` 增加同源判定 —— 仅当 `new URL(incoming.baseUrl).host === new URL(local.baseUrl).host` 时补 key；不同源则保持空，并在导入完成提示里加一句「已切换接口地址，请重新填写 Key」。改动 `syncSecrets.ts:38-58` 约 8 行。

---

### B3【修正上一轮】默认不是全量覆盖；「存为文件」也已存在

上一轮我写「导入同步码默认是全量覆盖」「可补存文件/从文件读」。核对代码后两条都不准：

- `SyncModal.tsx:81-82`：初始 `importMode='merge'`、`keepLocalConfig=true`，界面左侧卡片即「智能合并（默认推荐）」。overwrite 还有红色告警 + 「再点一次确认覆盖本机数据」二次确认（`SyncModal.tsx:685-720`）。
- `SyncModal.tsx:478-481`「存为文件」、`SyncModal.tsx:543-551`「从文件读取」均已接线并渲染。

**两条撤回**。B1/B2 才是这条链路上真正的缺口。

---

## C. 移动端

### C1【真·遮挡】聊天输入框没有底部安全区

**机制**：`src/components/chat/Composer.tsx:217`

```tsx
<footer className="relative z-10 shrink-0 border-t border-line bg-raised/90 backdrop-blur-xs px-2.5 py-2.5 sm:px-3">
```

同一项目的另外两处都做了：

- `src/components/ui/Overlay.tsx:188` → `paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))'`
- `src/components/StageVnView.tsx:193` → `paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))'`

`index.html:7` 已声明 `viewport-fit=cover`，所以安全区是生效的 —— 唯独主聊天输入框漏了。

**用户可感知**：iPhone（带 home indicator）上，发送按钮与输入框被压到手势条区域，容易误触上滑退出。

**最小修法**：footer 加 `style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}`，1 处 1 行。

---

### C2【需真机确认】聊天页高度不吃可视视口

**机制**

- `useViewportInsets` 已挂载（`App.tsx:144`），把可视高度写入 `--app-vv-h` / `--app-vv-top`。
- 但**只有浮层用它**：`Overlay.tsx:138-139`、`Overlay.tsx:231`。
- 主聊天容器是 `App.tsx:393` 与 `ChatView.tsx:764` 的 `h-dvh`。

**推断**：安卓 Chrome/WebView 有 `interactive-widget=resizes-content`（`index.html:7`），键盘弹出会缩小布局视口，`dvh` 跟着变 → 没问题。iOS Safari 不支持该关键字，键盘是覆盖层，`dvh` 不变 → footer 可能被键盘盖住。

**为什么没定性**：本机 Chromium 无法模拟 iOS 软键盘；CDP 的 `Emulation` 不改变 `visualViewport` 与键盘叠层关系。已在报告里标注，未当作已验证结论。

**最小修法（若真机确认）**：把聊天根容器高度改为 `min(100dvh, var(--app-vv-h, 100dvh))`，或给 `ChatView` footer 加 `transform: translateY(calc(...))` 跟随 `--app-vv-h`。改动 2 处。

---

## D. 配置字段「只改不读」扫描：干净

按 skill 主线逐个核对了 12 个高价值字段在 `src/components/settings/`、`src/types/`、`src/data/`、`stateNormalizer` 之外的读点：

`samplerBackend` / `experimentalTokenBudget` / `antiRepeat` / `repeatWindow` / `autoRefineMessageThreshold` / `innerThought` / `ttsSpeed` / `autoFromCard` / `worldbookTokenBudget` / `maxPromptTokens` / `ragTopK` / `summaryCharLimit`

**全部有运行时读点**（`samplingProfile.ts`、`contextBudget.ts`、`promptBuilder.ts`、`hybridMemory.ts`、`useSpeech.ts`、`useVoiceDirector.ts`…）。这批设置项是真接线的。

扫描过程中我自己踩了坑，记录一下以免误报：`new RegExp("\\b"+f+"\\b")` 在 TS 模板字符串里会被转成 backspace 字符，第一次跑出来「46/46 字段全部无读点」纯属脚本错误。

---

## E. 需真机 / 真 Key 才能定性的

| 项 | 为什么定不了 | 建议验证方式 |
| --- | --- | --- |
| 导出 Markdown / 存档包的下载是否被 revoke 打断 | `exportMarkdown.ts:69-74` 与 `SyncModal.tsx:205-219` 都是 `a.click()` 后**同步** `revokeObjectURL`；但本机 headless 环境下对照组（延迟 revoke）也不落盘，属于环境限制，不能据此下结论 | 有头 Chrome/桌面包各点一次导出，看 Downloads |
| iOS Safari 键盘遮挡（C2） | 需真机 | iPhone + Safari，聚焦输入框 |
| 真实模型下的共现边与好感边 | 需要真 API 产生带 `visibleToCharacterIds` / `variables` 的历史 | 接 DeepSeek 或本地 LM Studio 跑几轮私密发言 |

---

## F. 修复清单（建议顺序）

**第一批（改动小、收益直接，≈15 行）**
1. `Composer.tsx:217` 加底部安全区 —— 1 行
2. `syncSecrets.ts:38-58` 加同源判定，不同源不补 key + 提示重填 —— ≈8 行
3. `syncBundle.ts:260-269` 世界书/面具/扩展按 `updatedAt` 比较 —— ≈6 行

**第二批（涉及语义，需你拍板）**
4. A1 共现边的数据来源：改 `presentCharacterIds` 快照（真做功能）／还是只改文案（诚实降级）。这是产品取舍，不是纯技术问题。
5. A4 好感/关系按 `id` 归并，替代按 `name` —— 会动到「本场档案」面板，需一起回归。
6. A2/A3 设定边的边界匹配与双向合并 —— 建议与 5 合并成一次「关系图准确性」小重构。

**需要你选一个**：A1 我倾向**先改文案 + 加引导**（半天、零风险），等确认「共现」到底想表达「谁在场」还是「谁被允许知道」后再改算法 —— 因为现在的 `visibleToCharacterIds` 语义是「战争迷雾的知情范围」，直接拿去当「在场」用会把迷雾语义污染进关系图。

---

## G. 本轮未改动任何业务代码

全部结论来自只读核查与纯函数实调用。上面提到的修法都还没落地，等你点头我再动手；改完会跑 `npm test`、`npx tsc -b`、`npx oxlint`。