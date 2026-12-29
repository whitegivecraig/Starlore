/**
 * Sidecar 变量补算兜底（纯逻辑，零 UI 依赖；点击时按需动态导入，首屏 0 B）。
 *
 * 解决主模型（如 DeepSeek 或弱模型）写完精彩剧情后忘记输出 <UpdateVariable>（“画大饼”）的问题：
 * 复用现有 Sidecar（worldEvolve 任务档）根据最新一段正文与当前追踪变量做一次轻量增量提取，
 * 经由 guardVariableUpdates 夹紧边界后回写到最新消息快照。
 */
import type { ApiConfig, ChatMessage } from '../types/index.ts';
import type { VariableMap } from './macroRegistry.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';
import { computeVarDiff, guardVariableUpdates, isExtContextVarKey, type VarDiffItem } from './varDiff.ts';

export interface VarSidecarOp {
  op: 'add' | 'set';
  key: string;
  value: string | number;
}

export interface VarSidecarSyncResult {
  nextVariables: VariableMap;
  diffs: VarDiffItem[];
  clampedKeys: string[];
  changed: boolean;
}

function extractJsonObject(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  return start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
}

/** 纯函数解析模型返回的补算 JSON（脏输出安全降级为空数组） */
export function parseVarSyncOps(raw: string): VarSidecarOp[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(raw));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const list = (parsed as { updates?: unknown }).updates;
  if (!Array.isArray(list)) return [];

  const ops: VarSidecarOp[] = [];
  for (const item of list.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === 'string' ? rec.key.trim() : '';
    const op = rec.op === 'add' ? 'add' : rec.op === 'set' ? 'set' : null;
    if (!key || !op || isExtContextVarKey(key) || key.startsWith('__global__:')) continue;
    if (op === 'add') {
      const n = typeof rec.value === 'number' ? rec.value : Number(rec.value);
      if (Number.isFinite(n) && n !== 0) ops.push({ op: 'add', key, value: n });
    } else if (typeof rec.value === 'number' && Number.isFinite(rec.value)) {
      ops.push({ op: 'set', key, value: rec.value });
    } else if (typeof rec.value === 'string' && rec.value.trim()) {
      ops.push({ op: 'set', key, value: rec.value.trim().slice(0, 40) });
    }
  }
  return ops;
}

/** 将补算操作应用到基线变量并经单轮护栏收敛 */
export function applyVarSyncOps(
  baseVars: VariableMap | undefined,
  ops: readonly VarSidecarOp[]
): VarSidecarSyncResult {
  const draft: VariableMap = { ...(baseVars ?? {}) };
  for (const item of ops) {
    if (item.op === 'add' && typeof item.value === 'number') {
      draft[item.key] = (Number(draft[item.key] ?? 0) || 0) + item.value;
    } else {
      draft[item.key] = item.value;
    }
  }
  const { variables: nextVariables, clampedKeys } = guardVariableUpdates(baseVars, draft);
  const diffs = computeVarDiff(baseVars, nextVariables, 12);
  return {
    nextVariables,
    diffs,
    clampedKeys,
    changed: diffs.length > 0,
  };
}

/** 调用旁路/主模型根据最新对话正文补算遗漏的变量变更 */
export async function syncVariablesFromReplyWithAi(params: {
  apiConfig: ApiConfig;
  recentMessages: readonly ChatMessage[];
  currentVariables?: VariableMap;
  trackAffection: boolean;
  charName: string;
  castNames: readonly string[];
  signal?: AbortSignal;
}): Promise<VarSidecarSyncResult> {
  const { apiConfig, recentMessages, currentVariables, trackAffection, charName, castNames, signal } = params;
  const visibleVars = Object.fromEntries(
    Object.entries(currentVariables ?? {})
      .filter(([k]) => !k.startsWith('__global__:') && !isExtContextVarKey(k))
      .slice(0, 24)
  );
  const recentLines = recentMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-4)
    .map((m) => `${m.role === 'user' ? (m.personaName || '玩家') : (m.speakerName || charName)}：${m.content.slice(0, 420)}`)
    .join('\n\n');

  const trackedHint = trackAffection
    ? `可追踪的好感/心情键：${[charName, ...castNames].slice(0, 5).map((n) => `${n}_好感(-5~+5), ${n}_心情`).join('；')}。`
    : '本场未开启好感追踪，仅检查已有自定义状态变量是否变化。';

  const prompt = [
    '你是文字角色扮演的轻量状态核对员。请只根据最后一段剧情中**确实已经发生**的变化，提取遗漏的变量增量。',
    '规则：',
    '1. 严格只输出合法 JSON：{"updates":[{"op":"add"|"set","key":"变量名","value":数值或短文本}]}。',
    '2. 若正文没有明确造成数值/物品/好感/心情变化，必须输出 {"updates":[]}，绝不凭空编造。',
    '3. 优先沿用「当前已有变量」里的键名；单轮好感 add 控制在 -5 到 +5 之间；心情不超过 8 字。',
    trackedHint,
    `当前已有变量：${JSON.stringify(visibleVars)}`,
    `最近剧情：\n${recentLines}`,
  ].join('\n');

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'worldEvolve',
    temperature: 0.15,
    maxTokens: 320,
    signal,
    messages: [{ role: 'user', content: prompt }],
  });

  const ops = parseVarSyncOps(raw);
  return applyVarSyncOps(currentVariables, ops);
}
