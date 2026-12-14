import { useEffect, useRef, useState } from 'react';
import { useAppActions, useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import { releaseAutoTask, setSummaryDue, tryAcquireAutoTask } from '../utils/autoTaskLock.ts';
import { pendingSummaryStats, summarizeSession } from '../utils/sessionMemory.ts';

interface AutoSummaryOptions {
  isStreaming: boolean;
  paused: boolean;
  demoMode: boolean;
  input: string;
}

/** 达到阈值后再安静这么久才总结，避免和刚结束的生成抢模型 */
const QUIET_MS = 5000;
/** 自动总结失败后同一存档冷却 60 秒，避免每 5 秒轮询重复轰炸模型 */
const FAILURE_COOLDOWN_MS = 60_000;

/**
 * 长剧情自动总结：
 * 距上次总结攒够 N 条新消息、且用户没在打字/生成/设置里时，
 * 让模型把旧摘要与新剧情合并成一份长期记忆，防止人设漂移和早期剧情丢失。
 */
export function useAutoSummary({ isStreaming, paused, demoMode, input }: AutoSummaryOptions) {
  const config = useAppConfig();
  const entities = useAppEntities();
  const sessions = useAppSessions();
  const actions = useAppActions();
  const [noticeState, setNoticeState] = useState<{ sessionId: string; text: string } | null>(null);
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  const summaryNotice = noticeState?.sessionId === sessions.activeSession.id ? noticeState.text : null;

  const enabled =
    config.apiConfig.autoSummary === true &&
    !demoMode &&
    (!!config.apiConfig.model.trim() || !!config.apiConfig.apiKey.trim());
  const threshold = Math.min(120, Math.max(8, config.apiConfig.autoSummaryMessages ?? 30));

  // 定时器只读这份快照：配置 / 实体 / 存档切片各自稳定，不再整棵状态树联动
  const latest = useRef({
    apiConfig: config.apiConfig,
    summaries: entities.summaries,
    characters: entities.characters,
    activeSession: sessions.activeSession,
    addSummary: actions.addSummary,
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
    // 换存档时放弃在途总结：绝不把 A 存档的剧情写进 B 存档的记忆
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
      const stats = pendingSummaryStats(session, s.summaries);
      // 导入长剧情或从深层历史派生分支且尚无摘要时，提前到 12 条即生成初始前情提要
      const effectiveThreshold = !stats.latest ? Math.min(threshold, 12) : threshold;
      // 到期就通知角色卡优化让路（失败冷却期内不占优先级，免得两边都不跑）
      const failed = failure.current;
      const cooling =
        !!failed && failed.sessionId === session.id && Date.now() - failed.at < FAILURE_COOLDOWN_MS;
      setSummaryDue(stats.count >= effectiveThreshold && !cooling);
      const quietMs = activityAt.current ? Date.now() - activityAt.current : 0;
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
        const draft = await summarizeSession({
          apiConfig: s.apiConfig,
          session,
          character: main,
          cast,
          previousSummary: stats.latest,
          messages: stats.messages,
          fromIndex: stats.firstIndex,
          signal: controller.signal,
        });
        if (controller.signal.aborted || latest.current.activeSession.id !== session.id) return;
        s.addSummary({
          sessionId: session.id,
          fromIndex: draft.fromIndex,
          toIndex: draft.toIndex,
          messageCount: draft.toIndex,
          content: draft.content,
          source: 'auto',
          // 用户关掉了共享就一直是关的：新摘要继承旧摘要的可见性，不能擅自重新打开
          shareable: stats.latest ? stats.latest.shareable : true,
        });
        failure.current = null;
        // 增量水位：这一轮只覆盖了预算内的部分，剩下的下一轮接着推进
        const remaining = session.messages
          .slice(draft.toIndex)
          .filter((m) => m.content.trim()).length;
        const progress =
          `已自动总结 ${draft.covered} 条新剧情` +
          (remaining > 0 ? `，还有 ${remaining} 条待总结` : '') +
          (draft.truncated ? '（模型长度上限内已尽量精简，可在设置里手动补全）' : '，长期记忆已更新');
        setNoticeState({ sessionId: session.id, text: progress });
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          failure.current = { sessionId: session.id, at: Date.now() };
          // 失败要看得见：之前静默重试，用户两天没摘要都不知道
          const reason = err instanceof Error ? err.message.slice(0, 80) : '未知错误';
          setNoticeState({
            sessionId: session.id,
            text: `自动总结失败（${reason}），1 分钟后重试；可在「设置 → 记忆」手动总结`,
          });
        }
      } finally {
        busy.current = false;
        releaseAutoTask('session-summary');
        setSummarizingId(null);
        controllerRef.current = null;
      }
    };
    const timer = window.setInterval(() => void check(), 5000);
    return () => {
      window.clearInterval(timer);
      setSummaryDue(false);
    };
  }, [enabled, threshold]);

  return {
    summaryNotice,
    dismissSummaryNotice: () => setNoticeState(null),
    summarizingId,
  };
}
