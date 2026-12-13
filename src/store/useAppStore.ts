import { createContext, useContext } from 'react';
import type {
  ApiConfig,
  CardRefineMeta,
  Character,
  ChatMessage,
  ChatSession,
  ImageGenConfig,
  MediaConfig,
  MessageImage,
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

  createSession: (params: {
    characterId: string;
    personaId?: string;
    worldbookId?: string;
    title?: string;
  }) => ChatSession;
  branchSessionFromMessage: (sessionId: string, messageId: string) => ChatSession | null;
  switchSession: (sessionId: string) => void;
  updateSessionMeta: (
    sessionId: string,
    patch: Partial<
      Pick<
        ChatSession,
        | 'title'
        | 'personaId'
        | 'worldbookId'
        | 'sceneMode'
        | 'stageMode'
        | 'plot'
        | 'trackAffection'
        | 'castIds'
        | 'relayMode'
        | 'timelineOrder'
        | 'timelineEra'
      >
    >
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
  /** 安全更新当前存档的轻量变量表（供 MVU / 沙盒状态栏卡片同步） */
  updateSessionVariables: (sessionId: string, patch: Record<string, string | number>) => void;
  /** 更新当前存档的结构化世界状态（默认补丁合并；replace=true 时整体替换；replacePresent 允许在场角色离场） */
  updateWorldState: (
    sessionId: string,
    patch: Partial<WorldLedger>,
    opts?: { replace?: boolean; replacePresent?: boolean }
  ) => void;
  /** 设置单条消息的知情角色：undefined / 空数组 = 全场公开 */
  setMessageVisibility: (
    sessionId: string,
    messageId: string,
    visibleToCharacterIds?: string[]
  ) => void;

  /**
   * 保存角色卡。
   * - markManualEdit：用户手动编辑/手动优化，重置新剧情水位线；
   * - refineMeta：自动优化成功后由调用方写入本次水位线。
   */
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
    parsed: ParsedImport;
    storyIndex?: number;
    titleOverride?: string;
    fallbackCharacterId?: string;
    fallbackPersonaId?: string;
    fallbackWorldbookId?: string;
  }) => {
    session: ChatSession;
    worldbooksAdded: number;
    charactersAdded: number;
    personasAdded: number;
  };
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
