// 在安卓 WebView 里按 aria-label/文字找按钮，输出可交给 adb shell input tap 的设备坐标
// 用法：node scripts/android-tap.mjs <cdpPort> "<label>"
const PORT = process.argv[2] ?? '9222';
const LABEL = process.argv[3] ?? '';

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const target = list.find((t) => t.type === 'page');
if (!target) {
  console.error('NO_PAGE_TARGET');
  process.exit(1);
}
// WebView 在屏幕上有偏移（安卓状态栏占比），tap 坐标必须加上它
let screenX = 0;
let screenY = 0;
try {
  const meta = JSON.parse(target.description || '{}');
  screenX = meta.screenX ?? 0;
  screenY = meta.screenY ?? 0;
} catch {
  /* 没有 description 就按 0 处理 */
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((res) => {
    const id = ++seq;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

const expr = `(() => {
  const label = ${JSON.stringify(LABEL)};
  const els = Array.from(document.querySelectorAll('button,[role="menuitem"]'));
  const hit = els.find((b) => {
    const t = b.getAttribute('aria-label') || (b.innerText || '').replace(/\\s+/g, ' ').trim();
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && t.includes(label);
  });
  if (!hit) return { found: false };
  const r = hit.getBoundingClientRect();
  const dpr = devicePixelRatio;
  return {
    found: true,
    text: (hit.getAttribute('aria-label') || hit.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40),
    tapX: Math.round(${screenX} + (r.x + r.width / 2) * dpr),
    tapY: Math.round(${screenY} + (r.y + r.height / 2) * dpr),
    cssRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
  };
})()`;

const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
const v = res.result.result.value;
console.log(JSON.stringify(v));
ws.close();
