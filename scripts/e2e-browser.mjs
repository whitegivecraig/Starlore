#!/usr/bin/env node
/**
 * Starlore（星语剧场）真实浏览器端到端回归测试（零外部依赖，基于 Chrome/Edge CDP）
 *
 * 覆盖主链路：
 *   1. 启动生产包预览服务器（vite preview dist/）并加载首页
 *   2. 新建会话（开启新剧情存档）
 *   3. 导入世界书 JSON（真实 <input type="file"> 文件上传）
 *   4. AI 管家一句话离线改配置（切换浅色主题 + 开启自动朗读）并预览应用
 *   5. 刷新页面验证持久化（主题、新建存档、导入的世界书均留存）
 *   6. 打开上下文透视台验证「花费估算与省流诊断」，并打开本场档案验证好感度记录渲染无报错
 *   7. 接口配置档：另存多档 → 切换互不污染 → 刷新后仍在
 *
 * 用法：
 *   npm run build && npm run test:e2e
 *   E2E_BROWSER=/path/to/chrome npm run test:e2e
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();
const DIST_INDEX = path.join(ROOT, 'dist', 'index.html');

if (!existsSync(DIST_INDEX)) {
  console.error('[e2e] dist/index.html 不存在，请先运行 npm run build');
  process.exit(1);
}

function findBrowser() {
  const envPath = process.env.E2E_BROWSER?.trim();
  if (envPath && existsSync(envPath)) return envPath;

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
          ];

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // ignore until ready
    }
    await sleep(150);
  }
  return false;
}

async function waitForJson(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // ignore until ready
    }
    await sleep(150);
  }
  return null;
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.pageErrors = [];
    this.consoleErrors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        else entry.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'Unknown page error';
        this.pageErrors.push(desc);
      } else if (
        msg.method === 'Runtime.consoleAPICalled' &&
        msg.params?.type === 'error'
      ) {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (text) this.consoleErrors.push(text);
      }
    });
  }

  async call(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15_000);
      this.pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForExpr(cdp, fnBody, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await cdp.eval(`(() => { ${fnBody} })()`);
    if (val) return val;
    await sleep(120);
  }
  const snapshot = await cdp.eval(`document.body.innerText.slice(-500)`).catch(() => '');
  throw new Error(
    `Timed out waiting for: ${label}\n[PageErrors]: ${cdp.pageErrors.join('; ') || 'none'}\n[ConsoleErrors]: ${cdp.consoleErrors.join('; ') || 'none'}\n[UI tail]: ${snapshot}`
  );
}

function assert(cond, msg) {
  if (!cond) throw new Error(`E2E Assertion Failed: ${msg}`);
}

const browserBin = findBrowser();
if (!browserBin) {
  console.error('[e2e] 未找到 Chrome / Edge / Chromium 可执行文件，可通过 E2E_BROWSER 指定');
  process.exit(1);
}

const previewPort = await getFreePort();
const cdpPort = await getFreePort();
const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'starlore-e2e-'));
const wbFile = path.join(tmpDir, 'e2e-worldbook.json');

writeFileSync(
  wbFile,
  JSON.stringify({
    worldbooks: [
      {
        id: 'wb-e2e-book',
        name: 'E2E测试世界书',
        globalLore: '星港位于近地轨道。',
        entries: [
          {
            id: 'wb-e2e-1',
            title: '星港码头设定',
            keywords: ['星港', 'E2E测试词条'],
            content: '星港位于近地轨道，每日靠泊上百艘货运飞船。',
            enabled: true,
            alwaysActive: false,
          },
        ],
      },
    ],
  }),
  'utf8'
);

const previewProc = spawn(
  process.execPath,
  [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'],
  { cwd: ROOT, stdio: 'pipe' }
);

let browserProc = null;
let cdp = null;

try {
  const baseUrl = `http://127.0.0.1:${previewPort}/`;
  const previewOk = await waitForHttp(baseUrl);
  assert(previewOk, 'vite preview failed to start');

  browserProc = spawn(
    browserBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--window-size=1280,820',
      `--remote-debugging-port=${cdpPort}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${tmpDir}`,
      baseUrl,
    ],
    { stdio: 'ignore' }
  );

  // CI 上浏览器进程与 CDP target 的就绪顺序不固定，重试直到拿到 page target
  let pageTarget = null;
  const targetDeadline = Date.now() + 20_000;
  while (Date.now() < targetDeadline && !pageTarget) {
    const targets = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`, 5_000);
    pageTarget = Array.isArray(targets)
      ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      : null;
    if (!pageTarget) await sleep(300);
  }
  assert(pageTarget, 'CDP page target not found');

  cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.call('Page.enable');
  await cdp.call('Runtime.enable');
  await cdp.call('DOM.enable');

  // 1. 首屏渲染检查
  await waitForExpr(
    cdp,
    `return document.querySelector('#root')?.children.length > 0 && !!document.querySelector('button[aria-label*="AI 管家"]');`,
    'app initial mount'
  );
  console.log('[e2e] 1/7 首屏挂载正常');

  // 2. 新建会话
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('开启新剧情存档'));
    btn?.click();
  })()`);
  const createdSessionTitle = await waitForExpr(
    cdp,
    `const charBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('选择角色开始：') === false && b.closest('.bg-inset') && b.querySelector('img, span'));
     if (!charBtn) return false;
     charBtn.click();
     return true;`,
    'create new session'
  );
  assert(createdSessionTitle === true, 'failed to create new session');
  await sleep(250);
  console.log('[e2e] 2/7 新建剧情存档成功');

  // 3. 导入世界书 JSON（真实 <input type="file"> 上传）
  const clickedWb = await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label="世界观 / 世界书"]')].find(b => b.getBoundingClientRect().width > 0);
    if (!btn) return null;
    btn.click();
    return btn.getAttribute('aria-label');
  })()`);
  assert(clickedWb, 'worldbooks TopBar button not visible');
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('设定工坊与配置') && document.querySelectorAll('input[type="file"][accept*=".markdown"]').length >= 1;`,
    'worldbooks file input'
  );
  const doc = await cdp.call('DOM.getDocument', { depth: -1 });
  const inputNodes = await cdp.call('DOM.querySelectorAll', {
    nodeId: doc.root.nodeId,
    selector: 'input[type="file"][accept*=".markdown"]',
  });
  const targetNodeId = inputNodes?.nodeIds?.[inputNodes.nodeIds.length - 1];
  assert(targetNodeId, 'worldbook file input nodeId missing');
  await cdp.call('DOM.setFileInputFiles', {
    nodeId: targetNodeId,
    files: [wbFile],
  });
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('E2E测试世界书') || document.body.innerText.includes('e2e-worldbook');`,
    'imported worldbook appears'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await sleep(200);
  console.log('[e2e] 3/7 导入世界书 JSON 成功');

  // 4. AI 管家一句话改配置 + 应用
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label*="AI 管家"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('input[aria-label="向 AI 管家提要求"]');`,
    'agent workbench open'
  );
  await cdp.eval(`(() => {
    const inp = document.querySelector('input[aria-label="向 AI 管家提要求"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inp, '切换浅色主题，开启自动朗读');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.form?.requestSubmit();
  })()`);
  await waitForExpr(
    cdp,
    `const applyBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('应用所选'));
     if (!applyBtn) return false;
     applyBtn.click();
     return true;`,
    'agent workbench apply button'
  );
  await waitForExpr(
    cdp,
    `return document.documentElement.dataset.theme === 'light';`,
    'light theme applied'
  );
  // 离线时对「创作一套预设」这类需求要明说需要模型，不能假装能生成
  await cdp.eval(`(() => {
    const inp = document.querySelector('input[aria-label="向 AI 管家提要求"]');
    if (!inp) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inp, '做一套悬疑写作预设');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.form?.requestSubmit();
  })()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('需要模型生成内容');`,
    'offline creation guidance'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭 AI 管家"]')?.click()`);
  console.log('[e2e] 4/7 AI 管家离线解析并应用浅色主题成功');

  // 5. 刷新验证持久化
  await cdp.call('Page.reload', { ignoreCache: false });
  await waitForExpr(
    cdp,
    `return document.querySelector('#root')?.children.length > 0 && document.documentElement.dataset.theme === 'light';`,
    'persisted light theme after reload'
  );
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label="世界观 / 世界书"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('E2E测试世界书') || document.body.innerText.includes('e2e-worldbook');`,
    'persisted worldbook after reload'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await sleep(150);
  console.log('[e2e] 5/7 刷新页面持久化验证通过');

  // 6. 上下文透视台（花费诊断台）检查
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '透视');
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('花费估算与省流诊断');`,
    'context inspector cost diagnostics'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭上下文透视"]')?.click()`);

  // 6b. 本场档案：好感度变化记录区块（当前剧情未触发 AI 更新，应显示空状态）
  await cdp.eval(`document.querySelector('button[title="查看本场剧场档案与好感度"]')?.click()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('好感度变化记录') && document.body.innerText.includes('暂无好感度变化');`,
    'affection history archive'
  );
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await sleep(120);
  console.log('[e2e] 6/7 上下文透视、花费诊断与好感度记录渲染通过');

  // 7. 接口配置档：另存一档 → 改模型 → 切回验证各档互不污染 → 刷新持久化
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label^="模型与全局设置"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('接口配置档') && !!document.querySelector('select[aria-label="切换接口配置档"]');`,
    'api profile bar'
  );
  // 用真实接口地址与 Key 建立基线，避免本地模型自动识别改写模型名
  await cdp.eval(`(() => {
    const set = (el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set(document.querySelector('input[type="url"]'), 'https://api.deepseek.com/v1');
    set(document.querySelector('input[type="password"]'), 'sk-e2e-a');
    set(document.querySelector('input[placeholder^="留空会自动识别"]'), 'deepseek-chat');
  })()`);
  await sleep(250);
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('另存为新档'));
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('input[aria-label="新档位名称"]');`,
    'new profile name input'
  );
  await cdp.eval(`(() => {
    const inp = document.querySelector('input[aria-label="新档位名称"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, 'E2E第二档');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('button[aria-label="保存"]')?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return document.querySelector('select[aria-label="切换接口配置档"]')?.options.length === 2;`,
    'second api profile created'
  );
  await cdp.eval(`(() => {
    const inp = document.querySelector('input[placeholder^="留空会自动识别"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, 'e2e-second-model');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(200);
  await cdp.eval(`(() => {
    const sel = document.querySelector('select[aria-label="切换接口配置档"]');
    sel.value = sel.options[0].value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitForExpr(
    cdp,
    `return document.querySelector('input[placeholder^="留空会自动识别"]')?.value === 'deepseek-chat';`,
    'switch back restores first profile model'
  );
  await cdp.eval(`(() => {
    const sel = document.querySelector('select[aria-label="切换接口配置档"]');
    sel.value = sel.options[1].value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitForExpr(
    cdp,
    `return document.querySelector('input[placeholder^="留空会自动识别"]')?.value === 'e2e-second-model';`,
    'switch forward restores second profile model'
  );
  // 状态落盘有 600ms 防抖：显式触发 beforeunload 走 app 的立即 flush，避免 CI 上慢机器漏写
  await cdp.eval(`window.dispatchEvent(new Event('beforeunload'))`);
  await sleep(300);
  const profileDiag = await cdp.eval(`JSON.stringify({
    options: document.querySelector('select[aria-label="切换接口配置档"]')?.options.length ?? 0,
    raw: (() => { try { const s = JSON.parse(localStorage.getItem('starlore_rp_state_v1') || 'null'); return s?.apiConfig?.profiles?.length ?? -1; } catch { return -2; } })(),
  })`);
  console.log(`[e2e] profile flush diag: ${profileDiag}`);
  await cdp.call('Page.reload', { ignoreCache: false });
  await waitForExpr(
    cdp,
    `return !!document.querySelector('button[aria-label^="模型与全局设置"]') && document.documentElement.dataset.theme === 'light';`,
    'app hydrated after profile reload'
  );
  // 刷新后按钮可能先于 React 事件绑定出现：轮询点击，直到设置面板真正打开
  await waitForExpr(
    cdp,
    `const btn = [...document.querySelectorAll('button[aria-label^="模型与全局设置"]')].find(b => b.getBoundingClientRect().width > 0);
     if (!btn) return false;
     btn.click();
     return document.body.innerText.includes('接口配置档');`,
    'settings opened after profile reload'
  );
  const reloadedDiag = await cdp.eval(`JSON.stringify({
    options: document.querySelector('select[aria-label="切换接口配置档"]')?.options.length ?? 0,
    model: document.querySelector('input[placeholder^="留空会自动识别"]')?.value ?? null,
    settingsOpen: document.body.innerText.includes('接口配置档'),
  })`);
  console.log(`[e2e] profile reload diag: ${reloadedDiag}`);
  await waitForExpr(
    cdp,
    `const sel = document.querySelector('select[aria-label="切换接口配置档"]');
     return sel?.options.length === 2 && document.querySelector('input[placeholder^="留空会自动识别"]')?.value === 'e2e-second-model';`,
    'api profiles persisted after reload'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  console.log('[e2e] 7/7 接口配置档创建/切换/持久化通过');

  assert(
    cdp.pageErrors.length === 0,
    `Uncaught page errors detected:\n${cdp.pageErrors.join('\n')}`
  );
  console.log('[e2e] ALL PASSED (0 page errors)');
} finally {
  cdp?.close();
  try {
    browserProc?.kill('SIGKILL');
  } catch {
    // ignore
  }
  try {
    previewProc.kill('SIGKILL');
  } catch {
    // ignore
  }
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}
