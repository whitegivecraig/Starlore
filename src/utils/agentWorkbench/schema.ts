/** Agent 工作台 · 字段规格白名单：单一事实来源，既是校验依据也是提示词摘要来源 */
import type { FieldSpec, FieldSpecSummary } from './types.ts';

/**
 * 接口与模型参数。
 * 范围与默认值全部取自各设置面板滑块的 min / max，不是拍脑袋定的。
 */
export const API_CONFIG_SPECS: Record<string, FieldSpec> = {
  temperature: { kind: 'number', label: '创意度', min: 0, max: 1.5, fallback: 0.75 },
  topP: { kind: 'number', label: 'top_p 核采样', min: 0.5, max: 1, fallback: 0.9 },
  minP: {
    kind: 'number',
    label: 'min_p 长尾阈值',
    min: 0,
    max: 0.2,
    fallback: 0.05,
    localOnly: true,
  },
  repetitionPenalty: {
    kind: 'number',
    label: '重复惩罚',
    min: 1,
    max: 1.3,
    fallback: 1.05,
    localOnly: true,
  },
  maxTokens: { kind: 'number', label: '最大回复 Token', min: 128, max: 8192, integer: true, fallback: 1536 },
  replyLengthChars: { kind: 'number', label: '期望回复字数（0 为不限）', min: 0, max: 8000, integer: true, fallback: 0 },
  antiRepeat: { kind: 'enum', label: '抗复读强度', values: ['off', 'mild', 'strong'], fallback: 'mild' },
  firstTokenTimeoutSec: { kind: 'number', label: '首字等待上限（秒，0 不限）', min: 0, max: 3600, integer: true, fallback: 120 },
  idleTimeoutSec: { kind: 'number', label: '字间空闲上限（秒，0 不限）', min: 0, max: 1800, integer: true, fallback: 45 },
  contextWindow: { kind: 'number', label: '上下文消息数', min: 4, max: 100, integer: true, fallback: 20 },
  maxPromptChars: { kind: 'number', label: '总提示词字数上限', min: 0, max: 200000, integer: true, fallback: 24000 },
  worldbookBudget: { kind: 'number', label: '世界书字数预算', min: 0, max: 50000, integer: true, fallback: 3600 },
  maxPromptTokens: { kind: 'number', label: '输入 Token 上限', min: 0, max: 128000, integer: true, fallback: 8192 },
  worldbookTokenBudget: { kind: 'number', label: '世界书 Token 预算', min: 0, max: 32000, integer: true, fallback: 1800 },
  autoRefineIdleMinutes: { kind: 'number', label: '空闲多久后优化', min: 1, max: 15, integer: true, fallback: 2 },
  autoRefineMessageThreshold: { kind: 'number', label: '累计多少条后优化', min: 6, max: 60, integer: true, fallback: 16 },
  autoSummaryMessages: { kind: 'number', label: '累计多少条后总结', min: 8, max: 120, integer: true, fallback: 30 },
  ragTopK: { kind: 'enum', label: 'RAG 召回条数', values: [1, 2, 3, 5, 8], fallback: 3 },
  experimentalTokenBudget: { kind: 'boolean', label: '精确 Token 预算（实验性）', fallback: false },
  disableThinking: { kind: 'boolean', label: '关闭思考型模型的 reasoning', fallback: true, localOnly: true },
  autoCast: { kind: 'boolean', label: '自动引入新配角', fallback: true },
  autoRefineCards: { kind: 'boolean', label: '自动优化角色卡', fallback: false },
  autoSummary: { kind: 'boolean', label: '自动生成长期摘要', fallback: false },
  autoWorldState: { kind: 'boolean', label: '世界账本自动演化', fallback: true },
  autoFactGuard: { kind: 'boolean', label: '记忆事实账本护卫', fallback: true },
  enableRag: { kind: 'boolean', label: 'RAG 历史记忆检索', fallback: true },
};

/** 生图与语音：键用点号路径，落到 mediaConfig 的对应子对象 */
export const MEDIA_CONFIG_SPECS: Record<string, FieldSpec> = {
  'voice.autoRead': { kind: 'boolean', label: '新回复自动朗读', fallback: false },
  'voice.autoFromCard': { kind: 'boolean', label: '按角色卡推断音色', fallback: true },
  'voice.ttsSpeed': { kind: 'number', label: '朗读语速', min: 0.5, max: 1.8, fallback: 1 },
  'voice.ttsProvider': { kind: 'enum', label: '朗读服务', values: ['browser', 'openai'], fallback: 'browser' },
  'image.stylePrompt': { kind: 'string', label: '统一画风前缀', maxLength: 2000 },
  'image.autoPrompt': { kind: 'boolean', label: '让模型先读卡做分镜', fallback: true },
  'image.size': {
    kind: 'enum',
    label: '默认出图尺寸',
    values: ['1024x1024', '832x1216', '1216x832', '512x512'],
    fallback: '1024x1024',
  },
  'image.maxEdge': { kind: 'enum', label: '入库最长边', values: [512, 768, 1024], fallback: 768 },
};

/** 当前存档的会话级设置 */
export const SESSION_SPECS: Record<string, FieldSpec> = {
  sceneMode: { kind: 'enum', label: '场景模式', values: ['multi', 'solo'], fallback: 'multi' },
  relayMode: { kind: 'boolean', label: '聚光灯分角接力', fallback: false },
  trackAffection: { kind: 'boolean', label: '好感度与情绪追踪', fallback: true },
  worldbookId: { kind: 'string', label: '绑定世界书', maxLength: 200 },
  personaId: { kind: 'string', label: '我的面具', maxLength: 200 },
  'plot.enabled': { kind: 'boolean', label: '启用剧情大纲', fallback: false },
  'plot.strictness': {
    kind: 'enum',
    label: '大纲遵循强度',
    values: ['loose', 'balanced', 'strict'],
    fallback: 'balanced',
  },
  'plot.trpgPreset': {
    kind: 'enum',
    label: 'TRPG 规则驱动',
    values: ['none', 'dnd5e', 'coc7', 'custom'],
    fallback: 'none',
  },
};

/** 设备本地偏好：存在 localStorage，不在 PersistedState 里 */
export const UI_PREF_SPECS: Record<string, FieldSpec> = {
  theme: { kind: 'enum', label: '主题', values: ['dark', 'light'], fallback: 'dark' },
  enterKeyMode: { kind: 'enum', label: '回车键行为', values: ['send', 'newline'], fallback: 'send' },
};

/**
 * 创作型动作的规模上限。
 *
 * 这些数字是「一次模型回复能稳定产出、又不至于把上下文撑爆」的实测边界：
 * 超过就截断而不是整条拒绝——用户要的是「一套像样的预设」，不是少一条就前功尽弃。
 */
export const CREATION_LIMITS = {
  /** 单次最多新增的提示词块 */
  presetBlocks: 6,
  presetBlockNameChars: 20,
  presetBlockContentChars: 1200,
  /** 提示词预设的展示名 */
  presetNameChars: 30,
  characterNameChars: 24,
  characterFieldChars: 2000,
  characterAvatarChars: 4,
  personaNameChars: 24,
  worldbookNameChars: 30,
  worldbookEntries: 12,
  worldbookEntryTitleChars: 40,
  worldbookEntryContentChars: 1200,
  worldbookEntryKeywords: 8,
  textRules: 12,
  textRuleNameChars: 30,
  textRulePatternChars: 400,
} as const;

/** 给在线引擎看的创作规则摘要：与校验层共用同一组常量，改一处不会两边跑偏 */
export function listCreationRules(): string[] {
  return [
    `- create_prompt_preset：一次最多 ${CREATION_LIMITS.presetBlocks} 个提示块，每块正文 ≤ ${CREATION_LIMITS.presetBlockContentChars} 字，名称 ≤ ${CREATION_LIMITS.presetBlockNameChars} 字。`,
    `- create_character：一次一个角色，姓名 ≤ ${CREATION_LIMITS.characterNameChars} 字，任一大段设定 ≤ ${CREATION_LIMITS.characterFieldChars} 字。`,
    `- create_persona：一次一个面具，姓名 ≤ ${CREATION_LIMITS.personaNameChars} 字，设定 ≤ ${CREATION_LIMITS.characterFieldChars} 字。`,
    `- create_worldbook：一次一本，书名 ≤ ${CREATION_LIMITS.worldbookNameChars} 字，最多带 ${CREATION_LIMITS.worldbookEntries} 条词条，每条正文 ≤ ${CREATION_LIMITS.worldbookEntryContentChars} 字。`,
    `- create_worldbook_entry：可传 entries 数组批量加词条，单次最多 ${CREATION_LIMITS.worldbookEntries} 条。`,
    `- create_text_rule：可传 rules 数组批量加规则，单次最多 ${CREATION_LIMITS.textRules} 条。`,
  ];
}

function summarize(
  scope: FieldSpecSummary['scope'],
  specs: Record<string, FieldSpec>
): FieldSpecSummary[] {
  return Object.entries(specs).map(([path, spec]) => {
    let constraint = '';
    if (spec.kind === 'number') {
      constraint = `${spec.min} ~ ${spec.max}${spec.integer ? '（整数）' : ''}`;
    } else if (spec.kind === 'enum') {
      constraint = spec.values.map((v) => JSON.stringify(v)).join(' | ');
    } else if (spec.kind === 'string') {
      constraint = `文本，最长 ${spec.maxLength ?? 4000} 字`;
    }
    return { scope, path, label: spec.label, kind: spec.kind, constraint, localOnly: spec.localOnly };
  });
}

/** 全部可改字段的规格清单（单一事实来源：白名单即提示词） */
export function listFieldSpecs(): FieldSpecSummary[] {
  return [
    ...summarize('update_api_config', API_CONFIG_SPECS),
    ...summarize('update_media_config', MEDIA_CONFIG_SPECS),
    ...summarize('update_session_settings', SESSION_SPECS),
    ...summarize('update_ui_prefs', UI_PREF_SPECS),
  ];
}

export function lookupSpec(
  specs: Record<string, FieldSpec>,
  path: string
): FieldSpec | undefined {
  return Object.prototype.hasOwnProperty.call(specs, path) ? specs[path] : undefined;
}
