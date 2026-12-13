import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const BASE='http://localhost:5173/';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9400+Math.floor(Math.random()*100);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p3-${Date.now()}`,BASE],{stdio:'ignore'});
async function waitJson(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+20000;while(Date.now()<end&&!t){const l=await waitJson(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(300);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();const errs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')errs.push(m.params?.exceptionDetails?.exception?.description||m.params?.exceptionDetails?.text);else if(m.method==='Runtime.consoleAPICalled'&&m.params?.type==='error')errs.push((m.params.args||[]).map(a=>a.value??a.description??'').join(' ').slice(0,300));});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(method,params={})=>new Promise((res,rej)=>{const i=id++;pend.set(i,{resolve:res,reject:rej});ws.send(JSON.stringify({id:i,method,params}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;};
await call('Runtime.enable');await call('Page.enable');await sleep(3000);
console.log('open settings', await ev(`(()=>{const b=[...document.querySelectorAll('[aria-label]')].find(e=>(e.getAttribute('aria-label')||'').includes('模型与全局设置'));b?.click();return !!b;})()`));
await sleep(1200);
const nav=async(txt)=>ev(`(()=>{const r=document.querySelector('#overlay-root');if(!r)return 'no-root';const b=[...r.querySelectorAll('button')].filter(e=>e.offsetParent!==null&&(e.textContent||'').trim()===${JSON.stringify(txt)});if(!b[0])return 'missing';b[0].click();return 'ok';})()`);
console.log('group roles', await nav('角色与面具'));await sleep(600);
console.log('tab personas', await nav('我的面具'));await sleep(800);
console.log('panel head:', (await ev(`document.querySelector('#overlay-root').innerText`)).slice(0,500).replace(/\n/g,' | '));
console.log('active tab classes:', await ev(`[...document.querySelectorAll('#overlay-root button')].filter(b=>['我的面具','登场角色'].includes((b.textContent||'').trim())).map(b=>({t:b.textContent.trim(),c:b.className.slice(0,60)}))`));
await sleep(200);
const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync('D:/textai/.tmp-audit/shots2/30-personas.png',Buffer.from(r.data,'base64'));
console.log('errs',errs.slice(0,5));
ws.close();proc.kill();
