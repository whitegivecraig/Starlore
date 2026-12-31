import React from 'react';
import { ChevronDown, ChevronUp, Clapperboard, Play, Square, Volume2, X } from 'lucide-react';
import type { Character } from '../../types/index.ts';
import { resolveTheaterBeat, THEATER_BEAT_LABELS, type TheaterBeat } from '../../utils/directorEngine.ts';
import { AvatarInline } from '../Avatar.tsx';
import { Button, IconButton, cn } from '../ui/index.ts';

interface TheaterBarProps {
  open: boolean;
  remaining: number;
  goal: string;
  total: number;
  delaySec: number;
  speakerId: string;
  autoRead: boolean;
  isStreaming: boolean;
  mainCharacter: Character;
  cast: Character[];
  onChangeGoal: (goal: string) => void;
  onChangeTotal: (total: number) => void;
  onChangeDelaySec: (sec: number) => void;
  onChangeSpeakerId: (id: string) => void;
  onStart: () => void;
  onStop: () => void;
  onClose: () => void;
  /** 收起成 mini 状态条后，再点「展开」重新打开导演台 */
  onOpen?: () => void;
}

const TOTAL_OPTIONS: { value: number; label: string }[] = [
  { value: 1, label: '1' },
  { value: 3, label: '3' },
  { value: 5, label: '5' },
  { value: 10, label: '10' },
  { value: -1, label: '∞' },
];
const DELAY_OPTIONS = [1, 2, 4];
const BEAT_ORDER: TheaterBeat[] = ['daily', 'foreshadow', 'conflict', 'climax'];

const Seg: React.FC<{
  active: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, disabled, title, onClick, children }) => (
  <button
    type="button"
    title={title}
    disabled={disabled}
    aria-pressed={active}
    onClick={onClick}
    className={cn(
      'min-w-7 cursor-pointer rounded-lg px-1.5 py-1 text-[11px] leading-none tabular-nums transition-colors disabled:cursor-default disabled:opacity-50',
      active
        ? 'bg-accent-soft font-medium text-accent seg-active-ring'
        : 'text-fg-muted hover:bg-hover hover:text-fg'
    )}
  >
    {children}
  </button>
);

const SpeakerChip: React.FC<{
  active: boolean;
  disabled?: boolean;
  avatar?: string;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ active, disabled, avatar, onClick, children }) => (
  <button
    type="button"
    disabled={disabled}
    aria-pressed={active}
    onClick={onClick}
    className={cn(
      'inline-flex max-w-[9.5rem] cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors disabled:cursor-default disabled:opacity-50',
      active
        ? 'border-accent-line bg-accent-soft font-medium text-accent'
        : 'border-line bg-inset text-fg-muted hover:text-fg'
    )}
  >
    {avatar !== undefined && (
      <span className="flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded-full bg-raised text-[10px]">
        <AvatarInline
          value={avatar}
          className="flex h-full w-full items-center justify-center text-[10px] leading-none"
        />
      </span>
    )}
    <span className="truncate">{children}</span>
  </button>
);

/**
 * 挂机剧场 · 导演台：
 * - 桌面端：导演台卡片绝对定位浮在输入区上方（锚在剧场控制条上，不挤压消息列表）；
 * - 移动端：卡片在控制条位置就地展开为全宽面板；
 * - 收起但仍在演戏：只留一条 mini 状态条（进度 + 展开 / 喊卡）。
 * 只负责导演控制（提示词 / 出场 / 轮数 / 间隔 / 开拍喊卡），演戏循环在 useTheaterAutoPlay。
 */
export const TheaterBar: React.FC<TheaterBarProps> = ({
  open,
  remaining,
  goal,
  total,
  delaySec,
  speakerId,
  autoRead,
  isStreaming,
  mainCharacter,
  cast,
  onChangeGoal,
  onChangeTotal,
  onChangeDelaySec,
  onChangeSpeakerId,
  onStart,
  onStop,
  onClose,
  onOpen,
}) => {
  const isRunning = remaining > 0 || remaining === -1;
  if (!open && !isRunning) return null;

  const hasPlan = total > 0;
  const done = hasPlan ? Math.min(total, Math.max(0, total - Math.max(0, remaining))) : 0;
  const currentTurn = isRunning ? (hasPlan ? Math.min(total, done + 1) : done + 1) : 1;
  const beat = resolveTheaterBeat(
    Math.max(0, currentTurn - 1),
    hasPlan ? total : undefined
  );
  const phase = beat.phase;
  const phaseLabel = THEATER_BEAT_LABELS[phase];
  const progressPct = hasPlan ? (isRunning ? Math.max(6, Math.round((done / total) * 100)) : 0) : 100;
  const progressText = isRunning
    ? hasPlan
      ? `第 ${currentTurn} / ${total} 轮`
      : `已演 ${done} 轮 · 持续`
    : hasPlan
      ? `准备开拍 · 共 ${total} 轮`
      : '准备开拍 · 无限轮';
  const startLabel = total === 1 ? '演一轮' : '开拍';

  const card = (
    <div className="theater-director-card max-h-[calc(100dvh-11rem)] overflow-y-auto overscroll-contain rounded-2xl border border-accent-line/70 shadow-pop backdrop-blur-md">
      <div className="flex items-center gap-2 border-b border-line/70 px-3.5 py-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Clapperboard className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
            挂机剧场 · 导演台
            {isRunning && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />}
          </div>
          <div className="truncate text-[11px] text-fg-subtle">
            {isRunning
              ? remaining === -1
                ? '持续演戏中，直到喊卡'
                : `剩余 ${remaining} 轮`
              : 'AI 演员按节奏自主推进剧情'}
          </div>
        </div>
        <IconButton label="收起自主演戏面板" size="icon-sm" onClick={onClose}>
          <X className="h-3.5 w-3.5" />
        </IconButton>
      </div>

      <div className="space-y-3 px-3.5 py-3">
        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]">
            <span className="flex items-center gap-1.5 font-medium text-fg">
              {progressText}
              <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-accent">
                {phaseLabel}阶段
              </span>
            </span>
            <span className="flex items-center gap-1 text-fg-subtle">
              {BEAT_ORDER.map((b, i) => (
                <React.Fragment key={b}>
                  {i > 0 && <span className="text-fg-subtle/40">→</span>}
                  <span className={b === phase ? 'font-medium text-accent' : ''}>
                    {THEATER_BEAT_LABELS[b]}
                  </span>
                </React.Fragment>
              ))}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-inset">
            <div
              className={cn(
                'h-full rounded-full bg-gradient-to-r from-accent to-art transition-[width] duration-500',
                isRunning && !hasPlan && 'animate-pulse'
              )}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        <label className="block">
          <span className="mb-1 block text-[11px] text-fg-muted">导演提示（可选）</span>
          <textarea
            value={goal}
            onChange={(e) => onChangeGoal(e.target.value)}
            disabled={isRunning}
            rows={2}
            placeholder="如：两人围绕遗失的钥匙争执（导演冲突 / 目标提示）"
            className="w-full resize-none rounded-xl border border-line bg-inset px-2.5 py-1.5 text-xs leading-relaxed text-fg placeholder:text-fg-subtle focus:border-accent-line focus:outline-none disabled:opacity-60"
          />
        </label>

        {/* 出场角色：即使本场只有主角也保留这一栏，方便在「自动轮换 / 指定某人」之间切换 */}
        <div>
          <div className="mb-1 text-[11px] text-fg-muted">出场角色</div>
          <div className="flex flex-wrap gap-1.5">
            <SpeakerChip
              active={speakerId === 'auto'}
              disabled={isRunning}
              onClick={() => onChangeSpeakerId('auto')}
            >
              自动轮换
            </SpeakerChip>
            <SpeakerChip
              active={speakerId === mainCharacter.id}
              disabled={isRunning}
              avatar={mainCharacter.avatar}
              onClick={() => onChangeSpeakerId(mainCharacter.id)}
            >
              {mainCharacter.name}
            </SpeakerChip>
            {cast.map((c) => (
              <SpeakerChip
                key={c.id}
                active={speakerId === c.id}
                disabled={isRunning}
                avatar={c.avatar}
                onClick={() => onChangeSpeakerId(c.id)}
              >
                {c.name}
              </SpeakerChip>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-fg-muted">轮数</span>
            <div className="flex items-center gap-0.5 rounded-xl border border-line bg-inset p-0.5">
              {TOTAL_OPTIONS.map((opt) => (
                <Seg
                  key={opt.value}
                  active={total === opt.value}
                  disabled={isRunning}
                  title={opt.value === -1 ? '一直演到喊卡' : `演 ${opt.value} 轮`}
                  onClick={() => onChangeTotal(opt.value)}
                >
                  {opt.label}
                </Seg>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-fg-muted">间隔</span>
            <div className="flex items-center gap-0.5 rounded-xl border border-line bg-inset p-0.5">
              {DELAY_OPTIONS.map((sec) => (
                <Seg
                  key={sec}
                  active={delaySec === sec}
                  disabled={isRunning}
                  onClick={() => onChangeDelaySec(sec)}
                >
                  {sec}s
                </Seg>
              ))}
            </div>
          </div>
          {autoRead && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-line/70 bg-surface/70 px-2 py-0.5 text-[11px] text-fg-muted"
              title="已开启自动朗读：系统会等当前气泡 TTS 播报完成后再停顿进入下一轮"
            >
              <Volume2 className="h-3 w-3 text-accent" />
              等语音播完
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line/70 bg-inset/50 px-3.5 py-2.5">
        {isStreaming && !isRunning && (
          <span className="mr-auto text-[11px] text-fg-subtle">正在生成回复，稍候再开拍…</span>
        )}
        {isRunning ? (
          <Button size="sm" variant="danger" onClick={onStop} className="min-w-28">
            <Square className="h-3 w-3" />
            喊卡停止
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={isStreaming} onClick={onStart} className="min-w-28">
            <Play className="h-3 w-3" />
            {startLabel}
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <div className="relative z-20 mb-2">
      {open && (
        <div
          role="region"
          aria-label="挂机剧场导演台"
          className="pointer-events-auto mx-auto w-full max-w-[27rem] px-3 sm:absolute sm:bottom-full sm:right-3 sm:z-40 sm:mx-0 sm:mb-2 sm:w-[27rem] sm:max-w-[calc(100vw-1.5rem)] sm:px-0"
        >
          {card}
        </div>
      )}
      {/* 输入区上方的剧场控制条：折叠态常驻；展开时桌面端作为浮动导演台的锚点，移动端让位给面板 */}
      <div
        className={cn(
          'pointer-events-auto mx-auto flex w-fit max-w-[calc(100%-1.5rem)] items-center gap-1.5 rounded-full border border-accent-line/70 bg-raised/95 px-2.5 py-1 text-[11px] text-fg shadow-pop backdrop-blur-md sm:gap-2 sm:px-3 sm:py-1.5',
          open && 'hidden sm:flex'
        )}
      >
        <Clapperboard className="h-3.5 w-3.5 shrink-0 text-accent" />
        <span className="truncate">
          挂机剧场 · {progressText} · {phaseLabel}阶段
        </span>
        {isRunning ? (
          <button
            type="button"
            onClick={onStop}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-danger-line bg-danger-soft px-2 py-0.5 text-danger-fg transition-colors hover:bg-danger/20"
          >
            <Square className="h-2.5 w-2.5" />
            喊卡
          </button>
        ) : (
          <button
            type="button"
            disabled={isStreaming}
            onClick={onStart}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-accent-solid px-2 py-0.5 font-medium text-accent-fg transition-colors hover:bg-accent-solid-hover disabled:cursor-default disabled:opacity-50"
          >
            <Play className="h-2.5 w-2.5" />
            {startLabel}
          </button>
        )}
        {open ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={isRunning ? '收起导演台到状态条' : '收起导演台'}
            title={isRunning ? '收起成输入区上方的状态条' : '收起导演台'}
            className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full px-1.5 py-0.5 text-fg-muted transition-colors hover:bg-hover hover:text-fg"
          >
            <ChevronDown className="h-3 w-3" />
            收起
          </button>
        ) : (
          onOpen && (
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full px-1.5 py-0.5 text-accent transition-colors hover:bg-accent-soft"
            >
              <ChevronUp className="h-3 w-3" />
              展开
            </button>
          )
        )}
      </div>
    </div>
  );
};
