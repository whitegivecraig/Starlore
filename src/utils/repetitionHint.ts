/**
 * 长线复读轻提醒（v0.7.4 M3）。
 *
 * 500 轮真机压测里 `repetition_overlap` 是出现最多的中档问题之一：
 * 模型在长上下文里会整段复述上一轮的话，或者自己跟自己重复同一句。
 * 这里只做「生成结束后的一次纯函数检测」，由 UI 决定是否给一条不挡路的提示，
 * 不做强行截断、不自动改设置、不干扰流式输出。
 */

export type RepetitionLevel = 'none' | 'mild' | 'strong';

export interface RepetitionHint {
  level: RepetitionLevel;
  /** 重复比例：取「自身重复」与「与上一条重复」两者的较大值（0~1） */
  overlapRatio: number;
  /** 第一个重复片段（用于提示里展示，没有则为空串） */
  sample: string;
}

/** 短于这个字符数的回复不做判断：短句本来就可能相似 */
export const REPETITION_MIN_CHARS = 80;
/** 比对窗口大小（规范化后的字符数） */
export const REPETITION_WINDOW = 12;
/** 达到这个比例算「明显复读」 */
export const REPETITION_STRONG_RATIO = 0.5;
/** 达到这个比例算「有点像在复读」 */
export const REPETITION_MILD_RATIO = 0.25;
/** 至少要有这么多窗口才判：窗口太少时比例波动太大 */
const MIN_WINDOWS = 3;

/** 去掉空白、标点与符号，只留文字本身（中英文都按字符算） */
export function normalizeForRepetition(text: string): string {
  let out = '';
  for (const ch of String(text ?? '')) {
    if (/\s/.test(ch)) continue;
    const code = ch.codePointAt(0) ?? 0;
    // ASCII 标点 / 符号 与 常见中文标点直接跳过
    if (code < 0x80 && !/[A-Za-z0-9]/.test(ch)) continue;
    if ('，。！？；：、“”‘’（）《》【】…—·～'.includes(ch)) continue;
    out += ch;
  }
  return out;
}

function sliceWindows(norm: string, size: number): string[] {
  // 逐字符滑动：重复段可能从任意位置开始，定长切块会错位漏判
  const windows: string[] = [];
  for (let i = 0; i + size <= norm.length; i += 1) {
    windows.push(norm.slice(i, i + size));
  }
  return windows;
}

function emptyHint(): RepetitionHint {
  return { level: 'none', overlapRatio: 0, sample: '' };
}

/**
 * 检测一段回复是否在复读。
 * @param text 最新一条 assistant 回复
 * @param previous 上一条 assistant 回复（可选）：用来发现「原样复述上一轮」
 */
export function detectRepetition(text: string, previous?: string): RepetitionHint {
  const norm = normalizeForRepetition(text);
  if (norm.length < REPETITION_MIN_CHARS) return emptyHint();

  const windows = sliceWindows(norm, REPETITION_WINDOW);
  if (windows.length < MIN_WINDOWS) return emptyHint();

  // 1) 自身重复：同一条回复里同一窗口出现两次及以上
  const counts = new Map<string, number>();
  for (const w of windows) counts.set(w, (counts.get(w) ?? 0) + 1);
  let selfRepeated = 0;
  let firstSelfSample = '';
  for (const w of windows) {
    if ((counts.get(w) ?? 0) > 1) {
      selfRepeated += 1;
      if (!firstSelfSample) firstSelfSample = w;
    }
  }
  const selfRatio = selfRepeated / windows.length;

  // 2) 跨轮重复：本条窗口在上一轮里原样出现过
  let crossRatio = 0;
  let firstCrossSample = '';
  if (typeof previous === 'string' && previous.trim().length > 0) {
    const prevNorm = normalizeForRepetition(previous);
    if (prevNorm.length >= REPETITION_MIN_CHARS) {
      const prevSet = new Set(sliceWindows(prevNorm, REPETITION_WINDOW));
      let shared = 0;
      for (const w of windows) {
        if (prevSet.has(w)) {
          shared += 1;
          if (!firstCrossSample) firstCrossSample = w;
        }
      }
      crossRatio = shared / windows.length;
    }
  }

  const overlapRatio = Math.max(selfRatio, crossRatio);
  const level: RepetitionLevel =
    overlapRatio >= REPETITION_STRONG_RATIO
      ? 'strong'
      : overlapRatio >= REPETITION_MILD_RATIO
        ? 'mild'
        : 'none';
  if (level === 'none') return emptyHint();

  const sample = selfRatio >= crossRatio ? firstSelfSample : firstCrossSample;
  return { level, overlapRatio: Math.round(overlapRatio * 100) / 100, sample };
}