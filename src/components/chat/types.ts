import type { ChatMessage } from '../../types/index.ts';
import type { Responder } from '../../utils/promptBuilder.ts';

/** 设置弹窗的分类：放在这里避免设置面板反过来依赖聊天组件 */
export type SettingsTab =
  | 'characters'
  | 'worldbooks'
  | 'personas'
  | 'plot'
  | 'memory'
  | 'preset'
  | 'text'
  | 'api'
  | 'media'
  | 'extensions'
  | 'sync';

/** 记录一次生成请求的入参，失败时可以直接原样重试 */
export interface GenerationAttempt {
  sessionId: string;
  history: ChatMessage[];
  msgId: string;
  addAsSwipe: boolean;
  text: string;
  prefix?: string;
  extraUserTurn?: string;
  responder?: Responder;
}

/** 回复人选择器里的「AI 自行判断」 */
export const AUTO_REPLY = '__auto__';
