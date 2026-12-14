import React, { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  MEDIA_VENDORS,
  defaultModelFor,
  effectiveVendor,
  fetchVendorModels,
  modelsFor,
  vendorById,
  type MediaKind,
} from '../../utils/mediaProviders.ts';
import { useAppConfig } from '../../store/useAppStore.ts';
import { isTauriOrigin } from '../../utils/syncUrl.ts';
import { Alert, Button, Field, Input, Select } from '../ui/index.ts';
import { formatModelFetchError } from './modelFetchError.ts';

const KIND_LABEL: Record<MediaKind, string> = {
  image: '生图',
  tts: '语音合成',
  stt: '语音识别',
};

const KIND_MODEL_HINT: Record<MediaKind, string> = {
  image: 'gpt-image-1 / cogview-4 / Kwai-Kolors/Kolors',
  tts: 'gpt-4o-mini-tts / glm-tts',
  stt: 'whisper-1 / glm-asr-2512',
};

interface MediaEndpointFieldsProps {
  kind: MediaKind;
  /** 文本模型的接口，用来解析「跟随文本接口」并复用 Key */
  textBaseUrl: string;
  textApiKey: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  onChange: (patch: { baseUrl?: string; apiKey?: string; model?: string }) => void;
}

/**
 * 一套「供应商 → Base URL / Key → 模型」的字段：
 * 选厂商自动填地址、自动列出该厂商真实的模型，模型从输入框变成下拉，
 * 认不出的中转站还能拉一次 /models 再筛。
 */
export const MediaEndpointFields: React.FC<MediaEndpointFieldsProps> = ({
  kind,
  textBaseUrl,
  textApiKey,
  baseUrl,
  apiKey,
  model,
  onChange,
}) => {
  const [fetched, setFetched] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState(false);
  const { apiConfig } = useAppConfig();
  const isTauriRuntime = typeof window !== 'undefined' && isTauriOrigin(window.location.origin);

  const following = !baseUrl.trim();
  const vendor = effectiveVendor(baseUrl, textBaseUrl);
  const textVendor = effectiveVendor('', textBaseUrl);
  const selectValue = following ? 'follow' : vendor?.id ?? 'custom';
  const catalog = modelsFor(vendor, kind);

  const options = useMemo(() => {
    const list = [...catalog, ...fetched];
    return Array.from(new Set(list.filter(Boolean)));
  }, [catalog, fetched]);

  const modelInList = options.includes(model);
  const useManual = manual || options.length === 0;

  const pickVendor = (value: string) => {
    setMessage(null);
    setFailed(false);
    // 换厂商后上一次拉到的模型不再适用，避免两家的清单混在一起
    setFetched([]);
    if (value === 'follow') {
      const next = defaultModelFor(textVendor, kind);
      onChange({ baseUrl: '', model: next });
      return;
    }
    if (value === 'custom') {
      // 自定义时把跟随的地址复制过来，方便直接改，而不是留一个空框
      const seed = baseUrl.trim() || textBaseUrl || 'https://api.openai.com/v1';
      onChange({ baseUrl: seed, model: model || '' });
      return;
    }
    const picked = vendorById(value);
    if (!picked) return;
    onChange({ baseUrl: picked.baseUrl, model: defaultModelFor(picked, kind) });
  };

  const handleFetch = async () => {
    setLoading(true);
    setMessage(null);
    setFailed(false);
    try {
      const res = await fetchVendorModels({
        baseUrl: baseUrl.trim() || textBaseUrl,
        apiKey: apiKey.trim() || textApiKey,
        kind,
        proxyUrl: apiConfig.proxyUrl,
        proxyToken: apiConfig.proxyToken,
      });
      setFetched(res.models);
      if (!model && res.models[0]) onChange({ model: res.models[0] });
      setMessage(
        res.filtered
          ? `拉到 ${res.models.length} 个${KIND_LABEL[kind]}模型`
          : `接口返回 ${res.total} 个模型，没有按类型标注，已全部列出`
      );
    } catch (err) {
      setFailed(true);
      const info = formatModelFetchError(err, {
        baseUrl: baseUrl.trim() || textBaseUrl,
        isTauri: isTauriRuntime,
      });
      setMessage(
        info.suggestV1Url
          ? `${info.title}：${info.hint}；建议改为 ${info.suggestV1Url} 后重试`
          : `${info.title}：${info.hint}`
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Field
        label={`${KIND_LABEL[kind]}供应商`}
        hint={
          following && textVendor
            ? `跟随文本接口时按「${textVendor.label}」的模型清单给选项`
            : undefined
        }
      >
        <Select value={selectValue} onChange={(e) => pickVendor(e.target.value)}>
          <option value="follow">
            跟随文本接口{textVendor ? `（${textVendor.label}）` : ''}
          </option>
          {MEDIA_VENDORS.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
          <option value="custom">自定义 / 中转站</option>
        </Select>
      </Field>

      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Base URL（留空复用文本接口）">
          <Input
            type="url"
            value={baseUrl}
            onChange={(e) => onChange({ baseUrl: e.target.value })}
            placeholder={textBaseUrl || 'https://api.openai.com/v1'}
          />
        </Field>
        <Field label="API Key（留空复用文本 Key）">
          <Input
            type="password"
            value={apiKey}
            onChange={(e) => onChange({ apiKey: e.target.value })}
            placeholder="sk-..."
          />
        </Field>
      </div>

      <Field
        label={`${KIND_LABEL[kind]}模型${model ? '' : ' *'}`}
        action={
          <button
            type="button"
            onClick={() => void handleFetch()}
            disabled={loading}
            className="flex shrink-0 items-center gap-1 text-[11px] text-accent hover:underline disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            {loading ? '拉取中…' : '从接口拉取'}
          </button>
        }
      >
        {useManual ? (
          <Input
            type="text"
            value={model}
            onChange={(e) => onChange({ model: e.target.value })}
            placeholder={KIND_MODEL_HINT[kind]}
          />
        ) : (
          <Select value={model} onChange={(e) => onChange({ model: e.target.value })}>
            <option value="">选择模型…</option>
            {model && !modelInList && <option value={model}>{model}（当前）</option>}
            {options.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        )}
        <div className="mt-1 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setManual((v) => !v)}
            className="text-[11px] text-fg-subtle hover:text-fg cursor-pointer"
          >
            {useManual ? '改回下拉选择' : '手动填写模型名'}
          </button>
          {options.length > 0 && (
            <span className="text-[11px] text-fg-subtle">共 {options.length} 个可选</span>
          )}
        </div>
      </Field>

      {vendor?.notes?.[kind] && (
        <p className="text-[11px] leading-relaxed text-fg-subtle">{vendor.notes[kind]}</p>
      )}

      {vendor && catalog.length > 0 && model && !modelInList && (
        <Alert tone="warn">
          当前接口是「{vendor.label}」，但模型还是 {model}。点这里换成{' '}
          <Button
            size="xs"
            variant="accent-soft"
            className="ml-1"
            onClick={() => onChange({ model: catalog[0] })}
          >
            {catalog[0]}
          </Button>
        </Alert>
      )}

      {message && (
        <p className={`text-[11px] leading-relaxed ${failed ? 'text-warn-fg' : 'text-success-fg'}`}>
          {message}
        </p>
      )}
    </>
  );
};
