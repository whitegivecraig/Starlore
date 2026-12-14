/**
 * 多端自动同步 Hook & 后台调度
 *
 * - 状态变化防抖（4s）自动推送到自己的 `#d/<deviceId>` 槽位；
 * - 启动时、切回前台时、以及每 12s 自动拉取同组对端设备槽位并走智能合并；
 * - 合并远程变更后设置 suppressPush 哨兵，防止两台设备互相乒乓回写。
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  useAppActions,
  useAppConfig,
  useAppEntities,
  useAppSessions,
  type PersistedState,
} from '../store/useAppStore.ts';
import {
  clearAutoSyncPair,
  computeStateSignature,
  createPairInvitation,
  createPairRecord,
  loadAutoSyncPair,
  parsePairInvitation,
  pullPeerSyncSlots,
  pushDeviceSyncSlot,
  saveAutoSyncPair,
  subscribeAutoSyncPair,
  type AutoSyncPairRecord,
} from '../utils/autoSyncChannel.ts';
import { createRoomTransport } from '../utils/roomTransport.ts';
import { getRelayCandidates, pingRelay } from '../utils/syncClient.ts';
import { extractPairInviteFromUrl } from '../utils/syncUrl.ts';

export interface AutoSyncRuntimeState {
  syncing: boolean;
  peerCount: number;
  error: string | null;
  lastNotice: string | null;
}

const runtimeListeners = new Set<() => void>();
let syncNowCallback: (() => Promise<void>) | null = null;
let runtimeState: AutoSyncRuntimeState = {
  syncing: false,
  peerCount: 0,
  error: null,
  lastNotice: null,
};

function patchRuntime(patch: Partial<AutoSyncRuntimeState>): void {
  runtimeState = { ...runtimeState, ...patch };
  for (const fn of runtimeListeners) fn();
}

function subscribeRuntime(fn: () => void): () => void {
  runtimeListeners.add(fn);
  return () => {
    runtimeListeners.delete(fn);
  };
}

function getRuntimeSnapshot(): AutoSyncRuntimeState {
  return runtimeState;
}

export function useAutoSyncPair(): AutoSyncPairRecord | null {
  return useSyncExternalStore(subscribeAutoSyncPair, loadAutoSyncPair, loadAutoSyncPair);
}

export function useAutoSyncRuntime(): AutoSyncRuntimeState {
  return useSyncExternalStore(subscribeRuntime, getRuntimeSnapshot, getRuntimeSnapshot);
}

async function resolvePairRelay(pair: AutoSyncPairRecord, explicitConfigUrl?: string): Promise<string> {
  const candidates = [
    pair.relayUrl?.trim(),
    explicitConfigUrl?.trim(),
    ...getRelayCandidates(),
  ]
    .filter((u): u is string => Boolean(u))
    .map((u) => u.replace(/\/+$/, ''));
  const unique = Array.from(new Set(candidates));
  if (unique.length === 0) {
    throw new Error('缺少同步中转地址，请先在设置或配对链接里配置。');
  }
  let lastDetail = '';
  for (const url of unique) {
    const probe = await pingRelay(url);
    if (probe.ok) return url;
    lastDetail = probe.detail;
  }
  throw new Error(`同步中转不可达（${lastDetail}）`);
}

export function useAutoSyncRunner(): void {
  const pair = useAutoSyncPair();
  // 按需订阅四个细粒度切片，避免整棵 App 的无关更新触发这里重渲染；
  // runCycle 只依赖稳定 actions，effect 不会因流式吐字反复重挂。
  const { characters, worldbooks, personas, summaries } = useAppEntities();
  const { sessions, activeSessionId } = useAppSessions();
  const { apiConfig, mediaConfig, balance, textRules, actionBarPrefs, extensions, seededPresetIds } =
    useAppConfig();
  const { applySyncBundle } = useAppActions();

  const currentState = useMemo<PersistedState>(
    () => ({
      characters,
      worldbooks,
      personas,
      sessions,
      summaries,
      activeSessionId,
      apiConfig,
      mediaConfig,
      balance,
      textRules,
      actionBarPrefs,
      extensions,
      seededPresetIds,
    }),
    [
      characters,
      worldbooks,
      personas,
      sessions,
      summaries,
      activeSessionId,
      apiConfig,
      mediaConfig,
      balance,
      textRules,
      actionBarPrefs,
      extensions,
      seededPresetIds,
    ]
  );

  const stateRef = useRef<PersistedState>(currentState);
  useEffect(() => {
    stateRef.current = currentState;
  }, [currentState]);

  const suppressPushSigRef = useRef<string | null>(null);
  const busyRef = useRef(false);

  const runCycle = useCallback(
    async (opts?: { forcePush?: boolean }) => {
      const currentPair = loadAutoSyncPair();
      if (!currentPair || !currentPair.enabled || busyRef.current) return;
      busyRef.current = true;
      patchRuntime({ syncing: true, error: null });
      try {
        const relay = await resolvePairRelay(currentPair, stateRef.current.apiConfig.syncRelayUrl);
        const transport = createRoomTransport({ baseUrl: relay });

        // 1. 先拉取对端更新并合并
        const { updates, peerDevices } = await pullPeerSyncSlots({
          pair: currentPair,
          transport,
        });
        let updatedPair: AutoSyncPairRecord = {
          ...currentPair,
          lastPullAt: Date.now(),
        };
        const stillSamePair = () => {
          const latest = loadAutoSyncPair();
          return (
            !!latest &&
            latest.enabled &&
            latest.pairId === currentPair.pairId &&
            latest.deviceId === currentPair.deviceId
          );
        };
        if (!stillSamePair()) return;
        if (updates.length > 0) {
          const watermarks = { ...updatedPair.peerWatermarks };
          for (const item of updates) {
            if (!stillSamePair()) return;
            await applySyncBundle(item.bundle, { mode: 'merge', keepLocalConfig: true });
            watermarks[item.peerDeviceId] = Math.max(
              watermarks[item.peerDeviceId] ?? 0,
              item.updatedAt
            );
          }
          updatedPair = { ...updatedPair, peerWatermarks: watermarks };
          // 刚合入远端状态后，标记当前签名，避免立刻乒乓回写
          suppressPushSigRef.current = computeStateSignature(stateRef.current);
          patchRuntime({
            lastNotice: `已自动同步来自「${updates[updates.length - 1].peerDeviceName}」的最新进度`,
          });
        }

        // 2. 若本机有新变更（或首次推送 / 手动立即同步），写回自己的槽位
        const sig = computeStateSignature(stateRef.current);
        const shouldPush =
          opts?.forcePush ||
          (sig !== updatedPair.lastPushedSig && sig !== suppressPushSigRef.current);
        if (shouldPush) {
          if (!stillSamePair()) return;
          const pushed = await pushDeviceSyncSlot({
            pair: updatedPair,
            state: stateRef.current,
            transport,
          });
          updatedPair = {
            ...updatedPair,
            lastPushAt: pushed.pushedAt,
            lastPushedSig: pushed.signature,
          };
          suppressPushSigRef.current = null;
          if (pushed.downgradedNoImages) {
            patchRuntime({ lastNotice: '配图体积过大，已自动降级为纯文字同步' });
          }
        }

        if (!stillSamePair()) return;
        saveAutoSyncPair(updatedPair);
        patchRuntime({ peerCount: peerDevices.length, error: null });
      } catch (e) {
        patchRuntime({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        busyRef.current = false;
        patchRuntime({ syncing: false });
      }
    },
    [applySyncBundle]
  );

  // 状态变更防抖自动推送
  const sig = computeStateSignature(currentState);
  useEffect(() => {
    if (!pair?.enabled) return;
    if (sig === pair.lastPushedSig || sig === suppressPushSigRef.current) return;
    const timer = window.setTimeout(() => {
      void runCycle();
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [pair?.enabled, pair?.lastPushedSig, sig, runCycle]);

  // 定时轮询 + 切回前台立即同步
  useEffect(() => {
    if (!pair?.enabled) return;
    const bootTimer = window.setTimeout(() => {
      void runCycle();
    }, 1500);
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void runCycle();
    }, 12000);
    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void runCycle();
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    syncNowCallback = () => runCycle({ forcePush: true });
    return () => {
      syncNowCallback = null;
      window.clearTimeout(bootTimer);
      window.clearInterval(interval);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pair?.enabled, pair?.pairId, runCycle]);
}

export function useAutoSyncActions() {
  const { apiConfig } = useAppConfig();

  const startPairHost = useCallback(
    (includeImages = true) => {
      const inv = createPairInvitation();
      const record = createPairRecord({
        pairId: inv.pairId,
        keyStr: inv.keyStr,
        relayUrl: apiConfig.syncRelayUrl?.trim() || undefined,
        includeImages,
      });
      saveAutoSyncPair(record);
      patchRuntime({ error: null, lastNotice: '已创建设备配对组，另一台设备绑定后即可自动同步。' });
      return { code: inv.code, record };
    },
    [apiConfig.syncRelayUrl]
  );

  const joinPair = useCallback(
    (rawInput: string, includeImages = true): AutoSyncPairRecord => {
      const extracted = extractPairInviteFromUrl(rawInput);
      const code = extracted ? extracted.code : rawInput.trim();
      const parsed = parsePairInvitation(code);
      if (!parsed) {
        throw new Error('配对码格式不对，应为 SLP-<组ID>.<密钥> 或完整配对链接');
      }
      const record = createPairRecord({
        pairId: parsed.pairId,
        keyStr: parsed.keyStr,
        relayUrl: extracted?.relayUrl || apiConfig.syncRelayUrl?.trim() || undefined,
        includeImages,
      });
      saveAutoSyncPair(record);
      patchRuntime({ error: null, lastNotice: '已绑定到配对组，正在后台自动同步…' });
      return record;
    },
    [apiConfig.syncRelayUrl]
  );

  const setEnabled = useCallback((enabled: boolean) => {
    const cur = loadAutoSyncPair();
    if (!cur) return;
    saveAutoSyncPair({ ...cur, enabled });
  }, []);

  const unpair = useCallback(() => {
    clearAutoSyncPair();
    patchRuntime({ peerCount: 0, error: null, lastNotice: null });
  }, []);

  const syncNow = useCallback(async () => {
    if (syncNowCallback) await syncNowCallback();
  }, []);

  return { startPairHost, joinPair, setEnabled, unpair, syncNow };
}
