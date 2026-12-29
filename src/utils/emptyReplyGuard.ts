/**
 * 空回复检测与自动重试守卫（纯逻辑，零 UI 依赖）。
 *
 * 解决两类高频真实问题：
 * 1. 思考型模型把 max_tokens 全耗在 reasoning 里，导致正文为空；
 * 2. 免费 / 高负载云端接口（如 GLM-4-Flash 等）偶发 HTTP 200 + 空正文 `[DONE]`。
 *
 * 约定：
 * - 彻底空包（无正文且无思考）自动静默重试 1 次（带短延迟并尊重 AbortSignal）；
 * - 思考占满（无正文但有 reasoning）不盲目重试，直接抛出可操作提示。
 */

export type EmptyReplyKind = 'empty_body' | 'reasoning_only';

export class EmptyReplyError extends Error {
  readonly kind: EmptyReplyKind;
  readonly reasoningChars: number;
  readonly attempts: number;

  constructor(kind: EmptyReplyKind, opts: { reasoningChars?: number; attempts?: number } = {}) {
    super(
      kind === 'reasoning_only'
        ? `模型仅输出了思考过程（${opts.reasoningChars ?? 0} 字），正文为空`
        : `接口返回空回复（已尝试 ${opts.attempts ?? 1} 次）`
    );
    this.name = 'EmptyReplyError';
    this.kind = kind;
    this.reasoningChars = opts.reasoningChars ?? 0;
    this.attempts = opts.attempts ?? 1;
  }
}

export function isEmptyReplyError(err: unknown): err is EmptyReplyError {
  return (
    err instanceof EmptyReplyError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { name?: unknown }).name === 'EmptyReplyError' &&
      ((err as { kind?: unknown }).kind === 'empty_body' ||
        (err as { kind?: unknown }).kind === 'reasoning_only'))
  );
}

export function formatEmptyReplyError(err: EmptyReplyError): { title: string; hint: string } {
  if (err.kind === 'reasoning_only') {
    return {
      title: '模型只输出了思考过程，正文为空',
      hint: `本轮产生了约 ${err.reasoningChars} 字思考内容但未写出正文，通常是 max_tokens 被思考占满。建议在「接口与模型」调大最大回复长度，或开启「关闭思考」后重试。`,
    };
  }
  return {
    title: '模型返回了空内容',
    hint: `已自动重试（共尝试 ${err.attempts} 次）仍未收到正文。常见于免费/高负载接口偶发空包、上游限流或触发内容过滤，请稍后重试或切换模型。`,
  };
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 包装单次流式生成：若未收到任何正文且未被用户中止，
 * - 有 reasoning 则直接抛出 `reasoning_only`；
 * - 彻底空包则最多静默重试 `maxRetries` 次（默认 1 次），仍为空则抛出 `empty_body`。
 */
export async function runStreamWithEmptyRetry(
  runAttempt: (attempt: number) => Promise<{ text: string; reasoningChars: number }>,
  opts: { maxRetries?: number; retryDelayMs?: number; signal?: AbortSignal } = {}
): Promise<string> {
  const maxRetries = Math.max(0, Math.min(2, opts.maxRetries ?? 1));
  const retryDelayMs = opts.retryDelayMs ?? 450;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    const res = await runAttempt(attempt);
    if (res.text.trim().length > 0) return res.text;
    if (opts.signal?.aborted) return res.text;
    if (res.reasoningChars > 0) {
      throw new EmptyReplyError('reasoning_only', {
        reasoningChars: res.reasoningChars,
        attempts: attempt,
      });
    }
    if (attempt <= maxRetries) {
      await waitAbortable(retryDelayMs, opts.signal);
    }
  }

  throw new EmptyReplyError('empty_body', { attempts: maxRetries + 1 });
}
