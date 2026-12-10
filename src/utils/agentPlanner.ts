import type { ApiConfig, OpenAIMessage } from '../types/index.ts';
import {
  listFieldSpecs,
  validatePlan,
  type AgentPlan,
  type EnterKeyValue,
  type ManualHit,
  type ThemeValue,
  type WorkbenchState,
} from './agentWorkbench.ts';
import { requestChatCompletion } from './llmClient.ts';

/**
 * Agent 工作台 · 在线规划器
 *
 * 把用户的一句话 + 当前配置 + 手册检索结果交给文本模型，换回一份结构化变更计划。
 * 系统提示词里的字段清单直接由 `listFieldSpecs()` 从白名单生成——
 * 白名单改了提示词自动跟着改，不会出现「模型以为能改、校验又拒绝」的错位。
 *
 * 模型只能提议：返回的计划一律再过 `validatePlan()`，非法项进 rejected，不落库。
 */

/** 当前状态摘要：让模型能做「更有想象力一点」这类相对调整 */
export interface PlannerContextState {
  state: WorkbenchState;
  ui: { theme: ThemeValue; enterKeyMode: EnterKeyValue };
  manualHits: ManualHit[];
}

function formatFieldLines(): string {
  const specs = listFieldSpecs();
  const byScope = new Map<string, typeof specs>();
  for (const spec of specs) {
    const list = byScope.get(spec.scope) ?? [];
    list.push(spec);
    byScope.set(spec.scope, list);
  }
  const lines: string[] = [];
  for (const [scope, list] of byScope) {
    lines.push(`### ${scope}`);
    for (const s of list) {
      const constraint = s.constraint ? `  ${s.constraint}` : '';
      const local = s.localOnly ? '  ⚠️仅本地服务生效' : '';
      lines.push(`- ${s.path}（${s.label}，${s.kind}）${constraint}${local}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** 只挑模型做相对调整时真正需要看的当前值，避免把整份配置塞进提示词 */
function formatCurrentValues(ctx: PlannerContextState): string {
  const { state, ui } = ctx;
  const pick = (obj: unknown, path: string): unknown => {
    let cur: unknown = obj;
    for (const seg of path.split('.')) {
      if (typeof cur !== 'object' || cur === null) return undefined;
      cur = (cur as Record<string, unknown>)[seg];
    }
    return cur;
  };
  const lines: string[] = [];
  for (const spec of listFieldSpecs()) {
    let value: unknown;
    if (spec.scope === 'update_api_config') value = pick(state.apiConfig, spec.path);
    else if (spec.scope === 'update_media_config') value = pick(state.mediaConfig, spec.path);
    else if (spec.scope === 'update_session_settings') value = pick(state.session, spec.path);
    else value = spec.path === 'theme' ? ui.theme : ui.enterKeyMode;
    if (value === undefined) continue;
    lines.push(`${spec.path} = ${JSON.stringify(value)}`);
  }
  return lines.join('\n');
}

/** 系统提示词：角色设定 + 白名单字段 + 当前值 + 手册摘录 + 输出格式 */
export function buildPlannerSystemPrompt(ctx: PlannerContextState): string {
  const manual =
    ctx.manualHits.length > 0
      ? ctx.manualHits
          .map((h) => `【${h.id}】${h.title}\n${h.content}`)
          .join('\n\n')
      : '（本轮没有检索到相关手册条目）';

  return [
    '你是「星语剧场」的 AI 管家。用户用一句自然语言提要求，你要么解答，要么给出结构化的设置变更计划。',
    '',
    '## 硬性约束',
    '- 只输出一个 JSON 对象，不要任何解释性文字、不要 Markdown 代码块包裹。',
    '- 绝不允许提出修改 API Key、接口地址（baseUrl 系列）、代理地址、模型名的变更；用户问起就说明出于安全需要手动填写。',
    '- 只能使用下面列出的字段路径，一个字都不能改写、不能自造。',
    '- 数值越界时给最接近的合法值；枚举必须原样取自候选值。',
    '- 没有明确要改的设置时，actions 给空数组，只在 reply 里回答。',
    '',
    '## 可修改字段',
    formatFieldLines(),
    '## 其它可用 Action',
    '- create_worldbook_entry：`{ "type": "create_worldbook_entry", "worldbookId": "可选，默认当前存档绑定的世界书", "entry": { "title": "标题", "keywords": ["关键词"], "content": "正文", "alwaysActive": false, "enabled": true } }`',
    '- create_text_rule：`{ "type": "create_text_rule", "rule": { "name": "名称", "find": "查找内容", "replace": "替换内容", "isRegex": true, "flags": "g" } }`',
    '- open_settings_tab：`{ "type": "open_settings_tab", "tab": "characters | worldbooks | personas | plot | memory | preset | text | api | media | extensions | sync" }`',
    '- toggle_view：`{ "type": "toggle_view", "view": "storyGraph | theater" }`',
    '',
    '## 当前配置值',
    formatCurrentValues(ctx),
    '',
    '## 内置手册摘录（回答问题时请引用其 id）',
    manual,
    '',
    '## 输出格式',
    '{',
    '  "reply": "给用户看的中文回复，说明你打算改什么、为什么",',
    '  "actions": [ { "type": "update_api_config", "patch": { "temperature": 1.1 } } ],',
    '  "citations": ["引用到的手册条目 id"]',
    '}',
  ].join('\n');
}

/**
 * 去掉 JSON 里的尾随逗号。
 *
 * 必须跳过字符串字面量：早期实现用 `/,\s*([}\]])/g` 全局替换，
 * 会把 `"数组是 [1, 2,] 这样"` 里的 `,]` 一起删掉，静默篡改用户看到的回复。
 */
function stripTrailingCommas(src: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];

    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      // 向后看：跳过空白，若下一个非空白字符是 } 或 ]，这个逗号就是尾随的
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j += 1;
      if (src[j] === '}' || src[j] === ']') continue;
    }

    out += ch;
  }

  return out;
}

/**
 * 从模型输出里抠出 JSON 对象。
 * 容忍三种常见脏输出：```json 代码块包裹、前后有解释文字、尾随逗号。
 */
export function parsePlanJson(text: string): unknown {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const body = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(body);
  } catch {
    // 退一步：截取第一个 { 到最后一个 }
  }
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const slice = stripTrailingCommas(body.slice(start, end + 1));
  try {
    return JSON.parse(slice);
  } catch {
    return null;
  }
}

/**
 * 在线规划：调主模型拿计划，再过白名单校验。
 * 调用方负责在失败时回退到 `planOffline()`。
 */
export async function planOnline(params: {
  input: string;
  apiConfig: ApiConfig;
  ctx: PlannerContextState;
  signal?: AbortSignal;
}): Promise<AgentPlan> {
  const messages: OpenAIMessage[] = [
    { role: 'system', content: buildPlannerSystemPrompt(params.ctx) },
    { role: 'user', content: params.input.trim() },
  ];
  const raw = await requestChatCompletion({
    apiConfig: params.apiConfig,
    messages,
    signal: params.signal,
    temperature: 0.2,
    maxTokens: 1200,
  });
  const parsed = parsePlanJson(raw);
  if (parsed === null) {
    return {
      reply: '模型没有返回可解析的变更计划，请换个说法再试一次。',
      actions: [],
      citations: [],
      rejected: [],
      engine: 'online',
    };
  }
  return validatePlan(parsed);
}
