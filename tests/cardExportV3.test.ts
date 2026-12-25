import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildTavernCardPayload } from '../src/utils/cardExport.ts';
import { FALLBACK_CHARACTER } from '../src/data/defaults.ts';

describe('cardExport ST V3 round-trip', () => {
  it('V3 导出保留 group_only_greetings 与 sprites 资产清单', () => {
    const char = {
      ...FALLBACK_CHARACTER,
      name: '海灯守夜人',
      tavernExtensions: {
        group_only_greetings: ['大家好，灯塔刚亮起来。', '  ', '今晚有雾。'],
        customFlag: true,
      },
      emotionAvatars: {
        neutral: 'data:image/png;base64,AAA=',
        happy: 'data:image/webp;base64,BBB=',
      },
    };
    const payload = buildTavernCardPayload(char, undefined, 'chara_card_v3');
    const data = payload.data as Record<string, unknown>;
    assert.equal(payload.spec, 'chara_card_v3');
    assert.equal(payload.spec_version, '3.0');
    assert.deepEqual(data.group_only_greetings, ['大家好，灯塔刚亮起来。', '今晚有雾。']);
    assert.deepEqual(data.assets, [
      { type: 'emotion', name: 'neutral', uri: 'data:image/png;base64,AAA=', ext: 'png' },
      { type: 'emotion', name: 'happy', uri: 'data:image/webp;base64,BBB=', ext: 'webp' },
    ]);
    assert.equal((data.extensions as Record<string, unknown>).customFlag, true);
  });

  it('V2 导出不泄露 V3 顶层 group_only_greetings / assets', () => {
    const char = {
      ...FALLBACK_CHARACTER,
      tavernExtensions: { group_only_greetings: ['群聊开场'] },
      emotionAvatars: { neutral: 'data:image/png;base64,AAA=' },
    };
    const payload = buildTavernCardPayload(char, undefined, 'chara_card_v2');
    const data = payload.data as Record<string, unknown>;
    assert.equal('group_only_greetings' in data, false);
    assert.equal('assets' in data, false);
  });
});
