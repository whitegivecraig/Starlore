/**
 * 输入框草稿的本机保护（v0.7.4 M3）。
 *
 * 草稿是「还没发出去的话」，不属于存档数据：只写本机 `uiPrefs`（localStorage），
 * 不进 `PersistedState`、不进同步包。按会话 id 分键，每 400ms 合并一次写入，
 * 发送成功 / 清空后立刻清掉；超过 14 天未动的旧草稿读取时自动丢弃。
 */

import { readUiPref, removeUiPref, writeUiPref, type StorageLike } from './uiPrefs.ts';

export const DRAFT_KEY_PREFIX = 'starlore.draft.';

/** 单条草稿最长保留的字符数：超出部分截掉，避免写爆 localStorage */
export const MAX_DRAFT_CHARS = 20_000;

/** 草稿过期时间：两周没动过的草稿读取时直接丢弃 */
export const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** 输入时节流落盘的默认间隔（毫秒） */
export const DEFAULT_DRAFT_THROTTLE_MS = 400;

interface DraftEnvelope {
  text: string;
  at: number;
}

export function draftKey(sessionId: string): string {
  return `${DRAFT_KEY_PREFIX}${sessionId}`;
}

function clipDraft(text: string): string {
  return text.length > MAX_DRAFT_CHARS ? text.slice(0, MAX_DRAFT_CHARS) : text;
}

/** 读取某会话的草稿；过期 / 空白 / 存储不可用一律返回空串（零打扰） */
export function loadDraft(
  sessionId: string,
  opts?: { storage?: StorageLike | null; now?: number }
): string {
  if (!sessionId) return '';
  const storage = opts?.storage ?? null;
  const raw = readUiPref(draftKey(sessionId), '', storage);
  if (!raw) return '';
  const now = opts?.now ?? Date.now();
  try {
    const parsed = JSON.parse(raw) as Partial<DraftEnvelope> | null;
    if (parsed && typeof parsed.text === 'string' && typeof parsed.at === 'number') {
      if (parsed.text.trim().length === 0) return '';
      if (now - parsed.at > DRAFT_TTL_MS) {
        removeUiPref(draftKey(sessionId), storage);
        return '';
      }
      return clipDraft(parsed.text);
    }
  } catch {
    /* 旧格式或脏值：按纯文本兜底 */
  }
  return raw.trim().length === 0 ? '' : clipDraft(raw);
}

/** 写入草稿；纯空白直接清掉，超长截断 */
export function saveDraft(
  sessionId: string,
  text: string,
  opts?: { storage?: StorageLike | null; now?: number }
): boolean {
  if (!sessionId) return false;
  const storage = opts?.storage ?? null;
  if (typeof text !== 'string' || text.trim().length === 0) {
    clearDraft(sessionId, storage);
    return true;
  }
  const envelope: DraftEnvelope = { text: clipDraft(text), at: opts?.now ?? Date.now() };
  return writeUiPref(draftKey(sessionId), JSON.stringify(envelope), storage);
}

export function clearDraft(sessionId: string, storage?: StorageLike | null): void {
  if (!sessionId) return;
  removeUiPref(draftKey(sessionId), storage);
}

export interface DraftSaver {
  /** 记下最新草稿：delayMs 内的多次输入只写最后一次 */
  schedule(sessionId: string, text: string): void;
  /** 立刻落盘（切存档 / 关页前用） */
  flush(): void;
  /** 丢弃还没落盘的待写内容（发送成功后用） */
  cancel(): void;
}

/**
 * 节流草稿保存器：输入时只记「待写」，到点合并写一次；
 * 依赖注入 write 便于单测，默认写真实 localStorage。
 */
export function createDraftSaver(opts?: {
  delayMs?: number;
  write?: (sessionId: string, text: string) => void;
}): DraftSaver {
  const delay = opts?.delayMs ?? DEFAULT_DRAFT_THROTTLE_MS;
  const write =
    opts?.write ??
    ((sessionId: string, text: string) => {
      saveDraft(sessionId, text);
    });
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { sessionId: string; text: string } | null = null;

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) return;
    const job = pending;
    pending = null;
    write(job.sessionId, job.text);
  };

  return {
    schedule(sessionId, text) {
      pending = { sessionId, text };
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, delay);
    },
    flush,
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
    },
  };
}