#!/usr/bin/env node
/** 星语剧场 UI 走查脚本：逐面板打开、截图、收集报错 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.env.AUDIT_URL ?? 'http://localhost:5173/';
const OUT = 'D:/textai/.tmp-audit/shots';
const TMPROOT = process.env.AUDIT_TMP ?? 'C:/Windows/Temp/starlore-audit';
mkdirSync(OUT, { recursive: true });

const candidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];
const browser = candidates.find((p) => existsSync(p));

const cdpPort = 9700 + Math.floor(Math.random() * 200);
const profile = `${TMPROOT}/profile-${Date.now()}`;
const proc = spawn(
  browser,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--window-size=1440,900',
    `--remote-debugging-port=${cdpPort}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profile}`,
    BASE,
  ],
  { stdio: 'ignore' }
);

async function waitJson(url, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(200);
  }
  return null;
}

let target = null;
const end = Date.now() + 25000;
while (Date.now() < end && !target) {
  const list = await waitJson(`http://127.0.0.1:${cdpPort}/json/list`, 4000);
  target = Array.isArray(list) ? list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : null;
  if (!target) await sleep(300);
}
if (!target) {
  console.error('no target');
  proc.kill();
  process.exit(1);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(String(ev.data));
  if (msg.id) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    errors.push('EXC ' + (msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text));
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
    const t = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    if (t) errors.push('ERR ' + t.slice(0, 300));
  }
});
await new Promise((res) => ws.addEventListener('open', res, { once: true }));
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evalJs = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
await call('Page.enable');
await call('Runtime.enable');
await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

async function waitFor(expr, label, ms = 12000) {
  const e = Date.now() + ms;
  while (Date.now() < e) {
    if (await evalJs(`(()=>{ ${expr} })()`)) return true;
    await sleep(150);
  }
  throw new Error('timeout: ' + label);
}
async function shot(name, full = false) {
  let params = { format: 'png' };
  if (full) {
    const m = await call('Page.getLayoutMetrics');
    const h = Math.min(4000, Math.ceil(m.cssContentSize?.height ?? 900));
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    const r = await call('Page.captureScreenshot', { format: 'png' });
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64'));
    return;
  }
  const r = await call('Page.captureScreenshot', params);
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64'));
}
const clickAttr = (sel, value) => evalJs(`(() => {
  const all = [...document.querySelectorAll('[${sel}]')].filter(e => e.offsetParent !== null && e.getBoundingClientRect().width>0);
  const el = all.find(e => e.getAttribute('${sel}') === ${JSON.stringify(value)}) || all.find(e => (e.getAttribute('${sel}')||'').includes(${JSON.stringify(value)}));
  if (!el) return false;
  el.click(); return true;
})()`);
const clickText = (text, root = 'button') => evalJs(`(() => {
  const els = [...document.querySelectorAll('${root}')].filter(e => e.offsetParent !== null && e.getBoundingClientRect().width > 0);
  const el = els.find(e => (e.textContent||'').trim() === ${JSON.stringify(text)}) || els.find(e => (e.textContent||'').includes(${JSON.stringify(text)}));
  if (!el) return false;
  el.click(); return true;
})()`);
const bodyText = () => evalJs(`document.body.innerText`);
const metrics = () => evalJs(`({ w: window.innerWidth, sw: document.documentElement.scrollWidth, body: document.body.scrollWidth, h: document.documentElement.scrollHeight })`);
const closeOverlay = () => evalJs(`(() => {
  const el = [...document.querySelectorAll('[aria-label="关闭设置"],[aria-label="关闭"],button[aria-label*="关闭"]')].find(e=>e.offsetParent!==null);
  if (el) { el.click(); return true; } 
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  return false;
})()`);

const report = [];
function note(step, extra = {}) {
  report.push({ step, ...extra });
}

try {
  await waitFor(`return document.querySelector('#root')?.children.length > 0 && document.body.innerText.includes('艾琳')`, 'mount');
  await sleep(1200);
  await shot('00-home');
  const homeM = await metrics();
  note('home', { text: (await bodyText()).slice(0, 120), ...homeM });

  // 打开设置
  const opened = await clickAttr('aria-label', '模型与全局设置');
  if (!opened) await evalJs(`[...document.querySelectorAll('button')].find(b=>b.querySelector('svg') && b.getAttribute('aria-label')?.includes('设置'))?.click()`);
  await waitFor(`return [...document.querySelectorAll('[role="dialog"]')].length > 0 && document.body.innerText.includes('设定工坊与配置')`, 'settings open');

  const tabs = [
    ['角色与面具', '登场角色'],
    ['角色与面具', '我的面具'],
    ['剧本与世界', '世界书'],
    ['剧本与世界', '剧情玩法'],
    ['剧本与世界', '剧情记忆'],
    ['模型与引擎', '接口与模型'],
    ['模型与引擎', '生图与语音'],
    ['模型与引擎', '预设编排'],
    ['模型与引擎', '界面与正文'],
    ['模型与引擎', '扩展面板'],
    ['同步与关于', null],
  ];
  let i = 0;
  for (const [group, tab] of tabs) {
    errors.length = 0;
    await clickText(group, 'button');
    await sleep(250);
    const ok = tab ? await clickText(tab, 'button') : true;
    await sleep(1100);
    const m = await metrics();
    const txt = await bodyText();
    const hasErrorBoundary = /出错了|组件渲染失败|Something went wrong/.test(txt);
    const name = 'settings-' + i + '-' + (tab ?? group).replace(/[^一-龥]/g, '');
    await shot(name);
    note('settings:' + (tab ?? group), { clicked: ok, ...m, overflowX: m.sw > m.w + 1, err: errors.slice(0, 4), textLen: txt.length, boundary: hasErrorBoundary, text: txt.slice(0, 400) });
    i++;
  }
  await closeOverlay();
  await sleep(400);

  // 主要入口
  const entries = [
    ['世界观 / 世界书', 'worldbook'],
    ['我的身份面具', 'personas'],
    ['剧情玩法（点击设定大致剧情与规则）', 'plot'],
    ['剧情树与时间线（Story Graph）', 'storygraph'],
    ['视觉小说舞台', 'vnstage'],
    ['沉浸阅读视图', 'immersive'],
    ['关系图谱', 'relations'],
    ['AI 管家 / 内置手册', 'agent'],
  ];
  for (const [label, key] of entries) {
    errors.length = 0;
    const ok = await clickAttr('aria-label', label);
    await sleep(1000);
    const txt = await bodyText();
    const m = await metrics();
    await shot('entry-' + key);
    note('entry:' + key, { clicked: ok, ...m, overflowX: m.sw > m.w + 1, err: errors.slice(0, 4), text: txt.slice(0, 200) });
    await closeOverlay();
    await sleep(500);
    // maybe closed by ESC only
    await evalJs(`document.querySelector('[aria-label="关闭设置"]')?.click()`);
    await sleep(300);
  }

  writeFileSync('D:/textai/.tmp-audit/report.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 1));
} catch (e) {
  console.error('AUDIT FAIL:', e.message);
  console.log(JSON.stringify(report, null, 1));
  try { await shot('zz-fail'); } catch {}
} finally {
  ws.close();
  proc.kill();
}