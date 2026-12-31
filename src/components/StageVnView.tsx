import React, { useEffect, useMemo, useState } from 'react';
import { EyeOff, MessageSquare, Sparkles, Volume2 } from 'lucide-react';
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
 * 夜色舞台底 + 聚光暗角 + 最多 3 位在场角色站位（圆形立绘徽章 / 真立绘）+ 底部毛玻璃对话框。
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
  const [uiHidden, setUiHidden] = useState(false);
  // 加载失败的立绘 / 头像 URL：回退成圆形徽章（emoji 或 ✨），不在舞台上留裂图
  const [failedPortraits, setFailedPortraits] = useState<string[]>([]);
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
      className="vn-stage fixed inset-0 z-40 flex flex-col overflow-hidden bg-[#07080d] text-fg"
    >
      {/* 舞台底：有场景图用真图，没图走夜色渐变 + 聚光暗角 */}
      <div className="absolute inset-0">
        {sceneBackdrop ? (
          <img
            src={sceneBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="vn-stage-fallback h-full w-full" />
        )}
        <div className="vn-stage-vignette absolute inset-0" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-black/15" />
      </div>

      {!uiHidden && (
        <header
          className="relative z-10 flex items-center justify-between gap-2 px-3 pt-3 sm:px-6 sm:pt-4"
          style={{ paddingTop: 'max(0.75rem, var(--safe-top, env(safe-area-inset-top, 0px)))' }}
        >
          <div className="flex min-w-0 items-center gap-2 rounded-full border border-white/10 bg-black/30 px-2 py-1 backdrop-blur-md">
            <Badge tone="art">视觉小说</Badge>
            <span className="truncate text-[11px] text-fg-muted">
              {shown.length > 0
                ? `在场 ${shown.length} 人 · ${shown.map((c) => c.name).join(' / ')}`
                : '暂未记录在场角色'}
            </span>
          </div>
          {/* 右上角只保留「隐藏界面」和唯一的出口「回到对话」；Esc / 安卓返回键同样可退出 */}
          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              label="隐藏界面（沉浸看舞台）"
              size="icon-sm"
              onClick={() => setUiHidden(true)}
              className="rounded-full border border-white/10 bg-black/30 backdrop-blur-md"
            >
              <EyeOff className="h-3.5 w-3.5" />
            </IconButton>
            <Button
              size="xs"
              variant="secondary"
              icon={<MessageSquare className="h-3 w-3" />}
              onClick={onSwitchToChat}
              className="rounded-full"
            >
              回到对话
            </Button>
          </div>
        </header>
      )}

      {uiHidden ? (
        <button
          type="button"
          onClick={() => setUiHidden(false)}
          className="relative z-10 flex flex-1 cursor-pointer items-end justify-center pb-8 text-[11px] text-white/45 transition-colors hover:text-white/80"
        >
          舞台沉浸中 · 点击任意处显示界面
        </button>
      ) : (
        <>
          {/* 立绘区只占剩余高度：窄屏 3 人时自动变窄，对话框永远不会盖住名牌 */}
          <div className="relative z-10 flex min-h-0 flex-1 items-end justify-center gap-2 px-3 pb-2 sm:gap-12 sm:px-8 sm:pb-3">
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
                const isImg = isImageAsset(portrait) && !failedPortraits.includes(portrait);
                // 立绘 / 头像 URL 加载失败时回退：优先角色自带的 emoji 头像，否则默认星芒
                const fallbackGlyph = isImageAsset(portrait)
                  ? (character.avatar && !isImageAsset(character.avatar) ? character.avatar : '✨')
                  : portrait;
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
                      <div className="vn-speaker-glow pointer-events-none absolute bottom-10 h-36 w-36 rounded-full bg-art/30 blur-3xl sm:h-52 sm:w-52" />
                    )}
                    <div className="relative flex min-h-0 w-full flex-1 items-end justify-center">
                      {isImg ? (
                        <img
                          src={portrait}
                          alt={character.name}
                          draggable={false}
                          referrerPolicy="no-referrer"
                          onError={() => setFailedPortraits((prev) => (prev.includes(portrait) ? prev : [...prev, portrait]))}
                          className="max-h-[calc(100%-1.75rem)] w-auto max-w-full object-contain object-bottom drop-shadow-2xl sm:max-h-[50vh]"
                        />
                      ) : (
                        <div
                          className={cn(
                            'flex h-[clamp(4.75rem,15vh,10.5rem)] w-[clamp(4.75rem,15vh,10.5rem)] items-center justify-center rounded-full border backdrop-blur-sm transition-all duration-500',
                            isActive
                              ? 'border-art-line vn-portrait-active'
                              : 'border-white/12 bg-black/30'
                          )}
                        >
                          <span className="select-none text-[clamp(2.1rem,7.5vh,4.8rem)] leading-none">
                            {fallbackGlyph}
                          </span>
                        </div>
                      )}
                    </div>
                    <div
                      className={cn(
                        'mt-2 flex max-w-full items-center gap-1 rounded-full border px-3 py-1 text-[11px] backdrop-blur-md sm:text-xs',
                        isActive
                          ? 'border-art-line bg-art-soft font-medium text-art-fg shadow-soft'
                          : 'border-white/12 bg-black/35 text-white/70'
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

          {/* 底部毛玻璃对话框：左紫竖线 + 说话人 + 情绪徽标 + 发言中 + 正文（退出入口统一在右上角） */}
          <div
            className="relative z-10 mx-auto w-full max-w-4xl px-3 sm:px-6 sm:pb-5"
            style={{
              paddingBottom: 'max(0.75rem, var(--safe-bottom, env(safe-area-inset-bottom, 0px)))',
            }}
          >
            <div className="relative overflow-hidden rounded-2xl border border-white/15 bg-black/55 p-3.5 shadow-2xl backdrop-blur-md sm:p-5">
              <span
                aria-hidden="true"
                className="absolute inset-y-4 left-0 w-0.5 rounded-full bg-gradient-to-b from-accent to-art"
              />
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 pl-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-base font-semibold text-fg">{speakerName}</span>
                  <Badge tone={EMOTION_TONE[currentEmotion] ?? 'neutral'}>
                    {emotionMeta.label}
                  </Badge>
                  {activeSpeakerId && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-fg-subtle">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
                      发言中
                    </span>
                  )}
                </div>
                <span className="hidden text-[11px] text-fg-subtle sm:inline">
                  Esc 或右上角「回到对话」可回到对话模式
                </span>
              </div>
              <p className="max-h-[20dvh] overflow-y-auto whitespace-pre-wrap pl-2.5 text-sm leading-[1.9] text-fg/95 sm:max-h-40 sm:text-[15px]">
                {dialogue || '（等待角色开口…）'}
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
