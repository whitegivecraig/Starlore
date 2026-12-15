import type { OpenAIMessage, SessionSummary, Worldbook } from '../types/index.ts';
import type { ComputeWorkerRequest, ComputeWorkerResponse } from '../workers/computeWorker.ts';
import { retrieveRelevantHistory, type RagSnippet } from './ragMemory.ts';
import { compactWorldbookLossless } from './worldbookCompressor.ts';
import { aeadOpen, aeadSeal } from './chacha.ts';
import type { ParsedImport } from './importAssets.ts';

let sharedWorker: Worker | null = null;
let workerUnavailable = false;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }
>();

/** 小于此载荷直接走同步实现，省掉 Worker 通信与序列化开销 */
const DIRECT_WORKER_BYTES = 64 * 1024;

function getWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === 'undefined') return null;
  if (sharedWorker) return sharedWorker;
  try {
    const w = new Worker(new URL('../workers/computeWorker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (ev: MessageEvent<ComputeWorkerResponse>) => {
      const msg = ev.data;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      globalThis.clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error));
    };
    w.onerror = () => {
      workerUnavailable = true;
      sharedWorker = null;
      for (const [id, entry] of pending) {
        globalThis.clearTimeout(entry.timer);
        entry.reject(new Error('Compute worker crashed'));
        pending.delete(id);
      }
    };
    sharedWorker = w;
    return w;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

async function runInWorker<T>(
  type: ComputeWorkerRequest['type'],
  payload: ComputeWorkerRequest['payload'],
  fallback: () => T | Promise<T>,
  transfer?: Transferable[]
): Promise<T> {
  const worker = getWorker();
  if (!worker) return fallback();

  const id = nextId++;
  try {
    return (await new Promise<unknown>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        pending.delete(id);
        reject(new Error('Compute worker timeout'));
      }, 30_000) as unknown as number;
      pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, type, payload } as ComputeWorkerRequest, transfer ?? []);
    })) as T;
  } catch {
    return fallback();
  }
}

/**
 * 异步 BM25 历史召回：优先走 Web Worker，失败或 Node 测试环境自动回退同步主线程。
 * opts 用于 P4 深层召回：archivedSummaries 必须与消息统一打分，无法经固定 Worker 协议传递，
 * 故存在幕志时直接同步计算；仅有 extraQueryTerms 时折进 queryMessages 仍走 Worker。
 */
export function retrieveRelevantHistoryAsync(
  omittedMessages: OpenAIMessage[],
  queryMessages: OpenAIMessage[],
  topK = 3,
  opts?: { extraQueryTerms?: string; archivedSummaries?: readonly SessionSummary[] }
): Promise<RagSnippet[]> {
  const extra = opts?.extraQueryTerms?.trim();
  if (opts?.archivedSummaries && opts.archivedSummaries.length > 0) {
    return Promise.resolve(retrieveRelevantHistory(omittedMessages, queryMessages, topK, opts));
  }
  const effectiveQuery = extra ? [...queryMessages, { role: 'user' as const, content: extra }] : queryMessages;
  return runInWorker(
    'rag_retrieve',
    { omittedMessages, queryMessages: effectiveQuery, topK },
    () => retrieveRelevantHistory(omittedMessages, effectiveQuery, topK)
  );
}

/** 异步大世界书 0 Token 无损瘦身：优先走 Web Worker，避免 80 万字大卡阻塞主线程 */
export function compactWorldbookLosslessAsync(
  worldbook: Worldbook
): Promise<ReturnType<typeof compactWorldbookLossless>> {
  return runInWorker(
    'worldbook_compact',
    { worldbook },
    () => compactWorldbookLossless(worldbook)
  );
}

/**
 * 异步 ChaCha20-Poly1305 加密：大密文（≥64KB）走 Worker 并用 Transferable 移交副本，
 * 调用方原始 buffer 不会被 detach；小载荷 / Node 单测 / Worker 不可用时同步直算。
 */
export function aeadSealAsync(
  key: Uint8Array,
  nonce: Uint8Array,
  plainText: Uint8Array,
  aad: Uint8Array = new Uint8Array(0)
): Promise<Uint8Array> {
  if (plainText.byteLength < DIRECT_WORKER_BYTES) {
    return Promise.resolve(aeadSeal(key, nonce, plainText, aad));
  }
  const plainCopy = plainText.slice();
  const aadCopy = aad.byteLength > 0 ? aad.slice() : aad;
  return runInWorker(
    'chacha_seal',
    { key, nonce, plainText: plainCopy, aad: aadCopy },
    () => aeadSeal(key, nonce, plainText, aad),
    [plainCopy.buffer]
  );
}

/** 异步 ChaCha20-Poly1305 解密；校验失败返回 null，回退语义与 aeadOpen 一致 */
export function aeadOpenAsync(
  key: Uint8Array,
  nonce: Uint8Array,
  sealed: Uint8Array,
  aad: Uint8Array = new Uint8Array(0)
): Promise<Uint8Array | null> {
  if (sealed.byteLength < DIRECT_WORKER_BYTES) {
    return Promise.resolve(aeadOpen(key, nonce, sealed, aad));
  }
  const sealedCopy = sealed.slice();
  const aadCopy = aad.byteLength > 0 ? aad.slice() : aad;
  return runInWorker(
    'chacha_open',
    { key, nonce, sealed: sealedCopy, aad: aadCopy },
    () => aeadOpen(key, nonce, sealed, aad),
    [sealedCopy.buffer]
  );
}

/**
 * 异步导入解析：≥64KB 文本交给 Worker 的 import_parse 任务，主线程不再因
 * 大存档解析掉帧；Node 单测 / Worker 不可用时动态 import 同步实现兜底。
 */
export function parseImportTextAsync(text: string, filename = ''): Promise<ParsedImport> {
  const load = (): Promise<ParsedImport> =>
    import('./importAssets.ts').then((mod) => mod.parseImportText(text, filename));
  if (text.length < DIRECT_WORKER_BYTES) return load();
  return runInWorker('import_parse', { text, filename }, load);
}
