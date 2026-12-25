import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Clapperboard, ImagePlus, Loader2, RotateCcw, Wand2 } from 'lucide-react';
import { useAppConfig } from '../store/useAppStore.ts';
import {
  formatMediaError,
  generateImage,
  imageReady,
  polishImagePrompt,
} from '../utils/mediaClient.ts';
import { sizeToPixels, type SceneDirection } from '../utils/mediaDirector.ts';
import { Alert, Badge, Button, Field, Modal, Select, Textarea } from './ui/index.ts';
import type { MessageImage } from '../types/index.ts';

const SIZES = [
  { value: '1024x1024', label: '方形 1024×1024' },
  { value: '832x1216', label: '竖构图 832×1216' },
  { value: '1216x832', label: '横构图 1216×832' },
  { value: '512x512', label: '小图 512×512' },
];

interface ImageStudioProps {
  open: boolean;
  title: string;
  hint?: string;
  initialPrompt: string;
  /** 竖构图适合立绘；不传则用全局默认尺寸 */
  initialSize?: string;
  /** 交给「导演」重新决定镜头与提示词；传 true 表示无视缓存重导 */
  direct?: (fresh?: boolean) => Promise<SceneDirection>;
  /** 「重新导一次」按钮的文案：场景图叫分镜，立绘叫构思 */
  directLabel?: string;
  /** 传了就把生成交给父组件后台跑，提交后本弹窗立即关闭，不再挡着聊天 */
  onSubmit?: (payload: { prompt: string; size: string }) => void;
  onClose: () => void;
  onPick: (image: MessageImage) => void;
}

/**
 * 生图工作台：默认填好由剧情拼出来的提示词，可以改、可以交给文本模型润色，
 * 出图先预览，满意再采用。
 */
export const ImageStudio: React.FC<ImageStudioProps> = (props) => {
  if (!props.open) return null;
  return <ImageStudioInner {...props} />;
};

const ImageStudioInner: React.FC<ImageStudioProps> = ({
  open,
  title,
  hint,
  initialPrompt,
  initialSize,
  direct,
  directLabel = '重新分镜',
  onSubmit,
  onClose,
  onPick,
}) => {
  const config = useAppConfig();
  const apiConfig = config.apiConfig;
  const mediaConfig = config.mediaConfig;
  const [prompt, setPrompt] = useState(initialPrompt);
  const [size, setSize] = useState(initialSize || mediaConfig.image.size || '1024x1024');
  const [shot, setShot] = useState('');
  const [directing, setDirecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [preview, setPreview] = useState<MessageImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // 父组件每次渲染都会造一个新的 direct 闭包，用 ref 取最新的，避免自动分镜的 effect 反复触发
  const directRef = useRef(direct);
  useEffect(() => {
    directRef.current = direct;
  }, [direct]);
  /** 一次打开只自动导一次：StrictMode 会把 effect 跑两遍，多跑一遍就是白烧一次 token */
  const directedRef = useRef(false);

  const runDirector = useCallback(async (fresh = false) => {
    const job = directRef.current;
    if (!job) return;
    setDirecting(true);
    setError(null);
    try {
      const direction = await job(fresh);
      if (!direction) return;
      setPrompt(direction.prompt);
      setSize(sizeToPixels(direction.size));
      setShot(direction.shot);
    } catch {
      // 分镜失败就保留原来的草稿，不打断用户
    } finally {
      setDirecting(false);
    }
  }, []);

  // 打开时自动导一次：让 AI 先决定怎么拍，用户看到的不是拼接出来的字符串
  useEffect(() => {
    if (!open) {
      directedRef.current = false;
      return;
    }
    if (!directRef.current || directedRef.current) return;
    directedRef.current = true;
    void runDirector(false);
  }, [open, runDirector]);

  if (!open) return null;

  const ready = imageReady(mediaConfig.image);

  const handleClose = () => {
    abortRef.current?.abort();
    directedRef.current = false;
    setPrompt(initialPrompt);
    setSize(initialSize || mediaConfig.image.size || '1024x1024');
    setShot('');
    setPreview(null);
    setError(null);
    onClose();
  };

  const handleGenerate = async () => {
    if (busy) return;
    if (!ready) {
      setError(
        '还没填生图模型：去「设置 → 模型与引擎 → 生图与语音」里配置（如 gpt-image-1 / Kwai-Kolors/Kolors）'
      );
      return;
    }
    if (!prompt.trim()) {
      setError('先写一句要画什么');
      return;
    }
    // 后台模式：提交即走，结果由消息列表角落的卡片提醒
    if (onSubmit) {
      onSubmit({ prompt, size });
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const image = await generateImage({
        image: mediaConfig.image,
        apiConfig,
        prompt,
        size,
        signal: controller.signal,
      });
      setPreview(image);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      const friendly = formatMediaError(err, 'image');
      setError(`${friendly.title}：${friendly.hint}`);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const handlePolish = async () => {
    if (polishing || busy) return;
    if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) {
      setError('润色提示词要用文本模型：先在「设置 → 模型与引擎 → 接口与模型」里连上模型');
      return;
    }
    setPolishing(true);
    setError(null);
    try {
      setPrompt(await polishImagePrompt(prompt, apiConfig));
    } catch (err) {
      setError(err instanceof Error ? err.message : '润色提示词失败');
    } finally {
      setPolishing(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={title}
      subtitle={hint}
      icon={<ImagePlus className="h-4 w-4 text-art" />}
      z={85}
      maxWidthClass="max-w-lg"
      closable={!busy}
      closeLabel="关闭生图"
      footer={
        <>
          <span className="text-[11px] text-fg-subtle">
            {onSubmit
              ? '提交后可以继续聊天，生成完会在右下角提醒'
              : '选「小图」更省空间；竖构图适合人物立绘'}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" onClick={handleClose}>
              取消
            </Button>
            {preview ? (
              <Button
                size="sm"
                variant="success"
                icon={<Check className="h-3.5 w-3.5" />}
                onClick={() => {
                  const picked = preview;
                  setPreview(null);
                  setError(null);
                  onPick(picked);
                }}
              >
                用这张
              </Button>
            ) : (
              <Button
                size="sm"
                variant="art"
                icon={
                  busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ImagePlus className="h-3.5 w-3.5" />
                  )
                }
                disabled={busy || directing || !prompt.trim()}
                onClick={() => void handleGenerate()}
              >
                {busy ? '生成中…' : onSubmit ? '生成（后台）' : '生成'}
              </Button>
            )}
          </div>
        </>
      }
    >
      <div className="space-y-3">
        <Field
          label="提示词（可改）"
          aside={
            shot ? (
              <Badge tone="art" icon={<Clapperboard className="h-2.5 w-2.5" />}>
                AI 分镜 · {shot}
              </Badge>
            ) : undefined
          }
        >
          <Textarea
            rows={7}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={directing ? '正在读角色卡与这段剧情，决定镜头…' : undefined}
          />
        </Field>

        <div className="flex items-end gap-2">
          <Field label="构图尺寸" className="flex-1">
            <Select value={size} onChange={(e) => setSize(e.target.value)}>
              {SIZES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          {direct && (
            <Button
              size="md"
              variant="accent-soft"
              icon={
                directing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Clapperboard className="h-3.5 w-3.5" />
                )
              }
              disabled={directing || busy}
              onClick={() => void runDirector(true)}
              title="重新读一遍角色卡和这段剧情，换个镜头或构图"
              className="shrink-0"
            >
              {directing ? '正在构思' : directLabel}
            </Button>
          )}
          <Button
            size="md"
            variant="accent-soft"
            icon={
              polishing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )
            }
            disabled={polishing || busy || directing}
            onClick={() => void handlePolish()}
            title="让文本模型把提示词补全、改写得更适合生图"
            className="shrink-0"
          >
            AI 润色
          </Button>
        </div>

        <div className="break-all text-[11px] leading-relaxed text-fg-subtle">
          模型：{mediaConfig.image.model || '未配置'} · 接口：
          {(mediaConfig.image.baseUrl || apiConfig.baseUrl || '未填').replace(/^https?:\/\//, '')}
          {!mediaConfig.image.baseUrl.trim() && !mediaConfig.image.apiKey.trim()
            ? '（复用文本接口）'
            : ''}
        </div>

        {error && <Alert tone="danger">{error}</Alert>}

        {preview && (
          <div className="space-y-2">
            <img
              src={preview.url}
              alt="生成预览"
              className="max-h-[40dvh] w-full rounded-xl border border-line bg-inset object-contain"
            />
            <div className="flex items-center gap-2">
              <Button
                size="xs"
                icon={<RotateCcw className="h-3.5 w-3.5" />}
                disabled={busy}
                onClick={() => void handleGenerate()}
              >
                再来一张
              </Button>
              <span className="text-[11px] text-fg-subtle">
                已压缩到最长边 {mediaConfig.image.maxEdge || 768}px，控制本地存储占用
              </span>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
