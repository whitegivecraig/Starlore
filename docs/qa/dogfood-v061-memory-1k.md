# 星语剧场 v0.6.1（M1）· 千轮级记忆引擎真机回归报告

> 测试时间：2026-12-16 03:02　环境：Windows / AMD RX 7800 XT 16 GB / LM Studio（`http://127.0.0.1:1234/v1`）/ Node v24
> 命令：`node scripts/dogfood-memory-probe.ts --mode 200 --turns 1000`
> 模型：`qwen06b`（Qwen3-0.6B-Instruct Q4_K_M，全量 GPU，decode ≈257–306 TPS）
> 数据：`docs/qa/memory-probe-v061-report-1k.json`（50 组采样 + 完整账本 + 转述原文）、`docs/qa/probe-1k.log`（逐次运行日志，`*.log` 不入版本库，仅本机留存）

---

## 一、结论先说

| 项目 | 结果 |
| --- | --- |
| 规模 | 1,000 轮、封存 **125 幕**（每 16 条消息）、guard 补账 **1** 条、端到端 **26.1 min**（1,564 s，≈1.56 s/轮） |
| **事实账本留存（12 埋点）** | **12/12 = 100%** ✅ |
| **状态推翻** | 「铁锚客栈」第 80 轮被终结 → status = **resolved** ✅ |
| **提示词平台期** | 第 40 轮后稳定在 9.4k–10.2k，峰值 **10,153 字 ≤ 10,500** ✅ |
| **同义转述召回** | **4/4**，全部由【锚点速览】常驻命中（RAG 与原文窗均未中）✅ |
| 末轮拼装耗时 | 第 1,000 轮 **46.21 ms**；收尾 100 轮均值 **50.53 ms** / P95 **59.27 ms** |
| 账本规模 | 18 条（12 埋点 + 6 条模型自产），**未触及 160 上限** |

同义转述明细（第 70 / 110 / 150 / 190 轮）：

| 轮次 | 目标锚点 | 问法 | 常驻 | RAG | 原文窗 |
| --- | --- | --- | --- | --- | --- |
| 70 | 灰鲸号 | 「那艘搁浅的船，货舱里现在还装着什么？」 | 命中 | 未中 | 未中 |
| 110 | 铁锚客栈 | 「后院柴房那家店现在还开着吗？」 | 命中 | 未中 | 未中 |
| 150 | 三日之约 | 「之前应下的那个三天之期，到什么时候？」 | 命中 | 未中 | 未中 |
| 190 | 雾港灯塔 | 「港湾最亮的那座塔下面藏着什么？」 | 命中 | 未中 | 未中 |

---

## 二、平台期与耗时曲线

每 100 轮抽样（完整 50 组见 JSON）：

| 轮次 | 20 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 780 | 800 | 900 | 1000 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 提示词字数 | 9,081 | 9,766 | 9,711 | 9,662 | 9,773 | 9,646 | 9,812 | 9,812 | **10,153** | 9,860 | 9,707 | 9,924 |
| 拼装耗时 (ms) | 3.55 | 6.87 | 15.58 | 17.77 | 24.77 | 29.16 | 34.26 | 43.36 | 44.96 | 44.98 | 54.48 | 46.21 |

两点观察：

- **字数平台期成立**。第 40 轮（9,167）之后 960 轮里全部落在 9,481–10,153 区间，无单调增长，说明常驻段硬预算（段上限合计封顶）持续生效，第 1,000 轮仍在红线内。
- **拼装耗时随轮次近似线性抬升**（3.55 ms @20 轮 → 约 50 ms @900 轮后）。原因是封存幕志与事实条目持续累积，别名扩展 / 幕志挑选 / BM25 的候选集变大。50 个采样的中位数为 **28.5 ms**、P95 **51.97 ms**、最大 **59.27 ms**（第 940 轮）。**收尾阶段 P95 已逼近 60 ms 的门禁线**，列为观察项：若继续拉长到万轮级，需要再评估是否需要给检索链路加规模上限（0.6.0 的 `--mode 10k` 跑批可作后续验证入口）。
- 每 16 条消息多一次封存调用，全程 RAG 恒为 3 条命中，未见抖动或失败重试。

---

## 三、MAX_SESSION_FACTS = 160 淘汰策略核查

**本次真机未能直接触发淘汰**：1,000 轮只产生 18 条账本（远低于 160），因此「千轮下是否误删早期关键事实」在该用例下只能得出「未触发、12 个埋点全留存」。为补上这块证据：

- 新增 `tests/memoryStoreActions.test.ts` 用例（走**真实 store 写路径**）：一次性注入 201 条（1 条 pinned/superseded + 40 条早期 active 关键事实 + 160 条后期 resolved），断言账本收敛到 160、pinned 保住、**40 条早期 active 全部留存**、名额不足时优先挤掉 resolved。
- 纯函数级超上限用例见 `tests/memoryFactStore.test.ts:191`（MAX+40 条矩阵）。

### ⚠️ 发现：淘汰方向的注释与实现相反（本轮未擅自改动生产逻辑）

`src/utils/memory/factStore.ts` 的两处注释与既有用例名都写着「**越旧越先淘汰**」：

- `factStore.ts:114`：「同级越旧越先淘汰」
- `factStore.ts:122`：「超过上限时优先淘汰 superseded / resolved 且最旧的」
- `tests/memoryFactStore.test.ts:191` 用例名：「超上限时优先淘汰旧的**非置顶**项」

但实现（`factStore.ts:143` 的 `a.fact.updatedAt - b.fact.updatedAt` 配合 `ranked.slice(0, 160)`）与该用例自己的断言都是反的——**同级保留最早确立的，越新越先淘汰**。实测复现：

```bash
node -e "const {MAX_SESSION_FACTS,normalizeSessionFacts}=await import('./src/utils/memory/factStore.ts');const raw=Array.from({length:MAX_SESSION_FACTS+40},(_,i)=>({id:'f'+i,kind:'clue',subject:'线索'+i,aliases:[],statement:'',status:i===0?'superseded':'resolved',firstMsgIndex:0,lastMsgIndex:1,origin:'llm',updatedAt:i,pinned:i===0}));const k=normalizeSessionFacts(raw);console.log(k.length, k.some(f=>f.subject==='线索1'), k.some(f=>f.subject==='线索'+(MAX_SESSION_FACTS+39)));"
# => 160 true false   （最早的非置顶项保留，最新一条被淘汰）
```

影响面：仅在账本超过 160 条时决定牺牲谁。0.6.x 全部真机跑批（18 / 24 条）均未触发，因此对既有结论与本报告数据无影响。**建议先确认预期语义**（「越旧越先淘汰」= LRU 更符合 `worldState.ts` / `mediaDirector.ts` 既有的「淘汰最老条目」惯例），确认后统一注释、比较方向与断言即可，改动量约 2 行。

---

## 四、npm test 稳定性收口

`docs/qa/test-stability-10x-v061.log`：连续 10 次全量 `npm test`（串行）均为 **tests 1,070 / pass 1,070 / fail 0**，11:26:16 → 11:30:51，用例数恒定（较 v0.6.0 的 1,069 增加本轮新增的淘汰压力回归）。改造前的对照记录见 `docs/qa/test-stability-10x.log`（10 × 1,069，fail 0）。

根因与修法（详见 CHANGELOG）：`RelayHost.stop()/handoverTo()` 后仍在途的 tick 会写快照（异步清理竞态），已在 `publishSoon/publish` 加运行态守卫；`roomStep2` / `relayHost` 的用例把固定 `sleep` 换成条件轮询 `waitFor` 与确定性 `pollOnce()`；`package.json` 固定 `--test-concurrency=1` 串行口径。

同轮收口门禁：`npx tsc -b --noEmit` 0 error；`npx oxlint src tests` 0 warning / 0 error（398 文件）；`npm run check:arch` 通过（扫描 285 个 src 文件，超 500 行 43 个与基线持平）。

---

## 五、复现方式

```bash
# 千轮真机（LM Studio 先加载 qwen06b，全量 GPU）
lms load qwen06b --gpu max -c 12288 -y
node scripts/dogfood-memory-probe.ts --mode 200 --turns 1000

# 160 淘汰：store 写路径压力回归
node --test --test-force-exit tests/memoryStoreActions.test.ts

# 稳定性 10 连跑（串行口径）
npm test
```
