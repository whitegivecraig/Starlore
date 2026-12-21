/**
 * 设置锚点（data-setting-anchor）规范化与定位选择器。
 * 锚点来自内部调用，仍做白名单式校验，防止非法字符拼进 querySelector。
 */

const ANCHOR_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** 清洗锚点名：非法 / 空值返回 null（调用方退回仅切 Tab） */
export function normalizeSettingsAnchor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return ANCHOR_PATTERN.test(trimmed) ? trimmed : null;
}

/** 生成定位用的属性选择器；非法锚点返回 null */
export function settingsAnchorSelector(raw: unknown): string | null {
  const anchor = normalizeSettingsAnchor(raw);
  return anchor ? `[data-setting-anchor="${anchor}"]` : null;
}