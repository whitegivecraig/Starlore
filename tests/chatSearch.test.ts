import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countMatches,
  filterSessionsByQuery,
  findMatchRanges,
  normalizeQuery,
  searchChatMessages,
  snippetAround,
  splitHighlightParts,
} from '../src/utils/chatSearch.ts';
import type { ChatMessage, ChatSession } from '../src/types/index.ts';

const msg = (id: string, content: string): ChatMessage => ({
  id,
  role: 'assistant',
  content,
  timestamp: 0,
});

test('chatSearch: 匹配区间与计数（大小写不敏感、多处命中、重叠不重复）', () => {
  assert.deepEqual(findMatchRanges('雾港的风很冷', '雾港'), [[0, 2]]);
  assert.deepEqual(findMatchRanges('aaa', 'aa'), [[0, 2]]);
  assert.equal(countMatches('A 和 a 和 A', 'a'), 3);
  assert.equal(countMatches('什么都没有', '关键词'), 0);
  assert.equal(countMatches('任何文本', '   '), 0);
  assert.equal(normalizeQuery('  关键词  '), '关键词');
});

test('chatSearch: splitHighlightParts 保留原文顺序并覆盖全部字符', () => {
  const parts = splitHighlightParts('前AA后Aa尾', 'aa');
  assert.deepEqual(
    parts.map((p) => ({ text: p.text, hit: p.hit })),
    [
      { text: '前', hit: false },
      { text: 'AA', hit: true },
      { text: '后', hit: false },
      { text: 'Aa', hit: true },
      { text: '尾', hit: false },
    ]
  );
  assert.equal(parts.map((p) => p.text).join(''), '前AA后Aa尾');
  assert.deepEqual(splitHighlightParts('无查询', ''), [{ text: '无查询', hit: false }]);
});

test('chatSearch: searchChatMessages 按消息聚合并统计总处数', () => {
  const messages = [
    msg('m1', '第一段没有'),
    msg('m2', '钥匙在抽屉里，抽屉在桌子里'),
    msg('m3', '还是没提到'),
    msg('m4', '抽屉又出现一次：抽屉'),
  ];
  const outcome = searchChatMessages(messages, '抽屉');
  assert.deepEqual(
    outcome.hits.map((h) => [h.message.id, h.index, h.count]),
    [
      ['m2', 1, 2],
      ['m4', 3, 2],
    ]
  );
  assert.equal(outcome.occurrences, 4);

  assert.equal(searchChatMessages(messages, '  ').hits.length, 0);
  // getText 允许按展示态文本检索
  const displayOnly = searchChatMessages(messages, '桌', {
    getText: (m) => (m.id === 'm2' ? '桌面干净' : m.content),
  });
  assert.deepEqual(displayOnly.hits.map((h) => h.message.id), ['m2']);
});

test('chatSearch: snippetAround 以命中处为中心折叠空白', () => {
  const text = '一段很长的话中间夹着关键词然后继续说下去';
  const idx = text.indexOf('关键词');
  const snippet = snippetAround(text, idx, 4);
  assert.ok(snippet.includes('关键词'));
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
  assert.ok(!snippet.includes('\n'));
  const edge = snippetAround('短文本', 0, 4);
  assert.ok(edge.startsWith('短文本'));
});

test('chatSearch: filterSessionsByQuery 标题/角色/消息三路召回', () => {
  const sessions: ChatSession[] = [
    {
      id: 's1',
      title: '雾港回声',
      characterId: 'c1',
      personaId: 'p1',
      messages: [msg('a', '今晚的雾很大')],
      updatedAt: 1,
    },
    {
      id: 's2',
      title: '无关存档',
      characterId: 'c2',
      personaId: 'p1',
      messages: [msg('b', '钥匙藏在书里')],
      updatedAt: 2,
    },
    {
      id: 's3',
      title: '另一个故事',
      characterId: 'c3',
      personaId: 'p1',
      messages: [msg('c', '什么也没有')],
      updatedAt: 3,
    },
  ];
  const nameOf = (id: string) => ({ c1: '雾港侦探', c2: '路人', c3: '旅人' })[id];

  const byContent = filterSessionsByQuery(sessions, nameOf, '钥匙');
  assert.deepEqual(byContent.filtered.map((s) => s.id), ['s2']);
  assert.equal(byContent.matchCounts.get('s2'), 1);

  const byTitle = filterSessionsByQuery(sessions, nameOf, '雾港');
  assert.deepEqual(byTitle.filtered.map((s) => s.id), ['s1']);
  assert.equal(byTitle.matchCounts.size, 0, '标题命中但正文无命中时不该有徽标计数');

  const byChar = filterSessionsByQuery(sessions, nameOf, '旅人');
  assert.deepEqual(byChar.filtered.map((s) => s.id), ['s3']);

  const empty = filterSessionsByQuery(sessions, nameOf, '   ');
  assert.equal(empty.filtered.length, sessions.length);
});
