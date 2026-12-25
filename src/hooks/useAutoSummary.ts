import { useEffect, useRef, useState } from 'react';
import { useAppActions, useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import { releaseAutoTask, setSummaryDue, tryAcquireAutoTask } from '../utils/autoTaskLock.ts';
import { pendingSummaryStats } from '../utils/sessionMemory.ts';
import { createBrowserVisibilityInterval } from '../utils/visibilityInterval.ts';
import type { ApiConfig } from '../types/index.ts';

interface AutoSummaryOptions {
  isStreaming: boolean;
  paused: boolean;
  demoMode: boolean;
  input: string;
}

/** 达到阈值后再安静这么久才封存，避免和刚结束的生成抢模型 */
const QUIET_MS = 5000;
/** 自动封存失败后同一存档冷却 60 秒，避免每 5 秒轮询重复轰炸模型 */
const FAILURE_COOLDOWN_MS = 60_000;
/** 零费事实捕捉：至少累计这么多条新消息才扫一次 */
const GUARD_MIN_NEW_MESSAGES = 4;
/** 零费事实捕捉：空闲 3 秒即静默补抓，不打扰输入与生成 */
const GUARD_QUIET_MS = 3000;

export type MemoryTrack = 'engine' | 'guard' | 'off';

/** 双轨判定：engine=完整幕志引擎（需用户开 autoSummary）；guard=零费事实兜底；off=全关（默认） */
export function resolveMemoryTrack(apiConfig: ApiConfig, demoMode: boolean): MemoryTrack {
  if (demoMode) return 'off';
  if (apiConfig.autoSummary === true) {
    return (apiConfig.model || '').trim() || (apiConfig.apiKey || '').trim() ? 'engine' : 'off';
  }
  return apiConfig.autoFactGuard === true ? 'guard' : 'off';
}

/** 封存阈值：必须早于滑窗滚出（contextWindow - 4）以消灭记忆真空带；缺省 16 */
export function resolveSummaryThreshold(
  apiConfig: Pick<ApiConfig, 'autoSummaryMessages' | 'contextWindow'>
): number {
  return Math.min(
    apiConfig.autoSummaryMessages ?? 16,
    Math.max(8, (apiConfig.contextWindow || 20) - 4)
  );
}

/**
 * 长剧情自动记忆（v0.6 双轨）：
 * - 轨道 1（autoSummary === true）：攒够阈值就在滑窗滚出前封存一幕不可变幕志，
 *   同时把本幕事实并入会话事实账本；
 * - 轨道 2（仅 autoFactGuard === true）：零 LLM、零网络的规则事实兜底；
 * - 两者都关闭（默认）：完全不运行，零后台开销。
 */
export function useAutoSummary({ isStreaming, paused, demoMode, input }: AutoSummaryOptions) {
  const config = useAppConfig();
  const entities = useAppEntities();
  const sessions = useAppSessions();
  const actions = useAppActions();
  const [noticeState, setNoticeState] = useState<{ sessionId: string; text: string } | null>(null);
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const summaryNotice = noticeState?.sessionId === sessions.activeSession.id ? noticeState.text : null;

  // 双轨开关：完全由用户配置决定；默认 off 时完全不运行、零后台开销
  const track = resolveMemoryTrack(config.apiConfig, demoMode);
  const engineEnabled = track === 'engine';
  const enabled = track !== 'off';
  const threshold = resolveSummaryThreshold(config.apiConfig);

  // 定时器只读这份快照：配置 / 实体 / 存档切片各自稳定，不再整棵状态树联动
  const latest = useRef({
    apiConfig: config.apiConfig,
    summaries: entities.summaries,
    characters: entities.characters,
    activeSession: sessions.activeSession,
    addSummary: actions.addSummary,
    updateSessionFacts: actions.updateSessionFacts,
    isStreaming,
    paused,
    demoMode,
    input,
  });
  useEffect(() => {
    latest.current = {
      apiConfig: config.apiConfig,
      summaries: entities.summaries,
      characters: entities.characters,
      activeSession: sessions.activeSession,
      addSummary: actions.addSummary,
      updateSessionFacts: actions.updateSessionFacts,
      isStreaming,
      paused,
      demoMode,
      input,
    };
  });

  const activityAt = useRef(0);
  useEffect(() => {
    activityAt.current = Date.now();
  }, [
    sessions.activeSession.id,
    sessions.activeSession.messages.length,
    isStreaming,
    paused,
    input,
  ]);

  const busy = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const failure = useRef<{ sessionId: string; at: number } | null>(null);

  useEffect(() => {
    return () => controllerRef.current?.abort();
  }, []);
  useEffect(() => {
    // 换存档时放弃在途封存：绝不把 A 存档的剧情写进 B 存档的记忆
    controllerRef.current?.abort();
    failure.current = null;
  }, [sessions.activeSession.id]);
  useEffect(() => {
    if (!noticeState) return;
    const timer = window.setTimeout(() => setNoticeState(null), 8000);
    return () => window.clearTimeout(timer);
  }, [noticeState]);

  useEffect(() => {
    if (!enabled) return;
    const check = async () => {
      const s = latest.current;
      if (
        busy.current ||
        s.isStreaming ||
        s.paused ||
        s.input.trim() ||
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      const session = s.activeSession;
      const quietMs = activityAt.current ? Date.now() - activityAt.current : 0;

      if (!engineEnabled) {
        // 轨道 2：零费事实捕捉——不调模型、不占网络，只确定性扫描超出游标的新消息（绝不推幕志水位）
        const cursor = Number.isFinite(session.factScanCursor) ? Number(session.factScanCursor) : 0;
        if (session.messages.length - cursor < GUARD_MIN_NEW_MESSAGES || quietMs < GUARD_QUIET_MS) return;
        // 按需加载幕志模块，避免把封存引擎塞进首屏主包
        const { captureGuardFactsOnly } = await import('../utils/memory/episodeSeal.ts');
        const captured = captureGuardFactsOnly(session, cursor);
        if (captured.addedCount > 0) {
          s.updateSessionFacts(session.id, () => captured.facts, undefined, captured.nextWatermark);
        }
        return;
      }

      const stats = pendingSummaryStats(session, s.summaries);
      // 导入长剧情或从深层历史派生分支且尚无摘要时，提前到 12 条即封存首幕
      const effectiveThreshold = !stats.latest ? Math.min(threshold, 12) : threshold;
      // 到期就通知角色卡优化让路（失败冷却期内不占优先级，免得两边都不跑）
      const failed = failure.current;
      const cooling =
        !!failed && failed.sessionId === session.id && Date.now() - failed.at < FAILURE_COOLDOWN_MS;
      setSummaryDue(stats.count >= effectiveThreshold && !cooling);
      if (quietMs < QUIET_MS) return;
      if (cooling) return;
      if (stats.count < effectiveThreshold) return;
      if (!tryAcquireAutoTask('session-summary')) return;

      const main = s.characters.find((c) => c.id === session.characterId);
      const cast = (session.castIds ?? [])
        .map((id) => s.characters.find((c) => c.id === id))
        .filter((c): c is NonNullable<typeof c> => !!c && c.id !== main?.id);
      busy.current = true;
      setSummarizingId(session.id);
      const controller = new AbortController();
      controllerRef.current = controller;
      try {
        // 按需加载封存引擎（含实体扫描）：仅真正到阈值封存时才拉取，首屏主包零增量
        const { pendingEpisodeRange, sealEpisode } = await import('../utils/memory/episodeSeal.ts');
        const range = pendingEpisodeRange(session, s.summaries);
        const sealed = await sealEpisode({
          apiConfig: s.apiConfig,
          session,
          character: main,
          cast,
          messages: range.messages,
          fromIndex: range.fromIndex,
          existingFacts: session.memoryFacts ?? [],
          signal: controller.signal,
        });
        if (controller.signal.aborted || latest.current.activeSession.id !== session.id) return;
        const ep = sealed.episode;
        if (!ep.content.trim()) throw new Error('这段剧情没有可封存的对话内容');
        const episodeNo =
          s.summaries.filter((x) => x.sessionId === session.id && x.kind === 'episode').length + 1;
        s.addSummary({
          sessionId: session.id,
          fromIndex: ep.fromIndex,
          toIndex: ep.toIndex,
          messageCount: ep.toIndex,
          content: ep.content,
          source: 'auto',
          kind: 'episode',
          keywords: ep.keywords,
          ...(ep.visibleToCharacterIds ? { visibleToCharacterIds: ep.visibleToCharacterIds } : {}),
          // 用户关掉了共享就一直是关的：新摘要继承旧摘要的可见性，不能擅自重新打开
          shareable: stats.latest ? stats.latest.shareable : true,
        });
        s.updateSessionFacts(session.id, () => sealed.facts, ep.toIndex);
        failure.current = null;
        setNoticeState({
          sessionId: session.id,
          text: `已封存第 ${episodeNo} 幕（覆盖 ${ep.covered} 条），记录 ${sealed.facts.length} 条事实（含 ${sealed.guardCapturedCount} 条规则兜底）`,
        });
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          failure.current = { sessionId: session.id, at: Date.now() };
          // 失败要看得见：之前静默重试，用户两天没摘要都不知道
          const reason = err instanceof Error ? err.message.slice(0, 80) : '未知错误';
          setNoticeState({
            sessionId: session.id,
            text: `自动封存失败（${reason}），1 分钟后重试；可在「设置 → 剧本与世界 → 剧情记忆」手动总结`,
          });
        }
      } finally {
        busy.current = false;
        releaseAutoTask('session-summary');
        setSummarizingId(null);
        controllerRef.current = null;
      }
    };
    // 后台 / 锁屏时不空转：切回前台立即补查一次再恢复 5 秒节奏
    const timer = createBrowserVisibilityInterval(() => void check(), 5000);
    timer.start();
    return () => {
      timer.stop();
      setSummaryDue(false);
    };
  }, [enabled, engineEnabled, threshold]);

  return {
    summaryNotice,
    dismissSummaryNotice: () => setNoticeState(null),
    summarizingId,
  };
}
