import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scanDialogueEntities } from '../src/utils/memory/entityScanner.ts';
import { parseSpeakerMarker } from '../src/utils/speakerMarker.ts';

describe('500-turn real dialogue regression fixes', () => {
  it('entityScanner 过滤修辞引号动词，保留真实专名', () => {
    const entities = scanDialogueEntities([
      {
        id: 'm1',
        role: 'assistant',
        content: '潮汐正在强行“固化”现实，盐粒“跳动”着流向「雾港灯塔」，墙壁“生长”出盐晶，箱子「T-09」被“重写”。',
        timestamp: 1,
      },
    ]);
    const subjects = entities.map((e) => e.subject);
    assert.ok(subjects.includes('雾港灯塔'), `应保留雾港灯塔，实际: ${subjects.join(', ')}`);
    for (const noise of ['固化', '跳动', '生长', '重写']) {
      assert.equal(subjects.includes(noise), false, `不应把修辞动词「${noise}」当成专名`);
    }
  });

  it('parseSpeakerMarker 干净剥离双层重复的 [角色发言] 前缀', () => {
    const res = parseSpeakerMarker('[潮汐之下 · 导演发言] [潮汐之下 · 导演发言] *空气骤冷。*');
    assert.equal(res.name, '潮汐之下 · 导演');
    assert.equal(res.clean, '*空气骤冷。*');
  });
});
