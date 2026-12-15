import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyWorldStatePatch,
  derivePendingTaskId,
  formatPendingTasksSection,
  MAX_PENDING_TASKS,
  normalizeWorldLedger,
} from '../src/utils/worldState.ts';
import {
  buildWorldStatePatchPrompt,
  hasWorldStatePatch,
  parseWorldStatePatch,
} from '../src/utils/worldEvolve.ts';

const CAST = [
  { id: 'char-lin', name: '林晚' },
  { id: 'char-chen', name: '陈默' },
];

const nameOf = (id: string): string => CAST.find((c) => c.id === id)?.name ?? id;

// ── 归一化：脏数据清洗、码点限长、去重与上限 ────────────────────────────────

test('pendingTasks: 归一化丢弃非数组与脏项，空数组不写字段', () => {
  assert.equal('pendingTasks' in normalizeWorldLedger({ pendingTasks: '坏数据' }), false);
  assert.equal('pendingTasks' in normalizeWorldLedger({ pendingTasks: [] }), false);
  assert.equal('pendingTasks' in normalizeWorldLedger({}), false);

  const ledger = normalizeWorldLedger({
    pendingTasks: [
      null,
      42,
      {},
      { characterName: '   ', task: '去找人' },
      { characterName: '林晚', task: '   ' },
      { characterName: '林晚', task: '去码头查线索', dueHint: '  深夜前回来  ' },
    ],
  });
  assert.deepEqual(ledger.pendingTasks, [
    {
      id: derivePendingTaskId(undefined, '林晚', '去码头查线索'),
      characterName: '林晚',
      task: '去码头查线索',
      dueHint: '深夜前回来',
    },
  ]);
});

test('pendingTasks: 按码点限长（含代理对），按角色+任务去重且最多 6 条', () => {
  const longName = '界'.repeat(30);
  const longTask = '界'.repeat(50);
  const ledger = normalizeWorldLedger({
    pendingTasks: [
      { characterId: 'char-lin', characterName: longName, task: longTask },
      { characterId: 'char-lin', characterName: '林晚', task: '去码头查线索' },
      { characterId: 'char-lin', characterName: '林晚', task: '去码头查线索' },
      ...Array.from({ length: 8 }, (_, i) => ({
        characterId: `char-${i}`,
        characterName: `角色${i}`,
        task: `任务${i}`,
      })),
    ],
  });
  const list = ledger.pendingTasks ?? [];
  assert.equal(list.length, MAX_PENDING_TASKS);
  assert.equal(Array.from(list[0].characterName).length, 24);
  assert.equal(Array.from(list[0].task).length, 40);
  assert.equal(list.filter((task) => task.task === '去码头查线索').length, 1);

  // 代理对按码点计：🌧️ = 2 个码点，截断后应为 24
  const emoji = normalizeWorldLedger({
    pendingTasks: [{ characterName: '🌧️'.repeat(30), task: '看天气' }],
  });
  assert.equal(Array.from(emoji.pendingTasks?.[0].characterName ?? '').length, 24);
});

// ── worldEvolve 解析：pendingTasksAdd / pendingTasksDone ─────────────────────

test('worldEvolve: 解析 pendingTasksAdd，反查 characterId，未知角色保留名字', () => {
  const patch = parseWorldStatePatch(
    JSON.stringify({
      pendingTasksAdd: [
        { who: '林晚', task: '去码头查线索', due: '深夜前回来' },
        { who: '陈默', task: '回营地取药' },
        { who: '路人甲', task: '送一封加急信', due: '' },
        { who: '   ', task: '无效' },
        { who: '林晚', task: 42 },
        null,
        '坏数据',
      ],
    }),
    CAST
  );
  assert.deepEqual(patch.pendingTasksAdd, [
    {
      id: derivePendingTaskId('char-lin', '林晚', '去码头查线索'),
      characterId: 'char-lin',
      characterName: '林晚',
      task: '去码头查线索',
      dueHint: '深夜前回来',
    },
    {
      id: derivePendingTaskId('char-chen', '陈默', '回营地取药'),
      characterId: 'char-chen',
      characterName: '陈默',
      task: '回营地取药',
    },
    {
      id: derivePendingTaskId(undefined, '路人甲', '送一封加急信'),
      characterName: '路人甲',
      task: '送一封加急信',
    },
  ]);
});

test('worldEvolve: pendingTasksAdd 单次最多接受 4 条，脏类型静默忽略', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ who: `角色${i}`, task: `任务${i}` }));
  const patch = parseWorldStatePatch(JSON.stringify({ pendingTasksAdd: items }), []);
  assert.equal(patch.pendingTasksAdd?.length, 4);

  assert.deepEqual(parseWorldStatePatch('{"pendingTasksAdd":{"who":"林晚"}}', CAST), {});
  assert.deepEqual(parseWorldStatePatch('{"pendingTasksAdd":[null,42,{}]}', CAST), {});
});

test('worldEvolve: 解析 pendingTasksDone 并清洗脏项', () => {
  const patch = parseWorldStatePatch('{"pendingTasksDone":[" 林晚 ", "", 42, null, "陈默"]}', CAST);
  assert.deepEqual(patch.pendingTasksDone, ['林晚', '陈默']);

  assert.deepEqual(parseWorldStatePatch('{"pendingTasksDone":"不是数组"}', CAST), {});
  assert.deepEqual(parseWorldStatePatch('{"pendingTasksDone":[]}', CAST), {});
});

// ── 补丁合并：追加 / 覆盖 / 上限 / 移除 ──────────────────────────────────────

test('applyWorldStatePatch: 待办追加幂等、同角色同名覆盖且总数不超 6 条', () => {
  let ledger = applyWorldStatePatch({}, {
    pendingTasksAdd: [
      { id: '', characterName: '林晚', task: '去码头查线索', dueHint: '深夜前回来' },
    ],
  });
  assert.equal(ledger.pendingTasks?.length, 1);
  assert.equal(
    ledger.pendingTasks?.[0].id,
    derivePendingTaskId(undefined, '林晚', '去码头查线索')
  );

  // 同一待办再来一轮：覆盖最新 due，不产生重复条目（幂等）
  ledger = applyWorldStatePatch(ledger, {
    pendingTasksAdd: [
      { id: '', characterName: '林晚', task: '去码头查线索', dueHint: '天亮前回来' },
    ],
  });
  assert.equal(ledger.pendingTasks?.length, 1);
  assert.equal(ledger.pendingTasks?.[0].dueHint, '天亮前回来');

  // 继续追加到超过上限：最早的「林晚」被挤出
  for (let i = 0; i < 6; i += 1) {
    ledger = applyWorldStatePatch(ledger, {
      pendingTasksAdd: [{ id: '', characterName: `角色${i}`, task: `任务${i}` }],
    });
  }
  const names = ledger.pendingTasks?.map((task) => task.characterName) ?? [];
  assert.equal(names.length, MAX_PENDING_TASKS);
  assert.equal(names[0], '角色0');
  assert.equal(names.includes('林晚'), false);
});

test('applyWorldStatePatch: pendingTasksDone 支持按角色名 / 角色 id / 待办 id 移除', () => {
  const ledger = normalizeWorldLedger({
    pendingTasks: [
      {
        id: 'pt:char-lin:去码头查线索',
        characterId: 'char-lin',
        characterName: '林晚',
        task: '去码头查线索',
      },
      {
        id: 'pt:char-chen:回营地取药',
        characterId: 'char-chen',
        characterName: '陈默',
        task: '回营地取药',
      },
      { id: 'pt:路人甲:送信', characterName: '路人甲', task: '送信' },
    ],
  });

  const byName = applyWorldStatePatch(ledger, { pendingTasksDone: [' 林晚 '] });
  assert.deepEqual(byName.pendingTasks?.map((task) => task.characterName), ['陈默', '路人甲']);

  const byCharId = applyWorldStatePatch(ledger, { pendingTasksDone: ['char-chen'] });
  assert.deepEqual(byCharId.pendingTasks?.map((task) => task.characterName), ['林晚', '路人甲']);

  const byTaskId = applyWorldStatePatch(ledger, { pendingTasksDone: ['pt:路人甲:送信'] });
  assert.deepEqual(byTaskId.pendingTasks?.map((task) => task.characterName), ['林晚', '陈默']);

  // 全部移除后字段删除；空白 / 非字符串 token 不误伤
  const none = applyWorldStatePatch(ledger, {
    pendingTasksDone: ['林晚', '陈默', '路人甲'],
  });
  assert.equal('pendingTasks' in none, false);
  const untouched = applyWorldStatePatch(ledger, {
    pendingTasksDone: ['', '   ', 42] as unknown as string[],
  });
  assert.equal(untouched.pendingTasks?.length, 3);
});

test('applyWorldStatePatch: 显式 pendingTasks 完整列表整体替换', () => {
  const ledger = normalizeWorldLedger({
    pendingTasks: [{ id: 'old', characterName: '林晚', task: '去码头查线索' }],
  });
  const replaced = applyWorldStatePatch(ledger, {
    pendingTasks: [{ id: 'new', characterName: '陈默', task: '回营地取药' }],
  });
  assert.deepEqual(replaced.pendingTasks, [
    { id: 'new', characterName: '陈默', task: '回营地取药' },
  ]);
});

// ── formatPendingTasksSection ──────────────────────────────────────────────

test('formatPendingTasksSection: 空账本 / 空数组返回空串', () => {
  assert.equal(formatPendingTasksSection(undefined, nameOf), '');
  assert.equal(formatPendingTasksSection({}, nameOf), '');
  assert.equal(formatPendingTasksSection({ pendingTasks: [] }, nameOf), '');
  assert.equal(
    formatPendingTasksSection({ pendingTasks: [null as never, {} as never] }, nameOf),
    ''
  );
});

test('formatPendingTasksSection: 输出约定的返程提示段', () => {
  const section = formatPendingTasksSection(
    {
      pendingTasks: [
        {
          id: 'a',
          characterId: 'char-lin',
          characterName: '林晚',
          task: '去码头查线索',
          dueHint: '深夜前回来',
        },
        { id: 'b', characterName: '路人甲', task: '去渡口送信' },
      ],
    },
    nameOf
  );
  const expected = [
    '【离队去向与返程约定】',
    '- 林晚：去码头查线索（预计：深夜前回来）',
    '- 路人甲：去渡口送信',
    '（当剧情时间推进到上述预计节点或条件达成时，请自然安排该角色带着进展或结果回到现场，不必等待用户主动提起。）',
  ].join('\n');
  assert.equal(section, expected);

  // nameOf 查不到角色时退回角色名，不把 id 写进正文
  const fallback = formatPendingTasksSection(
    { pendingTasks: [{ id: 'x', characterId: 'ghost', characterName: '无名氏', task: '暗查' }] },
    (id) => id
  );
  assert.match(fallback, /- 无名氏：暗查/);
});

// ── 端到端与向后兼容 ────────────────────────────────────────────────────────

test('端到端: 演化解析 → 账本合并 → 提示段输出，归来后清空', () => {
  const patch = parseWorldStatePatch(
    JSON.stringify({
      presentCharacters: ['林晚'],
      pendingTasksAdd: [{ who: '陈默', task: '回营地取药', due: '半小时后' }],
    }),
    CAST
  );
  assert.equal(hasWorldStatePatch(patch), true);

  const merged = applyWorldStatePatch(
    { presentCharacterIds: ['char-lin', 'char-chen'] },
    patch,
    { replacePresent: true }
  );
  assert.deepEqual(merged.presentCharacterIds, ['char-lin']);
  assert.equal(merged.pendingTasks?.length, 1);
  assert.equal(merged.pendingTasks?.[0].characterId, 'char-chen');

  const section = formatPendingTasksSection(merged, nameOf);
  assert.match(section, /【离队去向与返程约定】/);
  assert.match(section, /陈默：回营地取药（预计：半小时后）/);

  const back = applyWorldStatePatch(
    merged,
    parseWorldStatePatch('{"pendingTasksDone":["陈默"]}', CAST)
  );
  assert.equal('pendingTasks' in back, false);
  assert.equal(formatPendingTasksSection(back, nameOf), '');
});

test('worldEvolve: 提示词带待办字段说明，并把离队待办压进当前账本摘要', () => {
  const prompt = buildWorldStatePatchPrompt({
    ledger: {
      presentCharacterIds: ['char-lin'],
      pendingTasks: [
        {
          id: 'pt:char-chen:回营地取药',
          characterId: 'char-chen',
          characterName: '陈默',
          task: '回营地取药',
          dueHint: '半小时后',
        },
      ],
    },
    recentMessages: [{ role: 'assistant', content: '雨下大了。', speakerName: '林晚' }],
    cast: CAST,
  });
  assert.match(prompt, /"pendingTasksAdd"/);
  assert.match(prompt, /"pendingTasksDone"/);
  assert.match(prompt, /离队未归：陈默=回营地取药（预计：半小时后）/);
});

test('worldEvolve: hasWorldStatePatch 认待办增量', () => {
  assert.equal(
    hasWorldStatePatch({
      pendingTasksAdd: [{ id: 'x', characterName: '林晚', task: '去码头' }],
    }),
    true
  );
  assert.equal(hasWorldStatePatch({ pendingTasksDone: ['林晚'] }), true);
  assert.equal(hasWorldStatePatch({ pendingTasksAdd: [] }), false);
});

test('向后兼容: 旧存档无待办字段时不凭空出现，普通补丁不受影响', () => {
  const legacy = normalizeWorldLedger({ timeLabel: '黄昏' });
  assert.equal('pendingTasks' in legacy, false);

  const patched = applyWorldStatePatch(legacy, { location: '码头' });
  assert.equal(patched.location, '码头');
  assert.equal('pendingTasks' in patched, false);

  // 旧格式直接给完整 pendingTasks 也能规范化保存并补出稳定 id
  const upgraded = applyWorldStatePatch(legacy, {
    pendingTasks: [{ characterId: 'char-lin', characterName: '林晚', task: '找线人' }],
  });
  assert.equal(
    upgraded.pendingTasks?.[0].id,
    derivePendingTaskId('char-lin', '林晚', '找线人')
  );
});

// ── 多对象输出解析：小模型常把补丁拆成相连的多个 JSON 对象 ───────────────────

test('解析: 两个相连 JSON 对象时字段全部收齐（地点 + pendingTasksAdd）', () => {
  const raw =
    '{"location":"码头","timeLabel":"清晨"},{"pendingTasksAdd":[{"who":"林晚","task":"去北礁航道查航标","dueHint":"天亮前回来"}]}';
  const patch = parseWorldStatePatch(raw, CAST);
  assert.equal(patch.location, '码头');
  assert.equal(patch.timeLabel, '清晨');
  assert.ok(Array.isArray(patch.pendingTasksAdd));
  assert.equal((patch.pendingTasksAdd as unknown[]).length, 1);
  assert.equal(hasWorldStatePatch(patch), true);
});

test('解析: 跨对象的 pendingTasksAdd 求并集、按内容去重', () => {
  const raw =
    '{"presentCharacters":["陈默"],"pendingTasksAdd":[{"who":"林晚","task":"查航标"}]}' +
    ',{"pendingTasksAdd":[{"who":"陈默","task":"修船"},{"who":"林晚","task":"查航标"}]}' +
    ',{"flags":{"北礁":"已探明"}}';
  const patch = parseWorldStatePatch(raw, CAST);
  assert.deepEqual(patch.presentCharacterIds, ['char-chen']);
  assert.equal(patch.flags?.['北礁'], '已探明');
  const adds = (patch.pendingTasksAdd as Array<{ characterName?: string; task?: string }>) ?? [];
  assert.equal(adds.length, 2);
  assert.deepEqual(
    adds.map((a) => `${a.characterName}:${a.task}`).sort(),
    ['林晚:查航标', '陈默:修船']
  );
});

test('解析: 坏对象跳过，后续合法对象仍被采用', () => {
  const raw = '{这不是 JSON},{"pendingTasksDone":["林晚"]}';
  const patch = parseWorldStatePatch(raw, CAST);
  assert.deepEqual(patch.pendingTasksDone, ['林晚']);
  assert.equal(patch.location, undefined);
});

test('解析: 同名字段先到者优先，后出现的值不覆盖', () => {
  const raw = '{"location":"码头"},{"location":"客栈"},{"weather":"雨"}';
  const patch = parseWorldStatePatch(raw, CAST);
  assert.equal(patch.location, '码头');
  assert.equal(patch.weather, '雨');
});

test('解析: 前后解释文字与 ```json 围栏下多对象依旧可用', () => {
  const raw =
    '根据发展给出补丁：\n```json\n{"location":"渡口"}\n```\n再补充待办：\n```\n{"pendingTasksAdd":[{"who":"林晚","task":"买干粮"}]}\n```';
  const patch = parseWorldStatePatch(raw, CAST);
  assert.equal(patch.location, '渡口');
  assert.equal((patch.pendingTasksAdd as unknown[]).length, 1);
});
