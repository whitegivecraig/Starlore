import type { OpenAIMessage, Worldbook } from '../types/index.ts';
import type { ComputeWorkerRequest, ComputeWorkerResponse } from '../workers/computeWorker.ts';
import { retrieveRelevantHistory, type RagSnippet } from './ragMemory.ts';
import { compactWorldbookLossless } from './worldbookCompressor.ts';

let sharedWorker: Worker | null = null;
let workerUnavailable = false;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }
>();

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
  fallback: () => T
): Promise<T> {
  const worker = getWorker();
  if (!worker) return fallback();

  const id = nextId++;
  try {
    return (await new Promise<unknown>((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        pending.delete(id);
        reject(new Error('Compute worker timeout'));
      }, 10_000) as unknown as number;
      pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, type, payload } as ComputeWorkerRequest);
    })) as T;
  } catch {
    return fallback();
  }
}

/** 异步 BM25 历史召回：优先走 Web Worker，失败或 Node 测试环境自动回退同步主线程 */
export function retrieveRelevantHistoryAsync(
  omittedMessages: OpenAIMessage[],
  queryMessages: OpenAIMessage[],
  topK = 3
): Promise<RagSnippet[]> {
  return runInWorker(
    'rag_retrieve',
    { omittedMessages, queryMessages, topK },
    () => retrieveRelevantHistory(omittedMessages, queryMessages, topK)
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
