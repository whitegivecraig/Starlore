import React, { useEffect, useState } from 'react';
import { Wifi } from 'lucide-react';
import type { ApiConfig } from '../../types/index.ts';
import { Alert, Button } from '../ui/index.ts';
import { testApiConnection, type ApiConnectionTestResult } from './apiConnectionTest.ts';

interface ApiConnectionProbeProps {
  apiConfig: ApiConfig;
  isTauri: boolean;
  onApplyBaseUrl: (url: string) => void;
  /** 从连接类报错卡片「检查接口连接」直达时自动跑一次探测（仍可手动重测） */
  autoRun?: boolean;
}

/**
 * 中转站真实对话连通性检测按钮 + 诊断结果卡（独立子组件，避免膨胀 ApiPanel）。
 */
export const ApiConnectionProbe: React.FC<ApiConnectionProbeProps> = ({
  apiConfig,
  isTauri,
  onApplyBaseUrl,
  autoRun = false,
}) => {
  const [testing, setTesting] = useState(false);
  const [state, setState] = useState<{ baseUrl: string; result: ApiConnectionTestResult } | null>(null);
  const result = state && state.baseUrl === apiConfig.baseUrl ? state.result : null;

  const runProbe = async (overrideUrl?: string) => {
    const baseUrl = overrideUrl?.trim() || apiConfig.baseUrl;
    setTesting(true);
    setState(null);
    try {
      const res = await testApiConnection({ ...apiConfig, baseUrl }, { isTauri });
      setState({ baseUrl, result: res });
    } finally {
      setTesting(false);
    }
  };

  // 自动探测只随 autoRun 变化触发一次；StrictMode 下卸载清理计时器、重挂载后再触发，不会重复跑
  useEffect(() => {
    if (!autoRun) return;
    const timer = window.setTimeout(() => { void runProbe(); }, 120);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-fg-subtle">
          不确定中转站是否能发消息？点右侧直接做一次 16 token 真对话测试
        </span>
        <Button
          size="xs"
          variant="accent-soft"
          loading={testing}
          icon={<Wifi className="h-3 w-3" />}
          onClick={() => void runProbe()}
        >
          {testing ? '测试中…' : '测试对话连接'}
        </Button>
      </div>
      {result && (
        <Alert
          tone={result.ok ? 'success' : 'warn'}
          title={result.title}
          action={
            result.suggestV1Url && (
              <Button
                size="xs"
                variant="accent-soft"
                onClick={() => {
                  const next = result.suggestV1Url!;
                  onApplyBaseUrl(next);
                  void runProbe(next);
                }}
              >
                改为 /v1 并重测
              </Button>
            )
          }
        >
          {result.detail}
        </Alert>
      )}
    </div>
  );
};
