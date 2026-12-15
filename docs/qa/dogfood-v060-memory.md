# 星语剧场 v0.6.0 · 记忆引擎狗食实测报告（真机 60 + 200 轮）

> 测试时间：2026-12-15　环境：Windows / AMD RX 7800 XT 16 GB / LM Studio（OpenAI 兼容接口）/ Node v24
> 脚本：`scripts/dogfood-memory-probe.ts`（299 行，走应用真实链路）
> 数据文件：`docs/qa/memory-probe-v060-report.json`（60 轮）、`docs/qa/memory-probe-v060-report-200.json`（200 轮）
> **最终跑批模型：Qwen3-1.7B-Instruct（Q4_K_M，魔搭 `unsloth/Qwen3-1.7B-GGUF`），全量 GPU 加载**
> 对照基线：`qwen/qwen3-vl-4b`（v0.5.9 与 v0.6.0 早期跑批使用，见第四节）

---

## 一、结论先说（最终跑批：全部红线通过）

| 项目 | 结果 |
| --- | --- |
| **mode 60（4 暗号）** | **提示词存活率 4/4 = 100%**，0 真空、0 丢失 ✅ |
| **mode 200 事实账本留存** | **12/12 = 100%** ✅（被推翻也算留存） |
| **状态推翻** | 「铁锚客栈」第 80 轮被「大火歇业」终结 → status = **resolved** ✅ |
| **提示词平台期** | 第 40→200 轮采样峰值 **9,938 字 ≤ 10,500** ✅（长尾不再增长） |
| **同义转述召回** | **4/4** 全部经【锚点速览】常驻命中 ✅ |
| 第 200 轮在场暗号 | **12/12** |

**mode 60 采样**（每 20 轮，提示词总字数）：

| 轮次 | 20 | 40 | 60 |
| --- | --- | --- | --- |
| 提示词字数 | 10,498 | 10,199 | 10,652 |

**mode 200 采样**：

| 轮次 | 20 | 40 | 60 | 80 | 100 | 120 | 140 | 160 | 180 | 200 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 提示词字数 | 8,950 | 9,282 | 9,673 | 9,938 | 9,379 | 9,715 | 9,572 | 9,672 | 9,787 | 9,835 |

单轮异常如实记录：第 179 轮出现一次 API `fetch failed`（引擎瞬时抖动），探针按设计记录并继续，未影响封存与红线统计；封存调用现已内置 3 次有限重试（5.5 分钟 / 25.9 分钟两次跑批除该轮外无失败）。

---

## 二、测试方法（与线上同一套链路）

探针直接 import 应用源码，不手工拼接：每凑够 `EPISODE_CHUNK_MESSAGES`(16) 条消息调 `sealEpisode` 真实封存；每轮先 `buildEverMemorySection`（硬预算稳态段）+ 复刻 `prefetchRagHits`（别名扩展 `expandRecallQueryWithFacts`、往期幕志 `pickArchivedSummariesForRecall`、BM25 `retrieveRelevantHistory`）→ `buildPromptMessages` 出最终提示词发给真模型。提示词体积口径与 v0.5.9 基线一致（`built.messages` 字符和）。

---

## 三、跑批中发现并修复的缺陷（每条都有回归单测）

1. **防漏门禁误判**（早期 qwen4b 跑批）：`sealEpisode` 曾把「幕志散文里出现锚点」视为已覆盖，模型没写 `factsAdd` 时锚点永远不入账（「霜盐」第 33 轮真空）。修复：门禁证据只认模型显式添加。
2. **锚点可见性**：上下文裁剪会把原文挤出窗口，无词面重合时别名扩展 / BM25 都不触发（「霜盐」第 29 轮真空）。修复：`buildEverMemorySection` 新增【锚点速览】。
3. **轨 A 扫描器嵌套引号漏检**（最终 qwen17b 跑批暴露）：`scanDialogueEntities` 的旧正则会被外层弯引号吞掉内层直角引号（`“那批叫「霜盐」的货…”` 只扫到无效长串），导致「霜盐」完全未入账。修复：按引号族分别匹配、重叠时优先取更短的内层；新增扫描器与 `sealEpisode` 两级回归。
4. **【锚点速览】只列 active**（最终 qwen17b 跑批暴露）：1.7B 倾向过度 `factsResolve`，曾致末轮在场暗号 0/12。修复：速览纳入 active + resolved（被结清的锚点名也要能确定性可见）；修复后末轮 12/12、同义转述 4/4。

---

## 四、模型与速度说明（为什么最终跑批换成 1.7B）

- v0.5.9 与 v0.6.0 早期跑批使用 `qwen4b`。实测中发现本机显存被另一本地推理应用（Strata，加载 Qwen4-35B-A3B，约 11.8 GB）占满，LM Studio 自动 offload 只能上载约 1.1 GB，4B 实测跌至 **9.5 tps**（GPU 利用率仅 6–14%）。
- 退出 Strata 释放约 12 GB 后，`--gpu max` 强制全量重载：4B 恢复到 **≈86 tps**；从魔搭下载 Qwen3-1.7B（Q4_K_M，1.11 GB）并全量加载后 **≈160 tps（decode）**，最终跑批据此完成。
- **qwen4b 对照数据**（修复前跑批，如实保留）：mode 60 = 4/4（采样 12,707→12,780→12,898）；mode 200 账本留存 12/12、平台峰值 **12,991 字（超 10,500）**、同义转述 1/4、推翻时仍 active（当时尚无终结守卫）。
- 关于早期峰值 12,991 超线的口径讨论仍然成立：固定基座（cast=4 ≈ 5,595 字）+ 20 条原文窗（≈3,400 字）已占约 9,000 字，红线 10,500 留给记忆注入的空间很小，且模型回复越长、基座越大。最终 qwen17b 跑批峰值 9,938 达标，两次差异主要来自回复长度与基座构成，不改变引擎侧预算结论（常驻段硬顶 2,300 字始终生效）。
- **Qwen3-0.6B（qwen06b，魔搭 Q4_K_M）**：退出 Strata 后全量 GPU 加载实测 decode **≈250–275 tps**；但探针每轮要 prefill 约 9.5k 字符提示词（≈6.3k tokens），且每 8 轮多一次封存调用，端到端约 **1.6 s/轮**——比 1.7B 单看解码慢不了多少，但换来万轮压测的可行时长（见第七节）。

---

## 五、工程门禁（最终一轮）

| 检查 | 结果 |
| --- | --- |
| `npx oxlint src tests` | 0 warning / 0 error（395 文件） |
| `npx tsc -b --noEmit` | 0 error |
| `npm test` | **1,060 / 1,060 通过**（含本轮新增 3 条回归 + 离队归队 5 条回归） |
| `npm run check:arch` | 通过（超 500 行 43 个与基线持平；Schema 字段 13 个不变） |
| `npm run build` + `check:budget` | 入口 JS gzip **114.0 KB / 116.0 KB**，CSS 12.6 / 14.0 KB，首屏同步 JS 191.5 / 200.0 KB |
| `npm run bench:perf` | `buildPromptMessages` 中位 **41.0 ms**（红线 60 ms），BM25 召回 11.0 ms |
| `npm run test:e2e` | 13 / 13，0 page error |
| Rust（clippy / test --lib） | 本机无工具链，需 CI `rust-verify` 复跑 |

附注：`npm test` 偶发单次抖动（本轮出现过一次 `roomStep2` 计时敏感用例失败，单独重跑与全量复跑均通过），与 v0.5.9 记录的计数抖动同源，已记入待查清单，不影响结论。另：默认并行 runner 带 `--test-force-exit`，实测会偶发「计数变少但 fail=0」的截断（观测 1,040–1,052）；以 `node --test --test-concurrency=1 "tests/**/*.test.ts"` 串行复跑为 **1,060 / 1,060**，即上表口径。

---

## 六、复现方式

```bash
# 模型（魔搭 Qwen3-1.7B，Q4_K_M；放入 LM Studio models 目录后）
lms load qwen3-1.7b --gpu max -c 12288 --identifier qwen17b -y

# 60 轮
node scripts/dogfood-memory-probe.ts --mode 60 --model qwen17b
# 200 轮
node scripts/dogfood-memory-probe.ts --mode 200 --model qwen17b
```

---

## 七、万轮压测（mode 10k / qwen06b 真机）

- **配置**：`--mode 10k --model qwen06b`，真机连续 **10,000 轮**，封存步长 16 条（共封存 **1,250 幕**），总耗时 **16,866 s ≈ 4 h 41 min**，端到端均值 1.63 s/轮。埋点扩到 **24 个**：原 12 条事实 + 12 条均匀铺到万轮的追加暗号（沉星号 / 雾笛 / 铜罗盘 / 白鸦旗 / 旧海图 / 珊瑚密钥 / 夜航信 / 碎星锚 / 潮声匣 / 远灯条约 / 暗礁名录 / 风信子，每 800 轮一个）。
- **红线判定（全绿）**：

| 指标 | 结果 |
| --- | --- |
| 事实账本留存率（24 埋点口径） | **24/24 = 100%** |
| 「铁锚客栈」第 80 轮推翻后状态 | **resolved** |
| 提示词平台期峰值（第 40→10,000 轮 21 个采样点） | **10,322 字 ≤ 10,500**（出现在第 3,000 轮） |
| 同义转述命中 | **4/4**（均经常驻段命中；RAG 与原文窗未中，符合「深层召回补位」预期） |

- **采样曲线**：500→9,222｜1000→9,550｜1500→9,439｜2000→9,868｜2500→9,330｜**3000→10,322**｜3500→9,376｜4000→9,394｜4500→9,421｜5000→10,000｜5500→9,347｜6000→9,991｜6500→9,446｜7000→10,048｜7500→9,410｜8000→9,449｜8500→9,471｜9000→10,054｜9500→9,542｜10000→10,131。全部 21 点均在 10,500 以内，呈 9.3k–10.3k 振荡：波峰来自模型回复较长时基座变大，波谷为正常水位，记忆注入段始终被硬顶约束。
- **附注（超出 24 埋点的账本内容，如实记录）**：小模型在万轮里自产 5 条额外事实（站台立柱 / 雨中站 / 湿透的外套 / 旧账簿 / 雨中站台），其中「潮声匣」由代码级 guard 补卡入账（guardCapturedFacts=1），账本最终 29 条；这些不计入 24/24 留存口径。
- **结论**：万轮尺度下引擎三项硬指标（账本不丢、状态可推翻、提示词有界）均成立；峰值余量 178 字偏薄，若后续继续加人物或加大世界书，需要同步复核基座预算。

复现：

```bash
lms load qwen3-0.6b --gpu max -c 12288 --identifier qwen06b -y
node scripts/dogfood-memory-probe.ts --mode 10k --model qwen06b --out docs/qa/memory-probe-v060-report-10k.json
```

## 八、离队归队链路实测（pendingTasks 全链路）

针对「角色暂时离队后是否会自己回来、回来后账本能否核销」做的真机探针 `scripts/dogfood-away-return.ts`：6 名配角（超过 activeCast 上限 5，迫使唤醒排序参与），第 1 轮派阿岚去北礁航道并约定返程，之后为中性过场，第 6 轮用户提到码头出现阿岚身影。逐轮检查待办是否在账本、提示词是否带【离队去向与返程约定】段、`pickActiveCast` 是否提前唤醒阿岚、模型是否安排归来、`pendingTasksDone` 是否核销、核销后提醒段是否消失。

- **核心缺陷与修复**：小模型常把世界补丁写成两个相连 JSON 对象（`{...正文...},{"pendingTasksAdd":[...]}`）。旧解析器只取第一个对象，导致 `pendingTasksAdd / pendingTasksDone` 被静默丢弃——离队待办永远建不起来或核销不掉。已改为 `extractJsonObjects` 全量提取 + `mergeWorldStateObjects` 合并（先出现者优先、数组按内容去重并集、坏对象跳过），并补 5 条回归单测（双对象收齐、跨对象并集去重、坏对象跳过、同名字段先到优先、围栏与解释文字容忍）。
- **提示词加固**：世界演化规则 8 明确「一旦最近剧情里某位离队角色已回到现场（出现 / 走来 / 赶来 / 归来 / 露面 / 登场等），本轮必须用 `pendingTasksDone:["角色名"]` 核销，不要省略」。
- **真机结果**：

| 模型 | taskAdded | reminderConsistent | wokenWhileAway | returnedByModel | doneApplied | reminderCleared |
| --- | --- | --- | --- | --- | --- | --- |
| qwen06b | ❌（补丁不可用） | — | ✅ | 叙事有归来 | ❌ | — |
| qwen17b（修复前） | ❌（第二对象被丢） | — | ✅ | 叙事有归来 | ❌ | — |
| qwen17b（修复后） | ✅ | ✅ | ✅ | 叙事有归来 | ❌（始终不输出 Done） | ❌ |
| **gemma-4-12b-it** | ✅（第 1 轮） | ✅ | ✅ | ✅（第 6 轮） | ✅（第 6 轮） | ✅ |

- **结论**：链路的每一环都有代码与测试兜底——待办建立、提醒段注入、activeCast 提前唤醒均已验证；**最终核销仍依赖模型按格式输出 `pendingTasksDone`**，0.6B/1.7B 级本地小模型不稳定（要么不建待办、要么从不核销），12B 级模型可完整走通。这是模型能力边界而非引擎缺陷，已在提示词层面做了最大程度的显式约束。报告：`docs/qa/dogfood-away-return-report.json`（gemma-4-12b 全绿）；确定性全链路另有 `--mock` 模式六项全绿。

复现：

```bash
lms load gemma-4-12b-it --gpu max -c 16384 --identifier gemma12b -y
node scripts/dogfood-away-return.ts --model gemma12b --turns 12 --out docs/qa/dogfood-away-return-report.json
node scripts/dogfood-away-return.ts --mock   # 无网络确定性链路自检
```

## 九、Android APK 本地构建核验（v0.6.0）

本机 Android 工具链齐备（SDK 含 NDK 29.0.14206865，与 CI 一致；Rust `aarch64-linux-android` target 已装；`src-tauri/gen/android/starlore-release.jks` + `keystore.properties` 在位），因此没有只看流水线，而是真实本地出包：

```bash
ANDROID_HOME=…/Android/Sdk NDK_HOME=…/ndk/29.0.14206865 \
  npx tauri android build --apk --target aarch64
```

- **产物**：`src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`。
- **aapt 核对**：`package=com.starlore.textai`，`versionName=0.6.0`（versionCode 6000），minSdk 24 / targetSdk 37，`native-code: arm64-v8a`（与 CI 的 `--target aarch64` 口径一致）。
- **签名**：`apksigner verify` 退出码 0，证书 `CN=Starlore, O=Starlore, C=CN`，与 CI 用同一 `starlore-release.jks` 的链路等价（CI 由 `STARLORE_KEYSTORE_BASE64` 还原同名密钥）。
- **结论**：发版前 APK 链路本地可复现、可验证，无阻塞项。


