#!/usr/bin/env node
/**
 * 200 轮真实对话狗食（dogfood）脚本
 *
 * 目的：用**真模型**（LM Studio，OpenAI 兼容接口）在**真界面**里连续聊 200 轮，
 * 观察长剧情下的真实表现：每轮延迟、首字等待、页面报错、堆内存、DOM 节点数、
 * 持久化体积、中途重开页面后能否完整恢复。
 *
 * 与 `scripts/e2e-browser.mjs` 同源（零外部依赖，纯 Chrome CDP），但断言更松：
 * 这里不是回归测试，而是「压着用一遍、把数字和异常记下来」。
 *
 * 用法（先启动 LM Studio 并加载模型）：
 *   npm run build
 *   node scripts/dogfood-200.mjs --turns 200 --model qwen4b --base http://127.0.0.1:1234/v1
 *
 * 可选参数：
 *   --turns N        对话轮数（默认 200）
 *   --model ID       模型标识（默认 qwen4b）
 *   --base URL       接口 Base URL（默认 http://127.0.0.1:1234/v1）
 *   --reload-every N 每隔 N 轮刷新页面（默认 50，模拟长跑中途关掉再打开）
 *   --out FILE       结果 JSON 输出路径（默认 docs/qa/dogfood-<turns>-<ts>.json）
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import { existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = process.cwd();

function arg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx > 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const TURNS = Number(arg('turns', '200'));
const MODEL = arg('model', 'qwen4b');
const BASE_URL = arg('base', 'http://127.0.0.1:1234/v1');
const RELOAD_EVERY = Number(arg('reload-every', '50'));

if (!existsSync(path.join(ROOT, 'dist', 'index.html'))) {
  console.error('[dogfood] dist/index.html 不存在，请先 npm run build');
  process.exit(1);
}

function findBrowser() {
  const envPath = process.env.E2E_BROWSER?.trim();
  if (envPath && existsSync(envPath)) return envPath;
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* not ready */
    }
    await sleep(150);
  }
  return false;
}

async function waitForJson(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      /* not ready */
    }
    await sleep(200);
  }
  return null;
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.pageErrors = [];
    this.requestUrls = [];
    this.netLog = new Map();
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
      } else if (msg.method === 'Network.requestWillBeSent') {
        const url = msg.params?.request?.url || '';
        if (/chat\/completions/.test(url)) {
          this.requestUrls.push(url);
          let brief = '';
          try {
            const j = JSON.parse(msg.params.request.postData || '{}');
            brief = `msgs=${(j.messages || []).length} stream=${j.stream} max=${j.max_tokens} chars=${(j.messages || []).reduce((n, m) => n + String(m.content || '').length, 0)}`;
          } catch {
            brief = 'body?';
          }
          this.netLog.set(msg.params.requestId, {
            url,
            body: msg.params.request.postData || '',
            brief,
            post: typeof msg.params.request.postData === 'string' ? msg.params.request.postData.length : 0,
            at: msg.params.timestamp,
          });
        }
      } else if (msg.method === 'Network.responseReceived') {
        const rec = this.netLog.get(msg.params.requestId);
        if (rec) rec.ttfbMs = Math.round((msg.params.timestamp - rec.at) * 1000);
      } else if (msg.method === 'Network.loadingFinished') {
        const rec = this.netLog.get(msg.params.requestId);
        if (rec) rec.totalMs = Math.round((msg.params.timestamp - rec.at) * 1000);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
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
      }, 60_000);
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
      /* ignore */
    }
  }
}

/** 200 轮里轮换使用的玩家发言：对话 / 动作 / @点名 / 追问设定，尽量覆盖不同触发路径 */
const PLAYER_LINES = [
  '我推开酒馆的木门，抖落肩上的雨水。',
  '“今晚有什么新鲜事吗？”我把铜币放在吧台上。',
  '我盯着壁炉边的陌生人看了很久，没有说话。',
  '外面的雨越下越大了，屋檐下有人在低声争论。',
  '我低声问老板：“最近是不是有人失踪了？”',
  '我抽出一张泛黄的纸，摊在桌上。',
  '我沿着码头慢慢走，留意脚下的水痕。',
  '“你为什么要帮我？”我盯着对方的眼睛。',
  '我在角落坐下，把兜帽压低。',
  '我握住剑柄，往声音传来的方向靠近。',
  '我翻看那本旧账簿，把可疑的条目记下来。',
  '“告诉我实话，我付得起代价。”',
  '我把湿透的外套挂在椅背上，点了杯热的。',
  '我敲了敲后门，等了三下才停下。',
  '我把灯芯调亮，观察墙上的刻痕。',
  '“如果我现在就走，你会拦我吗？”',
  '我在雨中站了一会儿，直到全身湿透。',
  '我把那枚旧戒指放在桌上的灯下。',
  '我听见甲板上传来脚步声，立刻屏住呼吸。',
  '我朝人群里那个戴兜帽的身影喊了一声。',
];

async function main() {
  const browserBin = findBrowser();
  if (!browserBin) {
    console.error('[dogfood] 未找到 Chrome / Edge');
    process.exit(1);
  }
  const previewPort = await getFreePort();
  const cdpPort = await getFreePort();
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'starlore-dogfood-'));

  const previewProc = spawn(
    process.execPath,
    [
      path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
      'preview',
      '--host',
      '127.0.0.1',
      '--port',
      String(previewPort),
      '--strictPort',
    ],
    { cwd: ROOT, stdio: 'pipe' }
  );

  let browserProc = null;
  let cdp = null;
  const baseUrl = `http://127.0.0.1:${previewPort}/`;
  const turnLog = [];
  const checkpoints = [];
  const startedAt = Date.now();

  try {
    if (!(await waitForHttp(baseUrl))) throw new Error('vite preview 启动失败');
    browserProc = spawn(
      browserBin,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--window-size=1440,900',
        `--remote-debugging-port=${cdpPort}`,
        '--remote-allow-origins=*',
        `--user-data-dir=${tmpDir}`,
        baseUrl,
      ],
      { stdio: 'ignore' }
    );

    let pageTarget = null;
    const targetDeadline = Date.now() + 25_000;
    while (Date.now() < targetDeadline && !pageTarget) {
      const targets = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`, 5_000);
      pageTarget = Array.isArray(targets)
        ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        : null;
      if (!pageTarget) await sleep(300);
    }
    if (!pageTarget) throw new Error('CDP page target 未找到');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.call('Page.enable');
    await cdp.call('Runtime.enable');
    await cdp.call('Network.enable');

    const waitFor = async (label, fnBody, timeoutMs = 30_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await cdp.eval(`(() => { ${fnBody} })()`)) return true;
        await sleep(200);
      }
      throw new Error(`等待超时：${label}`);
    };

    /**
     * 关掉新手教程、写入真模型配置、关掉朗读与生图，避免无关噪声。
     *
     * 坑点：直接在当前页面写 localStorage 会被两件事覆盖——
     * ① 应用 600ms 防抖的自动落盘；② 触发 reload 时 pagehide 的「立刻落盘」。
     * 所以改用 Page.addScriptToEvaluateOnNewDocument：脚本在**新文档的 App 启动前**执行，
     * 改完再让应用自己 hydrate，配置才是真正生效的那一份。
     */
    const configure = async () => {
      await waitFor('应用挂载', 'return !!document.querySelector("textarea");');
      await waitFor(
        '本地快照落盘',
        `return !!localStorage.getItem('starlore_rp_state_v1');`,
        30_000
      );
      const injection = `(() => {
        localStorage.setItem('starlore-onboarding-v1', 'done');
        const raw = localStorage.getItem('starlore_rp_state_v1');
        if (!raw) return;
        let s;
        try { s = JSON.parse(raw); } catch { return; }
        s.apiConfig = Object.assign({}, s.apiConfig, ${JSON.stringify({
          baseUrl: BASE_URL,
          apiKey: '',
          model: MODEL,
          temperature: 0.8,
          maxTokens: 320,
          contextWindow: 20,
          disableThinking: true,
          autoSummary: true,
          autoSummaryMessages: 30,
          autoCast: true,
          antiRepeat: 'mild',
        })});
        if (s.mediaConfig && s.mediaConfig.voice) s.mediaConfig.voice.autoRead = false;
        localStorage.setItem('starlore_rp_state_v1', JSON.stringify(s));
        localStorage.setItem('starlore_rp_state_ts_v1', String(Date.now()));
      })()`;
      await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: injection });
      await cdp.call('Page.reload', { ignoreCache: false });
      await waitFor('重载后挂载', 'return !!document.querySelector("textarea");', 40_000);
      await sleep(600);
      const cfg = await cdp.eval(`(() => {
        const raw = localStorage.getItem('starlore_rp_state_v1');
        const s = raw ? JSON.parse(raw) : {};
        return { baseUrl: s.apiConfig?.baseUrl, model: s.apiConfig?.model };
      })()`);
      console.log('[dogfood] 生效配置：', JSON.stringify(cfg));
      if (cfg?.baseUrl !== BASE_URL) {
        throw new Error(`配置没生效：期望 ${BASE_URL}，实际 ${cfg?.baseUrl}`);
      }
      // 教程若仍弹出，直接跳过
      await cdp.eval(`(() => {
        const btns = [...document.querySelectorAll('button')];
        const skip = btns.find((b) => /跳过|稍后|开始吧/.test(b.textContent || ''));
        if (skip) skip.click();
        return true;
      })()`);
    };

    /** 读取存档快照：消息数、摘要数、字符总量 */
    const readState = () =>
      cdp.eval(`(() => {
        const raw = localStorage.getItem('starlore_rp_state_v1');
        if (!raw) return null;
        const s = JSON.parse(raw);
        const sess = (s.sessions || []).find((x) => x.id === s.activeSessionId) || s.sessions?.[0];
        const msgs = sess?.messages || [];
        return {
          messages: msgs.length,
          userMessages: msgs.filter((m) => m.role === 'user').length,
          chars: msgs.reduce((n, m) => n + (m.content || '').length, 0),
          summaries: (s.summaries || []).length,
          bytes: raw.length,
          characters: (s.characters || []).length,
          worldbooks: (s.worldbooks || []).length,
        };
      })()`);

    const metrics = async () => {
      const m = await cdp.call('Performance.getMetrics').catch(() => null);
      const pick = (name) => m?.metrics?.find((x) => x.name === name)?.value ?? null;
      const dom = await cdp.eval(`(() => {
        return { nodes: document.getElementsByTagName('*').length };
      })()`);
      return {
        jsHeapMB: pick('JSHeapUsedSize') ? Math.round(pick('JSHeapUsedSize') / 1048576) : null,
        documents: pick('Documents'),
        domNodes: dom?.nodes ?? null,
      };
    };

    const sendTurn = async (text) => {
      const t0 = Date.now();
      const before = await readState();
      const ok = await cdp.eval(`(() => {
        const ta = document.querySelector('textarea');
        if (!ta) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, ${JSON.stringify(text)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        const btn = document.querySelector('[aria-label="发送"]');
        if (btn) { btn.click(); return true; }
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return true;
      })()`);
      if (!ok) throw new Error('输入框不可用');
      const typedAt = Date.now();

      // 完成判定：消息数增加，且「停止生成」按钮连续两次消失（避免流式刚结束又被后台调用拉回）
      const deadline = Date.now() + 240_000;
      let state = before;
      let quietChecks = 0;
      while (Date.now() < deadline) {
        const streaming = await cdp.eval(
          `(() => !!document.querySelector('[aria-label="停止生成"]'))()`
        );
        state = await readState();
        const grew = before ? (state?.messages ?? 0) >= before.messages + 2 : true;
        if (!streaming) quietChecks += 1;
        else quietChecks = 0;
        if (grew && quietChecks >= 2) break;
        await sleep(400);
      }
      const finishedAt = Date.now();
      return {
        typedMs: typedAt - t0,
        totalMs: finishedAt - t0,
        messagesAfter: state?.messages ?? null,
        chars: state?.chars ?? null,
      };
    };

    await configure();
    const initial = await readState();
    console.log(
      `[dogfood] 起始：${initial?.messages ?? 0} 条消息 / ${initial?.bytes ?? 0} bytes；模型 ${MODEL}`
    );
    checkpoints.push({ turn: 0, ...(await metrics()), state: initial });

    for (let i = 1; i <= TURNS; i += 1) {
      const line = PLAYER_LINES[(i - 1) % PLAYER_LINES.length];
      const text = i % 17 === 0 ? `${line}\n（第 ${i} 轮：我想确认你还记得前面发生的事。）` : line;
      const res = await sendTurn(text);
      turnLog.push({ turn: i, ...res });
      if (i % 10 === 0 || i === 1) {
        const st = await readState();
        console.log(
          `[dogfood] ${i}/${TURNS} 轮：本轮 ${(res.totalMs / 1000).toFixed(1)}s｜消息 ${st?.messages}｜字符 ${st?.chars}｜摘要 ${st?.summaries}｜存档 ${(st?.bytes / 1024).toFixed(0)}KB`
        );
      }
      if (i % 25 === 0) checkpoints.push({ turn: i, ...(await metrics()), state: await readState() });
      if (RELOAD_EVERY > 0 && i % RELOAD_EVERY === 0 && i !== TURNS) {
        const beforeReload = await readState();
        await cdp.call('Page.reload', { ignoreCache: false });
        await waitFor('重载后挂载', 'return !!document.querySelector("textarea");', 40_000);
        await sleep(1500);
        const afterReload = await readState();
        console.log(
          `[dogfood] 第 ${i} 轮后重开页面：重载前 ${beforeReload?.messages} 条 → 重载后 ${afterReload?.messages} 条`
        );
        checkpoints.push({
          turn: i,
          kind: 'reload',
          before: beforeReload,
          after: afterReload,
          ...(await metrics()),
        });
      }
    }

    // 收尾：重载一次，确认 200 轮全部落盘
    const finalBefore = await readState();
    await cdp.call('Page.reload', { ignoreCache: false });
    await waitFor('收尾重载', 'return !!document.querySelector("textarea");', 40_000);
    await sleep(2000);
    const finalState = await readState();

    const latencies = turnLog.map((t) => t.totalMs).sort((a, b) => a - b);
    const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))];
    const report = {
      startedAt: new Date(startedAt).toISOString(),
      model: MODEL,
      baseUrl: BASE_URL,
      turns: TURNS,
      reloadEvery: RELOAD_EVERY,
      requests: [...cdp.netLog.values()].sort((a, b) => (b.totalMs ?? 0) - (a.totalMs ?? 0)).slice(0, 40),
      pageErrors: cdp.pageErrors,
      consoleErrors: cdp.consoleErrors.slice(0, 40),
      latencyMs: {
        p50: pct(0.5),
        p90: pct(0.9),
        max: latencies[latencies.length - 1],
        avg: Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length),
      },
      finalState,
      finalBeforeReload: finalBefore,
      checkpoints,
      turnsLog: turnLog,
    };

    const outPath = path.resolve(
      ROOT,
      arg('out', `docs/qa/dogfood-${TURNS}-${new Date().toISOString().slice(0, 10)}.json`)
    );
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');

    console.log('\n===== 200 轮狗食结果 =====');
    console.log(`模型：${MODEL}（${BASE_URL}）`);
    console.log(`轮数：${TURNS}，总耗时 ${((Date.now() - startedAt) / 60000).toFixed(1)} 分钟`);
    console.log(
      `单轮延迟：p50 ${(report.latencyMs.p50 / 1000).toFixed(1)}s / p90 ${(report.latencyMs.p90 / 1000).toFixed(1)}s / max ${(report.latencyMs.max / 1000).toFixed(1)}s`
    );
    console.log(
      `最终存档：${finalState?.messages} 条消息 / ${finalState?.userMessages} 次玩家发言 / ${finalState?.summaries} 条摘要 / ${(finalState?.bytes / 1024).toFixed(0)} KB`
    );
    console.log(`页面报错：${cdp.pageErrors.length} 次；console.error：${cdp.consoleErrors.length} 次`);
    console.log(`报告：${outPath}`);
  } finally {
    cdp?.close();
    browserProc?.kill('SIGKILL');
    previewProc.kill('SIGKILL');
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error('[dogfood] 失败：', err);
  process.exit(1);
});