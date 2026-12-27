import { readUiPref, readUiPrefJson, removeUiPref, writeUiPref } from './uiPrefs.ts';

export type UiSkinId = 'default' | 'parchment' | 'sakura' | 'custom';

export interface UiSkinMeta {
  id: UiSkinId;
  name: string;
  desc: string;
  swatches: [string, string, string];
}

export interface CustomUiTheme {
  name: string;
  baseTheme?: 'dark' | 'light';
  tokens?: Record<string, string>;
  customCss?: string;
}

export const UI_SKIN_STORAGE_KEY = 'starlore.ui.skin';
export const CUSTOM_UI_STORAGE_KEY = 'starlore.ui.custom';
export const CUSTOM_UI_STYLE_ID = 'starlore-custom-ui-style';
export const UI_SKIN_CHANGE_EVENT = 'starlore-ui-skin-change';

export const BUILTIN_UI_SKINS: UiSkinMeta[] = [
  {
    id: 'default',
    name: '星夜 / 晨雾（默认）',
    desc: '经典星夜紫高对比界面，兼顾长文阅读与功能密度',
    swatches: ['#0e1018', '#7b6cf6', '#faf9f5'],
  },
  {
    id: 'parchment',
    name: '琥珀羊皮卷',
    desc: '暖棕胡桃木（暗）与复古米黄羊皮纸（亮），适合奇幻/跑团沉浸阅读',
    swatches: ['#1e1913', '#d99b43', '#f5efe0'],
  },
  {
    id: 'sakura',
    name: '樱花玻璃',
    desc: '深莓果夜空（暗）与樱云白粉（亮），适合轻小说/恋爱向剧场',
    swatches: ['#1b1422', '#ec6fa7', '#fdf7fa'],
  },
];

const UNSAFE_CSS_RE = /(?:javascript\s*:|expression\s*\(|@import\b)/gi;
const IMPORT_RULE_RE = /@import\b[^;]*(?:;|$)/gi;
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;
const SAFE_TOKEN_NAME_RE = /^--[a-z0-9-]+$/i;

/** 仅允许同文档 #fragment 与常见位图 data:image/...;base64,...，禁止外链与逃逸 */
export function isSafeCssUrl(rawUrl: string): boolean {
  const target = rawUrl.trim();
  if (!target || target.includes('\\')) return false;
  if (target.startsWith('#')) return true;
  return SAFE_DATA_IMAGE_RE.test(target);
}

/** 过滤自定义主题 CSS 中的 @import、外链 url()、javascript: 与 expression()（防追踪与 IP 泄露） */
export function sanitizeCustomThemeCss(css: string): string {
  return css
    .replace(IMPORT_RULE_RE, '/* blocked */')
    .replace(CSS_URL_RE, (full, dq?: string, sq?: string, bare?: string) =>
      isSafeCssUrl(dq ?? sq ?? bare ?? '') ? full : '/* blocked-url */'
    )
    .replace(UNSAFE_CSS_RE, '/* blocked */')
    .trim();
}

export function sanitizeCssText(css: string): string {
  return sanitizeCustomThemeCss(css);
}

export function normalizeThemeTokens(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') continue;
    const key = k.startsWith('--') ? k.trim() : `--${k.trim()}`;
    if (!SAFE_TOKEN_NAME_RE.test(key)) continue;
    const val = sanitizeCssText(v).replace(/[;{}]/g, '').trim();
    if (val) out[key] = val;
  }
  return out;
}

/**
 * 解析用户导入的现成 UI 皮肤：
 * 1) JSON 格式：{ name?, baseTheme?, tokens?, customCss? }
 * 2) 纯 CSS 文本（含 :root / [data-theme] / --var: val; / 任意样式规则）
 */
export function parseCustomUiInput(rawText: string, fileName?: string): CustomUiTheme {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('UI 主题内容不能为空');
  }

  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('UI 主题 JSON 解析失败，请检查括号与引号');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('UI 主题 JSON 根节点必须是对象');
    }
    const obj = parsed as Record<string, unknown>;
    const tokens = normalizeThemeTokens(obj.tokens);
    const customCss =
      typeof obj.customCss === 'string' ? sanitizeCustomThemeCss(obj.customCss) : '';
    if (Object.keys(tokens).length === 0 && !customCss) {
      throw new Error('UI 主题 JSON 至少需要包含 tokens 或 customCss');
    }
    const baseName = fileName ? fileName.replace(/\.(json|css)$/i, '').trim() : '';
    const name =
      (typeof obj.name === 'string' && obj.name.trim()) || baseName || '自定义 UI 主题';
    const baseTheme =
      obj.baseTheme === 'light' || obj.baseTheme === 'dark' ? obj.baseTheme : undefined;
    return {
      name,
      baseTheme,
      tokens: Object.keys(tokens).length > 0 ? tokens : undefined,
      customCss: customCss || undefined,
    };
  }

  // 纯 CSS 模式（若只写了 --bg-surface: ...; 自动包裹 :root）
  const sanitized = sanitizeCustomThemeCss(trimmed);
  const looksLikeBareVars = !/[{}]/.test(sanitized) && /--[a-z0-9-]+\s*:/i.test(sanitized);
  const customCss = looksLikeBareVars ? `:root {\n${sanitized}\n}` : sanitized;
  if (!/[{}]/.test(customCss)) {
    throw new Error('未能识别为有效的 CSS 样式或 JSON 主题包');
  }
  const baseName = fileName ? fileName.replace(/\.(json|css)$/i, '').trim() : '';
  return {
    name: baseName || '自定义 CSS 皮肤',
    customCss,
  };
}

export function buildCustomUiCss(theme: CustomUiTheme): string {
  const parts: string[] = [];
  if (theme.tokens && Object.keys(theme.tokens).length > 0) {
    const lines = Object.entries(theme.tokens).map(([k, v]) => `  ${k}: ${v} !important;`);
    parts.push(`:root[data-ui-skin="custom"] {\n${lines.join('\n')}\n}`);
  }
  if (theme.customCss) {
    parts.push(theme.customCss);
  }
  return parts.join('\n\n');
}

export function readStoredUiSkin(): UiSkinId {
  if (typeof window === 'undefined') return 'default';
  const v = readUiPref(UI_SKIN_STORAGE_KEY);
  if (v === 'parchment' || v === 'sakura' || v === 'custom') return v;
  return 'default';
}

export function readStoredCustomUi(): CustomUiTheme | null {
  if (typeof window === 'undefined') return null;
  const parsed = readUiPrefJson<CustomUiTheme | null>(CUSTOM_UI_STORAGE_KEY, null);
  return parsed && typeof parsed === 'object' ? parsed : null;
}

export function applyUiSkin(skin: UiSkinId, customOverride?: CustomUiTheme | null): void {
  if (typeof document === 'undefined') return;
  const custom = customOverride !== undefined ? customOverride : readStoredCustomUi();
  const effectiveSkin: UiSkinId = skin === 'custom' && !custom ? 'default' : skin;

  document.documentElement.setAttribute('data-ui-skin', effectiveSkin);
  writeUiPref(UI_SKIN_STORAGE_KEY, effectiveSkin);
  if (customOverride !== undefined) {
    if (customOverride) {
      writeUiPref(CUSTOM_UI_STORAGE_KEY, JSON.stringify(customOverride));
    } else {
      removeUiPref(CUSTOM_UI_STORAGE_KEY);
    }
  }

  let styleEl = document.getElementById(CUSTOM_UI_STYLE_ID) as HTMLStyleElement | null;
  if (effectiveSkin === 'custom' && custom) {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = CUSTOM_UI_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = buildCustomUiCss(custom);
  } else if (styleEl) {
    styleEl.remove();
  }

  window.dispatchEvent(new CustomEvent(UI_SKIN_CHANGE_EVENT, { detail: { skin: effectiveSkin, custom } }));
}

export interface StarloreUiApi {
  version: string;
  listSkins: () => UiSkinMeta[];
  getSkin: () => UiSkinId;
  setSkin: (skin: UiSkinId) => void;
  applyTokens: (tokens: Record<string, string>, name?: string) => void;
  setCustomCss: (css: string, name?: string) => void;
  importTheme: (rawText: string, fileName?: string) => CustomUiTheme;
  resetCustomUi: () => void;
}

export function initUiSkinAndApi(): void {
  if (typeof window === 'undefined') return;
  applyUiSkin(readStoredUiSkin());

  const api: StarloreUiApi = {
    version: '1.0.0',
    listSkins: () => BUILTIN_UI_SKINS,
    getSkin: () => readStoredUiSkin(),
    setSkin: (skin) => applyUiSkin(skin),
    applyTokens: (tokens, name = '外部 Token 主题') => {
      const normalized = normalizeThemeTokens(tokens);
      const prev = readStoredCustomUi();
      applyUiSkin('custom', {
        name,
        tokens: normalized,
        customCss: prev?.customCss,
      });
    },
    setCustomCss: (css, name = '外部 CSS 主题') => {
      const prev = readStoredCustomUi();
      applyUiSkin('custom', {
        name,
        tokens: prev?.tokens,
        customCss: sanitizeCustomThemeCss(css),
      });
    },
    importTheme: (rawText, fileName) => {
      const parsed = parseCustomUiInput(rawText, fileName);
      applyUiSkin('custom', parsed);
      return parsed;
    },
    resetCustomUi: () => applyUiSkin('default', null),
  };

  (window as unknown as { StarloreUI?: StarloreUiApi }).StarloreUI = api;
}

export const STARTER_CUSTOM_UI_JSON = JSON.stringify(
  {
    name: '深海赛博（示例主题包）',
    baseTheme: 'dark',
    tokens: {
      '--bg-app': '#040b14',
      '--bg-surface': '#071322',
      '--bg-raised': '#0d1d33',
      '--bg-inset': '#050e1a',
      '--accent': '#06b6d4',
      '--accent-hover': '#22d3ee',
      '--bubble-user': 'linear-gradient(135deg, #0891b2 0%, #2563eb 100%)',
      '--bubble-ai': '#0f223b',
      '--prose-action': '#7dd3fc',
    },
  },
  null,
  2
);
