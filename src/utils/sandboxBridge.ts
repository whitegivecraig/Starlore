/**
 * 沙盒桥接协议 v2（向后兼容 v1 消息信封与 BridgePerms）。
 *
 * - `BRIDGE_API_SPEC`：window.Starlore 的唯一数据源；
 * - 支持 v2 信封 `{ proto: 'starlore-ext/2', id, reqId?, type, payload }` 及异步 RPC；
 * - 强制执行 `vars:write:<prefix>`、`world:read`/`cast:read`、`storage:*`、`ui:*`、`bus:*` 与指令限流辅助；
 * - 所有 `on*()` 订阅接口均返回 `unsubscribe()` 函数。
 */
import { createEventBus, eventBus, type StarloreEvents, type Unsubscribe } from './eventBus.ts';
import {
  buildBridgePerms, canWriteVarKey, createDirectiveRateLimiter, DIRECTIVE_MIN_INTERVAL_MS,
  EXT_BUS_ALLOWED_HOST_EVENTS, EXT_BUS_PUB_PREFIX, isValidBusPubEvent, isValidBusSubEvent,
  sanitizeDialogPayload, sanitizeKvKey, sanitizeToastPayload,
  type BridgePerms, type DialogPayload, type DirectiveRateLimiter, type ExtensionPermissionV2, type ToastPayload,
} from './extensionManifestV2.ts';
import { injectSandboxCsp } from './sandboxPolicy.ts';

export {
  buildBridgePerms, canWriteVarKey, createDirectiveRateLimiter, DIRECTIVE_MIN_INTERVAL_MS,
  EXT_BUS_ALLOWED_HOST_EVENTS, EXT_BUS_PUB_PREFIX, isValidBusPubEvent, isValidBusSubEvent,
  type BridgePerms, type DialogPayload, type DirectiveRateLimiter, type ToastPayload,
};

export const BRIDGE_PROTO_V2 = 'starlore-ext/2' as const;

export interface BridgeEnvelopeV2 {
  proto: typeof BRIDGE_PROTO_V2;
  id: string;
  reqId?: string;
  type: string;
  payload?: unknown;
}

export function buildBridgeReplyV2(
  frameId: string,
  reqId: string,
  result: { ok: true; data?: unknown } | { ok: false; error: string }
): BridgeEnvelopeV2 {
  return { proto: BRIDGE_PROTO_V2, id: frameId, reqId, type: 'rpc.reply', payload: result };
}

/* ── 扩展事件总线（ext:* 隔离空间 + 受控宿主事件只读转发） ───────── */

const extEventBus = createEventBus<Record<string, unknown>>();

export function publishExtensionBusEvent(event: string, payload: unknown): boolean {
  if (!isValidBusPubEvent(event)) return false;
  extEventBus.emit(event, payload);
  return true;
}

export function subscribeExtensionBusEvent(event: string, handler: (payload: unknown) => void): Unsubscribe {
  if (!isValidBusSubEvent(event)) return () => {};
  return event.startsWith(EXT_BUS_PUB_PREFIX)
    ? extEventBus.on(event, handler)
    : eventBus.on(event as keyof StarloreEvents, (p) => handler(p));
}

export function __clearExtensionBusForTests(): void {
  extEventBus.clear();
}

/* ── API 规范（唯一数据源） ─────────────────────────────────────── */

export interface BridgeApiEntry {
  name: string;
  signature: string;
  returns: string;
  perm: ExtensionPermissionV2 | null;
  doc: string;
  alias?: boolean;
}

export const BRIDGE_API_SPEC: readonly BridgeApiEntry[] = [
  { name: 'getVars', signature: 'getVars()', returns: 'Record<string, string | number>', perm: 'vars:read', doc: '返回当前变量浅拷贝' },
  { name: 'getVariables', signature: 'getVariables()', returns: 'Record<string, string | number>', perm: 'vars:read', doc: 'getVars 的别名', alias: true },
  { name: 'setVar', signature: 'setVar(key, value)', returns: 'boolean', perm: 'vars:write', doc: '写入单个变量（支持 vars:write:<prefix> 前缀校验，拒绝原型污染键与 NaN/Infinity）' },
  { name: 'setVariable', signature: 'setVariable(key, value)', returns: 'boolean', perm: 'vars:write', doc: 'setVar 的别名', alias: true },
  { name: 'updateVars', signature: 'updateVars(patch)', returns: 'boolean', perm: 'vars:write', doc: '批量更新变量，非法或越权键会被过滤，全部非法时返回 false' },
  { name: 'onVarsChange', signature: 'onVarsChange(fn)', returns: '() => void', perm: null, doc: '订阅变量变化，返回退订函数 unsubscribe()' },
  { name: 'getSessionInfo', signature: 'getSessionInfo(fn?)', returns: 'Promise<{ sessionId, title, characterName, personaName, messageCount } | null>', perm: 'session:read', doc: '异步读取会话摘要' },
  { name: 'getWorldState', signature: 'getWorldState()', returns: '{ timeLabel, weather, location, presentCharacterIds, items, flags } | null', perm: 'world:read', doc: '只读世界状态快照（v1 扩展由 session:read 兼容放行）' },
  { name: 'getCast', signature: 'getCast()', returns: 'Array<{ id, name, tagline }>', perm: 'cast:read', doc: '只读登场角色（v1 扩展由 session:read 兼容放行）' },
  { name: 'onTurnEnd', signature: 'onTurnEnd(fn)', returns: '() => void', perm: 'session:read', doc: '一轮回复完成后触发，返回 unsubscribe()' },
  { name: 'sendDirective', signature: 'sendDirective(text)', returns: 'boolean', perm: 'directive:send', doc: '主动向剧情发送一条旁白指令（受 1 次 / 3 秒频控）' },
  { name: 'triggerSlash', signature: 'triggerSlash(cmd)', returns: 'boolean', perm: 'directive:send', doc: 'sendDirective 的别名', alias: true },
  { name: 'getRoomInfo', signature: 'getRoomInfo()', returns: '{ active, phase, onlineCount, beat } | null', perm: 'room:read', doc: '只读公开房间状态' },
  { name: 'onRoomChange', signature: 'onRoomChange(fn)', returns: '() => void', perm: 'room:read', doc: '订阅房间状态变化，返回 unsubscribe()' },
  { name: 'getTheme', signature: 'getTheme()', returns: "'dark' | 'light'", perm: null, doc: '读取主站主题' },
  { name: 'onThemeChange', signature: 'onThemeChange(fn)', returns: '() => void', perm: null, doc: '订阅 dark/light 主题变化，返回 unsubscribe()' },
  { name: 'storageGet', signature: 'storageGet(key)', returns: 'Promise<unknown>', perm: 'storage:read', doc: '读取扩展私有 KV（独立 IndexedDB，按 extId+sessionId 隔离）' },
  { name: 'storageSet', signature: 'storageSet(key, value)', returns: 'Promise<boolean>', perm: 'storage:write', doc: '写入扩展私有 KV（单扩展上限 256 KB）' },
  { name: 'storageDelete', signature: 'storageDelete(key)', returns: 'Promise<boolean>', perm: 'storage:write', doc: '删除扩展私有 KV 键' },
  { name: 'toast', signature: 'toast(message, tone?)', returns: 'Promise<boolean>', perm: 'ui:toast', doc: '显示非阻塞轻提示' },
  { name: 'dialog', signature: 'dialog(options)', returns: 'Promise<{ confirmed: boolean; value?: string }>', perm: 'ui:dialog', doc: '请求宿主弹出确认/输入对话框（替代被禁的 prompt()）' },
  { name: 'busPublish', signature: 'busPublish(event, payload?)', returns: 'boolean', perm: 'bus:pub', doc: '向 ext:* 命名空间广播协作事件' },
  { name: 'busSubscribe', signature: 'busSubscribe(event, fn)', returns: '() => void', perm: 'bus:sub', doc: '订阅受控宿主事件或 ext:* 事件，返回 unsubscribe()' },
];

export function renderBridgeApiPrompt(): string {
  return BRIDGE_API_SPEC.filter((e) => !e.alias)
    .map((e) => `- window.Starlore.${e.signature}${e.returns ? ` -> ${e.returns}` : ''}（${e.perm ? `需要 ${e.perm}，` : ''}${e.doc}）`)
    .join('\n');
}

/* ── 变量写入清洗 ─────────────────────────────────────────────── */

export const FORBIDDEN_VAR_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];
export type VarValue = string | number;

export const isSafeVarKey = (key: unknown): key is string =>
  typeof key === 'string' && key.length > 0 && !FORBIDDEN_VAR_KEYS.includes(key);

export const isSafeVarValue = (value: unknown): value is VarValue =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

export function sanitizeSingleVar(key: unknown, value: unknown): { key: string; value: VarValue } | null {
  return isSafeVarKey(key) && isSafeVarValue(value) ? { key, value } : null;
}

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

function filterAllowedPatch(patch: Record<string, VarValue>, perms: BridgePerms): Record<string, VarValue> | null {
  const allowed: Record<string, VarValue> = {};
  let n = 0;
  for (const [k, v] of Object.entries(patch)) {
    if (canWriteVarKey(perms, k)) { allowed[k] = v; n += 1; }
  }
  return n > 0 ? allowed : null;
}

/* ── 错误上报协议 ─────────────────────────────────────────────── */

export const BRIDGE_ERROR_KINDS = ['error', 'rejection', 'callback', 'resource', 'csp'] as const;
export type BridgeErrorKind = (typeof BRIDGE_ERROR_KINDS)[number];
export interface BridgeErrorReport { kind: BridgeErrorKind; message: string; line: number | null; column: number | null; }

const toPos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

export function sanitizeErrorReport(raw: unknown): BridgeErrorReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  // eslint-disable-next-line no-control-regex
  const message = (typeof r.message === 'string' ? r.message : '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, 300);
  if (!message) return null;
  return { kind: BRIDGE_ERROR_KINDS.find((k) => k === r.kind) ?? 'error', message, line: toPos(r.line), column: toPos(r.column) };
}

export function describeBridgeError(e: BridgeErrorReport): string {
  const pos = e.line !== null ? `（第 ${e.line}${e.column !== null ? `:${e.column}` : ''} 行）` : '';
  const label = { error: '脚本错误', rejection: '未处理的异步错误', callback: '回调异常', resource: '资源加载失败', csp: '被安全策略拦截' }[e.kind];
  return e.kind === 'resource' || e.kind === 'csp' ? e.message : `${label}：${e.message}${pos}`;
}

export function buildErrorCaptureJs(id: string, stage = false): string {
  return `
  var errN = 0, errLast = '', errAt = 0;
  function reportError(kind, message, line, col) {
    try {
      var msg = String(message == null ? '' : message).slice(0, 300); if (!msg) return;
      var now = Date.now(), key = kind + '|' + msg + '|' + line + '|' + col;
      if (errN >= 20 || (key === errLast && now - errAt < 1000) || now - errAt < 50) return;
      errN++; errLast = key; errAt = now;
      window.parent.postMessage({ type: 'starlore-error', id: ${JSON.stringify(id)}, kind: kind, message: msg, line: line, column: col }, '*');
    } catch (e) {}
  }
  window.addEventListener('error', function(ev) {
    var t = ev && ev.target;
    if (t && t !== window && t.tagName) {
      var tag = String(t.tagName).toUpperCase();
      if (${stage ? 'true' : "tag === 'SCRIPT' || tag === 'LINK'"}) reportError('resource', '资源加载失败：<' + tag.toLowerCase() + '> ' + String(t.src || t.href || '').slice(0, 160));
      return;
    }
    reportError('error', ev && ev.message, ev && ev.lineno, ev && ev.colno);
  }, true);
  window.addEventListener('unhandledrejection', function(ev) { var r = ev && ev.reason; reportError('rejection', r && r.message ? r.message : r); });${stage ? `\n  document.addEventListener('securitypolicyviolation', function(ev) { reportError('csp', '被安全策略拦截：' + String(ev.blockedURI || '').slice(0, 160) + '（' + ev.violatedDirective + '）'); });` : ''}`;
}

export function buildStageErrorScript(id: string): string {
  return `<script>(function() {${buildErrorCaptureJs(id, true)}\n})();</script>`;
}

export function describeStageFailure(e: BridgeErrorReport): string {
  if (e.kind === 'csp') return `${e.message}。舞台只允许加载本地 asset 资源与已配置模型地址所在域名。`;
  if (e.kind === 'resource') return `${e.message}。请检查网络，或模型/引擎 CDN 是否可访问。`;
  return `${describeBridgeError(e)}。请确认模型地址可访问且格式正确。`;
}

/* ── iframe → 主站消息裁决（同时支持 v2 信封与 v1 扁平消息） ─────── */

export type FrameRequest = 'vars' | 'session' | 'world' | 'cast' | 'room';

export type FrameAction =
  | { kind: 'height'; height: number; reqId?: string }
  | { kind: 'request'; what: FrameRequest; reqId?: string }
  | { kind: 'vars-write'; patch: Record<string, VarValue>; reqId?: string }
  | { kind: 'directive'; text: string; reqId?: string }
  | { kind: 'error'; error: BridgeErrorReport; reqId?: string }
  | { kind: 'storage-get'; key: string; reqId?: string }
  | { kind: 'storage-set'; key: string; value: unknown; reqId?: string }
  | { kind: 'storage-delete'; key: string; reqId?: string }
  | { kind: 'ui-toast'; toast: ToastPayload; reqId?: string }
  | { kind: 'ui-dialog'; dialog: DialogPayload; reqId?: string }
  | { kind: 'bus-pub'; event: string; payload: unknown; reqId?: string }
  | { kind: 'bus-sub'; event: string; reqId?: string }
  | { kind: 'bus-unsub'; event: string; reqId?: string };

const canReadWorld = (p: BridgePerms) => (p.worldRead !== undefined ? p.worldRead : p.sessionRead);
const canReadCast = (p: BridgePerms) => (p.castRead !== undefined ? p.castRead : p.sessionRead);
const clampHeight = (h: unknown): number | null =>
  typeof h === 'number' && Number.isFinite(h) ? Math.max(36, Math.min(2000, Math.ceil(h))) : null;

function interpretV2Envelope(d: Record<string, unknown>, perms: BridgePerms): FrameAction | null {
  if (typeof d.type !== 'string') return null;
  const reqId = typeof d.reqId === 'string' && d.reqId.length > 0 && d.reqId.length <= 64 ? d.reqId : undefined;
  const p = d.payload && typeof d.payload === 'object' ? (d.payload as Record<string, unknown>) : {};
  switch (d.type) {
    case 'frame.height': { const height = clampHeight(p.height); return height !== null ? { kind: 'height', height, reqId } : null; }
    case 'vars.get': return perms.varsRead ? { kind: 'request', what: 'vars', reqId } : null;
    case 'session.get': return perms.sessionRead ? { kind: 'request', what: 'session', reqId } : null;
    case 'world.get': return canReadWorld(perms) ? { kind: 'request', what: 'world', reqId } : null;
    case 'cast.get': return canReadCast(perms) ? { kind: 'request', what: 'cast', reqId } : null;
    case 'room.get': return perms.roomRead ? { kind: 'request', what: 'room', reqId } : null;
    case 'vars.set': { const one = sanitizeSingleVar(p.key, p.value); return one && canWriteVarKey(perms, one.key) ? { kind: 'vars-write', patch: { [one.key]: one.value }, reqId } : null; }
    case 'vars.patch': { const raw = sanitizeVarPatch(p.patch); const allowed = raw ? filterAllowedPatch(raw, perms) : null; return allowed ? { kind: 'vars-write', patch: allowed, reqId } : null; }
    case 'directive.send': { const text = typeof p.text === 'string' ? p.text.trim() : ''; return perms.directiveSend && text ? { kind: 'directive', text, reqId } : null; }
    case 'storage.get': { const key = perms.storageRead ? sanitizeKvKey(p.key) : null; return key ? { kind: 'storage-get', key, reqId } : null; }
    case 'storage.set': { const key = perms.storageWrite ? sanitizeKvKey(p.key) : null; return key ? { kind: 'storage-set', key, value: p.value, reqId } : null; }
    case 'storage.delete': { const key = perms.storageWrite ? sanitizeKvKey(p.key) : null; return key ? { kind: 'storage-delete', key, reqId } : null; }
    case 'ui.toast': { const toast = perms.uiToast ? sanitizeToastPayload(p) : null; return toast ? { kind: 'ui-toast', toast, reqId } : null; }
    case 'ui.dialog': { const dialog = perms.uiDialog ? sanitizeDialogPayload(p) : null; return dialog ? { kind: 'ui-dialog', dialog, reqId } : null; }
    case 'bus.pub': return perms.busPub && isValidBusPubEvent(p.event) ? { kind: 'bus-pub', event: p.event, payload: p.payload, reqId } : null;
    case 'bus.sub': return perms.busSub && isValidBusSubEvent(p.event) ? { kind: 'bus-sub', event: p.event, reqId } : null;
    case 'bus.unsub': return isValidBusSubEvent(p.event) ? { kind: 'bus-unsub', event: p.event, reqId } : null;
    case 'error': { const error = sanitizeErrorReport(p); return error ? { kind: 'error', error, reqId } : null; }
    default: return null;
  }
}

export function interpretFrameMessage(data: unknown, frameId: string, perms: BridgePerms): FrameAction | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.id !== frameId) return null;
  if (d.proto === BRIDGE_PROTO_V2) return interpretV2Envelope(d, perms);
  switch (d.type) {
    case 'starlore-frame-height': { const height = clampHeight(d.height); return height !== null ? { kind: 'height', height } : null; }
    case 'starlore-vars-request': return perms.varsRead ? { kind: 'request', what: 'vars' } : null;
    case 'starlore-session-request': return perms.sessionRead ? { kind: 'request', what: 'session' } : null;
    case 'starlore-world-request': return canReadWorld(perms) ? { kind: 'request', what: 'world' } : null;
    case 'starlore-cast-request': return canReadCast(perms) ? { kind: 'request', what: 'cast' } : null;
    case 'starlore-room-request': return perms.roomRead ? { kind: 'request', what: 'room' } : null;
    case 'starlore-var-set': { const one = sanitizeSingleVar(d.key, d.value); return one && canWriteVarKey(perms, one.key) ? { kind: 'vars-write', patch: { [one.key]: one.value } } : null; }
    case 'starlore-vars-patch': { const raw = sanitizeVarPatch(d.patch); const allowed = raw ? filterAllowedPatch(raw, perms) : null; return allowed ? { kind: 'vars-write', patch: allowed } : null; }
    case 'starlore-directive-send': { const text = typeof d.text === 'string' ? d.text.trim() : ''; return perms.directiveSend && text ? { kind: 'directive', text } : null; }
    case 'starlore-error': { const error = sanitizeErrorReport(d); return error ? { kind: 'error', error } : null; }
    default: return null;
  }
}

/* ── 桥接脚本与文档 ───────────────────────────────────────────── */

export interface BridgeTheme { theme: 'light' | 'dark'; fg: string; muted: string; border: string; surface: string; }

export function buildBridgeScript(frameId: string, perms: BridgePerms, theme: 'light' | 'dark'): string {
  return `<script>
(function() {
  var id = ${JSON.stringify(frameId)}, PROTO = ${JSON.stringify(BRIDGE_PROTO_V2)}, perms = ${JSON.stringify(perms)}, BAD_KEYS = ${JSON.stringify(FORBIDDEN_VAR_KEYS)};
  var cachedVars = {}, cachedWorldState = null, cachedCast = [], cachedTheme = ${JSON.stringify(theme)};
  var cachedRoom = { active: false, phase: null, onlineCount: 0, beat: null };
  var listeners = [], sessionListeners = [], sessionResolvers = [], turnEndListeners = [], themeListeners = [], roomListeners = [];
  var busListeners = {}, rpcSeq = 0, rpcPending = {};${buildErrorCaptureJs(frameId)}
  function safeCall(fn, arg) { try { fn(arg); } catch (e) { reportError('callback', e && e.message ? e.message : e); } }
  function warnPerm(perm, action) { try { console.warn('[Starlore Sandbox] 缺少权限 "' + perm + '"，已拦截 ' + action); } catch(e) {} }
  function cloneJson(v) { try { return JSON.parse(JSON.stringify(v)); } catch(e) { return v; } }
  function okKey(k) { return typeof k === 'string' && k.length > 0 && BAD_KEYS.indexOf(k) < 0; }
  function okVal(v) { return typeof v === 'string' || (typeof v === 'number' && isFinite(v)); }
  function canWriteKey(k) {
    if (!okKey(k)) return false;
    if (perms.varsWrite) return true;
    var ps = perms.varsWritePrefixes || [];
    for (var i = 0; i < ps.length; i++) { if (ps[i] && k.indexOf(ps[i]) === 0) return true; }
    return false;
  }
  function canWorld() { return perms.worldRead !== undefined ? !!perms.worldRead : !!perms.sessionRead; }
  function canCast() { return perms.castRead !== undefined ? !!perms.castRead : !!perms.sessionRead; }
  function subList(list, fn) {
    if (typeof fn !== 'function') return function() {};
    list.push(fn); var active = true;
    return function() { if (!active) return; active = false; var idx = list.indexOf(fn); if (idx >= 0) list.splice(idx, 1); };
  }
  function postV2(type, payload, reqId) {
    var msg = { proto: PROTO, id: id, type: type, payload: payload || {} }; if (reqId) msg.reqId = reqId;
    window.parent.postMessage(msg, '*');
  }
  function rpc(type, payload, timeoutMs) {
    return new Promise(function(resolve, reject) {
      var reqId = 'r' + (++rpcSeq);
      var timer = timeoutMs > 0 ? setTimeout(function() { delete rpcPending[reqId]; reject(new Error('RPC timeout: ' + type)); }, timeoutMs) : null;
      rpcPending[reqId] = function(res) { if (timer) clearTimeout(timer); if (res && res.ok) resolve(res.data); else reject(new Error((res && res.error) || 'rpc_error')); };
      postV2(type, payload, reqId);
    });
  }
  var api = {
    protocol: PROTO,
    permissions: Object.assign({}, perms),
    getTheme: function() { return cachedTheme; },
    onThemeChange: function(fn) { return subList(themeListeners, fn); },
    getVars: function() { if (!perms.varsRead) { warnPerm('vars:read', 'getVars'); return {}; } return Object.assign({}, cachedVars); },
    getVariables: function() { return api.getVars(); },
    setVar: function(key, value) {
      if (!canWriteKey(key)) { warnPerm('vars:write', 'setVar(' + key + ')'); return false; }
      if (!okVal(value)) return false;
      cachedVars[key] = value; postV2('vars.set', { key: key, value: value }); return true;
    },
    setVariable: function(key, value) { return api.setVar(key, value); },
    updateVars: function(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
      var clean = {}, n = 0;
      Object.keys(patch).forEach(function(k) { if (canWriteKey(k) && okVal(patch[k])) { clean[k] = patch[k]; n++; } });
      if (!n) { warnPerm('vars:write', 'updateVars'); return false; }
      Object.assign(cachedVars, clean); postV2('vars.patch', { patch: clean }); return true;
    },
    onVarsChange: function(fn) { return subList(listeners, fn); },
    getSessionInfo: function(fn) {
      if (!perms.sessionRead) { warnPerm('session:read', 'getSessionInfo'); return Promise.resolve(null); }
      if (typeof fn === 'function') sessionListeners.push(fn);
      return new Promise(function(resolve) { sessionResolvers.push(resolve); postV2('session.get'); });
    },
    getWorldState: function() { if (!canWorld()) { warnPerm('world:read', 'getWorldState'); return null; } return cloneJson(cachedWorldState); },
    getCast: function() { if (!canCast()) { warnPerm('cast:read', 'getCast'); return []; } return cloneJson(cachedCast); },
    getRoomInfo: function() { if (!perms.roomRead) { warnPerm('room:read', 'getRoomInfo'); return null; } return cloneJson(cachedRoom); },
    onRoomChange: function(fn) { if (!perms.roomRead) { warnPerm('room:read', 'onRoomChange'); return function() {}; } return subList(roomListeners, fn); },
    onTurnEnd: function(fn) { if (!perms.sessionRead) { warnPerm('session:read', 'onTurnEnd'); return function() {}; } return subList(turnEndListeners, fn); },
    sendDirective: function(text) {
      if (!perms.directiveSend) { warnPerm('directive:send', 'sendDirective'); return false; }
      if (typeof text !== 'string' || !text.trim()) return false;
      postV2('directive.send', { text: text.trim() }); return true;
    },
    triggerSlash: function(cmd) { return api.sendDirective(cmd); },
    storageGet: function(key) { if (!perms.storageRead) { warnPerm('storage:read', 'storageGet'); return Promise.resolve(undefined); } return rpc('storage.get', { key: key }, 15000); },
    storageSet: function(key, value) { if (!perms.storageWrite) { warnPerm('storage:write', 'storageSet'); return Promise.resolve(false); } return rpc('storage.set', { key: key, value: value }, 15000).then(function() { return true; }); },
    storageDelete: function(key) { if (!perms.storageWrite) { warnPerm('storage:write', 'storageDelete'); return Promise.resolve(false); } return rpc('storage.delete', { key: key }, 15000).then(function() { return true; }); },
    toast: function(message, tone) { if (!perms.uiToast) { warnPerm('ui:toast', 'toast'); return Promise.resolve(false); } return rpc('ui.toast', { message: message, tone: tone || 'info' }, 15000).then(function() { return true; }); },
    dialog: function(options) {
      if (!perms.uiDialog) { warnPerm('ui:dialog', 'dialog'); return Promise.resolve({ confirmed: false }); }
      return rpc('ui.dialog', typeof options === 'string' ? { mode: 'confirm', message: options } : (options || {}), 120000);
    },
    busPublish: function(event, payload) { if (!perms.busPub) { warnPerm('bus:pub', 'busPublish'); return false; } if (typeof event !== 'string' || event.indexOf('ext:') !== 0) return false; postV2('bus.pub', { event: event, payload: payload }); return true; },
    busSubscribe: function(event, fn) {
      if (!perms.busSub) { warnPerm('bus:sub', 'busSubscribe'); return function() {}; }
      if (typeof event !== 'string' || typeof fn !== 'function') return function() {};
      var arr = busListeners[event] || (busListeners[event] = []); if (arr.length === 0) postV2('bus.sub', { event: event }); arr.push(fn);
      var active = true;
      return function() { if (!active) return; active = false; var idx = arr.indexOf(fn); if (idx >= 0) arr.splice(idx, 1); if (arr.length === 0) { delete busListeners[event]; postV2('bus.unsub', { event: event }); } };
    }
  };
  api.storage = { get: api.storageGet, set: api.storageSet, delete: api.storageDelete };
  api.ui = { toast: api.toast, dialog: api.dialog };
  api.bus = { pub: api.busPublish, sub: api.busSubscribe };
  window.Starlore = api;
  if (typeof window.getVariables !== 'function') window.getVariables = api.getVariables;
  if (typeof window.triggerSlash !== 'function') window.triggerSlash = api.triggerSlash;
  window.addEventListener('message', function(ev) {
    var d = ev.data; if (!d || d.id !== id) return;
    if (d.proto === PROTO && d.type === 'rpc.reply' && d.reqId && rpcPending[d.reqId]) { var done = rpcPending[d.reqId]; delete rpcPending[d.reqId]; done(d.payload); return; }
    if (d.proto === PROTO && d.type === 'bus.event' && d.payload) { (busListeners[d.payload.event] || []).slice().forEach(function(fn) { safeCall(fn, cloneJson(d.payload.data)); }); return; }
    var t = d.type;
    if (t === 'starlore-vars-sync') { cachedVars = d.variables || {}; listeners.slice().forEach(function(fn) { safeCall(fn, Object.assign({}, cachedVars)); }); }
    else if (t === 'starlore-session-sync') { var info = d.info || {}; sessionListeners.slice().forEach(function(fn) { safeCall(fn, Object.assign({}, info)); }); while (sessionResolvers.length) safeCall(sessionResolvers.shift(), Object.assign({}, info)); }
    else if (t === 'starlore-world-sync') { cachedWorldState = d.worldState || null; }
    else if (t === 'starlore-cast-sync') { cachedCast = d.cast || []; }
    else if (t === 'starlore-room-sync') { cachedRoom = d.room || cachedRoom; roomListeners.slice().forEach(function(fn) { safeCall(fn, cloneJson(cachedRoom)); }); }
    else if (t === 'starlore-turn-end') { var turn = d.turn || {}; turnEndListeners.slice().forEach(function(fn) { safeCall(fn, cloneJson(turn)); }); }
    else if (t === 'starlore-theme-sync') {
      cachedTheme = d.theme || 'dark'; var root = document.documentElement;
      if (root && root.style) {
        root.style.colorScheme = cachedTheme;
        if (d.fg) root.style.setProperty('--fg', d.fg); if (d.muted) root.style.setProperty('--fg-muted', d.muted);
        if (d.border) root.style.setProperty('--border', d.border); if (d.surface) root.style.setProperty('--surface', d.surface);
      }
      themeListeners.slice().forEach(function(fn) { safeCall(fn, cachedTheme); });
    }
  });
  function postHeight() { postV2('frame.height', { height: Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0) }); }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(postHeight).observe(document.documentElement);
  window.addEventListener('load', function() { postHeight(); ['vars.get', 'world.get', 'cast.get', 'room.get'].forEach(function(w) { postV2(w); }); });
  setTimeout(postHeight, 50); setTimeout(postHeight, 250);
})();
</script>`;
}

export function buildSandboxDocument(p: { html: string; csp: string; bridge: string; tokens: BridgeTheme }): string {
  const { html, csp, bridge, tokens } = p;
  if (/<html[\s>]/i.test(html)) {
    const withCsp = injectSandboxCsp(html, csp);
    return /<\/body>/i.test(withCsp) ? withCsp.replace(/<\/body>/i, () => `${bridge}</body>`) : `${withCsp}${bridge}`;
  }
  return `<!doctype html><html><head><meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="${csp}" /><meta name="viewport" content="width=device-width,initial-scale=1" /><style>:root{color-scheme:${tokens.theme};--fg:${tokens.fg};--fg-muted:${tokens.muted};--border:${tokens.border};--surface:${tokens.surface}}*{box-sizing:border-box}html,body{margin:0;padding:0;background:transparent;color:var(--fg);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:13.5px;line-height:1.55;overflow-x:auto}</style></head><body>${html}${bridge}</body></html>`;
}
