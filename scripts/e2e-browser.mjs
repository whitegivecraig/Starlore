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
 *   8. VN 视觉小说舞台：从场景菜单切换 → 全屏舞台渲染 → 回到对话流
 *   9. AI 管家「模组体检 & 试跑」标签页：静态体检与 Dry-Run 区块正常渲染
 *  10. 战争迷雾：私密发言开关写入知情范围提示，可正常开关
 *  11. 手机比例适配：9:20（360×800）与 3:4（600×800）下聊天页与世界账本无横向溢出
 *
 * 第 4 步会先清空接口地址，确保管家走确定性的离线规则；
 * 万一仍有在线引擎接管创作，则跳过「需要模型生成内容」断言，避免本机服务导致误判。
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
  console.log('[e2e] 1/12 首屏挂载正常');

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
  console.log('[e2e] 2/12 新建剧情存档成功');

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
  console.log('[e2e] 3/12 导入世界书 JSON 成功');

  // 4. AI 管家一句话改配置 + 应用
  // 先把接口地址清空：本机如果正好开着 LM Studio / 中转站，在线引擎会接管规划，
  // 这一步的离线判定就不可复现。清空后管家走确定性离线规则，第 7 步再写回真实地址。
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label^="模型与全局设置"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('input[type="url"]');`,
    'api panel open for offline prep'
  );
  await cdp.eval(`(() => {
    const el = document.querySelector('input[type="url"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(250);
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await sleep(150);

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
  // 离线时对「创作一套预设」这类需求要明说需要模型，不能假装能生成；
  // 但本机接了在线/本地模型时，在线引擎会真的接管创作，此时跳过离线断言，避免误判。
  await cdp.eval(`(() => {
    const inp = document.querySelector('input[aria-label="向 AI 管家提要求"]');
    if (!inp) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inp, '做一套悬疑写作预设');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.form?.requestSubmit();
  })()`);
  const creationOutcome = await waitForExpr(
    cdp,
    `const text = document.body.innerText;
     if (text.includes('需要模型生成内容')) return 'offline';
     if (text.includes('在线引擎')) return 'online';
     return false;`,
    'agent creation outcome',
    25_000
  );
  console.log(
    creationOutcome === 'online'
      ? '[e2e] 4b 检测到可用模型：在线引擎已接管创作，跳过离线提示断言'
      : '[e2e] 4b 离线模式创作引导提示正常'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭 AI 管家"]')?.click()`);
  console.log('[e2e] 4/12 AI 管家离线解析并应用浅色主题成功');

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
  console.log('[e2e] 5/12 刷新页面持久化验证通过');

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
  console.log('[e2e] 6/12 上下文透视、花费诊断与好感度记录渲染通过');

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
  console.log('[e2e] 7/12 接口配置档创建/切换/持久化通过');

  // 8. VN 视觉小说舞台：场景菜单切到 VN → 全屏舞台渲染 → 回到对话流
  await cdp.eval(`document.querySelector('button[aria-label="更多场景状态"]')?.click()`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('[role="menu"][aria-label="更多场景状态"]');`,
    'scene status menu open'
  );
  const vnToggled = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent?.includes('VN 剧场模式'));
    if (!item) return false;
    item.click();
    return true;
  })()`);
  assert(vnToggled, 'VN mode menu item missing');
  await waitForExpr(
    cdp,
    `return !!document.querySelector('[aria-label="视觉小说舞台"]');`,
    'VN stage rendered'
  );
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('[aria-label="视觉小说舞台"] button')].find(b => b.textContent?.includes('回到对话'));
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return !document.querySelector('[aria-label="视觉小说舞台"]');`,
    'VN stage closed'
  );
  console.log('[e2e] 8/12 VN 舞台切换/渲染/回到对话通过');

  // 9. AI 管家「模组体检 & 试跑」标签页
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label*="AI 管家"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('input[aria-label="向 AI 管家提要求"]');`,
    'workbench reopened for linter'
  );
  await cdp.eval(`(() => {
    const tab = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('模组体检 & 试跑'));
    tab?.click();
  })()`);
  await waitForExpr(
    cdp,
    `const text = document.body.innerText;
     return text.includes('模组静态体检') && text.includes('零成本 Dry-Run 试跑');`,
    'mod linter tab rendered'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭 AI 管家"]')?.click()`);
  console.log('[e2e] 9/12 模组体检标签页静态体检与 Dry-Run 渲染通过');

  // 10. 战争迷雾：私密发言开关 → 知情范围提示出现 → 关掉后消失
  const privateOn = await cdp.eval(`(() => {
    const btn = document.querySelector('button[aria-label="开启私密发言"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(privateOn, 'private speak toggle missing');
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('私密发言：这条消息只写入当前在场角色的知情范围')
       && document.querySelector('button[aria-label="关闭私密发言"]')?.getAttribute('aria-pressed') === 'true';`,
    'fog-of-war private hint visible'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭私密发言"]')?.click()`);
  await waitForExpr(
    cdp,
    `return !document.body.innerText.includes('私密发言：这条消息只写入当前在场角色的知情范围');`,
    'fog-of-war private hint cleared'
  );
  console.log('[e2e] 10/12 战争迷雾私密发言开关通过');

  // 10b. 长对话渲染窗口：超过 50 条只渲染最近一页；加载更早后眼前消息不跳走
  // 页面卸载时会 flush 内存里的旧状态，直接改 localStorage 会被覆盖；
  // 因此在新文档脚本执行前注入种子，确保 app 启动读到的就是长会话。
  const longSeedScript = await cdp.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const key = 'starlore_rp_state_v1';
      let raw;
      try { raw = JSON.parse(localStorage.getItem(key) || 'null'); } catch { return; }
      if (!raw || !Array.isArray(raw.sessions) || raw.sessions.length === 0) return;
      const session = raw.sessions.find((s) => s.id === raw.activeSessionId) || raw.sessions[0];
      if (!session || !Array.isArray(session.messages)) return;
      if (session.messages.some((m) => m.id === 'e2e-long-0')) return;
      const base = session.messages.length;
      for (let i = 0; i < 260; i += 1) {
        session.messages.push({
          id: 'e2e-long-' + i,
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: '长对话回归消息 #' + (base + i) + '：用于验证分页窗口与滚动锚点。' + '内容'.repeat(30),
          timestamp: Date.now() + i,
        });
      }
      session.updatedAt = Date.now();
      localStorage.setItem(key, JSON.stringify(raw));
      localStorage.setItem('starlore_rp_state_ts_v1', String(Date.now()));
    })();`,
  });
  assert(longSeedScript?.identifier, '长对话种子注入脚本注册失败');
  await cdp.call('Page.reload', { ignoreCache: false });
  await waitForExpr(
    cdp,
    `return document.querySelectorAll('[data-msg-id]').length > 0 && document.body.innerText.includes('显示更早消息');`,
    'long conversation paged view'
  );
  await cdp.call('Page.removeScriptToEvaluateOnNewDocument', {
    identifier: longSeedScript.identifier,
  });
  const pagedCount = await cdp.eval(`document.querySelectorAll('[data-msg-id]').length`);
  assert(pagedCount <= 60, `长对话首屏渲染条数异常：${pagedCount}`);

  const anchorInfo = await cdp.eval(`(() => {
    const list = document.querySelector('[data-msg-id]')?.closest('.overflow-y-auto');
    const topId = () => {
      if (!list) return null;
      const rect = list.getBoundingClientRect();
      return [...list.querySelectorAll('[data-msg-id]')]
        .filter((el) => el.getBoundingClientRect().bottom > rect.top + 8)
        .map((el) => el.getAttribute('data-msg-id'))[0] || null;
    };
    const before = topId();
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('显示更早消息'));
    if (!btn) return { before, after: null, clicked: false };
    btn.click();
    return { before, clicked: true };
  })()`);
  assert(anchorInfo.clicked, '长对话缺少「显示更早消息」按钮');
  await sleep(350);
  const anchorAfter = await cdp.eval(`(() => {
    const list = document.querySelector('[data-msg-id]')?.closest('.overflow-y-auto');
    if (!list) return { count: 0, top: null };
    const rect = list.getBoundingClientRect();
    const top = [...list.querySelectorAll('[data-msg-id]')]
      .filter((el) => el.getBoundingClientRect().bottom > rect.top + 8)
      .map((el) => el.getAttribute('data-msg-id'))[0] || null;
    return { count: list.querySelectorAll('[data-msg-id]').length, top };
  })()`);
  assert(anchorAfter.count > pagedCount, `加载更早消息后条数未增加：${anchorAfter.count}`);
  assert(
    anchorAfter.top === anchorInfo.before,
    `加载更早消息后视口顶部消息跳动：${anchorInfo.before} → ${anchorAfter.top}`
  );

  const collapsed = await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('收起至最近 50 条'));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(collapsed, '长对话缺少「收起至最近 50 条」按钮');
  await sleep(300);
  const collapsedCount = await cdp.eval(`document.querySelectorAll('[data-msg-id]').length`);
  assert(collapsedCount <= 60, `收起后渲染条数异常：${collapsedCount}`);
  console.log('[e2e] 11/12 长对话分页与滚动锚点通过');

  // 11. 手机比例适配：9:20（360×800）与 3:4（600×800）不允许出现横向溢出
  const viewports = [
    { name: '9:20', width: 360, height: 800 },
    { name: '3:4', width: 600, height: 800 },
  ];
  for (const vp of viewports) {
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(300);

    const chatOverflow = await cdp.eval(`(() => {
      const list = document.querySelector('[data-msg-id]')?.closest('.overflow-y-auto');
      return {
        doc: document.documentElement.scrollWidth - window.innerWidth,
        list: list ? list.scrollWidth - list.clientWidth : 0,
      };
    })()`);
    assert(
      chatOverflow.doc <= 1 && chatOverflow.list <= 1,
      `${vp.name} 聊天页横向溢出：${JSON.stringify(chatOverflow)}`
    );

    const openedArchive = await cdp.eval(`(() => {
      const btn = document.querySelector('button[title^="查看本场剧场档案"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(openedArchive, `${vp.name}: 本场剧场档案入口缺失`);
    await waitForExpr(
      cdp,
      `return !!document.querySelector('[aria-label="新增世界标记的值"]');`,
      `${vp.name} ledger editor rendered`
    );

    const ledgerOverflow = await cdp.eval(`(() => {
      const input = document.querySelector('[aria-label="新增世界标记的值"]');
      const row = input?.parentElement;
      const card = row?.closest('section');
      return {
        doc: document.documentElement.scrollWidth - window.innerWidth,
        row: row ? row.scrollWidth - row.clientWidth : 0,
        card: card ? card.scrollWidth - card.clientWidth : 0,
      };
    })()`);
    assert(
      ledgerOverflow.doc <= 1 && ledgerOverflow.row <= 1 && ledgerOverflow.card <= 1,
      `${vp.name} 世界账本横向溢出：${JSON.stringify(ledgerOverflow)}`
    );

    // 抽屉内容比屏幕高时必须能纵向滚动，否则底部的好感度记录永远拖不出来
    const scrollInfo = await cdp.eval(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const scroller = dialog?.querySelector('.overflow-y-auto');
      if (!dialog || !scroller) return { found: false };
      const max = scroller.scrollHeight - scroller.clientHeight;
      scroller.scrollTop = max;
      const last = [...dialog.querySelectorAll('section')].pop()?.getBoundingClientRect();
      return {
        found: true,
        max,
        after: scroller.scrollTop,
        lastBottom: last ? Math.round(last.bottom) : 0,
        dialogBottom: Math.round(dialog.getBoundingClientRect().bottom),
      };
    })()`);
    assert(scrollInfo.found, `${vp.name}: 抽屉缺少滚动容器`);
    assert(
      scrollInfo.max <= 1 || scrollInfo.after > 0,
      `${vp.name} 抽屉无法纵向滚动：${JSON.stringify(scrollInfo)}`
    );
    assert(
      scrollInfo.max <= 1 || scrollInfo.lastBottom <= scrollInfo.dialogBottom + 1,
      `${vp.name} 抽屉滚到底部仍被裁切：${JSON.stringify(scrollInfo)}`
    );

    await cdp.eval(`document.querySelector('[role="dialog"] button[aria-label="关闭"]')?.click()`);
    await sleep(150);
    console.log(`[e2e] 12/12 ${vp.name} 手机比例适配通过`);
  }
  await cdp.call('Emulation.clearDeviceMetricsOverride');
  await sleep(200);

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
