import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStoryArcs,
  classifyFactImportance,
  formatStoryArcSection,
} from '../src/utils/memory/storyArc.ts';
import type { SessionFact, SessionSummary } from '../src/types/index.ts';

function makeEpisode(i: number, sessionId = 's1'): SessionSummary {
  return {
    id: `ep-${i}`,
    sessionId,
    kind: 'episode',
    fromIndex: (i - 1) * 16 + 1,
    toIndex: i * 16,
    content: `第${i}幕：主角调查了编号${i}的线索并推进剧情。`,
    createdAt: i * 1000,
  };
}

describe('storyArc', () => {
  it('按完整幕数聚合剧情弧并忽略 legacy 摘要与其它会话', () => {
    const summaries: SessionSummary[] = [
      ...Array.from({ length: 10 }, (_, idx) => makeEpisode(idx + 1)),
      { id: 'leg-1', sessionId: 's1', kind: 'legacy', fromIndex: 1, toIndex: 20, content: '旧摘要', createdAt: 1 },
      makeEpisode(1, 's2'),
    ];
    const facts: SessionFact[] = [
      {
        id: 'f-1',
        kind: 'item',
        subject: '青雀',
        aliases: [],
        statement: '关键信物',
        status: 'active',
        firstMsgIndex: 5,
        lastMsgIndex: 30,
        origin: 'llm',
        updatedAt: 1,
      },
    ];
    const arcs = buildStoryArcs(summaries, 's1', facts, { episodesPerArc: 4, maxDigestChars: 120 });
    assert.equal(arcs.length, 2);
    assert.equal(arcs[0].fromIndex, 1);
    assert.equal(arcs[0].toIndex, 64);
    assert.deepEqual(arcs[0].anchorSubjects, ['青雀']);
    assert.equal(arcs[1].fromIndex, 65);
    assert.equal(arcs[1].toIndex, 128);
    assert.equal(arcs[1].episodeIds.length, 4);
  });

  it('classifyFactImportance 正确分层', () => {
    const base: SessionFact = {
      id: 'f',
      kind: 'clue',
      subject: 'x',
      aliases: [],
      statement: 'y',
      status: 'active',
      firstMsgIndex: 0,
      lastMsgIndex: 0,
      origin: 'llm',
      updatedAt: 1,
    };
    assert.equal(classifyFactImportance({ ...base, pinned: true, status: 'resolved' }), 'core');
    assert.equal(classifyFactImportance({ ...base, kind: 'promise' }), 'core');
    assert.equal(classifyFactImportance({ ...base, status: 'superseded' }), 'ephemeral');
    assert.equal(classifyFactImportance({ ...base, status: 'resolved' }), 'ephemeral');
    assert.equal(classifyFactImportance(base), 'normal');
  });

  it('formatStoryArcSection 按预算倒序保留最新剧情弧', () => {
    const arcs = buildStoryArcs(
      Array.from({ length: 8 }, (_, idx) => makeEpisode(idx + 1)),
      's1',
      [],
      { episodesPerArc: 4 }
    );
    assert.equal(formatStoryArcSection([], 300), '');
    const full = formatStoryArcSection(arcs, 1000);
    assert.ok(full.includes('【往期剧情弧速览】'));
    assert.ok(full.includes('第1卷'));
    assert.ok(full.includes('第2卷'));
    const tight = formatStoryArcSection(arcs, 100);
    assert.ok(tight.includes('第2卷'));
    assert.equal(tight.includes('第1卷'), false);
  });
});
