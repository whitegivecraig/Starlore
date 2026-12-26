/**
 * 持久化引擎：首屏 localStorage → IndexedDB 分片 → 原生保险库 / OPFS 抢救恢复，
 * 外加大体积媒体的沉降与按需回填。
 *
 * 从 `AppStoreProvider.tsx` 抽出来的原因：这一段是纯「读盘 / 写盘 / 错误提示」，
 * 与业务 action 无关，但占了 Provider 近一半体积，且几乎每次改动都碰不到它。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatSession } from '../types/index.ts';
import {
  hasLocalOverflowed,
  loadIdbSnapshot,
  loadLocalSnapshot,
  loadShardedState,
  markLocalOverflowed,
  saveLocalSnapshot,
  saveShardedState,
} from '../utils/persistStore.ts';
import { createSerialBaselineWriter, type SerialBaselineWriter } from '../utils/persistGuards.ts';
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
  gcOpfsMedia,
  getOpfsVaultInfo,
  isOpfsAvailable,
  listOpfsMediaHashes,
  loadOpfsMedia,
  loadOpfsVaultState,
  saveOpfsMedia,
  saveShardedOpfsVault,
} from '../utils/opfsVault.ts';
import {
  collectMediaRefs,
  expandMediaInState,
  sinkMediaInState,
} from '../utils/mediaVault.ts';
import {
  buildInitialSession,
  normalizePersistedState,
  parsePersistedState,
} from './stateNormalizer.ts';
import {
  DEFAULT_API_CONFIG,
  DEFAULT_MEDIA_CONFIG,
  FALLBACK_CHARACTER,
  FALLBACK_PERSONA,
} from '../data/defaults.ts';
import { ensureApiProfiles } from '../utils/apiProfiles.ts';
import { hydratePresetSeeds, needsPresetHydration } from '../utils/presetSeed.ts';
import type { PersistedState } from './useAppStore.ts';

export interface PersistenceBoot {
  state: PersistedState;
  ts: number;
  hadLocal: boolean;
}

export interface StorePersistence {
  storageError: string | null;
  vaultError: string | null;
  hydrated: boolean;
  /** 读当前最新状态：同步导出、增量同步等「非渲染期」路径用 */
  getState: () => PersistedState;
  /** 把最新状态写进 ref：Provider 的同步提交语义靠它保持同 tick 可见 */
  writeState: (next: PersistedState) => void;
}

/** 启动后首次 GC 的延迟：等首屏水合与首轮落盘都忙完再清磁盘 */
const MEDIA_GC_STARTUP_DELAY_MS = 8000;
/** 日常写盘后的防抖窗口：多次连续保存只合并成一次后台扫描 */
const MEDIA_GC_DEBOUNCE_MS = 30_000;
/** 两次 GC 的最小间隔：低频后台任务，绝不每次写盘就扫全盘 */
const MEDIA_GC_MIN_INTERVAL_MS = 60_000;

function defaultState(): PersistedState {
  const firstSession = buildInitialSession(FALLBACK_CHARACTER, FALLBACK_PERSONA);
  return {
    characters: [FALLBACK_CHARACTER],
    worldbooks: [],
    personas: [FALLBACK_PERSONA],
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
export function loadInitialState(): { state: PersistedState; ts: number; hadLocal: boolean } {
  const snapshot = loadLocalSnapshot();
  const parsed = parsePersistedState(snapshot?.json ?? null);
  return {
    state: parsed ?? defaultState(),
    ts: snapshot?.ts ?? 0,
    hadLocal: !!parsed,
  };
}

export function useStorePersistence(
  boot: PersistenceBoot,
  state: PersistedState,
  setState: React.Dispatch<React.SetStateAction<PersistedState>>
): StorePersistence {
  const [storageError, setStorageError] = useState<string | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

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
  /** IndexedDB 分片写入串行 + 仅成功才推进基线（见 persistGuards.createSerialBaselineWriter） */
  const idbWriter = useRef<SerialBaselineWriter<PersistedState> | null>(null);
  const ensureIdbWriter = useCallback(() => {
    idbWriter.current ??= createSerialBaselineWriter<PersistedState>(prevPersistedState, saveShardedState);
    return idbWriter.current;
  }, []);
  /** 已确认落在 OPFS media 分片里的哈希：只有这些引用才能安全剥离 */
  const confirmedMedia = useRef<Set<string>>(new Set());
  /** 水合是否完成（GC 的硬前置条件，用 ref 供回调读取最新值） */
  const hydratedRef = useRef(false);
  /** 正在异步写入 OPFS 的媒体哈希：写盘窗口内视为受保护，避免「已落盘但状态还没换引用」被 GC 误删 */
  const pendingMediaWrites = useRef<Set<string>>(new Set());
  const gcTimer = useRef<number | null>(null);
  const gcInFlight = useRef(false);
  const lastGcAt = useRef(0);

  const writeState = useCallback((next: PersistedState) => { latestState.current = next; }, []);

  const getState = useCallback(() => latestState.current, []);

  /** 按需回填：只读当前这批状态真正用到的媒体分片，不整库加载 */
  const inflateState = useCallback(
    async <T extends Partial<PersistedState>>(partial: T): Promise<T> => {
      const refs = collectMediaRefs(partial);
      if (refs.length === 0) return partial;
      const pool = await loadOpfsMedia(refs);
      return Object.keys(pool).length > 0 ? expandMediaInState(partial, pool) : partial;
    },
    []
  );

  /**
   * 落盘前的媒体沉降：已确认的媒体换成引用，新发现的媒体先写 OPFS，
   * 本轮仍保持内联，下一轮保存时再剥离 —— 绝不写入「有引用没内容」的存档。
   */
  const sinkForPersist = useCallback((snapshot: PersistedState): PersistedState => {
    if (isTauriVaultAvailable() || !isOpfsAvailable()) return snapshot;
    const result = sinkMediaInState(snapshot, {
      canSink: (hash) => confirmedMedia.current.has(hash),
    });
    const newHashes = Object.keys(result.discovered);
    if (newHashes.length > 0) {
      for (const hash of newHashes) pendingMediaWrites.current.add(hash);
      void saveOpfsMedia(result.discovered).then((ok) => {
        for (const hash of newHashes) pendingMediaWrites.current.delete(hash);
        if (!ok) return;
        for (const hash of newHashes) confirmedMedia.current.add(hash);
      });
    }
    return result.state;
  }, []);

  /**
   * 保守 GC：只删「当前态与上一次稳定快照都不引用、也不在写盘窗口」的孤立分片。
   * prevPersistedState 的引用并入保护集，保证删除撤销窗口（6 秒 pendingDelete）内
   * 仍能还原的消息配图不会被清掉。
   */
  const runMediaGc = useCallback(async () => {
    if (gcInFlight.current || !hydratedRef.current) return;
    if (isTauriVaultAvailable() || !isOpfsAvailable()) return;

    gcInFlight.current = true;
    lastGcAt.current = Date.now();
    try {
      const protectedHashes = new Set<string>();
      for (const hash of collectMediaRefs(latestState.current)) protectedHashes.add(hash);
      const prev = prevPersistedState.current;
      if (prev) {
        for (const hash of collectMediaRefs(prev)) protectedHashes.add(hash);
      }

      await gcOpfsMedia(protectedHashes, {
        protectHashes: pendingMediaWrites.current,
      });

      // 索引读回真实存在的哈希，顺带剔除「已被 GC 清掉」的确认记录：
      // 否则后续沉降会把内容剥离成一个已不存在的引用（有引用没内容）。
      const live = new Set(await listOpfsMediaHashes());
      for (const hash of pendingMediaWrites.current) live.add(hash);
      confirmedMedia.current = live;
    } finally {
      gcInFlight.current = false;
    }
  }, []);

  /** 低频 / 防抖调度：写盘成功、删除会话后空闲时触发，而不是每次写盘都扫全盘 */
  const scheduleMediaGc = useCallback(
    (options?: { startup?: boolean }) => {
      if (typeof window === 'undefined') return;
      if (gcTimer.current !== null) window.clearTimeout(gcTimer.current);

      let wait = options?.startup ? MEDIA_GC_STARTUP_DELAY_MS : MEDIA_GC_DEBOUNCE_MS;
      if (lastGcAt.current > 0) {
        wait = Math.max(wait, MEDIA_GC_MIN_INTERVAL_MS - (Date.now() - lastGcAt.current));
      }
      gcTimer.current = window.setTimeout(() => {
        gcTimer.current = null;
        void runMediaGc();
      }, wait);
    },
    [runMediaGc]
  );

  const persist = useCallback(
    (snapshot: PersistedState) => {
      const ts = Date.now();
      storedTs.current = ts;
      const persistState = sinkForPersist(snapshot);

      const shardedPromise = ensureIdbWriter().diff(persistState, ts);

      if (!localOverflowed.current) {
        try {
          const json = JSON.stringify(persistState);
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
              start: () => saveShardedNativeVault(lastVaultState.current, persistState, ts),
            });
          } else {
            const linkedDirectory = await getLinkedBackupDirectoryName();
            if (linkedDirectory) {
              jobs.push({
                kind: 'directory',
                start: () => mirrorShardedToBackupDirectory(
                  lastBackupDirectoryState.current,
                  persistState,
                  ts
                ),
              });
            }
            if (isOpfsAvailable()) {
              jobs.push({
                kind: 'opfs',
                start: () => saveShardedOpfsVault(lastVaultState.current, persistState, ts),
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
            if (kind === 'directory') lastBackupDirectoryState.current = persistState;
            else lastVaultState.current = persistState;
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

      void shardedPromise.then((idbOk) => {
        // 全量分片稳定落盘成功后才有资格做后台 GC；失败则保留旧基准等下轮重试
        if (idbOk) scheduleMediaGc();
        if (localOverflowed.current) {
          setStorageError(
            idbOk
              ? null
              : '本地存储已满，且扩展存储不可用，最近的对话没有保存成功。请到「设置 → 同步与关于 → 整包数据备份」导出后清理旧存档。'
          );
        }
      });
    },
    [ensureIdbWriter, sinkForPersist, scheduleMediaGc]
  );

  /** 从保险库恢复后把状态写回 IndexedDB 时也要先沉降，否则大存档又整包塞回去 */
  const reseedSharded = useCallback(
    (next: PersistedState, ts: number) => {
      void ensureIdbWriter().overwrite(sinkForPersist(next), ts);
    },
    [ensureIdbWriter, sinkForPersist]
  );

  // 启动水合：localStorage 已经用于首屏，这里从 IndexedDB v2 分片（或原生保险库 / 旧版 v1）补齐最新状态
  useEffect(() => {
    let alive = true;
    if (!isTauriVaultAvailable()) {
      void requestBrowserPersistence();
    }
    void (async () => {
      try {
        // 先把首屏 localStorage 里的媒体引用回填，避免头像/配图短暂裂图
        if (!isTauriVaultAvailable() && isOpfsAvailable()) {
          for (const hash of await listOpfsMediaHashes()) confirmedMedia.current.add(hash);
          const inflatedBoot = await inflateState(latestState.current);
          if (alive && inflatedBoot !== latestState.current) {
            latestState.current = inflatedBoot;
            setState(inflatedBoot);
          }
        }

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

            const firstState = normalizePersistedState(
              await inflateState({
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
              })
            );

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
                const inflatedExtra = (await inflateState({ sessions: extra })).sessions ?? extra;
                setState((curr) => {
                  const seen = new Set(curr.sessions.map((s) => s.id));
                  const merged = [...curr.sessions];
                  for (const s of inflatedExtra) {
                    if (!seen.has(s.id)) merged.push(s);
                  }
                  const next = normalizePersistedState({ ...curr, sessions: merged });
                  prevPersistedState.current = next;
                  lastVaultState.current = next;
                  latestState.current = next;
                  reseedSharded(next, meta.ts || Date.now());
                  return next;
                });
              })();
            } else {
              reseedSharded(firstState, meta.ts || Date.now());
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
            reseedSharded(legacyParsed, legacyVault.ts);
            return;
          }
        }

        if (sharded && sharded.ts > 0) {
          // 纯浏览器端：若 OPFS 镜像比 IndexedDB 更新，优先从 OPFS 恢复
          if (!isTauriVaultAvailable()) {
            const opfsInfo = await getOpfsVaultInfo();
            if (
              opfsInfo.exists &&
              opfsInfo.ts !== null &&
              opfsInfo.ts > Math.max(sharded.ts, storedTs.current)
            ) {
              const opfs = await loadOpfsVaultState();
              if (opfs && opfs.ts > sharded.ts) {
                const normalized = normalizePersistedState(await inflateState(opfs.state));
                if (alive) {
                  storedTs.current = opfs.ts;
                  prevPersistedState.current = normalized;
                  latestState.current = normalized;
                  lastVaultState.current = normalized;
                  setState(normalized);
                }
                reseedSharded(normalized, opfs.ts);
                return;
              }
            }
          }
          if (alive && (sharded.ts >= storedTs.current || !boot.hadLocal)) {
            const normalized = normalizePersistedState(await inflateState(sharded.state));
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
            const normalized = normalizePersistedState(await inflateState(opfs.state));
            if (alive && (opfs.ts >= storedTs.current || !boot.hadLocal)) {
              storedTs.current = opfs.ts;
              prevPersistedState.current = normalized;
              latestState.current = normalized;
              lastVaultState.current = normalized;
              setState(normalized);
            }
            reseedSharded(normalized, opfs.ts);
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
            reseedSharded(parsed, idb.ts);
            return;
          }
        }

        if (boot.hadLocal) {
          prevPersistedState.current = latestState.current;
          reseedSharded(latestState.current, storedTs.current || Date.now());
        }
      } finally {
        if (alive) {
          persistEnabled.current = true;
          hydratedRef.current = true;
          setHydrated(true);
          // 启动后延迟跑一次：清掉历史遗留的孤立分片，不与首屏读盘抢带宽
          scheduleMediaGc({ startup: true });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [boot.hadLocal, inflateState, reseedSharded, scheduleMediaGc, setState]);

  // 卸载时撤掉未触发的 GC 定时器，避免组件已销毁还在后台扫盘
  useEffect(() => {
    return () => {
      if (gcTimer.current !== null) {
        window.clearTimeout(gcTimer.current);
        gcTimer.current = null;
      }
    };
  }, []);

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

  useEffect(() => {
    if (!hydrated || !needsPresetHydration(latestState.current)) return;
    let alive = true;
    void hydratePresetSeeds(latestState.current).then((next) => { if (alive && next) { latestState.current = next; setState(next); } });
    return () => { alive = false; };
  }, [hydrated, setState]);

  return { storageError, vaultError, hydrated, getState, writeState };
}
