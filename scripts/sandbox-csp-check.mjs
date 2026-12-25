#!/usr/bin/env node
/**
 * 沙箱卡片 CSP 回归检查（真实浏览器，零外部依赖）
 *
 * 对照组：同一段卡片 HTML，一份带应用的 CSP，一份不带。
 * - strict（默认）：外链图片、CSS url()、fetch 全部应被拦截；
 * - relaxed（用户点了「允许加载」）：图片与样式放行，connect-src 仍为 none，fetch 必须仍被拦。
 *
 * 用法：
 *   node scripts/sandbox-csp-check.mjs
 *   CSP_MODE=relaxed node scripts/sandbox-csp-check.mjs
 *   E2E_BROWSER=/path/to/chrome node scripts/sandbox-csp-check.mjs
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CSP = {
  strict:
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
    "img-src data: blob:; font-src data:; media-src data: blob:; " +
    "connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'",
  relaxed:
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https: http:; " +
    "img-src data: blob: https: http:; font-src data: https: http:; media-src data: blob: https: http:; " +
    "connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'",
};
const mode = process.env.CSP_MODE === 'relaxed' ? 'relaxed' : 'strict';

const hits = [];
let probePort = 0;

const chromeCandidates = [
  process.env.E2E_BROWSER?.trim() || '',
  ...(process.platform === 'win32'
    ? [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ]
    : process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge']),
].filter((p) => p && existsSync(p));
const chrome = chromeCandidates[0];
if (!chrome) throw new Error('找不到 Chrome/Edge，可用 E2E_BROWSER 指定路径');

async function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

const probe = http.createServer((req, res) => {
  hits.push(req.url.split('?')[0]);
  res.writeHead(200, { 'content-type': 'image/gif' });
  res.end('GIF89a');
});
probePort = await freePort();
await new Promise((r) => probe.listen(probePort, '127.0.0.1', r));
const base = `http://127.0.0.1:${probePort}`;

function card(prefix) {
  return `<img src="${base}/${prefix}-img.png">
<script>fetch("${base}/${prefix}-fetch").catch(function(){}); var i = new Image(); i.src = "${base}/${prefix}-js.png";</script>
<div style="background:url(${base}/${prefix}-css.png)">卡片</div>`;
}

function frame(inner, withCsp) {
  const meta = withCsp ? `<meta http-equiv="Content-Security-Policy" content="${CSP[mode]}">` : '';
  const doc = `${meta}${inner}`;
  // srcdoc 是 HTML 属性：所有引号必须转义，否则内容会被截断，测试就变成「什么都没加载」
  const escaped = doc
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  return `<iframe sandbox="allow-scripts" width="300" height="120" srcdoc="${escaped}"></iframe>`;
}

const pageHtml = `<!doctype html><html><body>
${frame(card('ctl'), false)}
${frame(card('cmp'), true)}
</body></html>`;

const pagePort = await freePort();
const pageServer = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(pageHtml);
});
await new Promise((r) => pageServer.listen(pagePort, '127.0.0.1', r));

const cdpPort = await freePort();
const profileDir = path.join(os.tmpdir(), `starlore-csp-profile-${Date.now()}-${process.pid}`);
const child = spawn(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${profileDir}`,
  `http://127.0.0.1:${pagePort}/`,
], { stdio: 'ignore' });

async function cleanup() {
  probe.close();
  pageServer.close();
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await Promise.race([exited, sleep(3000)]);
  }
  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    /* windows 偶发句柄释放延迟，已置于系统临时目录，不污染仓库 */
  }
}

async function waitJson(url, ms = 15000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error('CDP 未就绪');
}

let verdict = '';
try {
  const version = await waitJson(`http://127.0.0.1:${cdpPort}/json/version`);
  await sleep(4000);

  const ctl = hits.filter((h) => h.startsWith('/ctl-')).sort();
  const cmp = hits.filter((h) => h.startsWith('/cmp-')).sort();

  const imgLoaded = cmp.includes('/cmp-img.png') && cmp.includes('/cmp-js.png') && cmp.includes('/cmp-css.png');
  const fetchBlocked = !cmp.includes('/cmp-fetch');
  verdict =
    ctl.length === 0
      ? 'INCONCLUSIVE: 对照组都没发请求，说明探针没生效'
      : mode === 'strict'
        ? (cmp.length === 0 ? `PASS(strict): 对照组 ${ctl.length} 个请求全部命中，带 CSP 的 0 个` : `FAIL(strict): 带 CSP 仍有 ${cmp.length} 个请求漏出`)
        : (imgLoaded && fetchBlocked
            ? 'PASS(relaxed): 图片/样式按预期放行，fetch 仍被拦（没有批量外发通道）'
            : `FAIL(relaxed): img=${imgLoaded} fetchBlocked=${fetchBlocked}`);

  console.log(JSON.stringify({
    mode,
    browser: path.basename(version.Browser || ''),
    controlHits: ctl,
    cspHits: cmp,
    verdict,
  }, null, 2));
} finally {
  await cleanup();
}
process.exit(verdict.startsWith('PASS') ? 0 : 1);
