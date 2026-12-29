import React, { useEffect, useState } from 'react';
import {
  AudioLines,
  ImagePlus,
  Loader2,
  Mic,
  Monitor,
  RefreshCw,
  Smartphone,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { useSpeech } from '../../hooks/useSpeech.ts';
import {
  readBackdropConfig,
  trySaveBackdropConfig,
  type BackdropConfig,
} from '../../utils/backdropPrefs.ts';
import { blobToDataUrl, compressDataUrl } from '../../utils/imageTools.ts';
import {
  estimateImageBytes,
  imageReady,
  listBrowserVoices,
  sttReady,
} from '../../utils/mediaClient.ts';
import {
  Alert,
  Badge,
  Button,
  Field,
  Input,
  Range,
  SectionCard,
  Select,
  Switch,
  Textarea,
} from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import {
  AMBIENT_KINDS,
  AMBIENT_LABELS,
  ambientPlayer,
  readAmbientPrefs,
  resolveAmbientGain,
  saveAmbientPrefs,
  type AmbientPrefs,
} from '../../utils/bgmPlayer.ts';
import { MediaEndpointFields } from './MediaEndpointFields.tsx';
import { OPENAI_VOICES, effectiveVendor } from '../../utils/mediaProviders.ts';

const SAMPLE_TEXT =
  '晚风从半开的窗子吹进来，带着雨后泥土的味道。她抬起头，轻轻笑了一下：“你终于来了。”';

const StatusBadge: React.FC<{ ready: boolean }> = ({ ready }) => (
  <Badge tone={ready ? 'success' : 'neutral'}>{ready ? '已就绪' : '待配置'}</Badge>
);

export const MediaPanel: React.FC = () => {
  const { apiConfig, mediaConfig, updateMediaConfig, sessions, clearAllImages } = useAppStore();
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [backdrop, setBackdrop] = useState<BackdropConfig>(() => readBackdropConfig());
  const [backdropBusy, setBackdropBusy] = useState<'landscapeUrl' | 'portraitUrl' | 'fallbackUrl' | null>(null);
  const [backdropErr, setBackdropErr] = useState<string | null>(null);
  const [ambient, setAmbient] = useState<AmbientPrefs>(() => readAmbientPrefs());

  /** 环境声景与 BGM 分开控制：改完立刻生效，聊天页会同步跟随 */
  const applyAmbient = (patch: Partial<AmbientPrefs>) => {
    const next = saveAmbientPrefs(patch);
    setAmbient(next);
    if (!next.enabled) {
      ambientPlayer.stop(300);
      return;
    }
    ambientPlayer.play(next.kind, {
      volume: resolveAmbientGain(next.kindVolume, next.masterVolume),
      fadeMs: 600,
    });
  };

  const updateBackdrop = (patch: Partial<BackdropConfig>) => {
    setBackdrop((prev) => {
      const { config, persisted } = trySaveBackdropConfig({ ...prev, ...patch });
      if (!persisted) {
        setBackdropErr('浏览器本地存储空间已满，背景仅在本次会话生效；可改用图片 URL 或清理旧配图后重试。');
      } else {
        setBackdropErr(null);
      }
      return config;
    });
  };

  const handleUploadBackdrop = async (
    slot: 'landscapeUrl' | 'portraitUrl' | 'fallbackUrl',
    file?: File | null
  ) => {
    if (!file) return;
    setBackdropErr(null);
    setBackdropBusy(slot);
    try {
      const raw = await blobToDataUrl(file);
      const maxEdge = slot === 'portraitUrl' ? 1440 : 1600;
      const compressed = await compressDataUrl(raw, maxEdge);
      updateBackdrop({ [slot]: compressed });
    } catch (err) {
      setBackdropErr(err instanceof Error ? err.message : '导入背景素材失败');
    } finally {
      setBackdropBusy(null);
    }
  };
  const { speak, stop, speakingId, loadingId, error: speechError } = useSpeech(
    mediaConfig,
    apiConfig
  );

  // 换厂商后音色清单也跟着变：智谱是 tongtong 这类中文音色，OpenAI 是 alloy 那一套
  const ttsVendor = effectiveVendor(mediaConfig.voice.ttsBaseUrl, apiConfig.baseUrl);
  const ttsVoices = ttsVendor?.voices ?? [];

  // Chrome 的系统语音是异步加载的，先取一次再监听 voiceschanged
  useEffect(() => {
    const refresh = () => setVoices(listBrowserVoices());
    refresh();
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.addEventListener('voiceschanged', refresh);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', refresh);
  }, []);

  const imageUsage = sessions.reduce(
    (sum, session) =>
      sum +
      session.messages.reduce(
        (bytes, message) => bytes + (message.image ? estimateImageBytes(message.image.url) : 0),
        0
      ),
    0
  );
  const imageCount = sessions.reduce(
    (count, session) => count + session.messages.filter((message) => message.image).length,
    0
  );

  const testVoice = () => {
    if (speakingId === 'preview' || loadingId === 'preview') {
      stop();
      return;
    }
    void speak({ id: 'preview', text: SAMPLE_TEXT });
  };

  const isPreviewBusy = loadingId === 'preview';
  const isPreviewPlaying = speakingId === 'preview';

  return (
    <div className="space-y-3">
      {/* ── 场景生图 ─────────────────────────────────────── */}
      <SectionCard
        title="场景生图"
        icon={<ImagePlus className="h-3.5 w-3.5 text-art" />}
        aside={<StatusBadge ready={imageReady(mediaConfig.image)} />}
      >
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          走 OpenAI 兼容的 <code>/images/generations</code>。在聊天里点消息下方的图片按钮，
          会自动读角色卡与这段正文来定镜头。Base URL / Key 留空时复用上面的文本模型接口。
        </p>

        <Switch
          checked={mediaConfig.image.autoPrompt}
          onChange={(checked) => updateMediaConfig({ image: { autoPrompt: checked } })}
          label="AI 自动分镜"
          description="配图前让文本模型先读角色卡、世界观与这段剧情，自己判断景别、构图与光线，再写出提示词；关掉就只把「外观 + 正文」拼在一起。"
        />

        <MediaEndpointFields
          kind="image"
          textBaseUrl={apiConfig.baseUrl}
          textApiKey={apiConfig.apiKey}
          baseUrl={mediaConfig.image.baseUrl}
          apiKey={mediaConfig.image.apiKey}
          model={mediaConfig.image.model}
          onChange={(patch) => updateMediaConfig({ image: patch })}
        />

        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="默认尺寸">
            <Select
              value={mediaConfig.image.size}
              onChange={(e) => updateMediaConfig({ image: { size: e.target.value } })}
            >
              <option value="1024x1024">方形 1024×1024</option>
              <option value="832x1216">竖构图 832×1216</option>
              <option value="1216x832">横构图 1216×832</option>
              <option value="512x512">小图 512×512</option>
            </Select>
          </Field>
          <Field label="入库最长边（省空间）">
            <Select
              value={String(mediaConfig.image.maxEdge ?? 768)}
              onChange={(e) =>
                updateMediaConfig({ image: { maxEdge: parseInt(e.target.value, 10) } })
              }
            >
              <option value="512">512px（最省）</option>
              <option value="768">768px（推荐）</option>
              <option value="1024">1024px（清晰）</option>
            </Select>
          </Field>
        </div>

        <Field
          label="统一画风前缀"
          hint="会拼在每条提示词最前面，保证整场剧情画风统一。写英文对 SDXL 系更稳。"
        >
          <Textarea
            rows={2}
            value={mediaConfig.image.stylePrompt}
            onChange={(e) => updateMediaConfig({ image: { stylePrompt: e.target.value } })}
          />
        </Field>
      </SectionCard>

      {/* ── 朗读 ─────────────────────────────────────────── */}
      <SectionCard
        title="朗读（TTS）"
        icon={<Volume2 className="h-3.5 w-3.5 text-info" />}
        aside={
          <Button
            size="xs"
            variant="info"
            onClick={testVoice}
            icon={
              isPreviewBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Volume2 className="h-3 w-3" />
              )
            }
          >
            {isPreviewPlaying ? '停止' : '试听'}
          </Button>
        }
      >
        <Switch
          checked={mediaConfig.voice.autoFromCard}
          onChange={(checked) => updateMediaConfig({ voice: { autoFromCard: checked } })}
          label="按角色卡推断音色与语气"
          description="每个角色第一次朗读前，先读一遍角色卡判断性别、年龄感、语速与情绪，挑最接近的音色并写一段演绎提示；结果存进角色卡，卡片不改就不再重算。"
        />

        <div className="grid grid-cols-2 gap-1.5">
          {[
            { value: 'browser' as const, label: '系统语音（免费）' },
            { value: 'openai' as const, label: 'OpenAI 兼容接口' },
          ].map((option) => {
            const active = mediaConfig.voice.ttsProvider === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => updateMediaConfig({ voice: { ttsProvider: option.value } })}
                className={cn(
                  'rounded-lg border px-2.5 py-1.5 text-xs transition-colors cursor-pointer',
                  active
                    ? 'border-info-line bg-info-soft text-info-fg'
                    : 'border-line bg-inset text-fg-muted hover:text-fg'
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        {mediaConfig.voice.ttsProvider === 'browser' ? (
          <div className="space-y-2">
            <Field
              label="系统音色"
              action={
                <button
                  type="button"
                  onClick={() => setVoices(listBrowserVoices())}
                  className="flex shrink-0 items-center gap-1 text-[11px] text-accent hover:underline cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" /> 刷新
                </button>
              }
            >
              <Select
                value={mediaConfig.voice.ttsVoice}
                onChange={(e) => updateMediaConfig({ voice: { ttsVoice: e.target.value } })}
              >
                <option value="">自动（按角色卡挑性别与年龄最接近的）</option>
                {voices.map((v) => (
                  <option key={`${v.name}-${v.lang}`} value={v.name}>
                    {v.name}（{v.lang}）
                  </option>
                ))}
              </Select>
            </Field>
            {voices.length === 0 && (
              <Alert tone="warn">
                还没读到系统语音：Windows 可在「设置 → 时间和语言 → 语音」里添加中文语音包；Chrome
                首次加载会稍慢，点「刷新」再试。
              </Alert>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <MediaEndpointFields
              kind="tts"
              textBaseUrl={apiConfig.baseUrl}
              textApiKey={apiConfig.apiKey}
              baseUrl={mediaConfig.voice.ttsBaseUrl}
              apiKey={mediaConfig.voice.ttsApiKey}
              model={mediaConfig.voice.ttsModel}
              onChange={(patch) =>
                updateMediaConfig({
                  voice: {
                    ttsBaseUrl: patch.baseUrl ?? mediaConfig.voice.ttsBaseUrl,
                    ttsApiKey: patch.apiKey ?? mediaConfig.voice.ttsApiKey,
                    ttsModel: patch.model ?? mediaConfig.voice.ttsModel,
                  },
                })
              }
            />

            <Field label="默认音色" hint="留空则由角色卡推断">
              {ttsVoices.length > 0 ? (
                <Select
                  value={mediaConfig.voice.ttsVoice}
                  onChange={(e) => updateMediaConfig({ voice: { ttsVoice: e.target.value } })}
                >
                  <option value="">留空按角色卡推断</option>
                  {mediaConfig.voice.ttsVoice &&
                    !ttsVoices.includes(mediaConfig.voice.ttsVoice) && (
                      <option value={mediaConfig.voice.ttsVoice}>
                        {mediaConfig.voice.ttsVoice}（当前）
                      </option>
                    )}
                  {ttsVoices.map((v) => {
                    const label = ttsVendor?.voiceLabels?.[v];
                    return (
                      <option key={v} value={v}>
                        {label ? `${label} · ${v}` : v}
                      </option>
                    );
                  })}
                </Select>
              ) : (
                <>
                  <Input
                    type="text"
                    list="openai-voice-names"
                    value={mediaConfig.voice.ttsVoice}
                    onChange={(e) => updateMediaConfig({ voice: { ttsVoice: e.target.value } })}
                    placeholder="留空按角色卡推断"
                  />
                  <datalist id="openai-voice-names">
                    {OPENAI_VOICES.map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>

            <p className="text-[11px] leading-relaxed text-fg-subtle">
              角色卡里的「音色」优先于这里的默认音色；换厂商时会自动把 OpenAI 的音色名翻成该厂商的
              音色（智谱用 tongtong 这类中文音色）。演绎提示只有 gpt-4o-mini-tts
              这类支持 Instructions 的模型会照做。
            </p>
          </div>
        )}

        <Field
          label={`语速 ${mediaConfig.voice.ttsSpeed.toFixed(2)}×`}
          aside={
            ttsVendor?.id === 'zhipu' || ttsVendor?.id === 'volc'
              ? `${ttsVendor.label}没有语速参数，对当前厂商无效`
              : '按角色卡推断时以推断值为准'
          }
        >
          <Range
            min="0.5"
            max="1.8"
            step="0.05"
            value={mediaConfig.voice.ttsSpeed}
            onChange={(e) => updateMediaConfig({ voice: { ttsSpeed: parseFloat(e.target.value) } })}
          />
        </Field>

        <Switch
          checked={mediaConfig.voice.autoRead}
          onChange={(checked) => updateMediaConfig({ voice: { autoRead: checked } })}
          label="新回复自动朗读"
          description="生成完自动念出来，边听边翻。也可以在顶栏用小喇叭随时开关。系统语音默认需要页面有过交互，如果被浏览器拦截，点一下消息上的朗读按钮即可。"
        />

        {speechError && <Alert tone="warn">{speechError}</Alert>}
      </SectionCard>

      {/* ── 环境声景（真实环境音） ─────────────────────────── */}
      <SectionCard
        title="环境声景（真实录音）"
        icon={<Volume2 className="h-3.5 w-3.5 text-success" />}
        aside={<Badge tone={ambient.enabled ? 'success' : 'neutral'}>{ambient.enabled ? '播放中' : '未启用'}</Badge>}
      >
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          独立于背景 BGM 的第二条音轨：雨声、壁炉、风声与酒馆都使用真实录制的环境音，
          双声部无缝循环。开启后会按世界状态里的天气 / 地点自动切换，音量与 BGM 互不影响。
        </p>
        <Switch
          checked={ambient.enabled}
          onChange={(checked) => applyAmbient({ enabled: checked })}
          label="启用环境声景层"
          description="与 BGM 分开混音；关掉只停环境层，不会影响背景音乐。"
        />

        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {AMBIENT_KINDS.map((kind) => {
            const active = ambient.kind === kind;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                onClick={() => applyAmbient({ kind })}
                className={cn(
                  'rounded-lg border px-2.5 py-1.5 text-xs transition-colors cursor-pointer',
                  active
                    ? 'border-success-line bg-success-soft text-success-fg'
                    : 'border-line bg-inset text-fg-muted hover:text-fg'
                )}
              >
                {AMBIENT_LABELS[kind]}
              </button>
            );
          })}
        </div>

        <Field label={`环境层音量 ${Math.round(ambient.kindVolume * 100)}%`}>
          <Range
            min="0"
            max="1"
            step="0.05"
            value={ambient.kindVolume}
            onChange={(e) => applyAmbient({ kindVolume: parseFloat(e.target.value) })}
          />
        </Field>
        <Field
          label={`环境层总音量 ${Math.round(ambient.masterVolume * 100)}%`}
          hint="只作用于环境层；BGM 与朗读音量不受影响。"
        >
          <Range
            min="0"
            max="1"
            step="0.05"
            value={ambient.masterVolume}
            onChange={(e) => applyAmbient({ masterVolume: parseFloat(e.target.value) })}
          />
        </Field>
      </SectionCard>

      {/* ── 语音输入 ─────────────────────────────────────── */}
      <SectionCard
        title="语音输入（STT）"
        icon={<Mic className="h-3.5 w-3.5 text-danger" />}
        aside={<StatusBadge ready={sttReady(mediaConfig.voice)} />}
      >
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          聊天输入框旁的麦克风按钮：点一下开始录音，再点一下结束，转写结果会填进输入框。
          走 OpenAI 兼容的 <code>/audio/transcriptions</code>（Whisper 系），需要浏览器麦克风权限。
        </p>
        <MediaEndpointFields
          kind="stt"
          textBaseUrl={apiConfig.baseUrl}
          textApiKey={apiConfig.apiKey}
          baseUrl={mediaConfig.voice.sttBaseUrl}
          apiKey={mediaConfig.voice.sttApiKey}
          model={mediaConfig.voice.sttModel}
          onChange={(patch) =>
            updateMediaConfig({
              voice: {
                sttBaseUrl: patch.baseUrl ?? mediaConfig.voice.sttBaseUrl,
                sttApiKey: patch.apiKey ?? mediaConfig.voice.sttApiKey,
                sttModel: patch.model ?? mediaConfig.voice.sttModel,
              },
            })
          }
        />
      </SectionCard>

      {/* ── 自定义剧场背景素材（4:3 PC / 9:20 手机双端适配） ── */}
      <SectionCard
        title="剧场背景与双端素材（4:3 PC / 9:20 手机）"
        icon={<ImagePlus className="h-3.5 w-3.5 text-accent" />}
        bodyClassName="space-y-3"
      >
        <div data-setting-anchor="media-backdrop" className="space-y-3">
          <p className="text-[11px] leading-relaxed text-fg-muted">
            分别导入适合 PC 横屏（4:3）与手机竖屏（9:20）的背景壁纸，界面会按当前窗口比例自动切换；
            图片会本地压缩后保存，不上传任何服务器。
          </p>

          {backdropErr && <Alert tone="danger">{backdropErr}</Alert>}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* PC 4:3 */}
            <div className="space-y-2 rounded-xl border border-line bg-inset/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-fg">
                  <Monitor className="h-3.5 w-3.5 text-accent" />
                  PC / 4:3 横屏素材
                </span>
                {backdrop.landscapeUrl && (
                  <button
                    type="button"
                    onClick={() => updateBackdrop({ landscapeUrl: undefined })}
                    className="rounded p-0.5 text-fg-subtle hover:text-danger cursor-pointer"
                    aria-label="清空 PC 横屏素材"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg border border-dashed border-line bg-surface">
                {backdrop.landscapeUrl ? (
                  <img
                    src={backdrop.landscapeUrl}
                    alt="PC 4:3 背景预览"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-[11px] text-fg-subtle">
                    4:3 横屏预览
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-line bg-raised px-2 py-1 text-[11px] text-fg hover:bg-hover">
                  <Upload className="h-3 w-3" />
                  {backdropBusy === 'landscapeUrl' ? '处理中…' : '导入图片'}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      void handleUploadBackdrop('landscapeUrl', f);
                    }}
                  />
                </label>
                <Input
                  value={backdrop.landscapeUrl?.startsWith('data:') ? '' : backdrop.landscapeUrl ?? ''}
                  onChange={(e) => updateBackdrop({ landscapeUrl: e.target.value })}
                  placeholder={backdrop.landscapeUrl?.startsWith('data:') ? '已导入本地图片' : '或粘贴横屏图 URL'}
                />
              </div>
            </div>

            {/* 手机 9:20 */}
            <div className="space-y-2 rounded-xl border border-line bg-inset/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-fg">
                  <Smartphone className="h-3.5 w-3.5 text-accent" />
                  手机 / 9:20 竖屏素材
                </span>
                {backdrop.portraitUrl && (
                  <button
                    type="button"
                    onClick={() => updateBackdrop({ portraitUrl: undefined })}
                    className="rounded p-0.5 text-fg-subtle hover:text-danger cursor-pointer"
                    aria-label="清空手机竖屏素材"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {/* 与左侧 PC 4:3 同高的预览舞台，内部 9:20 竖屏撑满舞台高度，避免手机卡片矮一截 */}
              <div className="flex aspect-[4/3] w-full items-center justify-center rounded-lg border border-dashed border-line bg-surface p-2">
                <div className="relative h-full aspect-[9/20] overflow-hidden rounded-md border border-line/60 bg-inset shadow-sm">
                  {backdrop.portraitUrl ? (
                    <img
                      src={backdrop.portraitUrl}
                      alt="手机 9:20 背景预览"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center px-1 text-center text-[11px] text-fg-subtle">
                      9:20 竖屏
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-line bg-raised px-2 py-1 text-[11px] text-fg hover:bg-hover">
                  <Upload className="h-3 w-3" />
                  {backdropBusy === 'portraitUrl' ? '处理中…' : '导入图片'}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      void handleUploadBackdrop('portraitUrl', f);
                    }}
                  />
                </label>
                <Input
                  value={backdrop.portraitUrl?.startsWith('data:') ? '' : backdrop.portraitUrl ?? ''}
                  onChange={(e) => updateBackdrop({ portraitUrl: e.target.value })}
                  placeholder={backdrop.portraitUrl?.startsWith('data:') ? '已导入本地图片' : '或粘贴竖屏图 URL'}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={`遮罩浓度（${backdrop.overlayOpacity}%，保证文字清晰）`}>
              <Range
                min={35}
                max={94}
                step={1}
                value={backdrop.overlayOpacity}
                onChange={(e) => updateBackdrop({ overlayOpacity: Number(e.target.value) })}
              />
            </Field>
            <Field label={`背景虚化（${backdrop.blurPx}px）`}>
              <Range
                min={0}
                max={16}
                step={1}
                value={backdrop.blurPx}
                onChange={(e) => updateBackdrop({ blurPx: Number(e.target.value) })}
              />
            </Field>
          </div>
        </div>
      </SectionCard>

      {/* ── 存储 ─────────────────────────────────────────── */}
      <SectionCard
        title="配图存储"
        icon={<AudioLines className="h-3.5 w-3.5 text-fg-subtle" />}
        aside={
          <span className="text-[11px] text-fg-muted tabular-nums">
            {imageCount} 张 · 约 {(imageUsage / 1024 / 1024).toFixed(2)} MB
          </span>
        }
        bodyClassName="space-y-2"
      >
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          图片压缩后和剧情一起存在浏览器本地（优先 localStorage，超限自动转存 IndexedDB）。
          张数多时建议用 512px，或在这里清空旧配图——角色头像不受影响。
        </p>
        {cleared ? (
          <Alert tone="success">已清空全部剧情配图。</Alert>
        ) : (
          <Button
            size="sm"
            variant={confirmClear ? 'danger' : 'secondary'}
            icon={<Trash2 className="h-3.5 w-3.5" />}
            disabled={imageCount === 0}
            onClick={() => {
              if (!confirmClear) {
                setConfirmClear(true);
                return;
              }
              clearAllImages();
              setConfirmClear(false);
              setCleared(true);
              window.setTimeout(() => setCleared(false), 5000);
            }}
            onBlur={() => setConfirmClear(false)}
          >
            {confirmClear ? '再点一次确认清空' : '清空所有剧情配图'}
          </Button>
        )}
      </SectionCard>
    </div>
  );
};
