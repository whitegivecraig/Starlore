import React, { useState } from 'react';
import { Cpu, KeyRound, Sparkles, Wifi } from 'lucide-react';
import type { ApiConfig, LlmProtocol } from '../../types/index.ts';
import { fetchAvailableModels } from '../../utils/llmClient.ts';
import { Alert, Button, SectionCard } from '../ui/index.ts';

interface SetupWizardProps {
  onApply: (patch: Partial<ApiConfig>, message: string) => void;
}

const BYOK_TEMPLATES: Array<{
  label: string;
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
}> = [
  { label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '硅基流动', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-72B-Instruct' },
  { label: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { label: 'Gemini 原生', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  { label: 'Claude 原生', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514' },
];

export const SetupWizard: React.FC<SetupWizardProps> = ({ onApply }) => {
  const [probing, setProbing] = useState<'lmstudio' | 'ollama' | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  const probeLocal = async (target: 'lmstudio' | 'ollama') => {
    const baseUrl =
      target === 'lmstudio' ? 'http://127.0.0.1:1234/v1' : 'http://127.0.0.1:11434/v1';
    const label = target === 'lmstudio' ? 'LM Studio' : 'Ollama';
    setProbing(target);
    setProbeError(null);
    try {
      const models = await fetchAvailableModels(baseUrl, '');
      const picked =
        models.find((m) => /qwen/i.test(m)) ?? models[0] ?? '';
      onApply(
        { protocol: 'openai', baseUrl, apiKey: '', model: picked },
        picked
          ? `已连上本机 ${label}，自动选中模型：${picked}`
          : `已连上本机 ${label}（未发现已加载模型，请先在 ${label} 中加载模型）`
      );
    } catch {
      setProbeError(
        `未检测到本机 ${label}（${baseUrl}）。请确认已启动服务并开启 CORS（LM Studio 勾选 Enable CORS；Ollama 设置 OLLAMA_ORIGINS=*）。`
      );
    } finally {
      setProbing(null);
    }
  };

  return (
    <SectionCard
      title="快速接入向导（纯本地 / 自带 Key）"
      icon={<Sparkles className="h-4 w-4 text-accent" />}
    >
      <p className="text-[11px] leading-relaxed text-fg-muted">
        星语剧场为纯前端本地运行，不代持或分发任何公共 API Key；请任选以下方式接入你自己的模型：
      </p>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="space-y-2 rounded-xl border border-line bg-inset/60 p-3">
          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
            <Cpu className="h-3.5 w-3.5 text-success" />
            路线 A · 本机免费推理
          </div>
          <p className="text-[11px] leading-relaxed text-fg-muted">
            数据完全不出本机，零费用、无审查。点击自动探测本机运行中的服务：
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="success"
              icon={<Wifi className="h-3 w-3" />}
              loading={probing === 'lmstudio'}
              onClick={() => void probeLocal('lmstudio')}
            >
              探测 LM Studio
            </Button>
            <Button
              size="xs"
              icon={<Wifi className="h-3 w-3" />}
              loading={probing === 'ollama'}
              onClick={() => void probeLocal('ollama')}
            >
              探测 Ollama
            </Button>
          </div>
        </div>

        <div className="space-y-2 rounded-xl border border-line bg-inset/60 p-3">
          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
            <KeyRound className="h-3.5 w-3.5 text-accent" />
            路线 B · 自带 Key（BYOK）
          </div>
          <p className="text-[11px] leading-relaxed text-fg-muted">
            选好官方接口模板后，在下方「API Key」栏粘贴你自己在官网申请的密钥即可：
          </p>
          <div className="flex flex-wrap gap-1">
            {BYOK_TEMPLATES.map((tpl) => (
              <Button
                key={tpl.label}
                size="xs"
                onClick={() =>
                  onApply(
                    {
                      protocol: tpl.protocol,
                      baseUrl: tpl.baseUrl,
                      model: tpl.model,
                    },
                    `已填入 ${tpl.label} 接口模板，请在下方填入你的 API Key`
                  )
                }
              >
                {tpl.label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {probeError && <Alert tone="warn">{probeError}</Alert>}
    </SectionCard>
  );
};
