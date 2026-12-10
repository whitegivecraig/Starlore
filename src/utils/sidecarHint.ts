/** 对话达到该轮数（每轮按 2 条消息折算）且未配置旁路模型时，温和推荐绑定旁路小模型 */
export const SIDECAR_HINT_MIN_TURNS = 30;

export type SidecarHintReason = 'auto-summary' | 'long-chat';

export function getSidecarHintReason(params: {
  demoMode: boolean;
  sidecarEnabled?: boolean;
  autoSummary?: boolean;
  messageCount: number;
  dismissed: boolean;
}): SidecarHintReason | null {
  if (params.demoMode) return null;
  if (params.sidecarEnabled) return null;
  if (params.dismissed) return null;
  if (Math.floor(params.messageCount / 2) < SIDECAR_HINT_MIN_TURNS) return null;
  return params.autoSummary === true ? 'auto-summary' : 'long-chat';
}
