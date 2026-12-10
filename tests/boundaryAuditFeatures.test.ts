import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG, PRESET_CHARACTERS, PRESET_PERSONAS } from '../src/data/presets.ts';
import { normalizePersistedState, parsePersistedState, uniqueImportedName } from '../src/store/stateNormalizer.ts';
import { normalizePromptBlocks } from '../src/utils/promptPreset.ts';
import { normalizeSummary } from '../src/utils/sessionMemory.ts';
import {
  pickActiveCast,
  resolveWorldbookBudget,
  selectBudgetedWorldbookEntries,
  trimHistoryByCharBudget,
  applyWorldbookGlobalLoreBudget,
} from '../src/utils/contextBudget.ts';
import type { Character, WorldbookEntry } from '../src/types/index.ts';

// ── 存档归一化：脏存档不能炸，也不能静默丢数据 ──────────────────────────────

test('存档边界: 损坏 / 空 / 非对象 JSON 一律返回 null 而不是抛错', () => {
  assert.equal(parsePersistedState(null), null);
  assert.equal(parsePersistedState(''), null);
  assert.equal(parsePersistedState('{'), null);
  assert.equal(parsePersistedState('null'), null);
  assert.equal(parsePersistedState('"字符串"'), null);
  assert.equal(parsePersistedState('123'), null);
});

test('存档边界: 缺角色/缺存档时补内置预设，活动会话指向真实存在的那条', () => {
  const state = normalizePersistedState({});
  assert.ok(state.characters.length > 0);
  assert.ok(state.sessions.length > 0);
  assert.ok(state.sessions.some((s) => s.id === state.activeSessionId));
  assert.equal(state.sessions[0].characterId, state.characters[0].id);

  const withDeadActive = normalizePersistedState({
    characters: PRESET_CHARACTERS,
    personas: PRESET_PERSONAS,
    sessions: [
      {
        id: 'sess-alive',
        title: '活着',
        characterId: PRESET_CHARACTERS[0].id,
        personaId: PRESET_PERSONAS[0].id,
        messages: [],
        updatedAt: 1,
      },
    ],
    activeSessionId: 'sess-ghost',
  });
  assert.equal(withDeadActive.activeSessionId, 'sess-alive');
});

test('存档边界: 数组字段被写成非数组时不会崩溃', () => {
  const state = normalizePersistedState({
    characters: 'not-an-array' as never,
    worldbooks: {} as never,
    summaries: 'x' as never,
    textRules: null as never,
    extensions: 5 as never,
  });
  assert.ok(Array.isArray(state.characters));
  assert.ok(Array.isArray(state.worldbooks));
  assert.deepEqual(state.summaries, []);
  assert.deepEqual(state.textRules, []);
  assert.deepEqual(state.extensions, []);
});

test('存档边界: 旧版默认 OpenAI 且无 key 时自动迁移到新默认，有 key 则保持原样', () => {
  const migrated = normalizePersistedState({
    apiConfig: { ...DEFAULT_API_CONFIG, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '' },
  });
  assert.notEqual(migrated.apiConfig.baseUrl, 'https://api.openai.com/v1');

  const kept = normalizePersistedState({
    apiConfig: { ...DEFAULT_API_CONFIG, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-real' },
  });
  assert.equal(kept.apiConfig.baseUrl, 'https://api.openai.com/v1');
  assert.equal(kept.apiConfig.apiKey, 'sk-real');
});

test('存档边界: 摘要脏数据被逐条过滤，非法条目不阻断其它条目', () => {
  const state = normalizePersistedState({
    summaries: [
      null as never,
      { content: '' } as never,
      { id: 'ok', content: ' 有效摘要 ', sessionId: 's', createdAt: 1 },
      { content: '缺 id 也应收下' } as never,
    ],
  });
  assert.equal(state.summaries.length, 2);
  assert.equal(state.summaries[0].content, '有效摘要');
  assert.ok(state.summaries.every((s) => s.id && s.content));
});

test('导入命名边界: 空名兜底、重名递增、不会生成重复名', () => {
  const used = new Set<string>();
  assert.deepEqual(uniqueImportedName('   ', used), { name: '未命名', renamed: false });
  assert.deepEqual(uniqueImportedName('未命名', used), { name: '未命名（2）', renamed: true });
  assert.deepEqual(uniqueImportedName('未命名', used), { name: '未命名（3）', renamed: true });
  assert.equal(used.size, 3);
});

// ── 提示词预设：结构清洗边界 ────────────────────────────────────────────────

test('预设边界: 空/非数组输入回落到内置块副本（改一份不影响另一份）', () => {
  for (const input of [undefined, null, [], 'x' as never]) {
    const blocks = normalizePromptBlocks(input as never);
    assert.ok(blocks.length > 0);
    blocks[0].content = '被改过';
    const again = normalizePromptBlocks(input as never);
    assert.notEqual(again[0].content, '被改过', '必须返回新对象而不是共享引用');
  }
});

test('预设边界: 重复内置块去重、缺的内置块自动补齐、自定义块深度取整', () => {
  const blocks = normalizePromptBlocks([
    { id: 'b1', name: '系统', kind: 'builtin', builtinKey: 'system_directive', enabled: true, content: 'A' },
    { id: 'b2', name: '系统重复', kind: 'builtin', builtinKey: 'system_directive', enabled: true, content: 'B' },
    {
      id: 'c1',
      name: '自定义',
      kind: 'custom',
      role: 'assistant',
      enabled: true,
      content: 'C',
      position: 'at_depth',
      depth: -3,
    },
    null as never,
    { kind: 'custom', role: 'admin' as never } as never,
  ]);

  const builtinKeys = blocks.filter((b) => b.kind === 'builtin').map((b) => b.builtinKey);
  assert.equal(new Set(builtinKeys).size, builtinKeys.length, '内置块不得重复');
  assert.ok(builtinKeys.includes('chat_history'), '缺失的内置块应被补齐');

  const custom = blocks.find((b) => b.id === 'c1')!;
  assert.equal(custom.depth, 0, '负深度被夹到 0');
  const normalizedRole = blocks.find((b) => b.kind === 'custom' && b.id !== 'c1')!;
  assert.equal(normalizedRole.role, 'system', '非法角色回落到 system');
});

// ── 上下文预算：极值边界 ────────────────────────────────────────────────────

function entry(id: string, content: string): WorldbookEntry {
  return { id, title: `条目${id}`, keywords: [id], content, enabled: true, alwaysActive: false };
}

test('预算边界: 0 表示不限制，负数/未设置回落到下限而不是 0 或负预算', () => {
  assert.equal(resolveWorldbookBudget(0), Number.POSITIVE_INFINITY);
  assert.equal(resolveWorldbookBudget(undefined), 3600);
  assert.equal(resolveWorldbookBudget(-999), 600);
  assert.equal(resolveWorldbookBudget(1), 600);
  assert.equal(resolveWorldbookBudget(1200), 1200);
});

test('预算边界: 预算极小时至少保留首条，其余进 dropped 而不是全丢', () => {
  const entries = [entry('a', '内容'.repeat(50)), entry('b', '内容'.repeat(50)), entry('c', '内容'.repeat(50))];
  const { kept, dropped } = selectBudgetedWorldbookEntries(entries, 10, 0, false, (s) => s);
  assert.equal(kept.length, 1, '首条必须保留，避免整本世界书消失');
  assert.equal(dropped.length, 2);
  assert.equal(kept.length + dropped.length, entries.length);
});

test('预算边界: 总纲超长时按预算比例截断并带提示，空总纲返回空段', () => {
  const wb = { id: 'wb', name: '书', globalLore: '', entries: [] };
  assert.deepEqual(applyWorldbookGlobalLoreBudget(wb, '   ', 3600), { section: '', used: 0 });

  const long = '纲'.repeat(10000);
  const capped = applyWorldbookGlobalLoreBudget(wb, long, 1200);
  assert.ok(capped.section.includes('已按世界书预算截断'));
  assert.ok(capped.used < long.length + 200);

  const unlimited = applyWorldbookGlobalLoreBudget(wb, long, Number.POSITIVE_INFINITY);
  assert.ok(!unlimited.section.includes('截断'));
});

test('预算边界: 历史裁剪在极小预算下仍保留至少两条，其余进 omitted', () => {
  const trimmed = [
    { role: 'user' as const, content: '一'.repeat(500) },
    { role: 'assistant' as const, content: '二'.repeat(500) },
    { role: 'user' as const, content: '三'.repeat(500) },
    { role: 'assistant' as const, content: '四'.repeat(500) },
  ];
  const result = trimHistoryByCharBudget({
    trimmedHistory: trimmed,
    omittedHistory: [],
    maxPromptChars: 1,
    nonHistoryChars: 0,
  });
  assert.ok(result.trimmedHistory.length >= 2);
  assert.equal(result.trimmedHistory.length + result.omittedHistory.length, 4);
});

test('预算边界: 在场人物最多 5 人，空列表与重复引用不报错', () => {
  const chars: Character[] = Array.from({ length: 9 }, (_, i) => ({
    id: `c${i}`,
    name: `角色${i}`,
    personality: '',
    scenario: '',
    speakingStyle: '',
    firstMessage: '',
  }));
  assert.equal(pickActiveCast(chars, [], []).length, 5);
  assert.deepEqual(pickActiveCast([], [], []), []);
  assert.equal(pickActiveCast(chars, ['c1', 'c1'], []).length, 5);
});

// ── 摘要归一化边界 ──────────────────────────────────────────────────────────

test('摘要边界: 空正文被判无效，缺字段补默认值，负数索引按 0 处理', () => {
  assert.equal(normalizeSummary(null), null);
  assert.equal(normalizeSummary(undefined), null);
  assert.equal(normalizeSummary({ content: '   ' }), null);

  const fixed = normalizeSummary({ content: ' 正文 ', fromIndex: -5, toIndex: 1.5 as never });
  assert.ok(fixed);
  assert.equal(fixed!.content, '正文');
  assert.equal(fixed!.fromIndex, 0);
  assert.equal(fixed!.toIndex, 0);
  assert.equal(fixed!.source, 'auto');
  assert.equal(fixed!.shareable, true);
});
