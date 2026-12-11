import assert from 'node:assert/strict';
import test from 'node:test';
import type { Character, UserPersona, Worldbook, WorldbookEntry } from '../src/types/index.ts';
import type { TextRule } from '../src/utils/regexRules.ts';
import { lintModPack, simulatePromptDryRun } from '../src/utils/packLinter.ts';

function makeCharacter(overrides: Partial<Character> = {}): Character {
  return {
    id: 'char-1',
    name: '凛',
    avatar: '',
    tagline: '浮空城的守夜人',
    personality: '冷静克制',
    scenario: '星港',
    speakingStyle: '简短',
    firstMessage: '你来晚了。',
    exampleDialogue: '凛：「别站在风口。」',
    createdAt: 1700000000000,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<WorldbookEntry> & { id: string }): WorldbookEntry {
  return {
    title: `条目-${overrides.id}`,
    keywords: ['星港'],
    alwaysActive: false,
    content: '设定内容。',
    enabled: true,
    ...overrides,
  };
}

function makeWorldbook(entries: WorldbookEntry[] = []): Worldbook {
  return {
    id: 'wb-1',
    name: '测试世界书',
    description: '',
    globalLore: '',
    entries,
  };
}

function makeRule(overrides: Partial<TextRule> & { id: string }): TextRule {
  return {
    name: `规则-${overrides.id}`,
    find: '',
    replace: '',
    isRegex: true,
    flags: 'g',
    enabled: true,
    ...overrides,
  };
}

test('packLinter: 死词条与静默失效的逻辑门都会被点名，常驻/停用条目不误报', () => {
  const worldbook = makeWorldbook([
    makeEntry({ id: 'dead', title: '死词条', keywords: [], content: '无人能触发的设定。' }),
    makeEntry({ id: 'alive', title: '活词条', keywords: ['星港'] }),
    makeEntry({ id: 'always', title: '常驻', keywords: [], alwaysActive: true }),
    makeEntry({ id: 'off', title: '停用', keywords: [], enabled: false }),
    makeEntry({
      id: 'gate',
      title: '逻辑门',
      keywords: ['剑'],
      secondaryKeywords: [],
      logicMode: 'and_all',
    }),
    makeEntry({ id: 'empty', title: '空内容', keywords: ['酒馆'], content: '   ' }),
  ]);

  const issues = lintModPack({ worldbook });

  const dead = issues.find((i) => i.targetId === 'dead');
  assert.ok(dead, '死词条应被检出');
  assert.equal(dead.severity, 'warn');
  assert.equal(dead.targetType, 'worldbook');
  assert.match(dead.message, /没有任何主关键词/);
  assert.ok(dead.suggestion.length > 0);

  const gate = issues.find((i) => i.targetId === 'gate');
  assert.ok(gate, '逻辑门缺次要关键词应被检出');
  assert.match(gate.message, /次要关键词为空/);

  const empty = issues.find((i) => i.targetId === 'empty');
  assert.ok(empty, '空内容条目应给出提示');
  assert.equal(empty.severity, 'info');

  for (const id of ['alive', 'always', 'off']) {
    assert.equal(
      issues.some((i) => i.targetId === id),
      false,
      `条目 ${id} 不应被误报`
    );
  }
});

test('packLinter: 正则语法错误为 error，嵌套量词回溯风险为 warn，字面量规则不检查', () => {
  const regexRules = [
    makeRule({ id: 'bad-syntax', name: '括号未闭合', find: '(未闭合' }),
    makeRule({ id: 'redos', name: '嵌套量词', find: '(a+)+$' }),
    makeRule({ id: 'good', name: '压缩空行', find: '\n{3,}', replace: '\n\n' }),
    makeRule({ id: 'literal', name: '字面量', find: '(未闭合', isRegex: false }),
    makeRule({ id: 'disabled', name: '已停用', find: '(坏', enabled: false }),
  ];

  const issues = lintModPack({ regexRules });

  const syntax = issues.find((i) => i.targetId === 'bad-syntax');
  assert.ok(syntax);
  assert.equal(syntax.severity, 'error');
  assert.equal(syntax.targetType, 'regexRule');
  assert.match(syntax.message, /正则语法错误/);

  const redos = issues.find((i) => i.targetId === 'redos');
  assert.ok(redos);
  assert.equal(redos.severity, 'warn');
  assert.match(redos.message, /回溯/);

  for (const id of ['good', 'literal', 'disabled']) {
    assert.equal(
      issues.some((i) => i.targetId === id),
      false,
      `规则 ${id} 不应被误报`
    );
  }
});

test('packLinter: 世界书正则关键词的坏模式同样会被检出', () => {
  const worldbook = makeWorldbook([
    makeEntry({
      id: 'regex-kw',
      title: '正则关键词',
      keywords: ['/[a-/'],
      useRegex: true,
    }),
    makeEntry({
      id: 'regex-ok',
      title: '合法正则',
      keywords: ['/星.*港/i'],
      useRegex: true,
    }),
  ]);

  const issues = lintModPack({ worldbook });

  const bad = issues.find((i) => i.targetId === 'regex-kw');
  assert.ok(bad, '坏正则关键词应被检出');
  assert.equal(bad.severity, 'error');
  assert.equal(bad.targetType, 'worldbook');
  assert.equal(issues.some((i) => i.targetId === 'regex-ok'), false);
});

test('packLinter: 未初始化的 getvar 被检出，setvar / 变量表里的同名变量视为已初始化', () => {
  const character = makeCharacter({
    firstMessage: '你今天的状态是 {{getvar::favor}}。',
    systemPrompt: '{{getvar::hp}} / {{getvar::mood}}',
  });
  const persona: UserPersona = {
    id: 'persona-1',
    name: '旅人',
    avatar: '',
    description: '{{getvar::title}}',
  };
  const worldbook = makeWorldbook([
    makeEntry({ id: 'set-mood', title: '情绪初始化', keywords: ['情绪'], content: '{{setvar::mood::平静}}' }),
    makeEntry({
      id: 'read-favor',
      title: '好感',
      keywords: ['好感'],
      content: '{{getvar::favor}}',
    }),
  ]);

  const issues = lintModPack({ character, persona, worldbook, variables: { hp: 10 } });

  const favor = issues.filter((i) => i.message.includes('{{getvar::favor}}'));
  assert.equal(favor.length, 2, '开场白与条目各引用一次，应分别定位');
  assert.ok(favor.every((i) => i.severity === 'warn'));
  assert.ok(favor.some((i) => i.targetType === 'character' && i.targetId === 'char-1'));

  const worldbookHit = favor.find((i) => i.targetType === 'worldbook');
  assert.ok(worldbookHit);
  assert.equal(worldbookHit.targetId, 'read-favor');
  assert.match(worldbookHit.suggestion, /setvar::favor/);

  const title = issues.find((i) => i.message.includes('{{getvar::title}}'));
  assert.ok(title, '面具文本里的未初始化变量也要检出');
  assert.equal(title.targetType, 'persona');
  assert.equal(title.targetId, 'persona-1');

  assert.equal(
    issues.some((i) => i.message.includes('{{getvar::hp}}')),
    false,
    '变量表里已有的 hp 不应报未初始化'
  );
  assert.equal(
    issues.some((i) => i.message.includes('{{getvar::mood}}')),
    false,
    '全文里存在 setvar::mood，应视为已初始化'
  );
});

test('packLinter: 干净模组返回空清单', () => {
  const issues = lintModPack({
    character: makeCharacter(),
    worldbook: makeWorldbook([makeEntry({ id: 'ok', title: '星港', keywords: ['星港'] })]),
    regexRules: [makeRule({ id: 'ok-rule', find: '\\.{3,}', replace: '……' })],
  });
  assert.deepEqual(issues, []);
});

test('packLinter: Dry-Run 返回命中条目、正则清洗前后差异与字符/Token 估算', () => {
  const character = makeCharacter();
  const worldbook = makeWorldbook([
    makeEntry({
      id: 'e-starport',
      title: '星港',
      keywords: ['星港'],
      order: 10,
      content: '星港是浮空城，靠风帆悬停。',
    }),
    makeEntry({ id: 'e-tavern', title: '酒馆', keywords: ['酒馆'], content: '街角酒馆。' }),
    makeEntry({ id: 'e-rule', title: '世界规则', keywords: [], alwaysActive: true, content: '这里没有太阳。' }),
  ]);
  const regexRules = [makeRule({ id: 'strip', name: '去调试标记', find: 'DEBUG', replace: '', isRegex: false })];

  const result = simulatePromptDryRun({
    input: '我们抵达星港，生命值 {{getvar::hp}} DEBUG',
    character,
    worldbook,
    regexRules,
    worldState: { hp: 42 },
    seed: 'seed-1',
  });

  assert.deepEqual(result.matchedTitles, ['星港', '世界规则']);
  assert.deepEqual(result.matchedEntryIds, ['e-starport', 'e-rule']);

  assert.ok(result.beforeRegex.text.includes('生命值 42'));
  assert.equal(result.beforeRegex.text.includes('{{getvar::hp}}'), false);
  assert.ok(result.beforeRegex.text.includes('星港是浮空城'));

  assert.equal(result.regexChanged, true);
  assert.equal(result.afterRegex.text.includes('DEBUG'), false);
  assert.equal(result.afterRegex.chars, result.beforeRegex.chars - 'DEBUG'.length);
  assert.equal(result.charsSaved, 'DEBUG'.length);
  assert.ok(result.tokensSaved >= 0);
  assert.ok(result.beforeRegex.tokens >= result.afterRegex.tokens);
});

test('packLinter: Dry-Run 不调用 LLM 且同种子下结果可复现', () => {
  const worldbook = makeWorldbook([
    makeEntry({
      id: 'half',
      title: '半概率事件',
      keywords: ['雷雨'],
      probability: 50,
      content: '雷雨夜的传闻。',
    }),
  ]);

  const run = () =>
    simulatePromptDryRun({
      input: '外面下起雷雨',
      worldbook,
      regexRules: [],
      seed: 'stable-seed',
    });

  const first = run();
  const second = run();

  assert.deepEqual(first.matchedTitles, second.matchedTitles);
  assert.equal(first.regexChanged, false);
  assert.equal(first.charsSaved, 0);
  assert.ok(first.beforeRegex.chars > 0);
  assert.ok(first.beforeRegex.tokens > 0);
});
