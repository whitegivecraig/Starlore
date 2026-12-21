/**
 * 正文阅读偏好（字号 / 行高 / 阅读宽度 / 字体）。
 *
 * 设计约定：
 * - 默认值与 v0.6.4 现状逐像素一致（15px、行高 1.82、气泡上限 min(92%, 46rem)、消息列 56rem、系统字体）；
 * - 纯本地展示层偏好，只存 localStorage，不进 PersistedState、不随存档导出或同步；
 * - 纯逻辑模块：不 import React、不直接操作 DOM（CSS 应用在 hook 里做），便于单测。
 */

export const READING_PREFS_STORAGE_KEY = 'starlore-reading-prefs-v1';
/** 偏好写回后广播的事件名：顶栏快捷行 / 设置面板 / 快捷键据此同步 */
export const READING_PREFS_CHANGE_EVENT = 'starlore-reading-prefs-change';

export const READING_FONT_SIZES = [13, 14, 15, 16, 17, 18, 19, 20, 21, 22] as const;
export type ReadingFontSize = (typeof READING_FONT_SIZES)[number];

export const READING_LINE_HEIGHTS = [1.6, 1.82, 2.05] as const;
export type ReadingLineHeight = (typeof READING_LINE_HEIGHTS)[number];

export const READING_WIDTHS = ['standard', 'wide', 'full'] as const;
export type ReadingWidth = (typeof READING_WIDTHS)[number];

export const READING_FONT_FAMILIES = ['system', 'serif'] as const;
export type ReadingFontFamily = (typeof READING_FONT_FAMILIES)[number];

export interface ReadingPrefs {
  fontSize: ReadingFontSize;
  lineHeight: ReadingLineHeight;
  readingWidth: ReadingWidth;
  fontFamily: ReadingFontFamily;
}

export const DEFAULT_READING_PREFS: ReadingPrefs = {
  fontSize: 15,
  lineHeight: 1.82,
  readingWidth: 'standard',
  fontFamily: 'system',
};

/** 各阅读宽度档位对应的气泡上限与消息列上限（standard 与现状完全一致） */
export const READING_WIDTH_PRESETS: Record<ReadingWidth, { bubbleMax: string; columnMax: string }> = {
  standard: { bubbleMax: 'min(92%, 46rem)', columnMax: '56rem' },
  wide: { bubbleMax: 'min(94%, 54rem)', columnMax: '64rem' },
  full: { bubbleMax: '100%', columnMax: 'none' },
};

/** 字体栈：只用系统已有字体，不引入网络字体、不增加包体 */
export const READING_FONT_STACKS: Record<ReadingFontFamily, string> = {
  system: 'inherit',
  serif:
    "'Source Han Serif SC', 'Noto Serif SC', 'Songti SC', 'STSong', 'SimSun', 'Source Han Serif CN', serif",
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function normalizeFontSize(raw: unknown): ReadingFontSize {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_READING_PREFS.fontSize;
  const rounded = Math.round(raw);
  const min = READING_FONT_SIZES[0];
  const max = READING_FONT_SIZES[READING_FONT_SIZES.length - 1];
  const clamped = Math.min(max, Math.max(min, rounded));
  return clamped as ReadingFontSize;
}

function normalizeLineHeight(raw: unknown): ReadingLineHeight {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_READING_PREFS.lineHeight;
  for (const candidate of READING_LINE_HEIGHTS) {
    if (Math.abs(raw - candidate) < 0.005) return candidate;
  }
  return DEFAULT_READING_PREFS.lineHeight;
}

/** 把任意脏数据清洗成合法阅读偏好：非对象 / 缺字段 / 越界一律回退默认或最近合法档。 */
export function normalizeReadingPrefs(raw: unknown): ReadingPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_READING_PREFS };
  const record = raw as Record<string, unknown>;
  return {
    fontSize: normalizeFontSize(record.fontSize),
    lineHeight: normalizeLineHeight(record.lineHeight),
    readingWidth: (READING_WIDTHS as readonly unknown[]).includes(record.readingWidth)
      ? (record.readingWidth as ReadingWidth)
      : DEFAULT_READING_PREFS.readingWidth,
    fontFamily: (READING_FONT_FAMILIES as readonly unknown[]).includes(record.fontFamily)
      ? (record.fontFamily as ReadingFontFamily)
      : DEFAULT_READING_PREFS.fontFamily,
  };
}

/** 转为 CSS 变量表：挂在 <html> 上供 .bubble 与消息正文消费 */
export function readingPrefsToCssVars(prefs: ReadingPrefs): Record<string, string> {
  const normalized = normalizeReadingPrefs(prefs);
  const width = READING_WIDTH_PRESETS[normalized.readingWidth];
  return {
    '--reading-font-size': `${normalized.fontSize}px`,
    '--reading-line-height': String(normalized.lineHeight),
    '--reading-bubble-max': width.bubbleMax,
    '--reading-column-max': width.columnMax,
    '--reading-font-family': READING_FONT_STACKS[normalized.fontFamily],
  };
}

/** 字号步进：按 1px 增减并夹在合法区间内；非数字按默认起算 */
export function stepReadingFontSize(current: number, delta: number): ReadingFontSize {
  const base = normalizeFontSize(current);
  const step = typeof delta === 'number' && Number.isFinite(delta) ? Math.trunc(delta) : 0;
  return normalizeFontSize(base + step);
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

/** 读取并清洗阅读偏好；任何异常都退回默认值。 */
export function loadReadingPrefs(storage?: StorageLike | null): ReadingPrefs {
  const store = resolveStorage(storage);
  if (!store) return { ...DEFAULT_READING_PREFS };
  try {
    const raw = store.getItem(READING_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_READING_PREFS };
    return normalizeReadingPrefs(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_READING_PREFS };
  }
}

/** 写回阅读偏好；返回是否写入成功（隐私模式 / 配额满时不抛错）。 */
export function saveReadingPrefs(
  prefs: ReadingPrefs,
  storage?: StorageLike | null
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  const normalized = normalizeReadingPrefs(prefs);
  try {
    store.setItem(READING_PREFS_STORAGE_KEY, JSON.stringify(normalized));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(READING_PREFS_CHANGE_EVENT));
    }
    return true;
  } catch {
    return false;
  }
}