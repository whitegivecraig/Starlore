/**
 * 世界账本纯逻辑（无 React 依赖）。
 *
 * 从 SceneStatusDrawer 抽出，让主文件只保留组合与状态编排；
 * 标记输入解析是纯函数，便于单测与复用。
 */

/** 世界标记值：true/false → 布尔，纯数字 → 数字，其余按文本 */
export function parseFlagInput(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}
