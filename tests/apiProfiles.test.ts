import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import type { ApiConfig } from '../src/types/index.ts';
import {
  activeProfileOf,
  deleteApiProfile,
  ensureApiProfiles,
  mirrorActiveProfile,
  renameApiProfile,
  saveApiProfile,
  suggestProfileName,
  switchApiProfile,
} from '../src/utils/apiProfiles.ts';
import { parseSyncPayload } from '../src/utils/syncBundle.ts';

function deepseekConfig(key: string): ApiConfig {
  return {
    ...DEFAULT_API_CONFIG,
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: key,
  };
}

test('旧配置升级：自动建立一个当前档位并按厂商命名', () => {
  const next = ensureApiProfiles(deepseekConfig('sk-a'));
  assert.equal(next.profiles?.length, 1);
  assert.match(next.profiles![0].name, /DeepSeek/);
  assert.equal(next.activeProfileId, next.profiles![0].id);
  assert.equal(next.profiles![0].config.apiKey, 'sk-a');
  assert.equal(suggestProfileName(deepseekConfig('sk-a')), 'DeepSeek');
  assert.equal(suggestProfileName({ ...DEFAULT_API_CONFIG, baseUrl: 'http://127.0.0.1:11434/v1' }), '本地服务');
});

test('另存多档：同名自动加后缀，当前档位指向新建档', () => {
  let state = ensureApiProfiles(deepseekConfig('sk-a'));
  state = saveApiProfile(state, 'DeepSeek');
  state = saveApiProfile(state, 'DeepSeek');
  assert.deepEqual(
    state.profiles!.map((p) => p.name),
    ['DeepSeek', 'DeepSeek（2）', 'DeepSeek（3）']
  );
  assert.equal(state.profiles!.length, 3);
  assert.equal(state.activeProfileId, state.profiles![2].id);
  assert.equal(activeProfileOf(state)?.name, 'DeepSeek（3）');
});

test('编辑回写：顶层字段变化后镜像进当前档位，其它档保持原样', () => {
  let state = saveApiProfile(ensureApiProfiles(deepseekConfig('sk-a')), '备用');
  const firstId = state.profiles![0].id;
  state = switchApiProfile(state, firstId);
  state = mirrorActiveProfile({ ...state, model: 'deepseek-reasoner', apiKey: 'sk-edited' });
  assert.equal(state.profiles![0].config.model, 'deepseek-reasoner');
  assert.equal(state.profiles![0].config.apiKey, 'sk-edited');
  assert.equal(state.profiles![1].config.apiKey, 'sk-a');
  assert.equal(state.profiles![1].config.model, 'deepseek-chat');
});

test('切换档位：把目标档位整组载入顶层，且先保存当前编辑', () => {
  let state = saveApiProfile(ensureApiProfiles(deepseekConfig('sk-a')), 'OpenAI');
  const targetId = state.activeProfileId!;
  const firstId = state.profiles![0].id;
  state = switchApiProfile(state, firstId);
  state = mirrorActiveProfile({ ...state, apiKey: 'sk-unsaved' });
  state = switchApiProfile(state, targetId);
  assert.equal(state.apiKey, 'sk-a');
  assert.equal(state.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(state.profiles![0].config.apiKey, 'sk-unsaved');
  assert.equal(state.activeProfileId, targetId);
});

test('切换后各档互不污染：OpenAI 与 DeepSeek 可并存', () => {
  let state = ensureApiProfiles(deepseekConfig('sk-ds'));
  state = saveApiProfile(
    { ...state, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-oa', model: 'gpt-4o' },
    'OpenAI'
  );
  const dsId = state.profiles![0].id;
  state = switchApiProfile(state, dsId);
  assert.equal(state.apiKey, 'sk-ds');
  assert.equal(state.model, 'deepseek-chat');
  const oaId = state.profiles![1].id;
  state = switchApiProfile(state, oaId);
  assert.equal(state.apiKey, 'sk-oa');
  assert.equal(state.model, 'gpt-4o');
  assert.equal(state.profiles!.length, 2);
});

test('重命名与删除：重名加后缀，删除当前档自动切到剩余第一档，最后一档不可删', () => {
  let state = saveApiProfile(ensureApiProfiles(deepseekConfig('sk-a')), '备用');
  const current = state.activeProfileId!;
  state = renameApiProfile(state, current, 'DeepSeek');
  assert.equal(activeProfileOf(state)?.name, 'DeepSeek（2）');
  state = deleteApiProfile(state, current);
  assert.equal(state.profiles!.length, 1);
  assert.equal(state.activeProfileId, state.profiles![0].id);
  assert.equal(state.apiKey, 'sk-a');
  assert.equal(deleteApiProfile(state, state.profiles![0].id), state);
});

test('非法切换与脏档位不会破坏状态', () => {
  const state = ensureApiProfiles(deepseekConfig('sk-a'));
  assert.equal(switchApiProfile(state, 'not-exist'), state);
  const dirty = ensureApiProfiles({
    ...deepseekConfig('sk-a'),
    profiles: [{ id: 'bad' }, null, ...(state.profiles ?? [])] as never,
  });
  assert.equal(dirty.profiles!.length, 1);
});

test('旧存档与同步包导入后同样自动带配置档', () => {
  const legacy = normalizePersistedState({
    characters: [],
    sessions: [],
    apiConfig: deepseekConfig('sk-legacy'),
  });
  assert.equal(legacy.apiConfig.profiles?.length, 1);
  assert.equal(legacy.apiConfig.apiKey, 'sk-legacy');

  const bundle = JSON.stringify({
    schemaVersion: 2,
    exportedAt: Date.now(),
    includesImages: true,
    state: {
      characters: [{ id: 'c1', name: '测试' }],
      sessions: [{ id: 's1', title: '测试', characterId: 'c1', messages: [], updatedAt: 1 }],
      apiConfig: deepseekConfig('sk-bundle'),
    },
  });
  const parsed = parseSyncPayload(bundle);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.payload.state.apiConfig.profiles?.length, 1);
    assert.equal(parsed.payload.state.apiConfig.apiKey, 'sk-bundle');
  }
});
