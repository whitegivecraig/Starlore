import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, DEFAULT_MEDIA_CONFIG } from '../src/data/presets.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';
import { buildSyncBundle } from '../src/utils/syncBundle.ts';
import {
  buildDesktopHandoffIntent,
  DESKTOP_HANDOFF_MEDIA_QUERY,
} from '../src/utils/syncHandoff.ts';

test('手机 → 电脑接力：只落在导出并聚焦，不在打开时自动导出', () => {
  const intent = buildDesktopHandoffIntent();
  assert.equal(intent.mode, 'export');
  assert.equal(intent.focusExport, true);
  assert.equal(intent.autoStart, false);
});

test('手机引导条断点与 Tailwind md（768px）对齐', () => {
  const match = /max-width:\s*(\d+)px/.exec(DESKTOP_HANDOFF_MEDIA_QUERY);
  assert.ok(match, '断点媒体查询应包含 max-width');
  assert.equal(Number(match[1]), 767);
});

test('导出同步包始终剥离 API Key 与生图/语音凭据', () => {
  const secret = 'sk-handoff-secret-never-leave-device';
  const state = {
    characters: [],
    worldbooks: [],
    personas: [],
    sessions: [],
    summaries: [],
    activeSessionId: '',
    apiConfig: {
      ...DEFAULT_API_CONFIG,
      apiKey: secret,
      proxyToken: secret,
      embeddingApiKey: secret,
      sidecar: { ...DEFAULT_API_CONFIG, apiKey: secret },
      profiles: [
        {
          id: 'p-secret',
          name: '主配置',
          config: { ...DEFAULT_API_CONFIG, apiKey: secret },
        },
      ],
    },
    mediaConfig: {
      image: { ...DEFAULT_MEDIA_CONFIG.image, apiKey: secret },
      voice: {
        ...DEFAULT_MEDIA_CONFIG.voice,
        ttsApiKey: secret,
        sttApiKey: secret,
      },
    },
    balance: null,
    textRules: [],
    extensions: [],
  } as unknown as PersistedState;

  const bundle = buildSyncBundle(state, true);
  const serialized = JSON.stringify(bundle);
  assert.equal(serialized.includes(secret), false, '同步包中不应出现任何 API Key 明文');
  assert.equal(bundle.state.apiConfig.apiKey, '');
  assert.equal(bundle.state.mediaConfig.image.apiKey, '');
  assert.equal(bundle.state.mediaConfig.voice.ttsApiKey, '');
  assert.equal(bundle.state.apiConfig.profiles?.[0]?.config.apiKey, '');
});