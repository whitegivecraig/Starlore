import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9100+Math.floor(Math.random()*80);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p9-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
const shot=async n=>{const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync(`D:/textai/.tmp-audit/shots3/${n}.png`,Buffer.from(r.data,'base64'));};
const click=async(text,scope='document')=>ev(`(()=>{const n=s=>(s||'').replace(/\s+/g,'');const w=n(${JSON.stringify(text)});const root=${scope==='overlay'?`document.querySelector('#overlay-root')`:'document'};if(!root)return 'no-root';const els=[...root.querySelectorAll('button')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0);const el=els.find(e=>n(e.textContent)===w)||els.find(e=>n(e.getAttribute('aria-label')||'')===w)||els.find(e=>n(e.getAttribute('aria-label')||'').includes(w))||els.find(e=>n(e.textContent).includes(w));if(!el)return false;el.click();return true;})()`);
await call('Runtime.enable');await call('Page.enable');
await call('Emulation.setDeviceMetricsOverride',{width:375,height:740,deviceScaleFactor:1,mobile:true});
await sleep(3500);
console.log('open',await click('模型与全局设置'));
await sleep(1200);
console.log('how overlay?',await ev(`!!document.querySelector('#overlay-root')`));
for(const [g,tb,label] of [['角色与面具','我的面具','personas'],['剧本与世界','世界书','worldbooks']]){
  console.log(g,await click(g,'overlay'));await sleep(300);
  console.log(tb,await click(tb,'overlay'));await sleep(1000);
  const over=await ev(`(()=>{const r=document.querySelector('#overlay-root');if(!r)return 'none';const bad=[...r.querySelectorAll('*')].filter(e=>e.offsetParent!==null&&e.scrollWidth-e.clientWidth>40).map(e=>({tag:e.tagName,cls:(e.className||'').toString().slice(0,80),sw:e.scrollWidth,cw:e.clientWidth,txt:(e.textContent||'').replace(/\s+/g,' ').slice(0,40)}));return bad.slice(0,8);})()`);
  console.log(label,'overflow elements:',JSON.stringify(over).slice(0,900));
  await shot('R-'+label);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await sleep(300);
  await click('模型与全局设置');await sleep(900);
}
ws.close();proc.kill();
