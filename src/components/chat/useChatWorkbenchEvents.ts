/**
 * 聊天视图抽离出的视图侧支撑。
 *
 * 一、跨层事件与视口 / 背景状态（useChatWorkbenchEvents）：
 * - 联机房间指令（ROOM_DIRECTIVE_EVENT）：host 收到 guest 指令后填进当前存档草稿；
 * - AI 管家视图开关（TOGGLE_VIEW_EVENT）：故事图 / 剧场条的打开与切换；
 * - 存档面板查找请求（CHAT_FIND_REQUEST_EVENT）：带词打开当前存档查找栏；
 * - 视口尺寸与背景配置（resize / BACKDROP_CHANGE_EVENT）：背景图按视口选横竖版素材。
 *
 * 二、底部浮层运行期（useChatOverlayRuntime）：
 * 骰盘开关、旁路小模型提示的持久化忽略、语音识别回填「此刻」草稿、
 * 角色卡自动优化与长剧情自动总结、跑团待判定检定的解析与快捷掷骰。
 * 这些状态只有浮层用到，收在这里避免 ChatOverlays 继续膨胀。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import {
  CHAT_FIND_REQUEST_EVENT,
  ROOM_DIRECTIVE_EVENT,
  TOGGLE_VIEW_EVENT,
  type RoomDirectiveDetail,
} from '../../utils/workbenchEvents.ts';
import {
  BACKDROP_CHANGE_EVENT,
  readBackdropConfig,
  type BackdropConfig,
} from '../../utils/backdropPrefs.ts';
import { useAppConfig } from '../../store/useAppStore.ts';
import type { ApiConfig, ChatSession } from '../../types/index.ts';
import { parseCheckRequests, rollDiceExpression } from '../../utils/trpgEngine.ts';
import { useVoiceInput } from '../../hooks/useVoiceInput.ts';
import { useAutoCardRefine } from '../../hooks/useAutoCardRefine.ts';
import { useAutoSummary } from '../../hooks/useAutoSummary.ts';
import type { useChatGeneration } from './useChatGeneration.ts';
import type { useTheaterAutoPlay } from './useTheaterAutoPlay.ts';
import type { useChatImageJobs } from './useChatImageJobs.ts';

export interface ChatViewportSize {
  w: number;
  h: number;
}

export interface ChatWorkbenchEventOptions {
  /** 指令要回填进哪个存档的草稿 */
  sessionId: string;
  /** 草稿写入器，签名与 useState 的 setDrafts 一致（支持函数式更新） */
  setDraft: (updater: (prev: Record<string, string>) => Record<string, string>) => void;
  /** 输入框「此刻」的值：回填要用最新草稿，不能用监听闭包里的旧值 */
  inputRef: RefObject<string>;
  /** AI 管家在 App 层发起的视图开关（storyGraph / theater） */
  onToggleView: (view: string) => void;
  /** 存档面板点击「消息正文命中」时带来的查询词 */
  onChatFindRequest: (query: string) => void;
}

export interface ChatWorkbenchEventState {
  backdrop: BackdropConfig;
  viewport: ChatViewportSize;
}

export function useChatWorkbenchEvents({
  sessionId,
  setDraft,
  inputRef,
  onToggleView,
  onChatFindRequest,
}: ChatWorkbenchEventOptions): ChatWorkbenchEventState {
  const [backdrop, setBackdrop] = useState<BackdropConfig>(() => readBackdropConfig());
  const [viewport, setViewport] = useState<ChatViewportSize>(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 1024, h: 768 }
  );

  // 视口变化决定背景取横屏还是竖屏素材；背景设置页改完会广播一次
  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    const onBackdrop = () => setBackdrop(readBackdropConfig());
    window.addEventListener('resize', onResize);
    window.addEventListener(BACKDROP_CHANGE_EVENT, onBackdrop);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener(BACKDROP_CHANGE_EVENT, onBackdrop);
    };
  }, []);

  // 联机房间：host 收到 guest 指令后填进输入框待 DM 编辑（不自动发送）
  useEffect(() => {
    const onDirective = (e: Event) => {
      const detail = (e as CustomEvent<RoomDirectiveDetail>).detail;
      if (!detail?.text) return;
      const text = detail.characterName
        ? `[${detail.characterName}] ${detail.text}`
        : detail.authorName
          ? `${detail.authorName}：${detail.text}`
          : detail.text;
      const current = inputRef.current;
      const joiner = !current || /[\s\n]$/.test(current) ? '' : '\n';
      const next = `${current}${joiner}${text}`;
      setDraft((prev) => (prev[sessionId] === next ? prev : { ...prev, [sessionId]: next }));
    };
    window.addEventListener(ROOM_DIRECTIVE_EVENT, onDirective);
    return () => window.removeEventListener(ROOM_DIRECTIVE_EVENT, onDirective);
  }, [sessionId, setDraft, inputRef]);

  // AI 管家在 App 层发起视图开关，这里接住并落到对应状态上
  useEffect(() => {
    const onToggle = (e: Event) => onToggleView((e as CustomEvent<string>).detail);
    window.addEventListener(TOGGLE_VIEW_EVENT, onToggle);
    return () => window.removeEventListener(TOGGLE_VIEW_EVENT, onToggle);
  }, [onToggleView]);

  // 存档面板点击「消息正文命中」的会话时，带着查询词过来直接开搜
  useEffect(() => {
    const onRequest = (e: Event) => {
      const q = (e as CustomEvent<string>).detail;
      if (typeof q !== 'string' || !q.trim()) return;
      onChatFindRequest(q.trim());
    };
    window.addEventListener(CHAT_FIND_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(CHAT_FIND_REQUEST_EVENT, onRequest);
  }, [onChatFindRequest]);

  return { backdrop, viewport };
}

export interface ChatOverlayRuntimeOptions {
  gen: ReturnType<typeof useChatGeneration>;
  theater: ReturnType<typeof useTheaterAutoPlay>;
  imageTarget: ReturnType<typeof useChatImageJobs>['imageTarget'];
  activeSession: ChatSession;
  apiConfig: ApiConfig;
  input: string;
  setInput: (value: string) => void;
  paused: boolean;
  isEditing: boolean;
  lightbox: unknown;
  pinToBottom: () => void;
}

export interface ChatOverlayRuntime {
  diceTrayOpen: boolean;
  setDiceTrayOpen: Dispatch<SetStateAction<boolean>>;
  sidecarHintDismissed: boolean;
  dismissSidecarHint: () => void;
  voiceInput: ReturnType<typeof useVoiceInput>;
  autoCard: ReturnType<typeof useAutoCardRefine>;
  autoMemory: ReturnType<typeof useAutoSummary>;
  pendingChecks: ReturnType<typeof parseCheckRequests>;
  handleQuickCheck: (label: string, target: number, mode: 'dc' | 'coc') => void;
}

/** 底部浮层（输入区周边）共用的运行期状态与动作 */
export function useChatOverlayRuntime({
  gen,
  theater,
  imageTarget,
  activeSession,
  apiConfig,
  input,
  setInput,
  paused,
  isEditing,
  lightbox,
  pinToBottom,
}: ChatOverlayRuntimeOptions): ChatOverlayRuntime {
  // 只订阅低频配置（媒体 / 接口），正文刷帧不再带着这层运行期状态重渲
  const { mediaConfig } = useAppConfig();

  const [diceTrayOpen, setDiceTrayOpen] = useState(false);
  const [sidecarHintDismissed, setSidecarHintDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('starlore-sidecar-hint-dismissed') === 'true';
    } catch {
      return false;
    }
  });
  const dismissSidecarHint = useCallback(() => {
    setSidecarHintDismissed(true);
    try {
      window.localStorage.setItem('starlore-sidecar-hint-dismissed', 'true');
    } catch {
      /* ignore */
    }
  }, []);

  // 语音识别结果回填：要拿到「此刻」的草稿，不能用闭包里的旧值
  const inputRef = useRef(input);
  useEffect(() => {
    inputRef.current = input;
  }, [input]);
  const voiceInput = useVoiceInput({
    voice: mediaConfig.voice,
    apiConfig,
    onText: (text) => {
      const current = inputRef.current;
      const joiner = !current || /[\s\n]$/.test(current) ? '' : ' ';
      setInput(`${current}${joiner}${text}`);
    },
  });

  const lastAssistantText = useMemo(() => {
    const msgs = activeSession.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].role === 'assistant') return msgs[i].content;
    }
    return '';
  }, [activeSession.messages]);

  const autoPaused =
    paused ||
    isEditing ||
    !!imageTarget ||
    !!lightbox ||
    voiceInput.recording ||
    theater.remaining !== 0;
  const autoCard = useAutoCardRefine({
    isStreaming: gen.isStreaming,
    paused: autoPaused,
    demoMode: gen.demoMode,
    input,
  });
  const autoMemory = useAutoSummary({
    isStreaming: gen.isStreaming,
    paused: autoPaused,
    demoMode: gen.demoMode,
    input,
  });

  const pendingChecks = useMemo(() => {
    if (gen.isStreaming) return [];
    const preset = activeSession.plot?.enabled ? activeSession.plot.trpgPreset : 'none';
    if (!preset || preset === 'none') return [];
    return parseCheckRequests(lastAssistantText);
  }, [gen.isStreaming, activeSession.plot, lastAssistantText]);

  const handleQuickCheck = (label: string, target: number, mode: 'dc' | 'coc') => {
    if (gen.isStreaming) return;
    const roll = mode === 'coc' ? rollDiceExpression(`coc ${target}`) : rollDiceExpression('1d20');
    if (!roll) return;
    const resultLine =
      mode === 'dc'
        ? `${roll.summaryText}（检定「${label}」DC ${target} → ${roll.total >= target ? '成功' : '失败'}）`
        : `${roll.summaryText}（检定「${label}」）`;
    pinToBottom();
    void gen.send(resultLine, true);
  };

  return {
    diceTrayOpen,
    setDiceTrayOpen,
    sidecarHintDismissed,
    dismissSidecarHint,
    voiceInput,
    autoCard,
    autoMemory,
    pendingChecks,
    handleQuickCheck,
  };
}
