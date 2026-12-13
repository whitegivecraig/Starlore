import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9250+Math.floor(Math.random()*80);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p12-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();const errs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')errs.push((m.params?.exceptionDetails?.exception?.description||'').slice(0,200));else if(m.method==='Runtime.consoleAPICalled'&&m.params?.type==='error')errs.push((m.params.args||[]).map(a=>a.value??a.description??'').join(' ').slice(0,200));});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
const shot=async n=>{const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync(`D:/textai/.tmp-audit/shots3/${n}.png`,Buffer.from(r.data,'base64'));};
const click=async(text,scope='document')=>ev(`(()=>{const n=s=>(s||'').replace(/\s+/g,'');const w=n(${JSON.stringify(text)});const root=${scope==='overlay'?`document.querySelector('#overlay-root')`:'document'};if(!root)return 'no-root';const els=[...root.querySelectorAll('button,[role="menuitem"]')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0);const el=els.find(e=>n(e.textContent)===w)||els.find(e=>n(e.getAttribute('aria-label')||'')===w)||els.find(e=>n(e.getAttribute('aria-label')||'').includes(w))||els.find(e=>n(e.textContent).includes(w));if(!el)return false;el.click();return true;})()`);
const txt=()=>ev('document.body.innerText');
await call('Runtime.enable');await call('Page.enable');await sleep(3500);

// 更多操作菜单：检查连接/私密
await click('更多操作');await sleep(400);
await shot('U0-more');
console.log('more items:', await ev(`[...document.querySelectorAll('[role="menuitem"]')].map(e=>(e.textContent||'').trim().slice(0,20))`));
await ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);await sleep(300);

// 私密发言
console.log('private toggle', await click('私密'));
await sleep(600);
const afterPrivate=(await txt()).slice(-260).replace(/\n+/g,' | ');
await shot('U1-private');
console.log('private state:',afterPrivate);
await click('私密');await sleep(300);

// 删除消息 + 撤销
const before=(await txt()).length;
const del=await ev(`(()=>{const b=[...document.querySelectorAll('[aria-label="删除"]')].filter(e=>e.offsetParent!==null);if(!b.length)return 'no-btn';b[0].click();return 'ok';})()`);
await sleep(700);
const toast=await ev(`(()=>{const t=[...document.querySelectorAll('[role="status"]')].map(e=>e.innerText).join('|');return t;})()`);
await shot('U2-deleted');
const undo=await click('撤销');await sleep(700);
const after=(await txt()).length;
console.log('delete:',del,'toast:',toast.slice(0,60),'undo:',undo,'len before/after:',before,after);

// 编辑消息
await ev(`(()=>{const b=[...document.querySelectorAll('[aria-label="编辑消息"]')].filter(e=>e.offsetParent!==null);b[0]?.click();})()`);
await sleep(800);
await shot('U3-edit');
const ta=await ev(`(()=>{const t=[...document.querySelectorAll('textarea')].filter(e=>e.offsetParent!==null);return t.map(x=>x.value.slice(0,30));})()`);
console.log('edit textareas:',ta);
console.log('errs',errs.slice(0,4));
ws.close();proc.kill();
