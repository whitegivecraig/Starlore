/**
 * 扩展面板回传状态（ext_ctx:*）→ 移动端迷你胶囊条的纯解析逻辑。
 *
 * 解析口径与 src/utils/promptStages.ts 的 buildExtContextSection 保持一致：
 * 只收 `ext_ctx:<模块名>`，标签与值均为空白归一化后的非空文本，并按相同的
 * 条数 / 单值长度上限收敛，避免面板脏数据把胶囊条或上下文撑爆。
 * 本文件保持零 UI 依赖，供组件与单元测试直接复用。
 */
import type { VariableMap } from './macroRegistry.ts';
import { EXT_CTX_PREFIX } from './varDiff.ts';

/** 最多展示的胶囊数（与提示词注入预算同口径） */
export const EXT_CHIP_MAX_ITEMS = 6;
/** 单个状态值的原始归一化上限（与提示词注入预算同口径） */
export const EXT_CHIP_VALUE_SOURCE_MAX_CHARS = 120;
/** 胶囊正文里「值」的最大展示字符数 */
export const EXT_CHIP_VALUE_MAX_CHARS = 18;
/** 胶囊正文里「标签」的最大展示字符数 */
export const EXT_CHIP_LABEL_MAX_CHARS = 10;

export interface ExtContextChip {
  /** 完整变量键（ext_ctx:<模块名>），用于在本场档案的变量列表中定位 */
  key: string;
  label: string;
  /** 归一化后的值（已按上限截断） */
  value: string;
  /** 胶囊上显示的单行精简摘要，如「行囊：火折子x2」 */
  summary: string;
}

/** 按 Unicode 码点截断文本（不劈开 emoji / 代理对），超长追加省略号 */
export function clipExtChipText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (maxChars <= 0 || normalized.length === 0) return '';
  const chars = Array.from(normalized);
  if (chars.length <= maxChars) return normalized;
  return `${chars.slice(0, maxChars).join('')}…`;
}

/** 从会话变量表提取 ext_ctx:* 状态，生成移动端胶囊条所需的精简条目 */
export function parseExtContextChips(variables: VariableMap | undefined): ExtContextChip[] {
  if (!variables) return [];
  const chips: ExtContextChip[] = [];
  for (const [key, raw] of Object.entries(variables)) {
    if (!key.startsWith(EXT_CTX_PREFIX)) continue;
    const label = key.slice(EXT_CTX_PREFIX.length).trim();
    const normalizedValue = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!label || !normalizedValue) continue;
    const value = clipExtChipText(normalizedValue, EXT_CHIP_VALUE_SOURCE_MAX_CHARS);
    const clippedLabel = clipExtChipText(label, EXT_CHIP_LABEL_MAX_CHARS);
    const clippedValue = clipExtChipText(value, EXT_CHIP_VALUE_MAX_CHARS);
    chips.push({
      key,
      label,
      value,
      summary: `${clippedLabel}：${clippedValue}`,
    });
    if (chips.length >= EXT_CHIP_MAX_ITEMS) break;
  }
  return chips;
}