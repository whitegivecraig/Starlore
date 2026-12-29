import React, { useEffect, useMemo } from 'react';
import { MessageSquare, Sparkles, Volume2, X } from 'lucide-react';
import type { Character, ChatMessage } from '../types/index.ts';
import type { EmotionTag } from '../utils/emotionSprite.ts';
import { mapEmotionToStageParams } from '../utils/stageBridge.ts';
import { MAX_ON_STAGE, resolveStageSlotMaxWidth } from '../utils/vnStageLayout.ts';
import { Badge, Button, IconButton, type Tone } from './ui/index.ts';
import { cn } from './ui/cn.ts';
import { useAndroidBack } from '../hooks/useAndroidBack.ts';

const EMOTION_TONE: Record<EmotionTag, Tone> = {
  neutral: 'neutral',
  happy: 'success',
  sad: 'info',
  angry: 'danger',
  shy: 'art',
  surprised: 'warn',
};

interface StageVnViewProps {
  /** 当前在场角色（按剧情顺序），最多取前 3 位同屏 */
  presentCharacters: Character[];
  /** 当前说话者 id：对应角色高亮微放大，其余角色微暗退后 */
  activeSpeakerId: string | null;
  /** 说话者此刻的情绪（决定立绘差分与情绪标签） */
  currentEmotion: EmotionTag;
  /** 最新一条消息：底部对话框展示发言人与其台词 */
  latestMessage?: ChatMessage | null;
  /** 全屏背景（场景配图 / 地点图），留空时用主题渐变兜底 */
  backdropUrl?: string;
  /** 点击「回到对话模式」时切回 chat 气泡流 */
  onSwitchToChat: () => void;
}

function pickPortrait(character: Character, emotion: EmotionTag): string {
  return (
    character.emotionAvatars?.[emotion]?.trim() ||
    character.emotionAvatars?.neutral?.trim() ||
    character.avatar ||
    '✨'
  );
}

function isImageAsset(value: string): boolean {
  return value.startsWith('data:') || value.startsWith('http');
}

/**
 * Stage 2.0 声景与视觉小说双模舞台的 VN 模式：
 * 全屏背景 + 最多 3 位在场角色立绘站位 + 底部半透明对话框，点击即可切回 chat 模式。
 * 本组件只负责呈现；场景 BGM 由 resolveSceneBgmUrl 选曲后交给 bgmPlayer 播放。
 */
export const StageVnView: React.FC<StageVnViewProps> = ({
  presentCharacters,
  activeSpeakerId,
  currentEmotion,
  latestMessage,
  backdropUrl,
  onSwitchToChat,
}) => {
  const shown = useMemo(() => presentCharacters.slice(0, MAX_ON_STAGE), [presentCharacters]);
  const slotMaxWidth = resolveStageSlotMaxWidth(shown.length);
  const activeCharacter = useMemo(
    () => shown.find((c) => c.id === activeSpeakerId),
    [shown, activeSpeakerId]
  );
  const emotionMeta = useMemo(
    () => mapEmotionToStageParams(currentEmotion ?? 'neutral'),
    [currentEmotion]
  );
  const sceneBackdrop = (backdropUrl || '').trim();

  const speakerName =
    activeCharacter?.name ||
    latestMessage?.speakerName?.trim() ||
    (latestMessage?.role === 'user' ? '你' : latestMessage ? '旁白' : '等待开场');
  const dialogue = latestMessage?.content?.trim() || '';

  // Esc / Android 返回键快速退回对话模式，跟主流桌面端剧场一致
  useAndroidBack(true, onSwitchToChat);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onSwitchToChat();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSwitchToChat]);

  return (
    <section
      aria-label="视觉小说舞台"
      className="fixed inset-0 z-40 flex flex-col overflow-hidden bg-app text-fg"
    >
      <div className="absolute inset-0">
        {sceneBackdrop ? (
          <img
            src={sceneBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-b from-[#151a2d] via-app to-[#05060a]" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/10" />
      </div>

      <header
        className="relative z-10 flex items-center justify-between gap-2 px-3 pt-3 sm:px-6 sm:pt-4"
        style={{ paddingTop: 'max(0.75rem, var(--safe-top, env(safe-area-inset-top, 0px)))' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <Badge tone="art">视觉小说</Badge>
          <span className="truncate text-[11px] text-fg-muted">
            {shown.length > 0
              ? `在场 ${shown.length} 人 · ${shown.map((c) => c.name).join(' / ')}`
              : '暂未记录在场角色'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="xs"
            variant="secondary"
            icon={<MessageSquare className="h-3 w-3" />}
            onClick={onSwitchToChat}
          >
            回到对话
          </Button>
          <IconButton label="退出视觉小说舞台，回到对话模式" onClick={onSwitchToChat}>
            <X className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </header>

      {/* 立绘区只占剩余高度：窄屏 3 人时自动变窄，对话框永远不会盖住脸和名牌 */}
      <div className="relative z-10 flex min-h-0 flex-1 items-end justify-center gap-1 px-3 pb-1 sm:gap-10 sm:px-8 sm:pb-2">
        {shown.length === 0 ? (
          <div className="mb-10 flex flex-col items-center gap-2 text-center text-xs text-fg-muted">
            <Sparkles className="h-5 w-5 text-fg-subtle" />
            <p>舞台已就绪，等第一位角色登场。</p>
            <p className="text-[11px] text-fg-subtle">可以在设置里为角色配置情绪立绘与舞台模型。</p>
          </div>
        ) : (
          shown.map((character) => {
            const isActive = character.id === activeSpeakerId;
            const portrait = pickPortrait(character, isActive ? currentEmotion : 'neutral');
            return (
              <div
                key={character.id}
                className={cn(
                  'relative flex h-full min-h-0 flex-1 basis-0 flex-col items-center justify-end transition-all duration-500 ease-out',
                  isActive
                    ? 'translate-y-0 scale-105 opacity-100'
                    : 'scale-95 translate-y-3 opacity-55'
                )}
                style={{ maxWidth: slotMaxWidth }}
              >
                {isActive && (
                  <div className="pointer-events-none absolute bottom-8 h-32 w-32 rounded-full bg-art/25 blur-3xl sm:h-36 sm:w-36" />
                )}
                <div className="relative flex min-h-0 w-full flex-1 items-end justify-center">
                  {isImageAsset(portrait) ? (
                    <img
                      src={portrait}
                      alt={character.name}
                      draggable={false}
                      referrerPolicy="no-referrer"
                      className="max-h-[calc(100%-1.75rem)] w-auto max-w-full object-contain object-bottom drop-shadow-2xl sm:max-h-[50vh]"
                    />
                  ) : (
                    <span className="block max-w-full select-none text-[clamp(2.5rem,11vw,8.5rem)] leading-none drop-shadow-2xl">
                      {portrait}
                    </span>
                  )}
                </div>
                <div
                  className={cn(
                    'mt-1.5 flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] sm:mt-2 sm:text-[11px]',
                    isActive
                      ? 'border-art-line bg-art-soft font-medium text-art-fg'
                      : 'border-line/60 bg-overlay/70 text-fg-muted'
                  )}
                >
                  <span className="truncate">{character.name}</span>
                  {isActive && <Volume2 className="h-3 w-3 shrink-0 animate-pulse" />}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div
        className="relative z-10 mx-auto w-full max-w-4xl px-3 sm:px-6 sm:pb-5"
        style={{ paddingBottom: 'max(0.75rem, var(--safe-bottom, env(safe-area-inset-bottom, 0px)))' }}
      >
        <div className="rounded-2xl border border-line/60 bg-overlay/90 p-3 shadow-2xl backdrop-blur-md sm:p-5">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-fg">{speakerName}</span>
              <Badge tone={EMOTION_TONE[currentEmotion] ?? 'neutral'}>{emotionMeta.label}</Badge>
              {activeSpeakerId && (
                <span className="text-[11px] text-fg-subtle">发言中</span>
              )}
            </div>
            {/* Esc 是桌面操作，手机端不提示；底部重复入口也只在桌面保留 */}
            <span className="hidden text-[11px] text-fg-subtle sm:inline">
              Esc 或点击右上角可回到对话模式
            </span>
          </div>
          <p className="max-h-[22dvh] overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-fg/95 sm:max-h-40">
            {dialogue || '（等待角色开口…）'}
          </p>
          <div className="mt-2 hidden justify-end sm:flex">
            <button
              type="button"
              onClick={onSwitchToChat}
              className="inline-flex items-center gap-1 rounded-lg border border-accent-line bg-accent-soft px-2 py-1 text-[11px] text-fg transition-colors hover:text-accent cursor-pointer"
            >
              <MessageSquare className="h-3 w-3" />
              回到对话模式
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
