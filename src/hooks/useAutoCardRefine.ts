import { useEffect, useRef, useState } from 'react';
import { useAppActions, useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import type { CardRefineMeta, Character } from '../types/index.ts';
import {
  cardBaseline,
  manualBaseOf,
  isRelevantToCharacter,
  pendingMetaStats,
  pendingRefineStats,
} from '../utils/cardRefineState.ts';
import { refinePersonaNotes } from '../utils/personaAi.ts';
import { generateCharacterCard } from '../utils/npcCast.ts';
import { isSummaryDue, releaseAutoTask, tryAcquireAutoTask } from '../utils/autoTaskLock.ts';
import { createBrowserVisibilityInterval } from '../utils/visibilityInterval.ts';

interface AutoCardRefineOptions {
  /** 聊天回复正在流式输出时不打扰模型 */
  isStreaming: boolean;
  /** 设置/抽屉/弹窗打开、消息正在编辑时暂停 */
  paused: boolean;
  /** 演示模式没有真实模型，不做无意义的请求 */
  demoMode: boolean;
  /** 用户正在输入框里打字也算「有活动」，闲时优化往后推 */
  input: string;
}

/** 剧情字数达到这个量就算「较久剧情」，不必等空闲计时 */
const STORY_CHAR_TRIGGER = 6000;
/** 达到长剧情阈值后，也等这一小段安静期，避免和刚结束的生成抢模型 */
const STORY_QUIET_MS = 4000;
/** 失败后同一角色冷却一会儿，不要每 5 秒重试一次 */
const FAILURE_COOLDOWN_MS = 60_000;

/**
 * 角色卡的自动优化：
 *
 * 1. 空闲触发：一段时间没有任何操作，且上次优化之后确实发生了新对话；
 * 2. 剧情触发：新对话累计到一定条数/字数，为了角色连贯性主动微调。
 *
 * 优化只改性格细节、口吻、当前场景、外观；姓名/头像/开场白等结构性字段不动。
 */
export function useAutoCardRefine({
  isStreaming,
  paused,
  demoMode,
  input,
}: AutoCardRefineOptions) {
  const config = useAppConfig();
  const entities = useAppEntities();
  const sessions = useAppSessions();
  const actions = useAppActions();
  /** 提示带上存档 id：换存档后自动「看不见」，不需要在 effect 里同步 setState */
  const [noticeState, setNoticeState] = useState<{ sessionId: string; text: string } | null>(null);
  const [refiningId, setRefiningId] = useState<string | null>(null);
  const cardNotice = noticeState?.sessionId === sessions.activeSession.id ? noticeState.text : null;

  const autoEnabled =
    config.apiConfig.autoRefineCards === true &&
    !demoMode &&
    (!!config.apiConfig.model.trim() || !!config.apiConfig.apiKey.trim());
  const idleMs = Math.max(1, config.apiConfig.autoRefineIdleMinutes ?? 2) * 60_000;
  const storyThreshold = Math.max(4, config.apiConfig.autoRefineMessageThreshold ?? 16);

  /** 始终指向最新一次渲染的状态：定时器不因消息流/打字反复重建 */
  const latest = useRef({
    apiConfig: config.apiConfig,
    characters: entities.characters,
    personas: entities.personas,
    activePersona: entities.activePersona,
    activeSession: sessions.activeSession,
    upsertCharacter: actions.upsertCharacter,
    upsertPersona: actions.upsertPersona,
    isStreaming,
    paused,
    demoMode,
    input,
  });
  useEffect(() => {
    latest.current = {
      apiConfig: config.apiConfig,
      characters: entities.characters,
      personas: entities.personas,
      activePersona: entities.activePersona,
      activeSession: sessions.activeSession,
      upsertCharacter: actions.upsertCharacter,
      upsertPersona: actions.upsertPersona,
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
  // 按角色/面具 ID 独立记录冷却时间，避免多角色报错时互相覆盖冷却期
  const failures = useRef<Map<string, number>>(new Map());
  const isCoolingDown = (id: string) => {
    const at = failures.current.get(id);
    return at !== undefined && Date.now() - at < FAILURE_COOLDOWN_MS;
  };

  useEffect(() => () => controllerRef.current?.abort(), []);
  useEffect(() => {
    // 换存档时放弃在途优化，绝不把 A 存档的剧情写进 B 存档的角色卡
    controllerRef.current?.abort();
    failures.current.clear();
  }, [sessions.activeSession.id]);

  useEffect(() => {
    if (!noticeState) return;
    const timer = window.setTimeout(() => setNoticeState(null), 8000);
    return () => window.clearTimeout(timer);
  }, [noticeState]);

  useEffect(() => {
    if (!autoEnabled) return;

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
      const main =
        s.characters.find((c) => c.id === session.characterId) || s.characters[0];
      if (!main) return;
      const cast = (session.castIds ?? [])
        .map((id) => s.characters.find((c) => c.id === id))
        .filter((c): c is Character => !!c && c.id !== main.id);
      const quietMs = activityAt.current ? Date.now() - activityAt.current : 0;

      for (const character of [main, ...cast]) {
        const stats = pendingRefineStats(character, session);
        const relevant = stats.newMessages.filter((m) =>
          isRelevantToCharacter(m, character, main.id)
        );
        if (!stats.hasDialogue || relevant.length < 2) continue;

        const newChars = relevant.reduce((sum, m) => sum + m.content.length, 0);
        const storyDue = relevant.length >= storyThreshold || newChars >= STORY_CHAR_TRIGGER;
        const idleDue = quietMs >= idleMs && relevant.length >= 2;
        if (!storyDue && !idleDue) continue;
        if (storyDue && quietMs < STORY_QUIET_MS) continue;

        if (isCoolingDown(character.id)) {
          continue;
        }

        const reason: CardRefineMeta['source'] = storyDue ? 'auto-story' : 'auto-idle';
        // 和剧情总结共用一个模型锁：同一时刻只跑一个自动任务
        // 剧情总结到期时让路，避免一直抢占模型锁
        if (isSummaryDue()) return;
        if (!tryAcquireAutoTask('card-refine')) return;
        busy.current = true;
        setRefiningId(character.id);
        const controller = new AbortController();
        controllerRef.current = controller;
        try {
          // 卡片优化只在后台空闲时跑，按需加载
          const { refineCharacterCard } = await import('../utils/cardRefiner.ts');
          const { patch, usedDialogue } = await refineCharacterCard({
            character,
            session,
            apiConfig: s.apiConfig,
            newMessages: relevant,
            signal: controller.signal,
          });
          if (controller.signal.aborted || latest.current.activeSession.id !== session.id) return;
          // 优化这几秒里可能又生成了新消息，水位线要按当下最新的存档记
          const currentSession = latest.current.activeSession;
          const latestChar =
            latest.current.characters.find((c) => c.id === character.id) ?? character;
          const meta: CardRefineMeta = {
            ...cardBaseline(currentSession),
            lastRefinedAt: Date.now(),
            manualEditAt: latestChar.cardRefine?.manualEditAt,
            source: reason,
            // 首次自动优化前的卡面即「原设」；此后只有用户手动保存才会刷新
            manualBase: character.cardRefine?.manualBase ?? manualBaseOf(character),
          };
          // 优化期间用户若手动改过某字段，以用户最新内容为准，丢弃该字段的优化结果
          const safePatch: Partial<Character> = {};
          for (const key of Object.keys(patch) as (keyof Character)[]) {
            if (latestChar[key] === character[key]) {
              (safePatch as Record<string, unknown>)[key] = patch[key];
            }
          }
          latest.current.upsertCharacter(
            { ...latestChar, ...safePatch, lastSeenAt: Date.now() },
            { refineMeta: meta }
          );
          failures.current.delete(character.id);
          if (Object.keys(safePatch).length > 0) {
            setNoticeState({
              sessionId: currentSession.id,
              text: `已按最近 ${usedDialogue} 条新剧情自动优化「${character.name}」的角色卡`,
            });
          }
        } catch (err) {
          if ((err as Error)?.name !== 'AbortError') {
            // 不弹错误提示：自动优化失败不该打断聊天，下次有新剧情再试
            failures.current.set(character.id, Date.now());
          }
        } finally {
          busy.current = false;
          releaseAutoTask('card-refine');
          setRefiningId(null);
          controllerRef.current = null;
        }
        // 一轮只优化一个角色：模型一次只跑一件事，也不让用户等一串请求
        return;
      }

      // 常驻配角「自动转正」：剧情自动登记的薄卡若在当前存档中累计出场/被提及 >= 3 条消息，
      // 说明不是一次性龙套，在空闲时自动补全完整性格、口吻与背景
      if (quietMs < STORY_QUIET_MS) return;
      for (const npc of cast) {
        if (npc.origin !== 'story') continue;
        if (npc.personality?.trim() && npc.speakingStyle?.trim()) continue;
        if (isCoolingDown(npc.id)) {
          continue;
        }
        const mentions = session.messages.filter(
          (m) => m.speakerId === npc.id || (npc.name && m.content.includes(npc.name))
        ).length;
        if (mentions < 3) continue;

        if (isSummaryDue()) return;
        if (!tryAcquireAutoTask('card-enrich')) return;
        busy.current = true;
        setRefiningId(npc.id);
        const controller = new AbortController();
        controllerRef.current = controller;
        try {
          const patch = await generateCharacterCard({
            apiConfig: s.apiConfig,
            character: npc,
            signal: controller.signal,
          });
          if (controller.signal.aborted || latest.current.activeSession.id !== session.id) return;
          const latestNpc = latest.current.characters.find((c) => c.id === npc.id) ?? npc;
          // 自动转正的配角保留原 firstMessage（避免误覆盖），并记录基线避免立刻重复微调
          const { firstMessage: _fm, ...restPatch } = patch;
          latest.current.upsertCharacter(
            { ...latestNpc, ...restPatch, lastSeenAt: Date.now() },
            { refineMeta: { ...cardBaseline(latest.current.activeSession), lastRefinedAt: Date.now(), source: 'auto-idle' } }
          );
          failures.current.delete(npc.id);
          setNoticeState({
            sessionId: session.id,
            text: `常驻配角「${npc.name}」已自动补全完整角色卡`,
          });
        } catch (err) {
          if ((err as Error)?.name !== 'AbortError') {
            failures.current.set(npc.id, Date.now());
          }
        } finally {
          busy.current = false;
          releaseAutoTask('card-enrich');
          setRefiningId(null);
          controllerRef.current = null;
        }
        return;
      }

      // 当前使用面具的自动补充：绝不改动用户输入的 name 与 description，只更新独立的 aiNotes
      const persona = s.activePersona;
      if (!isCoolingDown(persona.id)) {
        const personaStats = pendingMetaStats(persona.refineMeta, session);
        const deltaMsgs = personaStats.newMessages;
        const deltaChars = personaStats.newChars;
        const triggerReady =
          (quietMs >= idleMs && deltaMsgs.length >= 4) ||
          (deltaMsgs.length >= storyThreshold && quietMs >= STORY_QUIET_MS) ||
          (deltaChars >= STORY_CHAR_TRIGGER && quietMs >= STORY_QUIET_MS);

        if (triggerReady && !isSummaryDue() && tryAcquireAutoTask('card-refine')) {
          busy.current = true;
          setRefiningId(persona.id);
          const controller = new AbortController();
          controllerRef.current = controller;
          try {
            const { aiNotes } = await refinePersonaNotes({
              persona,
              apiConfig: s.apiConfig,
              newMessages: deltaMsgs,
              session,
              signal: controller.signal,
            });
            if (controller.signal.aborted || latest.current.activeSession.id !== session.id) return;
            const latestPersona =
              latest.current.personas.find((p) => p.id === persona.id) ?? persona;
            const nextMeta = {
              ...cardBaseline(latest.current.activeSession),
              lastRefinedAt: Date.now(),
              source: (deltaMsgs.length >= storyThreshold ? 'auto-story' : 'auto-idle') as
                | 'auto-story'
                | 'auto-idle',
            };
            latest.current.upsertPersona({
              ...latestPersona,
              ...(aiNotes ? { aiNotes } : {}),
              refineMeta: nextMeta,
            });
            failures.current.delete(persona.id);
            if (aiNotes) {
              setNoticeState({
                sessionId: session.id,
                text: `已为面具「${latestPersona.name}」补充 AI 剧情档案（你的原始设定未动）`,
              });
            }
          } catch (err) {
            if ((err as Error)?.name !== 'AbortError') {
              failures.current.set(persona.id, Date.now());
            }
          } finally {
            busy.current = false;
            releaseAutoTask('card-refine');
            setRefiningId(null);
            controllerRef.current = null;
          }
        }
      }
    };

    // 后台 / 锁屏时不空转：切回前台立即补查一次再恢复 5 秒节奏
    const timer = createBrowserVisibilityInterval(() => void check(), 5000);
    timer.start();
    return () => timer.stop();
  }, [autoEnabled, idleMs, storyThreshold]);

  return {
    cardNotice,
    dismissCardNotice: () => setNoticeState(null),
    refiningId,
  };
}
