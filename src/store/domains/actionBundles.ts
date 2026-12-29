/**
 * AppStore 的 action 装配层。
 *
 * 每个 `create*Actions` 都只依赖「怎么提交状态」的少数几个回调，不碰 React 状态本身，
 * 因此可以直接在 node --test 里构造假 ctx 调用（见 tests/storeActions.test.ts）。
 * `AppStoreProvider.tsx` 只负责把这几组 action 摊进 Context。
 */

import type {
  ApiConfig,
  UserPersona,
  VoiceProfile,
  Worldbook,
} from '../../types/index.ts';
import type { BalanceResult } from '../../utils/balanceClient.ts';
import {
  deleteApiProfile,
  mirrorActiveProfile,
  renameApiProfile,
  saveApiProfile,
  switchApiProfile,
} from '../../utils/apiProfiles.ts';
import type { SyncBundle, SyncImportOptions } from '../../utils/syncBundle.ts';
import type { SyncDelta } from '../../utils/syncDelta.ts';
import type { PrepareSyncPayloadOptions, PreparedSyncPayload } from '../../utils/syncClient.ts';
import type { StarloreExtension } from '../../types/index.ts';
import { normalizeActionPrefs } from '../../utils/messageActionBar.ts';
import { haptic } from '../../utils/haptics.ts';
import {
  deleteCharacterInState,
  importCharactersInState,
  registerStoryCharactersInState,
  setCharacterVoiceProfileInState,
  upsertCharacterInState,
} from './characterActions.ts';
import { promoteFactToWorldbookInState, updateSessionFactsInState } from './memoryFactActions.ts';
import {
  addSummaryInState,
  deletePersonaInState,
  deleteSummaryInState,
  updateSummaryInState,
  upsertPersonaInState,
} from './personaAndSummaryActions.ts';
import {
  appendMessageInState,
  branchSessionInState,
  clearAllImagesInState,
  createSessionInState,
  deleteMessageInState,
  deleteSessionInState,
  dropMessageSwipeInState,
  importStoryInState,
  importSessionBundleInState,
  markPlotGoalsDoneInState,
  setMessageImageInState,
  setMessageVisibilityInState,
  switchMessageSwipeInState,
  updateMessageContentInState,
  updateSessionVariablesInState,
  updateWorldStateInState,
} from './sessionActions.ts';
import {
  deleteWorldbookInState,
  importWorldbooksInState,
  registerWorldbookPlacesInState,
  upsertWorldbookInState,
} from './worldbookActions.ts';
import type { AppStoreContextValue, PendingDelete, PersistedState } from '../useAppStore.ts';

/** action 只通过这三个回调改状态，不直接接触 React */
export interface ActionContext {
  commitState: (updater: (prev: PersistedState) => PersistedState) => void;
  applyDomain: <R>(fn: (prev: PersistedState) => { state: PersistedState; result: R }) => R;
  /** 删除类操作把可撤销快照交给 Provider，由它挂 6 秒自动失效的计时器 */
  onPendingDelete: (pending: PendingDelete) => void;
}

export type SessionActions = Pick<
  AppStoreContextValue,
  | 'createSession'
  | 'branchSessionFromMessage'
  | 'switchSession'
  | 'updateSessionMeta'
  | 'markPlotGoalsDone'
  | 'deleteSession'
  | 'appendMessage'
  | 'updateMessageContent'
  | 'switchMessageSwipe'
  | 'dropMessageSwipe'
  | 'deleteMessage'
  | 'setMessageImage'
  | 'clearAllImages'
  | 'updateSessionVariables'
  | 'updateWorldState'
  | 'setMessageVisibility'
  | 'updateSessionFacts'
  | 'promoteFactToWorldbook'
>;

export function createSessionActions(ctx: ActionContext): SessionActions {
  const { commitState, applyDomain, onPendingDelete } = ctx;

  return {
    createSession: (params) => applyDomain((prev) => createSessionInState(prev, params)),
    branchSessionFromMessage: (sessionId, messageId) =>
      applyDomain((prev) => branchSessionInState(prev, sessionId, messageId)),
    switchSession: (sessionId) => {
      const changed = applyDomain((prev) => ({
        state: prev.activeSessionId === sessionId ? prev : { ...prev, activeSessionId: sessionId },
        result: prev.activeSessionId !== sessionId,
      }));
      if (changed) haptic('light');
    },
    updateSessionMeta: (sessionId, patch) => {
      commitState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.id === sessionId ? { ...s, ...patch, updatedAt: Date.now() } : s
        ),
      }));
    },
    markPlotGoalsDone: (sessionId, indices) =>
      applyDomain((prev) => markPlotGoalsDoneInState(prev, sessionId, indices)),
    deleteSession: (sessionId) => {
      const pending = applyDomain((prev) => {
        const res = deleteSessionInState(prev, sessionId);
        return { state: res.state, result: res.pending };
      });
      if (pending) onPendingDelete(pending);
    },
    appendMessage: (sessionId, msg) =>
      applyDomain((prev) => appendMessageInState(prev, sessionId, msg)),
    updateMessageContent: (sessionId, messageId, newContent, addAsSwipe = false, extra) => {
      commitState((prev) =>
        updateMessageContentInState(prev, sessionId, messageId, newContent, addAsSwipe, extra)
      );
    },
    switchMessageSwipe: (sessionId, messageId, delta) => {
      commitState((prev) => switchMessageSwipeInState(prev, sessionId, messageId, delta));
    },
    dropMessageSwipe: (sessionId, messageId) => {
      commitState((prev) => dropMessageSwipeInState(prev, sessionId, messageId));
    },
    deleteMessage: (sessionId, messageId, opts) => {
      const pending = applyDomain((prev) => {
        const res = deleteMessageInState(prev, sessionId, messageId, opts);
        return { state: res.state, result: res.pending };
      });
      if (pending) onPendingDelete(pending);
    },
    setMessageImage: (sessionId, messageId, image) => {
      commitState((prev) => setMessageImageInState(prev, sessionId, messageId, image));
    },
    clearAllImages: () => {
      commitState(clearAllImagesInState);
    },
    updateSessionVariables: (sessionId, patch) => {
      commitState((prev) => updateSessionVariablesInState(prev, sessionId, patch));
    },
    updateWorldState: (sessionId, patch, opts) => {
      commitState((prev) => updateWorldStateInState(prev, sessionId, patch, opts));
    },
    setMessageVisibility: (sessionId, messageId, visibleToCharacterIds) => {
      commitState((prev) =>
        setMessageVisibilityInState(prev, sessionId, messageId, visibleToCharacterIds)
      );
    },
    updateSessionFacts: (sessionId, updater, watermark, factScanCursor) =>
      commitState((prev) => updateSessionFactsInState(prev, sessionId, updater, watermark, factScanCursor)),
    promoteFactToWorldbook: (sessionId, factId) =>
      applyDomain((prev) => {
        const res = promoteFactToWorldbookInState(prev, sessionId, factId);
        return { state: res.state, result: res.entryId };
      }),
  };
}

export type EntityActions = Pick<
  AppStoreContextValue,
  | 'addSummary'
  | 'updateSummary'
  | 'deleteSummary'
  | 'upsertCharacter'
  | 'setCharacterVoiceProfile'
  | 'deleteCharacter'
  | 'registerStoryCharacters'
  | 'importCharacters'
  | 'upsertWorldbook'
  | 'deleteWorldbook'
  | 'importWorldbooks'
  | 'registerWorldbookPlaces'
  | 'importStory'
  | 'importSessionBundle'
  | 'upsertPersona'
  | 'deletePersona'
>;

export function createEntityActions(ctx: ActionContext): EntityActions {
  const { commitState, applyDomain } = ctx;

  return {
    addSummary: (input) => applyDomain((prev) => addSummaryInState(prev, input)),
    updateSummary: (id, patch) => commitState((prev) => updateSummaryInState(prev, id, patch)),
    deleteSummary: (id) => commitState((prev) => deleteSummaryInState(prev, id)),
    upsertCharacter: (char, opts) =>
      commitState((prev) => upsertCharacterInState(prev, char, opts)),
    setCharacterVoiceProfile: (charId: string, profile: VoiceProfile) =>
      commitState((prev) => setCharacterVoiceProfileInState(prev, charId, profile)),
    deleteCharacter: (charId: string) =>
      commitState((prev) => deleteCharacterInState(prev, charId)),
    registerStoryCharacters: (sessionId, npcs, context) =>
      applyDomain((prev) => registerStoryCharactersInState(prev, sessionId, npcs, context)),
    importCharacters: (chars) => applyDomain((prev) => importCharactersInState(prev, chars)),
    upsertWorldbook: (wb: Worldbook) => commitState((prev) => upsertWorldbookInState(prev, wb)),
    deleteWorldbook: (wbId: string) => commitState((prev) => deleteWorldbookInState(prev, wbId)),
    importWorldbooks: (books) => applyDomain((prev) => importWorldbooksInState(prev, books)),
    registerWorldbookPlaces: (sessionId, places, context) =>
      applyDomain((prev) => registerWorldbookPlacesInState(prev, sessionId, places, context)),
    importStory: (draft, links) => applyDomain((prev) => importStoryInState(prev, draft, links)),
    importSessionBundle: (params) =>
      applyDomain((prev) => importSessionBundleInState(prev, params)),
    upsertPersona: (persona: UserPersona) =>
      commitState((prev) => upsertPersonaInState(prev, persona)),
    deletePersona: (personaId: string) =>
      commitState((prev) => deletePersonaInState(prev, personaId)),
  };
}

export type ConfigActions = Pick<
  AppStoreContextValue,
  | 'updateApiConfig'
  | 'createApiProfile'
  | 'selectApiProfile'
  | 'renameCurrentApiProfile'
  | 'removeApiProfile'
  | 'setTextRules'
  | 'setActionBarPrefs'
  | 'updateMediaConfig'
  | 'setBalance'
  | 'upsertExtension'
  | 'toggleExtension'
  | 'deleteExtension'
>;

export function createConfigActions(ctx: ActionContext): ConfigActions {
  const { commitState } = ctx;

  return {
    updateApiConfig: (patch: Partial<ApiConfig>) => {
      commitState((prev) => {
        const next = { ...prev.apiConfig, ...patch };
        // 专门的档位管理 action 不走镜像，避免把档位列表当成当前档位的字段写回去
        const isProfilePatch = 'profiles' in patch || 'activeProfileId' in patch;
        return { ...prev, apiConfig: isProfilePatch ? next : mirrorActiveProfile(next) };
      });
    },
    createApiProfile: (name?: string) => {
      commitState((prev) => ({ ...prev, apiConfig: saveApiProfile(prev.apiConfig, name) }));
    },
    selectApiProfile: (id: string) => {
      commitState((prev) => ({ ...prev, apiConfig: switchApiProfile(prev.apiConfig, id) }));
    },
    renameCurrentApiProfile: (id: string, name: string) => {
      commitState((prev) => ({ ...prev, apiConfig: renameApiProfile(prev.apiConfig, id, name) }));
    },
    removeApiProfile: (id: string) => {
      commitState((prev) => ({ ...prev, apiConfig: deleteApiProfile(prev.apiConfig, id) }));
    },
    setTextRules: (rules) => commitState((prev) => ({ ...prev, textRules: rules })),
    setActionBarPrefs: (prefs) => {
      commitState((prev) => ({ ...prev, actionBarPrefs: normalizeActionPrefs(prefs) }));
    },
    updateMediaConfig: (patch) => {
      commitState((prev) => ({
        ...prev,
        mediaConfig: {
          image: { ...prev.mediaConfig.image, ...(patch.image || {}) },
          voice: { ...prev.mediaConfig.voice, ...(patch.voice || {}) },
        },
      }));
    },
    setBalance: (balance: BalanceResult | null) => commitState((prev) => ({ ...prev, balance })),
    upsertExtension: (ext: StarloreExtension) => {
      commitState((prev) => {
        const list = prev.extensions ?? [];
        const exists = list.some((e) => e.id === ext.id);
        return {
          ...prev,
          extensions: exists
            ? list.map((e) => (e.id === ext.id ? ext : e))
            : [...list, ext],
        };
      });
    },
    toggleExtension: (id: string, enabled?: boolean) => {
      commitState((prev) => ({
        ...prev,
        extensions: (prev.extensions ?? []).map((e) =>
          e.id === id ? { ...e, enabled: enabled ?? !e.enabled } : e
        ),
      }));
    },
    deleteExtension: (id: string) => {
      commitState((prev) => ({
        ...prev,
        extensions: (prev.extensions ?? []).filter((e) => e.id !== id),
      }));
    },
  };
}

export type SyncActions = Pick<
  AppStoreContextValue,
  | 'exportAllData'
  | 'exportSyncBundle'
  | 'prepareSyncPayload'
  | 'importAllData'
  | 'applySyncBundle'
  | 'applySyncDeltaToStore'
>;

/** syncBundle / syncClient 400+ 行，只在同步与备份时按需加载，不进首屏主包 */
export function createSyncActions(
  commitState: ActionContext['commitState'],
  getState: () => PersistedState
): SyncActions {
  return {
    exportSyncBundle: async (includeImages = true): Promise<SyncBundle> => {
      const { buildSyncBundle } = await import('../../utils/syncBundle.ts');
      return buildSyncBundle(getState(), includeImages);
    },
    exportAllData: async () => {
      const { buildSyncBundle } = await import('../../utils/syncBundle.ts');
      return JSON.stringify(buildSyncBundle(getState(), true), null, 2);
    },
    // 增量优先：有本地基准就只算差异，否则退回全量（首次同步 / 强制全量）
    prepareSyncPayload: async (
      options: PrepareSyncPayloadOptions = {}
    ): Promise<PreparedSyncPayload> => {
      const { prepareSyncPayload: prepare } = await import('../../utils/syncClient.ts');
      return prepare(getState(), options);
    },
    applySyncDeltaToStore: async (delta: SyncDelta) => {
      const { applySyncDelta } = await import('../../utils/syncDelta.ts');
      commitState((prev) => applySyncDelta(prev, delta));
    },
    applySyncBundle: async (
      bundle: SyncBundle,
      options: SyncImportOptions = { mode: 'overwrite' }
    ) => {
      const { mergePersistedState } = await import('../../utils/syncBundle.ts');
      commitState((prev) => mergePersistedState(prev, bundle.state, options));
    },
    importAllData: async (
      jsonStr: string,
      options: SyncImportOptions = { mode: 'overwrite' }
    ) => {
      const { mergePersistedState, parseSyncInput } = await import('../../utils/syncBundle.ts');
      const parsed = parseSyncInput(jsonStr);
      if (!parsed.ok) {
        return { ok: false, error: parsed.error };
      }
      commitState((prev) => mergePersistedState(prev, parsed.bundle.state, options));
      return { ok: true };
    },
  };
}
