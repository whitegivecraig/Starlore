import React, { useState } from 'react';
import {
  ChevronRight,
  Cpu,
  RefreshCw,
  Sliders,
  Wallet,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { DEFAULT_API_CONFIG } from '../../data/presets';
import type { LlmProtocol } from '../../types';
import { fetchAvailableModels, isLocalBaseUrl } from '../../utils/llmClient';
import { resolveProtocol } from '../../utils/llmProtocols';
import {
  currencySymbol,
  fetchBalance,
  formatBalanceTime,
  normalizeBalanceError,
} from '../../utils/balanceClient';
import {
  Alert,
  Button,
  Field,
  Input,
  Range,
  SectionCard,
  Select,
  Switch,
  Textarea,
} from '../ui';

const API_PRESETS: Array<{
  label: string;
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
}> = [
  { label: 'LM Studio', protocol: 'openai', baseUrl: 'http://127.0.0.1:1234/v1', model: '' },
  { label: 'Ollama', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', model: '' },
  { label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  {
    label: 'Claude 原生',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
  },
  {
    label: 'Gemini 原生',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
  },
];

export const ApiPanel: React.FC = () => {
  const {
    apiConfig,
    balance: storedBalance,
    setBalance,
    updateApiConfig,
  } = useAppStore();
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errState, setErrState] = useState<{
    baseUrl: string;
    message: string;
    hint?: string;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [showRaw, setShowRaw] = useState(false);

  // 余额只对查询时的那个接口有效，切换接口后不再展示
  const balance =
    storedBalance && storedBalance.baseUrl === apiConfig.baseUrl ? storedBalance : null;
  const balanceErr = errState && errState.baseUrl === apiConfig.baseUrl ? errState : null;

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

  const handleFetchModels = async () => {
    setLoadingModels(true);
    setStatusMsg(null);
    try {
      const list = await fetchAvailableModels(
        apiConfig.baseUrl,
        apiConfig.apiKey,
        apiConfig.proxyUrl
      );
      setModels(list);
      if (!apiConfig.model.trim() && list.length > 0) {
        const picked = list.find((id) => /qwen/i.test(id)) ?? list[0];
        updateApiConfig({ model: picked });
        setStatusMsg(`已连接，自动选用「${picked}」`);
        return;
      }
      setStatusMsg(
        list.length > 0 ? `成功获取 ${list.length} 个可用模型` : '接口连接成功，但未返回模型列表'
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '拉取模型失败');
    } finally {
      setLoadingModels(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* ── 接口连接 ─────────────────────────────────────── */}
      <SectionCard title="接口连接" icon={<Cpu className="h-3.5 w-3.5 text-accent" />}>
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
            ) : undefined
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
          <Field
            label="CORS 跨域代理（可选）"
            hint="遇到「连不上接口 / 跨域拦截」时填写：本地 dev/preview 可点右侧填入 /__llm_proxy，或填你的 Worker / sync-relay/llm-proxy 地址。"
            action={
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => updateApiConfig({ proxyUrl: '/__llm_proxy' })}
                  className="text-[11px] text-accent hover:underline cursor-pointer"
                >
                  用本地代理
                </button>
                {apiConfig.syncRelayUrl?.trim() && (
                  <button
                    type="button"
                    onClick={() =>
                      updateApiConfig({
                        proxyUrl: `${apiConfig.syncRelayUrl!.trim().replace(/\/+$/, '')}/llm-proxy`,
                      })
                    }
                    className="text-[11px] text-accent hover:underline cursor-pointer"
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
        )}

        <Field label="API Key（仅保存在本地浏览器）">
          <Input
            type="password"
            value={apiConfig.apiKey}
            onChange={(e) => updateApiConfig({ apiKey: e.target.value })}
            placeholder="sk-...（留空时可先使用本地演示模式）"
          />
        </Field>

        <Field
          label="模型名称（Model）"
          action={
            <button
              type="button"
              onClick={() => void handleFetchModels()}
              disabled={loadingModels}
              className="flex shrink-0 items-center gap-1 text-[11px] text-accent hover:underline disabled:opacity-50 cursor-pointer"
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
      </SectionCard>

      {/* ── 账户余额（默认折叠） ─────────────────────────── */}
      <details className="group rounded-xl border border-line bg-surface/40">
        <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-xs font-medium text-fg hover:bg-hover/60 rounded-xl">
          <span className="inline-flex items-center gap-2">
            <Wallet className="h-3.5 w-3.5 text-success" />
            账户余额查询
          </span>
          <ChevronRight className="h-3.5 w-3.5 text-fg-muted transition-transform group-open:rotate-90" />
        </summary>
        <div className="border-t border-line/60 p-3">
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
                  <div className="text-[10px] text-success-fg opacity-80">{item.label}</div>
                  <div className="text-sm font-semibold text-success-fg tabular-nums">
                    {currencySymbol(item.currency)}
                    {item.amount}
                  </div>
                </div>
              ))}
            </div>
            <div className="break-all text-[10px] leading-relaxed text-fg-subtle">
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
                  className="text-[10px] text-fg-subtle hover:text-fg cursor-pointer"
                >
                  {showRaw ? '收起原始返回' : '查看原始返回'}
                </button>
                {showRaw && (
                  <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-inset p-2 text-[10px] text-fg-muted">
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
            <p className="text-[10px] leading-relaxed text-fg-subtle">
              填了就用这个地址查（带 Authorization: Bearer），返回 JSON 里像余额的数值字段会自动列出来；留空按厂商自动识别。
            </p>
          </div>
        </details>
      </SectionCard>
        </div>
      </details>

      {/* ── 生成参数与自动化（默认折叠） ───────────────────── */}
      <details className="group rounded-xl border border-line bg-surface/40">
        <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-xs font-medium text-fg hover:bg-hover/60 rounded-xl">
          <span className="inline-flex items-center gap-2">
            <Sliders className="h-3.5 w-3.5 text-accent" />
            高级参数与自动化（采样 / 自动优化 / 导演指令）
          </span>
          <ChevronRight className="h-3.5 w-3.5 text-fg-muted transition-transform group-open:rotate-90" />
        </summary>
        <div className="border-t border-line/60 p-3">
      <SectionCard title="生成参数" icon={<Sliders className="h-3.5 w-3.5 text-accent" />}>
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
          <Field label="最大回复 Token">
            <Input
              type="number"
              min={128}
              max={8192}
              value={apiConfig.maxTokens}
              onChange={(e) =>
                updateApiConfig({ maxTokens: parseInt(e.target.value, 10) || 1024 })
              }
              className="py-1.5"
            />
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
        </div>

        {/* 抗抽风采样：中文句子里蹦英文脏 token 时调这里 */}
        <details className="rounded-[var(--radius-control)] border border-line bg-inset px-3 py-2">
          <summary className="cursor-pointer select-none text-xs text-fg">
            高级采样（中英混杂 / 脏 token 调优）
          </summary>
          <div className="space-y-3 pt-3">
            <p className="text-[11px] leading-relaxed text-fg-subtle">
              本地小模型偶尔会在中文里蹦出孤立英文词（如「Tell 出来」「笑 pocket 一下」），
              本质是长尾低概率 token 被抽中，Q4 量化会加剧这一点。压低创意度 + 截断长尾通常能解决。
              min_p 与重复惩罚只对本地服务发送，云端接口不会收到不支持的字段。
            </p>
            <Field label={`top_p 核采样 (${apiConfig.topP ?? 0.9})`}>
              <Range
                min="0.5"
                max="1"
                step="0.05"
                value={apiConfig.topP ?? 0.9}
                onChange={(e) => updateApiConfig({ topP: parseFloat(e.target.value) })}
              />
            </Field>
            <Field label={`min_p 长尾阈值 (${apiConfig.minP ?? 0.05})`}>
              <Range
                min="0"
                max="0.2"
                step="0.01"
                value={apiConfig.minP ?? 0.05}
                onChange={(e) => updateApiConfig({ minP: parseFloat(e.target.value) })}
              />
            </Field>
            <Field label={`重复惩罚 (${apiConfig.repetitionPenalty ?? 1.05})`}>
              <Range
                min="1"
                max="1.3"
                step="0.01"
                value={apiConfig.repetitionPenalty ?? 1.05}
                onChange={(e) => updateApiConfig({ repetitionPenalty: parseFloat(e.target.value) })}
              />
            </Field>
            <Button
              size="xs"
              onClick={() =>
                updateApiConfig({
                  temperature: DEFAULT_API_CONFIG.temperature,
                  topP: DEFAULT_API_CONFIG.topP,
                  minP: DEFAULT_API_CONFIG.minP,
                  repetitionPenalty: DEFAULT_API_CONFIG.repetitionPenalty,
                })
              }
            >
              恢复推荐值（温度 0.75 / top_p 0.9 / min_p 0.05）
            </Button>
          </div>
        </details>

        <Switch
          checked={apiConfig.disableThinking !== false}
          onChange={(checked) => updateApiConfig({ disableThinking: checked })}
          label="关闭模型思考（推荐本地推理开启）"
          description="思考型模型会先跑几百 token 的推理再开口，首字要等好几秒。关掉后直接出正文。"
        />

        <Switch
          checked={apiConfig.autoCast !== false}
          onChange={(checked) => updateApiConfig({ autoCast: checked })}
          label="剧情自动登场人物（推荐开启）"
          description="模型会按剧情需要自然引入新人物，并在聊天里自动登记成角色卡，挂到当前存档的「登场人物」里。关掉后回到「只有主角 + 我的面具」的经典模式。"
        />

        <Switch
          checked={apiConfig.autoRefineCards !== false}
          onChange={(checked) => updateApiConfig({ autoRefineCards: checked })}
          label="自动优化角色卡（推荐开启）"
          description="空闲一段时间后，若上次优化以来又发生了新对话，就自动微调角色卡；剧情累积较长时也会主动优化，保持人物连贯。只改性格细节、口吻、当前场景与外观，不动姓名、头像和开场白。打字、生成中、打开设置时都会暂停。"
        />

        {apiConfig.autoRefineCards !== false && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={`空闲多久后优化（${apiConfig.autoRefineIdleMinutes ?? 2} 分钟）`}>
              <Range
                min="1"
                max="15"
                step="1"
                value={apiConfig.autoRefineIdleMinutes ?? 2}
                onChange={(e) =>
                  updateApiConfig({ autoRefineIdleMinutes: parseInt(e.target.value, 10) || 2 })
                }
              />
            </Field>
            <Field label={`累计多少条新消息后优化（${apiConfig.autoRefineMessageThreshold ?? 16} 条）`}>
              <Range
                min="6"
                max="60"
                step="2"
                value={apiConfig.autoRefineMessageThreshold ?? 16}
                onChange={(e) =>
                  updateApiConfig({
                    autoRefineMessageThreshold: parseInt(e.target.value, 10) || 16,
                  })
                }
              />
            </Field>
          </div>
        )}

        <Switch
          checked={apiConfig.autoSummary !== false}
          onChange={(checked) => updateApiConfig({ autoSummary: checked })}
          label="长剧情自动总结（推荐开启）"
          description="剧情攒够一定对话后，在空闲时把旧摘要与新剧情合并成长期记忆，随每次生成一起带上，防止人设漂移和早期设定被上下文裁剪丢掉。失败会静默跳过，不会打断聊天。"
        />

        {apiConfig.autoSummary !== false && (
          <Field
            label={`累计多少条新消息后总结（${apiConfig.autoSummaryMessages ?? 30} 条）`}
            hint="建议 20~50。太短会频繁调用模型，太长则丢失早期细节。"
          >
            <Range
              min="8"
              max="120"
              step="2"
              value={apiConfig.autoSummaryMessages ?? 30}
              onChange={(e) =>
                updateApiConfig({
                  autoSummaryMessages: parseInt(e.target.value, 10) || 30,
                })
              }
            />
          </Field>
        )}

        <Field label="全局导演系统指令（System Directive）">
          <Textarea
            rows={4}
            value={apiConfig.systemDirective}
            onChange={(e) => updateApiConfig({ systemDirective: e.target.value })}
          />
        </Field>
      </SectionCard>
        </div>
      </details>
    </div>
  );
};
