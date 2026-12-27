import { useCallback, useMemo } from 'react';
import type { ChatMessage } from '../../types/index.ts';
import { applyTextRules, type TextRule } from '../../utils/regexRules.ts';
import { replacePlaceholders } from '../../utils/promptBuilder.ts';
import { stripNpcMarkers } from '../../utils/npcCast.ts';
import { stripPlotProgress } from '../../utils/plotPlan.ts';
import { stripStreamingVariableTags } from '../../utils/macroEngine.ts';

// 按消息对象引用缓存清洗后的展示文本：未变化的历史消息在打字/流式时 O(1) 命中，不重复跑正则
const msgDisplayCache = new WeakMap<ChatMessage, { key: string; text: string }>();

interface UseMessageDisplayOptions {
  /** 开场白消息 id：按当前面具重新渲染称呼 */
  openingId: string | null;
  characterName: string;
  openingName: string;
  textRules: TextRule[];
}

/**
 * 展示层正文清洗：剥掉登记标记与流式变量标签、按面具重渲染开场白、应用正文替换规则。
 * 只影响显示，不改存档原文。
 */
export function useMessageDisplay({
  openingId,
  characterName,
  openingName,
  textRules,
}: UseMessageDisplayOptions) {
  const displayRuleKey = useMemo(
    () =>
      `${openingId ?? ''}|${characterName}|${openingName}|${textRules
        .map((r) => `${r.id}:${r.enabled}:${r.find}:${r.replace}:${r.isRegex}`)
        .join(';')}`,
    [openingId, characterName, openingName, textRules]
  );

  const displayOf = useCallback(
    (msg: ChatMessage, depth?: number): string => {
      const cacheKey = depth === undefined ? displayRuleKey : `${displayRuleKey}|d=${depth}`;
      const cached = msgDisplayCache.get(msg);
      if (cached && cached.key === cacheKey) return cached.text;
      // 开场白按当前面具重新渲染，保证界面与发给模型的称呼一致
      const raw =
        msg.id === openingId && msg.rawContent
          ? replacePlaceholders(msg.rawContent, characterName, openingName)
          : msg.content;
      // 登记标记是给程序看的，流式过程中会逐字出现，展示层再兜底剥一次
      const cleaned =
        msg.role === 'user'
          ? raw
          : stripStreamingVariableTags(stripPlotProgress(stripNpcMarkers(raw)));
      const result =
        textRules.length > 0
          ? applyTextRules(cleaned, textRules, {
              target: 'display',
              placement: msg.role === 'user' ? 1 : 2,
              depth,
              charName: characterName,
              userName: openingName,
            })
          : cleaned;
      msgDisplayCache.set(msg, { key: cacheKey, text: result });
      return result;
    },
    [displayRuleKey, openingId, characterName, openingName, textRules]
  );

  return { displayOf, displayRuleKey };
}
