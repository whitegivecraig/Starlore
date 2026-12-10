import type { OpenAIMessage, Worldbook } from '../types/index.ts';
import { retrieveRelevantHistory } from '../utils/ragMemory.ts';
import { compactWorldbookLossless } from '../utils/worldbookCompressor.ts';

export type ComputeWorkerRequest =
  | {
      id: number;
      type: 'rag_retrieve';
      payload: {
        omittedMessages: OpenAIMessage[];
        queryMessages: OpenAIMessage[];
        topK: number;
      };
    }
  | {
      id: number;
      type: 'worldbook_compact';
      payload: {
        worldbook: Worldbook;
      };
    };

export type ComputeWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

const ctx = globalThis as unknown as {
  onmessage: ((ev: MessageEvent<ComputeWorkerRequest>) => void) | null;
  postMessage: (msg: ComputeWorkerResponse) => void;
};

ctx.onmessage = (ev: MessageEvent<ComputeWorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'rag_retrieve') {
      const result = retrieveRelevantHistory(
        req.payload.omittedMessages,
        req.payload.queryMessages,
        req.payload.topK
      );
      ctx.postMessage({ id: req.id, ok: true, result });
      return;
    }
    if (req.type === 'worldbook_compact') {
      const result = compactWorldbookLossless(req.payload.worldbook);
      ctx.postMessage({ id: req.id, ok: true, result });
      return;
    }
    ctx.postMessage({ id: (req as { id: number }).id, ok: false, error: 'Unknown worker task' });
  } catch (err) {
    ctx.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
