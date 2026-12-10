import type { TrpgRulePreset } from '../types/index.ts';

export interface RollResult {
  expression: string;
  mode: 'dice' | 'coc';
  rolls: number[];
  modifier: number;
  total: number;
  target?: number;
  outcomeLabel?: string;
  summaryText: string;
}

export interface PendingCheckRequest {
  label: string;
  target: number;
  mode: 'dc' | 'coc';
  raw: string;
}

export const TRPG_PRESET_LABELS: Record<
  TrpgRulePreset,
  { label: string; desc: string }
> = {
  none: { label: '关闭规则驱动', desc: '纯叙事互动，不要求模型输出检定标记' },
  dnd5e: { label: 'DND 5E / d20 检定', desc: '高风险行动由 AI 给出 DC 难度，玩家投 1d20 判定' },
  coc7: { label: '克苏鲁 7 版 (d100)', desc: '支持大成功/极难/困难/普通/大失败五档技能检定' },
  custom: { label: '通用骰子规则', desc: '由 AI 提示关键检定，玩家用 /roll 自由投骰推进' },
};

function defaultRoll(sides: number, rng: () => number): number {
  return Math.floor(rng() * sides) + 1;
}

/**
 * 解析并执行掷骰表达式：
 * - 标准骰子：`1d20`、`2d6+3`、`d20-1`、`3d8`
 * - 优势/劣势/取高取低：`2d20kh1`（优势）、`2d20kl1`（劣势）、`4d6kh3`
 * - CoC 技能检定：`coc 55` 或 `coc55`
 */
export function rollDiceExpression(
  rawExpr: string,
  rng: () => number = Math.random
): RollResult | null {
  const expr = rawExpr.trim().toLowerCase();
  if (!expr) return null;

  const cocMatch = /^coc\s*(\d{1,3})$/.exec(expr);
  if (cocMatch) {
    const skill = Math.max(1, Math.min(100, parseInt(cocMatch[1], 10)));
    const roll = defaultRoll(100, rng);
    let outcomeLabel = '失败';
    if (roll === 1) {
      outcomeLabel = '大成功';
    } else if (roll === 100 || (skill < 50 && roll >= 96)) {
      outcomeLabel = '大失败';
    } else if (roll <= Math.floor(skill / 5)) {
      outcomeLabel = '极难成功';
    } else if (roll <= Math.floor(skill / 2)) {
      outcomeLabel = '困难成功';
    } else if (roll <= skill) {
      outcomeLabel = '普通成功';
    }

    return {
      expression: `1d100 (技能 ${skill})`,
      mode: 'coc',
      rolls: [roll],
      modifier: 0,
      total: roll,
      target: skill,
      outcomeLabel,
      summaryText: `🎲 【CoC 检定】技能 ${skill} → 投出 ${roll}（${outcomeLabel}）`,
    };
  }

  const diceMatch = /^(\d{0,2})d(\d{1,4})(?:(kh|kl)(\d{1,2}))?(?:\s*([+-])\s*(\d{1,4}))?$/.exec(expr);
  if (!diceMatch) return null;

  const count = Math.max(1, Math.min(50, diceMatch[1] ? parseInt(diceMatch[1], 10) : 1));
  const sides = Math.max(2, Math.min(1000, parseInt(diceMatch[2], 10)));
  const keepMode = diceMatch[3] as 'kh' | 'kl' | undefined;
  const keepCountRaw = diceMatch[4] ? parseInt(diceMatch[4], 10) : count;
  const keepCount = keepMode ? Math.max(1, Math.min(count, keepCountRaw)) : count;
  const sign = diceMatch[5] === '-' ? -1 : 1;
  const modRaw = diceMatch[6] ? parseInt(diceMatch[6], 10) : 0;
  const modifier = sign * modRaw;

  const rolls = Array.from({ length: count }, () => defaultRoll(sides, rng));
  let kept = rolls;
  if (keepMode === 'kh') {
    kept = [...rolls].sort((a, b) => b - a).slice(0, keepCount);
  } else if (keepMode === 'kl') {
    kept = [...rolls].sort((a, b) => a - b).slice(0, keepCount);
  }

  const sum = kept.reduce((a, b) => a + b, 0);
  const total = sum + modifier;
  const modStr = modifier === 0 ? '' : modifier > 0 ? `+${modifier}` : `${modifier}`;
  const keepStr = keepMode ? `${keepMode}${keepCount}` : '';
  const normalizedExpr = `${count}d${sides}${keepStr}${modStr}`;

  let outcomeLabel: string | undefined;
  if (kept.length === 1 && sides === 20) {
    if (kept[0] === 20) outcomeLabel = '大成功 (Nat 20)';
    else if (kept[0] === 1) outcomeLabel = '大失败 (Nat 1)';
  }

  const rollsText = keepMode
    ? `[${rolls.join(', ')} → 取 ${kept.join('+')}]`
    : rolls.length > 1
      ? `[${rolls.join('+')}]`
      : `[${rolls[0]}]`;
  const outcomeSuffix = outcomeLabel ? ` · ${outcomeLabel}` : '';
  return {
    expression: normalizedExpr,
    mode: 'dice',
    rolls,
    modifier,
    total,
    outcomeLabel,
    summaryText: `🎲 【掷骰】${normalizedExpr} = ${rollsText}${modStr} = ${total}${outcomeSuffix}`,
  };
}

/**
 * 解析输入框开头的掷骰指令：`/roll 1d20+3`、`/r 2d6`、`/coc 55`
 */
export function parseRollCommand(
  input: string,
  rng: () => number = Math.random
): RollResult | null {
  const m = /^\/(?:roll|r)\s+(.+)$/i.exec(input.trim());
  if (m) {
    return rollDiceExpression(m[1], rng);
  }
  const coc = /^\/coc\s+(\d{1,3})$/i.exec(input.trim());
  if (coc) {
    return rollDiceExpression(`coc ${coc[1]}`, rng);
  }
  return null;
}

/**
 * 从 AI 回复中提取待检定请求：
 * - `【检定：侦查|DC15】`
 * - `【检定：说服|技能55】`
 * - `[CHECK: 敏捷 / DC14]`
 */
export function parseCheckRequests(text: string): PendingCheckRequest[] {
  const results: PendingCheckRequest[] = [];
  const seen = new Set<string>();

  const cnRe = /【检定[：:]\s*([^|\]]+?)\s*\|\s*(DC|技能)?\s*(\d{1,3})\s*】/gi;
  for (const m of text.matchAll(cnRe)) {
    const label = m[1].trim();
    const kind = (m[2] || 'DC').toUpperCase();
    const target = parseInt(m[3], 10);
    if (!label || !Number.isFinite(target)) continue;
    const mode: 'dc' | 'coc' = kind === '技能' ? 'coc' : 'dc';
    const key = `${mode}:${label}:${target}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ label, target, mode, raw: m[0] });
    }
  }

  const enRe = /\[CHECK[：:]\s*([^/\]]+?)\s*\/\s*(DC|SKILL)?\s*(\d{1,3})\s*\]/gi;
  for (const m of text.matchAll(enRe)) {
    const label = m[1].trim();
    const kind = (m[2] || 'DC').toUpperCase();
    const target = parseInt(m[3], 10);
    if (!label || !Number.isFinite(target)) continue;
    const mode: 'dc' | 'coc' = kind === 'SKILL' ? 'coc' : 'dc';
    const key = `${mode}:${label}:${target}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push({ label, target, mode, raw: m[0] });
    }
  }

  return results;
}

/**
 * 生成注入系统提示词的 TRPG 规则裁定指南。
 */
export function buildTrpgPromptRule(preset?: TrpgRulePreset): string {
  if (!preset || preset === 'none') return '';
  if (preset === 'coc7') {
    return [
      '【TRPG 规则模式：克苏鲁的呼唤 7 版 (d100)】',
      '- 遇到需要技能判定或风险探索时，不要替玩家决定骰子结果，请在回复末尾另起一行输出：【检定：技能名|技能数字】（例如：【检定：侦查|技能50】），并等待玩家投骰。',
      '- 收到「🎲 【CoC 检定】」或「🎲 【掷骰】」的客观结果后，严格按大成功/极难/困难/普通/失败/大失败描写后果，禁止篡改结果。',
    ].join('\n');
  }
  if (preset === 'dnd5e') {
    return [
      '【TRPG 规则模式：DND 5E (1d20)】',
      '- 遇到高风险检定、攻击、说服或豁免时，不要替玩家代投，请在回复末尾另起一行输出：【检定：技能或属性名|DC数字】（例如：【检定：察觉|DC14】），并等待玩家投骰。',
      '- 收到「🎲 【掷骰】」的客观点数后，严格对比 DC 判定成败并推进剧情，禁止篡改点数。',
    ].join('\n');
  }
  return [
    '【TRPG 通用规则模式】',
    '- 关键行动需要随机判定时，在回复末尾另起一行输出：【检定：行动或属性|DC数字】或【检定：技能|技能数字】，等待玩家投骰后再结算后果。',
    '- 严格遵守玩家发送的「🎲 【掷骰】」客观结果，不得私自改写成功或失败。',
  ].join('\n');
}
