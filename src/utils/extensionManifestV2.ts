/**
 * 扩展 Manifest v2 规范与权限模型（纯逻辑，零 DOM 依赖）。
 *
 * - 兼容 v1 `StarloreExtension` 自动升级到 v2（不修改 src/types/index.ts 老类型）；
 * - 细分权限：`vars:write:<prefix>` 前缀作用域、`storage:read/write`、`world:read`、`cast:read`、
 *   `ui:toast`、`ui:dialog`、`bus:pub`/`bus:sub`；
 * - 提供 `diffExtensionPermissions(prev, next)` 检测升级时新增敏感权限，防静默提权；
 * - 提供 `isVarWriteAllowed(perms, key)` 统一执行变量写入作用域校验。
 */
import type { StarloreExtension } from '../types/index.ts';

export const EXTENSION_MANIFEST_VERSION = 2 as const;

export const EXTENSION_MOUNT_SLOTS = ['side-panel', 'composer-bar', 'message-footer'] as const;
export type ExtensionMountSlot = (typeof EXTENSION_MOUNT_SLOTS)[number];

export const EXTENSION_MOUNT_SLOT_LABELS: Record<ExtensionMountSlot, string> = {
  'side-panel': '本场档案侧栏',
  'composer-bar': '输入栏上方',
  'message-footer': '消息底部',
};

export const ALL_STATIC_PERMISSIONS_V2 = [
  'vars:read',
  'vars:write',
  'storage:read',
  'storage:write',
  'session:read',
  'world:read',
  'cast:read',
  'room:read',
  'directive:send',
  'ui:toast',
  'ui:dialog',
  'bus:pub',
  'bus:sub',
] as const;

export type StaticExtensionPermissionV2 = (typeof ALL_STATIC_PERMISSIONS_V2)[number];
export type ScopedVarWritePermission = `vars:write:${string}`;
export type ExtensionPermissionV2 = StaticExtensionPermissionV2 | ScopedVarWritePermission;

export interface ExtensionManifestV2 {
  manifestVersion: 2;
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  /** 主挂载槽位（兼容 v1 的单槽位字段） */
  mount: ExtensionMountSlot;
  /** 可选多槽位声明 */
  slots?: ExtensionMountSlot[];
  enabled: boolean;
  permissions: ExtensionPermissionV2[];
  html: string;
  updatedAt: number;
}

export interface PermissionMetaV2 {
  label: string;
  desc: string;
  sensitive: boolean;
}

export const PERMISSION_LABELS_V2: Record<StaticExtensionPermissionV2, PermissionMetaV2> = {
  'vars:read': { label: '读取变量', desc: '读取当前存档的 MVU 变量与好感度状态', sensitive: false },
  'vars:write': { label: '修改变量', desc: '写入或更新当前存档的任意变量', sensitive: true },
  'storage:read': { label: '读取私有存储', desc: '读取该扩展在独立 IndexedDB 中的私有键值', sensitive: false },
  'storage:write': { label: '写入私有存储', desc: '写入或删除该扩展私有 KV 数据（单扩展上限 256 KB）', sensitive: true },
  'session:read': { label: '读取会话摘要', desc: '获取当前角色名、面具名与消息条数（不含 API Key）', sensitive: false },
  'world:read': { label: '读取世界状态', desc: '读取只读世界状态快照（时间/天气/地点/在场角色）', sensitive: false },
  'cast:read': { label: '读取登场角色', desc: '读取只读登场角色列表（id/name/tagline）', sensitive: false },
  'room:read': { label: '读取房间状态', desc: '读取公开联机房间状态（不含私密剧情内容）', sensitive: false },
  'directive:send': { label: '发送旁白指令', desc: '允许扩展主动触发剧情旁白（受 1 次 / 3 秒频控）', sensitive: true },
  'ui:toast': { label: '显示轻提示', desc: '在扩展区域显示非阻塞提示消息', sensitive: false },
  'ui:dialog': { label: '弹出确认/输入框', desc: '请求宿主展示模态确认或输入弹窗（替代被禁的 prompt）', sensitive: true },
  'bus:pub': { label: '发布扩展事件', desc: '向 ext:* 命名空间广播消息供其他扩展协作', sensitive: true },
  'bus:sub': { label: '订阅事件', desc: '订阅受控宿主事件或 ext:* 扩展事件', sensitive: false },
};

const STATIC_PERM_SET = new Set<string>(ALL_STATIC_PERMISSIONS_V2);
const SLOT_SET = new Set<string>(EXTENSION_MOUNT_SLOTS);
const SCOPED_VAR_PREFIX_RE = /^vars:write:([a-zA-Z0-9_.:-]{1,64})$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidVarPrefix(prefix: string): boolean {
  return (
    prefix.length > 0 &&
    prefix.length <= 64 &&
    /^[a-zA-Z0-9_.:-]+$/.test(prefix) &&
    !prefix.includes('..') &&
    !FORBIDDEN_KEYS.has(prefix)
  );
}

export function isValidPermissionV2(raw: unknown): raw is ExtensionPermissionV2 {
  if (typeof raw !== 'string') return false;
  if (STATIC_PERM_SET.has(raw)) return true;
  const m = SCOPED_VAR_PREFIX_RE.exec(raw);
  return Boolean(m && isValidVarPrefix(m[1]));
}

export function isScopedVarWritePermission(perm: string): perm is ScopedVarWritePermission {
  if (!perm.startsWith('vars:write:')) return false;
  return isValidVarPrefix(perm.slice('vars:write:'.length));
}

export function extractVarWritePrefixes(perms: readonly string[]): string[] {
  const prefixes: string[] = [];
  for (const p of perms) {
    if (isScopedVarWritePermission(p)) {
      prefixes.push(p.slice('vars:write:'.length));
    }
  }
  return Array.from(new Set(prefixes));
}

export function normalizePermissionsV2(raw: unknown): ExtensionPermissionV2[] {
  if (!Array.isArray(raw)) return ['vars:read'];
  const list = raw.filter((p): p is ExtensionPermissionV2 => isValidPermissionV2(p));
  return list.length > 0 ? Array.from(new Set(list)) : ['vars:read'];
}

export function normalizeMountSlot(raw: unknown): ExtensionMountSlot {
  return typeof raw === 'string' && SLOT_SET.has(raw) ? (raw as ExtensionMountSlot) : 'side-panel';
}

export function normalizeMountSlots(rawSlots: unknown, fallbackMount: unknown): ExtensionMountSlot[] {
  const primary = normalizeMountSlot(fallbackMount);
  if (!Array.isArray(rawSlots) || rawSlots.length === 0) return [primary];
  const valid = rawSlots.filter(
    (s): s is ExtensionMountSlot => typeof s === 'string' && SLOT_SET.has(s)
  );
  return valid.length > 0 ? Array.from(new Set(valid)) : [primary];
}

export function getExtensionSlots(
  ext: { mount?: unknown; slots?: unknown } | null | undefined
): ExtensionMountSlot[] {
  if (!ext) return ['side-panel'];
  return normalizeMountSlots(ext.slots, ext.mount);
}

/** 校验某扩展是否被允许写入指定变量键（支持 `vars:write` 全量与 `vars:write:<prefix>` 前缀作用域）。 */
export function isVarWriteAllowed(perms: readonly string[] | undefined, key: string): boolean {
  if (!Array.isArray(perms) || typeof key !== 'string' || key.length === 0) return false;
  if (FORBIDDEN_KEYS.has(key)) return false;
  if (perms.includes('vars:write')) return true;
  for (const p of perms) {
    if (!isScopedVarWritePermission(p)) continue;
    const prefix = p.slice('vars:write:'.length);
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

export function hasAnyVarWritePermission(perms: readonly string[] | undefined): boolean {
  if (!Array.isArray(perms)) return false;
  return perms.includes('vars:write') || perms.some((p) => isScopedVarWritePermission(p));
}

export function isSensitivePermissionV2(perm: ExtensionPermissionV2): boolean {
  if (isScopedVarWritePermission(perm)) return true;
  const meta = PERMISSION_LABELS_V2[perm as StaticExtensionPermissionV2];
  return meta ? meta.sensitive : false;
}

export function describePermissionV2(perm: string): PermissionMetaV2 {
  if (isScopedVarWritePermission(perm)) {
    const prefix = perm.slice('vars:write:'.length);
    return {
      label: `修改变量 (${prefix}*)`,
      desc: `仅允许写入以 "${prefix}" 开头的变量键`,
      sensitive: true,
    };
  }
  const meta = PERMISSION_LABELS_V2[perm as StaticExtensionPermissionV2];
  return meta ?? { label: perm, desc: '未知权限', sensitive: true };
}

/** 判断 next 中的权限是否已被 prev 覆盖（含 `vars:write` 覆盖所有 `vars:write:<prefix>`）。 */
function isCoveredBy(prev: readonly ExtensionPermissionV2[], perm: ExtensionPermissionV2): boolean {
  if (prev.includes(perm)) return true;
  if (isScopedVarWritePermission(perm)) {
    if (prev.includes('vars:write')) return true;
    const nextPrefix = perm.slice('vars:write:'.length);
    return prev.some(
      (p) => isScopedVarWritePermission(p) && nextPrefix.startsWith(p.slice('vars:write:'.length))
    );
  }
  return false;
}

export interface ExtensionPermissionDiff {
  added: ExtensionPermissionV2[];
  removed: ExtensionPermissionV2[];
  /** 新增且未被旧权限覆盖的敏感权限 */
  addedSensitive: ExtensionPermissionV2[];
  /** 是否存在提权风险（升级确认弹窗据此触发） */
  escalated: boolean;
}

/**
 * 对比升级前后的权限列表，识别新增敏感权限与作用域放宽，防止静默提权。
 */
export function diffExtensionPermissions(
  prev: readonly string[] | undefined,
  next: readonly string[] | undefined
): ExtensionPermissionDiff {
  const prevNorm = Array.isArray(prev)
    ? Array.from(new Set(prev.filter((p): p is ExtensionPermissionV2 => isValidPermissionV2(p))))
    : [];
  const nextNorm = Array.isArray(next)
    ? Array.from(new Set(next.filter((p): p is ExtensionPermissionV2 => isValidPermissionV2(p))))
    : [];

  const added = nextNorm.filter((p) => !prevNorm.includes(p));
  const removed = prevNorm.filter((p) => !nextNorm.includes(p));
  const addedSensitive = added.filter(
    (p) => isSensitivePermissionV2(p) && !isCoveredBy(prevNorm, p)
  );

  return {
    added,
    removed,
    addedSensitive,
    escalated: addedSensitive.length > 0,
  };
}

/**
 * 将 v1 `StarloreExtension` 或 v2 Manifest 统一规范化为 `ExtensionManifestV2`。
 * - v1 扩展（`manifestVersion !== 2`）若声明了 `session:read`，自动补齐 `world:read` 与 `cast:read` 保持向后兼容；
 * - v2 扩展严格保留其声明的细粒度权限，不做自动扩权。
 */
export function normalizeExtensionManifest(
  ext: Partial<StarloreExtension> & Record<string, unknown>
): ExtensionManifestV2 {
  const isV2 = ext.manifestVersion === 2;
  const rawPerms = normalizePermissionsV2(ext.permissions);
  let permissions: ExtensionPermissionV2[] = rawPerms;

  if (!isV2 && rawPerms.includes('session:read')) {
    const expanded = new Set<ExtensionPermissionV2>(rawPerms);
    expanded.add('world:read');
    expanded.add('cast:read');
    permissions = Array.from(expanded);
  }

  const slots = normalizeMountSlots(ext.slots, ext.mount);
  const primaryMount = slots[0] ?? 'side-panel';

  return {
    manifestVersion: EXTENSION_MANIFEST_VERSION,
    id: typeof ext.id === 'string' && ext.id.trim() ? ext.id.trim() : '',
    name: typeof ext.name === 'string' && ext.name.trim() ? ext.name.trim() : '未命名扩展',
    version: typeof ext.version === 'string' && ext.version.trim() ? ext.version.trim() : '1.0.0',
    description: typeof ext.description === 'string' ? ext.description : '',
    author: typeof ext.author === 'string' && ext.author.trim() ? ext.author.trim() : undefined,
    mount: primaryMount,
    ...(slots.length > 1 || Array.isArray(ext.slots) ? { slots } : {}),
    enabled: typeof ext.enabled === 'boolean' ? ext.enabled : true,
    permissions,
    html: typeof ext.html === 'string' ? ext.html : '',
    updatedAt: typeof ext.updatedAt === 'number' && Number.isFinite(ext.updatedAt) ? ext.updatedAt : Date.now(),
  };
}

/* ── Bridge v2 权限与协议清洗辅助（纯函数） ──────────────────────── */

export const DIRECTIVE_MIN_INTERVAL_MS = 3000;
export const EXT_BUS_PUB_PREFIX = 'ext:';
export const EXT_BUS_ALLOWED_HOST_EVENTS = [
  'turn:end',
  'session:changed',
  'message:appended',
  'vars:updated',
  'world:updated',
] as const;

export type ExtBusHostEvent = (typeof EXT_BUS_ALLOWED_HOST_EVENTS)[number];
const HOST_BUS_EVENT_SET = new Set<string>(EXT_BUS_ALLOWED_HOST_EVENTS);

export function isValidBusPubEvent(event: unknown): event is string {
  return (
    typeof event === 'string' &&
    event.startsWith(EXT_BUS_PUB_PREFIX) &&
    event.length > EXT_BUS_PUB_PREFIX.length &&
    event.length <= 64 &&
    /^[a-zA-Z0-9_.:-]+$/.test(event)
  );
}

export function isValidBusSubEvent(event: unknown): event is string {
  if (typeof event !== 'string') return false;
  return HOST_BUS_EVENT_SET.has(event) || isValidBusPubEvent(event);
}

export interface DirectiveRateLimiter {
  tryAcquire(now?: number): { allowed: true } | { allowed: false; retryAfterMs: number };
  reset(): void;
}

/** 旁白指令限流器：默认 1 次 / 3 秒，防止扩展循环刷屏触发 LLM 调用。 */
export function createDirectiveRateLimiter(
  intervalMs: number = DIRECTIVE_MIN_INTERVAL_MS
): DirectiveRateLimiter {
  let lastSentAt: number | null = null;
  return {
    tryAcquire(now: number = Date.now()) {
      if (lastSentAt !== null) {
        const elapsed = now - lastSentAt;
        if (elapsed >= 0 && elapsed < intervalMs) {
          return { allowed: false, retryAfterMs: intervalMs - elapsed };
        }
      }
      lastSentAt = now;
      return { allowed: true };
    },
    reset() {
      lastSentAt = null;
    },
  };
}

export const TOAST_TONES = ['info', 'success', 'warn', 'danger'] as const;
export type ToastTone = (typeof TOAST_TONES)[number];

export interface ToastPayload {
  message: string;
  tone: ToastTone;
}

export function sanitizeToastPayload(raw: unknown): ToastPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const message = typeof r.message === 'string' ? r.message.trim().slice(0, 200) : '';
  if (!message) return null;
  const tone = TOAST_TONES.find((t) => t === r.tone) ?? 'info';
  return { message, tone };
}

export type DialogMode = 'alert' | 'confirm' | 'prompt';

export interface DialogPayload {
  mode: DialogMode;
  title: string;
  message: string;
  defaultValue?: string;
  placeholder?: string;
}

export function sanitizeDialogPayload(raw: unknown): DialogPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const mode: DialogMode = r.mode === 'alert' || r.mode === 'confirm' || r.mode === 'prompt' ? r.mode : 'confirm';
  const title = (typeof r.title === 'string' ? r.title.trim() : '').slice(0, 60) || '扩展提示';
  const message = typeof r.message === 'string' ? r.message.trim().slice(0, 400) : '';
  if (!message) return null;
  const defaultValue = typeof r.defaultValue === 'string' ? r.defaultValue.slice(0, 500) : undefined;
  const placeholder = typeof r.placeholder === 'string' ? r.placeholder.slice(0, 100) : undefined;
  return { mode, title, message, defaultValue, placeholder };
}

export function sanitizeKvKey(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= 256 ? raw : null;
}

export interface BridgePerms {
  varsRead: boolean;
  varsWrite: boolean;
  sessionRead: boolean;
  directiveSend: boolean;
  roomRead: boolean;
  varsWritePrefixes?: string[];
  storageRead?: boolean;
  storageWrite?: boolean;
  worldRead?: boolean;
  castRead?: boolean;
  uiToast?: boolean;
  uiDialog?: boolean;
  busPub?: boolean;
  busSub?: boolean;
}

/** 从权限列表派生 Bridge v1/v2 权限标志（v1 `session:read` 自动保留 `worldRead`/`castRead` 兼容）。 */
export function buildBridgePerms(permissions: readonly string[] | undefined, manifestVersion?: number): BridgePerms {
  const list = Array.isArray(permissions) ? permissions : [];
  const has = (p: string) => list.includes(p);
  const isV2 = manifestVersion === 2;
  const sessionRead = has('session:read');
  return {
    varsRead: has('vars:read'),
    varsWrite: has('vars:write'),
    varsWritePrefixes: extractVarWritePrefixes(list),
    storageRead: has('storage:read'),
    storageWrite: has('storage:write'),
    sessionRead,
    worldRead: has('world:read') || (!isV2 && sessionRead),
    castRead: has('cast:read') || (!isV2 && sessionRead),
    directiveSend: has('directive:send'),
    roomRead: has('room:read'),
    uiToast: has('ui:toast'),
    uiDialog: has('ui:dialog'),
    busPub: has('bus:pub'),
    busSub: has('bus:sub'),
  };
}

export function canWriteVarKey(perms: BridgePerms, key: string): boolean {
  if (!key || FORBIDDEN_KEYS.has(key)) return false;
  if (perms.varsWrite) return true;
  if (!Array.isArray(perms.varsWritePrefixes) || perms.varsWritePrefixes.length === 0) return false;
  return perms.varsWritePrefixes.some((prefix) => prefix.length > 0 && key.startsWith(prefix));
}

