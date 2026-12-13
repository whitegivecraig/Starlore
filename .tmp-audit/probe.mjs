import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const BASE = 'http://localhost:5173/';
const bin = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(p => existsSync(p));
const port = 9800 + Math.floor(Math.random()*150);
const proc = spawn(bin, ['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/probe-${Date.now()}`,BASE], {stdio:'ignore'});
async function waitJson(url, ms){const end=Date.now()+ms;while(Date.now()<end){try{const r=await fetch(url);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+20000;while(Date.now()<end&&!t){const l=await waitJson(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(300);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();const errs=[];
ws.addEventListener('message',ev=>{const m=JSON.parse(String(ev.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown'){errs.push(m.params?.exceptionDetails?.exception?.description||m.params?.exceptionDetails?.text);}else if(m.method==='Runtime.consoleAPICalled'&&m.params?.type==='error'){errs.push((m.params.args||[]).map(a=>a.value??a.description??'').join(' '));}});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(method,params={})=>new Promise((res,rej)=>{const i=id++;pend.set(i,{resolve:res,reject:rej});ws.send(JSON.stringify({id:i,method,params}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text);return r.result?.value;};
await call('Runtime.enable');await call('Page.enable');
await sleep(2500);
console.log('buttons:', JSON.stringify(await ev(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null).map(b=>({a:b.getAttribute('aria-label'),t:(b.textContent||'').trim().slice(0,20)})).slice(0,40)`),null,0));
console.log('errors:', errs);
ws.close();proc.kill();