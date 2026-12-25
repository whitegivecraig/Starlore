import type { ApiConfig } from '../../types/index.ts';
import { isLocalBaseUrl } from '../../utils/llmClient.ts';

/** 快速接入向导的默认展开条件：未填 Key 且不是本机地址（首次使用云端接口） */
export function shouldAutoOpenSetupWizard(
  apiConfig: Pick<ApiConfig, 'apiKey' | 'baseUrl'>
): boolean {
  return !apiConfig.apiKey.trim() && !isLocalBaseUrl(apiConfig.baseUrl);
}
