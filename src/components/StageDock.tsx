import React, { useEffect, useMemo, useRef } from 'react';
import { Volume2, X } from 'lucide-react';
import type { Character } from '../types';
import { detectEmotion, resolveEmotionAvatar } from '../utils/emotionSprite';
import { buildStageHtml, mapEmotionToStageParams } from '../utils/stageBridge';
import { AvatarInline } from './Avatar';
import { Badge, IconButton } from './ui';
import { cn } from './ui/cn';

interface StageDockProps {
  character: Character;
  lastAssistantText: string;
  isSpeaking: boolean;
  onClose: () => void;
}

export const StageDock: React.FC<StageDockProps> = ({
  character,
  lastAssistantText,
  isSpeaking,
  onClose,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const emotion = useMemo(() => detectEmotion(lastAssistantText), [lastAssistantText]);
  const meta = useMemo(() => mapEmotionToStageParams(emotion), [emotion]);
  const avatar = useMemo(
    () => resolveEmotionAvatar(character, lastAssistantText),
    [character, lastAssistantText]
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
    <div className="mx-3 mt-2 overflow-hidden rounded-2xl border border-line bg-raised/90 shadow-sm backdrop-blur sm:mx-5">
      <div className="flex items-center justify-between border-b border-line/70 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-medium text-fg">{character.name} · 角色舞台</span>
          <Badge tone={emotion === 'angry' ? 'danger' : emotion === 'happy' ? 'success' : 'info'}>
            {meta.label}
          </Badge>
          {isSpeaking && (
            <span className="inline-flex items-center gap-1 text-[11px] text-accent animate-pulse">
              <Volume2 className="h-3 w-3" />
              发言中
            </span>
          )}
        </div>
        <IconButton label="收起舞台" onClick={onClose}>
          <X className="h-3.5 w-3.5" />
        </IconButton>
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
              当前情绪：{meta.label}
              {stageType !== 'none' && stageType !== 'sprite' && !modelUrl && (
                <span className="ml-2 text-[11px] font-normal text-warn-fg">
                  （未填写模型 URL，已自动回退到情绪差分立绘）
                </span>
              )}
            </p>
            <p className="line-clamp-2 text-[11px] leading-relaxed text-fg-muted">
              {character.tagline || '随剧情对话自动感应角色情绪；可在「编辑角色卡 → 进阶设定」绑定 VRM 3D 或 Live2D 模型。'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
