import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FEATURE_VISIBILITY_STORAGE_KEY,
  loadFeatureVisibilityPrefs,
  normalizeFeatureVisibilityPrefs,
  resolveVisibleFeatures,
  saveFeatureVisibilityPrefs,
  shouldSurfaceFeature,
  type FeatureKey,
  type FeatureUsageContext,
  type StorageLike,
} from '../src/utils/featureVisibility.ts';

/** 内存版 localStorage，避免单测污染真实浏览器存储 */
class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  /** 测试用：直接塞入原始字符串 */
  setRaw(value: string): void {
    this.map.set(FEATURE_VISIBILITY_STORAGE_KEY, value);
  }
}

test('featureVisibility: 新用户默认精简，所有高级入口都先收进「更多」', () => {
  const resolved = resolveVisibleFeatures({}, {});
  assert.equal(resolved.density, 'clean');
  assert.deepEqual(resolved.visible, {
    trpg: false,
    room: false,
    storyGraph: false,
    theater: false,
    stage: false,
    fog: false,
    plot: false,
    personas: false,
    media: false,
  });
});

test('featureVisibility: 缺失的偏好与缺失的上下文都按未使用处理', () => {
  const resolved = resolveVisibleFeatures(undefined, undefined);
  assert.equal(resolved.density, 'clean');
  assert.equal(resolved.visible.trpg, false);
  assert.equal(resolved.visible.media, false);
});

test('featureVisibility: 当前会话用到过的能力会自动显现（老用户零打扰）', () => {
  const cases: Array<[FeatureKey, FeatureUsageContext]> = [
    ['trpg', { trpgConfigured: true }],
    ['room', { roomActive: true }],
    ['storyGraph', { storyGraphUsed: true }],
    ['theater', { theaterActive: true }],
    ['stage', { stageConfigured: true }],
    ['fog', { fogPrivateUsed: true }],
    ['plot', { plotEnabled: true }],
    ['media', { mediaInUse: true }],
  ];

  for (const [key, context] of cases) {
    const resolved = resolveVisibleFeatures({}, context);
    assert.equal(resolved.visible[key], true, `${key} 应按使用情况自动显露`);
  }

  // 多种能力同时使用时彼此独立、一起出现
  const combo = resolveVisibleFeatures(
    {},
    { trpgConfigured: true, roomActive: true, fogPrivateUsed: true }
  );
  assert.equal(combo.visible.trpg, true);
  assert.equal(combo.visible.room, true);
  assert.equal(combo.visible.fog, true);
  assert.equal(combo.visible.theater, false);
});

test('featureVisibility: 手动覆盖优先于智能默认（入口只是换位置，不会被删除）', () => {
  const hideUsed = resolveVisibleFeatures(
    { showTrpg: false, showRoom: false },
    { trpgConfigured: true, roomActive: true }
  );
  assert.equal(hideUsed.visible.trpg, false);
  assert.equal(hideUsed.visible.room, false);

  const forceShow = resolveVisibleFeatures({
    showTheater: true,
    showPersonas: true,
    showStoryGraph: true,
  });
  assert.equal(forceShow.visible.theater, true);
  assert.equal(forceShow.visible.personas, true);
  assert.equal(forceShow.visible.storyGraph, true);
});

test('featureVisibility: 手动切到 full 显示全部工具', () => {
  const resolved = resolveVisibleFeatures(
    { interfaceDensity: 'full', showTrpg: false, showFog: false },
    { trpgConfigured: false }
  );
  assert.equal(resolved.density, 'full');
  for (const key of Object.keys(resolved.visible) as Array<keyof typeof resolved.visible>) {
    assert.equal(resolved.visible[key], true, `full 模式下 ${key} 应可见`);
  }
});

test('featureVisibility: 联机与剧情树是主链路常驻入口，不参与精简', () => {
  const clean = resolveVisibleFeatures({}, {});
  assert.equal(shouldSurfaceFeature('room', clean), true);
  assert.equal(shouldSurfaceFeature('storyGraph', clean), true);
  assert.equal(shouldSurfaceFeature('trpg', clean), false);
  assert.equal(shouldSurfaceFeature('personas', clean), false);

  const used = resolveVisibleFeatures({}, { trpgConfigured: true });
  assert.equal(shouldSurfaceFeature('trpg', used), true);
});

test('featureVisibility: 脏 localStorage 数据容错，一律退回安全默认', () => {
  const storage = new MemoryStorage();
  const dirtyValues = [
    'not-json',
    'null',
    '[]',
    '"starlore"',
    '42',
    '{"interfaceDensity":"COMPACT","showTrpg":1,"showRoom":"yes"}',
    '{"interfaceDensity":null,"showTheater":{}}',
  ];
  for (const value of dirtyValues) {
    storage.setRaw(value);
    assert.deepEqual(loadFeatureVisibilityPrefs(storage), {}, `脏数据应被忽略：${value}`);
  }
});

test('featureVisibility: 合法偏好可清洗并原样往返持久化', () => {
  const storage = new MemoryStorage();
  storage.setRaw(
    '{"interfaceDensity":"full","showTrpg":true,"showTheater":false,"unknownKey":123}'
  );
  assert.deepEqual(loadFeatureVisibilityPrefs(storage), {
    interfaceDensity: 'full',
    showTrpg: true,
    showTheater: false,
  });

  const saved = saveFeatureVisibilityPrefs(
    { interfaceDensity: 'clean', showFog: true, showPlot: false },
    storage
  );
  assert.equal(saved, true);
  assert.deepEqual(loadFeatureVisibilityPrefs(storage), {
    interfaceDensity: 'clean',
    showFog: true,
    showPlot: false,
  });
});

test('featureVisibility: normalize 只接受已知字段与正确类型', () => {
  assert.deepEqual(normalizeFeatureVisibilityPrefs(null), {});
  assert.deepEqual(normalizeFeatureVisibilityPrefs(undefined), {});
  assert.deepEqual(normalizeFeatureVisibilityPrefs('clean'), {});
  assert.deepEqual(normalizeFeatureVisibilityPrefs([1, 2, 3]), {});
  assert.deepEqual(
    normalizeFeatureVisibilityPrefs({
      interfaceDensity: 'FULL',
      showTrpg: 1,
      showStage: 'true',
      showMedia: false,
    }),
    { showMedia: false }
  );
});

test('featureVisibility: 存储读写异常时不抛错，写入失败有明确返回', () => {
  const brokenGet = {
    getItem() {
      throw new Error('QuotaExceeded');
    },
    setItem() {
      throw new Error('QuotaExceeded');
    },
  } as StorageLike;
  assert.deepEqual(loadFeatureVisibilityPrefs(brokenGet), {});
  assert.equal(saveFeatureVisibilityPrefs({ interfaceDensity: 'full' }, brokenGet), false);

  // 无可用存储（如服务端渲染）时也安全降级
  assert.deepEqual(loadFeatureVisibilityPrefs(null), {});
});
