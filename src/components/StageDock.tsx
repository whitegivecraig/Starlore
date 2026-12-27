import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, Volume2, X } from 'lucide-react';
import type { Character } from '../types/index.ts';
import { detectEmotion, type EmotionTag } from '../utils/emotionSprite.ts';
import { buildStageErrorScript, describeStageFailure, sanitizeErrorReport } from '../utils/sandboxBridge.ts';
import { buildStageCspMeta } from '../utils/sandboxPolicy.ts';
import { buildStageHtml, mapEmotionToStageParams } from '../utils/stageBridge.ts';
import { isStageAssetAvailable, toStageAssetUrl } from '../utils/stageAssets.ts';
import { AvatarInline } from './Avatar.tsx';
import { Badge, Button, IconButton } from './ui/index.ts';
import { cn } from './ui/cn.ts';

interface StageDockProps {
  character: Character;
  lastAssistantText: string;
  /** 好感系统同步过来的当前心情（优先于正文正则推断，避免与状态栏矛盾） */
  mood?: string;
  isSpeaking: boolean;
  onClose: () => void;
  onEditStage?: () => void;
}

const EMOTION_OPTIONS: Array<{ id: EmotionTag; label: string }> = [
  { id: 'neutral', label: '常规' },
  { id: 'happy', label: '开心' },
  { id: 'sad', label: '难过' },
  { id: 'angry', label: '生气' },
  { id: 'shy', label: '羞怯' },
  { id: 'surprised', label: '惊讶' },
];

export const StageDock: React.FC<StageDockProps> = ({
  character,
  lastAssistantText,
  mood,
  isSpeaking,
  onClose,
  onEditStage,
}) => {
  const frameId = useId();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [previewEmotion, setPreviewEmotion] = useState<EmotionTag | null>(null);
  const [stageErrorState, setStageErrorState] = useState<{ srcDoc: string; message: string } | null>(null);
  const autoEmotion = useMemo(
    () => detectEmotion(lastAssistantText, mood),
    [lastAssistantText, mood]
  );
  const emotion = previewEmotion ?? autoEmotion;
  const meta = useMemo(() => mapEmotionToStageParams(emotion), [emotion]);
  const displayMood = previewEmotion ? `${meta.label}（试看）` : mood?.trim() || meta.label;
  const avatar = useMemo(
    () => character.emotionAvatars?.[emotion]?.trim() || character.avatar,
    [character, emotion]
  );

  const emotionCount = useMemo(
    () =>
      Object.values(character.emotionAvatars ?? {}).filter(
        (v) => typeof v === 'string' && v.trim().length > 0
      ).length,
    [character.emotionAvatars]
  );

  const stageType = character.stageModel?.type ?? 'sprite';
  const localAsset = character.stageModel?.local;
  // 本地导入的模型种类由导入时的格式探测决定，优先级高于手选类型，避免两者不一致时渲染错分支。
  const effectiveStageType =
    localAsset && (stageType === 'vrm' || stageType === 'live2d' || stageType === 'rig')
      ? localAsset.kind
      : stageType;
  const remoteUrl = character.stageModel?.modelUrl?.trim() ?? '';
  const modelUrl = localAsset ? toStageAssetUrl(localAsset.entryPath) : remoteUrl;
  const nativeStageAvailable = isStageAssetAvailable();
  const needsStageModel =
    effectiveStageType === 'vrm' || effectiveStageType === 'live2d' || effectiveStageType === 'rig';
  const useSandboxModel = nativeStageAvailable && needsStageModel && modelUrl.length > 0;
  /**
   * 回退原因要在界面上说清楚：网页版没有 asset 协议，3D / Live2D 一定渲染不出来。
   * 以前这种情况连提示都没有，用户填了模型 URL 却只看到立绘，会以为设置没生效。
   */
  const stageFallbackNote = !needsStageModel
    ? null
    : !modelUrl
      ? '（未填写模型 URL，已自动回退到情绪差分立绘）'
      : !nativeStageAvailable
        ? '（网页版不渲染 3D / Live2D 舞台，已回退立绘；桌面客户端可用）'
        : null;

  const srcDoc = useMemo(() => {
    if (!useSandboxModel) return '';
    const raw = buildStageHtml({
      type: effectiveStageType as 'vrm' | 'live2d' | 'rig',
      modelUrl,
      characterName: character.name,
    });
    const injection = `${buildStageCspMeta(modelUrl)}${buildStageErrorScript(frameId)}`;
    return /<head(\s[^>]*)?>/i.test(raw)
      ? raw.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${injection}`)
      : `${injection}${raw}`;
  }, [useSandboxModel, effectiveStageType, modelUrl, character.name, frameId]);

  const stageError = stageErrorState && stageErrorState.srcDoc === srcDoc ? stageErrorState.message : null;

  useEffect(() => {
    if (!useSandboxModel) return;
    const onMessage = (event: MessageEvent) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      const d = event.data as Record<string, unknown> | null;
      if (!d || d.id !== frameId || d.type !== 'starlore-error') return;
      const report = sanitizeErrorReport(d);
      if (report) setStageErrorState({ srcDoc, message: describeStageFailure(report) });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [useSandboxModel, frameId, srcDoc]);

  useEffect(() => {
    if (!useSandboxModel) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      {
        type: 'starlore-stage-state',
        emotion: meta.emotion,
        expression: meta.expression,
        speaking: isSpeaking,
        speechLevel: isSpeaking ? 0.8 : 0,
      },
      '*'
    );
  }, [useSandboxModel, meta.emotion, meta.expression, isSpeaking]);

  return (
    <div className="shrink-0 overflow-hidden border-b border-line bg-raised/90 backdrop-blur">
      <div className="flex items-center justify-between border-b border-line/70 px-3 py-1.5 text-xs sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-fg">{character.name} · 角色舞台</span>
          <Badge tone={emotion === 'angry' ? 'danger' : emotion === 'happy' ? 'success' : 'info'}>
            {displayMood}
          </Badge>
          {isSpeaking && (
            <span className="inline-flex items-center gap-1 text-[11px] text-accent animate-pulse">
              <Volume2 className="h-3 w-3" />
              发言中
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {onEditStage && (
            <button
              type="button"
              onClick={onEditStage}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface/70 px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
              title="前往角色卡配置情绪差分立绘或 3D/Live2D 模型"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span className="hidden sm:inline">配置舞台</span>
            </button>
          )}
          <IconButton label="收起舞台" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </div>

      {useSandboxModel ? (
        <div className="relative">
          {stageError && (
            <div className="flex items-start justify-between gap-2 border-b border-line/70 bg-surface/85 px-3 py-1.5 text-[11px] leading-relaxed text-warn-fg sm:px-5">
              <span className="break-all">舞台加载提示：{stageError}</span>
              <button
                type="button"
                onClick={() => setStageErrorState(null)}
                className="shrink-0 cursor-pointer text-fg-subtle hover:text-fg"
              >
                关闭
              </button>
            </div>
          )}
          <iframe
            ref={iframeRef}
            title={`${character.name} 3D/Live2D 舞台`}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            onError={() =>
              setStageErrorState({
                srcDoc,
                message: '舞台沙盒容器加载失败，请检查模型地址或稍后重试。',
              })
            }
            onLoad={() => {
              iframeRef.current?.contentWindow?.postMessage(
                {
                  type: 'starlore-stage-state',
                  emotion: meta.emotion,
                  expression: meta.expression,
                  speaking: isSpeaking,
                  speechLevel: isSpeaking ? 0.8 : 0,
                },
                '*'
              );
            }}
            className="h-56 w-full border-0 bg-transparent sm:h-64"
          />
        </div>
      ) : (
        <div className="flex items-center gap-4 px-4 py-3">
          <div
            className={cn(
              'relative flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border bg-inset transition-transform duration-300',
              isSpeaking
                ? 'scale-[1.03] border-accent ring-2 ring-accent/35'
                : 'border-line'
            )}
          >
            <AvatarInline
              value={avatar}
              className="flex h-full w-full items-center justify-center object-cover text-4xl"
            />
          </div>
          <div className="min-w-0 flex-1 space-y-1 text-xs">
            <p className="font-medium text-fg">
              当前情绪：{displayMood}
              <span className="ml-2 text-[11px] font-normal text-fg-subtle">
                {emotionCount > 0 ? `已配 ${emotionCount}/6 情绪立绘` : '未配差分立绘（沿用主头像）'}
              </span>
              {stageFallbackNote && (
                <span className="ml-2 text-[11px] font-normal text-warn-fg">
                  {stageFallbackNote}
                </span>
              )}
            </p>
            <p className="line-clamp-2 text-[11px] leading-relaxed text-fg-muted">
              {character.tagline || '随剧情对话自动感应角色情绪；可在「角色与面具」导入/AI 生成情绪立绘，或绑定 VRM/Live2D 模型。'}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {emotionCount === 0 && onEditStage && (
                <Button
                  size="xs"
                  variant="accent-soft"
                  icon={<SlidersHorizontal className="h-3 w-3" />}
                  onClick={onEditStage}
                >
                  配置差分立绘 / 3D 模型
                </Button>
              )}
              <span className="text-[11px] text-fg-subtle">试看：</span>
              {EMOTION_OPTIONS.map((opt) => {
                const active = previewEmotion === opt.id;
                const hasCustom = Boolean(character.emotionAvatars?.[opt.id]?.trim());
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPreviewEmotion(active ? null : opt.id)}
                    title={hasCustom ? `试看「${opt.label}」差分立绘` : `试看「${opt.label}」状态（未配专属图，将沿用主头像）`}
                    className={cn(
                      'rounded-md border px-1.5 py-0.5 text-[11px] leading-none transition-colors cursor-pointer',
                      active
                        ? 'border-accent-line bg-accent-soft font-medium text-accent'
                        : hasCustom
                          ? 'border-line bg-surface/80 text-fg-muted hover:text-fg'
                          : 'border-line/60 bg-transparent text-fg-subtle hover:text-fg-muted'
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
