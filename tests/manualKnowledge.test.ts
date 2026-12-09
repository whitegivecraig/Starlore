import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MANUAL_SLICES,
  getManualSlice,
  listManualCategories,
  searchManual,
} from '../src/data/manualKnowledge.ts';
import { SETTINGS_TABS } from '../src/utils/agentWorkbench.ts';
import { buildWeightedQueryTokens, scoreBm25, tokenize } from '../src/utils/bm25.ts';

// ───────────────────────────── bm25 基础件 ─────────────────────────────

test('bm25: 中文按相邻双字切分，英文整词保留', () => {
  assert.deepEqual(tokenize('世界书'), ['世界', '界书']);
  assert.deepEqual(tokenize('a'), []);
  assert.deepEqual(tokenize('ab'), ['ab']);
  assert.deepEqual(tokenize('世界书 worldbook'), ['世界', '界书', 'worldbook']);
  assert.deepEqual(tokenize('  ！！  '), []);
});

test('bm25: 同义词扩展权重低于原词', () => {
  const weights = buildWeightedQueryTokens('酒馆');
  assert.equal(weights.get('酒馆'), 1.0);
  // 「客栈」是同义词，扩展出来的 token 权重应为 0.45
  assert.equal(weights.get('客栈'), 0.45);
});

test('bm25: 精确命中得分高于只靠同义词命中', () => {
  const docs = [
    { tokens: tokenize('今天去了酒馆喝酒') },
    { tokens: tokenize('今天去了客栈喝酒') },
  ];
  const scores = scoreBm25(docs, buildWeightedQueryTokens('酒馆'));
  assert.ok(scores[0] > scores[1], `原词命中应更高：${scores[0]} vs ${scores[1]}`);
  assert.ok(scores[1] > 0, '同义词命中仍应有分');
});

test('bm25: 空输入不炸且返回零分', () => {
  assert.deepEqual(scoreBm25([], buildWeightedQueryTokens('世界书')), []);
  assert.deepEqual(scoreBm25([{ tokens: ['世界'] }], new Map()), [0]);
});

// ───────────────────────────── 手册数据完整性 ─────────────────────────────

test('manual: 切片 id 唯一且字段齐全', () => {
  const ids = MANUAL_SLICES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'id 不得重复');
  for (const s of MANUAL_SLICES) {
    assert.ok(s.title.trim().length > 0, `${s.id} 缺标题`);
    assert.ok(s.keywords.trim().length > 0, `${s.id} 缺关键词`);
    assert.ok(s.content.trim().length >= 30, `${s.id} 正文过短`);
  }
});

test('manual: tab 取值必须落在真实 SettingsTab 全集内', () => {
  const tabs = new Set<string>(SETTINGS_TABS);
  for (const s of MANUAL_SLICES) {
    if (s.tab === undefined) continue;
    assert.ok(tabs.has(s.tab), `${s.id} 的 tab「${s.tab}」不在 SettingsTab 里`);
  }
});

test('manual: 分类清单与实际切片一致', () => {
  const categories = listManualCategories();
  for (const s of MANUAL_SLICES) {
    assert.ok(categories.includes(s.category), `${s.id} 的分类未登记`);
  }
});

test('manual: 必须写明仅本地生效的三个字段', () => {
  const slice = getManualSlice('local-only-params');
  assert.ok(slice, '缺少 local-only-params 排错条目');
  for (const kw of ['minP', '重复惩罚', '关闭思考']) {
    assert.ok(slice.content.includes(kw), `排错条目未提到 ${kw}`);
  }
});

// ───────────────────────────── 检索质量 ─────────────────────────────

test('manual: 典型排错问题能召回对应条目', () => {
  const cases: Array<[string, string]> = [
    ['为什么世界书没触发？', 'worldbook-not-triggered'],
    ['设定被预算裁掉了怎么办', 'worldbook-budget-cut'],
    ['改了 minP 云端接口没反应', 'local-only-params'],
    ['回车键怎么改成换行', 'enter-key'],
    ['接口报跨域 CORS 被拦截', 'cors-proxy'],
    ['回复老是被截断', 'reply-truncated'],
    ['怎么导入酒馆角色卡', 'import-char'],
  ];
  for (const [query, expectedId] of cases) {
    const hits = searchManual(query, 5);
    assert.ok(
      hits.some((h) => h.id === expectedId),
      `「${query}」应当召回 ${expectedId}，实际：${hits.map((h) => h.id).join('、') || '无'}`
    );
  }
});

test('manual: 召回条数受 topK 约束', () => {
  assert.equal(searchManual('世界书', 3).length, 3);
  assert.ok(searchManual('世界书', 5).length <= 5);
});

test('manual: 空查询与无命中查询返回空数组', () => {
  assert.deepEqual(searchManual(''), []);
  assert.deepEqual(searchManual('   '), []);
  assert.deepEqual(searchManual('世界书', 0), []);
  assert.deepEqual(searchManual('！！！'), []);
  assert.deepEqual(searchManual('zzzqqqxxx'), []);
});

test('manual: 结果按得分降序且带分类与跳转信息', () => {
  const hits = searchManual('世界书 触发 关键词', 5);
  assert.ok(hits.length > 0);
  for (let i = 1; i < hits.length; i += 1) {
    assert.ok(hits[i - 1].score >= hits[i].score, '未按得分降序');
  }
  for (const h of hits) {
    assert.ok(h.category.length > 0);
    assert.equal(typeof h.content, 'string');
  }
  const trigger = hits.find((h) => h.id === 'worldbook-trigger');
  if (trigger) {
    assert.equal(trigger.tab, 'worldbooks');
  }
});

test('manual: 标题命中优先于正文命中', () => {
  // 「跑团规则预设」标题直接命中，应排在只靠正文提及的条目之前
  const hits = searchManual('跑团规则预设', 5);
  assert.ok(hits.length > 0);
  assert.equal(hits[0].id, 'trpg');
});
