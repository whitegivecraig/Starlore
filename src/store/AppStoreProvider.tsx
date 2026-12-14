import React, { useCallback, useMemo, useRef, useState } from 'react';
import type { Character, ChatSession } from '../types/index.ts';
import { loadInitialState, useStorePersistence } from './useStorePersistence.ts';
import {
  createConfigActions,
  createEntityActions,
  createSessionActions,
  createSyncActions,
} from './domains/actionBundles.ts';
import { restorePendingDeleteInState } from './domains/sessionActions.ts';
import {
  AppActionsContext,
  AppConfigContext,
  AppEntitiesContext,
  AppSessionMetaContext,
  AppSessionsContext,
  AppStoreContext,
  assembleAppStoreValue,
  buildActionsSlice,
  buildConfigSlice,
  buildEntitiesSlice,
  buildSessionMetaSlice,
  buildSessionsSlice,
  type AppActionsSlice,
  type AppConfigSlice,
  type AppEntitiesSlice,
  type AppSessionMetaSlice,
  type AppSessionsSlice,
  type AppStoreContextValue,
  type PendingDelete,
  type PersistedState,
} from './useAppStore.ts';

/**
 * 应用状态装配层：只负责
 * 1. 接住持久化引擎（见 `useStorePersistence.ts`）；
 * 2. 把「同一个 tick 内多次调用要读到最新状态」的提交语义收敛成 `commitState` / `applyDomain`；
 * 3. 把各业务域的 action 摊进 Context。
 *
 * 具体业务实现见 `domains/`，删除撤销等跨域状态留在这里。
 */
export const AppStoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [boot] = useState(loadInitialState);
  const [state, setState] = useState<PersistedState>(boot.state);
  const { storageError, vaultError, hydrated, getState, writeState } = useStorePersistence(
    boot,
    state,
    setState
  );
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const undoTimer = useRef<number | null>(null);

  /**
   * 同步更新最新状态与 React state：
   * 避免同 tick 内连续调用多个 action 时读到旧闭包状态。
   */
  const commitState = useCallback(
    (updater: (prev: PersistedState) => PersistedState) => {
      const prev = getState();
      const next = updater(prev);
      if (next !== prev) {
        writeState(next);
        setState(next);
      }
    },
    [getState, writeState]
  );

  const applyDomain = useCallback(
    <R,>(fn: (prev: PersistedState) => { state: PersistedState; result: R }): R => {
      const prev = getState();
      const { state: next, result } = fn(prev);
      if (next !== prev) {
        writeState(next);
        setState(next);
      }
      return result;
    },
    [getState, writeState]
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

  const onPendingDelete = useCallback(
    (pending: PendingDelete) => {
      setPendingDelete(pending);
      scheduleUndoExpiry();
    },
    [scheduleUndoExpiry]
  );

  const actionCtx = useMemo(
    () => ({ commitState, applyDomain, onPendingDelete }),
    [commitState, applyDomain, onPendingDelete]
  );
  // 三个 action 组只拿稳定回调，真正的状态读写在事件处理里发生；
  // 编译器把「含 ref 闭包的对象传参」判为渲染期读 ref，这里显式豁免。
  /* oxlint-disable react/refs */
  const sessionActions = useMemo(() => createSessionActions(actionCtx), [actionCtx]);
  const entityActions = useMemo(() => createEntityActions(actionCtx), [actionCtx]);
  const configActions = useMemo(() => createConfigActions(actionCtx), [actionCtx]);
  /* oxlint-enable react/refs */
  const syncActions = useMemo(
    () => createSyncActions(commitState, getState),
    [commitState, getState]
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

  /**
   * 细粒度切片：`build*Slice` 逐字段 Object.is 比较候选对象，未变则原样复用上一版引用。
   * 因此流式吐字（只改 sessions / activeSession.messages）时：
   * - ConfigContext / ActionsContext 的 value 引用绝不变化；
   * - EntitiesContext 在角色/世界书/面具/摘要与 activeSession 的
   *   characterId / personaId / worldbookId / castIds 都没变时也不变化；
   * - SessionMetaContext 只留会话元信息：正文刷帧顶新 updatedAt 时复用旧 meta。
   * 这里把上一版切片存在 ref 里，编译器会把它判成渲染期读写 ref，显式豁免。
   */
  /* oxlint-disable react/refs */
  const configSliceRef = useRef<AppConfigSlice | null>(null);
  const actionsSliceRef = useRef<AppActionsSlice | null>(null);
  const entitiesSliceRef = useRef<AppEntitiesSlice | null>(null);
  const sessionsSliceRef = useRef<AppSessionsSlice | null>(null);
  const sessionMetaSliceRef = useRef<AppSessionMetaSlice | null>(null);
  const prevSessionsRef = useRef<ChatSession[] | null>(null);

  const configValue = buildConfigSlice(
    configSliceRef.current,
    state,
    storageError ?? vaultError
  );
  configSliceRef.current = configValue;

  const actionsValue = buildActionsSlice(actionsSliceRef.current, {
    session: sessionActions,
    entity: entityActions,
    config: configActions,
    sync: syncActions,
    undoDelete,
    dismissUndo,
  });
  actionsSliceRef.current = actionsValue;

  const entitiesValue = buildEntitiesSlice(entitiesSliceRef.current, {
    characters: state.characters,
    worldbooks: state.worldbooks,
    personas: state.personas,
    summaries: state.summaries,
    activeCharacter,
    activePersona,
    activeWorldbook,
    activeSessionCast,
  });
  entitiesSliceRef.current = entitiesValue;

  const sessionsValue = buildSessionsSlice(sessionsSliceRef.current, {
    sessions: state.sessions,
    activeSessionId: state.activeSessionId,
    activeSession,
    pendingDelete,
  });
  sessionsSliceRef.current = sessionsValue;

  const sessionMetaValue = buildSessionMetaSlice(
    sessionMetaSliceRef.current,
    { state, pendingDelete, prevSessions: prevSessionsRef.current }
  );
  sessionMetaSliceRef.current = sessionMetaValue;
  prevSessionsRef.current = state.sessions;
  /* oxlint-enable react/refs */

  // 完整 Context：字段集合与拆分前完全一致，保证 useAppStore() 100% 向后兼容
  const contextValue = useMemo<AppStoreContextValue>(
    () =>
      assembleAppStoreValue({
        state,
        activeSession,
        activeCharacter,
        activePersona,
        activeWorldbook,
        activeSessionCast,
        pendingDelete,
        actions: actionsValue,
        storageError: storageError ?? vaultError,
      }),
    [
      state,
      activeSession,
      activeCharacter,
      activePersona,
      activeWorldbook,
      activeSessionCast,
      pendingDelete,
      actionsValue,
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

  return (
    <AppActionsContext.Provider value={actionsValue}>
      <AppConfigContext.Provider value={configValue}>
        <AppEntitiesContext.Provider value={entitiesValue}>
          <AppSessionsContext.Provider value={sessionsValue}>
            <AppSessionMetaContext.Provider value={sessionMetaValue}>
              <AppStoreContext.Provider value={contextValue}>{children}</AppStoreContext.Provider>
            </AppSessionMetaContext.Provider>
          </AppSessionsContext.Provider>
        </AppEntitiesContext.Provider>
      </AppConfigContext.Provider>
    </AppActionsContext.Provider>
  );
};
