import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9000+Math.floor(Math.random()*80);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p8-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();const errs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')errs.push(m.params?.exceptionDetails?.exception?.description);else if(m.method==='Runtime.consoleAPICalled'&&m.params?.type==='error')errs.push((m.params.args||[]).map(a=>a.value??a.description??'').join(' ').slice(0,200));});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
const shot=async n=>{const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync(`D:/textai/.tmp-audit/shots3/${n}.png`,Buffer.from(r.data,'base64'));};
const click=async(text)=>ev(`(()=>{const n=s=>(s||'').replace(/\s+/g,'');const w=n(${JSON.stringify(text)});const els=[...document.querySelectorAll('#overlay-root button')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0);const el=els.find(e=>n(e.textContent)===w)||els.find(e=>n(e.textContent).includes(w));if(!el)return false;el.click();return true;})()`);
const clickDoc=async(text)=>ev(`(()=>{const n=s=>(s||'').replace(/\s+/g,'');const w=n(${JSON.stringify(text)});const els=[...document.querySelectorAll('button')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0);const el=els.find(e=>n(e.textContent)===w)||els.find(e=>n(e.getAttribute('aria-label')||'')===w)||els.find(e=>n(e.textContent).includes(w));if(!el)return false;el.click();return true;})()`);
async function typeInto(selector,text){const ok=await ev(`(()=>{const el=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.offsetParent!==null).pop();if(!el)return false;el.focus();el.click();return true;})()`);if(!ok)return false;await call('Input.insertText',{text});await sleep(250);return true;}
async function closeS(){await ev(`(()=>{const b=[...document.querySelectorAll('#overlay-root [aria-label^="关闭"]')].filter(e=>e.offsetParent!==null);if(b[0])b[0].click();})()`);await ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);await sleep(500);}
await call('Runtime.enable');await call('Page.enable');await sleep(3500);

// 1. 显示清洗规则
await clickDoc('模型与全局设置');await sleep(1200);
await click('模型与引擎');await sleep(300);await click('界面与正文');await sleep(900);
console.log('add rule',await click('添加规则'));await sleep(800);
console.log('type find',await typeInto('textarea[placeholder="要替换掉的原文"]','琥珀星云'));
console.log('type repl',await typeInto('textarea[placeholder="替换后的文字"]','琥珀星云（特调）'));
console.log('enable',await ev(`(()=>{const cb=[...document.querySelectorAll('#overlay-root input[type=checkbox]')].filter(e=>e.offsetParent!==null);const c=cb[cb.length-1];if(!c)return false;if(!c.checked){c.click();}return c.checked;})()`));
await shot('Q1-textrule');
await closeS();
await sleep(800);
const shown=await ev(`document.body.innerText.includes('琥珀星云（特调）')`);
const stored=await ev(`document.body.innerText.includes('这杯‘琥珀星云’算我请你的')`);
await shot('Q2-after-rule');
console.log('display replaced:',shown,'| original kept:',stored);

// 2. 切换面具
await clickDoc('我的身份面具');await sleep(1200);
await click('角色与面具');await sleep(300);await click('我的面具');await sleep(900);
const sw=await ev(`(()=>{const cards=[...document.querySelectorAll('#overlay-root div')].filter(d=>/阿澈/.test(d.textContent||'')&&d.querySelector('button'));const c=cards.sort((a,b)=>a.textContent.length-b.textContent.length)[0];if(!c)return 'no-card';const b=[...c.querySelectorAll('button')].find(x=>(x.textContent||'').includes('切换')||(x.textContent||'').includes('使用'));if(!b)return 'no-btn';b.click();return 'ok';})()`);
await sleep(900);
await shot('Q3-persona');
await closeS();
const top=await ev(`[...document.querySelectorAll('header')].map(h=>h.innerText).join(' / ').slice(0,200)`);
console.log('switch persona:',sw,'| topbar:',top.replace(/\n/g,' | ').slice(0,160));
await ev('location.reload()');await sleep(4000);
const top2=await ev(`[...document.querySelectorAll('header')].map(h=>h.innerText).join(' / ').slice(0,200)`);
console.log('after reload:',top2.replace(/\n/g,' | ').slice(0,160));
console.log('errs',errs.slice(0,4));
ws.close();proc.kill();
