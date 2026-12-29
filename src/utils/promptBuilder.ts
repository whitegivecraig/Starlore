import type { ChatMessage, Worldbook } from '../types/index.ts';
import {
  applyWorldbookGlobalLoreBudget,
  applyWorldbookGlobalLoreTokenBudget,
  DEFAULT_MAX_PROMPT_CHARS,
  estimateTokens,
  pickActiveCast,
  resolvePromptInputTokenBudget,
  selectBudgetedWorldbookEntries,
  selectBudgetedWorldbookEntriesByTokens,
  trimHistoryByCharBudget,
  trimHistoryByTokenBudget,
} from './contextBudget.ts';
import { replaceMacros } from './macroEngine.ts';
import { normalizePromptBlocks } from './promptPreset.ts';
import { buildCastRulesSections, buildPlotSection, buildSceneRulesSections } from './promptSections.ts';
import {
  buildExtContextSection,
  buildWorldStateSection,
  clipPendingTasksBlock,
  createPromptPipelineContext,
  resolveOpeningName,
  runPromptStages,
  SECTION_LABELS,
  type BuildPromptParams,
  type BuiltPromptResult,
  type ContextBreakdown,
  type PromptPipelineContext,
  type PromptSectionStat,
  type PromptStage,
  type Responder,
  type SceneMode,
} from './promptStages.ts';
import { retrieveRelevantHistory } from './ragMemory.ts';
import { extractSectionBody } from './sessionMemory.ts';
import { parseSpeakerMarker } from './speakerMarker.ts';
import { matchWorldbook, matchWorldbookEntries } from './worldbookMatch.ts';
import { filterMessagesForSpeaker, formatPendingTasksSection } from './worldState.ts';

export {
  matchWorldbookEntries,
  resolveOpeningName,
  runPromptStages,
  SECTION_LABELS,
  type BuildPromptParams,
  type BuiltPromptResult,
  type ContextBreakdown,
  type PromptPipelineContext,
  type PromptSectionStat,
  type PromptStage,
  type Responder,
  type SceneMode,
};

export function replacePlaceholders(text: string, charName: string, userName: string): string {
  return replaceMacros(text, { charName, userName });
}

export function resolveSceneMode(session?: { sceneMode?: SceneMode }): SceneMode {
  return session?.sceneMode ?? 'multi';
}

const prepareHistoryStage: PromptStage = {
  id: 'prepare-history',
  order: 10,
  run(ctx) {
    const { character, persona, history, targetCharacterId } = ctx.params;
    const conversational = history.filter((m) => m.role === 'user' || m.role === 'assistant');
    const visible = targetCharacterId ? filterMessagesForSpeaker(conversational, targetCharacterId) : conversational;
    ctx.foggedCount = conversational.length - visible.length;
    ctx.validMessages = visible;
    const lastMessage = visible[visible.length - 1]?.content ?? '';
    const lastUserMessage = [...visible].reverse().find((m) => m.role === 'user')?.content ?? '';
    const lastCharMessage = [...visible].reverse().find((m) => m.role === 'assistant')?.content ?? '';
    ctx.rp = (s) =>
      replaceMacros(s, {
        charName: ctx.charName,
        userName: ctx.userName,
        variables: ctx.mutableVars,
        mutableVars: ctx.mutableVars,
        lastMessage,
        lastUserMessage,
        lastCharMessage,
      });

    const openingMsg = visible.length > 0 && visible[0].role === 'assistant' ? visible[0] : undefined;
    const rest = openingMsg ? visible.slice(1) : visible;
    const speakerOrder: string[] = [];
    const speakerNameById = new Map<string, string>();
    for (const m of visible) {
      if (m.kind === 'directive' || !m.personaId || speakerNameById.has(m.personaId)) continue;
      speakerOrder.push(m.personaId);
      speakerNameById.set(m.personaId, m.personaName || '另一位人物');
    }
    if (!speakerNameById.has(persona.id)) {
      speakerOrder.push(persona.id);
      speakerNameById.set(persona.id, ctx.userName);
    }
    ctx.speakerNames = speakerOrder.map((id) => speakerNameById.get(id)!);
    const belongs = (m: ChatMessage) => m.kind === 'directive' || !m.personaId || m.personaId === persona.id;
    const turns = ctx.mode === 'multi' ? rest : rest.filter(belongs);
    ctx.turns = turns;
    ctx.isolatedCount = rest.length - turns.length;
    ctx.multiSpeaker = ctx.mode === 'multi' && speakerOrder.length > 1;
    if (openingMsg) {
      const rawOpening = openingMsg.rawContent ?? character.firstMessage;
      const openingName = resolveOpeningName(visible, ctx.userName, ctx.mode);
      ctx.historyMessages.push({
        role: 'assistant',
        content: rawOpening ? replacePlaceholders(rawOpening, ctx.charName, openingName) : openingMsg.content,
      });
    }
    const multiAiSpeaker = turns.some((m) => m.role === 'assistant' && !!m.speakerId && m.speakerId !== character.id);
    for (const m of turns) {
      if (m.role === 'user' && m.kind === 'directive') {
        ctx.historyMessages.push({
          role: 'user',
          content:
            `【剧情推进指令｜这是旁白，不是任何角色的台词，也不是某人在对话】\n${m.content}\n` +
            `（请据此推进时间与场景，直接描写之后的事件与人物反应；不要把指令原文写进正文，也不要让人物复述或评价这条指令。）`,
        });
      } else if (m.role === 'assistant') {
        const cleaned = parseSpeakerMarker(m.content).clean;
        ctx.historyMessages.push({
          role: 'assistant',
          content: multiAiSpeaker && m.speakerName ? `[${m.speakerName}发言] ${cleaned}` : cleaned,
        });
      } else {
        const speaker = m.personaId ? speakerNameById.get(m.personaId) : undefined;
        ctx.historyMessages.push({
          role: m.role as 'user' | 'assistant',
          content: m.role === 'user' && ctx.multiSpeaker && speaker ? `${speaker}：${m.content}` : m.content,
        });
      }
    }
  },
};

const worldbookAndAnchorsStage: PromptStage = {
  id: 'worldbook-and-anchors',
  order: 20,
  run(ctx) {
    const { worldbook, character, apiConfig } = ctx.params;
    const atDepthEntries: Worldbook['entries'] = [];
    if (worldbook) {
      if (worldbook.globalLore.trim()) {
        const text = ctx.rp(worldbook.globalLore.trim());
        if (ctx.useTokenBudget) {
          const lore = applyWorldbookGlobalLoreTokenBudget(worldbook, text, ctx.wbBudget);
          ctx.worldLoreSection = lore.section;
          ctx.wbUsed += lore.usedTokens;
        } else {
          const lore = applyWorldbookGlobalLoreBudget(worldbook, text, ctx.wbBudget);
          ctx.worldLoreSection = lore.section;
          ctx.wbUsed += lore.used;
        }
      }
      const rawTexts = ctx.historyMessages.map((m) => m.content);
      const activeEntries = matchWorldbook(worldbook, {
        fullText: rawTexts.join('\n'),
        recent: rawTexts,
        seed: ctx.validMessages[ctx.validMessages.length - 1]?.id ?? '',
        worldState: ctx.worldState,
        macroCtx: { charName: ctx.charName, userName: ctx.userName },
      }).entries;
      const budgeted = (
        ctx.useTokenBudget ? selectBudgetedWorldbookEntriesByTokens : selectBudgetedWorldbookEntries
      )(activeEntries, ctx.wbBudget, ctx.wbUsed, ctx.worldLoreSection.length > 0, ctx.rp);
      ctx.budgetedEntriesForStats = budgeted.kept;
      ctx.worldbookMatchedCount = activeEntries.length;
      ctx.droppedEntryTitles.push(...budgeted.dropped.map((e) => e.title));
      ctx.matchedEntries.push(...budgeted.kept.map((e) => e.title));
      const defaultEntries = budgeted.kept.filter((e) => e.position !== 'at_depth');
      for (const e of budgeted.kept) if (e.position === 'at_depth') atDepthEntries.push(e);
      if (defaultEntries.length > 0) {
        ctx.worldEntriesSection =
          '【当前生效的设定条目】\n' +
          defaultEntries.map((e) => `- ${e.title}：${ctx.rp(e.content.trim())}`).join('\n');
      }
    }
    if (atDepthEntries.length > 0) {
      const baseLen = ctx.historyMessages.length;
      for (const entry of [...atDepthEntries].sort((a, b) => Math.max(0, a.depth ?? 4) - Math.max(0, b.depth ?? 4))) {
        const at = Math.max(0, baseLen - Math.max(0, Math.floor(entry.depth ?? 4)));
        ctx.historyMessages.splice(at, 0, {
          role: entry.role ?? 'system',
          content: `【世界书设定 · ${entry.title}】\n${ctx.rp(entry.content.trim())}`,
        });
      }
    }
    const authorNote = character.authorNote?.trim();
    if (authorNote) {
      ctx.historyMessages.splice(Math.max(0, ctx.historyMessages.length - 4), 0, {
        role: 'system',
        content: `【作者注释｜写作要求，不是剧情内容，不要复述】\n${ctx.rp(authorNote)}`,
      });
    }
    const rawDp = (character.tavernExtensions as Record<string, unknown> | undefined)?.depth_prompt;
    if (rawDp && typeof rawDp === 'object' && !Array.isArray(rawDp)) {
      const dp = rawDp as Record<string, unknown>;
      const dpText = typeof dp.prompt === 'string' ? dp.prompt.trim() : '';
      if (dpText) {
        const dpDepth = typeof dp.depth === 'number' && Number.isFinite(dp.depth) ? Math.max(0, Math.floor(dp.depth)) : 4;
        const dpRole: 'system' | 'user' | 'assistant' = dp.role === 'user' || dp.role === 'assistant' ? dp.role : 'system';
        ctx.historyMessages.splice(Math.max(0, ctx.historyMessages.length - dpDepth), 0, { role: dpRole, content: ctx.rp(dpText) });
      }
    }
    const windowSize = Math.max(2, apiConfig.contextWindow || 20);
    const countOmitted = Math.max(0, ctx.historyMessages.length - windowSize);
    ctx.omittedHistory = countOmitted > 0 ? ctx.historyMessages.slice(0, countOmitted) : [];
    ctx.trimmedHistory = ctx.historyMessages.slice(-windowSize);
  },
};

const sectionsStage: PromptStage = {
  id: 'sections',
  order: 30,
  run(ctx) {
    const { character, persona, apiConfig } = ctx.params;
    const { rp, charName, userName, sections } = ctx;
    const pendingTasks = Array.isArray(ctx.worldState?.pendingTasks) ? ctx.worldState.pendingTasks : [];
    const pickIds = (key: 'characterId' | 'characterName') =>
      Array.from(new Set(pendingTasks.map((t) => (typeof t[key] === 'string' ? t[key].trim() : '')).filter(Boolean)));
    const memoryHintParts = [
      extractSectionBody(ctx.params.localMemory ?? '', '未解决悬念'),
      extractSectionBody(ctx.params.localMemory ?? '', '关系现状'),
    ].map((p) => p.trim()).filter(Boolean);
    const activeCast = pickActiveCast(ctx.cast, ctx.validMessages, ctx.responder, {
      presentCharacterIds: ctx.worldState?.presentCharacterIds,
      pendingTaskCharacterIds: pickIds('characterId'),
      pendingTaskCharacterNames: pickIds('characterName'),
      memoryHintText: memoryHintParts.length > 0 ? memoryHintParts.join('\n') : undefined,
    });
    sections.language_guard.push(
      `【输出语言】全程用中文叙述与对话。不要把孤立的英文单词、字母碎片或未翻译的外文混进中文句子` +
        `（例如不要写「Tell 出来」「笑 pocket 一下」这类中英夹杂）；外来词与专有名词要自然融入中文表达。`
    );
    sections.plot = buildPlotSection({
      plot: ctx.params.plot,
      userName,
      hasDirective: ctx.turns.some((m) => m.kind === 'directive'),
      rp,
    });
    sections.char_profile.push(
      `【角色档案：${charName}】\n` +
        (character.tagline ? `定位：${rp(character.tagline)}\n` : '') +
        (character.personality ? `性格设定：${rp(character.personality)}\n` : '') +
        (character.speakingStyle ? `说话风格：${rp(character.speakingStyle)}\n` : '') +
        (character.relationships ? `关系现状：${rp(character.relationships)}\n` : '') +
        (character.scenario ? `当前场景：${rp(character.scenario)}\n` : '') +
        (character.exampleDialogue ? `对话示例：\n${rp(character.exampleDialogue)}` : '')
    );
    if (ctx.worldLoreSection) sections.world_lore.push(ctx.worldLoreSection);
    if (ctx.worldEntriesSection) sections.world_entries.push(ctx.worldEntriesSection);
    sections.cast = buildCastRulesSections({
      allowNewCast: ctx.allowNewCast,
      charName,
      userName,
      allPersonaNames: ctx.params.allPersonaNames,
      cast: ctx.cast,
      activeCast,
      rp,
    });
    sections.persona.push(
      `【当前对话对象（{{user}}）信息】\n名称：${userName}\n` +
        (persona.description ? `设定：${rp(persona.description)}\n` : '') +
        (persona.aiNotes?.trim() ? `AI 剧情补充：${rp(persona.aiNotes.trim())}\n` : '') +
        `（注意：请严格以当前「${userName}」的身份、年龄、性格与背景来调整你的态度、称呼和互动方式。）`
    );
    sections.scene_rules = buildSceneRulesSections({
      multiSpeaker: ctx.multiSpeaker,
      speakerNames: ctx.speakerNames,
      userName,
      charName,
      character,
      activeCast,
      responder: ctx.responder,
      isolatedCount: ctx.isolatedCount,
      trackAffection: ctx.params.trackAffection,
      replyLengthChars: apiConfig.replyLengthChars,
      variables: ctx.mutableVars,
      rp,
    });
    const stanceNameOf = (id: string) =>
      id === character.id ? character.name : (ctx.cast.find((c) => c.id === id)?.name ?? id);
    const stanceFocusIds = Array.from(
      new Set(
        [...(ctx.worldState?.presentCharacterIds ?? []), ctx.params.targetCharacterId ?? '', ctx.responder.id ?? '']
          .map((id) => (typeof id === 'string' ? id.trim() : ''))
          .filter(Boolean)
      )
    );
    const worldStateSection = buildWorldStateSection(ctx.worldState, stanceNameOf, stanceFocusIds);
    if (worldStateSection) sections.scene_rules.push(worldStateSection);
    const pendingSection = formatPendingTasksSection(ctx.worldState, stanceNameOf);
    if (pendingSection) sections.scene_rules.push(clipPendingTasksBlock(pendingSection));
    const extCtxSection = buildExtContextSection(ctx.mutableVars);
    if (extCtxSection) sections.scene_rules.push(extCtxSection);
    if (apiConfig.systemDirective.trim()) sections.system_directive.push(rp(apiConfig.systemDirective.trim()));
    if (character.systemPrompt?.trim()) {
      sections.char_system_prompt.push(`【角色卡附加指令】\n${rp(character.systemPrompt.trim())}`);
    }
  },
};

const memoryAndRagStage: PromptStage = {
  id: 'memory-and-rag',
  order: 40,
  run(ctx) {
    const { apiConfig } = ctx.params;
    const localMemory = ctx.params.localMemory?.trim();
    const worldMemory = ctx.params.worldMemory?.trim();
    if (localMemory) {
      ctx.sections.memory.push(
        `【长期记忆｜本存档已发生的事实，不是当前对话】\n${localMemory}` +
          `\n（按这些事实接续剧情：不要推翻、不要重复演一遍。）`
      );
    }
    if (worldMemory) ctx.sections.memory.push(`【世界观与跨存档记忆】\n${worldMemory}`);
    if (apiConfig.enableRag !== false && ctx.omittedHistory.length > 0) {
      const hits =
        ctx.params.precomputedRagHits ??
        retrieveRelevantHistory(ctx.omittedHistory, ctx.trimmedHistory, apiConfig.ragTopK ?? 3);
      ctx.ragEnabled = true;
      ctx.ragHitCount = hits.length;
      if (hits.length > 0) {
        ctx.sections.memory.push(
          `【相关历史记忆检索（RAG）｜以下均为此前已发生过的早期剧情，仅作前情参考，切勿重复再演一遍】\n` +
            hits.map((h) => `- [${h.role === 'user' ? ctx.userName : ctx.charName}] ${h.content}`).join('\n')
        );
      }
    }
  },
};

const budgetAndAssembleStage: PromptStage = {
  id: 'budget-and-assemble',
  order: 50,
  run(ctx) {
    const { apiConfig } = ctx.params;
    const { rp, sections } = ctx;
    const presetBlocks = normalizePromptBlocks(apiConfig.promptPreset);
    ctx.presetBlocks = presetBlocks;
    const atDepthCustom = presetBlocks
      .filter((b) => b.enabled && b.kind === 'custom' && b.position === 'at_depth')
      .map((b) => ({
        role: b.role,
        depth: Math.max(0, Math.floor(b.depth ?? 4)),
        content: rp((b.content ?? '').trim()).trim(),
      }))
      .filter((b) => b.content.length > 0);
    const customPresetChars = presetBlocks
      .filter((b) => b.enabled && b.kind === 'custom' && b.position !== 'at_depth')
      .reduce((sum, b) => sum + rp((b.content ?? '').trim()).trim().length, 0);
    const nonHistoryEntries = Object.entries(sections).filter(([k]) => k !== 'chat_history');
    const trimmed = ctx.useTokenBudget
      ? trimHistoryByTokenBudget({
          trimmedHistory: ctx.trimmedHistory,
          omittedHistory: ctx.omittedHistory,
          maxInputTokens: resolvePromptInputTokenBudget(apiConfig.maxPromptTokens),
          nonHistoryTokens:
            nonHistoryEntries.reduce((sum, [, arr]) => sum + estimateTokens(arr.join('\n\n')), 0) +
            estimateTokens(
              presetBlocks
                .filter((b) => b.enabled && b.kind === 'custom' && b.position !== 'at_depth')
                .map((b) => rp((b.content ?? '').trim()).trim())
                .join('\n')
            ) +
            atDepthCustom.reduce((sum, b) => sum + estimateTokens(b.content) + 6, 0),
        })
      : trimHistoryByCharBudget({
          trimmedHistory: ctx.trimmedHistory,
          omittedHistory: ctx.omittedHistory,
          maxPromptChars: apiConfig.maxPromptChars,
          nonHistoryChars:
            nonHistoryEntries.reduce((sum, [, arr]) => sum + arr.join('\n\n').length, 0) +
            customPresetChars +
            atDepthCustom.reduce((sum, b) => sum + b.content.length, 0),
        });
    ctx.trimmedHistory = trimmed.trimmedHistory;
    ctx.omittedHistory = trimmed.omittedHistory;
    ctx.omittedCount = trimmed.omittedHistory.length;
    const finalHistory = [...trimmed.trimmedHistory];
    if (atDepthCustom.length > 0) {
      const baseLen = finalHistory.length;
      for (const blk of [...atDepthCustom].sort((a, b) => a.depth - b.depth)) {
        finalHistory.splice(Math.max(0, baseLen - blk.depth), 0, { role: blk.role, content: blk.content });
      }
    }
    ctx.finalHistory = finalHistory;
    let sysBuffer: string[] = [];
    const flushSystem = () => {
      if (sysBuffer.length === 0) return;
      ctx.messages.push({ role: 'system', content: sysBuffer.join('\n\n') });
      sysBuffer = [];
    };
    for (const block of presetBlocks) {
      if (!block.enabled || (block.kind === 'custom' && block.position === 'at_depth')) continue;
      if (block.kind === 'builtin' && block.builtinKey === 'chat_history') {
        flushSystem();
        ctx.messages.push(...finalHistory);
        continue;
      }
      const chunk =
        block.kind === 'builtin' && block.builtinKey
          ? sections[block.builtinKey].join('\n\n').trim()
          : rp((block.content ?? '').trim()).trim();
      if (!chunk) continue;
      if (block.role === 'system') sysBuffer.push(chunk);
      else { flushSystem(); ctx.messages.push({ role: block.role, content: chunk }); }
    }
    flushSystem();
    ctx.estimatedChars = ctx.messages.reduce((sum, m) => sum + m.content.length, 0);
    ctx.estimatedTokens = ctx.messages.reduce((sum, m) => sum + estimateTokens(m.content) + 6, 0);
  },
};

const breakdownStage: PromptStage = {
  id: 'breakdown',
  order: 60,
  run(ctx) {
    const { apiConfig } = ctx.params;
    const sectionStats: PromptSectionStat[] = [];
    for (const block of ctx.presetBlocks) {
      if (!block.enabled || (block.kind === 'builtin' && block.builtinKey === 'chat_history')) continue;
      const isAtDepth = block.kind === 'custom' && block.position === 'at_depth';
      const content =
        block.kind === 'builtin' && block.builtinKey
          ? ctx.sections[block.builtinKey].join('\n\n').trim()
          : ctx.rp((block.content ?? '').trim()).trim();
      if (!content) continue;
      sectionStats.push({
        key: block.kind === 'builtin' && block.builtinKey ? block.builtinKey : `custom:${block.id}`,
        label: block.kind === 'builtin' && block.builtinKey ? SECTION_LABELS[block.builtinKey] : `自定义块：${block.name}`,
        chars: content.length,
        tokens: estimateTokens(content),
        atDepth: isAtDepth || undefined,
      });
    }
    const worldbookUsed =
      ctx.wbUsed +
      (ctx.useTokenBudget
        ? ctx.budgetedEntriesForStats.reduce((sum, e) => sum + estimateTokens(ctx.rp(e.content.trim())) + estimateTokens(e.title) + 6, 0)
        : ctx.budgetedEntriesForStats.reduce((sum, e) => sum + ctx.rp(e.content.trim()).length + e.title.length + 12, 0));
    ctx.breakdown = {
      sections: sectionStats,
      history: {
        chars: ctx.finalHistory.reduce((sum, m) => sum + m.content.length, 0),
        tokens: ctx.finalHistory.reduce((sum, m) => sum + estimateTokens(m.content) + 6, 0),
        kept: ctx.finalHistory.length,
        omitted: ctx.omittedCount,
        fogged: ctx.foggedCount,
        limit: ctx.useTokenBudget
          ? resolvePromptInputTokenBudget(apiConfig.maxPromptTokens)
          : apiConfig.maxPromptChars === 0
            ? Number.POSITIVE_INFINITY
            : Math.max(6000, apiConfig.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS),
      },
      worldbook: {
        used: worldbookUsed,
        budget: ctx.wbBudget,
        matched: ctx.worldbookMatchedCount,
        droppedTitles: ctx.droppedEntryTitles,
      },
      rag: { configured: apiConfig.enableRag !== false, enabled: ctx.ragEnabled, hits: ctx.ragHitCount },
      total: { chars: ctx.estimatedChars, tokens: ctx.estimatedTokens },
      memoryStats: ctx.params.memoryStats,
    };
  },
};

export const DEFAULT_PROMPT_STAGES: readonly PromptStage<PromptPipelineContext>[] = [
  prepareHistoryStage,
  worldbookAndAnchorsStage,
  sectionsStage,
  memoryAndRagStage,
  budgetAndAssembleStage,
  breakdownStage,
];

/** 组装发送给模型的最终 messages 与上下文透视报告 */
export function buildPromptMessages(params: BuildPromptParams): BuiltPromptResult {
  const ctx = createPromptPipelineContext(params);
  runPromptStages(DEFAULT_PROMPT_STAGES, ctx);
  return {
    messages: ctx.messages,
    matchedEntries: ctx.matchedEntries,
    isolatedCount: ctx.isolatedCount,
    foggedCount: ctx.foggedCount,
    speakerNames: ctx.speakerNames,
    sceneMode: ctx.mode,
    omittedCount: ctx.omittedCount,
    estimatedChars: ctx.estimatedChars,
    estimatedTokens: ctx.estimatedTokens,
    budgetMode: ctx.useTokenBudget ? 'tokens' : 'chars',
    breakdown: ctx.breakdown,
  };
}
