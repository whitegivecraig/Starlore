import type { ApiConfig, OpenAIMessage } from '../types/index.ts';
import {
  listFieldSpecs,
  listCreationRules,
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
 *
 * v0.3.11：从「只会改设置」扩到「也能创作」。
 * 手册是知识来源，不是能力上限——手册没写到的需求，模型应改用创作型 Action 直接产出，
 * 而不是回一句「手册里没有」。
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

/**
 * 现存对象清单：模型要引用 id、判断重名、决定「新建还是加进已有那本」时都得看这些。
 * 只给名字与数量，不塞正文，避免把上下文撑爆。
 */
function formatInventory(ctx: PlannerContextState): string {
  const { state } = ctx;
  // 防御旧形状：外部调用方（含单测）可能还没补上这两个切片
  const characters = state.characters ?? [];
  const personas = state.personas ?? [];
  const textRules = state.textRules ?? [];
  const list = (items: string[], max = 12) => {
    if (items.length === 0) return '（无）';
    const shown = items.slice(0, max).join('、');
    return items.length > max ? `${shown}…（共 ${items.length} 个）` : shown;
  };
  const preset = state.apiConfig.promptPreset ?? [];
  const customCount = preset.filter((b) => b.kind === 'custom').length;
  const activeWb = state.worldbooks.find((w) => w.id === state.session.worldbookId);
  return [
    `- 角色：${list(characters.map((c) => c.name))}`,
    `- 面具：${list(personas.map((p) => p.name))}`,
    `- 世界书：${list(state.worldbooks.map((w) => w.name))}`,
    `- 当前存档：${state.session.title || '（未命名）'}｜绑定世界书：${activeWb?.name ?? '（未绑定）'}`,
    `- 提示词预设：${preset.length} 个块，其中自定义 ${customCount} 个`,
    `- 正文规则：${textRules.length} 条`,
  ].join('\n');
}

/** 创作型 Action 的 schema 与使用规则：这是「手册没有也能干」的关键一段 */
const CREATION_ACTIONS_DOC = [
  '## 创作型 Action（内容由你自由生成，只要结构合法）',
  '- create_prompt_preset：产出一整套提示词预设。',
  '  `{ "type": "create_prompt_preset", "base": "current | default | immersive_strict | trpg_dm | lite_fast", "name": "预设名", "blocks": [ { "name": "块名", "role": "system", "content": "正文", "position": "default", "depth": 4, "enabled": true } ] }`',
  '  正文里可以用 {{char}} / {{user}} / {{roll:1d20}} 等宏；`position` 为 `at_depth` 时 `depth` 表示插进倒数第几条（1 = 最新一条之前，0 表示最新一条之后）。',
  '- apply_prompt_template：一键切内置模板。`{ "type": "apply_prompt_template", "template": "default | immersive_strict | trpg_dm | lite_fast" }`',
  '- create_character：从零写一张角色卡。',
  '  `{ "type": "create_character", "character": { "name": "姓名", "avatar": "🎭", "tagline": "一句定位", "personality": "性格", "scenario": "当前场景", "speakingStyle": "口吻", "firstMessage": "开场白", "exampleDialogue": "对话示例", "appearance": "外貌", "addToScene": true } }`',
  '  至少给全 name 与 personality；其余尽量补齐，让角色能直接开演。开场白用 {{user}} 称呼玩家。',
  '- create_persona：新建玩家面具。`{ "type": "create_persona", "persona": { "name": "姓名", "avatar": "🙂", "description": "身份设定" } }`',
  '- create_worldbook：新建一整本世界书（可带词条）。',
  '  `{ "type": "create_worldbook", "bindToSession": true, "worldbook": { "name": "书名", "description": "简介", "globalLore": "世界观总纲", "entries": [ { "title": "词条名", "keywords": ["触发词"], "content": "正文", "alwaysActive": false } ] } }`',
  '- create_worldbook_entry：往现有世界书批量加词条。`{ "type": "create_worldbook_entry", "entries": [ { "title": "词条名", "keywords": ["触发词"], "content": "正文" } ] }`',
  '- create_text_rule：批量加正文清洗规则。`{ "type": "create_text_rule", "rules": [ { "name": "名称", "find": "正则", "replace": "替换", "isRegex": true, "flags": "g" } ] }`',
  '',
  '## 创作规则（重要）',
  '- 手册只用来解释「已有功能怎么用」，**不是能力上限**。手册里没写的创作需求，照样用上面的 Action 直接做，不要回答“手册里没有”。',
  '- 用户说「帮我做一套 XX 预设 / 配一套写作风格」→ 用 create_prompt_preset 产出可用的块，不要只 open_settings_tab("preset")。',
  '- 用户说「做个角色 / 写张卡 / 来个人设」→ 用 create_character；说「我是谁 / 给我个身份」→ create_persona；说「搭个世界观 / 建本书」→ create_worldbook。',
  '- 一套完整的预设至少覆盖：风格与文风约束、叙事视角与人称、节奏与篇幅、禁止事项与边界，可选一条 @D 强化块。块名用中文，正文直接可粘贴使用，不要写“此处填写”。',
  '- 涉及多件东西时用多个 Action 一次给全（如：一套预设 + 一张角色卡 + 一本世界书），不要拆成多轮追问。',
  '- 内容要具体、可执行，避免空话；世界观词条要给真实的触发关键词。',
  '- 仍然绝对禁止碰 API Key、接口地址、代理地址、模型名——这是安全红线，与创作能力无关。',
  '',
  '## 规模限制（超出会被截断或拒绝）',
  ...listCreationRules(),
].join('\n');


/**
 * 系统提示词：角色设定 + 白名单字段 + 当前值 + 手册摘录 + 输出格式
 *
 * 手册是知识来源，不是能力上限：手册没写到的需求，模型应改用创作型 Action 直接产出。
 */
export function buildPlannerSystemPrompt(ctx: PlannerContextState): string {
  const manual =
    ctx.manualHits.length > 0
      ? ctx.manualHits
          .map((h) => `【${h.id}】${h.title}\n${h.content}`)
          .join('\n\n')
      : '（本轮没有检索到相关手册条目）';

  return [
    '你是「星语剧场」的 AI 管家。用户用一句自然语言提要求，你要么解答，要么给出结构化的变更计划。',
    '你能做两类事：**改设置**（只能动白名单字段）和**直接创作**（预设、角色、面具、世界书、清洗规则）。',
    '',
    '## 硬性约束',
    '- 只输出一个 JSON 对象，不要任何解释性文字、不要 Markdown 代码块包裹。',
    '- 绝不允许提出修改 API Key、接口地址（baseUrl 系列）、代理地址、模型名的变更；用户问起就说明出于安全需要手动填写。',
    '- 设置类字段只能使用下面列出的路径，一个字都不能改写、不能自造；创作型 Action 的正文内容不受此限，按 schema 自由写。',
    '- 数值越界时给最接近的合法值；枚举必须原样取自候选值。',
    '- 没有明确要改的设置、也不需要创作时，actions 给空数组，只在 reply 里回答。',
    '',
    '## 可修改字段（设置类）',
    formatFieldLines(),
    '## 其它设置类 Action',
    '- open_settings_tab：`{ "type": "open_settings_tab", "tab": "characters | worldbooks | personas | plot | memory | preset | text | api | media | extensions | sync" }`',
    '- toggle_view：`{ "type": "toggle_view", "view": "storyGraph | theater" }`',
    '',
    CREATION_ACTIONS_DOC,
    '',
    '## 当前配置值',
    formatCurrentValues(ctx),
    '',
    '## 现存对象',
    formatInventory(ctx),
    '',
    '## 内置手册摘录（回答问题时请引用其 id；它不限制你能做的事）',
    manual,
    '',
    '## 输出格式',
    '{',
    '  "reply": "给用户看的中文回复，说明你打算做什么、为什么",',
    '  "actions": [ { "type": "update_api_config", "patch": { "temperature": 1.1 } } ],',
    '  "citations": ["引用到的手册条目 id，没有就留空数组"]',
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
    temperature: 0.4,
    // 创作型计划要一次装下一套预设 / 一张角色卡 / 一本世界书，1200 装不下
    maxTokens: 4000,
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
