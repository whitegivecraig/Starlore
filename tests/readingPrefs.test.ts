import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_READING_PREFS,
  READING_FONT_FAMILIES,
  READING_FONT_SIZES,
  READING_LINE_HEIGHTS,
  READING_PREFS_STORAGE_KEY,
  READING_WIDTHS,
  READING_WIDTH_PRESETS,
  loadReadingPrefs,
  normalizeReadingPrefs,
  readingPrefsToCssVars,
  saveReadingPrefs,
  stepReadingFontSize,
  type StorageLike,
} from '../src/utils/readingPrefs.ts';

/** 内存版 localStorage，避免单测污染真实浏览器存储 */
class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  setRaw(value: string): void {
    this.map.set(READING_PREFS_STORAGE_KEY, value);
  }

  removeAll(): void {
    this.map.clear();
  }
}

test('默认阅读偏好与 v0.6.4 现状一致', () => {
  assert.deepEqual(DEFAULT_READING_PREFS, {
    fontSize: 15,
    lineHeight: 1.82,
    readingWidth: 'standard',
    fontFamily: 'system',
  });
  const vars = readingPrefsToCssVars(DEFAULT_READING_PREFS);
  assert.equal(vars['--reading-font-size'], '15px');
  assert.equal(vars['--reading-line-height'], '1.82');
  assert.equal(vars['--reading-bubble-max'], 'min(92%, 46rem)');
  assert.equal(vars['--reading-column-max'], '56rem');
  assert.equal(vars['--reading-font-family'], 'inherit');
});

test('各合法档位集合完整且宽度预设键齐全', () => {
  assert.deepEqual([...READING_FONT_SIZES], [13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
  assert.deepEqual([...READING_LINE_HEIGHTS], [1.6, 1.82, 2.05]);
  assert.deepEqual([...READING_WIDTHS], ['standard', 'wide', 'full']);
  assert.deepEqual([...READING_FONT_FAMILIES], ['system', 'serif']);
  for (const width of READING_WIDTHS) {
    assert.ok(READING_WIDTH_PRESETS[width].bubbleMax.length > 0);
    assert.ok(READING_WIDTH_PRESETS[width].columnMax.length > 0);
  }
});

test('normalizeReadingPrefs：非对象 / 数组 / null 一律回退默认', () => {
  assert.deepEqual(normalizeReadingPrefs(null), DEFAULT_READING_PREFS);
  assert.deepEqual(normalizeReadingPrefs(undefined), DEFAULT_READING_PREFS);
  assert.deepEqual(normalizeReadingPrefs('large'), DEFAULT_READING_PREFS);
  assert.deepEqual(normalizeReadingPrefs([]), DEFAULT_READING_PREFS);
  assert.deepEqual(normalizeReadingPrefs(42), DEFAULT_READING_PREFS);
});

test('normalizeReadingPrefs：字号越界夹取、小数取整、NaN 回默认', () => {
  assert.equal(normalizeReadingPrefs({ fontSize: 99 }).fontSize, 22);
  assert.equal(normalizeReadingPrefs({ fontSize: 1 }).fontSize, 13);
  assert.equal(normalizeReadingPrefs({ fontSize: 16.4 }).fontSize, 16);
  assert.equal(normalizeReadingPrefs({ fontSize: 16.6 }).fontSize, 17);
  assert.equal(normalizeReadingPrefs({ fontSize: Number.NaN }).fontSize, 15);
  assert.equal(normalizeReadingPrefs({ fontSize: '20' }).fontSize, 15);
});

test('normalizeReadingPrefs：行高只接受三档，容忍浮点误差', () => {
  assert.equal(normalizeReadingPrefs({ lineHeight: 1.6000001 }).lineHeight, 1.6);
  assert.equal(normalizeReadingPrefs({ lineHeight: 2.05 }).lineHeight, 2.05);
  assert.equal(normalizeReadingPrefs({ lineHeight: 1.7 }).lineHeight, 1.82);
  assert.equal(normalizeReadingPrefs({ lineHeight: '1.6' }).lineHeight, 1.82);
  assert.equal(normalizeReadingPrefs({ lineHeight: null }).lineHeight, 1.82);
});

test('normalizeReadingPrefs：宽度与字体只接受白名单枚举', () => {
  assert.equal(normalizeReadingPrefs({ readingWidth: 'wide' }).readingWidth, 'wide');
  assert.equal(normalizeReadingPrefs({ readingWidth: 'ultra' }).readingWidth, 'standard');
  assert.equal(normalizeReadingPrefs({ fontFamily: 'serif' }).fontFamily, 'serif');
  assert.equal(normalizeReadingPrefs({ fontFamily: 'comic' }).fontFamily, 'system');
});

test('readingPrefsToCssVars：宽 / 铺满 / 衬线档位输出正确', () => {
  const wide = readingPrefsToCssVars({
    fontSize: 18,
    lineHeight: 2.05,
    readingWidth: 'wide',
    fontFamily: 'serif',
  });
  assert.equal(wide['--reading-font-size'], '18px');
  assert.equal(wide['--reading-line-height'], '2.05');
  assert.equal(wide['--reading-bubble-max'], 'min(94%, 54rem)');
  assert.equal(wide['--reading-column-max'], '64rem');
  assert.match(wide['--reading-font-family'], /serif/);

  const full = readingPrefsToCssVars({
    fontSize: 21,
    lineHeight: 1.6,
    readingWidth: 'full',
    fontFamily: 'system',
  });
  assert.equal(full['--reading-bubble-max'], '100%');
  assert.equal(full['--reading-column-max'], 'none');
  assert.equal(full['--reading-font-family'], 'inherit');
});

test('stepReadingFontSize：逐级步进并在上下界停住', () => {
  assert.equal(stepReadingFontSize(15, 1), 16);
  assert.equal(stepReadingFontSize(15, -1), 14);
  assert.equal(stepReadingFontSize(22, 1), 22);
  assert.equal(stepReadingFontSize(13, -1), 13);
  assert.equal(stepReadingFontSize(99, -1), 21);
  assert.equal(stepReadingFontSize(15, 0), 15);
  assert.equal(stepReadingFontSize(Number.NaN, 1), 16);
});

test('loadReadingPrefs：无记录 / 非法 JSON / 脏数据都安全回退', () => {
  const storage = new MemoryStorage();
  assert.deepEqual(loadReadingPrefs(storage), DEFAULT_READING_PREFS);
  storage.setRaw('{oops');
  assert.deepEqual(loadReadingPrefs(storage), DEFAULT_READING_PREFS);
  storage.setRaw(JSON.stringify({ fontSize: 99, lineHeight: 1.6, readingWidth: 'wide', fontFamily: 'bad' }));
  assert.deepEqual(loadReadingPrefs(storage), {
    fontSize: 22,
    lineHeight: 1.6,
    readingWidth: 'wide',
    fontFamily: 'system',
  });
  storage.removeAll();
  storage.setRaw(JSON.stringify({ fontSize: 17 }));
  const partial = loadReadingPrefs(storage);
  assert.equal(partial.fontSize, 17);
  assert.equal(partial.lineHeight, 1.82);
  assert.equal(partial.readingWidth, 'standard');
});

test('saveReadingPrefs：清洗后写回并保留键名，存储异常时返回 false 不抛错', () => {
  const storage = new MemoryStorage();
  assert.equal(saveReadingPrefs({ ...DEFAULT_READING_PREFS, fontSize: 19 }, storage), true);
  const raw = storage.getItem(READING_PREFS_STORAGE_KEY);
  assert.ok(raw);
  assert.equal(JSON.parse(raw as string).fontSize, 19);
  assert.equal(loadReadingPrefs(storage).fontSize, 19);

  const throwing: StorageLike = {
    getItem: () => null,
    setItem: () => {
      throw new Error('quota exceeded');
    },
  };
  assert.equal(saveReadingPrefs(DEFAULT_READING_PREFS, throwing), false);
});