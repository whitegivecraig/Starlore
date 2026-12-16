/**
 * dogfood 脚本专用的「单次 LLM 调用超时保护」。
 *
 * 为什么需要：Node 侧脚本没有 Tauri 运行时，`nativeHttp` 会透明回退到全局 `fetch`；
 * `llmClient` 的 `timeoutMs` 只在 Rust `net_proxy` 分支生效，脚本若不自带 signal，
 * 本地推理服务一旦假死（连接挂住但服务端已空闲），请求会永久等待、长跑批卡死。
 *
 * 用法：
 *   const requester = guardRequester(requestChatCompletion, 600_000, '记忆探针');
 *   // requester(params) 与 requestChatCompletion(params) 同签名
 */
export const DEFAULT_CALL_TIMEOUT_MS = 600_000;

export interface GuardedRequesterOptions {
  /** 单次调用总超时毫秒数，默认 600s（覆盖本地慢模型的总结 / 长 prompt 预填充） */
  ms?: number;
  /** 超时日志前缀，便于区分不同探针 */
  label?: string;
}

/**
 * 给任意「接收 `{ signal }` 参数的请求函数」套上总超时：
 * - 到点主动 abort 上游 fetch（避免 LM Studio 端残留占用），并抛出可读的超时错误；
 * - 与调用方自带的 signal 合并，外部取消仍然优先生效；
 * - 上游在超时后若才 reject，会被吞掉，不会变成未处理拒绝。
 */
export function guardRequester<P extends { signal?: AbortSignal }, R>(
  requester: (params: P) => Promise<R>,
  options: GuardedRequesterOptions | number = {}
): (params: P) => Promise<R> {
  const opts = typeof options === 'number' ? { ms: options } : options;
  const ms = opts.ms ?? DEFAULT_CALL_TIMEOUT_MS;
  const label = opts.label ?? 'LLM 调用';
  return async (params) => {
    const ac = new AbortController();
    const upstream = requester({
      ...params,
      signal:
        params.signal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([params.signal, ac.signal])
          : ac.signal,
    });
    // 先挂一个空 catch：超时分支胜出后，上游稍后的 reject 不再成为 unhandled rejection
    upstream.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        upstream,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            ac.abort();
            reject(new Error(`${label} 超时（超过 ${Math.round(ms / 1000)}s 无响应，已中断本次请求）`));
          }, ms);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}
