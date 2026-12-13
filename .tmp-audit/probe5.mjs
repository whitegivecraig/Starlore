import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const DL='D:/textai/.tmp-audit/downloads3';rmSync(DL,{recursive:true,force:true});mkdirSync(DL,{recursive:true});
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9700+Math.floor(Math.random()*100);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p5-${Date.now()}`,'file:///D:/textai/.tmp-audit/dl-test.html'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}else if(m.method?.startsWith('Page.download'))console.log('EV',m.method,m.params.state||'',m.params.suggestedFilename||'');});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
await call('Page.enable');await call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:DL});
await sleep(1000);
for(const sel of ['#a','#b']){
  const box=await call('Runtime.evaluate',{expression:`(()=>{const r=document.querySelector('${sel}').getBoundingClientRect();return {x:r.x+5,y:r.y+5};})()`,returnByValue:true});
  const {x,y}=box.result.value;
  await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
  await sleep(1500);
  console.log(sel,'files',readdirSync(DL));
}
console.log('final',readdirSync(DL));ws.close();proc.kill();
