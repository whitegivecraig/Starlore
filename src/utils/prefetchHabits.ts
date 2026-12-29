/**
 * 本地自适应预热习惯记录（纯前端、零上报，仅存 localStorage）。
 *
 * 记录用户在当前设备上打开各弹窗/面板的次数与最近使用时间，
 * 让首屏稳定后的空闲预热队列优先加载用户最常用的分块。
 */

export type PrefetchKey =
  | 'moreMenu'
  | 'sessions'
  | 'archive'
  | 'settings'
  | 'apiPanel'
  | 'characters'
  | 'agent'
  | 'room';

export interface PrefetchHabitEntry {
  count: number;
  lastUsedAt: number;
}

export type PrefetchHabits = Partial<Record<PrefetchKey, PrefetchHabitEntry>>;

export const PREFETCH_HABITS_KEY = 'starlore.prefetchHabits.v1';

/** 首次安装 / 无历史数据时的默认预热顺序（轻量高频优先） */
export const DEFAULT_PREFETCH_ORDER: readonly PrefetchKey[] = [
  'moreMenu',
  'sessions',
  'archive',
  'settings',
  'apiPanel',
  'agent',
  'characters',
  'room',
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** 安全读取本地习惯表；损坏或不可用时返回空对象 */
export function loadPrefetchHabits(): PrefetchHabits {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(PREFETCH_HABITS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: PrefetchHabits = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!DEFAULT_PREFETCH_ORDER.includes(k as PrefetchKey)) continue;
      if (!v || typeof v !== 'object') continue;
      const entry = v as { count?: unknown; lastUsedAt?: unknown };
      const count = typeof entry.count === 'number' && Number.isFinite(entry.count) && entry.count > 0
        ? Math.min(Math.floor(entry.count), 10_000)
        : 0;
      const lastUsedAt = typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt)
        ? entry.lastUsedAt
        : 0;
      if (count > 0) out[k as PrefetchKey] = { count, lastUsedAt };
    }
    return out;
  } catch {
    return {};
  }
}

/** 记录一次面板打开（仅本地计数 + 时间戳，绝不发往网络） */
export function recordPanelOpen(key: PrefetchKey, now: number = Date.now()): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const habits = loadPrefetchHabits();
    const prev = habits[key];
    habits[key] = {
      count: Math.min((prev?.count ?? 0) + 1, 10_000),
      lastUsedAt: now,
    };
    window.localStorage.setItem(PREFETCH_HABITS_KEY, JSON.stringify(habits));
  } catch {
    // 隐私模式或存储满时静默忽略
  }
}

/** 按「频次 + 近期加成」排序；无记录的项保持默认顺序排在后面 */
export function rankPrefetchKeys(
  habits: PrefetchHabits,
  defaults: readonly PrefetchKey[] = DEFAULT_PREFETCH_ORDER,
  now: number = Date.now()
): PrefetchKey[] {
  return [...defaults].sort((a, b) => {
    const ha = habits[a];
    const hb = habits[b];
    if (!ha && !hb) return defaults.indexOf(a) - defaults.indexOf(b);
    if (!ha) return 1;
    if (!hb) return -1;
    const score = (entry: PrefetchHabitEntry) => {
      const ageDays = Math.max(0, (now - entry.lastUsedAt) / DAY_MS);
      // 7 天内使用过获得线性递减的近期加成（最高 +3 分），避免老习惯永久霸榜
      const recency = Math.max(0, 3 * (1 - ageDays / 7));
      return entry.count * 2 + recency;
    };
    const diff = score(hb) - score(ha);
    if (Math.abs(diff) > 1e-6) return diff;
    return defaults.indexOf(a) - defaults.indexOf(b);
  });
}

/** 省流或 2G 弱网下自动跳过预热 */
export function shouldSkipPrefetch(): boolean {
  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }) : undefined;
    const conn = nav?.connection;
    if (!conn) return false;
    if (conn.saveData) return true;
    return conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g';
  } catch {
    return false;
  }
}
