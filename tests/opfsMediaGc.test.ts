import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GC_MAX_DELETE_PER_RUN,
  deleteOpfsMedia,
  gcOpfsMedia,
  listOpfsMediaHashes,
  saveOpfsMedia,
  type OpfsDirectoryLike,
  type OpfsFileLike,
} from '../src/utils/opfsVault.ts';
import {
  MEDIA_REF_PREFIX,
  collectMediaRefs,
  hashMediaValue,
  sinkMediaInState,
} from '../src/utils/mediaVault.ts';

/** 内存版 OPFS 目录：支持 keys() 枚举与可控的删除失败 */
class MemoryOpfsDir implements OpfsDirectoryLike {
  dirs = new Map<string, MemoryOpfsDir>();
  files = new Map<string, string>();
  failRemoves = new Set<string>();

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryLike> {
    let sub = this.dirs.get(name);
    if (!sub) {
      if (!options?.create) throw new Error(`dir not found: ${name}`);
      sub = new MemoryOpfsDir();
      this.dirs.set(name, sub);
    }
    return sub;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileLike> {
    if (!this.files.has(name) && !options?.create) {
      throw new Error(`file not found: ${name}`);
    }
    return {
      getFile: async () => ({
        text: async () => this.files.get(name) ?? '',
      }),
      createWritable: async () => {
        let buf = '';
        return {
          write: async (data: string) => {
            buf += data;
          },
          close: async () => {
            this.files.set(name, buf);
          },
        };
      },
    };
  }

  async removeEntry(name: string): Promise<void> {
    if (this.failRemoves.has(name)) throw new Error(`remove failed: ${name}`);
    this.files.delete(name);
    this.dirs.delete(name);
  }

  async *keys(): AsyncIterable<string> {
    for (const name of this.files.keys()) yield name;
  }
}

/** 合法 64 位小写 hex 哈希（按序号唯一） */
const h = (n: number) => n.toString(16).padStart(64, '0');
const ref = (n: number) => `${MEDIA_REF_PREFIX}${h(n)}`;

async function seed(root: MemoryOpfsDir, entries: Record<string, string>): Promise<void> {
  assert.equal(await saveOpfsMedia(entries, root), true);
}

function mediaDir(root: MemoryOpfsDir): MemoryOpfsDir {
  return root.dirs.get('starlore-vault')!.dirs.get('media')!;
}

test('opfsMediaGc: deleteOpfsMedia 只删合法存在的分片，缺失或非法返回 false', async () => {
  const root = new MemoryOpfsDir();
  await seed(root, { [h(1)]: 'blob-a' });

  assert.equal(await deleteOpfsMedia(h(1), root), true);
  assert.equal(mediaDir(root).files.has(`${h(1)}.media`), false);
  assert.deepEqual(await listOpfsMediaHashes(root), []);
  // 不存在：不抛错，返回 false
  assert.equal(await deleteOpfsMedia(h(1), root), false);
  // 非法哈希：一律拒绝
  assert.equal(await deleteOpfsMedia('not-a-hash', root), false);
  assert.equal(await deleteOpfsMedia(h(2).toUpperCase(), root), false);
  assert.equal(await deleteOpfsMedia('c'.repeat(63), root), false);
});

test('opfsMediaGc: 清理孤立分片，保留被引用与被保护的，非法文件名不动', async () => {
  const root = new MemoryOpfsDir();
  const A = h(1);
  const B = h(2);
  const C = h(3);
  const D = h(4);
  await seed(root, { [A]: 'a', [B]: 'b', [C]: 'c', [D]: 'd' });

  // 非法 / 非法长度的分片文件：GC 绝不能碰
  mediaDir(root).files.set('not-a-hash.media', 'junk');
  mediaDir(root).files.set(`${h(10).toUpperCase()}.media`, 'uppercase-hex');
  mediaDir(root).files.set(`${'e'.repeat(63)}.media`, 'too-short');

  const result = await gcOpfsMedia(new Set([A]), {
    customRoot: root,
    protectHashes: new Set([B]),
  });

  assert.deepEqual(result, { scanned: 4, deleted: 2, kept: 2, failed: 0 });
  assert.deepEqual((await listOpfsMediaHashes(root)).sort(), [A, B].sort());
  assert.equal(mediaDir(root).files.has(`${C}.media`), false);
  assert.equal(mediaDir(root).files.has(`${D}.media`), false);
  // 非法文件名未被扫描、未被删除
  assert.equal(mediaDir(root).files.has('not-a-hash.media'), true);
  assert.equal(mediaDir(root).files.has(`${h(10).toUpperCase()}.media`), true);
  assert.equal(mediaDir(root).files.has(`${'e'.repeat(63)}.media`), true);
});

test('opfsMediaGc: maxDeletePerRun 限流，剩余孤立分片留给下一轮', async () => {
  const root = new MemoryOpfsDir();
  await seed(root, { [h(1)]: 'e', [h(2)]: 'f', [h(3)]: 'g' });

  const first = await gcOpfsMedia(new Set(), { customRoot: root, maxDeletePerRun: 2 });
  assert.deepEqual(first, { scanned: 3, deleted: 2, kept: 1, failed: 0 });
  assert.equal((await listOpfsMediaHashes(root)).length, 1);

  const second = await gcOpfsMedia(new Set(), { customRoot: root, maxDeletePerRun: 2 });
  assert.deepEqual(second, { scanned: 1, deleted: 1, kept: 0, failed: 0 });
  assert.deepEqual(await listOpfsMediaHashes(root), []);

  // 限流为 0：只扫描，一个都不删
  await seed(root, { [h(4)]: '1', [h(5)]: '2' });
  const dry = await gcOpfsMedia(new Set(), { customRoot: root, maxDeletePerRun: 0 });
  assert.deepEqual(dry, { scanned: 2, deleted: 0, kept: 2, failed: 0 });
});

test('opfsMediaGc: 单个文件删除失败只记 failed 并继续，不中断整体流程', async () => {
  const root = new MemoryOpfsDir();
  const J = h(6);
  const K = h(7);
  await seed(root, { [J]: 'j', [K]: 'k' });
  mediaDir(root).failRemoves.add(`${J}.media`);

  const result = await gcOpfsMedia(new Set(), { customRoot: root });
  assert.deepEqual(result, { scanned: 2, deleted: 1, kept: 0, failed: 1 });
  assert.equal(mediaDir(root).files.has(`${J}.media`), true, '删除失败的分片仍在');
  assert.equal(mediaDir(root).files.has(`${K}.media`), false);
  assert.deepEqual(await listOpfsMediaHashes(root), [J]);
});

test('opfsMediaGc: 默认单次上限为 50，超出的孤立分片不会被一次清空', async () => {
  const root = new MemoryOpfsDir();
  const total = DEFAULT_GC_MAX_DELETE_PER_RUN + 5;
  const pool: Record<string, string> = {};
  for (let i = 0; i < total; i++) pool[h(i + 1)] = `blob-${i}`;
  await seed(root, pool);

  const result = await gcOpfsMedia(new Set(), { customRoot: root });
  assert.equal(result.scanned, total);
  assert.equal(result.deleted, DEFAULT_GC_MAX_DELETE_PER_RUN);
  assert.equal(result.kept, 5);
  assert.equal(result.failed, 0);
});

test('mediaVault: collectMediaRefs 覆盖全部媒体字段（含世界账本 flags 场景 BGM）', () => {
  const state = {
    characters: [
      {
        id: 'c1',
        avatar: ref(1),
        bgmUrl: ref(2),
        stageModel: { type: 'vrm', modelUrl: ref(3) },
        emotionAvatars: { happy: ref(4), neutral: '🙂' },
      },
    ],
    personas: [{ id: 'p1', avatar: ref(5) }],
    worldbooks: [{ id: 'w1', bgmUrl: ref(6) }],
    sessions: [
      {
        id: 's1',
        messages: [{ id: 'm1', image: { url: ref(7), prompt: '', createdAt: 1 } }],
        worldState: {
          flags: { sceneBgmUrl: ref(8), level: 3, active: true },
        },
      },
    ],
  } as never;

  const refs = collectMediaRefs(state);
  assert.equal(refs.length, 8);
  assert.deepEqual(
    new Set(refs),
    new Set([1, 2, 3, 4, 5, 6, 7, 8].map((n) => h(n)))
  );

  // 对象级缓存：同一对象重复收集直接复用结果（不再全量遍历）
  assert.equal(collectMediaRefs(state), refs);
});

test('mediaVault: 世界账本 flags 里的 data URL 也会沉降，避免 GC 误删仍可播放的 BGM', () => {
  const big = `data:audio/mpeg;base64,${'B'.repeat(6000)}`;
  const state = {
    sessions: [
      {
        id: 's1',
        messages: [],
        worldState: { flags: { sceneBgmUrl: big, mood: 'calm' } },
      },
    ],
  } as never;

  const sunk = sinkMediaInState(state, { canSink: () => true });
  const flag = sunk.state.sessions[0].worldState?.flags.sceneBgmUrl;
  assert.equal(flag, `${MEDIA_REF_PREFIX}${hashMediaValue(big)}`);
  // 非字符串 flag 保持原样
  assert.equal(sunk.state.sessions[0].worldState?.flags.mood, 'calm');

  const refs = collectMediaRefs(sunk.state);
  assert.deepEqual(refs, [hashMediaValue(big)]);
});

test('opfsMediaGc: 以 collectMediaRefs 为保护集时，状态里引用的分片全部存活', async () => {
  const root = new MemoryOpfsDir();
  const used = [1, 2, 3, 4].map(h);
  const orphan = h(9);
  await seed(root, {
    [used[0]]: 'a',
    [used[1]]: 'b',
    [used[2]]: 'c',
    [used[3]]: 'd',
    [orphan]: 'orphan',
  });

  const state = {
    characters: [{ id: 'c1', avatar: ref(1), bgmUrl: ref(2) }],
    personas: [{ id: 'p1', avatar: ref(3) }],
    worldbooks: [{ id: 'w1', bgmUrl: ref(4) }],
    sessions: [
      {
        id: 's1',
        messages: [],
        worldState: { flags: { sceneBgm: ref(1) } },
      },
    ],
  } as never;

  const referenced = new Set(collectMediaRefs(state));
  const result = await gcOpfsMedia(referenced, { customRoot: root });

  assert.deepEqual(result, { scanned: 5, deleted: 1, kept: 4, failed: 0 });
  assert.equal(mediaDir(root).files.has(`${orphan}.media`), false);
  for (const hash of used) {
    assert.equal(mediaDir(root).files.has(`${hash}.media`), true);
  }
});
