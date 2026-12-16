# v0.6.3 本地真机回归报告

日期：2026-12-16。范围：v0.6.2 Release 流水线偶发失败的修复验证 + 「所有地方本地测一圈」（长程小模型 / 非长程大模型）。环境：Windows + LM Studio `http://127.0.0.1:1234/v1`，Node 24。

## 一、Release 失败定位与修复（v0.6.2 → v0.6.3）

v0.6.2 的 Release `build-web` 在 `npm test` 中偶发挂掉 `tests/relayHost.test.ts` 的「战争迷雾」用例：私密投递槽位存在，却解不出刚写入的 `msg-fog`。定位到真实竞态而非测试抖动：`RelayHost.flushFog()` 在**调用时**快照批次，而 host 每轮 tick 都会触发一次 flush；tick 捕获的「空批次」与 `pushTurnEnd` 刚写入的「含事件批次」两个 PUT 同时在途时，旧空批次可能后落地，把私密事件覆盖为空（生产环境表现为成员偶发收不到私密投递）。

修复：新增 `src/utils/roomFogSlot.ts` 承接私密槽位写入，写入按调用顺序串行、批次在链内执行时才读取；清空（踢人 / 超时）排到链尾，保证晚于在途旧批次落地。同一竞态经对照压测确认：旧实现 200 次复现 1 次、新实现 400 次 0 失败；并补确定性回归用例（人为让空批次 PUT 更慢），旧实现必挂、新实现通过。v0.6.3 Release 全绿：web / Windows（msi+exe）/ Android apk / web zip 全部发布成功（首次重跑遇到 Maven Central 429 限流，重跑即过）。

## 二、千轮长程（小模型 qwen3-0.6b@q4_k_m，mode 200 / 1,000 轮）

耗时 1,995 s（约 33 min），封存步长 16 条。事实账本留存 **12/12 = 100%**，「铁锚客栈」第 80 轮推翻后状态 **resolved**；提示词平台期峰值 **8,948 字 ≤ 10,500**（第 40 轮后进入稳态）；同义转述 **4/4**（均经锚点速览命中）；收尾 100 轮拼装均值 14.94 ms / P95 18.42 ms（红线 60 ms）。报告：[`memory-probe-v063-1k-qwen06b.json`](memory-probe-v063-1k-qwen06b.json)。

## 三、非长程大模型（gemma-4-12b-it，mode 60 / 60 轮）

耗时 3,227 s（约 54 min）。4 个暗号全程在提示词中，存活率 **4/4 = 100%**（0 真空、0 丢失）；共封存 **8 幕**，全部总结调用自然完成、无截断报错——这正是 v0.6.2 修复的非流式 300 s 超时在慢模型上的直接验证。报告：[`memory-probe-v063-mode60-gemma12b.json`](memory-probe-v063-mode60-gemma12b.json)。

## 四、其余本地项

200 轮延迟压测（qwen3-0.6b）：摘要 6 条、单次 2.8–3.7 s；提示词 6,827 → 10,523 字；拼装 p50 7.3 / p90 11.3 / max 16.6 ms；单轮生成 p50 2.5 s / max 5.0 s。报告：[`dogfood-v063-latency-200-qwen06b.json`](dogfood-v063-latency-200-qwen06b.json)。

离队归队链路：gemma-4-12b 跑通「世界账本新增待办 + 返程提醒段 + 提前唤醒」（taskAdded=2、wokenTurns=10、promptedTurns=10），unslopnemo-12b 跑通「模型自然安排归来」（returnedByModel ✅）；两端合并验证了整条链路的每个环节。未集齐全部判定的原因一致：本地 12B 模型难以稳定输出世界演化所需的严格 JSON 指令，属模型能力限制而非应用缺陷（qwen06b / qwen3-1.7b 同样不产出指令；qwen4-35b 在本机未真正加载，400）。报告：[`dogfood-v063-away-return-gemma12b.json`](dogfood-v063-away-return-gemma12b.json)、[`dogfood-v063-away-return-nemo12b.json`](dogfood-v063-away-return-nemo12b.json)。

浏览器 E2E（离线 UI + 双上下文联机桩）：**15 / 15 通过，0 page error**。

## 五、门禁（v0.6.3 代码）

`tsc -b --noEmit --force` 0 error；`oxlint` 0 warning / 0 error；`check:arch` 通过（`relayHost.ts` 拆分后回落，新模块 `roomFogSlot.ts` 独立承载私密槽位写入）；`npm test` **1,079 / 1,079**；`bench:perf` 中位 **37.2 ms**（红线 60 ms）；`test:csp` PASS(strict)；`npm run build` + `check:budget` 通过（入口 gzip 58.52 / 36.56 kB，合计 191.9 / 200 KB）。
