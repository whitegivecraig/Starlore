import { createContext, useContext, type Context } from 'react';
import type {
  ConfigActions,
  EntityActions,
  SessionActions,
  SyncActions,
} from './domains/actionBundles.ts';
import type {
  ApiConfig,
  CardRefineMeta,
  Character,
  ChatMessage,
  ChatSession,
  ImageGenConfig,
  MediaConfig,
  MessageImage,
  SessionFact,
  SessionSummary,
  StarloreExtension,
  UserPersona,
  VoiceConfig,
  VoiceProfile,
  Worldbook,
  WorldLedger,
} from '../types/index.ts';
import type { ParsedNpc, ParsedPlace } from '../utils/npcCast.ts';
import type { ImportedCharacter } from '../utils/cardImport.ts';
import type { TextRule } from '../utils/regexRules.ts';
import type { ActionBarPrefs } from '../utils/messageActionBar.ts';
import type { ParsedImport, StoryDraft } from '../utils/importAssets.ts';
import type { BalanceResult } from '../utils/balanceClient.ts';
import type { SyncBundle, SyncImportOptions } from '../utils/syncBundle.ts';
import type { SyncDelta } from '../utils/syncDelta.ts';
import type { PrepareSyncPayloadOptions, PreparedSyncPayload } from '../utils/syncClient.ts';

/** 可撤销的删除快照（不写进 localStorage，只在内存里留 6 秒） */
export type PendingDelete =
  | { kind: 'message'; sessionId: string; index: number; message: ChatMessage; label: string }
  | { kind: 'session'; session: ChatSession; summaries: SessionSummary[]; label: string };

export interface PersistedState {
  characters: Character[];
  worldbooks: Worldbook[];
  personas: UserPersona[];
  sessions: ChatSession[];
  /** 剧情长期摘要：按 sessionId 归属，跨存档共享时按世界观筛选 */
  summaries: SessionSummary[];
  activeSessionId: string;
  apiConfig: ApiConfig;
  /** 生图与语音配置（与文本模型分开存，方便各用各的接口） */
  mediaConfig: MediaConfig;
  /** 最近一次查询到的 API 余额（跟着接口地址一起存） */
  balance: BalanceResult | null;
  /** 正文替换规则：只在展示层清洗口癖 / 格式，不改存档原文 */
  textRules: TextRule[];
  /** 消息操作条的显隐与排序（用户自定义偏好，随存档导出 / 同步） */
  actionBarPrefs?: ActionBarPrefs;
  /** 已安装的沙盒扩展面板 */
  extensions?: StarloreExtension[];
  /** 已增量下发过的内置预设 ID，避免用户手动删除后每次刷新又被补回 */
  seededPresetIds?: string[];
}

export interface AppStoreContextValue extends PersistedState {
  activeSession: ChatSession;
  activeCharacter: Character;
  activePersona: UserPersona;
  activeWorldbook?: Worldbook;
  /** 当前存档里剧情自动登场的配角 */
  activeSessionCast: Character[];

  /** 最近一次删除（用于撤销），6 秒后自动失效 */
  pendingDelete: PendingDelete | null;
  undoDelete: () => void;
  dismissUndo: () => void;

  createSession: (params: { characterId: string; personaId?: string; worldbookId?: string; title?: string }) => ChatSession;
  branchSessionFromMessage: (sessionId: string, messageId: string) => ChatSession | null;
  switchSession: (sessionId: string) => void;
  updateSessionMeta: (
    sessionId: string,
    patch: Partial<Pick<ChatSession, 'title' | 'personaId' | 'worldbookId' | 'sceneMode' | 'stageMode' | 'plot' | 'trackAffection' | 'castIds' | 'relayMode' | 'timelineOrder' | 'timelineEra'>>
  ) => void;
  /** 勾选模型标记达成的阶段目标，返回本次新达成的目标文案 */
  markPlotGoalsDone: (sessionId: string, indices: number[]) => string[];
  /** 新增一条长期摘要（自动或手动总结） */
  addSummary: (
    input: Omit<SessionSummary, 'id' | 'createdAt'> &
      Partial<Pick<SessionSummary, 'id' | 'createdAt'>>
  ) => SessionSummary;
  updateSummary: (id: string, patch: Partial<SessionSummary>) => void;
  deleteSummary: (id: string) => void;
  deleteSession: (sessionId: string) => void;

  appendMessage: (sessionId: string, msg: Omit<ChatMessage, 'id' | 'timestamp'>) => ChatMessage;
  updateMessageContent: (
    sessionId: string,
    messageId: string,
    newContent: string,
    addAsSwipe?: boolean,
    extra?: Partial<ChatMessage>
  ) => void;
  switchMessageSwipe: (sessionId: string, messageId: string, delta: number) => void;
  /** 丢弃最后一次生成的 swipe（生成失败/中断时回滚占位内容） */
  dropMessageSwipe: (sessionId: string, messageId: string) => void;
  deleteMessage: (sessionId: string, messageId: string, opts?: { silent?: boolean }) => void;
  /** 给某条消息挂上 / 移除场景配图 */
  setMessageImage: (sessionId: string, messageId: string, image?: MessageImage) => void;
  /** 清空所有配图，释放 localStorage（角色头像不动） */
  clearAllImages: () => void;
  /** 安全更新当前存档的轻量变量表（供 MVU / 沙盒状态栏卡片同步；传 null 可删除对应键） */
  updateSessionVariables: (sessionId: string, patch: Record<string, string | number | null>) => void;
  /** 更新当前存档的结构化世界状态（默认补丁合并；replace=true 时整体替换；replacePresent 允许在场角色离场） */
  updateWorldState: (sessionId: string, patch: Partial<WorldLedger>, opts?: { replace?: boolean; replacePresent?: boolean }) => void;
  /** 设置单条消息的知情角色：undefined / 空数组 = 全场公开 */
  setMessageVisibility: (sessionId: string, messageId: string, visibleToCharacterIds?: string[]) => void;
  /** 重算会话事实账本（守卫/演化写入），可选同步水位线 */
  updateSessionFacts: (
    sessionId: string,
    updater: (facts: SessionFact[]) => SessionFact[],
    watermark?: number,
    factScanCursor?: number
  ) => void;
  /** 把一条会话事实晋升成世界书条目，返回新条目 id；已晋升过则幂等返回原 id */
  promoteFactToWorldbook: (sessionId: string, factId: string) => string | null;

  /** 保存角色卡：markManualEdit 重置新剧情水位线；refineMeta 由调用方写入本次水位线 */
  upsertCharacter: (
    char: Character,
    opts?: { markManualEdit?: boolean; refineMeta?: CardRefineMeta }
  ) => void;
  /** 只更新角色的声音画像，避免推断时把整张角色卡（用户可能正在编辑）覆盖掉 */
  setCharacterVoiceProfile: (charId: string, profile: VoiceProfile) => void;
  deleteCharacter: (charId: string) => void;
  /** 把剧情里新出现的人物登记进角色列表，并挂到当前存档的在场人物里 */
  registerStoryCharacters: (
    sessionId: string,
    npcs: ParsedNpc[],
    context?: string
  ) => Character[];
  /** 导入角色卡：重新分配 id，重名自动加后缀；卡内自带的世界书一并建好并绑定 */
  importCharacters: (chars: ImportedCharacter[]) => {
    added: number;
    renamed: number;
    worldbooks: number;
  };
  /** 导入世界书：重新分配 id 与条目 id */
  importWorldbooks: (books: Worldbook[]) => { added: number; renamed: number };
  /** 导入剧情：生成新存档并切过去 */
  importStory: (
    draft: StoryDraft,
    links: { characterId: string; personaId: string; worldbookId?: string; castIds?: string[] }
  ) => ChatSession;
  /** 一步整包导入整个存档（世界书 + 角色 + 面具 + 剧情） */
  importSessionBundle: (params: {
    parsed: ParsedImport; storyIndex?: number; titleOverride?: string;
    fallbackCharacterId?: string; fallbackPersonaId?: string; fallbackWorldbookId?: string;
  }) => { session: ChatSession; worldbooksAdded: number; charactersAdded: number; personasAdded: number };
  upsertWorldbook: (wb: Worldbook) => void;
  deleteWorldbook: (wbId: string) => void;
  /** 把剧情里标注的新地点登记成世界书条目，返回真正新增的地点 */
  registerWorldbookPlaces: (
    sessionId: string,
    places: ParsedPlace[],
    context?: string
  ) => ParsedPlace[];
  upsertPersona: (persona: UserPersona) => void;
  deletePersona: (personaId: string) => void;
  updateApiConfig: (patch: Partial<ApiConfig>) => void;
  /** 把当前接口参数另存为一档（可同时保留多个 DeepSeek / OpenAI 中转） */
  createApiProfile: (name?: string) => void;
  /** 切换到指定配置档：自动保存当前编辑，并整组载入目标档位 */
  selectApiProfile: (id: string) => void;
  renameCurrentApiProfile: (id: string, name: string) => void;
  removeApiProfile: (id: string) => void;
  /** 整体替换正文规则列表（面板里增删改后统一提交） */
  setTextRules: (rules: TextRule[]) => void;
  /** 整体替换消息操作条偏好（显隐 + 顺序） */
  setActionBarPrefs: (prefs: ActionBarPrefs) => void;
  upsertExtension: (ext: StarloreExtension) => void;
  toggleExtension: (id: string, enabled?: boolean) => void;
  deleteExtension: (id: string) => void;
  updateMediaConfig: (patch: {
    image?: Partial<ImageGenConfig>;
    voice?: Partial<VoiceConfig>;
  }) => void;
  setBalance: (balance: BalanceResult | null) => void;

  // 以下四个都按需加载 syncBundle（400 行、只在同步/备份时用），因此是异步的
  exportAllData: () => Promise<string>;
  exportSyncBundle: (includeImages?: boolean) => Promise<SyncBundle>;
  /** 按本地基准决定发增量还是全量（增量同步 2.0 发送端入口） */
  prepareSyncPayload: (options?: PrepareSyncPayloadOptions) => Promise<PreparedSyncPayload>;
  importAllData: (
    jsonStr: string,
    options?: SyncImportOptions
  ) => Promise<{ ok: boolean; error?: string }>;
  applySyncBundle: (bundle: SyncBundle, options?: SyncImportOptions) => Promise<void>;
  /** 应用增量同步包：按会话 updatedAt 合并，保留本地未改动会话与本机凭据 */
  applySyncDeltaToStore: (delta: SyncDelta) => Promise<void>;
  /** 本地存储写入失败（多为配额已满）时的提示文案 */
  storageError: string | null;
}

export const AppStoreContext = createContext<AppStoreContextValue | null>(null);

export function useAppStore(): AppStoreContextValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) {
    throw new Error('useAppStore must be used inside AppStoreProvider');
  }
  return ctx;
}

/* ------------------------------------------------------------------ *
 * 细粒度订阅切片：状态拆成 Config / Actions / Entities / Sessions / SessionMeta
 * 五个独立 Provider，各自由纯函数 build*Slice 逐字段 Object.is 组装，未变则复用
 * 上一版引用（可在 node --test 直接验证，见 tests/storeContextSplit.test.ts）。
 * useAppStore() 字段集合与拆分前完全一致，100% 向后兼容。
 * ------------------------------------------------------------------ */

/** 低频配置切片：接口 / 媒体 / 余额 / 文本规则 / 操作条偏好 / 扩展 / 存储错误 */
export interface AppConfigSlice {
  apiConfig: ApiConfig;
  mediaConfig: MediaConfig;
  balance: BalanceResult | null;
  textRules: TextRule[];
  actionBarPrefs?: ActionBarPrefs;
  extensions?: StarloreExtension[];
  /** 已增量下发过的内置预设 ID（低频、随存档导出） */
  seededPresetIds?: string[];
  storageError: string | null;
}

/** 全部稳定回调：session / entity / config / sync 四组 action + 删除撤销 */
export type AppActionsSlice = SessionActions &
  EntityActions &
  ConfigActions &
  SyncActions & {
    undoDelete: () => void;
    dismissUndo: () => void;
  };

/** 实体切片：角色 / 世界书 / 面具 / 长期摘要 + 当前存档解析出的 active* 派生值 */
export interface AppEntitiesSlice {
  characters: Character[];
  worldbooks: Worldbook[];
  personas: UserPersona[];
  summaries: SessionSummary[];
  activeCharacter: Character;
  activePersona: UserPersona;
  activeWorldbook?: Worldbook;
  activeSessionCast: Character[];
}

/** 存档切片：会话列表 + 当前存档 + 待撤销快照（流式吐字主要触发这一层） */
export interface AppSessionsSlice {
  sessions: ChatSession[];
  activeSessionId: string;
  activeSession: ChatSession;
  pendingDelete: PendingDelete | null;
}

/** 会话元信息切片：剥掉 messages 正文，只留列表渲染用的轻字段（含 messageCount） */
export type SessionMeta = Omit<ChatSession, 'messages'> & { messageCount: number };
export interface AppSessionMetaSlice {
  sessions: SessionMeta[];
  activeSessionId: string;
  pendingDelete: PendingDelete | null;
}

export const AppConfigContext: Context<AppConfigSlice | null> = createContext<AppConfigSlice | null>(null);
export const AppActionsContext: Context<AppActionsSlice | null> = createContext<AppActionsSlice | null>(null);
export const AppEntitiesContext: Context<AppEntitiesSlice | null> = createContext<AppEntitiesSlice | null>(null);
export const AppSessionsContext: Context<AppSessionsSlice | null> = createContext<AppSessionsSlice | null>(null);
export const AppSessionMetaContext: Context<AppSessionMetaSlice | null> = createContext<AppSessionMetaSlice | null>(null);

function useRequiredContext<T>(ctx: Context<T | null>, hookName: string): T {
  const value = useContext(ctx);
  if (!value) {
    throw new Error(`${hookName} must be used inside AppStoreProvider`);
  }
  return value;
}

/** 只订阅低频配置（接口、媒体、余额、文本规则、扩展等），流式吐字不触发重渲染 */
export function useAppConfig(): AppConfigSlice {
  return useRequiredContext(AppConfigContext, 'useAppConfig');
}

/** 只订阅稳定 actions，引用在 Provider 生命周期内绝对稳定 */
export function useAppActions(): AppActionsSlice {
  return useRequiredContext(AppActionsContext, 'useAppActions');
}

/** 只订阅角色 / 世界书 / 面具 / 摘要与当前 active* 派生值 */
export function useAppEntities(): AppEntitiesSlice {
  return useRequiredContext(AppEntitiesContext, 'useAppEntities');
}

/** 只订阅存档列表、当前存档与待撤销快照 */
export function useAppSessions(): AppSessionsSlice {
  return useRequiredContext(AppSessionsContext, 'useAppSessions');
}

/** 只读会话元信息（标题 / 角色 / 时间戳 / 消息条数）：正文刷帧不改引用 */
export function useAppSessionMeta(): AppSessionMetaSlice {
  return useRequiredContext(AppSessionMetaContext, 'useAppSessionMeta');
}

/* ------------------------- 切片构建（纯函数） ------------------------- */

/** 同键对象逐字段 Object.is 比较，避免每次 render 产生新引用 */
function sameShape(a: object, b: object): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) =>
    Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
  );
}

/** 配置切片：依赖全部为低频字段，sessions / messages 变化时必须复用旧引用 */
export function buildConfigSlice(
  prev: AppConfigSlice | null,
  state: PersistedState,
  storageError: string | null
): AppConfigSlice {
  const next: AppConfigSlice = {
    apiConfig: state.apiConfig,
    mediaConfig: state.mediaConfig,
    balance: state.balance,
    textRules: state.textRules,
    actionBarPrefs: state.actionBarPrefs,
    extensions: state.extensions,
    seededPresetIds: state.seededPresetIds,
    storageError,
  };
  return prev && sameShape(prev, next) ? prev : next;
}

export interface AppActionsInput {
  session: SessionActions;
  entity: EntityActions;
  config: ConfigActions;
  sync: SyncActions;
  undoDelete: () => void;
  dismissUndo: () => void;
}

/** actions 切片：四组 action 对象与两个撤销回调都稳定时复用旧引用 */
export function buildActionsSlice(
  prev: AppActionsSlice | null,
  input: AppActionsInput
): AppActionsSlice {
  const next: AppActionsSlice = {
    ...input.session,
    ...input.entity,
    ...input.config,
    ...input.sync,
    undoDelete: input.undoDelete,
    dismissUndo: input.dismissUndo,
  };
  return prev && sameShape(prev, next) ? prev : next;
}

export interface AppEntitiesInput {
  characters: Character[];
  worldbooks: Worldbook[];
  personas: UserPersona[];
  summaries: SessionSummary[];
  activeCharacter: Character;
  activePersona: UserPersona;
  activeWorldbook?: Worldbook;
  activeSessionCast: Character[];
}

/** 实体切片：入参（含 active* 派生值）全部 Object.is 相等时复用旧引用 */
export function buildEntitiesSlice(
  prev: AppEntitiesSlice | null,
  input: AppEntitiesInput
): AppEntitiesSlice {
  const next: AppEntitiesSlice = { ...input };
  return prev && sameShape(prev, next) ? prev : next;
}

export interface AppSessionsInput {
  sessions: ChatSession[];
  activeSessionId: string;
  activeSession: ChatSession;
  pendingDelete: PendingDelete | null;
}

/** 存档切片：`sessions` 里的消息内容变化时这一层才会更新（预期行为） */
export function buildSessionsSlice(
  prev: AppSessionsSlice | null,
  input: AppSessionsInput
): AppSessionsSlice {
  const next: AppSessionsSlice = { ...input };
  return prev && sameShape(prev, next) ? prev : next;
}

/** 单条会话的元信息快照：剥掉 messages 正文，补 messageCount */
function sessionMetaOf(session: ChatSession): SessionMeta {
  const { messages, ...meta } = session;
  return { ...meta, messageCount: messages.length };
}

/**
 * 除 updatedAt 外全部字段 Object.is 相等即视为同一份元信息。
 * 正文刷帧会顶新 updatedAt 并换掉 messages 引用；此时（streamTouched）复用旧
 * meta，侧栏 / 后台 Hook 才不会每 48ms 重渲染。其他原因顶新 updatedAt（改名、
 * 改世界状态等）都会照常失效。
 */
function sameSessionMeta(a: SessionMeta, b: SessionMeta, streamTouched: boolean): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  let updatedAtOnly = false;
  for (const key of aKeys) {
    const av = (a as Record<string, unknown>)[key];
    const bv = (b as Record<string, unknown>)[key];
    if (Object.is(av, bv)) continue;
    if (key === 'updatedAt') {
      updatedAtOnly = true;
      continue;
    }
    return false;
  }
  return !updatedAtOnly || streamTouched;
}

export interface AppSessionMetaInput {
  state: PersistedState;
  pendingDelete: PendingDelete | null;
  /** 上一帧原始 sessions：用于识别「只是正文刷帧顶新了 updatedAt」 */
  prevSessions?: ChatSession[] | null;
}

export function buildSessionMetaSlice(
  prev: AppSessionMetaSlice | null,
  input: AppSessionMetaInput
): AppSessionMetaSlice {
  const { state, pendingDelete, prevSessions = null } = input;
  const prevMetaById = prev ? new Map(prev.sessions.map((m) => [m.id, m])) : null;
  const prevRawById = prevSessions ? new Map(prevSessions.map((s) => [s.id, s])) : null;
  const sessions = state.sessions.map((session, index) => {
    const next = sessionMetaOf(session);
    const oldMeta = prevMetaById?.get(session.id);
    if (!prev || !oldMeta || prev.sessions[index]?.id !== session.id) return next;
    const oldRaw = prevRawById?.get(session.id);
    return sameSessionMeta(oldMeta, next, !!oldRaw && oldRaw.messages !== session.messages)
      ? oldMeta
      : next;
  });
  const reused =
    prev &&
    prev.activeSessionId === state.activeSessionId &&
    prev.pendingDelete === pendingDelete &&
    prev.sessions.length === sessions.length &&
    sessions.every((meta, i) => meta === prev!.sessions[i]);
  return reused ? prev : { sessions, activeSessionId: state.activeSessionId, pendingDelete };
}

export interface AppStoreValueParts {
  state: PersistedState;
  activeSession: ChatSession;
  activeCharacter: Character;
  activePersona: UserPersona;
  activeWorldbook?: Worldbook;
  activeSessionCast: Character[];
  pendingDelete: PendingDelete | null;
  actions: AppActionsSlice;
  storageError: string | null;
}

/** 组装完整 Context：字段集合与拆分前一致，保证 useAppStore() 100% 向后兼容 */
export function assembleAppStoreValue(parts: AppStoreValueParts): AppStoreContextValue {
  return {
    ...parts.state,
    activeSession: parts.activeSession,
    activeCharacter: parts.activeCharacter,
    activePersona: parts.activePersona,
    activeWorldbook: parts.activeWorldbook,
    activeSessionCast: parts.activeSessionCast,
    pendingDelete: parts.pendingDelete,
    ...parts.actions,
    storageError: parts.storageError,
  };
}
