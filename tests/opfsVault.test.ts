import assert from 'node:assert/strict';
import test from 'node:test';
import type { PersistedState } from '../src/store/useAppStore';
import {
  getOpfsVaultInfo,
  loadOpfsVaultState,
  saveShardedOpfsVault,
  type OpfsDirectoryLike,
  type OpfsFileLike,
} from '../src/utils/opfsVault.ts';

class MemoryOpfsDir implements OpfsDirectoryLike {
  dirs = new Map<string, MemoryOpfsDir>();
  files = new Map<string, string>();
  writeCount = new Map<string, number>();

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
});
