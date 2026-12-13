#!/usr/bin/env node
/** 星语剧场交互走查：逐功能点操作并记录结果/报错/截图 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = 'http://localhost:5173/';
const OUT = 'D:/textai/.tmp-audit/shots2';
mkdirSync(OUT, { recursive: true });
const bin = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => existsSync(p));
const port = 9300 + Math.floor(Math.random() * 300);
const profile = `C:/Windows/Temp/starlore-audit/a2-${Date.now()}`;
const proc = spawn(
  bin,
  ['--headless=new', '--no-sandbox', '--disable-gpu', '--window-size=1440,900', `--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--user-data-dir=${profile}`, BASE],
  { stdio: 'ignore' }
);
async function waitJson(u, ms) {
  const e = Date.now() + ms;
  while (Date.now() < e) {
    try { const r = await fetch(u); if (r.ok) return r.json(); } catch {}
    await sleep(200);
  }
  return null;
}
let target = null;
const end = Date.now() + 25000;
while (Date.now() < end && !target) {
  const l = await waitJson(`http://127.0.0.1:${port}/json/list`, 3000);
  target = Array.isArray(l) ? l.find((x) => x.type === 'page' && x.webSocketDebuggerUrl) : null;
  if (!target) await sleep(300);
}
if (!target) { console.error('no target'); proc.kill(); process.exit(1); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 1; const pend = new Map(); const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(String(ev.data));
  if (m.id) { const p = pend.get(m.id); if (p) { pend.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } }
  else if (m.method === 'Runtime.exceptionThrown') errors.push('EXC ' + (m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text));
  else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push('ERR ' + (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400));
  else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'warning') errors.push('WARN ' + (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const call = (method, params = {}) => new Promise((res, rej) => { const i = id++; pend.set(i, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => {
  const r = await call('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
await call('Runtime.enable'); await call('Page.enable');
async function setViewport(w, h) { await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }); await sleep(350); }
async function shot(name) { const r = await call('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, 'base64')); }
async function clickText(text, opts = {}) {
  return ev(`(() => {
    const only = ${JSON.stringify(opts.scope ?? null)};
    const root = only ? [...document.querySelectorAll(only)].filter(e=>e.offsetParent!==null).pop() || document : document;
    const els = [...root.querySelectorAll('button,[role="button"],a')].filter(e => e.offsetParent !== null && e.getBoundingClientRect().width > 0);
    const norm = (s) => (s||'').replace(/\\s+/g,'').trim();
    const want = norm(${JSON.stringify(text)});
    const el = els.find(e => norm(e.textContent) === want) || els.find(e => norm(e.getAttribute('aria-label')||'') === want) || els.find(e => norm(e.textContent).includes(want)) || els.find(e => norm(e.getAttribute('aria-label')||'').includes(want));
    if (!el) return false; el.click(); return (el.textContent||el.getAttribute('aria-label')||'').trim().slice(0,40);
  })()`);
}
const dialogText = () => ev(`(() => { const ds=[...document.querySelectorAll('[role="dialog"],dialog,[data-audit-panel]')].filter(d=>d.offsetParent!==null); return ds.map(d=>d.innerText).join('\\n---\\n'); })()`);
const bodyText = () => ev(`document.body.innerText`);
const metrics = () => ev(`({w: innerWidth, sw: document.documentElement.scrollWidth})`);
const report = [];
async function step(name, fn) {
  errors.length = 0;
  let res;
  try { res = await fn(); } catch (e) { res = { error: e.message }; }
  const m = await metrics();
  report.push({ name, result: res, overflowX: m.sw > m.w + 1, errors: errors.slice(0, 5) });
  console.log('### ' + name, JSON.stringify(res).slice(0, 500), errors.length ? 'errors=' + errors.slice(0, 3).join(' | ').slice(0, 300) : '');
}
async function escape() { await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`); await sleep(350); }
async function closeDialog() {
  await ev(`(() => { const b=[...document.querySelectorAll('[aria-label="关闭设置"],[aria-label="关闭"],[aria-label^="关闭"]')].filter(e=>e.offsetParent!==null); if(b[0]) b[0].click(); })()`);
  await escape();
  await sleep(350);
}

try {
  await setViewport(1440, 900);
  await ev(`location.reload()`);
  await sleep(4000);
  await shot('00-home');

  await step('搜索聊天记录', async () => {
    const ok = await clickText('搜索聊天记录');
    await sleep(600);
    const input = await ev(`(() => { const i=[...document.querySelectorAll('input')].filter(e=>e.offsetParent!==null); return i.map(x=>({ph:x.placeholder,w:Math.round(x.getBoundingClientRect().width)})); })()`);
    await ev(`(() => { const i=[...document.querySelectorAll('input')].find(e=>e.offsetParent!==null && /搜索/.test(e.placeholder||'')); if(i){i.focus(); i.value='磁暴'; i.dispatchEvent(new Event('input',{bubbles:true}));} })()`);
    await sleep(900);
    await shot('10-find');
    const t = (await bodyText()).slice(0, 600);
    await escape();
    return { ok, input, hasHit: /磁暴/.test(t), snippet: t.slice(0, 200) };
  });

  await step('上下文透视', async () => {
    const ok = await clickText('透视');
    await sleep(1500);
    const t = await dialogText();
    await shot('11-inspector');
    await closeDialog();
    return { ok, textLen: t.length, head: t.slice(0, 400) };
  });

  await step('本场档案', async () => {
    const ok = await clickText('本场档案');
    await sleep(1200);
    const t = await bodyText();
    await shot('12-archive');
    const has = /好感|档案/.test(t);
    await ev(`document.querySelector('[aria-label="收起本场档案"]')?.click()`);
    await sleep(400);
    return { ok, has };
  });

  await step('舞台（VN）', async () => {
    const ok = await clickText('舞台');
    await sleep(1500);
    await shot('13-stage');
    const t = await bodyText();
    const back = await clickText('回到对话');
    await sleep(600);
    return { ok, back, stageText: t.slice(0, 160) };
  });

  await step('剧情树/关系图谱', async () => {
    await clickText('更多操作');
    await sleep(400);
    const ok = await clickText('剧情树与时间线');
    await sleep(1500);
    await shot('14-storygraph');
    const t1 = await dialogText();
    const rel = await clickText('关系');
    await sleep(1200);
    await shot('15-relations');
    const t2 = await dialogText();
    await closeDialog();
    return { ok, rel, tabs: t1.slice(0, 200), relText: t2.slice(0, 300) };
  });

  await step('联机同房', async () => {
    await clickText('更多操作');
    await sleep(400);
    const ok = await clickText('联机同房跑团');
    await sleep(1500);
    const t = await dialogText();
    await shot('16-room');
    await closeDialog();
    return { ok, head: t.slice(0, 500) };
  });

  await step('挂机剧场', async () => {
    await clickText('更多操作');
    await sleep(400);
    const ok = await clickText('AI 自主演戏');
    await sleep(1500);
    const t = await bodyText();
    await shot('17-theater');
    await escape();
    return { ok, has: /导演|自主演戏/.test(t), tail: t.slice(-300) };
  });

  await step('AI 管家工作台', async () => {
    const ok = await clickText('AI 管家 / 内置手册');
    await sleep(2000);
    const t = await dialogText();
    await shot('18-agent');
    const packTab = await clickText('模组体检');
    await sleep(1200);
    await shot('19-agent-pack');
    const t2 = await dialogText();
    await closeDialog();
    return { ok, head: t.slice(0, 300), packTab, packHead: t2.slice(0, 300) };
  });

  await step('世界书编辑器', async () => {
    await clickText('世界观 / 世界书');
    await sleep(1500);
    const ok = await clickText('微光星港 2140');
    await sleep(1500);
    const t = await dialogText();
    await shot('20-worldbook-editor');
    await closeDialog();
    return { ok, head: t.slice(0, 400) };
  });

  await step('角色编辑器', async () => {
    await clickText('艾琳');
    await sleep(1200);
    await clickText('编辑');
    await sleep(1200);
    const t = await dialogText();
    await shot('21-character-editor');
    await closeDialog();
    return { head: t.slice(0, 400) };
  });

  await step('同步码生成', async () => {
    await clickText('模型与全局设置');
    await sleep(1200);
    await clickText('同步与关于');
    await sleep(800);
    const ok = await clickText('生成同步码');
    await sleep(2500);
    const t = await dialogText();
    await shot('22-sync-code');
    await closeDialog();
    return { ok, hasCode: /[A-Z0-9]{4,}-/.test(t) || t.length > 0, tail: t.slice(-600) };
  });

  writeFileSync('D:/textai/.tmp-audit/report2.json', JSON.stringify(report, null, 2));
} catch (e) {
  console.error('FAIL', e.message);
} finally {
  ws.close(); proc.kill();
  console.log('done');
}