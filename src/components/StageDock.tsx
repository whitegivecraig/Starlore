import React, { useEffect, useMemo, useRef } from 'react';
import { SlidersHorizontal, Volume2, X } from 'lucide-react';
import type { Character } from '../types/index.ts';
import { detectEmotion, resolveEmotionAvatar } from '../utils/emotionSprite.ts';
import { buildStageHtml, mapEmotionToStageParams } from '../utils/stageBridge.ts';
import { AvatarInline } from './Avatar.tsx';
import { Badge, IconButton } from './ui/index.ts';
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

export const StageDock: React.FC<StageDockProps> = ({
  character,
  lastAssistantText,
  mood,
  isSpeaking,
  onClose,
  onEditStage,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const emotion = useMemo(
    () => detectEmotion(lastAssistantText, mood),
    [lastAssistantText, mood]
  );
  const meta = useMemo(() => mapEmotionToStageParams(emotion), [emotion]);
  const displayMood = mood?.trim() || meta.label;
  const avatar = useMemo(
    () => resolveEmotionAvatar(character, lastAssistantText, mood),
    [character, lastAssistantText, mood]
  );

  const emotionCount = useMemo(
    () =>
      Object.values(character.emotionAvatars ?? {}).filter(
        (v) => typeof v === 'string' && v.trim().length > 0
      ).length,
    [character.emotionAvatars]
  );

  const stageType = character.stageModel?.type ?? 'sprite';
  const modelUrl = character.stageModel?.modelUrl?.trim() ?? '';
  const useSandboxModel =
    (stageType === 'vrm' || stageType === 'live2d') && modelUrl.length > 0;

  const srcDoc = useMemo(() => {
    if (!useSandboxModel) return '';
    return buildStageHtml({
      type: stageType as 'vrm' | 'live2d',
      modelUrl,
      characterName: character.name,
    });
  }, [useSandboxModel, stageType, modelUrl, character.name]);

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
        <iframe
          ref={iframeRef}
          title={`${character.name} 3D/Live2D 舞台`}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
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
              {stageType !== 'none' && stageType !== 'sprite' && !modelUrl && (
                <span className="ml-2 text-[11px] font-normal text-warn-fg">
                  （未填写模型 URL，已自动回退到情绪差分立绘）
                </span>
              )}
            </p>
            <p className="line-clamp-2 text-[11px] leading-relaxed text-fg-muted">
              {character.tagline || '随剧情对话自动感应角色情绪；可在「角色与面具」导入/AI 生成情绪立绘，或绑定 VRM/Live2D 模型。'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
