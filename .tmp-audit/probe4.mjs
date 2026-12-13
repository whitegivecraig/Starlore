import { spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const BASE='http://localhost:5173/';
const DL='D:/textai/.tmp-audit/downloads2';
rmSync(DL,{recursive:true,force:true});mkdirSync(DL,{recursive:true});
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9600+Math.floor(Math.random()*100);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p4-${Date.now()}`,BASE],{stdio:'ignore'});
async function waitJson(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+20000;while(Date.now()<end&&!t){const l=await waitJson(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(300);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);m.error?p.reject(new Error(m.error.message)):p.resolve(m.result);}}else if(m.method==='Page.downloadWillBegin'){console.log('DOWNLOAD BEGIN',m.params.suggestedFilename);}else if(m.method==='Page.downloadProgress'){if(m.params.state!=='inProgress')console.log('DOWNLOAD',m.params.state);}});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(method,params={})=>new Promise((res,rej)=>{const i=id++;pend.set(i,{resolve:res,reject:rej});ws.send(JSON.stringify({id:i,method,params}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;};
await call('Page.enable');await call('Runtime.enable');
await call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:DL});
await sleep(3000);

// 1) 存档搜索真实输入
const inp=await ev(`(()=>{const el=[...document.querySelectorAll('input[placeholder*="搜索存档名"]')].filter(e=>e.offsetParent!==null);if(!el[0])return null;el[0].scrollIntoView();el[0].focus();return el[0].getBoundingClientRect().toJSON();})()`);
console.log('sessions input',inp);
await call('Input.insertText',{text:'雾凇'});
await sleep(800);
console.log('visible session rows:', await ev(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null&&/(微光星港 2140|雾凇镇日常|雾港镇)/.test(b.textContent||'')).map(b=>(b.textContent||'').trim().slice(0,20))`));
console.log('input value:',await ev(`document.querySelector('input[placeholder*="搜索存档名"]')?.value`));
await call('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2});
await call('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2});
await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace'});
await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace'});
await sleep(300);

// 2) 导出 markdown：真实鼠标点击
const box=await ev(`(()=>{const b=[...document.querySelectorAll('[aria-label]')].find(e=>(e.getAttribute('aria-label')||'').includes('导出当前剧情为 Markdown')&&e.offsetParent!==null);if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
console.log('export btn box',box);
if(box){for(const type of ['mousePressed','mouseReleased'])await call('Input.dispatchMouseEvent',{type,x:box.x,y:box.y,button:'left',clickCount:1});}
await sleep(2000);
console.log('downloads',readdirSync(DL));
console.log('theme key', await ev(`JSON.stringify(Object.keys(localStorage))`));
ws.close();proc.kill();
