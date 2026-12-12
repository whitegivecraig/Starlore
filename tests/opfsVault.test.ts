import assert from 'node:assert/strict';
import test from 'node:test';
import type { PersistedState } from '../src/store/useAppStore.ts';
import {
  getOpfsVaultInfo,
  listOpfsMediaHashes,
  loadOpfsMedia,
  loadOpfsVaultState,
  saveOpfsMedia,
  saveShardedOpfsVault,
  type OpfsDirectoryLike,
  type OpfsFileLike,
} from '../src/utils/opfsVault.ts';

class MemoryOpfsDir implements OpfsDirectoryLike {
  dirs = new Map<string, MemoryOpfsDir>();
  files = new Map<string, string>();
  writeCount = new Map<string, number>();
  failWrites = new Set<string>();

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
        if (this.failWrites.has(name)) throw new Error(`write failed: ${name}`);
        let buf = '';
        return {
          write: async (data: string) => {
            buf += data;
          },
          close: async () => {
            this.files.set(name, buf);
            this.writeCount.set(name, (this.writeCount.get(name) ?? 0) + 1);
          },
        };
      },
    };
  }

  async removeEntry(name: string): Promise<void> {
    this.files.delete(name);
    this.dirs.delete(name);
  }
}

function makeState(): PersistedState {
  return {
    characters: [
      {
        id: 'c1',
        name: '林晚',
        avatar: '🌟',
        tagline: '酒馆老板',
        personality: '温柔',
        scenario: '',
        speakingStyle: '',
        firstMessage: '你好',
        exampleDialogue: '',
        createdAt: 1,
      },
    ],
    worldbooks: [],
    personas: [{ id: 'p1', name: '旅人', avatar: '🧑', description: '' }],
    sessions: [
      {
        id: 's1',
        title: '初遇',
        characterId: 'c1',
        personaId: 'p1',
        messages: [{ id: 'm1', role: 'assistant', content: '你好', createdAt: 1 }],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 's2',
        title: '支线',
        characterId: 'c1',
        personaId: 'p1',
        messages: [],
        createdAt: 2,
        updatedAt: 2,
      },
    ],
    summaries: [],
    activeSessionId: 's1',
    apiConfig: {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
      temperature: 0.7,
      maxTokens: 1000,
      contextWindow: 20,
      systemDirective: '',
    },
    mediaConfig: {
      image: { baseUrl: '', apiKey: '', model: '', size: '1024x1024', stylePrompt: '', autoPrompt: true },
      voice: {
        ttsBaseUrl: '',
        ttsApiKey: '',
        ttsModel: '',
        ttsVoice: 'alloy',
        ttsSpeed: 1,
        autoRead: false,
        autoInferVoice: true,
        sttBaseUrl: '',
        sttApiKey: '',
        sttModel: '',
      },
    },
    balance: null,
    textRules: [],
    extensions: [
      {
        id: 'ext-1',
        name: '测试扩展',
        version: '1.0.0',
        description: '',
        mount: 'side-panel',
        enabled: true,
        permissions: [],
        html: '<p>ok</p>',
        updatedAt: 1,
      },
    ],
    seededPresetIds: ['preset-removed'],
  };
}

test('opfsVault: saves shards incrementally, removes deleted sessions, and loads back', async () => {
  const root = new MemoryOpfsDir();
  const s1 = makeState();

  const ok1 = await saveShardedOpfsVault(null, s1, 1000, root);
  assert.equal(ok1, true);

  const info1 = await getOpfsVaultInfo(root);
  assert.equal(info1.supported, true);
  assert.equal(info1.exists, true);
  assert.equal(info1.ts, 1000);
  assert.equal(info1.sessionCount, 2);

  // Incremental update: only session s1 changed, s2 deleted, characters/personas unchanged
  const s2: PersistedState = {
    ...s1,
    sessions: [
      {
        ...s1.sessions[0],
        title: '初遇（已更新）',
        updatedAt: 2000,
      },
    ],
  };

  const ok2 = await saveShardedOpfsVault(s1, s2, 2000, root);
  assert.equal(ok2, true);

  const vaultDir = root.dirs.get('starlore-vault')!;
  const sessionsDir = vaultDir.dirs.get('sessions')!;
  assert.equal(vaultDir.writeCount.get('characters.json'), 1);
  assert.equal(sessionsDir.writeCount.get('s1.json'), 2);
  assert.equal(sessionsDir.files.has('s2.json'), false);

  const loaded = await loadOpfsVaultState(root);
  assert.ok(loaded);
  assert.equal(loaded.ts, 2000);
  assert.equal(loaded.state.sessions?.length, 1);
  assert.equal(loaded.state.sessions?.[0].title, '初遇（已更新）');
  assert.equal(loaded.state.characters?.[0].name, '林晚');
  assert.equal(loaded.state.extensions?.[0].id, 'ext-1');
  assert.deepEqual(loaded.state.seededPresetIds, ['preset-removed']);

  // 仅修改 meta 中的可选字段也必须触发 meta 分片更新。
  const s3: PersistedState = {
    ...s2,
    extensions: s2.extensions?.map((ext) => ({ ...ext, enabled: false })),
    seededPresetIds: [...(s2.seededPresetIds ?? []), 'preset-new'],
  };
  assert.equal(await saveShardedOpfsVault(s2, s3, 3000, root), true);
  const loadedMetaOnly = await loadOpfsVaultState(root);
  assert.equal(loadedMetaOnly?.ts, 3000);
  assert.equal(loadedMetaOnly?.state.extensions?.[0].enabled, false);
  assert.deepEqual(loadedMetaOnly?.state.seededPresetIds, ['preset-removed', 'preset-new']);
});

test('opfsVault: failed data writes keep the previous meta and retry the changed shard', async () => {
  const root = new MemoryOpfsDir();
  const before = makeState();
  assert.equal(await saveShardedOpfsVault(null, before, 1000, root), true);

  const after: PersistedState = {
    ...before,
    sessions: [{ ...before.sessions[0], title: '失败后重试', updatedAt: 2000 }, before.sessions[1]],
  };
  const sessionsDir = root.dirs.get('starlore-vault')!.dirs.get('sessions')!;
  sessionsDir.failWrites.add('s1.json');

  assert.equal(await saveShardedOpfsVault(before, after, 2000, root), false);
  const afterFailure = await loadOpfsVaultState(root);
  assert.equal(afterFailure?.ts, 1000);
  assert.equal(afterFailure?.state.sessions?.[0].title, '初遇');

  sessionsDir.failWrites.clear();
  assert.equal(await saveShardedOpfsVault(before, after, 2000, root), true);
  const afterRetry = await loadOpfsVaultState(root);
  assert.equal(afterRetry?.ts, 2000);
  assert.equal(afterRetry?.state.sessions?.[0].title, '失败后重试');
});

test('opfsVault: media pool writes by hash, indexes snippets, and loads only requested blobs', async () => {
  const root = new MemoryOpfsDir();
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const hashBad = 'not-a-hash';
  const mediaA = `data:image/png;base64,${'A'.repeat(40)}`;
  const mediaB = `data:audio/mpeg;base64,${'B'.repeat(40)}`;

  assert.equal(
    await saveOpfsMedia({ [hashA]: mediaA, [hashB]: mediaB, [hashBad]: 'oops' }, root),
    true
  );
  assert.deepEqual((await listOpfsMediaHashes(root)).sort(), [hashA, hashB].sort());

  // 重复保存同一份媒体不应该让索引膨胀
  assert.equal(await saveOpfsMedia({ [hashA]: mediaA }, root), true);
  assert.equal((await listOpfsMediaHashes(root)).length, 2);

  const loaded = await loadOpfsMedia([hashA, 'c'.repeat(64)], root);
  assert.deepEqual(loaded, { [hashA]: mediaA });
  assert.deepEqual(await loadOpfsMedia([], root), {});

  // 写入失败时不推进索引，后续调用会整段重试
  const mediaDir = root.dirs.get('starlore-vault')!.dirs.get('media')!;
  const hashC = 'c'.repeat(64);
  mediaDir.failWrites.add(`${hashC}.media`);
  assert.equal(await saveOpfsMedia({ [hashC]: mediaA }, root), false);
  assert.deepEqual((await listOpfsMediaHashes(root)).sort(), [hashA, hashB].sort());

  mediaDir.failWrites.clear();
  assert.equal(await saveOpfsMedia({ [hashC]: mediaA }, root), true);
  assert.deepEqual((await loadOpfsMedia([hashC], root))[hashC], mediaA);
});

