import type { OpenAIMessage, Worldbook } from '../types/index.ts';
import { retrieveRelevantHistory } from '../utils/ragMemory.ts';
import { compactWorldbookLossless } from '../utils/worldbookCompressor.ts';
import { aeadOpen, aeadSeal } from '../utils/chacha.ts';
import { parseImportText, type ParsedImport } from '../utils/importAssets.ts';

export interface AeadPayload {
  key: Uint8Array;
  nonce: Uint8Array;
  aad?: Uint8Array;
}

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
    }
  | {
      id: number;
      type: 'chacha_seal';
      payload: AeadPayload & { plainText: Uint8Array };
    }
  | {
      id: number;
      type: 'chacha_open';
      payload: AeadPayload & { sealed: Uint8Array };
    }
  | {
      id: number;
      type: 'import_parse';
      payload: { text: string; filename?: string };
    };

export type ComputeWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

const ctx = globalThis as unknown as {
  onmessage: ((ev: MessageEvent<ComputeWorkerRequest>) => void) | null;
  postMessage: (msg: ComputeWorkerResponse, transfer?: Transferable[]) => void;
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
    if (req.type === 'chacha_seal') {
      const { key, nonce, plainText, aad } = req.payload;
      const result = aeadSeal(key, nonce, plainText, aad ?? new Uint8Array(0));
      // 结果 buffer 是 worker 内新分配的，直接转移回主线程，零拷贝
      ctx.postMessage({ id: req.id, ok: true, result }, [result.buffer]);
      return;
    }
    if (req.type === 'chacha_open') {
      const { key, nonce, sealed, aad } = req.payload;
      const result = aeadOpen(key, nonce, sealed, aad ?? new Uint8Array(0));
      if (result) ctx.postMessage({ id: req.id, ok: true, result }, [result.buffer]);
      else ctx.postMessage({ id: req.id, ok: true, result: null });
      return;
    }
    if (req.type === 'import_parse') {
      const result: ParsedImport = parseImportText(req.payload.text, req.payload.filename ?? '');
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
