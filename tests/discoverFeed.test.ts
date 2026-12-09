import assert from 'node:assert/strict';
import test from 'node:test';
import { STARTER_PACKS } from '../src/data/starterPacks.ts';
import {
  parseDiscoverFeedJson,
  toImportedCharacter,
} from '../src/utils/discoverFeed.ts';

test('starterPacks: all built-in packs use MIT license and convert cleanly with worldbook', () => {
  assert.ok(STARTER_PACKS.length >= 3);
  for (const pack of STARTER_PACKS) {
    assert.ok(pack.license.includes('MIT'));
    assert.ok(pack.name.trim().length > 0);
    assert.ok(pack.firstMessage.trim().length > 0);
    const imported = toImportedCharacter(pack);
    assert.equal(imported.name, pack.name);
    if (pack.worldbook) {
      assert.ok(imported.attachWorldbook);
      assert.equal(imported.attachWorldbook?.entries.length, pack.worldbook.entries.length);
    }
  }
});

test('discoverFeed: parses valid JSON feed with license and worldbook entries', () => {
  const raw = JSON.stringify({
    name: '测试开源源',
    license: 'CC0-1.0',
    items: [
      {
        name: '测试角色',
        avatar: '📖',
        tagline: '图书管理员',
        tags: ['日常'],
        personality: '安静',
        speakingStyle: '轻声细语',
        scenario: '旧书店',
        firstMessage: '欢迎光临。',
        worldbook: {
          name: '旧书店设定',
          entries: [
            { title: '地下书库', keywords: ['书库', '钥匙'], content: '藏着绝版书。' },
          ],
        },
      },
    ],
  });

  const feed = parseDiscoverFeedJson(raw);
  assert.equal(feed.name, '测试开源源');
  assert.equal(feed.license, 'CC0-1.0');
  assert.equal(feed.items.length, 1);
  assert.equal(feed.items[0].license, 'CC0-1.0');
  assert.equal(feed.items[0].worldbook?.entries.length, 1);
});

test('discoverFeed: rejects malformed JSON or missing items', () => {
  assert.throws(() => parseDiscoverFeedJson('{bad json'), /合法的 JSON/);
  assert.throws(() => parseDiscoverFeedJson('{"name":"empty"}'), /缺少 items/);
});
