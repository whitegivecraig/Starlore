import assert from 'node:assert/strict';
import test from 'node:test';
import type { StorageLike } from '../src/utils/uiPrefs.ts';
import {
  DEFAULT_ROTATE_MIN_INTERVAL_MS,
  describeAge,
  isPrevShardName,
  prevShardName,
  selectRollbackPlan,
  shouldRotate,
} from '../src/utils/shardRotation.ts';
import {
  readShardPreferPrev,
  readShardText,
  resetShardRotateClock,
  writeShardWithPrev,
  type ShardFsDir,
} from '../src/utils/shardPrevVault.ts';
import {
  RECOVERY_DIAG_DISMISS_KEY,
  buildRecoveryDiagJson,
  describeRecovery,
  dismissRecoveryDiag,
  formatGap,
  getRecoveryDiag,
  isRecoveryDiagDismissed,
  publishRecoveryDiag,
  shouldShowRecoveryDiag,
  subscribeRecoveryDiag,
  type RecoveryDiag,
} from '../src/utils/recoveryDiag.ts';
import {
  LEASE_STALE_MS,
  LEASE_STORAGE_KEY,
  createWriterLease,
  type LeaseChannelLike,
  type WebLocksLike,
} from '../src/utils/writerLease.ts';
import {
  buildStorageHealth,
  buildStorageHealthJson,
  formatBytes,
  type StorageHealthInput,
} from '../src/utils/storageHealth.ts';

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

/* ── shardRotation ──────────────────────────────────────── */

test('shardRotation: .prev 命名只认 .json 分片，不重复轮转 .prev 本身', () => {
  assert.equal(prevShardName('meta.json'), 'meta.prev.json');
  assert.equal(prevShardName('sessions/abc.json'), 'sessions/abc.prev.json');
  assert.equal(prevShardName('meta.prev.json'), '');
  assert.equal(prevShardName('index.md'), '');
  assert.equal(prevShardName(''), '');
  assert.equal(isPrevShardName('meta.prev.json'), true);
  assert.equal(isPrevShardName('meta.json'), false);
});

test('shardRotation: shouldRotate 同内容 / 无旧内容 / 节流窗口内都不轮转', () => {
  const now = 10_000_000;
  assert.equal(shouldRotate(null, 'a', 0, now), false, '没有旧内容可保留');
  assert.equal(shouldRotate('', 'a', 0, now), false);
  assert.equal(shouldRotate('same', 'same', 0, now), false, '内容没变');
  assert.equal(shouldRotate('old', 'new', 0, now), true);
  assert.equal(shouldRotate('old', 'new', now - 1000, now), false, '还在节流窗口内');
  assert.equal(shouldRotate('old', 'new', now - DEFAULT_ROTATE_MIN_INTERVAL_MS, now), true);
});

test('shardRotation: selectRollbackPlan 与 describeAge', () => {
  assert.equal(selectRollbackPlan(null, 100), null);
  assert.equal(selectRollbackPlan({ ts: 0 }, 100), null);
  assert.equal(selectRollbackPlan({ ts: 100 }, 100), null, '上一版不比当前旧');
  assert.equal(selectRollbackPlan({ ts: 200 }, 100), null);
  const plan = selectRollbackPlan({ ts: 50, sessionIds: ['a', 'b', 3, ''] }, 100);
  assert.deepEqual(plan, { ts: 50, sessionIds: ['a', 'b'] });

  assert.equal(describeAge(1000, 1000 + 30_000), '不到 1 分钟前');
  assert.equal(describeAge(0, 5 * 60_000), '5 分钟前');
  assert.equal(describeAge(0, 3 * 3_600_000), '3 小时前');
  assert.equal(describeAge(0, 2 * 86_400_000), '2 天前');
});

/* ── shardPrevVault（用内存假目录）──────────────────────── */

function makeFakeDir(): ShardFsDir & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name) && !options?.create) throw new Error('NotFoundError');
      return {
        async getFile() {
          return { text: async () => files.get(name) ?? '' };
        },
        async createWritable() {
          let buf = '';
          return {
            async write(data: string) {
              buf += data;
            },
            async close() {
              files.set(name, buf);
            },
          };
        },
      };
    },
  };
}

test('shardPrevVault: 覆盖前把旧内容存成 .prev，节流窗口内只轮转一次', async () => {
  resetShardRotateClock();
  const dir = makeFakeDir();
  const t0 = 1_000_000;

  await writeShardWithPrev(dir, 'meta.json', 'v1', { now: t0 });
  assert.equal(await readShardText(dir, 'meta.json'), 'v1');
  assert.equal(dir.files.has('meta.prev.json'), false, '首次写入没有旧内容可轮转');

  // 进程内第一次「内容变了」：把 v1 轮转成 .prev，再写 v2
  await writeShardWithPrev(dir, 'meta.json', 'v2', { now: t0 + 1000 });
  assert.equal(dir.files.get('meta.json'), 'v2');
  assert.equal(dir.files.get('meta.prev.json'), 'v1');

  // 节流窗口内再写：内容变了但不轮转（保住更早的那个版本）
  await writeShardWithPrev(dir, 'meta.json', 'v3', { now: t0 + 2000 });
  assert.equal(dir.files.get('meta.json'), 'v3');
  assert.equal(dir.files.get('meta.prev.json'), 'v1');

  // 过了节流窗口：把 v3 轮转成 .prev
  await writeShardWithPrev(dir, 'meta.json', 'v4', {
    now: t0 + 1000 + DEFAULT_ROTATE_MIN_INTERVAL_MS,
  });
  assert.equal(dir.files.get('meta.json'), 'v4');
  assert.equal(dir.files.get('meta.prev.json'), 'v3');

  // 同内容写入不轮转
  await writeShardWithPrev(dir, 'meta.json', 'v4', { now: t0 + 5 * DEFAULT_ROTATE_MIN_INTERVAL_MS });
  assert.equal(dir.files.get('meta.prev.json'), 'v3');
});

test('shardPrevVault: readShardPreferPrev 优先上一版，没有就退回当前版本', async () => {
  resetShardRotateClock();
  const dir = makeFakeDir();
  await writeShardWithPrev(dir, 'characters.json', '[]', { now: 0 });
  assert.equal(await readShardPreferPrev(dir, 'characters.json'), '[]');

  await writeShardWithPrev(dir, 'characters.json', '[1]', { now: DEFAULT_ROTATE_MIN_INTERVAL_MS });
  assert.equal(await readShardPreferPrev(dir, 'characters.json'), '[]');
  assert.equal(await readShardText(dir, 'characters.json'), '[1]');
  assert.equal(await readShardPreferPrev(dir, 'missing.json'), null);
});

/* ── recoveryDiag ───────────────────────────────────────── */

test('recoveryDiag: 文案说清来源、时间差与被跳过的分片', () => {
  const diag: RecoveryDiag = {
    source: 'opfs',
    ts: 10 * 60_000,
    comparedTs: 7 * 60_000,
    skippedShards: ['session:bad-1'],
    at: 1,
  };
  const text = describeRecovery(diag);
  assert.match(text, /OPFS 私有镜像/);
  assert.match(text, /比另一层新 3 分钟/);
  assert.match(text, /跳过 1 个损坏分片/);

  const clean: RecoveryDiag = { source: 'indexeddb', ts: 1000, skippedShards: [], at: 1 };
  assert.match(describeRecovery(clean), /数据完整/);
  assert.equal(formatGap(500), '');
  assert.equal(formatGap(3_600_000), '1 小时');
});

test('recoveryDiag: 正常冷启动静默，跳过分片或从次级层恢复才提醒', () => {
  const base = { ts: 1000, at: 1, skippedShards: [] as string[] };
  assert.equal(shouldShowRecoveryDiag({ ...base, source: 'indexeddb' }), false);
  assert.equal(shouldShowRecoveryDiag({ ...base, source: 'local-snapshot' }), false);
  assert.equal(shouldShowRecoveryDiag({ ...base, source: 'opfs' }), true);
  assert.equal(shouldShowRecoveryDiag({ ...base, source: 'native-vault' }), true);
  assert.equal(shouldShowRecoveryDiag({ ...base, source: 'legacy' }), true);
  assert.equal(
    shouldShowRecoveryDiag({ ...base, source: 'indexeddb', skippedShards: ['session:x'] }),
    true
  );
});

test('recoveryDiag: 「知道了」按诊断记一次，换一条诊断会重新出现；可导出 JSON', () => {
  const storage = makeMemoryStorage();
  const diag: RecoveryDiag = { source: 'opfs', ts: 500, skippedShards: [], at: 10 };
  assert.equal(isRecoveryDiagDismissed(diag, storage), false);
  dismissRecoveryDiag(diag, storage);
  assert.equal(isRecoveryDiagDismissed(diag, storage), true);
  assert.ok(storage.getItem(RECOVERY_DIAG_DISMISS_KEY));

  const other: RecoveryDiag = { ...diag, ts: 900 };
  assert.equal(isRecoveryDiagDismissed(other, storage), false);

  const json = JSON.parse(buildRecoveryDiagJson(diag));
  assert.equal(json.source, 'opfs');
  assert.equal(json.sourceLabel, 'OPFS 私有镜像');
  assert.match(json.summary, /OPFS/);
});

test('recoveryDiag: 进程内广播可被订阅到，取消订阅后不再收到', () => {
  let hits = 0;
  const off = subscribeRecoveryDiag(() => {
    hits += 1;
  });
  publishRecoveryDiag({ source: 'opfs', ts: 1, skippedShards: [], at: 1 });
  assert.equal(hits, 1);
  assert.equal(getRecoveryDiag()?.source, 'opfs');
  off();
  publishRecoveryDiag(null);
  assert.equal(hits, 1);
  assert.equal(getRecoveryDiag(), null);
});

/* ── writerLease ────────────────────────────────────────── */

function createFakeLocks(): WebLocksLike & { held: boolean } {
  let holderRelease: (() => void) | null = null;
  const api = {
    held: false,
    request(
      _name: string,
      options: { ifAvailable?: boolean; steal?: boolean },
      callback: (lock: unknown | null) => Promise<void> | void
    ): Promise<unknown> {
      return new Promise((resolveRequest) => {
        const grant = () => {
          api.held = true;
          let release: () => void = () => {};
          void new Promise<void>((r) => {
            release = r;
          });
          holderRelease = () => {
            api.held = false;
            release();
          };
          Promise.resolve(callback({ name: _name })).then(() => {
            api.held = false;
            resolveRequest(undefined);
          });
        };
        if (options.steal) {
          holderRelease?.();
          grant();
        } else if (options.ifAvailable && api.held) {
          Promise.resolve(callback(null)).then(() => resolveRequest(undefined));
        } else {
          grant();
        }
      });
    },
  };
  return api;
}

function createFakeChannel(): LeaseChannelLike {
  const subs = new Set<(data: unknown) => void>();
  return {
    post(message) {
      for (const cb of Array.from(subs)) cb(message);
    },
    onMessage(cb) {
      subs.add(cb);
      return () => {
        subs.delete(cb);
      };
    },
  };
}

test('writerLease（Web Locks）: 第一个窗口 leader，第二个只读，可接管并通知对方转只读', async () => {
  const locks = createFakeLocks();
  const channel = createFakeChannel();
  const a = createWriterLease({ locks, channel });
  const b = createWriterLease({ locks, channel });

  assert.equal(await a.acquire(), 'leader');
  assert.equal(await b.acquire(), 'follower');

  let bNotified = 0;
  b.subscribe(() => {
    bNotified += 1;
  });
  assert.equal(await b.takeOver(), true);
  assert.equal(b.role(), 'leader');
  assert.equal(a.role(), 'follower', '被接管的窗口要立刻转只读');
  assert.ok(bNotified >= 1);

  a.release();
  assert.equal(a.role(), 'follower');
});

test('writerLease（心跳兜底）: 记录新鲜时第二个窗口只读，过期后可接管', async () => {
  const storage = makeMemoryStorage();
  let now = 1_000_000;
  const a = createWriterLease({ storage, now: () => now, heartbeatMs: 0 });
  const b = createWriterLease({ storage, now: () => now, heartbeatMs: 0 });

  assert.equal(await a.acquire(), 'leader');
  assert.ok(storage.getItem(LEASE_STORAGE_KEY));
  assert.equal(await b.acquire(), 'follower');

  assert.equal(await b.takeOver(), true);
  assert.equal(b.role(), 'leader');

  // 记录过期（窗口崩溃没来得及 release）：新窗口可以直接拿到写权
  now += LEASE_STALE_MS + 1;
  const c = createWriterLease({ storage, now: () => now, heartbeatMs: 0 });
  assert.equal(await c.acquire(), 'leader');

  b.release();
  assert.ok(storage.getItem(LEASE_STORAGE_KEY), '不是持有者的窗口释放时不能删掉别人的记录');
  c.release();
  assert.equal(storage.getItem(LEASE_STORAGE_KEY), null, '持有者释放后清掉自己的记录');
});

test('writerLease: 环境里既没有 Web Locks 也没有存储 → unsupported（保持可写）', async () => {
  const lease = createWriterLease({});
  assert.equal(await lease.acquire(), 'unsupported');
  assert.equal(await lease.takeOver(), false);
  lease.release();
});

/* ── storageHealth ──────────────────────────────────────── */

function healthyInput(now: number): StorageHealthInput {
  return {
    now,
    lastBackupTs: now - 3_600_000,
    browserPersisted: 'persisted',
    skippedShards: 0,
    layers: [
      { id: 'local-snapshot', name: '本地快照', ts: now - 5000, ok: true },
      { id: 'indexeddb', name: 'IndexedDB 分片', ts: now - 4000, sessionCount: 3, ok: true },
      { id: 'opfs', name: 'OPFS 私有镜像', ts: now - 3000, sessionCount: 3, ok: true },
    ],
  };
}

test('storageHealth: 各层正常 + 刚备份 → good，rows 带时间与占用', () => {
  const now = 10_000_000_000;
  const report = buildStorageHealth(healthyInput(now));
  assert.equal(report.verdict, 'good');
  assert.equal(report.rows.length, 3);
  assert.ok(report.rows.every((r) => r.status === 'ok'));
  assert.match(report.rows[1].detail, /3 个存档/);
  assert.match(report.advice, /各层存档都正常/);
  assert.match(buildStorageHealthJson(report), /一切正常/);
});

test('storageHealth: 备份过期 / 未锁定配额 / 跳过分片 / 某层落后 → warn', () => {
  const now = 10_000_000_000;
  const stale = buildStorageHealth({ ...healthyInput(now), lastBackupTs: now - 40 * 86_400_000 });
  assert.equal(stale.verdict, 'warn');
  assert.match(stale.advice, /上次备份是 40 天前/);

  const neverBacked = buildStorageHealth({ ...healthyInput(now), lastBackupTs: 0 });
  assert.match(neverBacked.advice, /还没有导出过备份/);

  const bestEffort = buildStorageHealth({ ...healthyInput(now), browserPersisted: 'best-effort' });
  assert.equal(bestEffort.verdict, 'warn');
  assert.match(bestEffort.advice, /持久存储配额/);

  const skipped = buildStorageHealth({ ...healthyInput(now), skippedShards: 2 });
  assert.match(skipped.advice, /跳过了 2 个损坏分片/);

  const laggy = healthyInput(now);
  laggy.layers[2] = { ...laggy.layers[2], ts: now - 2 * 86_400_000 };
  const lagReport = buildStorageHealth(laggy);
  assert.equal(lagReport.verdict, 'warn');
  assert.equal(lagReport.rows[2].status, 'warn');
});

test('storageHealth: 一层数据都没有 → risk；formatBytes 分级', () => {
  const report = buildStorageHealth({
    now: 1000,
    lastBackupTs: 0,
    browserPersisted: 'unsupported',
    skippedShards: 0,
    layers: [{ id: 'indexeddb', name: 'IndexedDB 分片', ts: null, ok: true }],
  });
  assert.equal(report.verdict, 'risk');
  assert.equal(report.rows[0].status, 'missing');
  assert.match(formatBytes(512), /512 B/);
  assert.match(formatBytes(2048), /2\.0 KB/);
  assert.match(formatBytes(5 * 1024 * 1024), /5\.0 MB/);
});