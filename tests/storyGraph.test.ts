import test from 'node:test';
import assert from 'node:assert/strict';
import type { Character, ChatSession, SessionSummary, UserPersona } from '../src/types/index.ts';
import {
  buildSessionBranchTree,
  buildSessionTimeline,
  diffSessions,
  exportStoryReportHtml,
} from '../src/utils/storyGraph.ts';

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 's1',
    title: '主线剧情',
    characterId: 'c1',
    personaId: 'p1',
    messages: [
      { id: 'm1', role: 'assistant', content: '欢迎来到雾港。', timestamp: 1 },
      { id: 'm2', role: 'user', content: '你好。', timestamp: 2 },
    ],
    updatedAt: 100,
    ...overrides,
  };
}

test('storyGraph: buildSessionBranchTree builds parent-child tree and promotes orphans', () => {
  const root = makeSession({ id: 'root', title: '主线', updatedAt: 200 });
  const child1 = makeSession({
    id: 'b1',
    title: '分支1',
    parentSessionId: 'root',
    branchPointPreview: '分叉点内容',
    branchCreatedAt: 210,
    updatedAt: 210,
  });
  const grandChild = makeSession({
    id: 'b1-1',
    title: '子分支',
    parentSessionId: 'b1',
    branchCreatedAt: 220,
    updatedAt: 220,
  });
  const orphan = makeSession({
    id: 'orphan',
    title: '孤儿分支',
    parentSessionId: 'deleted-parent',
    updatedAt: 150,
  });

  const tree = buildSessionBranchTree([root, child1, grandChild, orphan]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].session.id, 'root');
  assert.equal(tree[0].children.length, 1);
  assert.equal(tree[0].children[0].session.id, 'b1');
  assert.equal(tree[0].children[0].children[0].session.id, 'b1-1');
  assert.equal(tree[1].session.id, 'orphan');
  assert.equal(tree[1].depth, 0);
});

test('storyGraph: buildSessionTimeline combines summaries and recent message chunks', () => {
  const messages = Array.from({ length: 18 }, (_, i) => ({
    id: `m-${i}`,
    role: (i % 2 === 0 ? 'assistant' : 'user') as 'assistant' | 'user',
    content: `第${i + 1}条对话`,
    timestamp: i + 1,
  }));
  const session = makeSession({ id: 's1', messages });
  const summaries: SessionSummary[] = [
    {
      id: 'sum1',
      sessionId: 's1',
      fromIndex: 0,
      toIndex: 10,
      messageCount: 10,
      content: '前十条摘要内容',
      createdAt: 10,
      source: 'auto',
      shareable: true,
    },
  ];

  const timeline = buildSessionTimeline(session, summaries);
  assert.equal(timeline.length, 2);
  assert.equal(timeline[0].source, 'summary');
  assert.equal(timeline[0].anchorMessageId, 'm-0');
  assert.equal(timeline[0].summary, '前十条摘要内容');
  assert.equal(timeline[1].source, 'chunk');
  assert.equal(timeline[1].fromIndex, 10);
  assert.equal(timeline[1].toIndex, 18);
});

test('storyGraph: diffSessions compares variables, cast, and plot goals', () => {
  const chars: Character[] = [
    {
      id: 'c1',
      name: '莉娅',
      avatar: '',
      tagline: '',
      personality: '',
      scenario: '',
      speakingStyle: '',
      firstMessage: '',
      exampleDialogue: '',
      createdAt: 1,
    },
    {
      id: 'c2',
      name: '凯文',
      avatar: '',
      tagline: '',
      personality: '',
      scenario: '',
      speakingStyle: '',
      firstMessage: '',
      exampleDialogue: '',
      createdAt: 2,
    },
  ];

  const sA = makeSession({
    id: 'a',
    variables: { hp: 100, gold: 50 },
    castIds: ['c2'],
    plot: {
      enabled: true,
      premise: '',
      rules: '',
      goals: [{ id: 'g1', text: '找到钥匙', done: true }],
    },
  });
  const sB = makeSession({
    id: 'b',
    variables: { hp: 80, gold: 50, key: 1 },
    castIds: [],
    plot: {
      enabled: true,
      premise: '',
      rules: '',
      goals: [{ id: 'g1', text: '找到钥匙', done: false }],
    },
  });

  const diff = diffSessions(sA, sB, chars);
  assert.equal(diff.variableDiffs.length, 2);
  assert.deepEqual(diff.castOnlyInA, ['凯文']);
  assert.deepEqual(diff.castOnlyInB, []);
  assert.deepEqual(diff.goalsDoneA, ['找到钥匙']);
  assert.deepEqual(diff.goalsDoneB, []);
});

test('storyGraph: exportStoryReportHtml escapes HTML and includes summary & dialogue', () => {
  const char: Character = {
    id: 'c1',
    name: '莉娅',
    avatar: '',
    tagline: '',
    personality: '',
    scenario: '',
    speakingStyle: '',
    firstMessage: '',
    exampleDialogue: '',
    createdAt: 1,
  };
  const persona: UserPersona = {
    id: 'p1',
    name: '旅人',
    avatar: '',
    description: '',
  };
  const session = makeSession({
    title: '雾港夜谈',
    messages: [
      { id: 'm1', role: 'assistant', content: '你好 <script>alert(1)</script>', timestamp: 1 },
      { id: 'm2', role: 'user', kind: 'directive', content: '镜头拉远', timestamp: 2 },
    ],
  });

  const html = exportStoryReportHtml({
    session,
    character: char,
    personas: [persona],
    cast: [],
    summary: '第一幕总结',
  });
  assert.equal(html.includes('雾港夜谈'), true);
  assert.equal(html.includes('第一幕总结'), true);
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('&lt;script&gt;'), true);
});
