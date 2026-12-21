/**
 * 流式生成「等待首字」阶段判定（纯函数）。
 *
 * 本地模型冷启动 + 长提示词预填充时首字可能要几十秒。把等待拆成四个阶段，
 * 让正在等待的气泡给出可读的进展提示，并在等待过久时提供「去放宽上限」入口。
 */

export type StreamWaitPhaseName = 'connecting' | 'waiting' | 'slow' | 'verySlow';

export interface StreamWaitInput {
  /** 已等待秒数（首字到达前由生成流程每秒累加） */
  elapsedSec: number;
  /** 思考过程已输出的字数（推理模型） */
  thinkingChars?: number;
  /** 当前接口是否为本机推理服务（LM Studio / Ollama 等） */
  isLocalBaseUrl: boolean;
  /** 首字等待上限（秒）；0 / 缺省表示不限 */
  firstTokenTimeoutSec?: number;
}

export interface StreamWaitStatus {
  phase: StreamWaitPhaseName;
  label: string;
  hint: string | null;
  /** 是否展示「去放宽等待上限」直达按钮 */
  showTimeoutLink: boolean;
}

export const STREAM_WAIT_CONNECTING_SEC = 2;
export const STREAM_WAIT_SLOW_SEC = 8;
export const STREAM_WAIT_VERY_SLOW_SEC = 20;

function safeSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function thinkingPrefix(thinkingChars: number): string {
  return thinkingChars > 0 ? `思考中…（已 ${thinkingChars} 字）· ` : '';
}

export function resolveStreamWaitStatus(input: StreamWaitInput): StreamWaitStatus {
  const elapsed = safeSeconds(input.elapsedSec);
  const thinking = safeSeconds(input.thinkingChars ?? 0);
  const timeout = safeSeconds(input.firstTokenTimeoutSec ?? 0);
  const local = input.isLocalBaseUrl === true;
  const prefix = thinkingPrefix(thinking);

  if (elapsed < STREAM_WAIT_CONNECTING_SEC) {
    return {
      phase: 'connecting',
      label: `${prefix}正在连接模型…`,
      hint: null,
      showTimeoutLink: false,
    };
  }

  const reachedTimeout = timeout > 0 && elapsed >= timeout;
  const verySlow =
    reachedTimeout || elapsed >= STREAM_WAIT_VERY_SLOW_SEC || (timeout > 0 && elapsed >= timeout * 0.5);

  if (verySlow) {
    if (reachedTimeout) {
      return {
        phase: 'verySlow',
        label: `${prefix}已等待 ${elapsed} 秒，超过当前首字上限 ${timeout} 秒`,
        hint: '本轮即将自动停止；若模型只是慢，去放宽首字等待上限后重试即可。',
        showTimeoutLink: true,
      };
    }
    return {
      phase: 'verySlow',
      label: local
        ? `${prefix}本地模型仍在思考（已等 ${elapsed} 秒）`
        : `${prefix}仍在等待接口响应（已等 ${elapsed} 秒）`,
      hint:
        timeout > 0
          ? `可以继续等，也可以点停止；若经常这么慢，可去放宽首字等待上限（当前 ${timeout} 秒）。`
          : '首字等待上限当前为不限：可以继续等，也可以点停止。',
      showTimeoutLink: true,
    };
  }

  if (elapsed >= STREAM_WAIT_SLOW_SEC) {
    return {
      phase: 'slow',
      label: local
        ? `${prefix}本地模型首字较慢，正在继续等待（已等 ${elapsed} 秒）`
        : `${prefix}接口响应较慢，正在继续等待（已等 ${elapsed} 秒）`,
      hint: local
        ? '核显或低配设备加载模型、预填充长提示词时，首字可能要几十秒。'
        : '云端接口偶尔排队，通常稍等即可恢复。',
      showTimeoutLink: false,
    };
  }

  return {
    phase: 'waiting',
    label: `${prefix}模型正在处理…（已等 ${elapsed} 秒）`,
    hint: null,
    showTimeoutLink: false,
  };
}