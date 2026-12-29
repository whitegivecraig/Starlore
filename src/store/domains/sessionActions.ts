import type {
  ChatMessage,
  ChatSession,
  MessageImage,
  UserPersona,
  WorldLedger,
} from '../../types/index.ts';
import type { ParsedImport, StoryDraft } from '../../utils/importAssets.ts';
import { uid } from '../../utils/id.ts';
import { sliceFactsForBranch } from '../../utils/memory/factStore.ts';
import type { VariableMap } from '../../utils/macroEngine.ts';
import { normalizePlotPlan } from '../../utils/plotPlan.ts';
import {
  applyWorldStatePatch,
  composeVisibleTo,
  normalizeWorldLedger,
} from '../../utils/worldState.ts';
import { buildInitialSession, numOrNow } from '../stateNormalizer.ts';
import type { PendingDelete, PersistedState } from '../useAppStore.ts';
import { importCharactersInState } from './characterActions.ts';
import { importWorldbooksInState } from './worldbookActions.ts';

export function createSessionInState(
  prev: PersistedState,
  params: { characterId: string; personaId?: string; worldbookId?: string; title?: string }
): { state: PersistedState; result: ChatSession } {
  const active = prev.sessions.find((s) => s.id === prev.activeSessionId) || prev.sessions[0];
  const char = prev.characters.find((c) => c.id === params.characterId) || prev.characters[0];
  const persona =
    prev.personas.find((p) => p.id === (params.personaId || active?.personaId)) ||
    prev.personas[0];
  const newSess = buildInitialSession(char, persona, params.worldbookId, params.title);
  return {
    state: {
      ...prev,
      sessions: [newSess, ...prev.sessions],
      activeSessionId: newSess.id,
    },
    result: newSess,
  };
}

export function branchSessionInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string
): { state: PersistedState; result: ChatSession | null } {
  const target = prev.sessions.find((s) => s.id === sessionId);
  if (!target) return { state: prev, result: null };
  const idx = target.messages.findIndex((m) => m.id === messageId);
  if (idx === -1) return { state: prev, result: null };

  const clonedMessages = target.messages.slice(0, idx + 1).map((m) => ({
    ...m,
    id: uid('msg'),
    swipes: m.swipes ? [...m.swipes] : undefined,
  }));
  const lastVars = [...clonedMessages].reverse().find((m) => m.variables)?.variables;
  const branchMsg = target.messages[idx];
  const branchPreview = (branchMsg?.content || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const now = Date.now();
  const newSess: ChatSession = {
    ...target,
    id: uid('sess'),
    title: `${target.title} (分支)`,
    messages: clonedMessages,
    // 从历史中间回溯分叉时，末尾那份 worldState 描述的是「未来」，带进新分支就是污染；
    // 只有从末尾分叉才能继承，且必须深拷贝，避免父子存档共享同一个账本引用。
    ...(idx < target.messages.length - 1
      ? { worldState: undefined }
      : target.worldState
        ? { worldState: structuredClone(target.worldState) }
        : {}),
    ...(lastVars ? { variables: { ...lastVars } } : { variables: undefined }),
    parentSessionId: target.id,
    branchPointMessageId: messageId,
    branchPointPreview: branchPreview || undefined,
    branchCreatedAt: now,
    updatedAt: now,
    // 分支只带走断点前已发生的事实，水位线同步收敛，避免未来信息泄漏进新分支
    ...(target.memoryFacts?.length
      ? { memoryFacts: sliceFactsForBranch(target.memoryFacts, idx) }
      : {}),
    ...(target.memoryWatermark !== undefined
      ? { memoryWatermark: Math.min(target.memoryWatermark, idx + 1) }
      : {}),
    ...(target.factScanCursor !== undefined
      ? { factScanCursor: Math.min(target.factScanCursor, idx + 1) }
      : {}),
  };
  // 分支继承断点之前的长期记忆，新分支不必从零开始积累
  const branchSummaries = prev.summaries
    .filter((s) => s.sessionId === sessionId && s.toIndex <= idx + 1)
    .map((s) => ({ ...s, id: uid('sum'), sessionId: newSess.id }));

  return {
    state: {
      ...prev,
      sessions: [newSess, ...prev.sessions],
      summaries: [...branchSummaries, ...prev.summaries],
      activeSessionId: newSess.id,
    },
    result: newSess,
  };
}

export function markPlotGoalsDoneInState(
  prev: PersistedState,
  sessionId: string,
  indices: number[]
): { state: PersistedState; result: string[] } {
  const session = prev.sessions.find((s) => s.id === sessionId);
  if (!session?.plot?.enabled || indices.length === 0) {
    return { state: prev, result: [] };
  }
  const targets = new Set(indices.map((i) => i - 1));
  const completed: string[] = [];
  const goals = session.plot.goals.map((goal, i) => {
    if (targets.has(i) && !goal.done) {
      completed.push(goal.text);
      return { ...goal, done: true };
    }
    return goal;
  });
  if (completed.length === 0) return { state: prev, result: [] };

  return {
    state: {
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.id === sessionId
          ? { ...s, plot: { ...normalizePlotPlan(s.plot), goals }, updatedAt: Date.now() }
          : s
      ),
    },
    result: completed,
  };
}

export function deleteSessionInState(
  prev: PersistedState,
  sessionId: string
): { state: PersistedState; pending: PendingDelete | null } {
  const target = prev.sessions.find((s) => s.id === sessionId);
  const pending: PendingDelete | null = target
    ? {
        kind: 'session',
        session: target,
        summaries: prev.summaries.filter((s) => s.sessionId === sessionId),
        label: `存档「${target.title}」`,
      }
    : null;

  const remaining = prev.sessions.filter((s) => s.id !== sessionId);
  const summaries = prev.summaries.filter((s) => s.sessionId !== sessionId);
  if (remaining.length === 0) {
    const fallback = buildInitialSession(prev.characters[0], prev.personas[0]);
    return {
      state: {
        ...prev,
        summaries,
        sessions: [fallback],
        activeSessionId: fallback.id,
      },
      pending,
    };
  }
  return {
    state: {
      ...prev,
      summaries,
      sessions: remaining,
      activeSessionId:
        prev.activeSessionId === sessionId ? remaining[0].id : prev.activeSessionId,
    },
    pending,
  };
}

export function appendMessageInState(
  prev: PersistedState,
  sessionId: string,
  msg: Omit<ChatMessage, 'id' | 'timestamp'>
): { state: PersistedState; result: ChatMessage } {
  const newMsg: ChatMessage = {
    ...msg,
    id: uid('msg'),
    timestamp: Date.now(),
    swipes: msg.role === 'assistant' ? [msg.content] : undefined,
    swipeIndex: msg.role === 'assistant' ? 0 : undefined,
  };
  return {
    state: {
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.id === sessionId
          ? { ...s, messages: [...s.messages, newMsg], updatedAt: Date.now() }
          : s
      ),
    },
    result: newMsg,
  };
}

export function updateMessageContentInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  newContent: string,
  addAsSwipe = false,
  extra?: Partial<ChatMessage>
): PersistedState {
  // 流式更新通常命中最近活跃会话与最后一条消息；从尾部定位，避免每帧扫描全部历史。
  const sessionIndex = prev.sessions.findLastIndex((s) => s.id === sessionId);
  if (sessionIndex < 0) return prev;

  const session = prev.sessions[sessionIndex];
  const messageIndex = session.messages.findLastIndex((m) => m.id === messageId);
  if (messageIndex < 0) return prev;

  const message = session.messages[messageIndex];
  const extraUnchanged =
    !extra ||
    Object.entries(extra).every(([key, value]) =>
      Object.is(message[key as keyof ChatMessage], value)
    );

  let nextMessage: ChatMessage;
  if (addAsSwipe) {
    const swipes = [...(message.swipes || [message.content]), newContent];
    nextMessage = {
      ...message,
      ...extra,
      content: newContent,
      swipes,
      swipeIndex: swipes.length - 1,
    };
  } else {
    // 高频流式分片可能解析出完全相同的展示文本；此时不要让整棵聊天树重渲染。
    if (message.content === newContent && extraUnchanged) return prev;
    const swipes = message.swipes ? [...message.swipes] : undefined;
    if (swipes && typeof message.swipeIndex === 'number') {
      swipes[message.swipeIndex] = newContent;
    }
    nextMessage = { ...message, ...extra, content: newContent, swipes };
  }

  const nextMessages = session.messages.slice();
  nextMessages[messageIndex] = nextMessage;
  const nextSession: ChatSession = {
    ...session,
    updatedAt: Date.now(),
    ...(extra?.variables ? { variables: { ...extra.variables } } : {}),
    messages: nextMessages,
  };
  const sessions = prev.sessions.slice();
  sessions[sessionIndex] = nextSession;
  return { ...prev, sessions };
}

export function switchMessageSwipeInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  delta: number
): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return {
        ...s,
        messages: s.messages.map((m) => {
          if (m.id !== messageId || !m.swipes || m.swipes.length <= 1) return m;
          const cur = m.swipeIndex ?? 0;
          const next = (cur + delta + m.swipes.length) % m.swipes.length;
          return {
            ...m,
            swipeIndex: next,
            content: m.swipes[next],
          };
        }),
      };
    }),
  };
}

/**
 * 取「某条消息之前」的变量基线，用于生成后解析 MVU 增量。
 *
 * - 更早的消息里有快照 → 用最近的一份（正常追加生成、重抽中间消息都走这里）；
 * - 更早没有快照时：若存档最新 variables 恰好就是目标消息自己的旧快照
 *   （重抽「最早产生变量的那条」），返回 undefined 从零重算，避免好感重复叠加；
 * - 其余情况（新生成 / 续写 / 导入时带进来的变量）沿用存档最新 variables。
 */
export function resolveVariablesBeforeMessage(
  messages: readonly ChatMessage[],
  msgId: string,
  sessionVariables?: VariableMap
): VariableMap | undefined {
  const idx = messages.findIndex((m) => m.id === msgId);
  const prior = idx >= 0 ? messages.slice(0, idx) : messages;
  const earlier = [...prior].reverse().find((m) => m.id !== msgId && m.variables)?.variables;
  if (earlier) return { ...earlier };
  if (!sessionVariables) return undefined;
  // 目标消息自己的旧快照被同步进了存档：这份值不能当基线，否则增量会重复叠加
  const targetVars = messages.find((m) => m.id === msgId)?.variables;
  if (targetVars && sameVariableMap(targetVars, sessionVariables)) return undefined;
  // 其余情况（新生成 / 续写 / 导入时带进来的变量）沿用存档最新值
  return { ...sessionVariables };
}

function sameVariableMap(a: VariableMap, b: VariableMap): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

export function dropMessageSwipeInState(  prev: PersistedState,
  sessionId: string,
  messageId: string
): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return {
        ...s,
        messages: s.messages.map((m) => {
          if (m.id !== messageId || !m.swipes || m.swipes.length <= 1) return m;
          const cur = m.swipeIndex ?? 0;
          if (cur !== m.swipes.length - 1) return m;
          const swipes = m.swipes.slice(0, -1);
          const idx = swipes.length - 1;
          return { ...m, swipes, swipeIndex: idx, content: swipes[idx] };
        }),
      };
    }),
  };
}

export function deleteMessageInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  opts?: { silent?: boolean }
): { state: PersistedState; pending: PendingDelete | null } {
  const session = prev.sessions.find((s) => s.id === sessionId);
  const index = session?.messages.findIndex((m) => m.id === messageId) ?? -1;
  const pending: PendingDelete | null =
    session && index >= 0 && !opts?.silent
      ? {
          kind: 'message',
          sessionId,
          index,
          message: session.messages[index],
          label: session.messages[index].role === 'user' ? '这条发言' : '这条回复',
        }
      : null;

  const nextSummaries =
    index >= 0
      ? prev.summaries
          .map((sum) => {
            if (sum.sessionId !== sessionId || sum.toIndex <= index) return sum;
            const nextFrom = sum.fromIndex > index ? sum.fromIndex - 1 : sum.fromIndex;
            const nextTo = sum.toIndex - 1;
            const nextCount = Math.max(nextTo, (sum.messageCount ?? sum.toIndex) - 1);
            return { ...sum, fromIndex: nextFrom, toIndex: nextTo, messageCount: nextCount };
          })
          .filter((sum) => sum.sessionId !== sessionId || sum.toIndex > sum.fromIndex)
      : prev.summaries;

  return {
    state: {
      ...prev,
      summaries: nextSummaries,
      sessions: prev.sessions.map((s) => {
        if (s.id !== sessionId) return s;
        const remaining = s.messages.filter((m) => m.id !== messageId);
        const rollbackVars = [...remaining].reverse().find((m) => m.variables)?.variables;
        return {
          ...s,
          messages: remaining,
          variables: rollbackVars ? { ...rollbackVars } : undefined,
          updatedAt: Date.now(),
        };
      }),
    },
    pending,
  };
}

/**
 * 更新单条消息的知情角色（战争迷雾）。
 * 传空数组 / undefined 表示全场公开，直接移除该字段。
 */
export function setMessageVisibilityInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  visibleToCharacterIds?: string[]
): PersistedState {
  const visibleTo = composeVisibleTo({ presentCharacterIds: visibleToCharacterIds });
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      const messages = s.messages.map((m) => {
        if (m.id !== messageId) return m;
        const next = { ...m };
        if (visibleTo) next.visibleToCharacterIds = visibleTo;
        else delete next.visibleToCharacterIds;
        return next;
      });
      return { ...s, messages, updatedAt: Date.now() };
    }),
  };
}

export function setMessageImageInState(
  prev: PersistedState,
  sessionId: string,
  messageId: string,
  image?: MessageImage
): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      return {
        ...s,
        updatedAt: Date.now(),
        messages: s.messages.map((m) => {
          if (m.id !== messageId) return m;
          const next = { ...m };
          if (image) next.image = image;
          else delete next.image;
          return next;
        }),
      };
    }),
  };
}

export function clearAllImagesInState(prev: PersistedState): PersistedState {
  return {
    ...prev,
    sessions: prev.sessions.map((s) => ({
      ...s,
      messages: s.messages.map((m) => {
        if (!m.image) return m;
        const next = { ...m };
        delete next.image;
        return next;
      }),
    })),
  };
}

/** 安全更新当前存档的轻量变量表（供沙盒卡片桥接与侧栏就地编辑调用；值为 null 表示删除该键） */
export function updateSessionVariablesInState(
  prev: PersistedState,
  sessionId: string,
  patch: Record<string, string | number | null>
): PersistedState {
  const entries = Object.entries(patch).slice(0, 50);
  if (entries.length === 0) return prev;
  const cleanPatch: Record<string, string | number> = {};
  const deleteKeys: string[] = [];
  for (const [k, v] of entries) {
    const key = k.trim().slice(0, 64);
    if (!key) continue;
    if (v === null) {
      deleteKeys.push(key);
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      cleanPatch[key] = v;
    } else if (typeof v === 'string') {
      cleanPatch[key] = v.slice(0, 500);
    }
  }
  if (Object.keys(cleanPatch).length === 0 && deleteKeys.length === 0) return prev;
  return {
    ...prev,
    sessions: prev.sessions.map((s) => {
      if (s.id !== sessionId) return s;
      const nextVars: Record<string, string | number> = { ...(s.variables ?? {}), ...cleanPatch };
      for (const dk of deleteKeys) delete nextVars[dk];
      return {
        ...s,
        variables: Object.keys(nextVars).length > 0 ? nextVars : undefined,
        updatedAt: Date.now(),
      };
    }),
  };
}

/**
 * 更新当前存档的结构化世界状态。
 * - 默认按补丁幂等合并（数组去重、inventory/flags 浅合并）；
 * - `replace` 为 true 时以传入账本整体替换（用于删除字段 / 清空列表）；
 * - `replacePresent` 为 true 时只让在场角色列表整体替换（允许角色离场）。
 * 旧存档没有 worldState 时按空账本处理，脏数据先归一化再写入。
 */
export function updateWorldStateInState(
  prev: PersistedState,
  sessionId: string,
  patch: Partial<WorldLedger>,
  opts?: { replace?: boolean; replacePresent?: boolean }
): PersistedState {
  const session = prev.sessions.find((s) => s.id === sessionId);
  if (!session) return prev;
  const worldState = opts?.replace
    ? normalizeWorldLedger(patch)
    : applyWorldStatePatch(normalizeWorldLedger(session.worldState), patch, {
        replacePresent: opts?.replacePresent,
      });
  return {
    ...prev,
    sessions: prev.sessions.map((s) =>
      s.id === sessionId ? { ...s, worldState, updatedAt: Date.now() } : s
    ),
  };
}

export function restorePendingDeleteInState(
  prev: PersistedState,
  pending: PendingDelete
): PersistedState {
  if (pending.kind === 'message') {
    return {
      ...prev,
      sessions: prev.sessions.map((s) => {
        if (s.id !== pending.sessionId) return s;
        const messages = [...s.messages];
        messages.splice(Math.min(pending.index, messages.length), 0, pending.message);
        // 撤销后把当前变量同步回「最后一条带快照的消息」，否则好感仍停留在删除时的回退值
        const restoredVars = [...messages].reverse().find((m) => m.variables)?.variables;
        return {
          ...s,
          messages,
          variables: restoredVars ? { ...restoredVars } : undefined,
          updatedAt: Date.now(),
        };
      }),
    };
  }
  return {
    ...prev,
    sessions: prev.sessions.some((s) => s.id === pending.session.id)
      ? prev.sessions
      : [pending.session, ...prev.sessions],
    summaries: [
      ...pending.summaries.filter((s) => !prev.summaries.some((p) => p.id === s.id)),
      ...prev.summaries,
    ],
    activeSessionId: pending.session.id,
  };
}

export function importStoryInState(
  prev: PersistedState,
  draft: StoryDraft,
  links: {
    characterId: string;
    personaId: string;
    worldbookId?: string;
    castIds?: string[];
    /** 整包导入时按角色原名把待办重绑到刚导入的新角色 id */
    resolveCharacterIdByName?: (name: string) => string | undefined;
  }
): { state: PersistedState; result: ChatSession } {
  const character =
    prev.characters.find((c) => c.id === links.characterId) || prev.characters[0];
  const persona = prev.personas.find((p) => p.id === links.personaId) || prev.personas[0];
  const now = Date.now();
  const messages: ChatMessage[] = draft.messages.map((m, index) => {
    const isUser = m.role === 'user';
    const msg: ChatMessage = {
      id: uid('msg'),
      role: m.role,
      content: m.content,
      timestamp: numOrNow(m.timestamp, now + index),
    };
    if (m.kind === 'directive') msg.kind = 'directive';
    if (isUser) {
      msg.personaId = persona?.id;
      msg.personaName = m.personaName || persona?.name || '我';
    } else if (m.role === 'assistant') {
      msg.speakerId = character?.id;
      msg.speakerName = m.speakerName || character?.name;
      msg.swipes = [m.content];
      msg.swipeIndex = 0;
    }
    return msg;
  });
  const session: ChatSession = {
    id: uid('sess'),
    title: draft.title.trim() || '导入剧情',
    characterId: character?.id || links.characterId,
    personaId: persona?.id || links.personaId,
    worldbookId: links.worldbookId,
    castIds: links.castIds ?? [],
    ...(draft.sceneMode ? { sceneMode: draft.sceneMode } : {}),
    ...(typeof draft.trackAffection === 'boolean'
      ? { trackAffection: draft.trackAffection }
      : {}),
    ...(draft.variables ? { variables: { ...draft.variables } } : {}),
    // 时间线锚点是 id 无关的展示信息，整包导入时随剧情带过来。
    ...(typeof draft.timelineOrder === 'number' && Number.isFinite(draft.timelineOrder)
      ? { timelineOrder: draft.timelineOrder }
      : {}),
    ...(draft.timelineEra ? { timelineEra: draft.timelineEra } : {}),
    // 离队待办按角色名重绑到新 id；其余世界状态字段（在场列表等）不随包迁移，
    // 避免旧 id 让新世界书条件误触发。
    ...(draft.pendingTasks && draft.pendingTasks.length > 0
      ? {
          worldState: {
            pendingTasks: draft.pendingTasks.map((task) => ({
              ...task,
              characterId:
                links.resolveCharacterIdByName?.(task.characterName) ?? task.characterId,
            })),
          },
        }
      : {}),
    plot: draft.plot ? normalizePlotPlan(draft.plot) : undefined,
    messages,
    updatedAt: now,
  };
  const importedSummaries = (draft.summaries ?? []).map((s) => ({
    ...s,
    id: uid('sum'),
    sessionId: session.id,
    createdAt: numOrNow(s.createdAt, now),
  }));
  return {
    state: {
      ...prev,
      sessions: [session, ...prev.sessions],
      summaries: [...importedSummaries, ...prev.summaries],
      activeSessionId: session.id,
    },
    result: session,
  };
}

/**
 * 一步整包导入整个存档（世界书 + 角色/配角 + 面具 + 剧情 + 摘要 + 变量），
 * 自动完成关联绑定，无需分步去各面板逐个导入。
 */
export function importSessionBundleInState(
  prev: PersistedState,
  params: {
    parsed: ParsedImport;
    storyIndex?: number;
    titleOverride?: string;
    fallbackCharacterId?: string;
    fallbackPersonaId?: string;
    fallbackWorldbookId?: string;
  }
): {
  state: PersistedState;
  result: {
    session: ChatSession;
    worldbooksAdded: number;
    charactersAdded: number;
    personasAdded: number;
  };
} {
  const { parsed } = params;
  let next = prev;

  // 1. 导入随附世界书（记录原书名 -> 新 id）
  const wbIdByOrigName = new Map<string, string>();
  let worldbooksAdded = 0;
  if (parsed.worldbooks.length > 0) {
    const wbRes = importWorldbooksInState(next, parsed.worldbooks);
    next = wbRes.state;
    worldbooksAdded = wbRes.result.added;
    for (let i = 0; i < wbRes.result.added; i += 1) {
      const origName = parsed.worldbooks[i]?.name.trim();
      const createdWb = next.worldbooks[i];
      if (origName && createdWb) wbIdByOrigName.set(origName, createdWb.id);
    }
  }

  // 2. 导入随附角色（含酒馆卡内嵌世界书；若角色未带书而包里有书，自动关联）
  const charIdByOrigName = new Map<string, string>();
  let charactersAdded = 0;
  if (parsed.characters.length > 0) {
    const charRes = importCharactersInState(next, parsed.characters);
    next = charRes.state;
    charactersAdded = charRes.result.added;
    worldbooksAdded += charRes.result.worldbooks;
    for (let i = 0; i < charRes.result.added; i += 1) {
      const origName = parsed.characters[i]?.name.trim();
      const createdChar = next.characters[i];
      if (origName && createdChar) charIdByOrigName.set(origName, createdChar.id);
    }
  }

  // 3. 合并随附面具（同名直接复用）
  let personasAdded = 0;
  const personaIdByOrigName = new Map<string, string>();
  for (const p of next.personas) {
    if (p.name.trim()) personaIdByOrigName.set(p.name.trim(), p.id);
  }
  if (parsed.personas && parsed.personas.length > 0) {
    const newPersonas: UserPersona[] = [];
    for (const p of parsed.personas) {
      const name = p.name.trim();
      if (!name || personaIdByOrigName.has(name)) continue;
      const created: UserPersona = { ...p, id: uid('persona'), name };
      newPersonas.push(created);
      personaIdByOrigName.set(name, created.id);
      personasAdded += 1;
    }
    if (newPersonas.length > 0) {
      next = { ...next, personas: [...next.personas, ...newPersonas] };
    }
  }

  // 4. 导入剧情或基于刚导入的角色开新档
  const draft = parsed.stories[params.storyIndex ?? 0];
  const fallbackCharId = params.fallbackCharacterId || next.characters[0]?.id || '';
  const fallbackPersonaId = params.fallbackPersonaId || next.personas[0]?.id || '';

  if (!draft) {
    const firstImportedChar = charactersAdded > 0 ? next.characters[0] : undefined;
    const pickedCharId = firstImportedChar?.id || fallbackCharId;
    const pickedWbId =
      firstImportedChar?.worldbookId ||
      (worldbooksAdded > 0 ? next.worldbooks[0]?.id : params.fallbackWorldbookId);
    const created = createSessionInState(next, {
      characterId: pickedCharId,
      personaId: fallbackPersonaId,
      worldbookId: pickedWbId,
      title: params.titleOverride?.trim() || undefined,
    });
    return {
      state: created.state,
      result: {
        session: created.result,
        worldbooksAdded,
        charactersAdded,
        personasAdded,
      },
    };
  }

  const charId =
    (draft.sourceCharacterName ? charIdByOrigName.get(draft.sourceCharacterName.trim()) : undefined) ||
    (charactersAdded > 0 ? next.characters[0]?.id : undefined) ||
    fallbackCharId;

  const pickedChar = next.characters.find((c) => c.id === charId);
  const worldbookId =
    (draft.sourceWorldbookName ? wbIdByOrigName.get(draft.sourceWorldbookName.trim()) : undefined) ||
    pickedChar?.worldbookId ||
    (worldbooksAdded > 0 ? next.worldbooks[0]?.id : undefined) ||
    params.fallbackWorldbookId;

  const personaId =
    (draft.sourcePersonaName ? personaIdByOrigName.get(draft.sourcePersonaName.trim()) : undefined) ||
    fallbackPersonaId;

  const castIds = (draft.sourceCastNames ?? [])
    .map((name) => charIdByOrigName.get(name.trim()))
    .filter((id): id is string => !!id && id !== charId);

  const storyRes = importStoryInState(
    next,
    {
      ...draft,
      title: params.titleOverride?.trim() || draft.title,
    },
    {
      characterId: charId,
      personaId,
      worldbookId,
      castIds,
      resolveCharacterIdByName: (name) => charIdByOrigName.get(name.trim()),
    }
  );

  return {
    state: storyRes.state,
    result: {
      session: storyRes.result,
      worldbooksAdded,
      charactersAdded,
      personasAdded,
    },
  };
}
