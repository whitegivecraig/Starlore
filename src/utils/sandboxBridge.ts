/**
 * 沙盒桥接协议（SandboxFrame 的纯逻辑部分）。
 *
 * 这里是 window.Starlore 的唯一数据源：
 * - `BRIDGE_API_SPEC`：对外 API 清单，扩展生成器提示词与测试都从它派生，避免文档与实现漂移；
 * - `sanitizeSingleVar` / `sanitizeVarPatch`：变量写入的唯一清洗入口，过滤原型污染键并拒绝 NaN / Infinity；
 * - `interpretFrameMessage`：iframe → 主站消息的校验与权限裁决（返回动作，由组件执行副作用）；
 * - `buildBridgeScript`：注入 iframe 的桥接脚本，含 `starlore-error` 轻量错误捕获通道；
 * - `buildSandboxDocument`：把卡片 HTML 包成带 CSP 与桥接脚本的完整文档。
 */
import type { ExtensionPermission } from '../types/index.ts';
import { injectSandboxCsp } from './sandboxPolicy.ts';

/* ── API 规范（唯一数据源） ─────────────────────────────────────── */

export interface BridgeApiEntry {
  name: string;
  /** 调用签名，如 `setVar(key, value)` */
  signature: string;
  returns: string;
  perm: ExtensionPermission | null;
  doc: string;
  /** 兼容别名：不进提示词，但脚本里必须存在 */
  alias?: boolean;
}

export const BRIDGE_API_SPEC: readonly BridgeApiEntry[] = [
  { name: 'getVars', signature: 'getVars()', returns: 'Record<string, string | number>', perm: 'vars:read', doc: '返回当前变量浅拷贝' },
  { name: 'getVariables', signature: 'getVariables()', returns: 'Record<string, string | number>', perm: 'vars:read', doc: 'getVars 的别名', alias: true },
  { name: 'setVar', signature: 'setVar(key, value)', returns: 'boolean', perm: 'vars:write', doc: 'value 须为 string 或有限 number（NaN/Infinity 会被拒绝；__proto__/constructor/prototype 键会被丢弃）' },
  { name: 'setVariable', signature: 'setVariable(key, value)', returns: 'boolean', perm: 'vars:write', doc: 'setVar 的别名', alias: true },
  { name: 'updateVars', signature: 'updateVars(patch)', returns: 'boolean', perm: 'vars:write', doc: '批量更新变量，非法键值会被过滤，全部非法时返回 false' },
  { name: 'onVarsChange', signature: 'onVarsChange(fn)', returns: '', perm: null, doc: '订阅变量变化，页面加载与每次变量变更时触发，回调参数为最新变量对象' },
  { name: 'getSessionInfo', signature: 'getSessionInfo(fn?)', returns: 'Promise<{ sessionId, title, characterName, personaName, messageCount } | null>', perm: 'session:read', doc: '唯一的异步方法' },
  { name: 'getWorldState', signature: 'getWorldState()', returns: '{ timeLabel, weather, location, presentCharacterIds, items, flags } | null', perm: 'session:read', doc: '只读世界状态快照' },
  { name: 'getCast', signature: 'getCast()', returns: 'Array<{ id, name, tagline }>', perm: 'session:read', doc: '只读登场角色' },
  { name: 'onTurnEnd', signature: 'onTurnEnd(fn)', returns: '', perm: 'session:read', doc: '一轮回复完成后触发，参数 { messageId, speakerName, content }' },
  { name: 'sendDirective', signature: 'sendDirective(text)', returns: 'boolean', perm: 'directive:send', doc: '主动向剧情发送一条旁白指令' },
  { name: 'triggerSlash', signature: 'triggerSlash(cmd)', returns: 'boolean', perm: 'directive:send', doc: 'sendDirective 的别名', alias: true },
  { name: 'getRoomInfo', signature: 'getRoomInfo()', returns: '{ active, phase, onlineCount, beat } | null', perm: 'room:read', doc: '只读公开房间状态' },
  { name: 'onRoomChange', signature: 'onRoomChange(fn)', returns: '', perm: 'room:read', doc: '订阅房间状态变化' },
  { name: 'getTheme', signature: 'getTheme()', returns: "'dark' | 'light'", perm: null, doc: '读取主站主题' },
  { name: 'onThemeChange', signature: 'onThemeChange(fn)', returns: '', perm: null, doc: '订阅 dark/light 主题变化' },
];

/** 生成给扩展生成器提示词用的 API 清单（不含别名），与脚本实现同源。 */
export function renderBridgeApiPrompt(): string {
  return BRIDGE_API_SPEC.filter((e) => !e.alias)
    .map((e) => {
      const note = `${e.perm ? `需要 ${e.perm}，` : ''}${e.doc}`;
      return `- window.Starlore.${e.signature}${e.returns ? ` -> ${e.returns}` : ''}（${note}）`;
    })
    .join('\n');
}

/* ── 变量写入清洗 ─────────────────────────────────────────────── */

export const FORBIDDEN_VAR_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];
export type VarValue = string | number;

export function isSafeVarKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_VAR_KEYS.includes(key);
}

export function isSafeVarValue(value: unknown): value is VarValue {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

export function sanitizeSingleVar(key: unknown, value: unknown): { key: string; value: VarValue } | null {
  return isSafeVarKey(key) && isSafeVarValue(value) ? { key, value } : null;
}

/** 清洗批量补丁：非对象/数组返回 null；过滤后为空返回 null（调用方无需再判空）。 */
export function sanitizeVarPatch(patch: unknown): Record<string, VarValue> | null {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const clean: Record<string, VarValue> = {};
  let n = 0;
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const item = sanitizeSingleVar(k, v);
    if (!item) continue;
    clean[item.key] = item.value;
    n += 1;
  }
  return n > 0 ? clean : null;
}

/* ── 错误上报协议 ─────────────────────────────────────────────── */

export const BRIDGE_ERROR_KINDS = ['error', 'rejection', 'callback', 'resource', 'csp'] as const;
export type BridgeErrorKind = (typeof BRIDGE_ERROR_KINDS)[number];

export interface BridgeErrorReport {
  kind: BridgeErrorKind;
  message: string;
  line: number | null;
  column: number | null;
}

const toPos = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;

/** 清洗 iframe 上报的错误（不可信输入）：限长、去控制字符、校验类型。 */
export function sanitizeErrorReport(raw: unknown): BridgeErrorReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  // eslint-disable-next-line no-control-regex
  const message = (typeof r.message === 'string' ? r.message : '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, 300);
  if (!message) return null;
  const kind = BRIDGE_ERROR_KINDS.find((k) => k === r.kind) ?? 'error';
  return { kind, message, line: toPos(r.line), column: toPos(r.column) };
}

/** 把上报转成用户能看懂的一句话。 */
export function describeBridgeError(e: BridgeErrorReport): string {
  const pos = e.line !== null ? `（第 ${e.line}${e.column !== null ? `:${e.column}` : ''} 行）` : '';
  const label = { error: '脚本错误', rejection: '未处理的异步错误', callback: '回调异常', resource: '资源加载失败', csp: '被安全策略拦截' }[e.kind];
  return e.kind === 'resource' || e.kind === 'csp' ? e.message : `${label}：${e.message}${pos}`;
}

/**
 * iframe 内错误捕获脚本片段（需在 IIFE 内使用，提供 `reportError(kind, message, line, col)`）。
 * 带简单节流：同一条 1 秒内不重复、两条间隔 ≥50ms、整个页面最多 20 条，防刷屏。
 * `stage` 为 true 时额外上报所有资源加载失败与 CSP 拦截（舞台需要给出可读提示）。
 */
export function buildErrorCaptureJs(id: string, stage = false): string {
  return `
  var errN = 0, errLast = '', errAt = 0;
  function reportError(kind, message, line, col) {
    try {
      var msg = String(message == null ? '' : message).slice(0, 300);
      if (!msg) return;
      var now = Date.now();
      var key = kind + '|' + msg + '|' + line + '|' + col;
      if (errN >= 20 || (key === errLast && now - errAt < 1000) || now - errAt < 50) return;
      errN++; errLast = key; errAt = now;
      window.parent.postMessage({ type: 'starlore-error', id: ${JSON.stringify(id)}, kind: kind, message: msg, line: line, column: col }, '*');
    } catch (e) {}
  }
  window.addEventListener('error', function(ev) {
    var t = ev && ev.target;
    if (t && t !== window && t.tagName) {
      var tag = String(t.tagName).toUpperCase();
      if (${stage ? 'true' : "tag === 'SCRIPT' || tag === 'LINK'"}) {
        reportError('resource', '资源加载失败：<' + tag.toLowerCase() + '> ' + String(t.src || t.href || '').slice(0, 160));
      }
      return;
    }
    reportError('error', ev && ev.message, ev && ev.lineno, ev && ev.colno);
  }, true);
  window.addEventListener('unhandledrejection', function(ev) {
    var r = ev && ev.reason;
    reportError('rejection', r && r.message ? r.message : r);
  });${
    stage
      ? `
  document.addEventListener('securitypolicyviolation', function(ev) {
    reportError('csp', '被安全策略拦截：' + String(ev.blockedURI || '').slice(0, 160) + '（' + ev.violatedDirective + '）');
  });`
      : ''
  }`;
}

/** 舞台等无桥接 iframe 复用：独立的错误捕获 <script>。 */
export function buildStageErrorScript(id: string): string {
  return `<script>(function() {${buildErrorCaptureJs(id, true)}\n})();</script>`;
}

/** 舞台加载失败时给用户的可读说明。 */
export function describeStageFailure(e: BridgeErrorReport): string {
  if (e.kind === 'csp') return `${e.message}。舞台只允许加载本地 asset 资源与已配置模型地址所在域名。`;
  if (e.kind === 'resource') return `${e.message}。请检查网络，或模型/引擎 CDN 是否可访问。`;
  return `${describeBridgeError(e)}。请确认模型地址可访问且格式正确。`;
}

/* ── iframe → 主站消息裁决 ─────────────────────────────────────── */

export interface BridgePerms {
  varsRead: boolean;
  varsWrite: boolean;
  sessionRead: boolean;
  directiveSend: boolean;
  roomRead: boolean;
}

export type FrameRequest = 'vars' | 'session' | 'world' | 'cast' | 'room';

export type FrameAction =
  | { kind: 'height'; height: number }
  | { kind: 'request'; what: FrameRequest }
  | { kind: 'vars-write'; patch: Record<string, VarValue> }
  | { kind: 'directive'; text: string }
  | { kind: 'error'; error: BridgeErrorReport };

/** 校验 + 权限裁决：返回应执行的动作，非法 / 无权限 / 他人 frame 的消息一律返回 null。 */
export function interpretFrameMessage(
  data: unknown,
  frameId: string,
  perms: BridgePerms
): FrameAction | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.id !== frameId) return null;
  switch (d.type) {
    case 'starlore-frame-height':
      return typeof d.height === 'number' && Number.isFinite(d.height)
        ? { kind: 'height', height: Math.max(36, Math.min(2000, Math.ceil(d.height))) }
        : null;
    case 'starlore-vars-request':
      return perms.varsRead ? { kind: 'request', what: 'vars' } : null;
    case 'starlore-session-request':
      return perms.sessionRead ? { kind: 'request', what: 'session' } : null;
    case 'starlore-world-request':
      return perms.sessionRead ? { kind: 'request', what: 'world' } : null;
    case 'starlore-cast-request':
      return perms.sessionRead ? { kind: 'request', what: 'cast' } : null;
    case 'starlore-room-request':
      return perms.roomRead ? { kind: 'request', what: 'room' } : null;
    case 'starlore-var-set': {
      const one = perms.varsWrite ? sanitizeSingleVar(d.key, d.value) : null;
      return one ? { kind: 'vars-write', patch: { [one.key]: one.value } } : null;
    }
    case 'starlore-vars-patch': {
      const patch = perms.varsWrite ? sanitizeVarPatch(d.patch) : null;
      return patch ? { kind: 'vars-write', patch } : null;
    }
    case 'starlore-directive-send': {
      const text = typeof d.text === 'string' ? d.text.trim() : '';
      return perms.directiveSend && text ? { kind: 'directive', text } : null;
    }
    case 'starlore-error': {
      const error = sanitizeErrorReport(d);
      return error ? { kind: 'error', error } : null;
    }
    default:
      return null;
  }
}

/* ── 桥接脚本与文档 ───────────────────────────────────────────── */

export interface BridgeTheme {
  theme: 'light' | 'dark';
  fg: string;
  muted: string;
  border: string;
  surface: string;
}

/** 生成注入 iframe 的桥接 <script>。实现必须覆盖 BRIDGE_API_SPEC 的每个方法。 */
export function buildBridgeScript(frameId: string, perms: BridgePerms, theme: 'light' | 'dark'): string {
  return `<script>
(function() {
  var id = ${JSON.stringify(frameId)};
  var perms = ${JSON.stringify(perms)};
  var BAD_KEYS = ${JSON.stringify(FORBIDDEN_VAR_KEYS)};
  var cachedVars = {};
  var cachedWorldState = null;
  var cachedCast = [];
  var cachedTheme = ${JSON.stringify(theme)};
  var cachedRoom = { active: false, phase: null, onlineCount: 0, beat: null };
  var listeners = [];
  var sessionListeners = [];
  var sessionResolvers = [];
  var turnEndListeners = [];
  var themeListeners = [];
  var roomListeners = [];${buildErrorCaptureJs(frameId)}
  function safeCall(fn, arg) {
    try { fn(arg); } catch (e) { reportError('callback', e && e.message ? e.message : e); }
  }
  function warnPerm(perm, action) {
    try { console.warn('[Starlore Sandbox] 缺少权限 "' + perm + '"，已拦截 ' + action); } catch(e) {}
  }
  function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch(e) { return value; }
  }
  function okKey(k) { return typeof k === 'string' && k.length > 0 && BAD_KEYS.indexOf(k) < 0; }
  function okVal(v) { return typeof v === 'string' || (typeof v === 'number' && isFinite(v)); }
  var api = {
    permissions: Object.assign({}, perms),
    getTheme: function() { return cachedTheme; },
    onThemeChange: function(fn) {
      if (typeof fn === 'function') themeListeners.push(fn);
    },
    getVars: function() {
      if (!perms.varsRead) { warnPerm('vars:read', 'getVars'); return {}; }
      return Object.assign({}, cachedVars);
    },
    getVariables: function() { return api.getVars(); },
    setVar: function(key, value) {
      if (!perms.varsWrite) { warnPerm('vars:write', 'setVar'); return false; }
      if (!okKey(key) || !okVal(value)) return false;
      cachedVars[key] = value;
      window.parent.postMessage({ type: 'starlore-var-set', id: id, key: key, value: value }, '*');
      return true;
    },
    setVariable: function(key, value) { return api.setVar(key, value); },
    updateVars: function(patch) {
      if (!perms.varsWrite) { warnPerm('vars:write', 'updateVars'); return false; }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
      var clean = {}, n = 0;
      Object.keys(patch).forEach(function(k) {
        if (okKey(k) && okVal(patch[k])) { clean[k] = patch[k]; n++; }
      });
      if (!n) return false;
      Object.assign(cachedVars, clean);
      window.parent.postMessage({ type: 'starlore-vars-patch', id: id, patch: clean }, '*');
      return true;
    },
    onVarsChange: function(fn) {
      if (typeof fn === 'function') listeners.push(fn);
    },
    getSessionInfo: function(fn) {
      if (!perms.sessionRead) {
        warnPerm('session:read', 'getSessionInfo');
        return Promise.resolve(null);
      }
      if (typeof fn === 'function') sessionListeners.push(fn);
      return new Promise(function(resolve) {
        sessionResolvers.push(resolve);
        window.parent.postMessage({ type: 'starlore-session-request', id: id }, '*');
      });
    },
    getWorldState: function() {
      if (!perms.sessionRead) { warnPerm('session:read', 'getWorldState'); return null; }
      return cloneJson(cachedWorldState);
    },
    getCast: function() {
      if (!perms.sessionRead) { warnPerm('session:read', 'getCast'); return []; }
      return cloneJson(cachedCast);
    },
    getRoomInfo: function() {
      if (!perms.roomRead) { warnPerm('room:read', 'getRoomInfo'); return null; }
      return cloneJson(cachedRoom);
    },
    onRoomChange: function(fn) {
      if (!perms.roomRead) { warnPerm('room:read', 'onRoomChange'); return; }
      if (typeof fn === 'function') roomListeners.push(fn);
    },
    onTurnEnd: function(fn) {
      if (!perms.sessionRead) { warnPerm('session:read', 'onTurnEnd'); return; }
      if (typeof fn === 'function') turnEndListeners.push(fn);
    },
    sendDirective: function(text) {
      if (!perms.directiveSend) { warnPerm('directive:send', 'sendDirective'); return false; }
      if (typeof text !== 'string' || !text.trim()) return false;
      window.parent.postMessage({ type: 'starlore-directive-send', id: id, text: text.trim() }, '*');
      return true;
    },
    triggerSlash: function(cmd) { return api.sendDirective(cmd); }
  };
  window.Starlore = api;
  if (typeof window.getVariables !== 'function') window.getVariables = api.getVariables;
  if (typeof window.triggerSlash !== 'function') window.triggerSlash = api.triggerSlash;
  window.addEventListener('message', function(ev) {
    if (!ev.data || ev.data.id !== id) return;
    var t = ev.data.type;
    if (t === 'starlore-vars-sync') {
      cachedVars = ev.data.variables || {};
      listeners.forEach(function(fn) { safeCall(fn, Object.assign({}, cachedVars)); });
    } else if (t === 'starlore-session-sync') {
      var info = ev.data.info || {};
      sessionListeners.forEach(function(fn) { safeCall(fn, Object.assign({}, info)); });
      while (sessionResolvers.length) safeCall(sessionResolvers.shift(), Object.assign({}, info));
    } else if (t === 'starlore-world-sync') {
      cachedWorldState = ev.data.worldState || null;
    } else if (t === 'starlore-cast-sync') {
      cachedCast = ev.data.cast || [];
    } else if (t === 'starlore-room-sync') {
      cachedRoom = ev.data.room || cachedRoom;
      roomListeners.forEach(function(fn) { safeCall(fn, cloneJson(cachedRoom)); });
    } else if (t === 'starlore-turn-end') {
      var turn = ev.data.turn || {};
      turnEndListeners.forEach(function(fn) { safeCall(fn, cloneJson(turn)); });
    } else if (t === 'starlore-theme-sync') {
      cachedTheme = ev.data.theme || 'dark';
      var root = document.documentElement;
      if (root && root.style) {
        root.style.colorScheme = cachedTheme;
        if (ev.data.fg) root.style.setProperty('--fg', ev.data.fg);
        if (ev.data.muted) root.style.setProperty('--fg-muted', ev.data.muted);
        if (ev.data.border) root.style.setProperty('--border', ev.data.border);
        if (ev.data.surface) root.style.setProperty('--surface', ev.data.surface);
      }
      themeListeners.forEach(function(fn) { safeCall(fn, cachedTheme); });
    }
  });
  function postHeight() {
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    window.parent.postMessage({ type: 'starlore-frame-height', id: id, height: h }, '*');
  }
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(postHeight).observe(document.documentElement);
  }
  window.addEventListener('load', function() {
    postHeight();
    ['vars', 'world', 'cast', 'room'].forEach(function(w) {
      window.parent.postMessage({ type: 'starlore-' + w + '-request', id: id }, '*');
    });
  });
  setTimeout(postHeight, 50);
  setTimeout(postHeight, 250);
})();
</script>`;
}

/** 把卡片 HTML 包成带 CSP 与桥接脚本的完整文档（完整 HTML 则就地注入）。 */
export function buildSandboxDocument(p: {
  html: string;
  csp: string;
  bridge: string;
  tokens: BridgeTheme;
}): string {
  const { html, csp, bridge, tokens } = p;
  if (/<html[\s>]/i.test(html)) {
    const withCsp = injectSandboxCsp(html, csp);
    return /<\/body>/i.test(withCsp)
      ? withCsp.replace(/<\/body>/i, () => `${bridge}</body>`)
      : `${withCsp}${bridge}`;
  }
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root {
    color-scheme: ${tokens.theme};
    --fg: ${tokens.fg};
    --fg-muted: ${tokens.muted};
    --border: ${tokens.border};
    --surface: ${tokens.surface};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--fg);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13.5px;
    line-height: 1.55;
    overflow-x: auto;
  }
</style>
</head>
<body>${html}${bridge}</body>
</html>`;
}
