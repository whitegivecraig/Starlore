import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage, Worldbook } from '../src/types/index.ts';
import { resolveCurrentLocationStatus } from '../src/utils/locationCard.ts';

const sampleWorldbook: Worldbook = {
  id: 'wb-1',
  name: '雾港',
  description: '',
  entries: [
    {
      id: 'e-1',
      title: '旧灯塔酒馆',
      keywords: ['旧灯塔酒馆', '酒馆'],
      content: '海风呼啸的港口角落，木制招牌在雨夜里吱呀作响，壁炉常年亮着暖黄的火光。',
      enabled: true,
      alwaysActive: false,
    },
    {
      id: 'e-2',
      title: '全局世界观',
      keywords: [],
      content: '常驻条目',
      enabled: true,
      alwaysActive: true,
    },
  ],
};

test('locationCard: prefers variable location, time, weather and matches worldbook lore', () => {
  const status = resolveCurrentLocationStatus({
    variables: {
      当前地点: '旧灯塔酒馆',
      时间: '23:40 · 雨夜',
      天气: '细雨',
    },
    messages: [],
    worldbook: sampleWorldbook,
  });

  assert.equal(status.location, '旧灯塔酒馆');
  assert.equal(status.source, 'variable');
  assert.equal(status.time, '23:40 · 雨夜');
  assert.equal(status.weather, '细雨');
  assert.equal(status.loreTitle, '旧灯塔酒馆');
  assert.equal(status.loreSummary?.includes('壁炉'), true);
});

test('locationCard: falls back to place marker in recent messages when variable is absent', () => {
  const msgs: ChatMessage[] = [
    {
      id: 'm1',
      role: 'assistant',
      content: '我们穿过石板街，走进角落的店门。\n【新地点：钟表匠阁楼|摆满齿轮与怀表的小阁楼|安静】',
      timestamp: 1,
    },
  ];
  const status = resolveCurrentLocationStatus({
    messages: msgs,
    worldbook: sampleWorldbook,
  });

  assert.equal(status.location, '钟表匠阁楼');
  assert.equal(status.source, 'marker');
});

test('locationCard: falls back to non-constant matched worldbook entry if no variable/marker', () => {
  const status = resolveCurrentLocationStatus({
    messages: [],
    worldbook: sampleWorldbook,
    matchedEntryTitles: ['全局世界观', '旧灯塔酒馆'],
  });

  assert.equal(status.location, '旧灯塔酒馆');
  assert.equal(status.source, 'worldbook');
});
