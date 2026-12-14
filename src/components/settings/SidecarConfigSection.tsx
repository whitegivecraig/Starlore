import React, { useState } from 'react';
import { ChevronRight, GitBranch } from 'lucide-react';
import type { ApiConfig, LlmProtocol, SidecarConfig, SidecarTaskType } from '../../types/index.ts';
import { fetchAvailableModels, requestChatCompletion } from '../../utils/llmClient.ts';
import { isTauriOrigin } from '../../utils/syncUrl.ts';
import {
  ALL_SIDECAR_TASKS,
  SIDECAR_TASK_LABELS,
  resolveSidecarApiConfig,
} from '../../utils/sidecarClient.ts';
import { Alert, Button, Field, Input, SectionCard, Select, Switch } from '../ui/index.ts';
import { formatModelFetchError } from './modelFetchError.ts';

interface SidecarConfigSectionProps {
  apiConfig: ApiConfig;
  updateApiConfig: (patch: Partial<ApiConfig>) => void;
}

export const SidecarConfigSection: React.FC<SidecarConfigSectionProps> = ({
  apiConfig,
  updateApiConfig,
}) => {
  const [sidecarModels, setSidecarModels] = useState<string[]>([]);
  const [sidecarTesting, setSidecarTesting] = useState(false);
  const [sidecarStatus, setSidecarStatus] = useState<string | null>(null);
  const [sidecarErr, setSidecarErr] = useState<{
    title: string;
    hint: string;
    suggestV1Url?: string;
  } | null>(null);
  const isTauriRuntime = typeof window !== 'undefined' && isTauriOrigin(window.location.origin);

  const sidecar: SidecarConfig = apiConfig.sidecar ?? {
    enabled: false,
    fallbackToPrimary: true,
  };

  const updateSidecar = (patch: Partial<SidecarConfig>) => {
    updateApiConfig({
      sidecar: {
        ...sidecar,
        ...patch,
      },
    });
  };

  const toggleSidecarTask = (task: SidecarTaskType, checked: boolean) => {
    updateSidecar({
      tasks: {
        ...(sidecar.tasks ?? {}),
        [task]: checked,
      },
    });
  };

  const handleFetchSidecarModels = async () => {
    const baseUrl = sidecar.baseUrl?.trim() || apiConfig.baseUrl;
    const apiKey = sidecar.apiKey?.trim() || apiConfig.apiKey;
    setSidecarStatus(null);
    setSidecarErr(null);
    try {
      const list = await fetchAvailableModels(
        baseUrl,
        apiKey,
        apiConfig.proxyUrl,
        apiConfig.proxyToken,
        { protocol: sidecar.baseUrl?.trim() ? undefined : apiConfig.protocol }
      );
      setSidecarModels(list);
      if (!sidecar.model?.trim() && list.length > 0) {
        updateSidecar({ model: list[0] });
      }
      setSidecarStatus(
        list.length > 0 ? `旁路接口返回 ${list.length} 个模型` : '旁路接口已连通，但未返回模型列表'
      );
    } catch (err) {
      setSidecarErr(
        formatModelFetchError(err, { baseUrl, proxyUrl: apiConfig.proxyUrl, isTauri: isTauriRuntime })
      );
    }
  };

  const handleTestSidecar = async () => {
    setSidecarTesting(true);
    setSidecarStatus(null);
    try {
      const resolved = resolveSidecarApiConfig(
        { ...apiConfig, sidecar: { ...sidecar, enabled: true } },
        'summary'
      );
      if (!resolved.usingSidecar) {
        setSidecarStatus('请先填写旁路模型名称或旁路接口地址');
        return;
      }
      const reply = await requestChatCompletion({
        apiConfig: resolved.config,
        messages: [{ role: 'user', content: '请只回复：OK' }],
        temperature: 0,
        maxTokens: 16,
      });
      setSidecarStatus(`旁路模型连通成功（${resolved.config.model}）：${reply.trim().slice(0, 40)}`);
    } catch (err) {
      setSidecarStatus(err instanceof Error ? `旁路测试失败：${err.message}` : '旁路测试失败');
    } finally {
      setSidecarTesting(false);
    }
  };

  return (
    <details
      data-setting-anchor="api-sidecar"
      className="group rounded-xl border border-line bg-surface/40"
      open={sidecar.enabled}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-medium text-fg hover:bg-hover/60">
        <span className="inline-flex items-center gap-2">
          <GitBranch className="h-3.5 w-3.5 text-accent" />
          旁路小模型分流（Sidecar Model）
          {sidecar.enabled && (
            <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] text-accent">
              已启用
            </span>
          )}
        </span>
        <ChevronRight className="h-3.5 w-3.5 text-fg-muted transition-transform group-open:rotate-90" />
      </summary>
      <div className="border-t border-line/60 p-3">
        <SectionCard
          title="旁路小模型配置"
          icon={<GitBranch className="h-3.5 w-3.5 text-accent" />}
        >
          <Switch
            checked={sidecar.enabled}
            onChange={(checked) => updateSidecar({ enabled: checked })}
            label="启用旁路小模型分流"
            description="让主大模型专心写戏，把导演内心独白、长剧情摘要、角色精修、一句话建卡、生图/音色分析等辅助任务分流到低成本或本地小模型。"
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="旁路协议（留空沿用主接口）">
              <Select
                value={sidecar.protocol ?? ''}
                onChange={(e) =>
                  updateSidecar({
                    protocol: (e.target.value || undefined) as LlmProtocol | undefined,
                  })
                }
              >
                <option value="">沿用主接口（或按地址自动识别）</option>
                <option value="openai">OpenAI 兼容</option>
                <option value="anthropic">Anthropic Claude 原生</option>
                <option value="gemini">Google Gemini 原生</option>
              </Select>
            </Field>
            <Field label="旁路 Base URL（留空沿用主接口）">
              <Input
                type="text"
                value={sidecar.baseUrl ?? ''}
                onChange={(e) => updateSidecar({ baseUrl: e.target.value })}
                placeholder="例如 http://127.0.0.1:11434/v1"
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="旁路 API Key（留空沿用主接口）">
              <Input
                type="password"
                value={sidecar.apiKey ?? ''}
                onChange={(e) => updateSidecar({ apiKey: e.target.value })}
                placeholder="本地 Ollama / LM Studio 可留空"
              />
            </Field>
            <Field
              label="旁路模型名称（Model）"
              action={
                <button
                  type="button"
                  onClick={() => void handleFetchSidecarModels()}
                  className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
                >
                  拉取列表
                </button>
              }
            >
              <Input
                type="text"
                value={sidecar.model ?? ''}
                onChange={(e) => updateSidecar({ model: e.target.value })}
                placeholder="如 qwen2.5:7b / gpt-4o-mini / gemini-2.5-flash"
              />
            </Field>
          </div>

          {sidecarModels.length > 0 && (
            <Select
              value={sidecar.model ?? ''}
              onChange={(e) => updateSidecar({ model: e.target.value })}
              aria-label="选择旁路模型"
            >
              <option value="">-- 选择已拉取的旁路模型 --</option>
              {sidecarModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          )}

          <div className="space-y-2 rounded-[var(--radius-control)] border border-line/70 bg-inset/50 p-2.5">
            <div className="text-[11px] font-medium text-fg-muted">分流任务范围</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {ALL_SIDECAR_TASKS.map((task) => {
                const meta = SIDECAR_TASK_LABELS[task];
                const checked = sidecar.tasks?.[task] !== false;
                return (
                  <label
                    key={task}
                    className="flex items-start gap-2 rounded-lg border border-line/60 bg-surface/60 px-2.5 py-2 text-xs cursor-pointer hover:bg-hover/40"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => toggleSidecarTask(task, e.target.checked)}
                      className="mt-0.5 accent-accent"
                    />
                    <span>
                      <span className="block font-medium text-fg">{meta.label}</span>
                      <span className="block text-[11px] text-fg-subtle">{meta.desc}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <Switch
            checked={sidecar.fallbackToPrimary !== false}
            onChange={(checked) => updateSidecar({ fallbackToPrimary: checked })}
            label="旁路失败时自动回退主模型（推荐开启）"
            description="当本地小模型未启动或旁路接口超时时，自动切回主模型完成任务（手动取消除外）。"
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              onClick={() => void handleTestSidecar()}
              disabled={sidecarTesting}
            >
              {sidecarTesting ? '测试中…' : '测试旁路连通性'}
            </Button>
          </div>
          {sidecarStatus && <Alert tone="info">{sidecarStatus}</Alert>}
          {sidecarErr && (
            <Alert tone="warn" title={sidecarErr.title}>
              {sidecarErr.hint}
              {sidecarErr.suggestV1Url && (
                <span className="mt-1 block opacity-80">建议改为 {sidecarErr.suggestV1Url} 后重试。</span>
              )}
            </Alert>
          )}
        </SectionCard>
      </div>
    </details>
  );
};
