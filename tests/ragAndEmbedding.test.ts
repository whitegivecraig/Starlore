import assert from 'node:assert/strict';
import test from 'node:test';
import { makeEmbeddingKey } from '../src/utils/embeddingCache.ts';
import { retrieveRelevantHistory } from '../src/utils/ragMemory.ts';

test('ragMemory: synonym expansion recalls cross-expression history without exact keyword match', () => {
  const omitted = [
    { role: 'user' as const, content: '今天中午吃了一碗清汤面，味道还不错。' },
    { role: 'assistant' as const, content: '我把那把刻着银色星辰的青铜钥匙放进书桌第二个抽屉了。' },
    { role: 'user' as const, content: '外面的雨好像越下越大了，先把窗户关上吧。' },
  ];
  const query = [
    { role: 'user' as const, content: '那件用来开锁的东西你收在哪里了？' },
  ];

  const hits = retrieveRelevantHistory(omitted, query, 2);
  assert.ok(hits.length >= 1);
  assert.ok(hits[0].content.includes('青铜钥匙'));
});

test('ragMemory: exact keyword match outranks synonym-only match', () => {
  const omitted = [
    { role: 'assistant' as const, content: '我们当时在屋顶上许下过誓言，绝对不会背叛彼此。' },
    { role: 'assistant' as const, content: '我们当时拉钩做过约定，天亮后就一起离开这座城市。' },
  ];
  const query = [{ role: 'user' as const, content: '还记得我们之前的约定吗？' }];

  const hits = retrieveRelevantHistory(omitted, query, 1);
  assert.equal(hits.length, 1);
  assert.ok(hits[0].content.includes('约定'));
});

test('embeddingCache: makeEmbeddingKey isolates session, model, and message index', () => {
  const k1 = makeEmbeddingKey('sess-1', ' text-embedding-3-small ', 4);
  const k2 = makeEmbeddingKey('sess-1', 'bge-m3', 4);
  const k3 = makeEmbeddingKey('sess-2', 'text-embedding-3-small', 4);
  assert.equal(k1, 'sess-1::text-embedding-3-small::4');
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
});
