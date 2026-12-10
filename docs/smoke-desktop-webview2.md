# 桌面端 WebView2 白屏探针记录

- 日期：2026-12-10
- 对象：`release/Starlore-Portable-x64.exe`（v0.3.0，Tauri 2.13 / WebView2 Runtime `Edg/158.0.4370.61`）
- 结论一句话：**白屏不是 GDI 抓图假象，是 WebView2 渲染进程（renderer）在本机启动即崩溃导致的真实空白窗口；前端与资源本身完好。**

## 1. 三个独立事实

| # | 事实 | 证据 |
|---|------|------|
| 1 | 截图能力没问题 | 对**已正常渲染**的窗口执行 `PrintWindow(PW_RENDERFULLCONTENT=2)`，完整抓到了深色 UI（`release/smoke-printwindow-live.png`）；同一窗口的 CDP 截图见 `release/smoke-cdp-render.png` |
| 2 | 默认启动时窗口确实空白 | WebView2 只拉起 `crashpad-handler / gpu-process / utility×2`，**没有 `--type=renderer` 子进程**；page target 停在 `about:blank`，CDP `Runtime.evaluate` 无响应（`Inspector.detached: Render process gone` / `Target crashed`） |
| 3 | 前端与资源没问题 | 绕过渲染进程沙箱后（`--no-sandbox` 或 `--single-process`），页面正常加载，四项判定指标全部正常 |

因此按既定判定树，本况落在「`#root` 为空 → P0 真实缺陷」；但**根因不是资源加载失败**（CSS/JS 全部 200 且生效），而是 Chromium 内容进程无法存活。

## 2. 四项判定指标（CDP `Runtime.evaluate` 实测）

| 指标 | 默认启动 | `--no-sandbox` |
|------|----------|----------------|
| `document.styleSheets.length` | 取不到（target 已 crashed） | **1** → `http://tauri.localhost/assets/index-BzMBW7fb.css`，`cssRules` 命中 75 条 |
| `document.querySelector('#root')?.childElementCount ?? 0` | 取不到 | **1**（`innerHTML` 38200 字符，首节点 `DIV.flex h-dvh w-full justify-center bg-app`） |
| `getComputedStyle(document.body).backgroundColor` | 取不到 | **`rgb(7, 8, 13)`**（深色） |
| `document.querySelector('header')?.getBoundingClientRect()` | 取不到 | **`{ x: 56, y: 0, w: 319, h: 59 }`** |
| 其他 | — | `readyState=complete`、`elementCount=339`、`document.title` 正常、正文含真实业务文案 |

WebView2 自身的 `Breadcrumbs`（默认启动，抓自独立 profile）：

```
Tab1 StartNav1 #auto_toplevel → Tab1 FinishNav1 ERR_ABORTED → Tab1 RenderProcessGone → Memory Pressure: Critical
```

即：导航刚发起，内容进程就消失，导航随之 `ERR_ABORTED`，窗口保持空白 —— **截图此刻抓到的白，是忠实反映**。

## 3. 对照实验（排除应用侧嫌疑）

| 变量 | 结果 |
|------|------|
| 版本 | v0.2.9 与 v0.3.0 表现一致（均 `ERR_ABORTED + RenderProcessGone`） |
| profile | 全新 `WEBVIEW2_USER_DATA_FOLDER` 依旧复现 → 与缓存/配置损坏无关 |
| 启动参数 | 不带 `--remote-debugging-port` 也复现 → 与探针注入无关 |
| 沙箱 | 沙箱内 / 沙箱外启动一致 → 与执行环境安全策略无关 |
| 同机其他 WebView2 应用 | `SearchHost.exe`、`MSPCManager.exe`、`magpie.exe` 的 renderer 均正常存活 |
| 同机 Edge/Chromium | 由同一 shell 启动的 headless Edge，CDP 正常返回 DOM |
| `--no-sandbox` | renderer 出现，页面 `PageLoad` 成功，四项指标正常 |
| `--single-process` | 同样正常加载（`title=星语剧场 · AI 角色扮演与世界观互动`） |

## 4. 另一个真实缺陷（P1，与白屏独立）

同一 `EBWebView` profile 被多实例 / 残留 WebView2 进程占用时，第二个实例直接 panic，窗口一闪或空窗：

```
Failed to setup app: runtime error: failed to create webview:
WebView2 error: WindowsError(Error { code: HRESULT(0x8007139F),
message: "组或资源的状态不是执行请求操作的正确状态。" })
```

上述问题在审查基线中可由用户双击两次触发。当前源码已加入桌面单实例保护：二次启动只恢复并聚焦已有窗口，不再创建第二个 WebView。旧的 v0.3.0 探针包不包含该修复，需重新构建发布包后再做双开回归；收尾探针时仍应确认没有残留的 WebView2 宿主进程。

## 5. 复现与回归方式

```bash
# 基线（预期：RENDER_BROKEN / RENDERER_NEVER_STARTED）
node scripts/cdp-smoke-check.mjs release/Starlore-Portable-x64.exe 9222

# 渲染侧健康检查（预期：RENDER_OK + 四项指标正常）
WV2_EXTRA_ARGS="--no-sandbox" node scripts/cdp-smoke-check.mjs release/Starlore-Portable-x64.exe 9222
```

脚本自带：独立进程启动 → 等 9222 就绪（≤10s）→ 取 page target → `Runtime.evaluate` 四项 → 读 Breadcrumbs 与 renderer 进程表 → 输出判定 → 清理本次启动的全部进程。

## 6. 修复建议（未改动任何渲染/前端代码）

1. **环境侧（当前首要）**：修复/更新 Microsoft Edge WebView2 Runtime（本机 158.0.4370.61），并排查安全软件对 `msedgewebview2.exe` renderer 子进程的拦截；判定标准就是任务管理器里能否看到 `--type=renderer`。
2. **应用侧兜底（建议尽快做）**：当前源码已为应用/WebView 初始化失败加入 Windows 原生错误提示，说明需要更新 WebView2 Runtime 并检查残留进程；单实例锁也已加入，可避免重复启动触发 `0x8007139F`。运行中的 renderer 进程崩溃仍需按本机环境问题继续排查，不能归因于前端。
3. **冒烟流程**：抓图统一用 CDP `Page.captureScreenshot`（或 `PrintWindow` flags=2），且抓图前先确认存在 renderer 子进程，否则白图无法区分「没渲染」和「抓不到」。

## 7. 关于「GDI 抓不到 DirectComposition」这一假设

本次实测**不成立**：`PrintWindow(flags=2)` 成功抓到了 WebView2 的合成内容。但在窗口被遮挡、最小化或驱动异常时 `BitBlt` 确实会失真，所以冒烟仍建议坚持 CDP 截图作为准绳。
