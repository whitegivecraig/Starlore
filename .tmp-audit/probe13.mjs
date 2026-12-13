import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9300+Math.floor(Math.random()*80);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p13-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();const errs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')errs.push((m.params?.exceptionDetails?.exception?.description||'').slice(0,200));else if(m.method==='Runtime.consoleAPICalled'&&m.params?.type==='error')errs.push((m.params.args||[]).map(a=>a.value??a.description??'').join(' ').slice(0,200));});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
const shot=async n=>{const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync(`D:/textai/.tmp-audit/shots3/${n}.png`,Buffer.from(r.data,'base64'));};
const mouse=async(x,y)=>{await call('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await sleep(300);};
const clickAt=async(x,y)=>{await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});await sleep(500);};
await call('Runtime.enable');await call('Page.enable');await sleep(3500);

const box=await ev(`(()=>{const b=[...document.querySelectorAll('[data-message-id],article,li')].filter(e=>e.offsetParent!==null);const cand=[...document.querySelectorAll('div')].find(d=>/门铃发出一声清脆/.test(d.textContent||''));const r=(cand||document.body).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
console.log('msg box',box);
await mouse(box.x,box.y);
await sleep(500);
await shot('V0-hover');
console.log('action labels:', await ev(`[...document.querySelectorAll('button[aria-label]')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0).map(e=>e.getAttribute('aria-label')).slice(0,40)`));
const del=await ev(`(()=>{const b=[...document.querySelectorAll('[aria-label="删除"]')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0);if(!b.length)return 'none';b[0].click();return 'clicked';})()`);
await sleep(800);
await shot('V1-deleted');
const toast=await ev(`[...document.querySelectorAll('[role="status"]')].map(e=>e.innerText).join('|')`);
await clickAt(box.x,box.y); // noop
const undo=await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>(e.textContent||'').trim()==='撤销'&&e.offsetParent!==null);if(!b)return 'no-undo';b.click();return 'undo';})()`);
await sleep(800);
await shot('V2-undo');
console.log('delete:',del,'| toast:',toast,'| undo:',undo,'| msg present:',(await ev('document.body.innerText')).includes('门铃发出一声清脆'));
console.log('errs',errs.slice(0,4));
ws.close();proc.kill();
