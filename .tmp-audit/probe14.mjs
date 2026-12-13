import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9350+Math.floor(Math.random()*80);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1920,1080',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p14-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
const shot=async n=>{const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync(`D:/textai/.tmp-audit/shots3/${n}.png`,Buffer.from(r.data,'base64'));};
await call('Runtime.enable');await call('Page.enable');await sleep(3500);
console.log('viewport', await ev('innerWidth+"x"+innerHeight'));

// 存档搜索：没有匹配项时是否有空态
const focus=await ev(`(()=>{const el=[...document.querySelectorAll('input[placeholder*="搜索存档名"]')].filter(e=>e.offsetParent!==null)[0];if(!el)return 'none';el.focus();return 'ok';})()`);
await call('Input.insertText',{text:'zzzz什么也没有'});
await sleep(800);
await shot('W1-empty-search');
console.log('focus',focus,'| list text:', (await ev(`document.querySelector('aside')?.innerText||document.body.innerText`)).slice(0,300).replace(/\n+/g,' | '));
await call('Input.insertText',{text:''});
await ev(`(()=>{const el=[...document.querySelectorAll('input[placeholder*="搜索存档名"]')].filter(e=>e.offsetParent!==null)[0];el.value='';el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await sleep(400);

// 设置弹窗宽度（1920 屏）
await ev(`(()=>{const b=[...document.querySelectorAll('[aria-label]')].find(e=>(e.getAttribute('aria-label')||'').includes('模型与全局设置'));b.click();})()`);
await sleep(1500);
console.log('modal size:', await ev(`(()=>{const d=[...document.querySelectorAll('div')].map(e=>e.getBoundingClientRect()).filter(r=>r.width>700&&r.width<1200&&r.height>500).sort((a,b)=>b.width-a.width)[0];return d?{w:Math.round(d.width),h:Math.round(d.height),left:Math.round(d.left)}:null;})()`));
await shot('W2-settings-1920');
ws.close();proc.kill();
