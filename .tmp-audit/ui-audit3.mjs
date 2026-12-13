#!/usr/bin/env node
/** 功能级走查 2：输入、下载、导入、同步码、移动端溢出 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = 'http://localhost:5173/';
const OUT = 'D:/textai/.tmp-audit/shots3';
const DL = 'D:/textai/.tmp-audit/downloads';
mkdirSync(OUT, { recursive: true });
mkdirSync(DL, { recursive: true });

const bin = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => existsSync(p));
const port = 9500 + Math.floor(Math.random() * 300);
const proc = spawn(bin, ['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/a3-${Date.now()}`,BASE], { stdio: 'ignore' });
async function waitJson(u, ms) { const e = Date.now() + ms; while (Date.now() < e) { try { const r = await fetch(u); if (r.ok) return r.json(); } catch {} await sleep(200); } return null; }
let target = null; const end = Date.now() + 25000;
while (Date.now() < end && !target) { const l = await waitJson(`http://127.0.0.1:${port}/json/list`, 3000); target = Array.isArray(l) ? l.find((x) => x.type === 'page' && x.webSocketDebuggerUrl) : null; if (!target) await sleep(300); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 1; const pend = new Map(); const errors = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(String(e.data));
  if (m.id) { const p = pend.get(m.id); if (p) { pend.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } }
  else if (m.method === 'Runtime.exceptionThrown') errors.push('EXC ' + (m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text));
  else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push('ERR ' + (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
const call = (method, params = {}) => new Promise((res, rej) => { const i = id++; pend.set(i, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await call('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; };
await call('Runtime.enable'); await call('Page.enable');
await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });
async function vp(w, h) { await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }); await sleep(300); }
async function shot(n) { const r = await call('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${n}.png`, Buffer.from(r.data, 'base64')); }
const overlayText = () => ev(`(() => { const r=document.querySelector('#overlay-root'); return r ? r.innerText : ''; })()`);
const pageText = () => ev('document.body.innerText');
const report = [];
async function step(name, fn) {
  errors.length = 0; let result;
  try { result = await fn(); } catch (e) { result = { error: e.message }; }
  report.push({ name, result, errors: errors.slice(0, 6) });
  console.log('###', name, JSON.stringify(result).slice(0, 600));
  if (errors.length) console.log('   !', errors.slice(0, 3).join(' || ').slice(0, 500));
}
// 用 CDP 真实输入：先聚焦元素，再 Input.insertText
async function typeInto(selector, text) {
  const ok = await ev(`(() => { const el=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.offsetParent!==null).pop(); if(!el) return false; el.focus(); el.click(); return true; })()`);
  if (!ok) return false;
  await call('Input.insertText', { text });
  await sleep(400);
  return true;
}
async function clickText(text, scope = null) {
  return ev(`(() => {
    const norm=(s)=>(s||'').replace(/\\s+/g,'').trim();
    const want=norm(${JSON.stringify(text)});
    const root=${JSON.stringify(scope)} ? [...document.querySelectorAll(${JSON.stringify(scope)})].filter(e=>e.offsetParent!==null).pop() : document;
    if(!root) return false;
    const els=[...root.querySelectorAll('button,[role="button"],a')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0);
    const el=els.find(e=>norm(e.textContent)===want)||els.find(e=>norm(e.getAttribute('aria-label')||'')===want)||els.find(e=>norm(e.textContent).includes(want))||els.find(e=>norm(e.getAttribute('aria-label')||'').includes(want));
    if(!el) return false; el.click(); return true;
  })()`);
}
async function esc() { await ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`); await sleep(350); }
async function closeAll() { for (let i = 0; i < 3; i++) { await ev(`(() => { const b=[...document.querySelectorAll('#overlay-root [aria-label^="关闭"]')].filter(e=>e.offsetParent!==null); if(b[0]) b[0].click(); })()`); await esc(); await sleep(250); } }
function dlFiles() { try { return readdirSync(DL); } catch { return []; } }

try {
  await vp(1440, 900);
  await ev('location.reload()'); await sleep(4500);

  await step('A 聊天检索（真实输入）', async () => {
    await clickText('搜索聊天记录'); await sleep(600);
    const typed = await typeInto('input[placeholder*="搜索当前存档"]', '磁暴');
    await sleep(900);
    await shot('A-find');
    const txt = await pageText();
    const m = txt.match(/第\s*\d+\s*\/\s*\d+\s*条[^\n]*/);
    const marks = await ev(`document.querySelectorAll('mark').length`);
    await esc();
    return { typed, summary: m?.[0] ?? null, marks };
  });

  await step('B 存档搜索（真实输入）', async () => {
    const typed = await typeInto('input[placeholder*="搜索存档名"]', '雾凇');
    await sleep(800);
    await shot('B-sessions');
    const rows = await ev(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null && /雾凇镇日常/.test(b.textContent||'')).length`);
    await typeInto('input[placeholder*="搜索存档名"]', '');
    return { typed, fogRows: rows };
  });

  await step('C 主题切换持久化', async () => {
    const before = await ev(`document.documentElement.className + '|' + (localStorage.getItem('starlore-theme')||'')`);
    await clickText('切换到浅色主题'); await sleep(700);
    const after = await ev(`document.documentElement.className + '|' + (localStorage.getItem('starlore-theme')||'')`);
    await shot('C-light');
    await clickText('切换到深色主题'); await sleep(500);
    return { before, after };
  });

  await step('D 导出 Markdown', async () => {
    const before = dlFiles().length;
    await ev(`(() => { const b=[...document.querySelectorAll('[aria-label]')].find(e=>(e.getAttribute('aria-label')||'').includes('导出当前剧情为 Markdown')); b?.click(); })()`);
    await sleep(2500);
    const after = dlFiles();
    const created = after.slice(before);
    let head = '';
    if (created.length) { const p = `${DL}/${created[0]}`; head = readFileSync(p, 'utf8').slice(0, 300); }
    await shot('D-export');
    return { created, head };
  });

  await step('E 生成同步码', async () => {
    await clickText('模型与全局设置'); await sleep(1200);
    await clickText('同步与关于'); await sleep(800);
    const ok = await clickText('生成同步码'); await sleep(3000);
    const t = await overlayText();
    await shot('E-sync');
    const modal = t.match(/(星语剧场同步码|同步码)[\s\S]{0,120}/)?.[0];
    return { ok, has: /同步码|ST1|扫码|短码/.test(t), excerpt: (modal ?? t).slice(0, 400) };
  });

  await step('F 导入非法同步码', async () => {
    const ok = await clickText('导入同步码'); await sleep(1200);
    await typeInto('#overlay-root input, #overlay-root textarea', 'INVALID-CODE-123');
    await sleep(300);
    const confirm = await clickText('解密导入', '#overlay-root');
    await sleep(1500);
    const t = await overlayText();
    await shot('F-sync-invalid');
    const msg = t.match(/(失败|错误|无效|格式|无法)[^\n]{0,80}/)?.[0] ?? null;
    await closeAll();
    return { ok, confirm, msg, tail: t.slice(-300) };
  });

  await step('G 世界书导入非法 JSON', async () => {
    const bad = 'D:/textai/.tmp-audit/bad-worldbook.json';
    writeFileSync(bad, '{ this is not json ]');
    await clickText('模型与全局设置'); await sleep(1000);
    await clickText('剧本与世界'); await sleep(300);
    await clickText('世界书'); await sleep(900);
    const doc = await call('DOM.getDocument', { depth: -1 });
    const nodes = await call('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: '#overlay-root input[type="file"]' });
    const nid = nodes?.nodeIds?.[0];
    let injected = false;
    if (nid) { await call('DOM.setFileInputFiles', { nodeId: nid, files: [bad] }); injected = true; }
    await sleep(2000);
    const t = await overlayText();
    await shot('G-wb-invalid');
    const toast = await ev(`(() => { const el=[...document.querySelectorAll('[role="status"],[role="alert"]')].filter(e=>e.offsetParent!==null); return el.map(e=>e.innerText).join(' | ').slice(0,300); })()`);
    await closeAll();
    return { injected, toast, hasError: /失败|错误|无法|解析/.test(t) };
  });

  await step('H 角色卡导入非法文件', async () => {
    const bad = 'D:/textai/.tmp-audit/bad-card.png';
    writeFileSync(bad, Buffer.from('not a png'));
    await clickText('模型与全局设置'); await sleep(1000);
    await clickText('角色与面具'); await sleep(300);
    await clickText('登场角色'); await sleep(800);
    const doc = await call('DOM.getDocument', { depth: -1 });
    const nodes = await call('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: '#overlay-root input[type="file"]' });
    const nid = nodes?.nodeIds?.[0];
    let injected = false;
    if (nid) { await call('DOM.setFileInputFiles', { nodeId: nid, files: [bad] }); injected = true; }
    await sleep(2000);
    const toast = await ev(`(() => { const el=[...document.querySelectorAll('[role="status"],[role="alert"]')].filter(e=>e.offsetParent!==null); return el.map(e=>e.innerText).join(' | ').slice(0,300); })()`);
    await shot('H-card-invalid');
    const t = await overlayText();
    await closeAll();
    return { injected, toast, tail: t.slice(-200) };
  });

  await step('I 新建第二个存档', async () => {
    const before = await ev(`[...document.querySelectorAll('button')].filter(b=>/·\\s*初遇/.test(b.textContent||'')).length`);
    const ok = await clickText('开启新剧情存档'); await sleep(1200);
    const t = await pageText();
    await shot('I-new-session');
    return { ok, before, hasPicker: /选择角色开始/.test(t) };
  });

  // 移动端逐面板横向溢出
  const tabs = [['角色与面具','登场角色'],['角色与面具','我的面具'],['剧本与世界','世界书'],['剧本与世界','剧情玩法'],['剧本与世界','剧情记忆'],['模型与引擎','接口与模型'],['模型与引擎','生图与语音'],['模型与引擎','预设编排'],['模型与引擎','界面与正文'],['模型与引擎','扩展面板'],['同步与关于',null]];
  const mobile = [];
  await vp(375, 740);
  await ev('location.reload()'); await sleep(4000);
  for (const [g, t] of tabs) {
    await clickText('模型与全局设置'); await sleep(900);
    await clickText(g, '#overlay-root'); await sleep(250);
    if (t) await clickText(t, '#overlay-root');
    await sleep(900);
    const m = await ev(`(() => { const r=document.querySelector('#overlay-root'); const d=[...r.querySelectorAll('div')].map(e=>e.scrollWidth-e.clientWidth); return { rootOverflow: document.documentElement.scrollWidth - innerWidth, maxInner: Math.max(0,...d), w: innerWidth }; })()`);
    const name = (t ?? g);
    mobile.push({ name, ...m, bad: m.rootOverflow > 1 });
    if (m.rootOverflow > 1) await shot('M-' + name);
    await closeAll(); await sleep(200);
  }
  report.push({ name: 'J 移动端设置面板溢出', result: mobile });

  writeFileSync('D:/textai/.tmp-audit/report3.json', JSON.stringify(report, null, 2));
} catch (e) { console.error('FAIL', e.message); }
finally { ws.close(); proc.kill(); console.log('done'); }