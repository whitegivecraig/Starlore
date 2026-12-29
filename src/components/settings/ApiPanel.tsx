import React, { useState } from 'react';
import {
  ChevronRight,
  Clock,
  Cpu,
  FlaskConical,
  RefreshCw,
  Sliders,
  Wallet,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { ApiConfig, LlmProtocol } from '../../types/index.ts';
import {
  DEFAULT_FIRST_TOKEN_TIMEOUT_SEC,
  DEFAULT_IDLE_TIMEOUT_SEC,
  fetchAvailableModelsDetailed,
  isLocalBaseUrl,
  resolveProxiedRequest,
} from '../../utils/llmClient.ts';
import { resolveProtocol } from '../../utils/llmProtocols.ts';
import {
  currencySymbol,
  fetchBalance,
  formatBalanceTime,
  normalizeBalanceError,
} from '../../utils/balanceClient.ts';
import { isTauriOrigin } from '../../utils/syncUrl.ts';
import { ApiConnectionProbe } from './ApiConnectionProbe.tsx';
import { ApiSecretField } from './ApiSecretField.tsx';
import { CollapsibleCard } from './CollapsibleCard.tsx';
import {
  Alert,
  Button,
  Field,
  Input,
  Range,
  SectionCard,
  Select,
  Switch,
} from '../ui/index.ts';
import { SetupWizard } from './SetupWizard.tsx';
import { shouldAutoOpenSetupWizard } from './setupWizardState.ts';
import { ScenePresetPicker } from './ScenePresetPicker.tsx';
import { SidecarConfigSection } from './SidecarConfigSection.tsx';
import { ApiAdvancedSection } from './ApiAdvancedSection.tsx';
import { ApiProfileBar } from './ApiProfileBar.tsx';
import { PricingPanel } from './PricingPanel.tsx';
import { buildModelFetchSuccess, formatModelFetchError, shouldShowDevLocalProxy } from './modelFetchError.ts';
import {
  describeSamplingFields,
  resolveAntiRepeatLevel,
} from '../../utils/samplingProfile.ts';

const API_PRESETS: Array<{ label: string; protocol: LlmProtocol; baseUrl: string; model: string }> = [
  { label: 'LM Studio', protocol: 'openai', baseUrl: 'http://127.0.0.1:1234/v1', model: '' },
  { label: 'Ollama', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', model: '' },
  { label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { label: '通义千问', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat' },
  { label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Claude 原生', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514' },
  { label: 'Gemini 原生', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
];

export const ApiPanel: React.FC<{ autoProbe?: boolean; autoWizard?: boolean }> = ({
  autoProbe = false,
  autoWizard = false,
}) => {
  const {
    apiConfig,
    balance: storedBalance,
    setBalance,
    updateApiConfig,
    createApiProfile,
    selectApiProfile,
    renameCurrentApiProfile,
    removeApiProfile,
  } = useAppStore();
  const [modelState, setModelState] = useState<{ baseUrl: string; list: string[] }>({
    baseUrl: '',
    list: [],
  });
  const [loadingModels, setLoadingModels] = useState(false);
  const [statusState, setStatusState] = useState<{ baseUrl: string; text: string } | null>(null);
  const [errState, setErrState] = useState<{
    baseUrl: string;
    message: string;
    hint?: string;
  } | null>(null);
  const [modelErrState, setModelErrState] = useState<{
    baseUrl: string;
    title: string;
    hint: string;
    suggestV1Url?: string;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  // 从教程 / 横幅直达「接口连接」时首帧即展开向导，避免懒加载面板挂载后二次重排导致锚点滚动偏移
  const [wizardOpen, setWizardOpen] = useState(
    () => autoWizard || shouldAutoOpenSetupWizard(apiConfig)
  );

  // 模型列表与状态提示按接口地址归属：切换配置档后旧接口的列表不会串到新接口
  const models = modelState.baseUrl === apiConfig.baseUrl ? modelState.list : [];
  const statusMsg =
    statusState && statusState.baseUrl === apiConfig.baseUrl ? statusState.text : null;

  // 余额只对查询时的那个接口有效，切换接口后不再展示
  const balance =
    storedBalance && storedBalance.baseUrl === apiConfig.baseUrl ? storedBalance : null;
  const balanceErr = errState && errState.baseUrl === apiConfig.baseUrl ? errState : null;
  // 拉取模型的报错同样按接口归属，切换配置档后旧接口的提示不会串过来
  const modelErr = modelErrState && modelErrState.baseUrl === apiConfig.baseUrl ? modelErrState : null;
  const isTauriRuntime = typeof window !== 'undefined' && isTauriOrigin(window.location.origin);
  const devProxyVisible = shouldShowDevLocalProxy({
    isDev: import.meta.env.DEV,
    origin: typeof window !== 'undefined' ? window.location.origin : undefined,
  });

  const handleCheckBalance = async () => {
    const baseUrl = apiConfig.baseUrl;
    setChecking(true);
    setErrState(null);
    try {
      const res = await fetchBalance({ apiConfig });
      setBalance(res);
    } catch (err) {
      const normalized = normalizeBalanceError(err);
      setErrState({ baseUrl, message: normalized.message, hint: normalized.hint });
    } finally {
      setChecking(false);
    }
  };

  const handleFetchModels = async (overrideBaseUrl?: string) => {
    const baseUrl = overrideBaseUrl?.trim() || apiConfig.baseUrl;
    setLoadingModels(true);
    setStatusState(null);
    setModelErrState(null);
    try {
      const detail = await fetchAvailableModelsDetailed(baseUrl, apiConfig.apiKey, {
        protocol: apiConfig.protocol,
        resolveRequest: (b, p, h) => resolveProxiedRequest(b, p, h, apiConfig.proxyUrl, apiConfig.proxyToken),
      });
      const out = buildModelFetchSuccess({ ...detail, baseUrl, currentModel: apiConfig.model });
      setModelState({ baseUrl: out.effectiveBaseUrl, list: detail.models });
      if (Object.keys(out.patch).length > 0) updateApiConfig(out.patch);
      setStatusState({ baseUrl: out.effectiveBaseUrl, text: out.statusText });
    } catch (err) {
      const info = formatModelFetchError(err, {
        baseUrl,
        proxyUrl: apiConfig.proxyUrl,
        isTauri: isTauriRuntime,
      });
      setModelErrState({ baseUrl, ...info });
    } finally {
      setLoadingModels(false);
    }
  };

  /** 一键改用建议的 /v1 地址：先落库再按新地址重试，绕开闭包里的旧 baseUrl */
  const retryWithV1Url = (url?: string) => {
    if (!url) return;
    updateApiConfig({ baseUrl: url });
    setModelErrState(null);
    void handleFetchModels(url);
  };

  return (
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-2 xl:items-start">
      {wizardOpen && (
        <div className="space-y-3 xl:col-span-2">
          <SetupWizard
            onApply={(patch, message) => {
              updateApiConfig(patch);
              setStatusState({ baseUrl: patch.baseUrl ?? apiConfig.baseUrl, text: message });
              setErrState(null);
              setWizardOpen(false);
            }}
          />
          <SectionCard
            title="场景与硬件一键预设"
            icon={<Cpu className="h-3.5 w-3.5 text-accent" />}
          >
            <ScenePresetPicker />
          </SectionCard>
        </div>
      )}
      {/* ── 接口连接 ─────────────────────────────────────── */}
      <div data-setting-anchor="api-connection">
      <SectionCard
        title="接口连接"
        icon={<Cpu className="h-3.5 w-3.5 text-accent" />}
        aside={
          !wizardOpen ? (
            <button
              type="button"
              onClick={() => setWizardOpen(true)}
              className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
            >
              快速接入向导
            </button>
          ) : undefined
        }
      >
        <ApiProfileBar
          config={apiConfig}
          onSwitch={selectApiProfile}
          onCreate={createApiProfile}
          onRename={renameCurrentApiProfile}
          onDelete={removeApiProfile}
        />

        <div>
          <span className="mb-1.5 block text-[11px] text-fg-muted">常用接口快速填入</span>
          <div className="flex flex-wrap gap-1.5">
            {API_PRESETS.map((preset) => (
              <Button
                key={preset.label}
                size="xs"
                onClick={() =>
                  updateApiConfig({
                    protocol: preset.protocol,
                    baseUrl: preset.baseUrl,
                    model: preset.model,
                  })
                }
              >
                {preset.label}
              </Button>
            ))}
          </div>
        </div>

        <Field
          label="接口协议"
          hint="大多数本地服务与中转站选 OpenAI 兼容即可；直连 Claude（支持 Prompt Caching）或 Gemini 官方接口可切换原生协议。"
        >
          <Select
            value={resolveProtocol(apiConfig)}
            onChange={(e) => updateApiConfig({ protocol: e.target.value as LlmProtocol })}
            aria-label="选择接口协议"
          >
            <option value="openai">OpenAI 兼容（/chat/completions）</option>
            <option value="anthropic">Anthropic Claude 原生（/messages + 缓存）</option>
            <option value="gemini">Google Gemini 原生（:streamGenerateContent）</option>
          </Select>
        </Field>

        <Field
          label="API Base URL"
          hint={
            isLocalBaseUrl(apiConfig.baseUrl) ? (
              <span className="text-warn-fg">
                本地服务要允许跨域：LM Studio → Developer 页勾选 <b>Enable CORS</b>；Ollama 需设{' '}
                <code>OLLAMA_ORIGINS=*</code> 后重启。模型名留空会自动识别。
              </span>
            ) : (
              <span>
                支持填中转站地址（如 https://xxx/v1）；误填完整 /chat/completions 也会自动识别。
              </span>
            )
          }
        >
          <Input
            type="url"
            value={apiConfig.baseUrl}
            onChange={(e) => updateApiConfig({ baseUrl: e.target.value })}
            placeholder="https://api.openai.com/v1"
          />
        </Field>

        {!isLocalBaseUrl(apiConfig.baseUrl) && (
          <>
            <Field
              label="CORS 跨域代理（可选）"
              hint={
                devProxyVisible
                  ? '遇到「连不上接口 / 跨域拦截」时填写：本地 dev/preview 可点右侧填入 /__llm_proxy，或填你的 Worker / sync-relay/llm-proxy 地址。'
                  : '遇到「连不上接口 / 跨域拦截」时填写：桌面端与公网静态站没有内置 /__llm_proxy，请填自己的 Worker 或 sync-relay/llm-proxy 地址。'
              }
              action={
                <div className="flex items-center gap-2">
                  {devProxyVisible && (
                    <button
                      type="button"
                      onClick={() => updateApiConfig({ proxyUrl: '/__llm_proxy' })}
                      className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
                    >
                      用本地代理
                    </button>
                  )}
                  {apiConfig.syncRelayUrl?.trim() && (
                    <button
                      type="button"
                      onClick={() =>
                        updateApiConfig({
                          proxyUrl: `${apiConfig.syncRelayUrl!.trim().replace(/\/+$/, '')}/llm-proxy`,
                        })
                      }
                      className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
                    >
                      复用同步中转
                    </button>
                  )}
                </div>
              }
            >
              <Input
                type="text"
                value={apiConfig.proxyUrl ?? ''}
                onChange={(e) => updateApiConfig({ proxyUrl: e.target.value })}
                placeholder="留空直连；如 /__llm_proxy 或 https://xxx.workers.dev"
              />
            </Field>
            <Field
              label="CORS 代理访问令牌（可选）"
              hint="仅自托管 Worker / 代理要求令牌时填写；直连固定上游 Worker 或使用动态代理时都会通过请求头发送。"
            >
              <ApiSecretField value={apiConfig.proxyToken ?? ''} onChange={(v) => updateApiConfig({ proxyToken: v })} placeholder="与服务端 PROXY_AUTH_TOKEN 保持一致" ariaLabel="CORS 代理访问令牌" />
            </Field>
          </>
        )}

        <Field label="API Key（仅保存在本地浏览器）">
          <ApiSecretField value={apiConfig.apiKey} onChange={(v) => updateApiConfig({ apiKey: v })} placeholder="sk-...（留空时可先使用本地演示模式）" ariaLabel="API Key" />
        </Field>

        <Field
          label="模型名称（Model）"
          action={
            <button
              type="button"
              onClick={() => void handleFetchModels()}
              disabled={loadingModels}
              className="flex shrink-0 items-center gap-1 rounded px-1 py-1 text-[11px] text-accent hover:underline disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${loadingModels ? 'animate-spin' : ''}`} />
              拉取模型列表
            </button>
          }
        >
          <Input
            type="text"
            value={apiConfig.model}
            onChange={(e) => updateApiConfig({ model: e.target.value })}
            placeholder="留空会自动识别，或填 qwen3.5-9b / gpt-4o-mini"
          />
        </Field>

        {models.length > 0 && (
          <Select
            value={apiConfig.model}
            onChange={(e) => updateApiConfig({ model: e.target.value })}
            aria-label="从已拉取的模型中选择"
          >
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        )}

        {statusMsg && <Alert tone="info">{statusMsg}</Alert>}
        {modelErr && (
          <Alert
            tone="warn"
            title={modelErr.title}
            action={
              modelErr.suggestV1Url && (
                <Button
                  size="xs"
                  variant="accent-soft"
                  onClick={() => retryWithV1Url(modelErr.suggestV1Url)}
                >
                  改为 /v1 并重试
                </Button>
              )
            }
          >
            {modelErr.hint}
          </Alert>
        )}
        <ApiConnectionProbe apiConfig={apiConfig} isTauri={isTauriRuntime} autoRun={autoProbe} onApplyBaseUrl={(url) => updateApiConfig({ baseUrl: url })} />
      </SectionCard>
      </div>

      {/* ── 常用生成与预算参数（直接可见） ───────────────────── */}
      <CollapsibleCard
        title="常用生成与上下文预算"
        icon={<Sliders className="h-3.5 w-3.5" />}
        summary={`温度 ${apiConfig.temperature} · 窗口 ${apiConfig.contextWindow} · 上限 ${apiConfig.maxTokens}`}
        anchor="api-generation"
        defaultOpenDesktop
      >
          <div>
            <span className="mb-1.5 block text-[11px] text-fg-muted">采样风格一键预设</span>
            <div className="flex flex-wrap gap-1.5">
              {([
                { label: '细腻剧情', title: '均衡温度与低重复惩罚，适合日常长篇对话', patch: { temperature: 0.75, topP: 0.9, minP: 0.05, antiRepeat: 'mild', disableThinking: true } },
                { label: '严谨跑团', title: '低随机性，适合 TRPG 规则判定与逻辑推理', patch: { temperature: 0.4, topP: 0.85, minP: 0.08, antiRepeat: 'mild', disableThinking: false } },
                { label: '脑洞发散', title: '高创意度，适合开放式奇想与戏剧冲突', patch: { temperature: 1.05, topP: 0.95, minP: 0.03, antiRepeat: 'strong', disableThinking: true } },
                { label: '极速省流', title: '关闭思考并收紧上下文与单次回复长度，降低首字延迟与费用', patch: { temperature: 0.7, maxTokens: 1024, contextWindow: 14, disableThinking: true } },
              ] as const).map((preset) => (
                <Button
                  key={preset.label}
                  size="xs"
                  title={preset.title}
                  onClick={() => updateApiConfig(preset.patch)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={`创意度 (${apiConfig.temperature})`}>
              <Range
                min="0"
                max="1.5"
                step="0.05"
                value={apiConfig.temperature}
                onChange={(e) => updateApiConfig({ temperature: parseFloat(e.target.value) })}
              />
            </Field>
            <Field label="抗复读强度">
              <div className="flex flex-wrap gap-1.5">
                {([{ key: 'off', label: '关' }, { key: 'mild', label: '温和' }, { key: 'strong', label: '强' }] as const).map((item) => (
                  <Button
                    key={item.key}
                    size="xs"
                    variant={
                      resolveAntiRepeatLevel(apiConfig) === item.key ? 'primary' : 'secondary'
                    }
                    onClick={() => updateApiConfig({ antiRepeat: item.key })}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </Field>
            <Field label="采样后端" hint="自动识别猜错时手动指定">
              <Select
                value={apiConfig.samplerBackend ?? 'auto'}
                onChange={(e) =>
                  updateApiConfig({
                    samplerBackend: e.target.value as NonNullable<ApiConfig['samplerBackend']>,
                  })
                }
              >
                <option value="auto">自动识别</option>
                <option value="llamacpp">llama.cpp</option>
                <option value="lmstudio">LM Studio</option>
                <option value="ollama">Ollama</option>
                <option value="vllm">vLLM / TGI</option>
                <option value="generic">云端 / 通用</option>
              </Select>
            </Field>
            <Field label="每次回复字数">
              <Select value={String(apiConfig.replyLengthChars ?? 0)} onChange={(e) => { const c = parseInt(e.target.value, 10) || 0; const m = c > 0 ? Math.ceil(c * 1.8) : 0; updateApiConfig({ replyLengthChars: c > 0 ? c : undefined, ...(m > apiConfig.maxTokens ? { maxTokens: Math.min(8192, m) } : {}) }); }}>
                {[[0, '不限制（自由发挥）'], [180, '简短（约 130–180 字）'], [350, '适中（约 250–350 字）'], [700, '长文（约 500–700 字）'], [1200, '超长（约 860–1200 字）']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
            </Field>
            <Field label="最大回复 Token">
              <Input type="number" min={128} max={8192} value={apiConfig.maxTokens} onChange={(e) => updateApiConfig({ maxTokens: parseInt(e.target.value, 10) || 1024 })} className="py-1.5" />
            </Field>
            <Field label="上下文消息数">
              <Input
                type="number"
                min={4}
                max={100}
                value={apiConfig.contextWindow}
                onChange={(e) =>
                  updateApiConfig({ contextWindow: parseInt(e.target.value, 10) || 20 })
                }
                className="py-1.5"
              />
            </Field>
            <Field label="重生成保留候选数（Swipe）">
              <Select
                value={String(apiConfig.maxSwipes ?? 1)}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  updateApiConfig({ maxSwipes: Number.isFinite(n) && n >= 0 ? n : 1 });
                }}
              >
                <option value="1">1 条（默认，直接覆盖）</option>
                <option value="2">最多 2 条（可左右切换）</option>
                <option value="3">最多 3 条（可左右切换）</option>
                <option value="5">最多 5 条（可左右切换）</option>
                <option value="0">不限制（每次重抽都保留）</option>
              </Select>
            </Field>
          </div>
          {(() => {
            const info = describeSamplingFields(apiConfig);
            const sent = info.fields.length > 0 ? `实际发送 ${info.fields.join(' / ')}` : '云端只发标准字段';
            return (
              <p className="text-[11px] leading-relaxed text-fg-subtle">
                抗复读按后端自动换字段：{info.label}（{sent}）。小模型开始复读时先用「强」；{info.warning ? ` ${info.warning}` : ''}
              </p>
            );
          })()}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="总提示词字数上限（0=不限）">
              <Input
                type="number"
                min={0}
                max={200000}
                step={1000}
                value={apiConfig.maxPromptChars ?? 24000}
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10);
                  updateApiConfig({
                    maxPromptChars: Number.isFinite(raw) && raw >= 0 ? raw : 24000,
                  });
                }}
                className="py-1.5"
              />
            </Field>
            <Field label="世界书字数预算（0=不限）">
              <Input
                type="number"
                min={0}
                max={50000}
                step={400}
                value={apiConfig.worldbookBudget ?? 3600}
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10);
                  updateApiConfig({
                    worldbookBudget: Number.isFinite(raw) && raw >= 0 ? raw : 3600,
                  });
                }}
                className="py-1.5"
              />
            </Field>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line/80 bg-inset/60 p-3 space-y-2.5">
            <div className="text-[11px] font-medium text-fg">流式等待上限</div>
            <p className="text-[11px] leading-relaxed text-fg-subtle">
              核显/低配跑本地模型时，加载模型加长提示词预填充常常超过一分钟，等不到首字就来这里放宽。填 0 表示一直等，只靠手动停止。
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field
                label="首字等待上限（秒，0=不限）"
                hint="从发出请求到收到第一个字（含思考过程）的最长等待。"
              >
                <Input
                  type="number"
                  min={0}
                  max={3600}
                  step={30}
                  value={apiConfig.firstTokenTimeoutSec ?? DEFAULT_FIRST_TOKEN_TIMEOUT_SEC}
                  onChange={(e) => {
                    const raw = parseInt(e.target.value, 10);
                    updateApiConfig({ firstTokenTimeoutSec: Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_FIRST_TOKEN_TIMEOUT_SEC });
                  }}
                  className="py-1.5"
                />
              </Field>
              <Field
                label="字间空闲上限（秒，0=不限）"
                hint="已经开始出字后，两个字之间允许的最长间隔；超时只停下当前这一轮，已写出的内容会保留。"
              >
                <Input
                  type="number"
                  min={0}
                  max={1800}
                  step={15}
                  value={apiConfig.idleTimeoutSec ?? DEFAULT_IDLE_TIMEOUT_SEC}
                  onChange={(e) => {
                    const raw = parseInt(e.target.value, 10);
                    updateApiConfig({ idleTimeoutSec: Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_IDLE_TIMEOUT_SEC });
                  }}
                  className="py-1.5"
                />
              </Field>
            </div>
          </div>

          <div className="rounded-[var(--radius-control)] border border-line/80 bg-inset/60 p-3 space-y-2.5">
            <Switch
              checked={apiConfig.experimentalTokenBudget === true}
              onChange={(checked) => updateApiConfig({ experimentalTokenBudget: checked })}
              label={<span className="inline-flex items-center gap-1.5"><FlaskConical className="h-3.5 w-3.5 text-warning" /><span>[实验性] 精确 Token 预算与世界书竞价截断</span></span>}
              description="开启后将改用中英混合 Token 估算器，并按条目优先级/信息密度竞价裁剪世界书（替代上方字符数预算）。实际效果仍在验证中，可随时切回。"
            />
            {apiConfig.experimentalTokenBudget === true && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 pt-1">
                <Field label="输入 Token 上限（0=不限）">
                  <Input
                    type="number"
                    min={0}
                    max={128000}
                    step={512}
                    value={apiConfig.maxPromptTokens ?? 8192}
                    onChange={(e) => {
                      const raw = parseInt(e.target.value, 10);
                      updateApiConfig({
                        maxPromptTokens: Number.isFinite(raw) && raw >= 0 ? raw : 8192,
                      });
                    }}
                    className="py-1.5"
                  />
                </Field>
                <Field label="世界书 Token 预算（0=不限）">
                  <Input
                    type="number"
                    min={0}
                    max={32000}
                    step={200}
                    value={apiConfig.worldbookTokenBudget ?? 1800}
                    onChange={(e) => {
                      const raw = parseInt(e.target.value, 10);
                      updateApiConfig({
                        worldbookTokenBudget: Number.isFinite(raw) && raw >= 0 ? raw : 1800,
                      });
                    }}
                    className="py-1.5"
                  />
                </Field>
              </div>
            )}
          </div>
      </CollapsibleCard>

      {/* ── 并列：旁路小模型分流 + 进阶参数与自动化 ───────────── */}
      <SidecarConfigSection apiConfig={apiConfig} updateApiConfig={updateApiConfig} />
      <ApiAdvancedSection apiConfig={apiConfig} updateApiConfig={updateApiConfig} />

      {/* ── 账户余额 + 峰谷定价：合并成一卡，置底 ────────────── */}
      <details
        className="group rounded-xl border border-line bg-surface/40 xl:col-span-2"
        data-setting-anchor="api-balance"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-xs font-medium text-fg hover:bg-hover/60 rounded-xl">
          <span className="inline-flex items-center gap-2">
            <Wallet className="h-3.5 w-3.5 text-success" />
            账户余额与峰谷定价
          </span>
          <ChevronRight className="h-3.5 w-3.5 text-fg-muted transition-transform group-open:rotate-90" />
        </summary>
        <div className="border-t border-line/60 p-3">
          <div className="grid gap-3 lg:grid-cols-2">
          <SectionCard
            title="账户余额"
            icon={<Wallet className="h-3.5 w-3.5 text-success" />}
            aside={
              <Button
                size="xs"
                variant="success"
                icon={<RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />}
            loading={checking}
            onClick={() => void handleCheckBalance()}
          >
            {checking ? '查询中…' : '查询余额'}
          </Button>
        }
      >
        {isLocalBaseUrl(apiConfig.baseUrl) && (
          <p className="text-[11px] leading-relaxed text-fg-subtle">
            当前指向本地推理服务，没有账户余额的概念；切换到云端 API（DeepSeek / OpenRouter /
            Moonshot 等）后再查询。
          </p>
        )}

        {balance && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
              {balance.items.map((item, i) => (
                <div
                  key={`${item.label}-${i}`}
                  className="rounded-lg border border-success-line bg-success-soft px-2.5 py-1.5"
                >
                  <div className="text-[11px] text-success-fg opacity-80">{item.label}</div>
                  <div className="text-sm font-semibold text-success-fg tabular-nums">
                    {currencySymbol(item.currency)}
                    {item.amount}
                  </div>
                </div>
              ))}
            </div>
            <div className="break-all text-[11px] leading-relaxed text-fg-subtle">
              {balance.provider} · {balance.endpoint.replace(/^https?:\/\//, '')} ·{' '}
              {formatBalanceTime(balance.checkedAt)}查询
            </div>
            {balance.note && (
              <div className="text-[11px] leading-relaxed text-warn-fg">{balance.note}</div>
            )}
            {balance.raw && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowRaw((v) => !v)}
                  className="text-[11px] text-fg-subtle hover:text-fg cursor-pointer"
                >
                  {showRaw ? '收起原始返回' : '查看原始返回'}
                </button>
                {showRaw && (
                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-inset p-2 text-[11px] text-fg-muted">
                    {balance.raw}
                  </pre>
                )}
              </div>
            )}
          </div>
        )}

        {balanceErr && (
          <Alert tone="warn">
            {balanceErr.message}
            {balanceErr.hint && <span className="mt-1 block opacity-80">{balanceErr.hint}</span>}
          </Alert>
        )}

        {!balance && !balanceErr && !isLocalBaseUrl(apiConfig.baseUrl) && (
          <p className="text-[11px] leading-relaxed text-fg-subtle">
            自动识别服务商（DeepSeek / OpenRouter / Moonshot / 硅基流动 / OpenAI）并查询剩余额度。
          </p>
        )}

        <details className="pt-1">
          <summary className="cursor-pointer select-none text-[11px] text-fg-muted hover:text-fg">
            自定义余额接口（可选）
          </summary>
          <div className="mt-2 space-y-1.5">
            <Input
              type="url"
              value={apiConfig.balanceUrl || ''}
              onChange={(e) => updateApiConfig({ balanceUrl: e.target.value })}
              placeholder="https://api.example.com/v1/user/balance"
            />
            <p className="text-[11px] leading-relaxed text-fg-subtle">
              填了就用这个地址查（带 Authorization: Bearer），返回 JSON 里像余额的数值字段会自动列出来；留空按厂商自动识别。
            </p>
          </div>
        </details>
      </SectionCard>
          <SectionCard title="峰谷定价" icon={<Clock className="h-3.5 w-3.5 text-accent" />}>
            <PricingPanel embedded apiConfig={apiConfig} />
          </SectionCard>
          </div>
        </div>
      </details>
    </div>
  );
};
