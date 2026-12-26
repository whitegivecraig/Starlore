/**
 * 跨标签页写租约（v0.7.4 M1）。
 *
 * 同一个应用开两个标签页时，两边都会读同一份 IndexedDB / OPFS 镜像并互相覆盖。
 * 这里选一个「唯一负责写盘的窗口」（leader），其余窗口进入只读并在顶部提示，
 * 用户随时可以点「在这里接管」把写权抢过来（另一个窗口立刻变回只读）。
 *
 * 两条实现路径，环境里有什么就用什么：
 * 1. 优先 Web Locks（`navigator.locks`）：系统级互斥，标签页崩溃/关闭浏览器自动释放；
 *    `steal: true` 实现接管，再用 BroadcastChannel 通知被抢的窗口立刻转只读。
 * 2. 没有 Web Locks 时退回 localStorage 心跳记录：定期续期，发现被别的窗口改写就转只读。
 * 3. 两者都没有（Node 单测 / 特殊 WebView）→ `unsupported`，保持现在的可写行为，不阻断使用。
 */

export type WriterRole = 'pending' | 'leader' | 'follower' | 'unsupported';

export interface WriterLease {
  role(): WriterRole;
  /** 启动时申请写权：拿到就是 leader，拿不到就是 follower */
  acquire(): Promise<WriterRole>;
  /** 用户手动接管：抢过写权（对端会立刻转为只读） */
  takeOver(): Promise<boolean>;
  /** 让出写权（组件卸载时） */
  release(): void;
  subscribe(fn: () => void): () => void;
  snapshot(): WriterRole;
}

export interface WebLocksLike {
  request(
    name: string,
    options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean; steal?: boolean },
    callback: (lock: unknown | null) => Promise<void> | void
  ): Promise<unknown>;
}

export interface LeaseStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LeaseChannelLike {
  post(message: unknown): void;
  onMessage(cb: (data: unknown) => void): () => void;
}

export interface WriterLeaseOptions {
  locks?: WebLocksLike | null;
  storage?: LeaseStorageLike | null;
  channel?: LeaseChannelLike | null;
  /** 心跳路径的续期 / 轮询间隔 */
  heartbeatMs?: number;
  now?: () => number;
}

export const LEASE_LOCK_NAME = 'starlore.store-writer';
export const LEASE_STORAGE_KEY = 'starlore.writerLease';
export const LEASE_CHANNEL_NAME = 'starlore.writer-lease';
export const DEFAULT_HEARTBEAT_MS = 15_000;
export const LEASE_STALE_MS = 45_000;

interface LeaseRecord {
  owner: string;
  at: number;
}

function readRecord(storage: LeaseStorageLike, key: string): LeaseRecord | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LeaseRecord> | null;
    if (parsed && typeof parsed.owner === 'string' && typeof parsed.at === 'number') {
      return { owner: parsed.owner, at: parsed.at };
    }
  } catch {
    /* 脏记录按「没有记录」处理 */
  }
  return null;
}

export function createWriterLease(opts: WriterLeaseOptions = {}): WriterLease {
  const now = opts.now ?? Date.now;
  const tabId = `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let role: WriterRole = 'pending';
  const listeners = new Set<() => void>();
  const setRole = (next: WriterRole) => {
    if (role === next) return;
    role = next;
    for (const fn of Array.from(listeners)) fn();
  };
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  };

  /* ── 路径 1：navigator.locks ───────────────────────────── */
  if (opts.locks) {
    const locks = opts.locks;
    let releaseHold: (() => void) | null = null;

    // 被别的窗口接管：对端广播后立刻转只读（Web Locks 的 steal 不会回调旧持有者）
    if (opts.channel) {
      opts.channel.onMessage((data) => {
        const msg = data as { type?: string; from?: string } | null;
        if (msg?.type === 'lease-taken' && msg.from !== tabId && role === 'leader') {
          releaseHold = null;
          setRole('follower');
        }
      });
    }

    const tryAcquire = (steal: boolean) =>
      new Promise<boolean>((resolveAcquire) => {
        let settled = false;
        const options = steal
          ? { mode: 'exclusive' as const, steal: true }
          : { mode: 'exclusive' as const, ifAvailable: true };
        void locks
          .request(LEASE_LOCK_NAME, options, (lock) => {
            if (!lock) {
              if (!settled) {
                settled = true;
                resolveAcquire(false);
              }
              return undefined;
            }
            setRole('leader');
            if (!settled) {
              settled = true;
              resolveAcquire(true);
            }
            return new Promise<void>((resolve) => {
              releaseHold = resolve;
            });
          })
          .then(
            () => {
              // 回调返回 → 我们持有的锁已经放掉
              if (releaseHold) {
                releaseHold = null;
                setRole('follower');
              }
              if (!settled) {
                settled = true;
                resolveAcquire(false);
              }
            },
            () => {
              if (!settled) {
                settled = true;
                resolveAcquire(false);
              }
            }
          );
      });

    return {
      role: () => role,
      snapshot: () => role,
      subscribe,
      async acquire() {
        if (await tryAcquire(false)) return role;
        setRole('follower');
        return role;
      },
      async takeOver() {
        const ok = await tryAcquire(true);
        if (ok) opts.channel?.post({ type: 'lease-taken', from: tabId });
        return ok;
      },
      release() {
        const release = releaseHold;
        releaseHold = null;
        release?.();
      },
    };
  }

  /* ── 路径 2：localStorage 心跳 ─────────────────────────── */
  if (opts.storage) {
    const storage = opts.storage;
    const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    let timer: ReturnType<typeof setInterval> | null = null;

    const writeOwn = () => {
      try {
        storage.setItem(
          LEASE_STORAGE_KEY,
          JSON.stringify({ owner: tabId, at: now() } satisfies LeaseRecord)
        );
      } catch {
        /* 写不进去就相当于没有心跳：下个 tick 再试 */
      }
    };
    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      stopTimer();
      if (heartbeatMs <= 0) return;
      timer = setInterval(() => {
        if (role !== 'leader') return;
        const rec = readRecord(storage, LEASE_STORAGE_KEY);
        if (rec && rec.owner !== tabId) {
          // 记录已被别的窗口改写：说明被接管了，立刻转只读
          stopTimer();
          setRole('follower');
          return;
        }
        writeOwn();
      }, heartbeatMs);
      // Node 环境下的 interval 不要拖住进程退出
      (timer as { unref?: () => void }).unref?.();
    };

    return {
      role: () => role,
      snapshot: () => role,
      subscribe,
      async acquire() {
        const rec = readRecord(storage, LEASE_STORAGE_KEY);
        const stale = !rec || now() - rec.at > LEASE_STALE_MS;
        if (!rec || rec.owner === tabId || stale) {
          writeOwn();
          setRole('leader');
          startTimer();
        } else {
          setRole('follower');
        }
        return role;
      },
      async takeOver() {
        writeOwn();
        setRole('leader');
        startTimer();
        return true;
      },
      release() {
        stopTimer();
        const rec = readRecord(storage, LEASE_STORAGE_KEY);
        if (rec?.owner === tabId) {
          try {
            storage.removeItem(LEASE_STORAGE_KEY);
          } catch {
            /* 删不掉也没关系，过一会儿记录自己过期 */
          }
        }
        if (role !== 'pending') setRole('follower');
      },
    };
  }

  /* ── 路径 3：什么都没有 ───────────────────────────────── */
  return {
    role: () => role,
    snapshot: () => role,
    subscribe,
    async acquire() {
      setRole('unsupported');
      return role;
    },
    async takeOver() {
      return false;
    },
    release() {},
  };
}

/* ── 浏览器单例：持久化引擎与顶部横幅共用同一个租约 ─────────────── */

function detectBrowserLocks(): WebLocksLike | null {
  if (typeof navigator === 'undefined') return null;
  const locks = (navigator as unknown as { locks?: WebLocksLike }).locks;
  return typeof locks?.request === 'function' ? locks : null;
}

function detectBrowserStorage(): LeaseStorageLike | null {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      return localStorage;
    }
  } catch {
    /* 隐私模式下访问 localStorage 会抛错 */
  }
  return null;
}

function detectBrowserChannel(): LeaseChannelLike | null {
  if (typeof BroadcastChannel !== 'function') return null;
  try {
    const bc = new BroadcastChannel(LEASE_CHANNEL_NAME);
    return {
      post: (message) => bc.postMessage(message),
      onMessage: (cb) => {
        const handler = (event: MessageEvent) => cb(event.data);
        bc.addEventListener('message', handler);
        return () => bc.removeEventListener('message', handler);
      },
    };
  } catch {
    return null;
  }
}

/** 浏览器环境按「Web Locks → 心跳 → unsupported」自动选路；Node 里是 unsupported（可写） */
export const browserWriterLease: WriterLease = createWriterLease({
  locks: detectBrowserLocks(),
  storage: detectBrowserStorage(),
  channel: detectBrowserChannel(),
});