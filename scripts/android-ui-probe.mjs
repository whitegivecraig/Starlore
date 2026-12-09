// 安卓实机/模拟器 UI 探针：通过 WebView 的 CDP 量横向溢出与顶栏/状态栏结构
// 用法：node scripts/android-ui-probe.mjs [cdpPort] [label]
const PORT = process.argv[2] ?? '9222';
const LABEL = process.argv[3] ?? '';

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const target = list.find((t) => t.type === 'page');
if (!target) {
  console.error('NO_PAGE_TARGET');
  process.exit(1);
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

const EXPR = `(() => {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const text = (el) => (el.innerText || '').replace(/\\s+/g, ' ').trim() || el.getAttribute('aria-label') || '';
  const header = document.querySelector('header');
  const headerRight = header ? header.lastElementChild : null;
  const bar = Array.from(document.querySelectorAll('div'))
    .filter((d) => typeof d.className === 'string' && d.className.includes('justify-between'))
    .find((d) => d.innerText && (d.innerText.includes('本场档案') || d.innerText.includes('透视')));
  const offenders = Array.from(document.querySelectorAll('body *'))
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1); })
    .slice(0, 6)
    .map((el) => ({ tag: el.tagName.toLowerCase(), cls: String(el.className).slice(0, 40), r: rect(el), t: text(el).slice(0, 20) }));
  return {
    viewport: { iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio },
    overflow: { doc: de.scrollWidth - de.clientWidth, body: document.body.scrollWidth - document.body.clientWidth },
    headerButtons: headerRight ? Array.from(headerRight.querySelectorAll('button')).filter(visible).map((b) => ({ t: text(b), r: rect(b) })) : [],
    headerScroll: headerRight ? headerRight.scrollWidth - headerRight.clientWidth : null,
    statusBar: bar ? { r: rect(bar), items: Array.from(bar.querySelectorAll('button')).filter(visible).map((b) => ({ t: text(b), h: Math.round(b.getBoundingClientRect().height) })) } : null,
    hasMenuTrigger: !!document.querySelector('button[aria-label="更多场景状态"]'),
    hasMoreTrigger: !!document.querySelector('button[aria-label="更多操作"]'),
    offenders,
  };
})()`;

const res = await send('Runtime.evaluate', { expression: EXPR, returnByValue: true });
console.log(`--- ${LABEL} ---`);
console.log(JSON.stringify(res.result.result.value, null, 2));
ws.close();
