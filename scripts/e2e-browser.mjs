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
 *   6. 打开上下文透视台验证「花费估算与省流诊断」与「战争迷雾（知情范围）」区块，并打开本场档案验证好感度记录渲染无报错
 *   7. 接口配置档：另存多档 → 切换互不污染 → 刷新后仍在
 *   8. VN 视觉小说舞台：从场景菜单切换 → 全屏舞台渲染 → 回到对话流
 *   9. AI 管家「模组体检 & 试跑」标签页：静态体检与 Dry-Run 区块正常渲染；场景/硬件一键预设五档可套用
 *   9c. 导演绑档：角色卡绑定专属接口配置档 + 单独开启内心独白，并确认写入存档
 *   9d. 内置示例包：模组工坊里把 .starlorepack 示例包一键直装
 *  10. 战争迷雾：私密发言开关写入知情范围提示，可正常开关；消息上的眼睛按钮可逐条勾选知情角色
 *  11. 手机比例适配：9:20（360×800）与 3:4（600×800）下聊天页与世界账本无横向溢出
 *  11b. 关系图谱（M1）：剧情树弹窗切「关系」标签页 → 按角色筛选 → 点节点看明细 → 证据「定位」跳回消息
 *  13. 联机同房跑团：双浏览器上下文（各自独立 localStorage）经真实 HTTP 中转真网联机——
 *      建房拿邀请码 → 加入同一房间 → guest 指令上行 → host 收件箱填入输入框 → 房主移交接管。
 *      默认使用脚本内嵌的迷你密文中转桩（镜像 workers/sync-worker.js 语义）；
 *      设置 E2E_RELAY_URL=https://your-worker.dev 可直连真实 Cloudflare Worker 做真网压测。
 *
 * 第 4 步会先清空接口地址，确保管家走确定性的离线规则；
 * 万一仍有在线引擎接管创作，则跳过「需要模型生成内容」断言，避免本机服务导致误判。
 *
 * 用法：
 *   npm run build && npm run test:e2e
 *   npm run build && E2E_RELAY_URL=https://starlore-sync.example.workers.dev npm run test:e2e
 *   E2E_BROWSER=/path/to/chrome npm run test:e2e
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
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

const TRANSIENT_EVAL_ERR_RE =
  /Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id/i;

async function waitForExpr(cdp, fnBody, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const val = await cdp.eval(`(() => { ${fnBody} })()`);
      if (val) return val;
    } catch (err) {
      if (!TRANSIENT_EVAL_ERR_RE.test(String(err?.message || err))) throw err;
    }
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
  // 首启 600ms 后会弹出新手教程（z=80），等它出现并点击跳过（同时验证教程正常弹出且写入已看标记）
  await waitForExpr(
    cdp,
    `const btn = document.querySelector('button[aria-label="跳过教程"]');
     if (!btn) return false;
     btn.click();
     return true;`,
    'onboarding tour dismissed'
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
    const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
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
  // 6b. 战争迷雾透视区块：能选角色、能在「已知 / 被隔离」之间切换
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('战争迷雾（知情范围）')
       && !!document.querySelector('select[aria-label="选择要检查知情范围的角色"]')
       && document.body.innerText.includes('已知 ');`,
    'fog inspector section rendered'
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
    const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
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
    `return !!document.querySelector('button[aria-label^="接口与模型设置"]') && document.documentElement.dataset.theme === 'light';`,
    'app hydrated after profile reload'
  );
  // 刷新后按钮可能先于 React 事件绑定出现：轮询点击，直到设置面板真正打开
  await waitForExpr(
    cdp,
    `const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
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
  const VN_LAYOUT_PROBE = `(() => {
    const stage = document.querySelector('[aria-label="视觉小说舞台"]');
    if (!stage) return null;
    const box = [...stage.querySelectorAll('div')].find(
      (d) => d.className.includes('rounded-2xl') && d.textContent?.includes('回到对话模式')
    );
    if (!box) return null;
    const viewport = window.visualViewport;
    const imgs = [...stage.querySelectorAll('img')];
    const rect = box.getBoundingClientRect();
    return {
      bottom: Math.round(rect.bottom),
      top: Math.round(rect.top),
      height: Math.round(rect.height),
      viewport: Math.round(viewport?.height ?? window.innerHeight),
      portraitBottom: imgs.length
        ? Math.round(Math.max(...imgs.map((i) => i.getBoundingClientRect().bottom)))
        : 0,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`;
  function assertVnStageLayout(layout, label) {
    assert(layout, `${label}: VN 舞台或底部对话框未渲染`);
    assert(
      layout.bottom <= layout.viewport + 1,
      `${label} VN 对话框超出可视区域：${JSON.stringify(layout)}`
    );
    assert(
      layout.height <= layout.viewport * 0.55,
      `${label} VN 对话框过高，挤压立绘：${JSON.stringify(layout)}`
    );
    assert(
      layout.portraitBottom <= layout.top + 1,
      `${label} VN 立绘被对话框遮挡：${JSON.stringify(layout)}`
    );
    assert(layout.overflowX <= 1, `${label} VN 舞台横向溢出：${layout.overflowX}px`);
  }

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
  assertVnStageLayout(await cdp.eval(VN_LAYOUT_PROBE), '桌面');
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

  // 9b. 场景/硬件一键预设：折叠区展开 → 五档按钮齐全 → 套用后给出成功提示
  const presetApplied = await cdp.eval(`(() => {
    const summary = [...document.querySelectorAll('summary')].find((s) =>
      s.textContent?.includes('场景 / 硬件一键预设')
    );
    if (!summary) return false;
    summary.click();
    const labels = ['8G 显存均衡档', '核显防超时档', '云端省流档', 'CoC 调查跑团', 'DND 冒险跑团'];
    const buttons = [...document.querySelectorAll('button')];
    if (!labels.every((l) => buttons.some((b) => b.textContent?.trim() === l))) return false;
    const btn = buttons.find((b) => b.textContent?.trim() === '云端省流档');
    btn?.click();
    return true;
  })()`);
  assert(presetApplied, 'scene preset picker missing (五档预设按钮应齐全)');
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('已套用「云端省流档」');`,
    'scene preset applied'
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
  const linterTouch = await cdp.eval(`(() => {
    const input = document.querySelector('input[aria-label="模拟玩家输入"]');
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('换种子重测'));
    const height = (el) => (el ? Math.round(el.getBoundingClientRect().height) : 0);
    return { input: height(input), button: height(btn) };
  })()`);
  assert(
    linterTouch.input >= 32 && linterTouch.button >= 32,
    `模组体检触控热区过小：${JSON.stringify(linterTouch)}`
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭 AI 管家"]')?.click()`);
  console.log('[e2e] 9/12 模组体检标签页静态体检与 Dry-Run 渲染通过');

  // 9c. 导演绑档：角色卡绑定专属接口配置档 + 单独开启内心独白，并确认落盘
  await waitForExpr(
    cdp,
    `const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
     if (!btn) return false;
     btn.click();
     return document.body.innerText.includes('角色与世界');`,
    'settings opened for director binding'
  );
  await cdp.eval(`(() => {
    const group = [...document.querySelectorAll('button')].find(b => b.innerText?.trim() === '角色与世界');
    group?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '登场角色');`,
    'roles group opened'
  );
  const openedCharactersTab = await cdp.eval(`(() => {
    const tab = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '登场角色');
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  assert(openedCharactersTab, '设置里找不到「登场角色」标签页');
  const editOpened = await waitForExpr(
    cdp,
    `let raw;
     try { raw = JSON.parse(localStorage.getItem('starlore_rp_state_v1') || 'null'); } catch { return false; }
     const session = raw?.sessions?.find(s => s.id === raw.activeSessionId) || raw?.sessions?.[0];
     const char = raw?.characters?.find(c => c.id === session?.characterId);
     if (!char || !char.name) return false;
     const row = [...document.querySelectorAll('[role="button"][tabindex="0"]')].find(el => el.textContent?.includes(char.name));
     if (!row) return false;
     row.click();
     return char.name;`,
    'character editor opened'
  );
  assert(editOpened, '未打开角色卡编辑面板');
  await waitForExpr(
    cdp,
    `return [...document.querySelectorAll('button')].some(b => b.textContent?.includes('保存角色卡'));`,
    'character editor form rendered'
  );
  const directorBound = await cdp.eval(`(() => {
    const field = (text) => [...document.querySelectorAll('label')].find(l => l.textContent?.includes(text));
    const profileSelect = field('专属接口配置档')?.querySelector('select');
    const thoughtSelect = field('内心独白（导演 2.0）')?.querySelector('select');
    if (!profileSelect || !thoughtSelect || profileSelect.options.length < 2) return null;
    profileSelect.value = profileSelect.options[1].value;
    profileSelect.dispatchEvent(new Event('change', { bubbles: true }));
    thoughtSelect.value = 'on';
    thoughtSelect.dispatchEvent(new Event('change', { bubbles: true }));
    return { profileId: profileSelect.value, profileLabel: profileSelect.options[1].textContent };
  })()`);
  assert(directorBound, '导演绑档下拉缺失，或前面没有建出可绑定的接口配置档');
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('保存角色卡'));
    btn?.click();
  })()`);
  // 落盘有 600ms 防抖：显式触发 beforeunload 走立即 flush
  await cdp.eval(`window.dispatchEvent(new Event('beforeunload'))`);
  await sleep(300);
  const boundDiag = await cdp.eval(`(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('starlore_rp_state_v1') || 'null');
      const session = raw?.sessions?.find(s => s.id === raw.activeSessionId) || raw?.sessions?.[0];
      const char = raw?.characters?.find(c => c.id === session?.characterId) || raw?.characters?.[0];
      return JSON.stringify({ apiProfileId: char?.apiProfileId ?? null, innerThought: char?.innerThought ?? null });
    } catch { return 'parse-failed'; }
  })()`);
  assert(
    boundDiag.includes('"innerThought":true'),
    `角色内心独白未被单独开启：${boundDiag}`
  );
  assert(
    boundDiag.includes('"apiProfileId":"') && !boundDiag.includes('"apiProfileId":null'),
    `角色未绑定专属接口配置档：${boundDiag}`
  );
  console.log('[e2e] 9c 导演绑档（专属配置档 + 内心独白）落盘通过');

  // 9d. 内置示例包：模组工坊一键直装 .starlorepack
  const discoverOpened = await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '示例库');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(discoverOpened, '登场角色工具栏缺少「示例库」入口');
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('订阅源与模组工坊');`,
    'discover modal opened'
  );
  const e2eFeedJson = JSON.stringify({
    name: 'E2E 离线订阅源',
    license: 'MIT',
    packs: [
      {
        id: 'e2e-fog-harbor',
        name: '雾港回声（E2E 示例）',
        version: '1.0.0',
        description: 'E2E 自动化验证用最小模组包',
        license: 'MIT',
        tags: ['E2E'],
        pack: {
          format: 'starlorepack',
          schemaVersion: 1,
          createdAt: Date.now(),
          name: '雾港回声',
          description: 'E2E 最小模组包',
          mediaPool: {},
          characters: [
            {
              id: 'e2e-fog-char',
              name: '雾港信使',
              avatar: '🌫️',
              tagline: '码头夜班信使',
              personality: '寡言、谨慎',
              scenario: '雾夜码头',
              firstMessage: '灯塔快熄了。',
            },
          ],
          worldbooks: [],
          textRules: [],
          extensions: [],
        },
      },
    ],
  });
  const feedParsed = await cdp.eval(`(() => {
    const details = [...document.querySelectorAll('details')].find((d) =>
      d.textContent?.includes('或直接粘贴订阅源 JSON')
    );
    if (!details) return false;
    details.open = true;
    const ta = details.querySelector('textarea');
    if (!ta) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(e2eFeedJson)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  assert(feedParsed, '订阅源弹窗缺少离线 JSON 粘贴输入框');
  await waitForExpr(
    cdp,
    `const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '解析 JSON');
     if (!btn || btn.disabled) return false;
     btn.click();
     return true;`,
    'parse BYO feed json button enabled and clicked'
  );
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('来源：E2E 离线订阅源');`,
    'BYO feed parsed'
  );
  await cdp.eval(`(() => {
    const tab = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('模组工坊'));
    tab?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('雾港回声（E2E 示例）');`,
    'sample module pack card rendered'
  );
  const packInstalled = await cdp.eval(`(() => {
    const cards = [...document.querySelectorAll('div')].filter(
      (d) => d.textContent?.includes('雾港回声（E2E 示例）') && d.textContent?.includes('一键直装')
    );
    const card = cards[cards.length - 1];
    const btn = [...(card?.querySelectorAll('button') || [])].find(
      (b) => b.textContent?.trim() === '一键直装'
    );
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(packInstalled, '示例包卡片缺少「一键直装」按钮');
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('已直装「雾港回声」');`,
    'sample module pack installed'
  );
  // 关掉示例库与设置，回到对话页继续后面的用例
  await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await sleep(200);
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await sleep(200);
  console.log('[e2e] 9d 内置示例包一键直装通过');

  // 9e. 继续写常驻播放按钮 + 接话选项：候选胶囊 → 点选填入输入框
  const actionBarProbe = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('[data-msg-id]')].pop();
    if (!item) return null;
    return {
      continueBtn: !!item.querySelector('button[aria-label="继续写下去"]'),
      suggestBtn: !!item.querySelector('button[aria-label="帮我想几条接话"]'),
    };
  })()`);
  assert(actionBarProbe, '找不到任何消息用于验证操作条');
  assert(actionBarProbe.continueBtn, 'AI 回复下方缺少常驻「继续写」播放按钮');
  assert(actionBarProbe.suggestBtn, 'AI 回复下方缺少「接话选项」按钮');

  const suggestOpened = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('[data-msg-id]')].pop();
    const btn = item?.querySelector('button[aria-label="帮我想几条接话"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(suggestOpened, '接话按钮无法点击');
  const suggestSettled = await waitForExpr(
    cdp,
    `const bar = document.querySelector('[data-reply-suggest]');
     if (!bar) return false;
     const options = bar.querySelectorAll('[data-reply-option]').length;
     return options > 0 || /连不上|失败|接口|模型|额度|超时|错误/.test(bar.innerText);`,
    'reply suggestions resolved'
  );
  assert(suggestSettled, '接话选项既没有候选也没有降级提示');
  const suggestState = await cdp.eval(`(() => {
    const bar = document.querySelector('[data-reply-suggest]');
    return {
      count: bar ? bar.querySelectorAll('[data-reply-option]').length : 0,
      text: bar?.innerText || '',
    };
  })()`);

  if (suggestState.count > 0) {
    const picked = await cdp.eval(`(() => {
      const btn = document.querySelector('[data-reply-option]');
      const text = btn?.textContent?.trim() || '';
      btn?.click();
      return text;
    })()`);
    assert(picked && picked.length > 0, '接话候选内容为空');
    await waitForExpr(
      cdp,
      `const box = document.querySelector('textarea[aria-label="输入你的发言"]');
       return !!box && box.value.length > 0;`,
      'reply suggestion filled composer'
    );
    await waitForExpr(
      cdp,
      `return !document.querySelector('[data-reply-suggest]');`,
      'reply suggest bar closed after pick'
    );
    // 只填入不发送：清空草稿，避免影响后面用例
    await cdp.eval(`(() => {
      const box = document.querySelector('textarea[aria-label="输入你的发言"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(box, '');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  } else {
    // 离线 / 接口不可用：至少要有可重试的降级出口
    const retried = await cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="换一批接话"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(retried, '接话失败后缺少「换一批」重试入口');
    await cdp.eval(`document.querySelector('button[aria-label="关闭接话选项"]')?.click()`);
  }
  console.log('[e2e] 9e 继续写常驻入口与接话选项通过');

  // 9f. 操作条自定义：设置里关掉「编辑」→ 消息下方不再渲染该按钮，偏好落盘
  await waitForExpr(
    cdp,
    `const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
     if (!btn) return false;
     btn.click();
     return document.body.innerText.includes('外观与系统');`,
    'settings opened for action bar prefs'
  );
  await cdp.eval(`(() => {
    const group = [...document.querySelectorAll('button')].find(b => b.innerText?.trim() === '外观与系统');
    group?.click();
  })()`);
  const engineGroupOpened = await waitForExpr(
    cdp,
    `return [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '界面与正文');`,
    'system group opened'
  );
  assert(engineGroupOpened, '设置里找不到「界面与正文」分组');
  await cdp.eval(`(() => {
    const tab = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '界面与正文');
    tab?.click();
  })()`);
  await waitForExpr(
    cdp,
    `const d = document.querySelector('[data-setting-anchor="action-bar"]');
     if (d && d.tagName === 'DETAILS' && !d.open) d.open = true;
     return !!document.querySelector('[data-action-item="edit"] input[type="checkbox"]');`,
    'action bar preference list rendered'
  );
  const hiddenToggled = await cdp.eval(`(() => {
    const box = document.querySelector('[data-action-item="edit"] input[type="checkbox"]');
    if (!box || !box.checked) return false;
    box.click();
    return true;
  })()`);
  assert(hiddenToggled, '操作条「编辑」默认应为显示状态');
  const draggableRows = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('[data-action-item]')];
    return {
      total: rows.length,
      draggable: rows.filter((r) => r.getAttribute('draggable') === 'true').length,
    };
  })()`);
  assert(
    draggableRows.total > 0 && draggableRows.draggable === draggableRows.total,
    `消息操作条应支持拖动排序：${JSON.stringify(draggableRows)}`
  );
  await cdp.eval(`window.dispatchEvent(new Event('beforeunload'))`);
  await sleep(250);
  const prefsHiddenSaved = await cdp.eval(`(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('starlore_rp_state_v1') || 'null');
      return raw?.actionBarPrefs?.hidden?.includes('edit') === true;
    } catch { return false; }
  })()`);
  assert(prefsHiddenSaved, '操作条显隐偏好没有写进存档');
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await waitForExpr(
    cdp,
    `const item = [...document.querySelectorAll('[data-msg-id]')].pop();
     return !!item && !item.querySelector('button[aria-label="编辑消息"]');`,
    'edit action hidden in message bar'
  );
  console.log('[e2e] 9f 消息操作条显隐自定义与落盘通过');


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

  // 10b. 逐条勾选知情范围：点开消息上的眼睛 → 勾选面板出现 → 保存后收起
  const pickerOpened = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('[data-msg-id]')].pop();
    const btn = item?.querySelector('button[aria-label="仅对在场角色可见"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(pickerOpened, 'per-message visibility picker trigger missing');
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('谁知道这条消息（都不勾 = 全场公开）')
       && !!document.querySelector('button[aria-label="关闭知情范围面板"]');`,
    'per-message visibility picker rendered'
  );
  await cdp.eval(`(() => {
    const panel = document.querySelector('button[aria-label="关闭知情范围面板"]')?.parentElement?.parentElement;
    const btn = [...(panel?.querySelectorAll('button') || [])].find((b) => b.textContent?.trim() === '保存');
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return !document.body.innerText.includes('谁知道这条消息（都不勾 = 全场公开）');`,
    'per-message visibility picker closed'
  );
  console.log('[e2e] 10/12 战争迷雾私密发言开关与逐条知情勾选通过');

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
    // 顶栏（TopBar）与输入区（ChatOverlays）懒加载分块均挂载后布局才稳定：否则锚点位移会被分块落地打断
    `return document.querySelectorAll('[data-msg-id]').length > 0 && document.body.innerText.includes('显示更早消息') && !!document.querySelector('header') && !!document.querySelector('textarea[aria-label="输入你的发言"]');`,
    'long conversation paged view'
  );
  // 等待首屏气泡进场动画（.animate-msg-in 220ms translateY）落定后再采样视口顶部锚点
  await sleep(320);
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

  // 11b. 关系图谱（M1）：剧情树弹窗切「关系」标签页 → 按角色筛选 → 点节点看明细 → 点证据「定位」跳回消息。
  // 关系数据（设定原文 / 好感变量快照 / 共现知情范围）同样用新文档种子注入，避免依赖模型生成。
  const relationSeedScript = await cdp.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const key = 'starlore_rp_state_v1';
      let raw;
      try { raw = JSON.parse(localStorage.getItem(key) || 'null'); } catch { return; }
      if (!raw || !Array.isArray(raw.sessions) || raw.sessions.length === 0) return;
      const session = raw.sessions.find((s) => s.id === raw.activeSessionId) || raw.sessions[0];
      if (!session) return;

      const fixture = [
        { id: 'c-rel-lin', name: '林晚', relationships: '与沈默是旧友，对阿珍保持戒备。', initialAffection: 30 },
        { id: 'c-rel-shen', name: '沈默', relationships: '欠林晚一条命。', initialAffection: 30 },
        { id: 'c-rel-zhen', name: '阿珍' },
      ];
      if (!Array.isArray(raw.characters)) raw.characters = [];
      for (const f of fixture) {
        if (raw.characters.some((c) => c.id === f.id)) continue;
        raw.characters.push({
          id: f.id,
          name: f.name,
          avatar: '',
          tagline: f.name,
          personality: '',
          scenario: '',
          speakingStyle: '',
          firstMessage: '',
          exampleDialogue: '',
          createdAt: Date.now(),
          ...(f.relationships ? { relationships: f.relationships } : {}),
          ...(f.initialAffection !== undefined ? { initialAffection: f.initialAffection } : {}),
        });
      }

      session.castIds = Array.from(new Set([...(session.castIds || []), ...fixture.map((f) => f.id)]));
      session.worldState = { ...(session.worldState || {}), presentCharacterIds: ['c-rel-lin', 'c-rel-shen'] };

      if (!Array.isArray(session.messages)) session.messages = [];
      if (!session.messages.some((m) => m.id === 'e2e-rel-1')) {
        const now = Date.now();
        session.messages.push(
          { id: 'e2e-rel-1', role: 'assistant', content: '（林晚压低声音）沈默，借一步说话。', timestamp: now + 1, speakerId: 'c-rel-lin', speakerName: '林晚', visibleToCharacterIds: ['c-rel-shen'], variables: { '林晚_好感': 60 } },
          { id: 'e2e-rel-2', role: 'assistant', content: '（沈默点头）好，我跟你走。', timestamp: now + 2, speakerId: 'c-rel-shen', speakerName: '沈默', visibleToCharacterIds: ['c-rel-lin'], variables: { '沈默_好感': 20, '林晚_好感': 60 } },
          { id: 'e2e-rel-3', role: 'assistant', content: '（林晚瞥了阿珍一眼）先离开这里。', timestamp: now + 3, speakerId: 'c-rel-lin', speakerName: '林晚', visibleToCharacterIds: ['c-rel-shen', 'c-rel-zhen'], variables: { '林晚_好感': 60, '沈默_好感': 20 } }
        );
      }
      session.updatedAt = Date.now();
      localStorage.setItem(key, JSON.stringify(raw));
      localStorage.setItem('starlore_rp_state_ts_v1', String(Date.now()));
      window.__e2eRelationSeeded = true;
    })();`,
  });
  assert(relationSeedScript?.identifier, '关系图谱种子注入脚本注册失败');
  await cdp.call('Page.reload', { ignoreCache: false });
  await waitForExpr(
    cdp,
    // 顶栏是懒加载分块：等它出现再去找剧情树按钮
    `return window.__e2eRelationSeeded === true && document.readyState === 'complete' && document.querySelectorAll('button').length > 5 && !!document.querySelector('button[aria-label="剧情树与时间线（Story Graph）"]');`,
    'relation seed hydrated'
  );
  await cdp.call('Page.removeScriptToEvaluateOnNewDocument', {
    identifier: relationSeedScript.identifier,
  });

  const graphOpened = await cdp.eval(`(() => {
    const btn = document.querySelector('button[aria-label="剧情树与时间线（Story Graph）"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(graphOpened, '剧情树按钮缺失');
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('剧情树与时间线（Story Graph）');`,
    'story graph modal opened'
  );

  const relationsTabClicked = await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim().startsWith('关系 ('));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(relationsTabClicked, '关系标签页按钮缺失');
  await waitForExpr(
    cdp,
    `return !!document.querySelector('[data-testid="relation-canvas"]')
       && document.querySelectorAll('[data-testid="relation-node"]').length >= 4
       && document.querySelectorAll('[data-testid="relation-edge"]').length >= 5;`,
    'relations graph rendered'
  );

  const filtered = await cdp.eval(`(() => {
    const sel = document.querySelector('select[aria-label="关系图筛选角色"]');
    if (!sel) return false;
    const opt = [...sel.options].find((o) => (o.textContent || '').includes('林晚'));
    if (!opt) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, opt.value);
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  assert(filtered, '关系图角色筛选缺失');
  await sleep(250);
  const filterFocused = await cdp.eval(`(() => {
    const canvas = document.querySelector('[data-testid="relation-canvas"]');
    if (!canvas) return -1;
    return canvas.querySelectorAll('[data-testid="relation-node"]').length;
  })()`);
  assert(filterFocused >= 2 && filterFocused <= 4, `筛选后可见节点数异常：${filterFocused}`);

  const nodePicked = await cdp.eval(`(() => {
    const g = document.querySelector('[data-testid="relation-node"][data-node-id="c-rel-lin"]');
    if (!g) return false;
    g.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  })()`);
  assert(nodePicked, '关系图节点点击失败');
  await waitForExpr(
    cdp,
    `return (document.querySelector('[data-testid="relation-detail"]')?.innerText || '').includes('本场好感汇总')
       && [...document.querySelectorAll('[data-testid="relation-detail"] button')].some((b) => (b.textContent || '').trim().startsWith('定位'));`,
    'relation detail with evidence'
  );

  const jumped = await cdp.eval(`(() => {
    const panel = document.querySelector('[data-testid="relation-detail"]');
    const btn = [...(panel?.querySelectorAll('button') || [])].find((b) => (b.textContent || '').trim().startsWith('定位'));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(jumped, '关系证据「定位」按钮缺失');
  await waitForExpr(
    cdp,
    `return !document.body.innerText.includes('剧情树与时间线（Story Graph）')
       && !!document.querySelector('[data-msg-id="e2e-rel-1"], [data-msg-id="e2e-rel-2"], [data-msg-id="e2e-rel-3"]');`,
    'jump back to evidence message'
  );
  console.log('[e2e] 11b 关系图谱标签页筛选与证据跳转通过');

  // 11. 手机比例适配：9:20（360×800）与 3:4（600×800）不允许出现横向溢出
  const viewports = [
    { name: '9:20', width: 360, height: 800 },
    { name: '430 宽', width: 430, height: 932 },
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

    // 手机竖屏 VN：立绘按人数等分、对话框不超可视区且不压住立绘
    const mobileVnOpened = await cdp.eval(`(() => {
      const btn = document.querySelector('button[aria-label="更多场景状态"]');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert(mobileVnOpened, `${vp.name}: 场景状态菜单入口缺失`);
    await waitForExpr(
      cdp,
      `return !!document.querySelector('[role="menu"][aria-label="更多场景状态"]');`,
      `${vp.name} scene menu`
    );
    const mobileVnToggled = await cdp.eval(`(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent?.includes('VN 剧场模式'));
      if (!item) return false;
      item.click();
      return true;
    })()`);
    assert(mobileVnToggled, `${vp.name}: VN 剧场模式菜单项缺失`);
    await waitForExpr(
      cdp,
      `return !!document.querySelector('[aria-label="视觉小说舞台"]');`,
      `${vp.name} VN stage rendered`
    );
    await sleep(250);
    assertVnStageLayout(await cdp.eval(VN_LAYOUT_PROBE), vp.name);
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('[aria-label="视觉小说舞台"] button')].find((b) => b.textContent?.includes('回到对话'));
      btn?.click();
    })()`);
    await waitForExpr(
      cdp,
      `return !document.querySelector('[aria-label="视觉小说舞台"]');`,
      `${vp.name} VN stage closed`
    );
    console.log(`[e2e] 12/12 ${vp.name} 手机比例适配通过`);
  }
  await cdp.call('Emulation.clearDeviceMetricsOverride');
  await sleep(200);

  // 13. 联机同房跑团：双浏览器上下文（各自独立 localStorage）经真实 HTTP 中转真网联机
  let relayUrl = (process.env.E2E_RELAY_URL || '').trim();
  let relayServer = null;
  if (!relayUrl) {
    // 内嵌迷你密文中转桩：镜像 workers/sync-worker.js 的 POST/PUT/GET /sync/<id> 与 /index?prefix= 语义
    const store = new Map();
    relayServer = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const path = url.pathname.replace(/\/+$/, '');
      const cors = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      };
      const json = (body, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...cors });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors);
        res.end();
        return;
      }
      if (req.method === 'GET' && path === '/sync') {
        return json({ ok: true, service: 'starlore-e2e-relay', ttl: 7 * 86400 });
      }
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if ((req.method === 'PUT' || req.method === 'GET') && path.startsWith('/sync/')) {
          const id = decodeURIComponent(path.slice('/sync/'.length)).trim();
          if (req.method === 'PUT') {
            try {
              const payload = JSON.parse(body)?.payload;
              if (typeof payload !== 'string' || !payload) return json({ error: 'Invalid payload' }, 400);
              store.set(id, payload);
              return json({ id });
            } catch {
              return json({ error: 'Invalid JSON' }, 400);
            }
          }
          const value = store.get(id);
          return value ? json({ payload: value }) : json({ error: 'Not found' }, 404);
        }
        if (req.method === 'GET' && path === '/index') {
          const prefix = (url.searchParams.get('prefix') || '').trim();
          return json({ ids: [...store.keys()].filter((key) => key.startsWith(prefix)) });
        }
        json({ ok: true, service: 'starlore-e2e-relay' });
      });
    });
    await new Promise((resolve) => relayServer.listen(0, '127.0.0.1', resolve));
    relayUrl = `http://127.0.0.1:${relayServer.address().port}`;
  }
  console.log(
    `[e2e] 13/13 同步中转就绪：${relayUrl}${process.env.E2E_RELAY_URL ? '（远端真网 Worker）' : '（本地 HTTP 桩）'}`
  );

  // 每次文档加载前把中转地址写进存档，避免落盘防抖用内存旧值覆盖
  const relayPatchSource = `(() => {
    try {
      const key = 'starlore_rp_state_v1';
      const raw = JSON.parse(localStorage.getItem(key) || 'null') || {};
      raw.apiConfig = Object.assign({}, raw.apiConfig || {}, { syncRelayUrl: ${JSON.stringify(relayUrl)} });
      localStorage.setItem(key, JSON.stringify(raw));
    } catch {}
    // 标记新文档：旧文档（reload 前）没有该标记，避免误判 hydration 完成
    window.__e2eRelayPatched = ${JSON.stringify(relayUrl)};
  })();`;
  const relayHydratedProbe = `return window.__e2eRelayPatched === ${JSON.stringify(relayUrl)}
    && document.readyState === 'complete'
    && !!document.querySelector('button[aria-label^="联机同房跑团"]')
    && document.querySelectorAll('button').length > 5;`;

  const hostPatch = await cdp.call('Page.addScriptToEvaluateOnNewDocument', {
    source: relayPatchSource,
  });
  await cdp.call('Page.reload', { ignoreCache: false });
  await waitForExpr(cdp, relayHydratedProbe, 'host tab hydrated after reload', 30_000);

  // host：打开房间面板 → 填昵称 → 创建房间 → 抓 RM- 邀请码
  const roomOpenedDbg = await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label^="联机同房跑团"]')].find(b => b.getBoundingClientRect().width > 0);
    if (!btn) return 'no-button';
    btn.click();
    return 'clicked';
  })()`);
  assert(roomOpenedDbg === 'clicked', `host 顶栏找不到「联机同房跑团」入口：${roomOpenedDbg}`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('input[placeholder^="例如：地下城主"]');`,
    'room modal opened on host'
  );
  const setInputValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await cdp.eval(`(() => {
    const setInputValue = ${setInputValue.toString()};
    setInputValue(document.querySelector('input[placeholder^="例如：地下城主"]'), '地下城主E2E');
  })()`);
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('创建房间并生成邀请码'));
    btn?.click();
  })()`);
  const inviteCode = await waitForExpr(
    cdp,
    `const code = document.querySelector('code');
     const text = code?.textContent?.trim() || '';
     return /^RM-[A-Z0-9]{4,32}\\.\\S+$/.test(text) ? text : false;`,
    'host room invitation code',
    25_000
  );
  assert(/^RM-[A-Z0-9]{4,32}\./.test(inviteCode), `邀请码格式异常：${inviteCode}`);
  console.log(`[e2e] 13a host 建房成功：${inviteCode}`);

  // 第二个隔离浏览器上下文（独立存储）= 玩家侧
  const browserInfo = await waitForJson(`http://127.0.0.1:${cdpPort}/json/version`);
  const browserCdp = new CdpClient(browserInfo.webSocketDebuggerUrl);
  const { browserContextId } = await browserCdp.call('Target.createBrowserContext', {});
  const { targetId: guestTargetId } = await browserCdp.call('Target.createTarget', {
    url: 'about:blank',
    browserContextId,
  });
  let guestTarget = null;
  const guestDeadline = Date.now() + 15_000;
  while (Date.now() < guestDeadline && !guestTarget) {
    const list = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`, 5_000);
    guestTarget = Array.isArray(list)
      ? list.find((t) => t.id === guestTargetId && t.webSocketDebuggerUrl)
      : null;
    if (!guestTarget) await sleep(200);
  }
  assert(guestTarget?.webSocketDebuggerUrl, 'guest CDP target not found');
  const guestCdp = new CdpClient(guestTarget.webSocketDebuggerUrl);
  await guestCdp.call('Page.enable');
  await guestCdp.call('Runtime.enable');
  const guestPatch = await guestCdp.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `${relayPatchSource}\ntry { localStorage.setItem('starlore-onboarding-v1', 'done'); } catch {}`,
  });
  await guestCdp.call('Page.navigate', { url: baseUrl });
  await waitForExpr(guestCdp, relayHydratedProbe, 'guest tab hydrated', 30_000);

  // guest：打开面板 → 填昵称 + 粘贴邀请码 → 加入房间
  await guestCdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label^="联机同房跑团"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(
    guestCdp,
    `return !!document.querySelector('input[placeholder^="例如：地下城主"]');`,
    'room modal opened on guest'
  );
  await guestCdp.eval(`(() => {
    const setInputValue = ${setInputValue.toString()};
    setInputValue(document.querySelector('input[placeholder^="例如：地下城主"]'), '旅人乙E2E');
    setInputValue(document.querySelector('input[placeholder^="RM-"]'), ${JSON.stringify(inviteCode)});
  })()`);
  await guestCdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '加入房间');
    btn?.click();
  })()`);
  await waitForExpr(
    guestCdp,
    `return document.body.innerText.includes('联机房间 · 我是玩家') && document.body.innerText.includes('成员（2）');`,
    'guest joined room',
    25_000
  );
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('成员（2）') && document.body.innerText.includes('旅人乙E2E');`,
    'host sees guest member',
    25_000
  );
  console.log('[e2e] 13b 双上下文加入同一房间成功');

  // guest 发指令 → host 收件箱出现待认领 → 一键填入输入框
  await guestCdp.eval(`(() => {
    const setInputValue = ${setInputValue.toString()};
    setInputValue(document.querySelector('textarea[placeholder^="想做什么"]'), '我检定侦查，看看四周有没有埋伏');
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('发送给 DM'));
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('待认领指令（1）');`,
    'host directive inbox',
    25_000
  );
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '填入输入框');
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `const box = document.querySelector('textarea[aria-label="输入你的发言"]');
     return !!box && box.value.includes('我检定侦查');`,
    'directive filled into composer'
  );
  console.log('[e2e] 13c guest 指令上行并填入 DM 输入框成功');

  // 房主移交：自动确认 → guest 接管为 DM，原 host 降级为玩家
  await cdp.eval(`window.confirm = () => true;`);
  const handoverClicked = await cdp.eval(`(() => {
    const btn = document.querySelector('button[aria-label^="把房主移交给"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(handoverClicked, '房主侧找不到「把房主移交」按钮');
  await waitForExpr(
    guestCdp,
    `return document.body.innerText.includes('联机房间 · 我是 DM');`,
    'guest took over as host',
    25_000
  );
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('联机房间 · 我是玩家');`,
    'old host downgraded to player',
    25_000
  );
  console.log('[e2e] 13d 房主移交（控制帧接管）成功');

  // 清理：双方离开房间、释放隔离上下文与中继桩
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '离开房间');
    btn?.click();
  })()`).catch(() => {});
  await guestCdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '关闭房间');
    btn?.click();
  })()`).catch(() => {});
  await sleep(400);
  cdp.pageErrors.push(...guestCdp.pageErrors);
  await guestCdp.call('Page.removeScriptToEvaluateOnNewDocument', {
    identifier: guestPatch.identifier,
  }).catch(() => {});
  guestCdp.close();
  await browserCdp.call('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  browserCdp.close();
  await cdp.call('Page.removeScriptToEvaluateOnNewDocument', {
    identifier: hostPatch.identifier,
  }).catch(() => {});
  relayServer?.close();
  console.log('[e2e] 13/15 联机同房跑团双上下文联机通过');

  // 14. 设置页验证「测试对话连接」与「每次回复字数」控件
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(
    cdp,
    `return document.body.innerText.includes('测试对话连接') && document.body.innerText.includes('每次回复字数');`,
    'api connection probe and reply length controls visible'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await sleep(200);
  console.log('[e2e] 14/15 API 对话连通性检测与回复字数控件可见');

  // 15. 移动端 375x740 视口无横向溢出且顶栏/输入区不重叠
  await cdp.call('Emulation.setDeviceMetricsOverride', {
    width: 375,
    height: 740,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await sleep(250);
  const mobileLayout = await cdp.eval(`(() => {
    const header = [...document.querySelectorAll('header')].find((el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.right > 0 && r.left < window.innerWidth;
    });
    const footer = document.querySelector('footer');
    const hRect = header ? header.getBoundingClientRect() : null;
    const fRect = footer ? footer.getBoundingClientRect() : null;
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      noOverlap: !!(hRect && hRect.height > 0 && fRect && fRect.height > 0 && hRect.bottom <= fRect.top),
    };
  })()`);
  assert(
    mobileLayout && mobileLayout.scrollWidth <= mobileLayout.innerWidth && mobileLayout.noOverlap,
    `mobile 375px layout check failed: ${JSON.stringify(mobileLayout)}`
  );
  await cdp.call('Emulation.clearDeviceMetricsOverride');
  console.log('[e2e] 15/15 移动端 375x740 安全布局无溢出通过');

  // 16. 正文阅读偏好：设置搜索 → 锚点定位 → A+ 放大字号 → CSS 变量与气泡生效 → 刷新后保持 → 清理还原
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(cdp, `return !!document.querySelector('input[aria-label="搜索设置项"]');`, 'settings search input');
  await cdp.eval(`(() => {
    const input = document.querySelector('input[aria-label="搜索设置项"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '正文阅读');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitForExpr(
    cdp,
    `return [...document.querySelectorAll('button')].some(b => (b.textContent || '').includes('正文阅读：字号'));`,
    'reading prefs settings search hit'
  );
  await cdp.eval(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('正文阅读：字号'))?.click()`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('[data-setting-anchor="reading-prefs"]') && document.body.innerText.includes('实时预览');`,
    'reading prefs section anchored'
  );
  await sleep(300);
  await cdp.eval(`document.querySelector('[data-setting-anchor="reading-prefs"] button[aria-label^="增大正文字号"]')?.click()`);
  await waitForExpr(
    cdp,
    `return document.documentElement.style.getPropertyValue('--reading-font-size').trim() === '16px';`,
    'reading font size css var bumped to 16px'
  );
  const readingApplied = await cdp.eval(`(() => {
    const previewBubble = document.querySelector('[data-setting-anchor="reading-prefs"] .bubble-ai');
    const stored = JSON.parse(localStorage.getItem('starlore-reading-prefs-v1') || 'null');
    return {
      previewFontSize: previewBubble ? getComputedStyle(previewBubble).fontSize : null,
      storedFontSize: stored ? stored.fontSize : null,
      sizeLabel: document.querySelector('[data-setting-anchor="reading-prefs"] [data-reading-size]')?.textContent || '',
    };
  })()`);
  assert(
    readingApplied && readingApplied.previewFontSize === '16px' && readingApplied.storedFontSize === 16 && readingApplied.sizeLabel.trim() === '16px',
    `reading prefs apply check failed: ${JSON.stringify(readingApplied)}`
  );
  await cdp.eval(`window.__e2eBeforeReload = true;`);
  await cdp.call('Page.reload');
  await waitForExpr(
    cdp,
    `return !window.__e2eBeforeReload && !!document.documentElement && document.querySelector('#root')?.children.length > 0 && document.documentElement.style.getPropertyValue('--reading-font-size').trim() === '16px';`,
    'reading font size persisted after reload'
  );
  await cdp.eval(`(() => {
    localStorage.removeItem('starlore-reading-prefs-v1');
    const style = document.documentElement?.style;
    if (style) {
      ['--reading-font-size', '--reading-line-height', '--reading-bubble-max', '--reading-column-max', '--reading-font-family'].forEach((name) => style.removeProperty(name));
    }
  })()`);
  console.log('[e2e] 16 正文阅读偏好：搜索定位、A+ 生效、刷新保持通过');

  // 17. 设置搜索跳转到接口连接锚点并高亮（与「检查接口连接 / 去放宽等待上限」共用同一套锚点直达逻辑）
  await waitForExpr(cdp, `return !!document.querySelector('button[aria-label*="AI 管家"]');`, 'app remount after reload');
  await cdp.eval(`(() => {
    const btn = [...document.querySelectorAll('button[aria-label^="接口与模型设置"]')].find(b => b.getBoundingClientRect().width > 0);
    btn?.click();
  })()`);
  await waitForExpr(cdp, `return !!document.querySelector('input[aria-label="搜索设置项"]');`, 'settings search input (anchor jump)');
  await cdp.eval(`(() => {
    const input = document.querySelector('input[aria-label="搜索设置项"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'API Key');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitForExpr(
    cdp,
    `return [...document.querySelectorAll('button')].some(b => (b.textContent || '').includes('API Key / 接口地址'));`,
    'settings search hit for api connection'
  );
  await cdp.eval(`[...document.querySelectorAll('button')].find(b => (b.textContent || '').includes('API Key / 接口地址'))?.click()`);
  await waitForExpr(
    cdp,
    `return !!document.querySelector('[data-setting-anchor="api-connection"]')?.classList.contains('ring-accent');`,
    'api-connection anchor highlighted after search jump'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await sleep(200);
  console.log('[e2e] 17 设置搜索定位锚点并高亮通过');

  // 18. 教程「去配置模型」直达接口连接锚点并自动展开快速接入向导
  await cdp.eval(`localStorage.removeItem('starlore-onboarding-v1')`);
  await cdp.call('Page.reload');
  await waitForExpr(
    cdp,
    `return !!document.querySelector('button[aria-label="跳过教程"]') && [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '下一步');`,
    'onboarding tour reopened'
  );
  await cdp.eval(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '下一步')?.click()`);
  await waitForExpr(
    cdp,
    `return [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === '去配置模型');`,
    'onboarding model step'
  );
  await cdp.eval(`[...document.querySelectorAll('button')].find(b => b.textContent?.trim() === '去配置模型')?.click()`);
  await waitForExpr(
    cdp,
    `const anchor = document.querySelector('[data-setting-anchor="api-connection"]');
     const wizard = [...document.querySelectorAll('div')].some(d => (d.textContent || '').includes('快速接入向导（纯本地 / 自带 Key）'));
     return !!anchor && wizard && anchor.classList.contains('ring-accent');`,
    'onboarding opens api-connection with setup wizard expanded'
  );
  await cdp.eval(`document.querySelector('button[aria-label="关闭设置"]')?.click()`);
  await sleep(200);
  console.log('[e2e] 18 教程直达接口连接并自动展开快速接入向导通过');

  // 19. 输入框草稿保护（v0.7.4 M3）：打一半的字刷新后还能接着写
  const draftTyped = await cdp.eval(`(() => {
    const el = document.querySelector('textarea[aria-label="输入你的发言"]');
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, '草稿保护回归：这句话刷新后应该还在');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  assert(draftTyped, '找不到输入框，无法验证草稿保护');
  await sleep(700);
  await cdp.call('Page.reload');
  await waitForExpr(
    cdp,
    `const el = document.querySelector('textarea[aria-label="输入你的发言"]');
     return !!el && el.value.includes('草稿保护回归');`,
    'draft restored after reload'
  );
  console.log('[e2e] 19 输入框草稿刷新后仍能恢复通过');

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
