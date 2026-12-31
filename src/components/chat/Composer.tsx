import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Dices,
  EyeOff,
  FastForward,
  Loader2,
  Mic,
  Mic2,
  Send,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import type { Character, UserPersona } from '../../types/index.ts';
import { useEnterBehavior } from '../../hooks/useEnterBehavior.ts';
import { useAndroidBack } from '../../hooks/useAndroidBack.ts';
import { BACK_PRIORITY_SUBMENU } from '../../utils/androidBackStack.ts';
import { AvatarInline } from '../Avatar.tsx';
import { ExtensionSlot } from '../ExtensionSlot.tsx';
import { Alert, Button, IconButton } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import { AUTO_REPLY } from './types.ts';

interface VoiceInputState {
  recording: boolean;
  transcribing: boolean;
  seconds: number;
  error: string | null;
  start: () => void;
  stop: () => void;
  dismissError: () => void;
}

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  isStreaming: boolean;
  onStop: () => void;
  /** 推进剧情：这条输入作为旁白指令发送 */
  directiveMode: boolean;
  onToggleDirective: () => void;
  /** 供 composer-bar 槽位扩展发送旁白指令 */
  onSendDirective?: (text: string) => void;
  /** 私密发言：这条消息只对当前在场角色可见 */
  privateMode: boolean;
  onTogglePrivate: () => void;
  /** 骰子盘开关（TRPG 快捷投骰） */
  diceTrayOpen?: boolean;
  onToggleDiceTray?: () => void;
  // 身份与发言人
  personas: UserPersona[];
  activePersona: UserPersona;
  onSwitchPersona: (personaId: string) => void;
  character: Character;
  cast: Character[];
  replyAsId: string;
  onChangeReplyAs: (id: string) => void;
  responderName: string;
  // 语音
  voiceInput: VoiceInputState;
  speechError: string | null;
  onDismissSpeechError: () => void;
  /** 只有聊天一列时铺满整列宽度，不再限宽居中 */
  fullWidth?: boolean;
}

/** 输入框上方的弹出菜单：点外面关闭，Esc 也关 */
const Popover: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, children }) => {
  useAndroidBack(open, onClose, true, BACK_PRIORITY_SUBMENU);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div className="fixed inset-0 z-20" onClick={onClose} aria-hidden="true" />
      <div
        role="menu"
        aria-label={title}
        className="absolute bottom-full left-0 z-30 mb-2 max-h-72 w-56 overflow-y-auto rounded-xl border border-line bg-raised p-1 shadow-pop"
      >
        <div className="px-2 py-1 text-[11px] text-fg-subtle">{title}</div>
        {children}
      </div>
    </>
  );
};

const MenuItem: React.FC<{
  active: boolean;
  onClick: () => void;
  avatar?: string;
  name: string;
  note?: string;
  activeTone?: 'accent' | 'cast';
}> = ({ active, onClick, avatar, name, note, activeTone = 'accent' }) => (
  <button
    type="button"
    role="menuitem"
    onClick={onClick}
    className={cn(
      'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors cursor-pointer',
      active
        ? activeTone === 'cast'
          ? 'bg-cast-soft text-cast-fg'
          : 'bg-accent-soft text-fg'
        : 'text-fg-muted hover:bg-hover hover:text-fg'
    )}
  >
    {avatar !== undefined && (
      <AvatarInline value={avatar} className="flex h-5 w-5 items-center justify-center text-base leading-none" />
    )}
    <span className="truncate">{name}</span>
    {active ? (
      <Check className="ml-auto h-3.5 w-3.5 shrink-0" />
    ) : note ? (
      <span className="ml-auto shrink-0 text-[11px] text-fg-subtle">{note}</span>
    ) : null}
  </button>
);

/**
 * 输入区：文本框独占一行，身份 / 推进剧情 / 回复人 / 麦克风 / 发送 收进下方工具条，
 * 手机上打字不再被一排按钮挤成一条缝。
 */
export const Composer: React.FC<ComposerProps> = ({
  value,
  onChange,
  onSend,
  isStreaming,
  onStop,
  directiveMode,
  onToggleDirective,
  onSendDirective,
  privateMode,
  onTogglePrivate,
  diceTrayOpen = false,
  onToggleDiceTray,
  personas,
  activePersona,
  onSwitchPersona,
  character,
  cast,
  replyAsId,
  onChangeReplyAs,
  responderName,
  voiceInput,
  speechError,
  onDismissSpeechError,
  fullWidth = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [personaMenuOpen, setPersonaMenuOpen] = useState(false);
  const [replyMenuOpen, setReplyMenuOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const { enterKeyMode } = useEnterBehavior();

  /** 在光标处插入包裹符或快捷文本（如 *动作* / 「对白」 / /roll） */
  const insertSnippet = (prefix: string, suffix = '') => {
    const el = textareaRef.current;
    if (!el) {
      onChange(value + prefix + suffix);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const selected = value.slice(start, end);
    const next = value.slice(0, start) + prefix + selected + suffix + value.slice(end);
    onChange(next);
    const cursor = selected ? start + prefix.length + selected.length + suffix.length : start + prefix.length;
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(cursor, cursor);
    });
  };

  // 文本框随内容长高，最多 160px；清空时自动收回一行
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    // 中文/日文输入法正在拼写时，回车是「确认候选词」，不能当发送
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (enterKeyMode === 'send') {
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      onSend();
    } else if (e.ctrlKey || e.metaKey) {
      // 换行模式下，支持 Ctrl/Cmd + Enter 快捷发送
      e.preventDefault();
      onSend();
    }
  };

  const replyOptions = [
    { id: AUTO_REPLY, avatar: '🤖', name: 'AI 自动判断', note: '推荐' },
    { id: '', avatar: character.avatar, name: character.name, note: '主角' },
    ...personas.map((p) => ({ id: p.id, avatar: p.avatar, name: p.name, note: '我的面具' })),
    ...cast.map((c) => ({ id: c.id, avatar: c.avatar, name: c.name, note: '剧情配角' })),
  ];

  const canSend = value.trim().length > 0 && !isStreaming;

  return (
    <footer className="relative z-10 shrink-0 border-t border-line bg-raised/90 backdrop-blur-xs px-2.5 pt-2.5 pb-[max(0.625rem,var(--safe-bottom))] sm:px-3">
      <div className={cn('mx-auto w-full', fullWidth ? 'max-w-none' : 'max-w-[var(--reading-column-max,68rem)]')}>
      <ExtensionSlot slot="composer-bar" onSendDirective={onSendDirective} />
      {directiveMode && (
        <p className="px-1 pb-1.5 text-[11px] leading-relaxed text-success-fg">
          推进剧情模式：这条输入会作为旁白指令发给模型（跳过时间、切换场景、安排后续事件），
          不是角色的台词；发送后自动切回普通发言。
        </p>
      )}
      {privateMode && !directiveMode && (
        <p className="px-1 pb-1.5 text-[11px] leading-relaxed text-cast-fg">
          私密发言：这条消息只写入当前在场角色的知情范围，其他角色不会在上下文里看到。
        </p>
      )}
      {voiceInput.recording && (
        <p className="flex items-center gap-1.5 px-1 pb-1.5 text-[11px] leading-relaxed text-danger-fg">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-danger" />
          正在录音 {Math.floor(voiceInput.seconds / 60)}:
          {String(voiceInput.seconds % 60).padStart(2, '0')} · 再点一次麦克风结束并转写成文字
        </p>
      )}
      {voiceInput.transcribing && (
        <p className="flex items-center gap-1.5 px-1 pb-1.5 text-[11px] text-info-fg">
          <Loader2 className="h-3 w-3 animate-spin" />
          正在把录音转成文字…
        </p>
      )}
      {voiceInput.error && (
        <Alert
          tone="warn"
          className="mb-1.5"
          action={
            <IconButton size="icon-sm" label="关闭语音输入提示" onClick={voiceInput.dismissError} variant="warn">
              <X className="h-3 w-3" />
            </IconButton>
          }
        >
          {voiceInput.error}
        </Alert>
      )}
      {speechError && (
        <Alert
          tone="info"
          className="mb-1.5"
          action={
            <IconButton size="icon-sm" label="关闭朗读提示" onClick={onDismissSpeechError} variant="info">
              <X className="h-3 w-3" />
            </IconButton>
          }
        >
          {speechError}
        </Alert>
      )}

      <div
        className={cn(
          'rounded-3xl border bg-inset px-3.5 py-2.5 shadow-soft transition-colors',
          directiveMode
            ? 'border-success-line focus-within:border-success'
            : 'border-line focus-within:border-accent-line'
        )}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          placeholder={
            directiveMode
              ? '写下要发生的剧情…（例：睡一个好觉，第二天早上询问白苏苏想不想回警队）'
              : `以「${activePersona.name}」输入行动或对话…`
          }
          aria-label={directiveMode ? '输入剧情推进指令' : '输入你的发言'}
          className="max-h-40 w-full resize-none bg-transparent py-1 text-sm leading-relaxed text-fg placeholder:text-fg-subtle outline-none focus-visible:outline-none"
        />

        {/* 工具条 */}
        <div className="mt-1.5 flex items-center gap-1.5">
          {/* 就地切身份：多人同场时不用再开抽屉改存档配置 */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setPersonaMenuOpen((v) => !v)}
              title={`当前身份：${activePersona.name}（点击切换）`}
              aria-label={`当前说话身份：${activePersona.name}，点击切换`}
              aria-expanded={personaMenuOpen}
              className="flex h-8 items-center gap-1 rounded-full border border-line bg-hover px-1.5 text-xs text-fg-muted transition-colors hover:text-fg cursor-pointer"
            >
              <AvatarInline
                value={activePersona.avatar || '🙂'}
                className="flex h-5 w-5 items-center justify-center text-sm leading-none"
              />
              <span className="hidden max-w-20 truncate sm:inline">{activePersona.name}</span>
            </button>
            <Popover
              open={personaMenuOpen}
              onClose={() => setPersonaMenuOpen(false)}
              title="以谁的身份说话"
            >
              {personas.map((p) => (
                <MenuItem
                  key={p.id}
                  active={p.id === activePersona.id}
                  avatar={p.avatar || '🙂'}
                  name={p.name}
                  onClick={() => {
                    onSwitchPersona(p.id);
                    setPersonaMenuOpen(false);
                  }}
                />
              ))}
            </Popover>
          </div>

          {/* 手机端：把「推进剧情 / 骰子 / 快捷符号」统一收进「动作」弹出菜单，避免挤爆发送按钮 */}
          <div className="relative shrink-0 sm:hidden">
            <button
              type="button"
              onClick={() => setActionsMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={actionsMenuOpen}
              aria-label="动作与快捷指令"
              title="动作（推进剧情 / 骰子 / 快捷符号）"
              className={cn(
                'flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors cursor-pointer',
                directiveMode || diceTrayOpen
                  ? 'border-success-line bg-success-soft text-success-fg'
                  : 'border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg'
              )}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>动作</span>
            </button>
            <Popover
              open={actionsMenuOpen}
              onClose={() => setActionsMenuOpen(false)}
              title="动作与快捷输入"
            >
              <MenuItem
                active={directiveMode}
                activeTone="accent"
                name="推进剧情（旁白指令）"
                note={directiveMode ? '已开启' : undefined}
                onClick={() => {
                  onToggleDirective();
                  setActionsMenuOpen(false);
                }}
              />
              <MenuItem
                active={privateMode}
                activeTone="cast"
                name="私密发言"
                note={privateMode ? '已开启' : undefined}
                onClick={() => {
                  onTogglePrivate();
                  setActionsMenuOpen(false);
                }}
              />
              {onToggleDiceTray && (
                <MenuItem
                  active={diceTrayOpen}
                  activeTone="accent"
                  name="TRPG 骰子盘"
                  note={diceTrayOpen ? '已展开' : undefined}
                  onClick={() => {
                    onToggleDiceTray();
                    setActionsMenuOpen(false);
                  }}
                />
              )}
              <div className="my-1 border-t border-line/60" />
              <MenuItem
                active={false}
                name="插入 *动作*"
                onClick={() => {
                  setActionsMenuOpen(false);
                  insertSnippet('*', '*');
                }}
              />
              <MenuItem
                active={false}
                name="插入「对白」"
                onClick={() => {
                  setActionsMenuOpen(false);
                  insertSnippet('「', '」');
                }}
              />
              {onToggleDiceTray && (
                <MenuItem
                  active={false}
                  name="插入 /roll 1d20"
                  onClick={() => {
                    setActionsMenuOpen(false);
                    insertSnippet('/roll 1d20 ');
                  }}
                />
              )}
            </Popover>
          </div>

          {/* 桌面端：直接平铺「推进剧情」与「骰子」 */}
          <button
            type="button"
            onClick={onToggleDirective}
            aria-pressed={directiveMode}
            aria-label={directiveMode ? '关闭剧情推进模式' : '开启剧情推进模式'}
            title="推进剧情：把输入作为旁白指令，模型会据此跳过时间、切换场景、安排后续事件"
            className={cn(
              'hidden h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors sm:flex cursor-pointer',
              directiveMode
                ? 'border-success-line bg-success-soft text-success-fg'
                : 'border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg'
            )}
          >
            <FastForward className="h-3.5 w-3.5" />
            <span>推进剧情</span>
          </button>

          <button
            type="button"
            onClick={onTogglePrivate}
            aria-pressed={privateMode}
            aria-label={privateMode ? '关闭私密发言' : '开启私密发言'}
            title="私密发言：这条消息只对当前在场角色可见，其他角色不会在上下文里看到"
            className={cn(
              'hidden h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors sm:flex cursor-pointer',
              privateMode
                ? 'border-cast-line bg-cast-soft text-cast-fg'
                : 'border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg'
            )}
          >
            <EyeOff className="h-3.5 w-3.5" />
            <span>私密</span>
          </button>

          {onToggleDiceTray && (
            <button
              type="button"
              onClick={onToggleDiceTray}
              aria-pressed={diceTrayOpen}
              aria-label={diceTrayOpen ? '收起 TRPG 骰子盘' : '打开 TRPG 骰子盘'}
              title="TRPG 骰子盘：一键投 1d20、优势/劣势、1d100、CoC 检定等"
              className={cn(
                'hidden h-8 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors sm:flex cursor-pointer',
                diceTrayOpen
                  ? 'border-accent-line bg-accent-soft text-accent'
                  : 'border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg'
              )}
            >
              <Dices className="h-3.5 w-3.5" />
              <span>骰子</span>
            </button>
          )}

          {/* 下一条回复由谁说：主角 / 面具 / 剧情配角，让 AI 也能演面具 */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setReplyMenuOpen((v) => !v)}
              title="选择下一条回复由谁说（主角 / 面具 / 剧情配角）"
              aria-label={`下一条回复由 ${responderName} 说出，点击更换`}
              aria-expanded={replyMenuOpen}
              className={cn(
                'flex h-8 max-w-[132px] items-center gap-1 rounded-lg border px-2 text-[11px] transition-colors sm:max-w-[170px] cursor-pointer',
                replyAsId
                  ? 'border-cast-line bg-cast-soft text-cast-fg'
                  : 'border-transparent bg-transparent text-fg-muted hover:bg-hover hover:text-fg'
              )}
            >
              <Mic2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                <span className="hidden sm:inline">回复：</span>
                {responderName}
              </span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
            </button>
            <Popover
              open={replyMenuOpen}
              onClose={() => setReplyMenuOpen(false)}
              title="下一条由谁回应（AI 扮演）"
            >
              {replyOptions.map((opt) => (
                <MenuItem
                  key={opt.id || 'main'}
                  active={opt.id === replyAsId}
                  activeTone="cast"
                  avatar={opt.avatar}
                  name={opt.name}
                  note={opt.note}
                  onClick={() => {
                    onChangeReplyAs(opt.id);
                    setReplyMenuOpen(false);
                  }}
                />
              ))}
            </Popover>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {value.length > 1500 && (
              <span
                className="hidden text-[11px] tabular-nums text-fg-subtle sm:inline"
                title={`当前输入 ${value.length} 字`}
              >
                {value.length.toLocaleString()} 字
              </span>
            )}
            <IconButton
              label={
                voiceInput.transcribing
                  ? '正在转写成文字…'
                  : voiceInput.recording
                    ? '结束录音并转写'
                    : '语音输入：点一下开始录音，再点一下转写成文字'
              }
              onClick={() => (voiceInput.recording ? voiceInput.stop() : voiceInput.start())}
              disabled={isStreaming || voiceInput.transcribing}
              variant={voiceInput.recording ? 'danger' : 'secondary'}
              className="h-8 w-8 rounded-full"
            >
              {voiceInput.transcribing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : voiceInput.recording ? (
                <Square className="h-4 w-4 fill-current" />
              ) : (
                <Mic className="h-4 w-4" />
              )}
            </IconButton>

            {isStreaming ? (
              <Button
                variant="danger"
                onClick={onStop}
                title="停止生成"
                aria-label="停止生成"
                className="h-8 w-8 p-0"
              >
                <Square className="h-4 w-4 fill-current" />
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={onSend}
                disabled={!canSend}
                title={
                  enterKeyMode === 'send'
                    ? '发送（Enter 发送，Shift+Enter 换行）'
                    : '发送（Ctrl/Cmd+Enter 发送，Enter 换行）'
                }
                aria-label="发送"
                className="h-8 w-8 rounded-full p-0 shadow-soft"
              >
                <Send className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      </div>
      </div>
    </footer>
  );
};
