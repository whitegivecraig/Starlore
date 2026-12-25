/**
 * 预算计算与字符裁剪：摘要字数上限、输出 token 预算、按段拟合。
 * 行为与原 sessionMemory.ts 完全一致。
 */

import {
  SECTIONS,
  clipSentence,
  dedupeSectionLines,
  partBody,
  partTitle,
} from './shared.ts';

/** 单条消息进摘要提示词的字数上限，超出只取开头（避免一条长文吃光整批预算） */
export const MESSAGE_CHAR_LIMIT = 500;
export const SUMMARY_CHAR_LIMIT_MIN = 1200;
export const SUMMARY_CHAR_LIMIT_MAX = 6000;
/** 缺省摘要字数上限（用户未配置时的回落值） */
export const SUMMARY_CHAR_LIMIT = 3000;

/** 摘要请求的输出预算：旧摘要要整段保留，预算必须随它一起长 */
const SUMMARY_MIN_TOKENS = 2600;
/** 多数兼容接口（GLM / Qwen 等）单次输出上限在 4096，超过会直接 400 */
export const SUMMARY_MAX_TOKENS = 4096;

/** 把用户设置的字数上限收敛到合法区间（缺省或脏数据一律回落到 3000） */
export function resolveSummaryCharLimit(value?: number | null): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return SUMMARY_CHAR_LIMIT;
  }
  return Math.min(SUMMARY_CHAR_LIMIT_MAX, Math.max(SUMMARY_CHAR_LIMIT_MIN, Math.round(value)));
}

/**
 * 计算本次总结的 max_tokens。
 * 固定 1400 时，第二轮起「旧摘要 + 新剧情」必然写不完，输出会被 length 掐断；
 * 这里按摘要字数上限与旧摘要长度给足空间，并留出重试扩容的余量。
 */
export function summaryTokenBudget(
  previousSummary?: string | null,
  charLimit = SUMMARY_CHAR_LIMIT
): number {
  const limit = resolveSummaryCharLimit(charLimit);
  const prevChars = previousSummary?.length ?? 0;
  // 中文在不同分词器下约 1~1.7 字/token，按 1 字 ≈ 1 token 留足，避免写到一半被掐断
  const needed = Math.ceil(limit * 1.1) + Math.ceil(prevChars * 0.25);
  return Math.min(SUMMARY_MAX_TOKENS, Math.max(SUMMARY_MIN_TOKENS, needed));
}

/**
 * 按行边界裁剪摘要，避免 slice 把句子/标题劈成两半。
 * 硬切最常丢掉的正是最后一段【世界变化】，这里至少保证切在完整的一行之后。
 */
export function clipSummaryText(text: string, limit = SUMMARY_CHAR_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const head = trimmed.slice(0, Math.max(0, limit - 1));
  const floor = limit * 0.5;
  const newlineCut = Math.max(head.lastIndexOf('\n\n'), head.lastIndexOf('\n'));
  const sentenceCut = Math.max(
    head.lastIndexOf('。'),
    head.lastIndexOf('！'),
    head.lastIndexOf('？')
  );
  let kept: string;
  if (newlineCut > floor) kept = head.slice(0, newlineCut);
  // 没有换行可退时退到句号边界，别把一句话劈开
  else if (sentenceCut > floor) kept = head.slice(0, sentenceCut + 1);
  else kept = head;
  const body = kept.trimEnd() || head.trimEnd();
  return `${body}…`;
}

/**
 * 把解析出的五段装配成最终摘要：超长时**按比例分配每段预算**后各自裁剪，
 * 而不是从头硬切——硬切会整段丢掉【世界变化】，且每次丢多少全看切点落在哪。
 * 这样五段标题永远齐全，长度也稳定在预算附近。
 */
export function fitSummarySections(parts: string[], charLimit = SUMMARY_CHAR_LIMIT): string {
  const limit = resolveSummaryCharLimit(charLimit);
  const ordered = SECTIONS.map((s) => parts.find((p) => partTitle(p) === s)).filter(
    (p): p is string => !!p
  );
  const extras = parts.filter((p) => !(SECTIONS as readonly string[]).includes(partTitle(p)));
  // 先做段内去重：重复句会白占预算，还把「没去重的原文」从短摘要的早退分支里漏过去
  const all = [...ordered, ...extras]
    .map((p) => {
      const body = dedupeSectionLines(partBody(p));
      return body ? `【${partTitle(p)}】\n${body}` : '';
    })
    .filter((p): p is string => !!p);
  if (all.length === 0) return '';
  const joined = all.join('\n\n');
  if (joined.length <= limit) return joined;

  const overhead =
    all.reduce((sum, p) => sum + partTitle(p).length + 2, 0) + 2 * (all.length - 1);
  const budget = Math.max(200, limit - overhead);
  const bodies = all.map(partBody);
  const totalBody = bodies.reduce((sum, b) => sum + b.length, 0) || 1;
  // 按各段实际长度占比分配，短段不浪费、长段不会被整段砍掉
  const caps = bodies.map((b) => Math.floor((b.length / totalBody) * budget));
  // 极短的段给个保底，差额从最长的那段里扣回来，总长仍不超预算
  const MIN_SECTION = 60;
  for (let i = 0; i < caps.length; i += 1) {
    if (bodies[i].length <= caps[i] || caps[i] >= MIN_SECTION) continue;
    const need = Math.min(MIN_SECTION, bodies[i].length) - caps[i];
    const donor = caps.indexOf(Math.max(...caps));
    if (donor !== i && caps[donor] - need >= MIN_SECTION) {
      caps[donor] -= need;
      caps[i] += need;
    }
  }
  return all
    .map((p, i) => `【${partTitle(p)}】\n${clipSentence(bodies[i], caps[i])}`)
    .join('\n\n');
}

export interface FourSegmentBudgetInput {
  /** 总字符预算上限 */
  totalCharsBudget: number;
  /** 静态底座实际字符数（系统指令 + 角色卡 + 面具） */
  staticChars: number;
  /** 永恒记忆实际字符数 */
  memoryChars: number;
  /** 世界书与深层召回实际字符数 */
  worldbookAndRagChars: number;
  /** 原文窗口实际字符数 */
  windowChars: number;
}

export interface FourSegmentBudgetSegment {
  key: 'static' | 'memory' | 'worldbookAndRag' | 'window';
  label: string;
  usedChars: number;
  capChars: number;
  overBudget: boolean;
}

export interface FourSegmentBudgetReport {
  totalCharsBudget: number;
  totalUsedChars: number;
  estimatedTokens: number;
  overBudget: boolean;
  segments: FourSegmentBudgetSegment[];
}

/**
 * 四段分项硬预算报告（v0.7.0 M1）：
 * 把提示词预算拆为 静态底座 / 永恒记忆 / 世界书与召回 / 原文窗 四段，
 * 避免模型输出长度变化掩盖真正的记忆泄漏。
 */
export function computeFourSegmentBudget(input: FourSegmentBudgetInput): FourSegmentBudgetReport {
  const totalBudget = Math.max(1000, Math.round(input.totalCharsBudget || 0));
  const staticCap = Math.min(Math.max(0, Math.round(input.staticChars)), Math.round(totalBudget * 0.45));
  const memoryCap = Math.round(totalBudget * 0.2);
  const worldCap = Math.round(totalBudget * 0.2);
  const windowCap = Math.max(400, totalBudget - staticCap - memoryCap - worldCap);

  const mk = (
    key: FourSegmentBudgetSegment['key'],
    label: string,
    usedRaw: number,
    capChars: number
  ): FourSegmentBudgetSegment => {
    const usedChars = Math.max(0, Math.round(usedRaw || 0));
    return { key, label, usedChars, capChars, overBudget: usedChars > capChars };
  };

  const segments: FourSegmentBudgetSegment[] = [
    mk('static', '静态底座', input.staticChars, staticCap),
    mk('memory', '永恒记忆', input.memoryChars, memoryCap),
    mk('worldbookAndRag', '世界书与召回', input.worldbookAndRagChars, worldCap),
    mk('window', '原文窗口', input.windowChars, windowCap),
  ];
  const totalUsedChars = segments.reduce((sum, s) => sum + s.usedChars, 0);
  // 粗略估算 Token（中文偏 1 字 ≈ 0.85~1 token，按保守 0.9 估算用于预算展示）
  const estimatedTokens = Math.ceil(totalUsedChars * 0.9);
  return {
    totalCharsBudget: totalBudget,
    totalUsedChars,
    estimatedTokens,
    overBudget: totalUsedChars > totalBudget || segments.some((s) => s.overBudget),
    segments,
  };
}
