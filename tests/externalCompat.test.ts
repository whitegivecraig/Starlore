import assert from 'node:assert/strict';
import test from 'node:test';
import { characterBookToWorldbook, parsePngCard } from '../src/utils/cardImport.ts';
import { parseCharxBuffer } from '../src/utils/charxImport.ts';
import { parseImportText } from '../src/utils/importAssets.ts';
import { isJsonlChatText, parseJsonlChat, parseStandaloneRegexScripts } from '../src/utils/jsonlImport.ts';
import { defaultMacroRegistry } from '../src/utils/macroRegistry.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { exportStPromptPresetJson, parsePromptPresetJson } from '../src/utils/promptPreset.ts';
import { applyTextRules, makeRule } from '../src/utils/regexRules.ts';
import { matchWorldbook } from '../src/utils/worldbookMatch.ts';
import type { ApiConfig, Character, ChatMessage, UserPersona } from '../src/types/index.ts';

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function makePngWithText(entries: Array<[string, string]>): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, 1);
  new DataView(ihdr.buffer).setUint32(4, 1);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunks: Uint8Array[] = [sig, pngChunk('IHDR', ihdr)];
  for (const [kw, text] of entries) {
    const k = Buffer.from(kw, 'latin1');
    const t = Buffer.from(text, 'latin1');
    const body = new Uint8Array(k.length + 1 + t.length);
    body.set(k, 0);
    body[k.length] = 0;
    body.set(t, k.length + 1);
    chunks.push(pngChunk('tEXt', body));
  }
  chunks.push(pngChunk('IEND', new Uint8Array(0)));
  return Buffer.concat(chunks);
}

function buildStoredZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const lfh = new Uint8Array(30 + nameBytes.length + f.data.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(f.data, 30 + nameBytes.length);
    locals.push(lfh);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    centrals.push(cdh);
    offset += lfh.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

test('ST 原生独立 World Info JSON（key / keysecondary / disable / 驼峰 / recursion）无损解析并生效', () => {
  const stWorldInfo = {
    entries: {
      '0': {
        uid: 0,
        key: ['星港', '{{user}}的徽章'],
        keysecondary: ['暗号'],
        selective: false,
        comment: '星港设定',
        content: '星港位于外环，提到了黑塔。',
        disable: false,
        probability: 10,
        useProbability: false,
        caseSensitive: true,
        matchWholeWords: false,
        preventRecursion: false,
        excludeRecursion: false,
      },
      '1': {
        uid: 1,
        key: ['黑塔'],
        content: '被递归触发的黑塔设定',
        disable: false,
        excludeRecursion: false,
      },
      '2': {
        uid: 2,
        key: ['黑塔'],
        content: '禁止被递归触发的设定',
        disable: false,
        excludeRecursion: true,
      },
      '3': {
        uid: 3,
        key: ['关闭条目'],
        content: '应当被禁用',
        disable: true,
      },
    },
  };

  const wb = characterBookToWorldbook(stWorldInfo, '测试书');
  assert.ok(wb);
  assert.equal(wb.entries.length, 4);
  assert.deepEqual(wb.entries[0].keywords, ['星港', '{{user}}的徽章']);
  assert.equal(wb.entries[0].secondaryKeywords, undefined); // selective: false 应忽略次要键
  assert.equal(wb.entries[0].probability, 100); // useProbability: false 应视为 100
  assert.equal(wb.entries[0].recursive, true); // ST 原生默认允许递归（preventRecursion !== true）
  assert.equal(wb.entries[3].enabled, false); // disable: true

  const res = matchWorldbook(wb, {
    fullText: '我亮出了林风的徽章',
    recent: ['我亮出了林风的徽章'],
    seed: 'seed-1',
    macroCtx: { charName: '艾琳', userName: '林风' },
  });
  const titles = res.entries.map((e) => e.title);
  assert.ok(titles.includes('星港设定'), '关键词内 {{user}} 宏应展开命中');
  assert.ok(titles.includes('黑塔'), '条目 0 递归应触发条目 1');
  assert.equal(res.entries.some((e) => e.content.includes('禁止被递归')), false, 'excludeRecursion 应拦截递归触发');
});

test('SillyTavern .jsonl 聊天记录支持直接导入并保留 swipes', () => {
  const jsonl = [
    JSON.stringify({ user_name: '阿明', character_name: '林雾', create_date: '2026-12-20' }),
    JSON.stringify({
      name: '林雾',
      is_user: false,
      mes: '版本二开场',
      swipes: ['版本一开场', '版本二开场'],
      swipe_id: 1,
      send_date: '2026-12-20T10:00:00Z',
    }),
    JSON.stringify({ name: '阿明', is_user: true, mes: '你好啊', send_date: '2026-12-20T10:01:00Z' }),
  ].join('\n');

  assert.equal(isJsonlChatText(jsonl), true);
  const parsed = parseImportText(jsonl, 'linwu.jsonl');
  assert.equal(parsed.stories.length, 1);
  assert.equal(parsed.stories[0].sourceCharacterName, '林雾');
  assert.equal(parsed.stories[0].sourcePersonaName, '阿明');
  assert.equal(parsed.stories[0].messages.length, 2);
  assert.deepEqual(parsed.stories[0].messages[0].swipes, ['版本一开场', '版本二开场']);
  assert.equal(parsed.stories[0].messages[0].swipeIndex, 1);
  const direct = parseJsonlChat(jsonl, '记录', []);
  assert.ok(direct);
});

test('宏系统: {{Char}}/{{User}} 大小写不敏感，并支持 {{newline}}/{{trim}}/{{isodate}}/{{original}}/globalvar', () => {
  const vars: Record<string, string | number> = {};
  const out = defaultMacroRegistry.replace(
    '{{Char}} 对 {{USER}} 说：你好{{newline}}  {{trim}}  世界 {{isodate}} {{isotime}}{{setglobalvar::gold::99}}{{getglobalvar::gold}}',
    {
      charName: '艾琳',
      userName: '旅人',
      variables: vars,
      now: new Date(2026, 11, 27, 9, 5),
    }
  );
  assert.equal(out, '艾琳 对 旅人 说：你好世界 2026-12-27 09:0599');
});

test('TextRule: 支持 placement / minDepth / maxDepth / promptOnly / trimStrings / substituteRegex', () => {
  const statusRule = makeRule({
    name: '仅最新楼层美化状态栏',
    find: '\\[HP:(\\d+)\\]',
    replace: '❤️$1',
    placement: [2],
    minDepth: 0,
    maxDepth: 0,
  });
  const promptRule = makeRule({
    name: '仅发给模型清思考',
    find: '<think>[\\s\\S]*?</think>',
    replace: '',
    promptOnly: true,
  });
  const macroRule = makeRule({
    name: '替换用户名',
    find: '{{user}}',
    replace: '【{{char}}的伙伴】',
    substituteRegex: 2,
    trimStrings: ['!'],
  });

  // depth=0 且 placement=2 命中状态栏，不命中 promptOnly
  assert.equal(
    applyTextRules('<think>x</think>[HP:80]', [statusRule, promptRule], { target: 'display', placement: 2, depth: 0 }),
    '<think>x</think>❤️80'
  );
  // depth=1 超出 maxDepth=0，不命中状态栏
  assert.equal(
    applyTextRules('[HP:80]', [statusRule], { target: 'display', placement: 2, depth: 1 }),
    '[HP:80]'
  );
  // target='prompt' 命中 promptOnly
  assert.equal(
    applyTextRules('<think>x</think>正文', [promptRule], { target: 'prompt', placement: 2, depth: 0 }),
    '正文'
  );
  // substituteRegex 展开 {{user}} 与 {{char}}
  assert.equal(
    applyTextRules('嗨，林风！', [macroRule], { target: 'display', charName: '艾琳', userName: '林风' }),
    '嗨，【艾琳的伙伴】！'
  );

  // ST 独立 Regex JSON 解析
  const standalone = parseStandaloneRegexScripts([
    { scriptName: 'S1', findRegex: '/foo/i', replaceString: 'bar', placement: [2], minDepth: 0, maxDepth: 0, markdownOnly: true },
  ]);
  assert.equal(standalone.length, 1);
  assert.equal(standalone[0].flags, 'i');
  assert.equal(standalone[0].maxDepth, 0);
  assert.equal(standalone[0].markdownOnly, true);
});

test('promptBuilder: 保留历史大小写给 case_sensitive 世界书，并注入角色卡 extensions.depth_prompt', () => {
  const character: Character = {
    id: 'c1',
    name: '艾琳',
    avatar: '🌟',
    tagline: '',
    personality: '冷静',
    scenario: '',
    speakingStyle: '',
    firstMessage: '开场',
    exampleDialogue: '',
    createdAt: 1,
    tavernExtensions: {
      depth_prompt: { prompt: '请用第一人称描写 {{Char}} 的动作。', depth: 1, role: 'system' },
    },
  };
  const persona: UserPersona = { id: 'p1', name: '旅人', avatar: '🧭', description: '' };
  const apiConfig: ApiConfig = {
    baseUrl: 'https://api.example.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    temperature: 0.7,
    maxTokens: 512,
    contextWindow: 10,
    systemDirective: '',
  };
  const messages: ChatMessage[] = [
    { id: 'm1', role: 'assistant', content: '开场', timestamp: 1 },
    { id: 'm2', role: 'user', content: '看看 CODE_X 的线索', timestamp: 2 },
  ];
  const wb = characterBookToWorldbook(
    {
      entries: [{ key: ['CODE_X'], caseSensitive: true, content: '精确大写命中' }],
    },
    '大写测试'
  );

  const built = buildPromptMessages({ character, persona, worldbook: wb, history: messages, apiConfig });
  assert.ok(built.matchedEntries.includes('CODE_X'), 'promptBuilder 不应提前把历史转小写破坏 case_sensitive');
  assert.ok(
    built.messages.some((m) => m.role === 'system' && m.content.includes('请用第一人称描写 艾琳 的动作')),
    'extensions.depth_prompt 应注入对话历史并展开 {{Char}}'
  );
});

test('PNG ccv3 损坏时回退读取 chara；.charx 音频资产自动映射 bgmUrl；ST Preset 提取采样与反向导出', async () => {
  // 1) PNG ccv3 损坏 → 自动回退 chara
  const goodChara = Buffer.from(JSON.stringify({ name: '回退角色', first_mes: '嗨' }), 'utf8').toString('base64');
  const pngBytes = makePngWithText([
    ['ccv3', 'NOT_VALID_JSON###'],
    ['chara', goodChara],
  ]);
  const pngRes = await parsePngCard(new Blob([pngBytes], { type: 'image/png' }));
  assert.equal(pngRes.characters.length, 1);
  assert.equal(pngRes.characters[0].name, '回退角色');

  // 2) .charx 提取音频映射 bgmUrl
  const cardJson = Buffer.from(
    JSON.stringify({
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: '声景角色',
        first_mes: '听雨',
        assets: [{ type: 'bgm', name: 'rain', uri: 'embedded://assets/bgm/rain.mp3', ext: 'mp3' }],
      },
    }),
    'utf8'
  );
  const zip = buildStoredZip([
    { name: 'card.json', data: cardJson },
    { name: 'assets/bgm/rain.mp3', data: new Uint8Array([0x49, 0x44, 0x33, 0x03]) },
  ]);
  const charx = await parseCharxBuffer(zip);
  assert.equal(charx.characters.length, 1);
  assert.ok(charx.characters[0].bgmUrl?.startsWith('data:audio/mpeg;base64,'));

  // 3) ST Preset 提取采样参数、character_id=100000 回退、injection_order 排序与反向导出
  const preset = parsePromptPresetJson({
    temperature: 0.85,
    top_p: 0.92,
    openai_max_tokens: 2048,
    prompts: [
      { identifier: 'main', name: 'Main', role: 'system', content: '主提示' },
      { identifier: 'd2', name: 'D2', role: 'system', content: '二号', injection_position: 1, injection_depth: 2, injection_order: 20 },
      { identifier: 'd1', name: 'D1', role: 'system', content: '一号', injection_position: 1, injection_depth: 2, injection_order: 5 },
      { identifier: 'dialogueExamples', name: '自定义对话规则', role: 'system', content: '保留自定义内容' },
    ],
    prompt_order: [
      {
        character_id: 100000,
        order: [
          { identifier: 'main', enabled: true },
          { identifier: 'd2', enabled: true },
          { identifier: 'd1', enabled: true },
          { identifier: 'dialogueExamples', enabled: true },
        ],
      },
    ],
  });
  assert.ok(preset);
  assert.equal(preset.samplingPatch?.temperature, 0.85);
  assert.equal(preset.samplingPatch?.topP, 0.92);
  assert.equal(preset.samplingPatch?.maxTokens, 2048);
  const customNames = preset.blocks.filter((b) => b.kind === 'custom').map((b) => b.name);
  assert.ok(customNames.includes('自定义对话规则'));
  assert.ok(customNames.indexOf('D1') < customNames.indexOf('D2'), '应按 injection_order 排序');

  const stJson = JSON.parse(exportStPromptPresetJson(preset.blocks)) as { prompts: unknown[]; prompt_order: unknown[] };
  assert.ok(Array.isArray(stJson.prompts) && stJson.prompts.length > 0);
  assert.ok(Array.isArray(stJson.prompt_order) && stJson.prompt_order.length === 1);
});
