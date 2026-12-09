#!/usr/bin/env node
/**
 * Starlore 桌面端 WebView2 白屏探针（CDP 版）
 *
 * 判定「白屏」是 GDI 抓图假象，还是真实的渲染缺失：
 *   1. 独立进程启动 exe，注入 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 打开 CDP 端口
 *   2. 等端口就绪（≤10s），取 page target 的 webSocketDebuggerUrl
 *   3. Runtime.evaluate 读取 styleSheets / #root 子节点 / body 背景 / header 盒子
 *   4. 输出判定，并终止本次启动的全部进程
 *
 * 额外能力（判不出结论时最有用）：
 *   - 检查 WebView2 是否真的拉起了 renderer 子进程（没有 = 页面从未渲染）
 *   - 失败时回读 WebView2 自己的 Breadcrumbs，输出导航/崩溃轨迹
 *
 * 用法：
 *   node scripts/cdp-smoke-check.mjs [exe] [port]
 *   WV2_EXTRA_ARGS="--no-sandbox" node scripts/cdp-smoke-check.mjs      # 附加浏览器参数
 *   WV2_USER_DATA=D:\\tmp\\wv2 node scripts/cdp-smoke-check.mjs          # 独立 profile（隔离多实例干扰）
 *
 * 退出码：0 = 已得到结论；1 = 探针自身未能完成
 */
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';

const EXE = path.resolve(process.argv[2] ?? 'release/Starlore-Portable-x64.exe');
const PORT = Number(process.argv[3] ?? 9222);
const BASE = `http://127.0.0.1:${PORT}`;
const READY_TIMEOUT_MS = 10_000;
const EXTRA_ARGS = process.env.WV2_EXTRA_ARGS ?? '';
const PROFILE = process.env.WV2_USER_DATA ?? mkdtempSync(path.join(os.tmpdir(), 'wv2-probe-'));

if (!existsSync(EXE)) {
  console.error(`[probe] exe 不存在: ${EXE}`);
  process.exit(1);
}

const log = (...a) => console.log('[probe]', ...a);
const child = spawn(EXE, [], {
  cwd: path.dirname(EXE),
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: PROFILE,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --remote-allow-origins=* ${EXTRA_ARGS}`.trim(),
  },
  stdio: 'ignore',
});
log(`启动 ${path.basename(EXE)} pid=${child.pid}`);
log(`profile=${PROFILE}`);
log(`browser args=--remote-debugging-port=${PORT} ${EXTRA_ARGS}`.trim());

async function fetchJson(url, timeoutMs = 1500) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function psJson(cmd) {
  // 用 PowerShell 读进程列表（避免额外依赖）
  try {
    return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }));
  } catch {
    return [];
  }
}

// ---------- 1. 等 DevTools 端口 ----------
let version = null;
const deadline = Date.now() + READY_TIMEOUT_MS;
while (Date.now() < deadline) {
  version = await fetchJson(`${BASE}/json/version`);
  if (version) break;
  await sleep(250);
}
if (!version) {
  console.error(`[probe] ${READY_TIMEOUT_MS}ms 内 ${BASE}/json/version 未就绪`);
  await killAll();
  process.exit(1);
}
log('DevTools:', version.Browser);

// ---------- 2. 取 page target ----------
let page = null;
for (let i = 0; i < 25 && !page; i++) {
  page = ((await fetchJson(`${BASE}/json`)) ?? []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) await sleep(200);
}
if (!page) {
  console.error('[probe] 未找到 page target');
  await killAll();
  process.exit(1);
}
log(`page target url="${page.url}" title="${page.title}"`);

// ---------- 3. CDP ----------
const EXPR = `(() => {
  const root = document.getElementById('root');
  const hdr = document.querySelector('header');
  const r = hdr ? hdr.getBoundingClientRect() : null;
  return {
    url: location.href,
    readyState: document.readyState,
    styleSheetsLength: document.styleSheets.length,
    styleSheetHrefs: [...document.styleSheets].map(s => s.href),
    rootChildCount: root ? root.childElementCount : 0,
    rootInnerHtmlLen: root ? root.innerHTML.length : 0,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    dataTheme: document.documentElement.getAttribute('data-theme'),
    headerExists: !!hdr,
    headerRect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
    elementCount: document.querySelectorAll('*').length,
  };
})()`;

const ws = new WebSocket(page.webSocketDebuggerUrl);
const cdpError = [];
const opened = new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', () => reject(new Error('ws error')), { once: true });
});
ws.addEventListener('message', (ev) => {
  try {
    const m = JSON.parse(ev.data);
    if (m.method === 'Inspector.detached') cdpError.push(`Inspector.detached: ${m.params?.reason}`);
    if (m.error) cdpError.push(`CDP error ${m.error.code}: ${m.error.message}`);
  } catch {}
});

let values = null;
try {
  await opened;

  // Runtime.evaluate 单次往返
  let seq = 0;
  const evalOnce = () =>
    new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => resolve(null), 6000);
      const onMsg = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        if (m.error) cdpError.push(`CDP error ${m.error.code}: ${m.error.message}`);
        resolve(m.result?.result?.value ?? null);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: EXPR, returnByValue: true } }));
    });

  // React 首帧可能还没挂完，轮询到 DOM 有实质内容（或超时）
  const readyBy = Date.now() + 8000;
  while (Date.now() < readyBy) {
    values = await evalOnce();
    if (!values) break; // target 无响应（说明 renderer 不在，后面会用进程表佐证）
    if (values.elementCount > 100 || values.rootChildCount > 1) break;
    await sleep(300);
  }
} catch {
  cdpError.push('WebSocket 连接失败');
}
try { ws.close(); } catch {}

// ---------- 4. 进程侧旁证 ----------
const proc = psJson(
  `$p=Get-Process -Name '${path.basename(EXE, '.exe')}' -ErrorAction SilentlyContinue;` +
  `if($p){$all=Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'";` +
  `$hosts=$all|Where-Object{$p.Id -contains $_.ParentProcessId};` +
  `$kids=$all|Where-Object{($hosts.ProcessId) -contains $_.ParentProcessId};` +
  `$t=@($kids|ForEach-Object{if($_.CommandLine -match '--type=([a-z-]+)'){$matches[1]}else{'browser'}});` +
  `@{alive=$true;hosts=@($hosts.ProcessId);childTypes=$t}|ConvertTo-Json -Compress}` +
  ` else {@{alive=$false}|ConvertTo-Json -Compress}`
);
const childTypes = proc?.childTypes ?? [];
const hasRenderer = childTypes.includes('renderer');

// ---------- 5. WebView2 Breadcrumbs（失败时定位导航/崩溃） ----------
let crumbs = '';
try {
  const file = path.join(PROFILE, 'EBWebView', 'Breadcrumbs');
  if (existsSync(file)) {
    crumbs = readFileSync(file).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
    const idx = crumbs.lastIndexOf('Startup.');
    if (idx > 0) crumbs = crumbs.slice(idx);
    crumbs = crumbs.slice(-900);
  }
} catch {}

const v = values ?? {};
const isDark = (() => {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v.bodyBg ?? '');
  if (!m) return null;
  return 0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3] < 90;
})();

const report = {
  exe: path.basename(EXE),
  profile: PROFILE,
  browserArgs: `--remote-debugging-port=${PORT} ${EXTRA_ARGS}`.trim(),
  devtoolsBrowser: version.Browser,
  pageTarget: { url: page.url, title: page.title },
  webview2: { processAlive: !!proc?.alive, childTypes, hasRendererProcess: hasRenderer },
  cdp: values ? 'ok' : 'unreachable',
  cdpErrors: cdpError,
  metrics: values
    ? {
        styleSheetsLength: v.styleSheetsLength,
        styleSheetHrefs: v.styleSheetHrefs,
        rootChildCount: v.rootChildCount,
        rootInnerHtmlLen: v.rootInnerHtmlLen,
        bodyBg: v.bodyBg,
        bodyBgIsDark: isDark,
        headerRect: v.headerRect,
        elementCount: v.elementCount,
        readyState: v.readyState,
      }
    : null,
  breadcrumbs: crumbs || '(未生成)',
};

console.log('\n===== REPORT =====');
console.log(JSON.stringify(report, null, 2));

let verdict;
let reason;
if (values && v.styleSheetsLength > 0 && v.rootChildCount > 0 && isDark) {
  verdict = 'RENDER_OK';
  reason = 'DOM/CSS 正常且为深色主题 → 若截图仍是白屏，则是抓图方式（BitBlt/PrintWindow 抓不到合成层）造成的假象';
} else if (!hasRenderer) {
  verdict = 'RENDER_BROKEN / RENDERER_NEVER_STARTED';
  reason = 'WebView2 没有 renderer 子进程，页面从未渲染 → 白屏是真实缺陷（须看 breadcrumbs 与 WebView2 运行时状态）';
} else {
  verdict = 'RENDER_BROKEN';
  reason = 'renderer 存在但 DOM 不完整（styleSheets=0 或 #root 为空）→ 资源加载/前端运行时问题';
}

console.log('\n===== VERDICT =====');
console.log(verdict);
console.log('原因:', reason);

// ---------- 6. 收尾 ----------
await killAll();
process.exit(0);

async function killAll() {
  const name = path.basename(EXE);
  await new Promise((r) => {
    const p = spawn('taskkill', ['/IM', name, '/T', '/F'], { stdio: 'ignore' });
    p.on('exit', r);
    p.on('error', r);
  });
  // 只清理属于本次 profile 的 WebView2 残留
  psJson(
    `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |` +
    ` Where-Object { $_.CommandLine -like '*${PROFILE.replace(/\\\\/g, '\\\\')}*' } |` +
    ` ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; 1`
  );
  log('已清理测试进程');
}
