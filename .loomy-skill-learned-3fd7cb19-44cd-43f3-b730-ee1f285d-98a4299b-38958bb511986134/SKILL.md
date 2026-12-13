---
name: textai-wiring-audit
description: 在 textai（D:/textai，星语剧场 Starlore）项目里核查或修复「功能只写了、没实际生效」的问题——设置项拖了没反应、组件/导出没人用、默认地址打不通、清空后空间没释放等。用户说“看看哪里有功能只是写了有、没有实际生效的”“这个是不是没接线”“研究一下怎么修复”时使用。只做只读核查与修复方案，不改业务数据；用户确认后再动代码。
---

# textai 空转功能核查

目标是找出「用户能操作、但值没有进入真实请求 / 存储 / 渲染」的地方，并给出可落地的修法。结论必须能落到文件:行，能说清值在哪一段断掉的。

## 项目落点

- 根目录 `D:/textai`；React + Vite + TS 前端（`src/`），Tauri 壳（`src-tauri/`），本地中转（`server/`、`vite.config.ts` 的 dev 中间件），测试在 `tests/`（`node --test`），文档在 `docs/`。
- 类型与字段定义：`src/types/index.ts`（`ApiConfig` / `MediaConfig` / `VoiceConfig` / `ImageGenConfig` / 各 `*Params`）。
- 设置界面：`src/components/settings/`；运行时消费方多在 `src/utils/`（`llmClient.ts`、`llmProtocols.ts`、`samplingProfile.ts`、`mediaSpeech.ts`、`mediaProviders.ts`、`promptBuilder.ts` 等）与 `src/store/`。
- 存档/落盘语义：`src/store/domains/`、`src/store/useStorePersistence.ts`、`src/utils/opfsVault.ts`（Web/OPFS）、`src/utils/localVault.ts`（Tauri）。
- 被视为“设计口径”的三处：`tests/`（断言会固化为“现状”）、`src/data/manualKnowledge.ts`（帮助手册文案）、`docs/`（`v0.5.0-plan.md` 是已知缺口登记表，`media-and-sync.md` 是媒体供应商说明）。三处都可能写着与真实行为相反的话。

## 核查主线

### 1. 配置字段：从 UI 到请求体/存储，读点必须落在运行时路径上

1. 从 `src/types/index.ts` 的配置接口取字段名，逐个 `grep -rn "\b$f\b" src | wc -l` 只看数量没意义——高频出现在 `src/components/settings/`、`src/types/`、`src/data/presets.ts`、`src/store/stateNormalizer.ts` 的字段，很可能只是“能改、能存、从不读”。
2. 去掉 `src/components/settings/`、`src/types/` 后再看剩余命中，剩下的才是潜在读点。
3. 顺着读点走到真正生效的位置：采样参数看 `buildSamplingFields` 是否直接返回空、`llmClient` 拼 payload 时有没有把它带上；开关看被读取的分支是否存在。
4. 判定标准：**UI 可操作 + 值不进入请求体/落盘/渲染 = 空转**。UI 在这一后端下仍然可点、可拖，是问题的放大器，要在报告里点名。

### 2. 组件、导出、store action：写了但没人调用

- 组件挂载：`grep -rn "组件名" src --include=*.tsx | grep -v 定义文件`，为空即从未渲染。
- 死模块、死导出、接口字段未用、props 未传，用脚本扫比逐个看快，但正则要处理坑（见下）。
- store：从 `src/store/useAppStore.ts` 的 `AppStoreContextValue` 抽名字，扫 `src/store/` 之外是否出现。

```python
# 死模块/死导出：注意 import 可能带 .ts/.tsx 后缀，正则必须容忍，否则大量误报
pat = re.compile(r"from ['\"][^'\"]*/" + re.escape(base) + r"(\.tsx?)?['\"]")
```

```python
# 接口字段写了但没人用：字段在本接口块之外一次都没出现
for m in re.finditer(r"(?:export )?interface (\w*(?:Props|Params|Options|Input|Config))\s*\{([^}]*)\}", text, re.S):
    fields = re.findall(r"^\s*(\w+)\??\s*:", m.group(2), re.M)
    outside = text[:m.start()] + text[m.end():]
```

脚本报“没人用”先回读 import 行再下结论。首次扫描时 `src/hooks/*` 整片被报成“从未 import”，原因是实际写法带 `.ts` 后缀（`from './useAutoSummary.ts'`），正则漏了后缀；同类整片命中的结果一律先怀疑扫描规则，不要当结论交给用户。

### 3. 默认地址 / 反代：必须有真实路由兜住

- 供应商默认 `baseUrl` 里出现的路径段（例如 `/volc-tts`、`/__llm_proxy`）要在 `vite.config.ts`、`server/`、nginx 模板、Python 中转里全仓 grep 到路由才算接上；只出现在 `mediaProviders.ts` 的注释里不算。
- 同源拼接 `${window.location.origin}/xxx` 的默认值在桌面端不成立（origin 是 `tauri.localhost` / `tauri://`），Tauri 的 CSP `connect-src` 通常放行 `*`，所以卡点不是 CSP 而是路由不存在。
- 老配置兼容：已经存下旧默认值的用户会继续 404。处理方式是设置页检测到旧值且请求失败时给“改用默认/直连”的按钮，或在迁移时同步换算——静默改写存量值会误伤真正配了反代的用户，先问用户取向。

### 4. 外部接口假设：文档只作参考，用真实请求验

至少要验三件事，再写进结论：预检 `OPTIONS` 的 `Access-Control-Allow-Headers` 里到底有没有你要发的自定义头；鉴权读的是头还是查询参数；带无效凭据是否返回“鉴权读到了”的报错（例如 `401 Invalid X-Api-Key`）而不是“没找到 token”。

实例（已实测过，供应商可能改）：火山 Seed TTS 官方域名的预检只放行 `Content-Type`、`Authorization` 等，**不放行 `X-Api-Key`**；把 key 放进 `?api_key=` 能被读到，直连时还必须去掉 `X-Request-Id`（同样不在放行名单）。所以“文档说用 X-Api-Key”不等于浏览器里能发。

### 5. 反向核对：测试、手册、计划文档

- 测试里断言「当前行为」的用例（比如断言云端不发的字段、断言不认识的模型也照发某个兜底字段）是把缺口固化，不是设计意图；改行为时要同步改断言，否则修复会被测试拦下。
- `src/data/manualKnowledge.ts` 里若写着“云端改抗复读没反应、这不是 bug”，修完就变成错误文案，必须一起改。
- `docs/v0.5.0-plan.md` 明确列出的缺口（如 OPFS 媒体池没有引用计数/GC、同步包未按哈希去重）算计划内；**但计划内不等于不用管**：继续查界面文案与统计是否把它说成已生效（“本地空间已释放”、“占用约 X MB”用内联长度估算，沉降成 `media://` 后天然接近 0）。这种“缺口 + 指标/文案伪装成已生效”按真问题报，并写清适用范围（如只影响 Web + 支持 OPFS 的浏览器，桌面走 Tauri vault 会真的缩分片）。

## 结论分档

报告分三档，每条给 文件:行 + 断链机制 + 用户可感知的影响 + 最小修法：

1. **真·空转**：影响用户，应修（可操作但不生效、默认值指向不存在的东西、兜底字段发给所有后端）。
2. **写了没挂载 / 没人调用**：死代码，容易让人误判还有入口；顺手列清即可，不夸大。
3. **不算 bug 但容易被误判为没生效**：计划内缺口、条件性行为（仅某后端/某平台成立），把条件写出来。

“需一次实测才能定性”的条目单独标出，不要把推测写成结论。

每条结论都要写清前提：哪个平台（Web / Tauri / 安卓）、哪个后端（generic 云端 / 本地）、哪份存档路径。用户会拿报告里的原句反问，只在一处成立的结论写成通例，会直接被推翻；同一句结论至少要说清“什么情况下不成立”。

## 修法口径

- 先给最小改动清单（改哪几个文件、大约几处、核心改动多少行），再说风险与备选，最后把**需要用户拍板的取舍**单独列：例如直连靠查询参数（零部署，但 key 会出现在浏览器与厂商日志）还是自建反代（key 走 header，但得有部署方）；给一个推荐并说明理由。
- 把风险写成用户的选项，而不是自己拍定的红线：外部接口字段可能被严格中转或推理模型拒（400），就在方案里同时给兜底（只在档位非「关」时发，或 400 后剥掉该字段重试一次），并说明成本。
- 改完跑 `npm test`、`npx tsc -b`、`npx oxlint`；涉及外部厂商的改动只能验到鉴权这一步，出声/成图需要用户的真实 key，如实说明。

## 临时脚本

核查用的扫描脚本放 `D:/textai/` 下的临时目录（如 `.tmp-audit/`），用完删掉，不要提交进仓库。