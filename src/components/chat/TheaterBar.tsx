import React from 'react';
import { Clapperboard, Play, Square, Volume2, X } from 'lucide-react';
import type { Character } from '../../types/index.ts';
import { Button } from '../ui/index.ts';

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
}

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
}) => {
  const isRunning = remaining > 0 || remaining === -1;
  if (!open && !isRunning) return null;

  return (
    <div className="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-accent-line/60 bg-accent-soft/40 px-3 py-2 text-xs sm:mx-5">
      <div className="flex items-center gap-1.5 font-medium text-fg">
        <Clapperboard className="h-3.5 w-3.5 text-accent" />
        <span>AI 自主演戏</span>
        {isRunning && (
          <span className="rounded-full bg-accent/20 px-2 py-0.5 text-[10px] text-accent">
            {remaining === -1 ? '持续演戏中' : `剩余 ${remaining} 轮`}
          </span>
        )}
        {autoRead && (
          <span
            className="hidden items-center gap-1 rounded-full border border-line/70 bg-surface/70 px-2 py-0.5 text-[10px] font-normal text-fg-muted sm:inline-flex"
            title="已开启自动朗读：系统会等当前气泡 TTS 播报完成后再停顿进入下一轮"
          >
            <Volume2 className="h-2.5 w-2.5 text-accent" />
            等语音播完
          </span>
        )}
      </div>

      <input
        type="text"
        value={goal}
        onChange={(e) => onChangeGoal(e.target.value)}
        disabled={isRunning}
        placeholder="可选：导演冲突/目标提示（如：两人围绕遗失的钥匙争执）"
        className="min-w-[180px] flex-1 rounded-lg border border-line bg-surface/80 px-2.5 py-1 text-[11px] text-fg placeholder:text-fg-subtle focus:outline-none disabled:opacity-60"
      />

      {cast.length > 0 && (
        <label className="flex items-center gap-1 text-[11px] text-fg-muted">
          出场
          <select
            value={speakerId}
            onChange={(e) => onChangeSpeakerId(e.target.value)}
            disabled={isRunning}
            className="max-w-[110px] rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg"
          >
            <option value="auto">自动轮换</option>
            <option value={mainCharacter.id}>{mainCharacter.name}</option>
            {cast.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="flex items-center gap-1 text-[11px] text-fg-muted">
        轮数
        <select
          value={total}
          onChange={(e) => onChangeTotal(Number(e.target.value))}
          disabled={isRunning}
          className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg"
        >
          <option value={1}>1 轮（单步）</option>
          <option value={3}>3 轮</option>
          <option value={5}>5 轮</option>
          <option value={10}>10 轮</option>
          <option value={-1}>∞ 直到喊卡</option>
        </select>
      </label>

      <label className="flex items-center gap-1 text-[11px] text-fg-muted">
        间隔
        <select
          value={delaySec}
          onChange={(e) => onChangeDelaySec(Number(e.target.value))}
          disabled={isRunning}
          className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-fg"
        >
          <option value={1}>1s</option>
          <option value={2}>2s</option>
          <option value={4}>4s</option>
        </select>
      </label>

      {isRunning ? (
        <Button size="xs" variant="danger" onClick={onStop}>
          <Square className="h-3 w-3" />
          喊卡停止
        </Button>
      ) : (
        <Button size="xs" variant="primary" disabled={isStreaming} onClick={onStart}>
          <Play className="h-3 w-3" />
          {total === 1 ? '演一轮' : '开拍'}
        </Button>
      )}

      {!isRunning && (
        <button
          type="button"
          onClick={onClose}
          className="ml-auto rounded p-1 text-fg-muted hover:bg-hover cursor-pointer"
          aria-label="收起自主演戏面板"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
};
