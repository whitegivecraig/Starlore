import type { SettingsTabId } from './agentWorkbench/types.ts';

/**
 * AI 管家「推荐开启」清单：按当前配置算出还能开启的实用功能。
 *
 * 纯函数、可单测。只列「现在没开、开了就有感」的项目，已开启的不再出现；
 * 全部开好时返回空数组，UI 显示「都开好了」。
 */

export interface FeatureRecommendationInput {
  /** 接口地址是否已填（决定能不能真的聊天） */
  apiConfigured: boolean;
  /** 自动摘要（长对话防丢剧情） */
  autoSummary: boolean;
  /** 空闲时自动优化角色卡 */
  autoRefineCards: boolean;
  /** 新回复自动朗读 */
  autoRead: boolean;
  /** 已启用的正文排版规则数 */
  textRuleCount: number;
  /** 世界书数量 */
  worldbookCount: number;
}

export type RecommendationAction =
  | { kind: 'settings'; tab: SettingsTabId; label: string }
  | { kind: 'toggle_api'; key: 'autoSummary' | 'autoRefineCards'; label: string }
  | { kind: 'toggle_media_voice_auto_read'; label: string }
  | { kind: 'apply_default_text_rules'; label: string };

export interface FeatureRecommendation {
  id: string;
  title: string;
  reason: string;
  /** 数字越小越优先；UI 最多展示前 4 条 */
  priority: number;
  action: RecommendationAction;
}

export const RECOMMENDATION_LIMIT = 4;

export function buildFeatureRecommendations(
  input: FeatureRecommendationInput
): FeatureRecommendation[] {
  const list: FeatureRecommendation[] = [];

  if (!input.apiConfigured) {
    list.push({
      id: 'api-connection',
      title: '先接一个模型',
      reason:
        '还没填接口地址：聊天无法生成回复，AI 管家也只能离线查手册。本地 LM Studio / Ollama 与云端中转都支持。',
      priority: 10,
      action: { kind: 'settings', tab: 'api', label: '去配置接口' },
    });
  }

  if (input.textRuleCount === 0) {
    list.push({
      id: 'text-rules',
      title: '加两条正文排版规则',
      reason: '把「」统一成中文引号、连续波浪号转成破折号，顺带清掉 [DEBUG] 之类的调试标记，每条都能单独开关。',
      priority: 20,
      action: { kind: 'apply_default_text_rules', label: '一键添加' },
    });
  }

  if (!input.autoSummary) {
    list.push({
      id: 'auto-summary',
      title: '开启自动摘要',
      reason:
        '消息变多后旧剧情会滑出上下文。自动摘要会把聊过的要点压成短传保留，长线跑团不容易丢线索。',
      priority: 30,
      action: { kind: 'toggle_api', key: 'autoSummary', label: '开启' },
    });
  }

  if (!input.autoRefineCards) {
    list.push({
      id: 'auto-refine-cards',
      title: '空闲时自动优化角色卡',
      reason: '你停下几分钟后，AI 会按聊天反馈悄悄补全卡片细节；改坏了可以在设置里关掉。',
      priority: 40,
      action: { kind: 'toggle_api', key: 'autoRefineCards', label: '开启' },
    });
  }

  if (input.worldbookCount === 0) {
    list.push({
      id: 'worldbook',
      title: '导入一套世界书',
      reason: '世界书决定「什么场合注入什么设定」，没有它 AI 只能靠角色卡硬扛，容易自相矛盾。',
      priority: 50,
      action: { kind: 'settings', tab: 'characters', label: '去示例库看看' },
    });
  }

  if (!input.autoRead) {
    list.push({
      id: 'voice-auto-read',
      title: '开启自动朗读',
      reason: '新回复自动用浏览器语音读出来，忙的时候也能「听剧」；想安静可随时关掉。',
      priority: 60,
      action: { kind: 'toggle_media_voice_auto_read', label: '开启' },
    });
  }

  return list.sort((a, b) => a.priority - b.priority).slice(0, RECOMMENDATION_LIMIT);
}
