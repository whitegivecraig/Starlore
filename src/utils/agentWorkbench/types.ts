/** Agent 工作台 · 共享类型与常量（纯声明与底层工具，无副作用） */
import type {
  ApiConfig,
  Character,
  ChatSession,
  MediaConfig,
  UserPersona,
  Worldbook,
} from '../../types/index.ts';
import type { TextRule } from '../regexRules.ts';

interface FieldSpecBase {
  /** 界面上的中文名，用于变更预览 */
  label: string;
  /** 仅对本地服务生效：云端接口收不到这些字段，手册必须写明 */
  localOnly?: boolean;
}

interface NumberFieldSpec extends FieldSpecBase {
  kind: 'number';
  min: number;
  max: number;
  integer?: boolean;
  /** 夹到边界后仍非法时回退到这个值 */
  fallback: number;
}

interface BooleanFieldSpec extends FieldSpecBase {
  kind: 'boolean';
  fallback: boolean;
}

interface EnumFieldSpec extends FieldSpecBase {
  kind: 'enum';
  values: readonly (string | number)[];
  fallback: string | number;
}

interface StringFieldSpec extends FieldSpecBase {
  kind: 'string';
  maxLength?: number;
}

export type FieldSpec = NumberFieldSpec | BooleanFieldSpec | EnumFieldSpec | StringFieldSpec;

export type ThemeValue = 'dark' | 'light';
export type EnterKeyValue = 'send' | 'newline';

/** 字段规格的对外摘要：给在线引擎拼系统提示词用，避免提示词与白名单各写一份而跑偏 */
export interface FieldSpecSummary {
  scope: 'update_api_config' | 'update_media_config' | 'update_session_settings' | 'update_ui_prefs';
  path: string;
  label: string;
  kind: FieldSpec['kind'];
  /** 数值范围或枚举取值；字符串类型为空 */
  constraint: string;
  localOnly?: boolean;
}

/**
 * 敏感字段黑名单。
 * 命中任意一段路径即整条 Action 拒绝——凭据与接口地址绝不能由模型改写。
 */
export const SENSITIVE_KEYS = new Set([
  'apiKey',
  'ttsApiKey',
  'sttApiKey',
  'embeddingApiKey',
  'proxyToken',
  'baseUrl',
  'ttsBaseUrl',
  'sttBaseUrl',
  'embeddingBaseUrl',
  'proxyUrl',
  'balanceUrl',
  'syncRelayUrl',
  'model',
  'ttsModel',
  'sttModel',
  'embeddingModel',
  'sidecar',
]);

/** 全部设置页 id，与 `src/components/chat/types.ts` 的 `SettingsTab` 保持一致 */
export const SETTINGS_TABS = [
  'characters',
  'worldbooks',
  'personas',
  'plot',
  'memory',
  'preset',
  'text',
  'api',
  'media',
  'extensions',
  'sync',
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number];

export const TOGGLE_VIEWS = ['storyGraph', 'theater'] as const;
export type ToggleViewId = (typeof TOGGLE_VIEWS)[number];

export interface UpdateApiConfigAction {
  type: 'update_api_config';
  patch: Record<string, unknown>;
}

export interface UpdateMediaConfigAction {
  type: 'update_media_config';
  patch: Record<string, unknown>;
}

export interface UpdateSessionSettingsAction {
  type: 'update_session_settings';
  patch: Record<string, unknown>;
}

export interface UpdateUiPrefsAction {
  type: 'update_ui_prefs';
  patch: Record<string, unknown>;
}

export interface CreateTextRuleAction {
  type: 'create_text_rule';
  /** 单条规则（旧写法，保持兼容） */
  rule?: { name?: string; find: string; replace?: string; isRegex?: boolean; flags?: string };
  /** 批量新建：一次加一组规则，避免模型为每条规则单独开一个 Action */
  rules?: Array<{ name?: string; find: string; replace?: string; isRegex?: boolean; flags?: string }>;
}

export interface CreateWorldbookEntryAction {
  type: 'create_worldbook_entry';
  /** 目标世界书；留空则用当前存档解析出的那本 */
  worldbookId?: string;
  /** 单条词条（旧写法，保持兼容） */
  entry?: {
    title: string;
    keywords?: string[];
    content: string;
    alwaysActive?: boolean;
    enabled?: boolean;
  };
  /** 批量词条：搭世界观时一次写入多条 */
  entries?: Array<{
    title: string;
    keywords?: string[];
    content: string;
    alwaysActive?: boolean;
    enabled?: boolean;
  }>;
}

export interface OpenSettingsTabAction {
  type: 'open_settings_tab';
  tab: SettingsTabId;
}

export interface ToggleViewAction {
  type: 'toggle_view';
  view: ToggleViewId;
}

/**
 * 创作型动作：模型直接产出完整对象，而不是只改标量字段。
 * 内容由模型自由生成，但结构、数量与长度仍受校验层约束。
 */
export interface CreatePromptPresetAction {
  type: 'create_prompt_preset';
  /** 底座：current 以当前预设为基础（默认），其余以内置模板为基础 */
  base?: 'current' | 'default' | 'immersive_strict' | 'trpg_dm' | 'lite_fast';
  /** 这套预设的展示名，只用于变更预览，不落库 */
  name?: string;
  blocks: Array<{
    name: string;
    role: 'system' | 'user' | 'assistant';
    content: string;
    enabled?: boolean;
    position?: 'default' | 'at_depth';
    depth?: number;
  }>;
}

export interface ApplyPromptTemplateAction {
  type: 'apply_prompt_template';
  template: 'default' | 'immersive_strict' | 'trpg_dm' | 'lite_fast';
}

export interface CreateCharacterAction {
  type: 'create_character';
  character: {
    name: string;
    avatar?: string;
    tagline?: string;
    personality: string;
    scenario?: string;
    speakingStyle?: string;
    firstMessage?: string;
    exampleDialogue?: string;
    appearance?: string;
    worldbookId?: string;
    /** 创建后是否直接加入当前存档的在場人物 */
    addToScene?: boolean;
  };
}

export interface CreatePersonaAction {
  type: 'create_persona';
  persona: {
    name: string;
    avatar?: string;
    description: string;
  };
}

export interface CreateWorldbookAction {
  type: 'create_worldbook';
  worldbook: {
    name: string;
    description?: string;
    globalLore?: string;
    entries?: Array<{
      title: string;
      keywords?: string[];
      content: string;
      alwaysActive?: boolean;
      enabled?: boolean;
    }>;
  };
  /** 创建后是否绑定到当前存档 */
  bindToSession?: boolean;
}

export type AgentAction =
  | UpdateApiConfigAction
  | UpdateMediaConfigAction
  | UpdateSessionSettingsAction
  | UpdateUiPrefsAction
  | CreateTextRuleAction
  | CreateWorldbookEntryAction
  | CreatePromptPresetAction
  | ApplyPromptTemplateAction
  | CreateCharacterAction
  | CreatePersonaAction
  | CreateWorldbookAction
  | OpenSettingsTabAction
  | ToggleViewAction;

// ───────────────────────────── 校验 ─────────────────────────────

export type RejectCode =
  | 'malformed_action'
  | 'unknown_action'
  | 'sensitive_field'
  | 'unknown_field'
  | 'bad_type'
  | 'bad_enum'
  | 'bad_shape'
  | 'bad_reference';

export interface ValidationOk {
  ok: true;
  action: AgentAction;
}

export interface ValidationFail {
  ok: false;
  code: RejectCode;
  /** 给用户看的中文原因 */
  reason: string;
}

export type ValidationResult = ValidationOk | ValidationFail;

export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ActionRefIndex {
  personaIds: string[];
  worldbookIds: string[];
}

export interface ManualHit {
  id: string;
  title: string;
  content: string;
}

export interface AgentPlan {
  /** 给用户看的自然语言回复 */
  reply: string;
  /** 已通过校验的变更；被拒绝的不会出现在这里 */
  actions: AgentAction[];
  /** 手册引用来源 id */
  citations: string[];
  /** 被拒绝的原始 Action 及原因，用于在界面里告知用户 */
  rejected: Array<{ raw: unknown; code: RejectCode; reason: string }>;
  engine: 'online' | 'offline';
}

export interface PlanContext {
  /** 手册检索回调；M1 第 2 步接入 manualKnowledge 后由调用方传入 */
  searchManual?: (query: string) => ManualHit[];
}

export interface WorkbenchState {
  apiConfig: ApiConfig;
  mediaConfig: MediaConfig;
  textRules: TextRule[];
  worldbooks: Worldbook[];
  session: ChatSession;
  /** 只读：用于判断重名、以及「刚建的角色是否已存在」，不参与字段写入 */
  characters: Character[];
  personas: UserPersona[];
}

/** UI 偏好端口：把 localStorage / DOM 副作用挡在纯逻辑之外 */
export interface UiPrefsPort {
  readTheme(): ThemeValue;
  writeTheme(value: ThemeValue): void;
  readEnterKeyMode(): EnterKeyValue;
  writeEnterKeyMode(value: EnterKeyValue): void;
}

export interface FieldChange {
  path: string;
  label: string;
  from: unknown;
  to: unknown;
  /** 仅本地生效的字段，预览里要标出来 */
  localOnly?: boolean;
}

export interface NavigationIntent {
  kind: 'settings_tab' | 'view';
  target: string;
}

/** 本次要新建的对象：走独立通道，因为它们的语义是「新增」而不是「字段变更」 */
export interface CreatedEntities {
  characters: Character[];
  personas: UserPersona[];
  worldbooks: Worldbook[];
}

export interface ApplyResult {
  state: WorkbenchState;
  changes: FieldChange[];
  navigations: NavigationIntent[];
  created: CreatedEntities;
}

export interface WorkbenchSnapshot {
  apiConfig: ApiConfig;
  mediaConfig: MediaConfig;
  textRules: TextRule[];
  worldbooks: Worldbook[];
  session: ChatSession;
  characters: Character[];
  personas: UserPersona[];
  /**
   * session.worldbookId 这个键当时是否存在。
   * 缺失表示「继承主角的世界书」，与显式空串「不绑定」是两回事，撤销时必须原样还原。
   */
  worldbookIdKeyPresent: boolean;
  ui: { theme: ThemeValue; enterKeyMode: EnterKeyValue };
}
