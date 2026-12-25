import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RecallIndex,
  buildFactRecallIndex,
  matchFactsWithIndex,
  tokenizeForRecallIndex,
} from '../src/utils/memory/recallIndex.ts';
import type { SessionFact } from '../src/types/index.ts';

describe('recallIndex', () => {
  it('CJK bigram 与 ASCII 词项切分正确', () => {
    const terms = tokenizeForRecallIndex('雾港灯塔 Lighthouse 钥');
    assert.ok(terms.includes('雾港'));
    assert.ok(terms.includes('港灯'));
    assert.ok(terms.includes('灯塔'));
    assert.ok(terms.includes('lighthouse'));
    assert.ok(terms.includes('钥'));
  });

  it('增量 upsert / 覆盖更新 / remove 清理旧词项', () => {
    const idx = new RecallIndex();
    idx.upsert({ id: 'ep-1', text: '灰鲸号搁浅在北礁', msgIndex: 10 });
    assert.equal(idx.size, 1);
    assert.equal(idx.queryCandidates('灰鲸号')[0]?.id, 'ep-1');

    // 覆盖后旧词不再命中
    idx.upsert({ id: 'ep-1', text: '铁锚客栈起火', msgIndex: 12 });
    assert.equal(idx.queryCandidates('灰鲸号').length, 0);
    assert.equal(idx.queryCandidates('铁锚客栈')[0]?.id, 'ep-1');

    assert.equal(idx.remove('ep-1'), true);
    assert.equal(idx.remove('ep-1'), false);
    assert.equal(idx.size, 0);
    assert.equal(idx.queryCandidates('铁锚客栈').length, 0);
  });

  it('支持 maxMsgIndex 分支截断过滤', () => {
    const idx = new RecallIndex();
    idx.upsert({ id: 'ep-early', text: '霜盐藏在木匣里', msgIndex: 16 });
    idx.upsert({ id: 'ep-late', text: '霜盐被倒进海里', msgIndex: 80 });
    const hits = idx.queryCandidates('霜盐', { maxMsgIndex: 40 });
    assert.deepEqual(hits.map((h) => h.id), ['ep-early']);
  });

  it('buildFactRecallIndex 与别名召回', () => {
    const facts: SessionFact[] = [
      {
        id: 'f-1',
        kind: 'item',
        subject: '灰鲸号',
        aliases: ['搁浅的船', '货舱'],
        statement: '船底暗格里藏着航海图',
        status: 'active',
        firstMsgIndex: 4,
        lastMsgIndex: 12,
        origin: 'llm',
        updatedAt: 1,
      },
      {
        id: 'f-2',
        kind: 'place',
        subject: '雾港灯塔',
        aliases: ['最亮的塔'],
        statement: '塔底有一扇锈铁门',
        status: 'active',
        firstMsgIndex: 20,
        lastMsgIndex: 24,
        origin: 'llm',
        updatedAt: 2,
      },
    ];
    const index = buildFactRecallIndex(facts);
    const hits = matchFactsWithIndex(index, '那艘搁浅的船货舱里有什么？');
    assert.equal(hits[0]?.id, 'f-1');
  });
});
