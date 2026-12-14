/**
 * 渐进式披露（Progressive Disclosure）· 展示层偏好与智能默认判定。
 *
 * 设计目标：
 * - 全新用户默认「精简」：顶栏 / 场景状态栏只突出核心高频入口，低频高级能力收进「更多」。
 * - 老用户 / 活跃功能零打扰：当前会话已经用到的能力（TRPG、联机、挂机剧场、战争迷雾私密消息、
 *   立绘 / VRM 舞台等）自动在顶栏显现，不需要用户手动切模式。
 * - 手动偏好存 localStorage，独立于 PersistedState（`starlore_rp_state_v1`），不改动存档 schema，
 *   也不会和其他会话的持久化状态互相污染。
 *
 * 本文件是纯逻辑模块：不 import React、不直接操作 DOM，存储通过可注入的 StorageLike 访问，
 * 方便单测与跨端复用。
 */

export type InterfaceDensity = 'clean' | 'full';

/**
 * 展示层偏好。所有字段都是可选的：
 * - `undefined` 表示「没有手动偏好」，交给智能默认判定（看当前会话有没有用到）。
 * - `true` / `false` 是手动覆盖，优先于智能默认。
 */
export interface FeatureVisibilityPrefs {
  /** 界面密度：clean 精简 / full 显示全部工具。缺省按 clean 处理。 */
  interfaceDensity?: InterfaceDensity;
  /** 手动覆盖：TRPG 跑团入口 */
  showTrpg?: boolean;
  /** 手动覆盖：联机同房跑团入口 */
  showRoom?: boolean;
  /** 手动覆盖：剧情树与时间线入口 */
  showStoryGraph?: boolean;
  /** 手动覆盖：AI 自主演戏（挂机剧场）入口 */
  showTheater?: boolean;
  /** 手动覆盖：舞台 / 立绘 / VRM 相关入口 */
  showStage?: boolean;
  /** 手动覆盖：战争迷雾（私密消息 / 知情范围）相关入口 */
  showFog?: boolean;
  /** 手动覆盖：剧情玩法入口 */
  showPlot?: boolean;
  /** 手动覆盖：我的身份面具入口 */
  showPersonas?: boolean;
  /** 手动覆盖：自动朗读 / 背景氛围音等多媒体入口 */
  showMedia?: boolean;
}

/** 可被精简的高级能力 key。room / storyGraph 虽是主链路常驻，也保留判定结果供单测与手动覆盖。 */
export type FeatureKey =
  | 'trpg'
  | 'room'
  | 'storyGraph'
  | 'theater'
  | 'stage'
  | 'fog'
  | 'plot'
  | 'personas'
  | 'media';

export type FeatureVisibilityMap = Record<FeatureKey, boolean>;

/**
 * 产品主链路入口：即使在新用户精简态也常驻顶栏。
 *
 * 这两个入口是应用的核心导航（联机开房 / 剧情树时间线），隐藏它们会让老用户找不到主功能；
 * 同时真实浏览器 E2E 回归也把它们的可见性当作稳定契约。因此由 UI 侧通过
 * {@link shouldSurfaceFeature} 保证可达，而 {@link resolveVisibleFeatures} 仍按「未使用即精简」
 * 的纯粹规则计算，便于单测与将来调整。
 */
export const PRIMARY_FEATURE_KEYS = ['room', 'storyGraph'] as const;

/**
 * 当前会话对各项高级能力的使用情况。全部可选，缺省视为未使用。
 * 这些信号由组件从既有 props / store 推导，不需要新增持久化字段。
 */
export interface FeatureUsageContext {
  /** 已配置 TRPG 规则（plot.trpgPreset 非 none） */
  trpgConfigured?: boolean;
  /** 当前在联机房里 */
  roomActive?: boolean;
  /** 已经用过剧情树 / 关系图谱 */
  storyGraphUsed?: boolean;
  /** 挂机剧场正在演戏 */
  theaterActive?: boolean;
  /** 已开启战争迷雾私密消息（存在带知情范围的消息） */
  fogPrivateUsed?: boolean;
  /** 已配置立绘 / VRM 舞台 */
  stageConfigured?: boolean;
  /** 剧情玩法已启用 */
  plotEnabled?: boolean;
  /** 自动朗读或背景氛围音已开启 */
  mediaInUse?: boolean;
}

export interface ResolvedFeatureVisibility {
  /** 生效的界面密度 */
  density: InterfaceDensity;
  /** 各能力的显露判定。room / storyGraph 虽为主链路常驻，也保留判定结果供手动覆盖与单测 */
  visible: FeatureVisibilityMap;
}

const FALSE_CONTEXT: Required<FeatureUsageContext> = {
  trpgConfigured: false,
  roomActive: false,
  storyGraphUsed: false,
  theaterActive: false,
  fogPrivateUsed: false,
  stageConfigured: false,
  plotEnabled: false,
  mediaInUse: false,
};

function resolveFlag(pref: boolean | undefined, used: boolean): boolean {
  if (pref === true) return true;
  if (pref === false) return false;
  return used;
}

/**
 * 智能默认判定。
 *
 * - `interfaceDensity: 'full'`：一律显示全部工具（手动全覆盖）。
 * - 否则（clean）：某项能力只要当前会话用到过就自动显现；否则只有手动 `showX: true` 才显现。
 * - 手动 `showX: false` 可以压住「用到过就显现」的自动规则（入口仍保留在「更多」里，不会删除）。
 */
export function resolveVisibleFeatures(
  prefs: FeatureVisibilityPrefs | null | undefined,
  context: FeatureUsageContext = {}
): ResolvedFeatureVisibility {
  const density: InterfaceDensity = prefs?.interfaceDensity === 'full' ? 'full' : 'clean';
  const ctx: Required<FeatureUsageContext> = { ...FALSE_CONTEXT };
  for (const key of Object.keys(FALSE_CONTEXT) as Array<keyof FeatureUsageContext>) {
    const value = context[key];
    if (typeof value === 'boolean') ctx[key] = value;
  }

  if (density === 'full') {
    return {
      density,
      visible: {
        trpg: true,
        room: true,
        storyGraph: true,
        theater: true,
        stage: true,
        fog: true,
        plot: true,
        personas: true,
        media: true,
      },
    };
  }

  return {
    density,
    visible: {
      trpg: resolveFlag(prefs?.showTrpg, ctx.trpgConfigured),
      room: resolveFlag(prefs?.showRoom, ctx.roomActive),
      storyGraph: resolveFlag(prefs?.showStoryGraph, ctx.storyGraphUsed),
      theater: resolveFlag(prefs?.showTheater, ctx.theaterActive),
      stage: resolveFlag(prefs?.showStage, ctx.stageConfigured),
      fog: resolveFlag(prefs?.showFog, ctx.fogPrivateUsed),
      plot: resolveFlag(prefs?.showPlot, ctx.plotEnabled),
      personas: resolveFlag(prefs?.showPersonas, false),
      media: resolveFlag(prefs?.showMedia, ctx.mediaInUse),
    },
  };
}

/** 产品主链路入口常驻：room / storyGraph 永远可达，其余走智能判定。 */
export function shouldSurfaceFeature(key: string, resolved: ResolvedFeatureVisibility): boolean {
  if ((PRIMARY_FEATURE_KEYS as readonly string[]).includes(key)) return true;
  return resolved.visible[key as FeatureKey] === true;
}

/* ── localStorage 持久化 ──────────────────────────────── */

export const FEATURE_VISIBILITY_STORAGE_KEY = 'starlore_ui_prefs_v1';

/** 偏好写回后广播的事件名：同一页面其它挂载点（顶栏 / 状态栏 / 设置）据此同步 */
export const FEATURE_VISIBILITY_CHANGE_EVENT = 'starlore-feature-visibility-change';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const BOOLEAN_PREF_KEYS = [
  'showTrpg',
  'showRoom',
  'showStoryGraph',
  'showTheater',
  'showStage',
  'showFog',
  'showPlot',
  'showPersonas',
  'showMedia',
] as const;

/** 把任意脏数据清洗成合法偏好：非法 JSON、数组、字符串、错类型一律忽略。 */
export function normalizeFeatureVisibilityPrefs(raw: unknown): FeatureVisibilityPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: FeatureVisibilityPrefs = {};

  if (record.interfaceDensity === 'clean' || record.interfaceDensity === 'full') {
    out.interfaceDensity = record.interfaceDensity;
  }
  for (const key of BOOLEAN_PREF_KEYS) {
    if (record[key] === true) out[key] = true;
    else if (record[key] === false) out[key] = false;
  }
  return out;
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

/** 读取并清洗展示层偏好；任何异常都退回空偏好（等价于全新用户精简态）。 */
export function loadFeatureVisibilityPrefs(storage?: StorageLike | null): FeatureVisibilityPrefs {
  const store = resolveStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(FEATURE_VISIBILITY_STORAGE_KEY);
    if (!raw) return {};
    return normalizeFeatureVisibilityPrefs(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

/** 写回偏好；返回是否写入成功（隐私模式 / 配额满时不抛错）。 */
export function saveFeatureVisibilityPrefs(
  prefs: FeatureVisibilityPrefs,
  storage?: StorageLike | null
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  const normalized = normalizeFeatureVisibilityPrefs(prefs);
  try {
    store.setItem(FEATURE_VISIBILITY_STORAGE_KEY, JSON.stringify(normalized));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(FEATURE_VISIBILITY_CHANGE_EVENT));
    }
    return true;
  } catch {
    return false;
  }
}
