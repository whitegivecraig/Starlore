import type { PlotGoal, PlotPlan } from '../types/index.ts';

/**
 * 玩家规定的大致剧情 / 玩法
 *
 * 模型在正文最后另起一行输出【剧情进度：1,3】表示第 1、3 项目标已达成。
 * 这里负责解析标记、从正文里剥离，以及把旧数据补全成完整结构。
 */

export function normalizePlotPlan(raw?: Partial<PlotPlan> | null): PlotPlan {
  const goals: PlotGoal[] = Array.isArray(raw?.goals)
    ? raw.goals
        .filter((g) => g && typeof g.text === 'string' && g.text.trim())
        .map((g) => ({
          id: typeof g.id === 'string' && g.id ? g.id : `goal-${Math.random().toString(36).slice(2, 8)}`,
          text: g.text.trim(),
          done: g.done === true,
        }))
    : [];
  const strictness =
    raw?.strictness === 'loose' || raw?.strictness === 'strict' ? raw.strictness : 'balanced';
  const trpgPreset =
    raw?.trpgPreset === 'dnd5e' || raw?.trpgPreset === 'coc7' || raw?.trpgPreset === 'custom'
      ? raw.trpgPreset
      : 'none';
  return {
    enabled: raw?.enabled === true,
    premise: typeof raw?.premise === 'string' ? raw.premise : '',
    rules: typeof raw?.rules === 'string' ? raw.rules : '',
    goals,
    strictness,
    trpgPreset,
  };
}

/** 从各种形状的 JSON 里挖出一份剧情配置：整包备份 / 单个存档 / 裸 PlotPlan 都认 */
function extractPlotFromJson(value: unknown, depth = 0): Partial<PlotPlan> | null {
  if (!value || typeof value !== 'object' || depth > 4) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = extractPlotFromJson(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const obj = value as Record<string, unknown>;
  // 存档对象里嵌着 plot
  if (obj.plot && typeof obj.plot === 'object') return obj.plot as Partial<PlotPlan>;
  // 整包备份：从 sessions 里找第一个带剧情的
  if (Array.isArray(obj.sessions)) return extractPlotFromJson(obj.sessions, depth + 1);
  // 裸 PlotPlan
  if (typeof obj.premise === 'string' || typeof obj.rules === 'string' || Array.isArray(obj.goals)) {
    return obj as Partial<PlotPlan>;
  }
  return null;
}

/** 标题行 → 段落。长词写前面，避免「大致剧情」被「剧情」抢先匹配 */
const PLOT_HEADINGS: Array<{ key: 'premise' | 'rules' | 'goals'; re: RegExp }> = [
  { key: 'premise', re: /^(?:#{1,6}\s*)?(?:大致剧情|剧情梗概|故事前提|剧情简介|故事大纲|剧情|大纲|premise|story|plot)\s*[:：]?$/i },
  { key: 'rules', re: /^(?:#{1,6}\s*)?(?:玩法规则|游戏规则|玩法|规则|rules?)\s*[:：]?$/i },
  { key: 'goals', re: /^(?:#{1,6}\s*)?(?:阶段目标|剧情目标|目标|goals?|objectives?)\s*[:：]?$/i },
];

const INLINE_HEADING =
  /^(?:#{1,6}\s*)?(大致剧情|剧情梗概|故事前提|剧情简介|故事大纲|玩法规则|游戏规则|阶段目标|剧情目标|剧情|大纲|玩法|规则|目标|premise|story|plot|rules?|goals?|objectives?)\s*[:：]\s*(.+)$/i;

function headingKey(label: string): 'premise' | 'rules' | 'goals' {
  if (/玩法|规则|rules?/i.test(label)) return 'rules';
  if (/目标|goals?|objectives?/i.test(label)) return 'goals';
  return 'premise';
}

export interface ParsedPlot {
  plan: PlotPlan;
  /** json：从备份/导出文件里读出来的；text：从 Markdown/纯文本里整理的 */
  source: 'json' | 'text';
  /** 认出了哪几段，用来给用户一句人话反馈 */
  filled: string[];
}

/**
 * 剧情导入：先当 JSON 解析（整包备份 / 单个存档 / 裸对象都认），
 * 认不出再按 Markdown / 纯文本整理——带「大致剧情」「玩法规则」「阶段目标」小标题的
 * 文档会被拆进对应字段，没有标题的整段文字当作故事前提。
 */
export function parsePlotText(raw: string): ParsedPlot {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('内容为空，先粘贴或选一个文件');

  // 长得像 JSON 就先按 JSON 解；解不开再当普通文本，别把 JSON.parse 的报错甩给用户
  if (/^[[{]/.test(text)) {
    let parsed: unknown = null;
    let validJson = false;
    try {
      parsed = JSON.parse(text);
      validJson = true;
    } catch {
      validJson = false;
    }
    if (validJson) {
      const found = extractPlotFromJson(parsed);
      if (!found) {
        throw new Error('这个 JSON 里没有剧情字段（premise / rules / goals），也不是存档备份');
      }
      const plan = normalizePlotPlan({ ...found, enabled: true });
      const filled: string[] = [];
      if (plan.premise.trim()) filled.push('大致剧情');
      if (plan.rules.trim()) filled.push('玩法规则');
      if (plan.goals.length > 0) filled.push(`${plan.goals.length} 个阶段目标`);
      if (filled.length === 0) throw new Error('这个 JSON 里的剧情内容都是空的');
      return { plan, source: 'json', filled };
    }
  }

  const buckets: Record<'premise' | 'rules' | 'goals', string[]> = {
    premise: [],
    rules: [],
    goals: [],
  };
  let current: 'premise' | 'rules' | 'goals' | null = null;
  let sawHeading = false;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const inline = trimmed.match(INLINE_HEADING);
    if (inline) {
      current = headingKey(inline[1]);
      buckets[current].push(inline[2].trim());
      sawHeading = true;
      continue;
    }
    const heading = PLOT_HEADINGS.find((h) => h.re.test(trimmed));
    if (heading) {
      current = heading.key;
      sawHeading = true;
      continue;
    }
    // 其他 Markdown 标题（比如「## 角色」）把当前段收口，别把后面的无关内容吞进来
    if (/^#{1,6}\s+/.test(trimmed)) {
      current = null;
      continue;
    }
    if (current) buckets[current].push(line);
  }

  const premise = sawHeading ? buckets.premise.join('\n').trim() : text;
  const rules = buckets.rules.join('\n').trim();
  const goals = buckets.goals
    .join('\n')
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*[-*•·]\s*(\[[ xX]\]\s*)?/, '')
        .replace(/^\s*\d+[.、)）]\s*/, '')
        .trim()
    )
    .filter((line) => line && !/^\[[ xX]\]?$/.test(line));

  const plan = normalizePlotPlan({
    // 导入的意图就是要用，直接打开开关，省得再回来点一次
    enabled: true,
    premise,
    rules,
    goals: goals.map((text) => ({ id: '', text, done: false })),
  });

  const filled: string[] = [];
  if (plan.premise.trim()) filled.push('大致剧情');
  if (plan.rules.trim()) filled.push('玩法规则');
  if (plan.goals.length > 0) filled.push(`${plan.goals.length} 个阶段目标`);
  if (filled.length === 0) throw new Error('没读出剧情内容，试试加「大致剧情：」这样的小标题');

  return { plan, source: 'text', filled };
}

/** 完整标记：【剧情进度：1,3】；兼容方括号与中文逗号/顿号 */
const PROGRESS_MARKER = /[【[]\s*剧情进度\s*[:：]?\s*([\d\s,，、]+)\s*[】\]]/g;
/** 从整段回复里取出达成了哪些序号（1 起算），只认明确写出的数字 */
export function parsePlotProgress(raw: string): number[] {
  if (!raw) return [];
  const found = new Set<number>();
  for (const match of raw.matchAll(PROGRESS_MARKER)) {
    for (const piece of match[1].split(/[^\d]+/)) {
      const n = Number(piece);
      if (Number.isInteger(n) && n > 0 && n < 1000) found.add(n);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * 从正文里剥掉进度标记。流式输出时标记可能只写了一半，
 * 尾部的半截标记也临时隐藏，避免气泡里闪出「【剧情进度：1」。
 */
export function stripPlotProgress(raw: string): string {
  if (!raw) return '';
  let out = raw.replace(PROGRESS_MARKER, '');
  const tailStart = Math.max(0, out.length - 160);
  const tail = out.slice(tailStart);
  const partial = tail.match(/[【[]\s*剧情进度[^】\]]*$/);
  if (partial && typeof partial.index === 'number') {
    out = out.slice(0, tailStart + partial.index);
  }
  return out
    .split('\n')
    .map((line) => (line.trim() ? line : ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}
