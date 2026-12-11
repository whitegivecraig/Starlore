import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_API_CONFIG,
  DEFAULT_MEDIA_CONFIG,
  PRESET_CHARACTERS,
  PRESET_PERSONAS,
  PRESET_WORLDBOOKS,
} from '../data/presets.ts';
import type {
  ApiConfig,
  Character,
  UserPersona,
  VoiceProfile,
  Worldbook,
} from '../types/index.ts';
import type { BalanceResult } from '../utils/balanceClient.ts';
import {
  deleteApiProfile,
  ensureApiProfiles,
  mirrorActiveProfile,
  renameApiProfile,
  saveApiProfile,
  switchApiProfile,
} from '../utils/apiProfiles.ts';
// 只取类型：运行时实现已改为按需 import，避免 syncBundle 进首屏主包
import type { SyncBundle, SyncImportOptions } from '../utils/syncBundle.ts';
import type { SyncDelta } from '../utils/syncDelta.ts';
import type { PrepareSyncPayloadOptions, PreparedSyncPayload } from '../utils/syncClient.ts';
import {
  hasLocalOverflowed,
  loadIdbSnapshot,
  loadLocalSnapshot,
  loadShardedState,
  markLocalOverflowed,
  saveLocalSnapshot,
  saveShardedState,
} from '../utils/persistStore.ts';
import {
  getNativeVaultInfo,
  getLinkedBackupDirectoryName,
  isTauriVaultAvailable,
  listVaultSessions,
  mirrorShardedToBackupDirectory,
  readLegacyNativeVault,
  readVaultShard,
  requestBrowserPersistence,
  saveShardedNativeVault,
  type VaultMetaPayload,
} from '../utils/localVault.ts';
import {
  getOpfsVaultInfo,
  isOpfsAvailable,
  loadOpfsVaultState,
  saveShardedOpfsVault,
} from '../utils/opfsVault.ts';
import type { ChatSession, StarloreExtension } from '../types/index.ts';
import {
  deleteCharacterInState,
  importCharactersInState,
  registerStoryCharactersInState,
  setCharacterVoiceProfileInState,
  upsertCharacterInState,
} from './domains/characterActions.ts';
import {
  addSummaryInState,
  deletePersonaInState,
  deleteSummaryInState,
  updateSummaryInState,
  upsertPersonaInState,
} from './domains/personaAndSummaryActions.ts';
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
  restorePendingDeleteInState,
  setMessageImageInState,
  setMessageVisibilityInState,
  switchMessageSwipeInState,
  updateMessageContentInState,
  updateSessionVariablesInState,
  updateWorldStateInState,
} from './domains/sessionActions.ts';
import {
  deleteWorldbookInState,
  importWorldbooksInState,
  registerWorldbookPlacesInState,
  upsertWorldbookInState,
} from './domains/worldbookActions.ts';
import {
  buildInitialSession,
  normalizePersistedState,
  parsePersistedState,
} from './stateNormalizer.ts';
import {
  AppStoreContext,
  type AppStoreContextValue,
  type PendingDelete,
  type PersistedState,
} from './useAppStore.ts';

function defaultState(): PersistedState {
  const firstSession = buildInitialSession(PRESET_CHARACTERS[0], PRESET_PERSONAS[0]);
  return {
    characters: PRESET_CHARACTERS,
    worldbooks: PRESET_WORLDBOOKS,
    personas: PRESET_PERSONAS,
    sessions: [firstSession],
    summaries: [],
    activeSessionId: firstSession.id,
    apiConfig: ensureApiProfiles(DEFAULT_API_CONFIG),
    mediaConfig: DEFAULT_MEDIA_CONFIG,
    balance: null,
    textRules: [],
  };
}

/**
 * 启动时的同步快照：先读 localStorage 立刻渲染，IndexedDB 里更新的版本稍后异步补上
 * （localStorage 写满后仍在玩的进度就存在 IndexedDB 里）。
 */
function loadInitialState(): { state: PersistedState; ts: number; hadLocal: boolean } {
  const snapshot = loadLocalSnapshot();
  const parsed = parsePersistedState(snapshot?.json ?? null);
  return {
    state: parsed ?? defaultState(),
    ts: snapshot?.ts ?? 0,
    hadLocal: !!parsed,
  };
}

export const AppStoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [boot] = useState(loadInitialState);
  const [state, setState] = useState<PersistedState>(boot.state);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const undoTimer = useRef<number | null>(null);
  const storedTs = useRef(boot.ts);
  const persistEnabled = useRef(false);

  const latestState = useRef(state);
  const prevPersistedState = useRef<PersistedState | null>(null);
  const localOverflowed = useRef(hasLocalOverflowed());
  const persistTimer = useRef<number | null>(null);
  const lastVaultMirrorTs = useRef(0);
  const lastVaultState = useRef<PersistedState | null>(null);
  const lastBackupDirectoryState = useRef<PersistedState | null>(null);
  const vaultWriteQueue = useRef<Promise<void>>(Promise.resolve());

  /**
   * 同步更新 latestState.current 与 React state：
   * 避免同 tick 内连续调用多个 action 时读到旧闭包状态。
   */
  const commitState = useCallback((updater: (prev: PersistedState) => PersistedState) => {
    const next = updater(latestState.current);
    if (next !== latestState.current) {
      latestState.current = next;
      setState(next);
    }
  }, []);

  const applyDomain = useCallback(
    <R,>(fn: (prev: PersistedState) => { state: PersistedState; result: R }): R => {
      const { state: next, result } = fn(latestState.current);
      if (next !== latestState.current) {
        latestState.current = next;
        setState(next);
      }
      return result;
    },
    []
  );

  const dismissUndo = useCallback(() => {
    if (undoTimer.current !== null) {
      window.clearTimeout(undoTimer.current);
      undoTimer.current = null;
    }
    setPendingDelete(null);
  }, []);

  const scheduleUndoExpiry = useCallback(() => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => {
      undoTimer.current = null;
      setPendingDelete(null);
    }, 6000);
  }, []);

  const persist = useCallback((snapshot: PersistedState) => {
    const ts = Date.now();
    storedTs.current = ts;
    const prevSnapshot = prevPersistedState.current;
    prevPersistedState.current = snapshot;

    const shardedPromise = saveShardedState(prevSnapshot, snapshot, ts);

    if (!localOverflowed.current) {
      try {
        const json = JSON.stringify(snapshot);
        const localOk = saveLocalSnapshot({ json, ts });
        if (localOk) {
          setStorageError((prev) => (prev === null ? prev : null));
        } else {
          localOverflowed.current = true;
          markLocalOverflowed(true);
        }
      } catch {
        localOverflowed.current = true;
        markLocalOverflowed(true);
      }
    }

    // 至少每 15 秒向独立保险库增量镜像一次。写入串行执行，只有成功后才推进各后端基准；
    // 任一分片失败都会保留旧基准，后续落盘自动补写，并通过现有顶部横幅提示。
    if (ts - lastVaultMirrorTs.current >= 15000) {
      lastVaultMirrorTs.current = ts;
      const run = async () => {
        const jobs: Array<{
          kind: 'native' | 'directory' | 'opfs';
          start: () => Promise<boolean>;
        }> = [];

        if (isTauriVaultAvailable()) {
          jobs.push({
            kind: 'native',
            start: () => saveShardedNativeVault(lastVaultState.current, snapshot, ts),
          });
        } else {
          const linkedDirectory = await getLinkedBackupDirectoryName();
          if (linkedDirectory) {
            jobs.push({
              kind: 'directory',
              start: () => mirrorShardedToBackupDirectory(
                lastBackupDirectoryState.current,
                snapshot,
                ts
              ),
            });
          }
          if (isOpfsAvailable()) {
            jobs.push({
              kind: 'opfs',
              start: () => saveShardedOpfsVault(lastVaultState.current, snapshot, ts),
            });
          }
        }

        if (jobs.length === 0) return;
        const results = await Promise.all(jobs.map((job) => job.start()));
        let failed = false;
        results.forEach((ok, index) => {
          const { kind } = jobs[index];
          if (!ok) {
            failed = true;
            return;
          }
          if (kind === 'directory') lastBackupDirectoryState.current = snapshot;
          else lastVaultState.current = snapshot;
        });

        if (failed) {
          lastVaultMirrorTs.current = 0;
          setVaultError('独立保险库最近一次写入失败，当前更改将在下次保存时重试。请检查磁盘空间、文件夹权限，并尽快手动导出 JSON 备份。');
        } else {
          setVaultError(null);
        }
      };
      vaultWriteQueue.current = vaultWriteQueue.current.then(run, run).catch(() => {
        lastVaultMirrorTs.current = 0;
        setVaultError('独立保险库写入异常，当前更改将在下次保存时重试。请尽快手动导出 JSON 备份。');
      });
    }

    if (localOverflowed.current) {
      void shardedPromise.then((idbOk) => {
        setStorageError(
          idbOk
            ? null
            : '本地存储已满，且扩展存储不可用，最近的对话没有保存成功。请到「设置 → 数据备份」导出后清理旧存档。'
        );
      });
    } else {
      void shardedPromise;
    }
  }, []);

  // 启动水合：localStorage 已经用于首屏，这里从 IndexedDB v2 分片（或原生保险库 / 旧版 v1）补齐最新状态
  useEffect(() => {
    let alive = true;
    if (!isTauriVaultAvailable()) {
      void requestBrowserPersistence();
    }
    void (async () => {
      try {
        const [sharded, vaultInfo] = await Promise.all([loadShardedState(), getNativeVaultInfo()]);
        const shardedTs = sharded?.ts ?? 0;
        const knownTs = Math.max(shardedTs, storedTs.current);
        const shouldTryVault = Boolean(
          vaultInfo?.exists && (!sharded || vaultInfo.ts === null || vaultInfo.ts > knownTs)
        );

        // 仅在 IndexedDB 缺失或原生保险库更新时才读取恢复，正常冷启动 0 开销
        if (shouldTryVault) {
          const metaRaw = await readVaultShard('meta');
          if (metaRaw) {
            const meta = JSON.parse(metaRaw) as VaultMetaPayload;
            const [charsRaw, wbsRaw, personasRaw, summariesRaw] = await Promise.all([
              readVaultShard('characters'),
              readVaultShard('worldbooks'),
              readVaultShard('personas'),
              readVaultShard('summaries'),
            ]);
            const allIds =
              meta.sessionIds?.length > 0 ? meta.sessionIds : await listVaultSessions();
            const firstId = meta.activeSessionId || allIds[0];
            const firstRaw = firstId ? await readVaultShard('session', firstId) : null;
            const firstSessions: ChatSession[] = firstRaw
              ? [JSON.parse(firstRaw) as ChatSession]
              : [];

            const firstState = normalizePersistedState({
              characters: charsRaw ? JSON.parse(charsRaw) : undefined,
              worldbooks: wbsRaw ? JSON.parse(wbsRaw) : undefined,
              personas: personasRaw ? JSON.parse(personasRaw) : undefined,
              summaries: summariesRaw ? JSON.parse(summariesRaw) : undefined,
              sessions: firstSessions,
              activeSessionId: meta.activeSessionId,
              apiConfig: meta.apiConfig,
              mediaConfig: meta.mediaConfig,
              balance: meta.balance,
              textRules: meta.textRules,
              extensions: Array.isArray(meta.extensions) ? meta.extensions : [],
              seededPresetIds: Array.isArray(meta.seededPresetIds) ? meta.seededPresetIds : [],
            });

            if (alive) {
              storedTs.current = meta.ts || Date.now();
              prevPersistedState.current = firstState;
              lastVaultState.current = firstState;
              latestState.current = firstState;
              setState(firstState);
            }

            // 其余历史会话在后台分批恢复，避免 100MB～1GB 大存档阻塞首屏
            const restIds = allIds.filter((id) => id !== firstId);
            if (restIds.length > 0) {
              void (async () => {
                const extra: ChatSession[] = [];
                for (const sid of restIds) {
                  if (!alive) return;
                  const sRaw = await readVaultShard('session', sid);
                  if (sRaw) {
                    try {
                      extra.push(JSON.parse(sRaw) as ChatSession);
                    } catch {
                      /* 单个坏分片不影响其余会话恢复 */
                    }
                  }
                  await new Promise((r) => window.setTimeout(r, 0));
                }
                if (!alive || extra.length === 0) return;
                setState((curr) => {
                  const seen = new Set(curr.sessions.map((s) => s.id));
                  const merged = [...curr.sessions];
                  for (const s of extra) {
                    if (!seen.has(s.id)) merged.push(s);
                  }
                  const next = normalizePersistedState({ ...curr, sessions: merged });
                  prevPersistedState.current = next;
                  lastVaultState.current = next;
                  latestState.current = next;
                  void saveShardedState(null, next, meta.ts || Date.now());
                  return next;
                });
              })();
            } else {
              void saveShardedState(null, firstState, meta.ts || Date.now());
            }
            return;
          }

          // 兼容旧版单文件保险库
          const legacyVault = await readLegacyNativeVault();
          const legacyParsed = legacyVault ? parsePersistedState(legacyVault.json) : null;
          if (legacyVault && legacyParsed && (!sharded || legacyVault.ts > knownTs)) {
            if (alive) {
              storedTs.current = legacyVault.ts;
              prevPersistedState.current = legacyParsed;
              lastVaultState.current = legacyParsed;
              latestState.current = legacyParsed;
              setState(legacyParsed);
            }
            void saveShardedState(null, legacyParsed, legacyVault.ts);
            return;
          }
        }

        if (sharded && sharded.ts > 0) {
          // 纯浏览器端：若 OPFS 镜像比 IndexedDB 更新，优先从 OPFS 恢复
          if (!isTauriVaultAvailable()) {
            const opfsInfo = await getOpfsVaultInfo();
            if (opfsInfo.exists && opfsInfo.ts !== null && opfsInfo.ts > Math.max(sharded.ts, storedTs.current)) {
              const opfs = await loadOpfsVaultState();
              if (opfs && opfs.ts > sharded.ts) {
                const normalized = normalizePersistedState(opfs.state);
                if (alive) {
                  storedTs.current = opfs.ts;
                  prevPersistedState.current = normalized;
                  latestState.current = normalized;
                  lastVaultState.current = normalized;
                  setState(normalized);
                }
                void saveShardedState(null, normalized, opfs.ts);
                return;
              }
            }
          }
          if (alive && (sharded.ts >= storedTs.current || !boot.hadLocal)) {
            const normalized = normalizePersistedState(sharded.state);
            storedTs.current = sharded.ts;
            prevPersistedState.current = normalized;
            latestState.current = normalized;
            setState(normalized);
          }
          return;
        }

        // IndexedDB 缺失时，纯浏览器端尝试从 OPFS 私有文件系统抢救恢复
        if (!isTauriVaultAvailable()) {
          const opfs = await loadOpfsVaultState();
          if (opfs && (opfs.state.sessions?.length || opfs.state.characters?.length)) {
            const normalized = normalizePersistedState(opfs.state);
            if (alive && (opfs.ts >= storedTs.current || !boot.hadLocal)) {
              storedTs.current = opfs.ts;
              prevPersistedState.current = normalized;
              latestState.current = normalized;
              lastVaultState.current = normalized;
              setState(normalized);
            }
            void saveShardedState(null, normalized, opfs.ts);
            return;
          }
        }

        const idb = await loadIdbSnapshot();
        if (idb) {
          const parsed = parsePersistedState(idb.json);
          if (parsed) {
            if (alive && idb.ts > storedTs.current) {
              storedTs.current = idb.ts;
              prevPersistedState.current = parsed;
              latestState.current = parsed;
              setState(parsed);
            }
            void saveShardedState(null, parsed, idb.ts);
            return;
          }
        }

        if (boot.hadLocal) {
          prevPersistedState.current = latestState.current;
          void saveShardedState(null, latestState.current, storedTs.current || Date.now());
        }
      } finally {
        if (alive) {
          persistEnabled.current = true;
          setHydrated(true);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [boot.hadLocal]);

  // 600ms 防抖 + 空闲帧落盘，避免流式输出或打字时主线程频繁序列化卡顿 Web
  useEffect(() => {
    latestState.current = state;
    if (!persistEnabled.current) return;
    if (persistTimer.current !== null) window.clearTimeout(persistTimer.current);
    let idleId: number | null = null;
    const ric = (window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }).requestIdleCallback;
    const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void })
      .cancelIdleCallback;

    persistTimer.current = window.setTimeout(() => {
      persistTimer.current = null;
      if (typeof ric === 'function') {
        idleId = ric(
          () => {
            idleId = null;
            persist(latestState.current);
          },
          { timeout: 1200 }
        );
      } else {
        persist(latestState.current);
      }
    }, 600);
    return () => {
      if (persistTimer.current !== null) {
        window.clearTimeout(persistTimer.current);
        persistTimer.current = null;
      }
      if (idleId !== null && typeof cic === 'function') {
        cic(idleId);
      }
    };
  }, [state, persist]);

  // 页面隐藏/关闭时立刻落盘
  useEffect(() => {
    const flush = () => {
      if (!persistEnabled.current) return;
      if (persistTimer.current !== null) {
        window.clearTimeout(persistTimer.current);
        persistTimer.current = null;
      }
      persist(latestState.current);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [persist]);

  const activeSession = useMemo(
    () => state.sessions.find((s) => s.id === state.activeSessionId) || state.sessions[0],
    [state.sessions, state.activeSessionId]
  );
  const activeCharacter = useMemo(
    () => state.characters.find((c) => c.id === activeSession.characterId) || state.characters[0],
    [state.characters, activeSession.characterId]
  );
  const activePersona = useMemo(
    () => state.personas.find((p) => p.id === activeSession.personaId) || state.personas[0],
    [state.personas, activeSession.personaId]
  );
  const activeWorldbook = useMemo(
    () =>
      state.worldbooks.find(
        (w) => w.id === (activeSession.worldbookId ?? activeCharacter.worldbookId)
      ),
    [state.worldbooks, activeSession.worldbookId, activeCharacter.worldbookId]
  );
  const activeSessionCast = useMemo(
    () =>
      (activeSession.castIds ?? [])
        .map((id) => state.characters.find((c) => c.id === id))
        .filter((c): c is Character => !!c && c.id !== activeCharacter.id),
    [activeSession.castIds, state.characters, activeCharacter.id]
  );

  // ── Session & Message ──────────────────────────────────
  const createSession = useCallback<AppStoreContextValue['createSession']>(
    (params) => applyDomain((prev) => createSessionInState(prev, params)),
    [applyDomain]
  );

  const branchSessionFromMessage = useCallback<AppStoreContextValue['branchSessionFromMessage']>(
    (sessionId, messageId) =>
      applyDomain((prev) => branchSessionInState(prev, sessionId, messageId)),
    [applyDomain]
  );

  const switchSession = useCallback(
    (sessionId: string) => {
      commitState((prev) => ({ ...prev, activeSessionId: sessionId }));
    },
    [commitState]
  );

  const updateSessionMeta = useCallback<AppStoreContextValue['updateSessionMeta']>(
    (sessionId, patch) => {
      commitState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.id === sessionId ? { ...s, ...patch, updatedAt: Date.now() } : s
        ),
      }));
    },
    [commitState]
  );

  const markPlotGoalsDone = useCallback<AppStoreContextValue['markPlotGoalsDone']>(
    (sessionId, indices) =>
      applyDomain((prev) => markPlotGoalsDoneInState(prev, sessionId, indices)),
    [applyDomain]
  );

  const deleteSession = useCallback(
    (sessionId: string) => {
      const pending = applyDomain((prev) => {
        const res = deleteSessionInState(prev, sessionId);
        return { state: res.state, result: res.pending };
      });
      if (pending) {
        setPendingDelete(pending);
        scheduleUndoExpiry();
      }
    },
    [applyDomain, scheduleUndoExpiry]
  );

  const appendMessage = useCallback<AppStoreContextValue['appendMessage']>(
    (sessionId, msg) => applyDomain((prev) => appendMessageInState(prev, sessionId, msg)),
    [applyDomain]
  );

  const updateMessageContent = useCallback<AppStoreContextValue['updateMessageContent']>(
    (sessionId, messageId, newContent, addAsSwipe = false, extra) => {
      commitState((prev) =>
        updateMessageContentInState(prev, sessionId, messageId, newContent, addAsSwipe, extra)
      );
    },
    [commitState]
  );

  const switchMessageSwipe = useCallback<AppStoreContextValue['switchMessageSwipe']>(
    (sessionId, messageId, delta) => {
      commitState((prev) => switchMessageSwipeInState(prev, sessionId, messageId, delta));
    },
    [commitState]
  );

  const dropMessageSwipe = useCallback<AppStoreContextValue['dropMessageSwipe']>(
    (sessionId, messageId) => {
      commitState((prev) => dropMessageSwipeInState(prev, sessionId, messageId));
    },
    [commitState]
  );

  const deleteMessage = useCallback<AppStoreContextValue['deleteMessage']>(
    (sessionId, messageId, opts) => {
      const pending = applyDomain((prev) => {
        const res = deleteMessageInState(prev, sessionId, messageId, opts);
        return { state: res.state, result: res.pending };
      });
      if (pending) {
        setPendingDelete(pending);
        scheduleUndoExpiry();
      }
    },
    [applyDomain, scheduleUndoExpiry]
  );

  const setMessageImage = useCallback<AppStoreContextValue['setMessageImage']>(
    (sessionId, messageId, image) => {
      commitState((prev) => setMessageImageInState(prev, sessionId, messageId, image));
    },
    [commitState]
  );

  const clearAllImages = useCallback(() => {
    commitState(clearAllImagesInState);
  }, [commitState]);

  const updateSessionVariables = useCallback<AppStoreContextValue['updateSessionVariables']>(
    (sessionId, patch) => {
      commitState((prev) => updateSessionVariablesInState(prev, sessionId, patch));
    },
    [commitState]
  );

  const updateWorldState = useCallback<AppStoreContextValue['updateWorldState']>(
    (sessionId, patch, opts) => {
      commitState((prev) => updateWorldStateInState(prev, sessionId, patch, opts));
    },
    [commitState]
  );

  const setMessageVisibility = useCallback<AppStoreContextValue['setMessageVisibility']>(
    (sessionId, messageId, visibleToCharacterIds) => {
      commitState((prev) =>
        setMessageVisibilityInState(prev, sessionId, messageId, visibleToCharacterIds)
      );
    },
    [commitState]
  );

  const undoDelete = useCallback(() => {
    setPendingDelete((pending) => {
      if (!pending) return null;
      commitState((prev) => restorePendingDeleteInState(prev, pending));
      if (undoTimer.current !== null) {
        window.clearTimeout(undoTimer.current);
        undoTimer.current = null;
      }
      return null;
    });
  }, [commitState]);

  // ── Summaries ──────────────────────────────────────────
  const addSummary = useCallback<AppStoreContextValue['addSummary']>(
    (input) => applyDomain((prev) => addSummaryInState(prev, input)),
    [applyDomain]
  );

  const updateSummary = useCallback<AppStoreContextValue['updateSummary']>(
    (id, patch) => commitState((prev) => updateSummaryInState(prev, id, patch)),
    [commitState]
  );

  const deleteSummary = useCallback<AppStoreContextValue['deleteSummary']>(
    (id) => commitState((prev) => deleteSummaryInState(prev, id)),
    [commitState]
  );

  // ── Characters ─────────────────────────────────────────
  const upsertCharacter = useCallback<AppStoreContextValue['upsertCharacter']>(
    (char, opts) => commitState((prev) => upsertCharacterInState(prev, char, opts)),
    [commitState]
  );

  const setCharacterVoiceProfile = useCallback(
    (charId: string, profile: VoiceProfile) =>
      commitState((prev) => setCharacterVoiceProfileInState(prev, charId, profile)),
    [commitState]
  );

  const deleteCharacter = useCallback(
    (charId: string) => commitState((prev) => deleteCharacterInState(prev, charId)),
    [commitState]
  );

  const registerStoryCharacters = useCallback<AppStoreContextValue['registerStoryCharacters']>(
    (sessionId, npcs, context) =>
      applyDomain((prev) => registerStoryCharactersInState(prev, sessionId, npcs, context)),
    [applyDomain]
  );

  const importCharacters = useCallback<AppStoreContextValue['importCharacters']>(
    (chars) => applyDomain((prev) => importCharactersInState(prev, chars)),
    [applyDomain]
  );

  // ── Worldbooks ─────────────────────────────────────────
  const upsertWorldbook = useCallback(
    (wb: Worldbook) => commitState((prev) => upsertWorldbookInState(prev, wb)),
    [commitState]
  );

  const deleteWorldbook = useCallback(
    (wbId: string) => commitState((prev) => deleteWorldbookInState(prev, wbId)),
    [commitState]
  );

  const importWorldbooks = useCallback<AppStoreContextValue['importWorldbooks']>(
    (books) => applyDomain((prev) => importWorldbooksInState(prev, books)),
    [applyDomain]
  );

  const registerWorldbookPlaces = useCallback<AppStoreContextValue['registerWorldbookPlaces']>(
    (sessionId, places, context) =>
      applyDomain((prev) => registerWorldbookPlacesInState(prev, sessionId, places, context)),
    [applyDomain]
  );

  const importStory = useCallback<AppStoreContextValue['importStory']>(
    (draft, links) => applyDomain((prev) => importStoryInState(prev, draft, links)),
    [applyDomain]
  );
  const importSessionBundle = useCallback<AppStoreContextValue['importSessionBundle']>(
    (params) => applyDomain((prev) => importSessionBundleInState(prev, params)),
    [applyDomain]
  );

  // ── Personas ───────────────────────────────────────────
  const upsertPersona = useCallback(
    (persona: UserPersona) => commitState((prev) => upsertPersonaInState(prev, persona)),
    [commitState]
  );

  const deletePersona = useCallback(
    (personaId: string) => commitState((prev) => deletePersonaInState(prev, personaId)),
    [commitState]
  );

  // ── Config & Sync ──────────────────────────────────────
  const updateApiConfig = useCallback(
    (patch: Partial<ApiConfig>) =>
      commitState((prev) => {
        const next = { ...prev.apiConfig, ...patch };
        // 专门的档位管理 action 不走镜像，避免把档位列表当成当前档位的字段写回去
        const isProfilePatch = 'profiles' in patch || 'activeProfileId' in patch;
        return { ...prev, apiConfig: isProfilePatch ? next : mirrorActiveProfile(next) };
      }),
    [commitState]
  );

  const createApiProfile = useCallback(
    (name?: string) =>
      commitState((prev) => ({ ...prev, apiConfig: saveApiProfile(prev.apiConfig, name) })),
    [commitState]
  );

  const selectApiProfile = useCallback(
    (id: string) =>
      commitState((prev) => ({ ...prev, apiConfig: switchApiProfile(prev.apiConfig, id) })),
    [commitState]
  );

  const renameCurrentApiProfile = useCallback(
    (id: string, name: string) =>
      commitState((prev) => ({ ...prev, apiConfig: renameApiProfile(prev.apiConfig, id, name) })),
    [commitState]
  );

  const removeApiProfile = useCallback(
    (id: string) =>
      commitState((prev) => ({ ...prev, apiConfig: deleteApiProfile(prev.apiConfig, id) })),
    [commitState]
  );

  const setTextRules = useCallback<AppStoreContextValue['setTextRules']>(
    (rules) => commitState((prev) => ({ ...prev, textRules: rules })),
    [commitState]
  );

  const updateMediaConfig = useCallback<AppStoreContextValue['updateMediaConfig']>(
    (patch) =>
      commitState((prev) => ({
        ...prev,
        mediaConfig: {
          image: { ...prev.mediaConfig.image, ...(patch.image || {}) },
          voice: { ...prev.mediaConfig.voice, ...(patch.voice || {}) },
        },
      })),
    [commitState]
  );

  const setBalance = useCallback(
    (balance: BalanceResult | null) => commitState((prev) => ({ ...prev, balance })),
    [commitState]
  );

  const upsertExtension = useCallback(
    (ext: StarloreExtension) =>
      commitState((prev) => {
        const list = prev.extensions ?? [];
        const exists = list.some((e) => e.id === ext.id);
        return {
          ...prev,
          extensions: exists
            ? list.map((e) => (e.id === ext.id ? ext : e))
            : [...list, ext],
        };
      }),
    [commitState]
  );

  const toggleExtension = useCallback(
    (id: string, enabled?: boolean) =>
      commitState((prev) => ({
        ...prev,
        extensions: (prev.extensions ?? []).map((e) =>
          e.id === id ? { ...e, enabled: enabled ?? !e.enabled } : e
        ),
      })),
    [commitState]
  );

  const deleteExtension = useCallback(
    (id: string) =>
      commitState((prev) => ({
        ...prev,
        extensions: (prev.extensions ?? []).filter((e) => e.id !== id),
      })),
    [commitState]
  );

  // syncBundle 只在同步/备份时用，按需加载以免拖进首屏主包
  const exportSyncBundle = useCallback(
    async (includeImages = true): Promise<SyncBundle> => {
      const { buildSyncBundle } = await import('../utils/syncBundle.ts');
      return buildSyncBundle(latestState.current, includeImages);
    },
    []
  );

  const exportAllData = useCallback(async () => {
    const { buildSyncBundle } = await import('../utils/syncBundle.ts');
    return JSON.stringify(buildSyncBundle(latestState.current, true), null, 2);
  }, []);

  // 增量优先：有本地基准就只算差异，否则退回全量（首次同步 / 强制全量）
  const prepareSyncPayload = useCallback(
    async (options: PrepareSyncPayloadOptions = {}): Promise<PreparedSyncPayload> => {
      const { prepareSyncPayload: prepare } = await import('../utils/syncClient.ts');
      return prepare(latestState.current, options);
    },
    []
  );

  const applySyncDeltaToStore = useCallback(
    async (delta: SyncDelta) => {
      const { applySyncDelta } = await import('../utils/syncDelta.ts');
      commitState((prev) => applySyncDelta(prev, delta));
    },
    [commitState]
  );

  const applySyncBundle = useCallback(
    async (bundle: SyncBundle, options: SyncImportOptions = { mode: 'overwrite' }) => {
      const { mergePersistedState } = await import('../utils/syncBundle.ts');
      commitState((prev) => mergePersistedState(prev, bundle.state, options));
    },
    [commitState]
  );

  const importAllData = useCallback(
    async (jsonStr: string, options: SyncImportOptions = { mode: 'overwrite' }) => {
      const { mergePersistedState, parseSyncInput } = await import('../utils/syncBundle.ts');
      const parsed = parseSyncInput(jsonStr);
      if (!parsed.ok) {
        return { ok: false, error: parsed.error };
      }
      commitState((prev) => mergePersistedState(prev, parsed.bundle.state, options));
      return { ok: true };
    },
    [commitState]
  );

  const contextValue = useMemo<AppStoreContextValue>(
    () => ({
      ...state,
      activeSession,
      activeCharacter,
      activePersona,
      activeWorldbook,
      activeSessionCast,
      createSession,
      branchSessionFromMessage,
      switchSession,
      updateSessionMeta,
      markPlotGoalsDone,
      addSummary,
      updateSummary,
      deleteSummary,
      deleteSession,
      appendMessage,
      updateMessageContent,
      switchMessageSwipe,
      dropMessageSwipe,
      deleteMessage,
      setMessageImage,
      clearAllImages,
      updateSessionVariables,
      updateWorldState,
      setMessageVisibility,
      pendingDelete,
      undoDelete,
      dismissUndo,
      upsertCharacter,
      setCharacterVoiceProfile,
      deleteCharacter,
      importCharacters,
      importWorldbooks,
      importStory,
      importSessionBundle,
      registerStoryCharacters,
      upsertWorldbook,
      deleteWorldbook,
      registerWorldbookPlaces,
      upsertPersona,
      deletePersona,
      updateApiConfig,
      createApiProfile,
      selectApiProfile,
      renameCurrentApiProfile,
      removeApiProfile,
      setTextRules,
      updateMediaConfig,
      setBalance,
      upsertExtension,
      toggleExtension,
      deleteExtension,
      exportAllData,
      exportSyncBundle,
      prepareSyncPayload,
      importAllData,
      applySyncBundle,
      applySyncDeltaToStore,
      storageError: storageError ?? vaultError,
    }),
    [
      state,
      activeSession,
      activeCharacter,
      activePersona,
      activeWorldbook,
      activeSessionCast,
      createSession,
      branchSessionFromMessage,
      switchSession,
      updateSessionMeta,
      markPlotGoalsDone,
      addSummary,
      updateSummary,
      deleteSummary,
      deleteSession,
      appendMessage,
      updateMessageContent,
      switchMessageSwipe,
      dropMessageSwipe,
      deleteMessage,
      setMessageImage,
      clearAllImages,
      updateSessionVariables,
      updateWorldState,
      setMessageVisibility,
      pendingDelete,
      undoDelete,
      dismissUndo,
      upsertCharacter,
      setCharacterVoiceProfile,
      deleteCharacter,
      importCharacters,
      importWorldbooks,
      importStory,
      importSessionBundle,
      registerStoryCharacters,
      upsertWorldbook,
      deleteWorldbook,
      registerWorldbookPlaces,
      upsertPersona,
      deletePersona,
      updateApiConfig,
      createApiProfile,
      selectApiProfile,
      renameCurrentApiProfile,
      removeApiProfile,
      setTextRules,
      updateMediaConfig,
      setBalance,
      upsertExtension,
      toggleExtension,
      deleteExtension,
      exportAllData,
      exportSyncBundle,
      prepareSyncPayload,
      importAllData,
      applySyncBundle,
      applySyncDeltaToStore,
      storageError,
      vaultError,
    ]
  );

  // 第一次进来且本地没有旧存档时，等 IndexedDB 读完再渲染，避免先闪一下预设角色
  if (!hydrated && !boot.hadLocal) {
    return (
      <div className="flex h-dvh items-center justify-center bg-surface text-xs text-fg-muted">
        正在读取本地存档…
      </div>
    );
  }

  return <AppStoreContext.Provider value={contextValue}>{children}</AppStoreContext.Provider>;
};
