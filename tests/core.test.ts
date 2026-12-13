import assert from 'node:assert/strict';
import test from 'node:test';
import { extractVariableUpdates, replaceMacros } from '../src/utils/macroEngine.ts';
import { exportSessionBundleJson, parseImportText } from '../src/utils/importAssets.ts';
import { splitContentSegments, tokenizeInline } from '../src/utils/messageParser.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { importSessionBundleInState } from '../src/store/domains/sessionActions.ts';
import { normalizePersistedState } from '../src/store/stateNormalizer.ts';
import { buildPresetFromTemplate, parsePromptPresetJson } from '../src/utils/promptPreset.ts';
import { retrieveRelevantHistory } from '../src/utils/ragMemory.ts';

test('macroEngine: replaces basic macros and variables', () => {
  const vars: Record<string, string | number> = { hp: 10 };
  const out = replaceMacros(
    '{{char}} 对 {{user}} 微笑。{{// 注释}}HP={{getvar::hp}}{{setvar::mood::开心}}{{incvar::hp}}',
    {
      charName: '林晚',
      userName: '旅人',
      mutableVars: vars,
    }
  );
  assert.equal(out, '林晚 对 旅人 微笑。HP=1011');
  assert.equal(vars.mood, '开心');
  assert.equal(vars.hp, 11);
});

test('macroEngine: extracts UpdateVariable and strips tags', () => {
  const { cleanedText, variables, changed } = extractVariableUpdates(
    '她收起了长剑。\n<UpdateVariable>\n_.set(\'trust\', 5)\n_.add(\'affinity\', 2)\n</UpdateVariable>',
    { affinity: 3 }
  );
  assert.equal(changed, true);
  assert.equal(cleanedText.trim(), '她收起了长剑。');
  assert.equal(variables.trust, 5);
  assert.equal(variables.affinity, 5);
});

test('ragMemory: retrieves relevant omitted history using Chinese bigram BM25', () => {
  const omitted = [
    { role: 'user' as const, content: '今天天气真不错，我们去城东买点热茶吧。' },
    { role: 'assistant' as const, content: '好呀，我把那把刻着银色星辰的青铜钥匙放在书桌抽屉里了。' },
    { role: 'user' as const, content: '晚上吃点清淡的面条就好。' },
  ];
  const query = [{ role: 'user' as const, content: '你还记得青铜钥匙放在哪里了吗？' }];
  const hits = retrieveRelevantHistory(omitted, query, 2);
  assert.ok(hits.length >= 1);
  assert.ok(hits[0].content.includes('青铜钥匙'));
});

test('promptPreset: parses ST injection_position/@D depth and builds templates', () => {
  const parsed = parsePromptPresetJson({
    prompts: [
      { identifier: 'main', name: 'Main', role: 'system', content: '主指令' },
      {
        identifier: 'post_jb',
        name: '后置提醒',
        role: 'system',
        content: '保持紧凑',
        injection_position: 1,
        injection_depth: 2,
      },
    ],
    prompt_order: [
      {
        character_id: 100001,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'post_jb', enabled: true },
        ],
      },
    ],
  });
  assert.ok(parsed);
  const jb = parsed.blocks.find((b) => b.name === '后置提醒');
  assert.ok(jb);
  assert.equal(jb.position, 'at_depth');
  assert.equal(jb.depth, 2);

  const dm = buildPresetFromTemplate('trpg_dm');
  assert.ok(dm.some((b) => b.kind === 'custom' && b.position === 'at_depth' && b.depth === 1));

  const lite = buildPresetFromTemplate('lite_fast');
  const castBlk = lite.find((b) => b.builtinKey === 'cast');
  assert.equal(castBlk?.enabled, false);
});

test('promptBuilder: enforces worldbookBudget across globalLore and @D entries, and injects @D custom preset blocks', () => {
  const longLore = '世界总纲'.repeat(400); // 1600 chars
  const res = buildPromptMessages({
    character: {
      id: 'c1',
      name: '艾琳',
      avatar: '',
      tagline: '向导',
      personality: '冷静',
      scenario: '酒馆',
      speakingStyle: '简练',
      firstMessage: '你好',
      exampleDialogue: '',
      createdAt: 1,
    },
    persona: { id: 'p1', name: '旅人', avatar: '', description: '' },
    worldbook: {
      id: 'w1',
      name: '剑与魔法',
      description: '',
      globalLore: longLore,
      entries: [
        {
          id: 'e1',
          title: '银月城',
          keywords: ['银月城'],
          alwaysActive: false,
          content: '银月城是一座悬空之城。',
          enabled: true,
          order: 10,
          position: 'at_depth',
          depth: 1,
        },
        {
          id: 'e2',
          title: '超长杂项',
          keywords: ['银月城'],
          alwaysActive: false,
          content: '冗长补充'.repeat(400),
          enabled: true,
          order: 20,
          position: 'at_depth',
          depth: 1,
        },
      ],
    },
    history: [
      { id: 'm1', role: 'assistant', content: '欢迎来到酒馆。', timestamp: 1 },
      { id: 'm2', role: 'user', content: '我想去银月城。', timestamp: 2 },
    ],
    apiConfig: {
      baseUrl: '',
      apiKey: '',
      model: '',
      temperature: 0.7,
      maxTokens: 1024,
      contextWindow: 20,
      worldbookBudget: 1200,
      systemDirective: '',
      promptPreset: buildPresetFromTemplate('trpg_dm'),
    },
    trackAffection: false,
  });

  // globalLore 被截断到 ~60% (800 字兜底)，同时保留了银月城条目、舍弃了超长杂项
  assert.ok(res.matchedEntries.includes('银月城'));
  assert.ok(!res.matchedEntries.includes('超长杂项'));
  assert.ok(res.messages.some((m) => m.content.includes('世界观总纲已按世界书预算截断')));
  // @D=1 跑团 DM 自定义块插在最后一条 user 消息之前
  const lastIdx = res.messages.length - 1;
  assert.equal(res.messages[lastIdx].content, '我想去银月城。');
  assert.ok(res.messages[lastIdx - 1].content.includes('【跑团主持规则】'));
});

test('messageParser: parses Markdown bold without breaking *action* and folds streaming HTML', () => {
  const inline = tokenizeInline('**重要提示** *轻轻点头* `hp=10` “走吧”');
  assert.equal(inline[0].kind, 'bold');
  assert.equal(inline[0].value, '重要提示');
  assert.equal(inline[2].kind, 'action');
  assert.equal(inline[2].value, '轻轻点头');
  assert.equal(inline[4].kind, 'code');
  assert.equal(inline[4].value, 'hp=10');

  const pending = splitContentSegments('她推开了门。\n<div class="card">HP: 10', true);
  assert.equal(pending[0].kind, 'text');
  assert.equal(pending[1].kind, 'html-pending');

  const done = splitContentSegments('她推开了门。\n<div class="card">HP: 10</div>', true);
  assert.equal(done[1].kind, 'html');
});

test('importAssets: exports and parses single-session bundle with characters, worldbook, personas, and summaries', () => {
  const json = exportSessionBundleJson({
    session: {
      id: 's1',
      title: '北境酒馆夜谈',
      characterId: 'c1',
      personaId: 'p1',
      worldbookId: 'w1',
      castIds: ['c2'],
      sceneMode: 'multi',
      variables: { gold: 50 },
      timelineOrder: -20,
      timelineEra: '二十年前·旧港',
      worldState: {
        pendingTasks: [
          { id: 't1', characterId: 'c2', characterName: '老约翰', task: '去北境要塞接人', dueHint: '下次降雪' },
        ],
      },
      messages: [
        { id: 'm1', role: 'assistant', content: '风雪夜，酒馆门被推开。', timestamp: 1 },
        { id: 'm2', role: 'user', personaId: 'p1', personaName: '旅人', content: '来一杯麦酒。', timestamp: 2 },
      ],
      updatedAt: 2,
    },
    characters: [
      {
        id: 'c1',
        name: '艾琳',
        avatar: '🍺',
        tagline: '老板娘',
        personality: '爽朗',
        scenario: '酒馆',
        speakingStyle: '直爽',
        firstMessage: '欢迎',
        exampleDialogue: '',
        createdAt: 1,
      },
      {
        id: 'c2',
        name: '老约翰',
        avatar: '🧔',
        tagline: '佣兵',
        personality: '沉稳',
        scenario: '酒馆',
        speakingStyle: '低沉',
        firstMessage: '',
        exampleDialogue: '',
        createdAt: 1,
        origin: 'story',
      },
    ],
    worldbooks: [
      {
        id: 'w1',
        name: '北境行省',
        description: '寒冬边疆',
        globalLore: '常年降雪。',
        entries: [
          { id: 'e1', title: '黑铁麦酒', keywords: ['麦酒'], alwaysActive: false, content: '当地名酿', enabled: true },
        ],
      },
    ],
    personas: [{ id: 'p1', name: '旅人', avatar: '🧭', description: '游历四方' }],
    summaries: [
      { id: 'sum1', sessionId: 's1', fromIndex: 0, toIndex: 2, messageCount: 2, content: '初入酒馆。', createdAt: 3, source: 'manual', shareable: true },
    ],
  });

  const parsed = parseImportText(json, '北境酒馆夜谈.starlore.json');
  assert.equal(parsed.worldbooks.length, 1);
  assert.equal(parsed.worldbooks[0].name, '北境行省');
  assert.equal(parsed.characters.length, 2);
  assert.equal(parsed.personas?.length, 1);
  assert.equal(parsed.stories.length, 1);
  assert.equal(parsed.stories[0].sourceCharacterName, '艾琳');
  assert.equal(parsed.stories[0].sourceWorldbookName, '北境行省');
  assert.deepEqual(parsed.stories[0].sourceCastNames, ['老约翰']);
  assert.equal(parsed.stories[0].variables?.gold, 50);
  assert.equal(parsed.stories[0].summaries?.length, 1);
  assert.equal(parsed.stories[0].timelineOrder, -20);
  assert.equal(parsed.stories[0].timelineEra, '二十年前·旧港');
  assert.deepEqual(parsed.stories[0].pendingTasks, [
    { id: 't1', characterId: 'c2', characterName: '老约翰', task: '去北境要塞接人', dueHint: '下次降雪' },
  ]);
});

test('importAssets: 整包导入把离队待办按角色名重绑到新 id', () => {
  const json = exportSessionBundleJson({
    session: {
      id: 's2',
      title: '旧港往事',
      characterId: 'c1',
      personaId: 'p1',
      worldbookId: 'w1',
      castIds: ['c2'],
      timelineOrder: -20,
      timelineEra: '二十年前·旧港',
      worldState: {
        pendingTasks: [
          { id: 't1', characterId: 'c2', characterName: '老约翰', task: '去北境要塞接人' },
        ],
      },
      messages: [
        { id: 'm1', role: 'assistant', content: '雪停了。', timestamp: 1 },
        { id: 'm2', role: 'user', personaId: 'p1', personaName: '旅人', content: '走吧。', timestamp: 2 },
      ],
      updatedAt: 2,
    },
    characters: [
      {
        id: 'c1',
        name: '艾琳',
        avatar: '🍺',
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
        name: '老约翰',
        avatar: '🧔',
        tagline: '',
        personality: '',
        scenario: '',
        speakingStyle: '',
        firstMessage: '',
        exampleDialogue: '',
        createdAt: 1,
        origin: 'story',
      },
    ],
    worldbooks: [
      {
        id: 'w1',
        name: '北境行省',
        description: '',
        globalLore: '',
        entries: [],
      },
    ],
    personas: [{ id: 'p1', name: '旅人', avatar: '🧭', description: '' }],
    summaries: [],
  });
  const parsed = parseImportText(json, '旧港往事.starlore.json');
  const res = importSessionBundleInState(normalizePersistedState({}), { parsed });
  const session = res.result.session;
  const tasks = session.worldState?.pendingTasks ?? [];
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].characterName, '老约翰');
  assert.notEqual(tasks[0].characterId, 'c2');
  assert.equal(
    tasks[0].characterId,
    res.state.characters.find((c) => c.name === '老约翰')?.id
  );
  assert.equal(session.timelineOrder, -20);
  assert.equal(session.timelineEra, '二十年前·旧港');
});
