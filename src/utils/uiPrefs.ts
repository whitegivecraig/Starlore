/**
 * 轻量 UI 偏好统一存取入口（v0.7.0 M2 持久化减层底座）。
 *
 * 目标：
 * - 业务与存档状态收敛至 IndexedDB / persistStore；
 * - 主题、侧栏宽度、已跳过引导等轻量本机 UI 偏好统一经由本模块读写，
 *   自带 try/catch 容错，避免在组件里散落裸 localStorage 调用。
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

export function readUiPref(key: string, fallback = '', storage?: StorageLike | null): string {
  const store = getStorage(storage);
  if (!store) return fallback;
  try {
    return store.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeUiPref(key: string, value: string, storage?: StorageLike | null): boolean {
  const store = getStorage(storage);
  if (!store) return false;
  try {
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeUiPref(key: string, storage?: StorageLike | null): void {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // 忽略无权限或隐私模式
  }
}

export function readUiPrefBool(key: string, fallback = false, storage?: StorageLike | null): boolean {
  const raw = readUiPref(key, '', storage);
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return fallback;
}

export function readUiPrefNumber(
  key: string,
  opts: { fallback: number; min?: number; max?: number },
  storage?: StorageLike | null
): number {
  const raw = Number(readUiPref(key, '', storage));
  if (!Number.isFinite(raw) || raw <= 0) return opts.fallback;
  let value = raw;
  if (opts.min !== undefined) value = Math.max(opts.min, value);
  if (opts.max !== undefined) value = Math.min(opts.max, value);
  return Math.round(value);
}

export function readUiPrefJson<T>(
  key: string,
  fallback: T,
  storage?: StorageLike | null
): T {
  const raw = readUiPref(key, '', storage);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
