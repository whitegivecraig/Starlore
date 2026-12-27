/**
 * 可选 ToolHook 与 Webhook / MCP-lite 桥接接口（纯逻辑，零 DOM 依赖，零副作用）。
 *
 * - 首屏 0 B：默认不被入口 chunk 引入，模块加载时为空注册表、零副作用；
 * - 超时与异常隔离：任何 ToolHook 抛错、reject 或超时均收敛为 ToolHookResult；
 * - Webhook / MCP-lite 桥接默认关闭，强制 HTTPS 或 loopback，禁止默认附带
 *   API Key 或全量存档，仅发送显式授权的最小字段集合。
 */

export const DEFAULT_TOOL_HOOK_TIMEOUT_MS = 5_000;
export const MIN_TOOL_HOOK_TIMEOUT_MS = 10;
export const MAX_TOOL_HOOK_TIMEOUT_MS = 60_000;

export type ToolHookJsonSchema = Record<string, unknown>;

export interface ToolHookContext {
  sessionId?: string;
  signal?: AbortSignal;
  meta?: Record<string, unknown>;
}

export interface ToolHook {
  name: string;
  description: string;
  inputSchema: ToolHookJsonSchema;
  timeoutMs?: number;
  invoke(args: Record<string, unknown>, ctx: ToolHookContext): Promise<unknown> | unknown;
}

export interface ToolHookDescriptor {
  name: string;
  description: string;
  inputSchema: ToolHookJsonSchema;
  timeoutMs?: number;
}

export type ToolHookErrorCode = 'NOT_FOUND' | 'INVALID_ARGS' | 'TIMEOUT' | 'THROW' | 'DISABLED';

export type ToolHookResult =
  | { ok: true; data: unknown; durationMs: number }
  | { ok: false; code: ToolHookErrorCode; error: string; durationMs: number };

export interface InvokeToolHookOptions {
  timeoutMs?: number;
}

export interface ToolHookRegistry {
  register(hook: ToolHook): () => void;
  unregister(name: string): boolean;
  list(): ToolHookDescriptor[];
  has(name: string): boolean;
  invoke(
    name: string,
    args?: Record<string, unknown>,
    ctx?: ToolHookContext,
    options?: InvokeToolHookOptions
  ): Promise<ToolHookResult>;
  clear(): void;
}

const TOOL_NAME_RE = /^[a-zA-Z0-9_.:-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 无论是否列入 allowedFields，默认禁止经 Webhook 外发的敏感字段名（小写） */
const SENSITIVE_FIELDS = new Set([
  'apikey', 'api_key', 'api-key', 'authorization', 'proxy-authorization',
  'token', 'access_token', 'refresh_token', 'secret', 'password',
  'cookie', 'set-cookie', 'x-api-key', 'bearer',
  'fullsave', 'full_save', 'persistedstate', 'persisted_state',
  'synckey', 'sync_key', 'roomkey', 'room_key',
]);

const SENSITIVE_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'x-api-key', 'cookie', 'set-cookie',
]);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const clampTimeoutMs = (raw: number | undefined): number =>
  typeof raw !== 'number' || !Number.isFinite(raw)
    ? DEFAULT_TOOL_HOOK_TIMEOUT_MS
    : Math.min(MAX_TOOL_HOOK_TIMEOUT_MS, Math.max(MIN_TOOL_HOOK_TIMEOUT_MS, Math.round(raw)));

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isBlockedField = (key: string): boolean =>
  FORBIDDEN_KEYS.has(key) || SENSITIVE_FIELDS.has(key.toLowerCase());

const errorMessage = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : String(error || '未知错误');

function createLinkedTimeoutSignal(parent: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  let timedOut = false;
  let onParentAbort: (() => void) | undefined;
  if (parent) {
    if (parent.aborted) {
      controller.abort(parent.reason);
    } else {
      onParentAbort = () => controller.abort(parent.reason);
      parent.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`timeout after ${timeoutMs}ms`));
  }, timeoutMs);
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (parent && onParentAbort) parent.removeEventListener('abort', onParentAbort);
    },
  };
}

function validateToolHook(hook: ToolHook): void {
  if (!hook || typeof hook !== 'object') throw new Error('ToolHook 必须是对象');
  if (typeof hook.name !== 'string' || !TOOL_NAME_RE.test(hook.name)) {
    throw new Error(`非法 ToolHook 名称：${String(hook.name)}`);
  }
  if (typeof hook.description !== 'string' || !hook.description.trim()) {
    throw new Error(`ToolHook "${hook.name}" 缺少 description`);
  }
  if (!isPlainRecord(hook.inputSchema)) {
    throw new Error(`ToolHook "${hook.name}" 的 inputSchema 必须是对象`);
  }
  if (typeof hook.invoke !== 'function') {
    throw new Error(`ToolHook "${hook.name}" 缺少 invoke 函数`);
  }
}

class ToolHookTimeoutError extends Error {
  constructor(name: string, timeoutMs: number) {
    super(`ToolHook "${name}" 执行超时（${timeoutMs}ms）`);
    this.name = 'ToolHookTimeoutError';
  }
}

export function createToolHookRegistry(): ToolHookRegistry {
  const hooks = new Map<string, ToolHook>();

  return {
    register(hook: ToolHook): () => void {
      validateToolHook(hook);
      hooks.set(hook.name, hook);
      return () => {
        if (hooks.get(hook.name) === hook) hooks.delete(hook.name);
      };
    },

    unregister: (name: string): boolean => hooks.delete(name),

    list: (): ToolHookDescriptor[] =>
      [...hooks.values()].map((h) => ({
        name: h.name,
        description: h.description,
        inputSchema: { ...h.inputSchema },
        ...(typeof h.timeoutMs === 'number' ? { timeoutMs: clampTimeoutMs(h.timeoutMs) } : {}),
      })),

    has: (name: string): boolean => hooks.has(name),

    async invoke(name, args = {}, ctx = {}, options = {}): Promise<ToolHookResult> {
      const start = Date.now();
      const hook = hooks.get(name);
      if (!hook) {
        return { ok: false, code: 'NOT_FOUND', error: `未注册 ToolHook：${name}`, durationMs: Date.now() - start };
      }
      if (!isPlainRecord(args)) {
        return { ok: false, code: 'INVALID_ARGS', error: `ToolHook "${name}" 参数必须为键值对象`, durationMs: Date.now() - start };
      }

      const timeoutMs = clampTimeoutMs(options.timeoutMs ?? hook.timeoutMs);
      const linked = createLinkedTimeoutSignal(ctx.signal, timeoutMs);
      let onAbort: (() => void) | undefined;

      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          onAbort = () => {
            if (linked.isTimedOut()) reject(new ToolHookTimeoutError(name, timeoutMs));
          };
          linked.signal.addEventListener('abort', onAbort, { once: true });
        });
        const execution = Promise.resolve().then(() => hook.invoke({ ...args }, { ...ctx, signal: linked.signal }));
        const data = await Promise.race([execution, timeoutPromise]);
        return { ok: true, data, durationMs: Date.now() - start };
      } catch (error) {
        const code: ToolHookErrorCode = error instanceof ToolHookTimeoutError ? 'TIMEOUT' : 'THROW';
        return { ok: false, code, error: errorMessage(error), durationMs: Date.now() - start };
      } finally {
        if (onAbort) linked.signal.removeEventListener('abort', onAbort);
        linked.cleanup();
      }
    },

    clear: () => hooks.clear(),
  };
}

/** 全局默认空注册表（零副作用） */
export const toolHookRegistry: ToolHookRegistry = createToolHookRegistry();

export const registerToolHook = (hook: ToolHook): (() => void) => toolHookRegistry.register(hook);
export const unregisterToolHook = (name: string): boolean => toolHookRegistry.unregister(name);
export const listToolHooks = (): ToolHookDescriptor[] => toolHookRegistry.list();
export const invokeToolHook = (
  name: string,
  args?: Record<string, unknown>,
  ctx?: ToolHookContext,
  options?: InvokeToolHookOptions
): Promise<ToolHookResult> => toolHookRegistry.invoke(name, args, ctx, options);

/* ── 默认关闭的 Webhook / MCP-lite 桥接 ─────────────────────────── */

/** 校验桥接目标地址：仅允许 HTTPS 或 loopback（localhost / 127.0.0.1 / ::1），禁止内嵌账密 */
export function isAllowedWebhookUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

function sanitizeNestedValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNestedValue(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isBlockedField(k)) continue;
      const cleaned = sanitizeNestedValue(v, depth + 1);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return undefined;
}

/** 仅提取显式授权的顶层最小字段，并递归剔除敏感键与原型污染键 */
export function pickAuthorizedWebhookFields(
  payload: Record<string, unknown>,
  allowedFields: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (typeof field !== 'string' || !field || isBlockedField(field)) continue;
    if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
    const cleaned = sanitizeNestedValue(payload[field]);
    if (cleaned !== undefined) out[field] = cleaned;
  }
  return out;
}

function buildWebhookHeaders(
  rawHeaders: Record<string, string> | undefined,
  explicitAuthHeaders: boolean
): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!rawHeaders) return headers;
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof v !== 'string') continue;
    if (!explicitAuthHeaders && SENSITIVE_HEADERS.has(k.toLowerCase())) continue;
    headers[k] = v;
  }
  return headers;
}

export interface WebhookBridgeConfig {
  /** 桥接名称（作为 ToolHook name 使用） */
  name: string;
  description?: string;
  /** 目标 HTTPS 或 loopback URL */
  endpoint: string;
  /** 是否启用，默认 false（关闭状态绝不发起网络请求） */
  enabled?: boolean;
  /** 显式授权外发的最小字段白名单（默认空数组，绝不发送全量存档） */
  allowedFields?: readonly string[];
  inputSchema?: ToolHookJsonSchema;
  timeoutMs?: number;
  /** 额外请求头；默认剥离 Authorization / X-API-Key / Cookie */
  headers?: Record<string, string>;
  /** 仅显式开启时才允许透传敏感认证头（默认 false，不读主站 API Key） */
  explicitAuthHeaders?: boolean;
  fetchImpl?: typeof fetch;
}

export interface WebhookBridgeResponse {
  ok: boolean;
  status?: number;
  data?: unknown;
  code?: 'DISABLED' | 'INSECURE_URL' | 'TIMEOUT' | 'HTTP_ERROR' | 'NETWORK_ERROR';
  error?: string;
}

export interface WebhookBridge {
  readonly name: string;
  readonly endpoint: string;
  readonly enabled: boolean;
  readonly allowedFields: readonly string[];
  call(payload: Record<string, unknown>, ctx?: ToolHookContext): Promise<WebhookBridgeResponse>;
  asToolHook(): ToolHook;
}

export function createWebhookBridge(config: WebhookBridgeConfig): WebhookBridge {
  if (!config || typeof config !== 'object') throw new Error('WebhookBridge 配置必须是对象');
  if (!TOOL_NAME_RE.test(config.name)) throw new Error(`非法 WebhookBridge 名称：${String(config.name)}`);
  const endpoint = typeof config.endpoint === 'string' ? config.endpoint.trim() : '';
  if (!isAllowedWebhookUrl(endpoint)) {
    throw new Error('WebhookBridge 仅允许 HTTPS 或 loopback（localhost / 127.0.0.1 / ::1）地址，且禁止内嵌凭证');
  }

  const enabled = config.enabled === true;
  const timeoutMs = clampTimeoutMs(config.timeoutMs);
  const explicitAuthHeaders = config.explicitAuthHeaders === true;
  const allowedFields = Object.freeze(
    (config.allowedFields ?? []).filter((f) => typeof f === 'string' && f.length > 0 && !isBlockedField(f))
  );
  const description = config.description?.trim() || `Webhook / MCP-lite 桥接：${config.name}`;
  const inputSchema: ToolHookJsonSchema = config.inputSchema
    ? { ...config.inputSchema }
    : { type: 'object', properties: {} };

  const call = async (payload: Record<string, unknown>, ctx: ToolHookContext = {}): Promise<WebhookBridgeResponse> => {
    if (!enabled) {
      return { ok: false, code: 'DISABLED', error: `WebhookBridge "${config.name}" 默认关闭，需显式启用后才能调用` };
    }
    if (!isAllowedWebhookUrl(endpoint)) {
      return { ok: false, code: 'INSECURE_URL', error: 'WebhookBridge 目标地址不安全' };
    }
    const fetchFn = config.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      return { ok: false, code: 'NETWORK_ERROR', error: '当前运行环境不支持 fetch' };
    }

    const safeArgs = isPlainRecord(payload) ? pickAuthorizedWebhookFields(payload, allowedFields) : {};
    const body = JSON.stringify({
      tool: config.name,
      args: safeArgs,
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    });
    const headers = buildWebhookHeaders(config.headers, explicitAuthHeaders);
    const linked = createLinkedTimeoutSignal(ctx.signal, timeoutMs);

    try {
      const response = await fetchFn(endpoint, { method: 'POST', headers, body, signal: linked.signal });
      if (!response.ok) {
        return { ok: false, status: response.status, code: 'HTTP_ERROR', error: `Webhook 请求失败（HTTP ${response.status}）` };
      }
      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await response.json() : await response.text();
      return { ok: true, status: response.status, data };
    } catch (error) {
      return { ok: false, code: linked.isTimedOut() ? 'TIMEOUT' : 'NETWORK_ERROR', error: errorMessage(error) };
    } finally {
      linked.cleanup();
    }
  };

  return {
    name: config.name,
    endpoint,
    enabled,
    allowedFields,
    call,
    asToolHook: (): ToolHook => ({
      name: config.name,
      description,
      inputSchema,
      timeoutMs,
      invoke: async (args, ctx) => {
        const res = await call(args, ctx);
        if (!res.ok) throw new Error(res.error || res.code || 'Webhook 调用失败');
        return res.data;
      },
    }),
  };
}
