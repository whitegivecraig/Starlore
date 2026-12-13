import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9800+Math.floor(Math.random()*100);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p6-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
await call('Runtime.enable');await sleep(3500);
console.log('sessions:', await ev(`(()=>{const raw=localStorage.getItem('starlore-sessions'); let d=null; try{d=JSON.parse(raw||'null');}catch{} const out={};for(const k of Object.keys(localStorage)){out[k]=(localStorage.getItem(k)||'').length;} return {keys:out, sessions: d ? d.map(s=>({title:s.title, msgs:(s.messages||[]).length, char:s.characterId})) : raw?.slice(0,200)};})()`));
console.log('sidebar rows:', await ev(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null&&/1 条消息|条消息/.test(b.textContent||'')).map(b=>(b.textContent||'').replace(/\s+/g,' ').slice(0,60))`));
ws.close();proc.kill();
