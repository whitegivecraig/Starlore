import type { ApiConfig, Worldbook, WorldbookEntry } from '../types/index.ts';
import { estimateTokens } from './contextBudget.ts';
import { uid } from './id.ts';
import type { requestChatCompletion } from './llmClient.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';

export interface WorldbookSizeReport {
  totalChars: number;
  estimatedTokens: number;
  globalLoreChars: number;
  entryCount: number;
  alwaysActiveChars: number;
  heavyEntries: Array<{ id: string; title: string; chars: number; alwaysActive: boolean }>;
  isHuge: boolean;
}

export const HUGE_WORLDBOOK_CHARS = 20_000;
export const HEAVY_ENTRY_CHARS = 1_500;
export const SAFE_CHUNK_CHARS = 5_000;

const GENERIC_META_WORDS = new Set([
  'full', 'lore', 'condensed', 'overview', 'summary', 'world', 'info', 'entry',
  '设定', '背景', '总纲', '介绍', '说明', '条目', '世界观', '世界书', '补充', '详情',
]);

const PURE_NUMBER_RE = /^\d+$/;

const REFUSAL_OR_CHATTER_RE =
  /^(?:抱歉|对不起|无法|不能|请提供|我需要你提供|sorry|i cannot|i can't|as an ai)/i;

/**
 * 诊断世界书体量与「吞 Token 大户」：
 * 识别总字数、常驻空耗字数，以及超过阈值的超长词条。
 */
export function analyzeWorldbookSize(
  wb: Worldbook,
  heavyThreshold = HEAVY_ENTRY_CHARS
): WorldbookSizeReport {
  const globalLoreChars = wb.globalLore.length;
  let totalChars = globalLoreChars;
  let alwaysActiveChars = 0;
  const heavyEntries: WorldbookSizeReport['heavyEntries'] = [];

  for (const entry of wb.entries) {
    if (!entry.enabled) continue;
    const len = entry.content.length;
    totalChars += len;
    if (entry.alwaysActive) alwaysActiveChars += len;
    if (len >= heavyThreshold) {
      heavyEntries.push({
        id: entry.id,
        title: entry.title || '未命名条目',
        chars: len,
        alwaysActive: entry.alwaysActive,
      });
    }
  }

  heavyEntries.sort((a, b) => b.chars - a.chars);

  return {
    totalChars,
    estimatedTokens:
      estimateTokens('x'.repeat(Math.min(totalChars, 1_000_000))) *
      (totalChars > 1_000_000 ? Math.ceil(totalChars / 1_000_000) : 1),
    globalLoreChars,
    entryCount: wb.entries.length,
    alwaysActiveChars,
    heavyEntries: heavyEntries.slice(0, 8),
    isHuge:
      totalChars >= HUGE_WORLDBOOK_CHARS ||
      alwaysActiveChars >= 4_000 ||
      heavyEntries.length > 0,
  };
}

function cleanTextLossless(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 从标题与正文高频专有名词中提取真实可用的触发关键词，
 * 过滤掉「Full / Lore / Condensed / 设定 / 总纲」这类对话里绝不会出现的元词汇。
 */
export function deriveMeaningfulKeywords(title: string, content: string): string[] {
  const candidates = new Map<string, number>();
  const add = (word: string, weight: number) => {
    const clean = word.trim();
    if (clean.length < 2 || clean.length > 24) return;
    if (PURE_NUMBER_RE.test(clean)) return;
    if (GENERIC_META_WORDS.has(clean.toLowerCase())) return;
    candidates.set(clean, (candidates.get(clean) ?? 0) + weight);
  };

  for (const part of title
    .replace(/[【】[\]()（）《》「」\-—_:：]/g, ' ')
    .split(/[\s,，、/|·]+/)) {
    add(part, 5);
  }

  // 抓取正文中的【】/「」/加粗词与英文首字母大写专有名词
  for (const m of content.matchAll(/(?:【([^】]{2,16})】|「([^」]{2,16})」|\*\*([^*]{2,20})\*\*)/g)) {
    const hit = m[1] || m[2] || m[3];
    if (hit) add(hit, 3);
  }
  for (const m of content.matchAll(/\b([A-Z][a-zA-Z]{2,18})\b/g)) {
    add(m[1], 1);
  }

  // 若标题与格式标记都未提取到有效词（如「条目 12」+ 纯中文正文），从前 1500 字提取高频中文词根
  if (candidates.size === 0 && content.length > 0) {
    const sample = content.slice(0, 1500);
    const freq = new Map<string, number>();
    for (const seg of sample.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
      const span = seg[0];
      for (let i = 0; i <= span.length - 2; i += 1) {
        const bi = span.slice(i, i + 2);
        if (!GENERIC_META_WORDS.has(bi)) {
          freq.set(bi, (freq.get(bi) ?? 0) + 1);
        }
      }
    }
    for (const [w, count] of freq.entries()) {
      if (count >= 2) add(w, count);
    }
  }

  return Array.from(candidates.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([w]) => w);
}

/**
 * 零成本无损瘦身（0 Token）：
 * 1. 清理 HTML 注释、多余空行与行尾空白；
 * 2. 将超长常驻条目（>= 800 字）转为「按关键词触发」（从标题与正文专有名词提炼关键词，避免变成死词条）。
 * 返回全新 Worldbook 副本，不改动原对象。
 */
export function compactWorldbookLossless(
  wb: Worldbook,
  options: { demoteHeavyAlwaysActive?: boolean; demoteMinChars?: number } = {}
): {
  worldbook: Worldbook;
  beforeChars: number;
  afterChars: number;
  demotedCount: number;
} {
  const demote = options.demoteHeavyAlwaysActive !== false;
  const demoteMin = options.demoteMinChars ?? 800;

  let beforeChars = wb.globalLore.length;
  const nextGlobalLore = cleanTextLossless(wb.globalLore);
  let afterChars = nextGlobalLore.length;
  let demotedCount = 0;

  const nextEntries: WorldbookEntry[] = wb.entries.map((entry) => {
    beforeChars += entry.content.length;
    const cleaned = cleanTextLossless(entry.content);
    afterChars += cleaned.length;

    let alwaysActive = entry.alwaysActive;
    let keywords = [...entry.keywords];

    if (demote && alwaysActive && cleaned.length >= demoteMin) {
      if (keywords.length === 0) {
        keywords = deriveMeaningfulKeywords(entry.title, cleaned);
      }
      if (keywords.length > 0) {
        alwaysActive = false;
        demotedCount += 1;
      }
    }

    return {
      ...entry,
      id: uid('wbe'),
      content: cleaned,
      alwaysActive,
      keywords,
    };
  });

  const baseName = wb.name.replace(/(?:（(?:精简版|提炼版)）)+$/, '');
  return {
    worldbook: {
      ...wb,
      id: uid('wb'),
      name: `${baseName}（精简版）`,
      globalLore: nextGlobalLore,
      entries: nextEntries,
    },
    beforeChars,
    afterChars,
    demotedCount,
  };
}

/**
 * 安全分片器：按段落 / 换行 / 句号切分超大文本，保证每片严格 <= maxChunkChars，
 * 防止 80 万字超大世界卡一次性塞给旁路模型导致超上下文报错。
 */
export function chunkTextSafely(text: string, maxChunkChars = SAFE_CHUNK_CHARS): string[] {
  const safeMax = Math.max(
    200,
    Math.floor(Number.isFinite(maxChunkChars) ? maxChunkChars : SAFE_CHUNK_CHARS)
  );
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= safeMax) return [trimmed];

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    const end = Math.min(cursor + safeMax, trimmed.length);
    if (end === trimmed.length) {
      chunks.push(trimmed.slice(cursor).trim());
      break;
    }
    const windowSlice = trimmed.slice(cursor, end);
    let splitOffset = Math.max(
      windowSlice.lastIndexOf('\n\n'),
      windowSlice.lastIndexOf('\n'),
      windowSlice.lastIndexOf('。'),
      windowSlice.lastIndexOf('. ')
    );
    if (splitOffset < Math.floor(safeMax * 0.4)) {
      splitOffset = windowSlice.length;
    } else {
      splitOffset += 1;
    }
    const part = trimmed.slice(cursor, cursor + splitOffset).trim();
    if (part) chunks.push(part);
    cursor += splitOffset;
  }
  return chunks;
}

function stripAiChatter(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:好的[，,。！!]?|明白[，,。！!]?)\s*(?:以下是|为您)?(?:提炼|压缩|归并)?(?:后的)?(?:设定|内容|要点)?[:：]?\s*/i, '')
    .trim();
}

/**
 * 校验模型输出是否可信：
 * - 拒绝空输出、拒答套话或明显过短（< 30 字）的异常截断；
 * - 拒绝反向膨胀（比原文还长）；
 * 校验不通过返回 null，调用方自动保留原文以防丢数据或被现编废话覆盖。
 */
export function validateCompressedOutput(sourceText: string, aiOutput: string): string | null {
  const cleaned = stripAiChatter(aiOutput);
  if (cleaned.length < 30) return null;
  if (REFUSAL_OR_CHATTER_RE.test(cleaned)) return null;
  if (cleaned.length >= sourceText.length) return null;
  return cleaned;
}

export interface AiCompressProgress {
  done: number;
  total: number;
  currentTitle: string;
  savedChars: number;
}

async function compressBlockInBatches(params: {
  title: string;
  text: string;
  targetChars: number;
  chunkSize: number;
  apiConfig: ApiConfig;
  signal?: AbortSignal;
  requester?: typeof requestChatCompletion;
}): Promise<{ text: string; fellBack: boolean }> {
  const chunks = chunkTextSafely(params.text, params.chunkSize);
  const compressedParts: string[] = [];
  let fellBack = false;

  for (let i = 0; i < chunks.length; i += 1) {
    if (params.signal?.aborted) throw new Error('已取消提炼');
    const chunk = chunks[i];
    const partLimit = Math.max(
      260,
      Math.round(params.targetChars / Math.max(1, chunks.length))
    );
    let out = '';
    try {
      out = await requestTaskChatCompletion({
        apiConfig: params.apiConfig,
        task: 'summary',
        temperature: 0.1,
        maxTokens: Math.min(1800, Math.max(400, partLimit * 2)),
        signal: params.signal,
        requester: params.requester,
        messages: [
          {
            role: 'system',
            content:
              '你是严格忠于原文的世界观设定压缩助手。\n' +
              '铁律：\n' +
              '1. 只准删减修饰与重复废话、提炼原文已有事实；\n' +
              '2. 严禁脑补、续写、猜测或编造任何原文没有的人物、地名、数值、事件或规则；\n' +
              '3. 务必保留全部专有名词（人名/地名/势力/物品/境界）与硬性数值规则。\n' +
              '直接输出压缩后的正文，不要寒暄或解释。',
          },
          {
            role: 'user',
            content:
              `条目：「${params.title}」（第 ${i + 1}/${chunks.length} 段）\n` +
              `目标字数上限：约 ${partLimit} 字以内\n\n` +
              chunk,
          },
        ],
      });
    } catch (err) {
      if (params.signal?.aborted) throw err;
      // 单片请求异常时不丢整批成果，自动保留原文切片
      fellBack = true;
      compressedParts.push(chunk);
      continue;
    }
    const validated = validateCompressedOutput(chunk, out);
    if (validated) {
      compressedParts.push(validated);
    } else {
      fellBack = true;
      compressedParts.push(chunk);
    }
  }

  const merged = compressedParts.join('\n');
  if (chunks.length === 1 || merged.length <= params.targetChars * 1.25 || fellBack) {
    return { text: merged, fellBack };
  }

  const finalMerged = await requestTaskChatCompletion({
    apiConfig: params.apiConfig,
    task: 'summary',
    temperature: 0.1,
    maxTokens: Math.min(2000, Math.max(500, params.targetChars * 2)),
    signal: params.signal,
    requester: params.requester,
    messages: [
      {
        role: 'system',
        content:
          '将分段提炼的设定要点去重归并为一篇精简设定。严禁编造或添加原文没有的设定，保留全部专有名词与硬规则，直接输出正文。',
      },
      {
        role: 'user',
        content: `条目：「${params.title}」（约 ${params.targetChars} 字以内）\n\n${merged}`,
      },
    ],
  });
  const validatedFinal = validateCompressedOutput(merged, finalMerged);
  return { text: validatedFinal ?? merged, fellBack };
}

/**
 * 分批 AI 提炼压缩大世界卡（优先走 Sidecar 旁路模型）：
 * - 仅对超出 minEntryChars（默认 1200 字）的超长世界观/条目安全分片提炼；
 * - 若原条目本为常驻且提炼后已压到 1200 字以内，自动恢复常驻避免关键总纲失踪；
 * - 若模型输出拒答/过短/反向膨胀，自动保留原文防丢数据；
 * - 原世界卡完整保留，结果另存为「xxx（提炼版）」新副本。
 */
export async function compressWorldbookWithAi(params: {
  worldbook: Worldbook;
  apiConfig: ApiConfig;
  minEntryChars?: number;
  targetEntryChars?: number;
  chunkSize?: number;
  signal?: AbortSignal;
  requester?: typeof requestChatCompletion;
  onProgress?: (progress: AiCompressProgress) => void;
}): Promise<{
  worldbook: Worldbook;
  beforeChars: number;
  afterChars: number;
  compressedCount: number;
  fallbackCount: number;
}> {
  const minChars = params.minEntryChars ?? 1_200;
  const targetChars = params.targetEntryChars ?? 500;
  const chunkSize = params.chunkSize ?? SAFE_CHUNK_CHARS;

  const origAlwaysActive = new Map(params.worldbook.entries.map((e) => [e.id, e.alwaysActive]));
  const baseLossless = compactWorldbookLossless(params.worldbook, {
    demoteHeavyAlwaysActive: true,
  });
  const wb = baseLossless.worldbook;

  const heavyList = wb.entries.filter((e) => e.enabled && e.content.length > minChars);
  const compressGlobal = wb.globalLore.length > minChars;
  const total = heavyList.length + (compressGlobal ? 1 : 0);

  let done = 0;
  let savedChars = Math.max(0, baseLossless.beforeChars - baseLossless.afterChars);
  let compressedCount = 0;
  let fallbackCount = 0;

  let nextGlobalLore = wb.globalLore;
  if (compressGlobal) {
    params.onProgress?.({ done, total, currentTitle: '世界观总纲', savedChars });
    const res = await compressBlockInBatches({
      title: '世界观总纲',
      text: wb.globalLore,
      targetChars: Math.max(targetChars, 800),
      chunkSize,
      apiConfig: params.apiConfig,
      signal: params.signal,
      requester: params.requester,
    });
    if (res.fellBack) fallbackCount += 1;
    else compressedCount += 1;
    savedChars += Math.max(0, wb.globalLore.length - res.text.length);
    nextGlobalLore = res.text;
    done += 1;
    params.onProgress?.({ done, total, currentTitle: '世界观总纲', savedChars });
  }

  const nextEntries: WorldbookEntry[] = [];
  for (let idx = 0; idx < wb.entries.length; idx += 1) {
    const entry = wb.entries[idx];
    const origEntry = params.worldbook.entries[idx];
    if (!entry.enabled || entry.content.length <= minChars) {
      nextEntries.push(entry);
      continue;
    }
    params.onProgress?.({ done, total, currentTitle: entry.title || '未命名条目', savedChars });
    const res = await compressBlockInBatches({
      title: entry.title || '未命名条目',
      text: entry.content,
      targetChars,
      chunkSize,
      apiConfig: params.apiConfig,
      signal: params.signal,
      requester: params.requester,
    });
    if (res.fellBack) fallbackCount += 1;
    else compressedCount += 1;
    savedChars += Math.max(0, entry.content.length - res.text.length);
    const wasAlways = origEntry ? origAlwaysActive.get(origEntry.id) === true : false;
    // 原先是常驻且提炼后体积可控（<= 1200 字），恢复常驻确保核心设定不失踪
    const keepAlways = wasAlways && res.text.length <= minChars;
    nextEntries.push({
      ...entry,
      content: res.text,
      alwaysActive: keepAlways ? true : entry.alwaysActive,
    });
    done += 1;
    params.onProgress?.({ done, total, currentTitle: entry.title || '未命名条目', savedChars });
  }

  const afterChars =
    nextGlobalLore.length + nextEntries.reduce((sum, e) => sum + e.content.length, 0);
  const baseName = params.worldbook.name.replace(/(?:（(?:精简版|提炼版)）)+$/, '');

  return {
    worldbook: {
      ...wb,
      id: uid('wb'),
      name: `${baseName}（提炼版）`,
      globalLore: nextGlobalLore,
      entries: nextEntries,
    },
    beforeChars: baseLossless.beforeChars,
    afterChars,
    compressedCount,
    fallbackCount,
  };
}
