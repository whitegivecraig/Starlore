import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9900+Math.floor(Math.random()*50);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p7-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();const errs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')errs.push(m.params?.exceptionDetails?.exception?.description);else if(m.method==='Runtime.consoleAPICalled'&&m.params?.type==='error')errs.push((m.params.args||[]).map(a=>a.value??a.description??'').join(' ').slice(0,200));});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
const shot=async n=>{const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync(`D:/textai/.tmp-audit/shots3/${n}.png`,Buffer.from(r.data,'base64'));};
await call('Runtime.enable');await call('Page.enable');await sleep(3500);

// 发送一条消息
const ta=await ev(`(()=>{const el=[...document.querySelectorAll('textarea,input[type=text]')].filter(e=>e.offsetParent!==null).pop();if(!el)return null;el.focus();el.scrollIntoView();return {tag:el.tagName,ph:el.placeholder};})()`);
console.log('composer',ta);
await call('Input.insertText',{text:'我环顾四周，问酒馆老板最近有什么奇怪的事。'});
await sleep(300);
await shot('P1-typed');
const send=await ev(`(()=>{const b=[...document.querySelectorAll('[aria-label]')].find(e=>(e.getAttribute('aria-label')||'')==='发送'&&e.offsetParent!==null);if(!b)return 'no-btn';b.click();return 'ok';})()`);
console.log('send',send);
await sleep(8000);
await shot('P2-sent');
console.log('tail:', (await ev('document.body.innerText')).slice(-700).replace(/\n+/g,' | '));
console.log('errs',errs.slice(0,5));
ws.close();proc.kill();
