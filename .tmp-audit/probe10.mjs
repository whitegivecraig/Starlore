import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
const bin=['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>existsSync(p));
const port=9150+Math.floor(Math.random()*80);
const proc=spawn(bin,['--headless=new','--no-sandbox','--disable-gpu','--window-size=1440,900',`--remote-debugging-port=${port}`,'--remote-allow-origins=*',`--user-data-dir=C:/Windows/Temp/starlore-audit/p10-${Date.now()}`,'http://localhost:5173/'],{stdio:'ignore'});
async function wj(u,ms){const e=Date.now()+ms;while(Date.now()<e){try{const r=await fetch(u);if(r.ok)return r.json();}catch{}await sleep(200);}return null;}
let t=null;const end=Date.now()+15000;while(Date.now()<end&&!t){const l=await wj(`http://127.0.0.1:${port}/json/list`,3000);t=Array.isArray(l)?l.find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;if(!t)await sleep(200);}
const ws=new WebSocket(t.webSocketDebuggerUrl);let id=1;const pend=new Map();const errs=[];
ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const p=pend.get(m.id);if(p){pend.delete(m.id);p.resolve(m.result);}}else if(m.method==='Runtime.exceptionThrown')errs.push((m.params?.exceptionDetails?.exception?.description||'').slice(0,200));else if(m.method==='Runtime.consoleAPICalled'&&m.params?.type==='error')errs.push((m.params.args||[]).map(a=>a.value??a.description??'').join(' ').slice(0,200));});
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
const call=(m,p={})=>new Promise((res)=>{const i=id++;pend.set(i,{resolve:res});ws.send(JSON.stringify({id:i,method:m,params:p}));});
const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,awaitPromise:true,returnByValue:true});return r.result?.value;};
const shot=async n=>{const r=await call('Page.captureScreenshot',{format:'png'});writeFileSync(`D:/textai/.tmp-audit/shots3/${n}.png`,Buffer.from(r.data,'base64'));};
const click=async(text,scope='document')=>ev(`(()=>{const n=s=>(s||'').replace(/\s+/g,'');const w=n(${JSON.stringify(text)});const root=${scope==='overlay'?`document.querySelector('#overlay-root')`:`document`};if(!root)return 'no-root';const els=[...root.querySelectorAll('button,[role="button"]')].filter(e=>e.offsetParent!==null&&e.getBoundingClientRect().width>0);const el=els.find(e=>n(e.textContent)===w)||els.find(e=>n(e.getAttribute('aria-label')||'')===w)||els.find(e=>n(e.getAttribute('aria-label')||'').includes(w))||els.find(e=>n(e.textContent).includes(w));if(!el)return false;el.click();return true;})()`);
const typeInto=async(sel,text)=>{const ok=await ev(`(()=>{const el=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>e.offsetParent!==null).pop();if(!el)return false;el.focus();return true;})()`);if(!ok)return false;await call('Input.insertText',{text});await sleep(300);return true;};
await call('Runtime.enable');await call('Page.enable');await sleep(3500);

await click('模型与全局设置');await sleep(1200);
await click('同步与关于','overlay');await sleep(900);
console.log('gen',await click('生成同步码','overlay'));await sleep(1500);
await shot('S1-sync-modal');
console.log('offline tab',await click('生成离线压缩码','overlay'));await sleep(4000);
await shot('S2-offline');
const code=await ev(`(()=>{const cand=[...document.querySelectorAll('#overlay-root textarea,#overlay-root input[type=text],#overlay-root code,#overlay-root pre')].filter(e=>e.offsetParent!==null);const vals=cand.map(e=>e.value||e.textContent||'').filter(v=>v.length>50);return vals.sort((a,b)=>b.length-a.length)[0]||null;})()`);
console.log('code length',code?code.length:null, code?code.slice(0,40):null);
console.log('err now?', await ev(`document.querySelector('#overlay-root').innerText.match(/失败|错误[^\n]{0,60}/)?.[0]||''`));

// 清空本地数据
await ev(`(async()=>{localStorage.clear();sessionStorage.clear();const dbs=await indexedDB.databases();for(const d of dbs){indexedDB.deleteDatabase(d.name);}return dbs.map(d=>d.name);})()`);
await sleep(800);
await ev('location.reload()');await sleep(4500);
await shot('S3-fresh');
console.log('fresh sessions?', (await ev('document.body.innerText')).includes('开启新剧情存档'));
// 导入离线码
await click('模型与全局设置');await sleep(1200);
await click('同步与关于','overlay');await sleep(800);
await click('导入同步码','overlay');await sleep(1200);
await typeInto('#overlay-root textarea','');
const typed=await typeInto('#overlay-root textarea',code);
console.log('typed code',typed);
await click('解析并预览内容','overlay');await sleep(3000);
await shot('S4-import-preview');
console.log('preview text:',(await ev(`document.querySelector('#overlay-root').innerText`)).slice(-500).replace(/\n+/g,' | '));
await click('确认导入','overlay');await sleep(4000);
await shot('S5-merged');
console.log('after merge sessions:', await ev(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent!==null&&/·\s*(初遇|日常)/.test(b.textContent||'')).map(b=>(b.textContent||'').replace(/\s+/g,' ').slice(0,40))`));
console.log('errs',errs.slice(0,4));
ws.close();proc.kill();
