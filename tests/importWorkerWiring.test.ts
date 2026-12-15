/**
 * 大文件导入 Worker 接线 + 上下文透视门控回归测试。
 *
 * 覆盖三件事：
 * 1. `parseImportFile` 的 JSON / Markdown / 纯文本路径确实通过动态 import 的
 *    `parseImportTextAsync` 解析（≥64KB 才移交 Worker，Node / 小文件自动回退同步实现）；
 * 2. 回退链路产出的结果与同步 `parseImportText` 完全一致，且不存在静态循环依赖；
 * 3. `useContextPreview` 的门控（enabled === false 不做任何上下文组装）与纯逻辑无回归。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type {
  ApiConfig,
  Character,
  ChatMessage,
  ChatSession,
  UserPersona,
  Worldbook,
} from '../src/types/index.ts';
import { MAX_IMPORT_CHARS, parseImportFile, parseImportText } from '../src/utils/importAssets.ts';
import { parseImportTextAsync } from '../src/utils/workerBridge.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import {
  buildContextPreview,
  type ContextPreviewInput,
} from '../src/components/chat/useContextPreview.ts';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/** 与 workerBridge 里的 DIRECT_WORKER_BYTES 保持一致：≥64KB 才移交 Worker */
const WORKER_THRESHOLD = 64 * 1024;

/** 解析结果里的易变字段（随机 id / 时间戳），比对前统一剔除 */
const VOLATILE_KEYS = new Set(['id', 'createdAt', 'timestamp', 'updatedAt', 'lastSeenAt']);

function stripVolatile(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVolatile);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (VOLATILE_KEYS.has(key)) continue;
      out[key] = stripVolatile(raw);
    }
    return out;
  }
  return value;
}

/** ≥64KB 的世界书 JSON（走 parseImportText 里的 normalizeWorldbook 分支） */
function makeBigWorldbookJson(): string {
  const entries = Array.from({ length: 64 }, (_, i) => ({
    title: `星港档案 ${i + 1}`,
    keywords: ['星港', `档案${i + 1}`],
    content: `第 ${i + 1} 号档案：${'雾夜里灯塔每隔七秒闪一次微弱琥珀光。'.repeat(80)}`,
    enabled: true,
    order: 100 + i,
  }));
  return JSON.stringify({ name: '星港大世界书', description: '压力测试', entries }, null, 2);
}

/** ≥64KB 的 Markdown 故事（**名字** 分块，走 markdownToStory 的对话分支） */
function makeBigMarkdown(): string {
  const lines: string[] = ['# 雾港长篇', '- 角色：林晚'];
  for (let i = 0; i < 200; i += 1) {
    lines.push(`## 第 ${i + 1} 幕`);
    lines.push('**林晚**');
    lines.push(`第 ${i + 1} 次钟声落下。${'她握紧了手里的灯。'.repeat(17)}`);
    lines.push('**旅人**');
    lines.push(`我跟上，别回头。${'脚步声在石阶上回响。'.repeat(17)}`);
  }
  return lines.join('\n\n');
}

/** ≥64KB 的纯文本（没有 **名字** 标记，走旁白指令分段分支） */
function makeBigPlainText(): string {
  const paragraph = '夜色如水，港口雾气弥漫，远处的灯塔每隔七秒闪烁一次微弱的琥珀色光芒。'.repeat(80);
  return Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段：${paragraph}`).join('\n\n');
}

function makeFile(content: string, name: string, type = 'text/plain'): File {
  return new File([content], name, { type });
}

test('importWorkerWiring: ≥64KB JSON 世界书经 parseImportTextAsync 回退链路解析，结果与同步实现一致', async () => {
  const json = makeBigWorldbookJson();
  assert.ok(json.length >= WORKER_THRESHOLD, `测试数据应 ≥64KB，实际 ${json.length} 字符`);

  const expected = parseImportText(json, '星港大世界书.json');
  const viaAsync = await parseImportTextAsync(json, '星港大世界书.json');
  const viaFile = await parseImportFile(makeFile(json, '星港大世界书.json', 'application/json'));

  assert.deepEqual(stripVolatile(viaAsync), stripVolatile(expected), 'parseImportTextAsync 应与同步实现等价');
  assert.deepEqual(stripVolatile(viaFile), stripVolatile(expected), 'parseImportFile 应与同步实现等价');
  assert.equal(viaFile.worldbooks.length, 1);
  assert.equal(viaFile.worldbooks[0].name, '星港大世界书');
  assert.equal(viaFile.worldbooks[0].entries.length, 64);
  assert.equal(viaFile.characters.length, 0);
  assert.equal(viaFile.stories.length, 0);
  // 归一化口径不变：每个词条都拿到默认值
  assert.equal(viaFile.worldbooks[0].entries[0].enabled, true);
  assert.equal(viaFile.worldbooks[0].entries[0].probability, 100);
});

test('importWorkerWiring: ≥64KB Markdown 故事经 parseImportFile 解析，标题 / 分段与同步实现一致', async () => {
  const md = makeBigMarkdown();
  assert.ok(md.length >= WORKER_THRESHOLD, `测试数据应 ≥64KB，实际 ${md.length} 字符`);

  const expected = parseImportText(md, '雾港长篇.md');
  const actual = await parseImportFile(makeFile(md, '雾港长篇.md', 'text/markdown'));

  assert.deepEqual(stripVolatile(actual), stripVolatile(expected), 'Markdown 解析结果应与同步实现一致');
  assert.equal(actual.stories.length, 1);
  assert.equal(actual.stories[0].title, '雾港长篇');
  assert.equal(actual.stories[0].sourceCharacterName, '林晚');
  assert.ok(actual.stories[0].messages.length > 100, `应切成多条消息，实际 ${actual.stories[0].messages.length}`);
  assert.equal(actual.stories[0].messages[0].role, 'assistant');
  assert.equal(actual.stories[0].messages[1].role, 'user');
});

test('importWorkerWiring: ≥64KB 纯文本走旁白指令分段，与同步实现一致且不超 500 段', async () => {
  const text = makeBigPlainText();
  assert.ok(text.length >= WORKER_THRESHOLD, `测试数据应 ≥64KB，实际 ${text.length} 字符`);

  const expected = parseImportText(text, '雾港旁白.txt');
  const actual = await parseImportFile(makeFile(text, '雾港旁白.txt'));

  assert.deepEqual(stripVolatile(actual), stripVolatile(expected));
  assert.equal(actual.stories.length, 1);
  const messages = actual.stories[0].messages;
  assert.ok(messages.length > 1);
  assert.ok(messages.length <= 500);
  for (const msg of messages) {
    assert.equal(msg.kind, 'directive');
    assert.ok(msg.content.length <= 3600, `分段过大：${msg.content.length}`);
  }
});

test('importWorkerWiring: Node 无 Worker 时自动回退同步实现，不抛循环依赖/未定义错误', async () => {
  // Node 单测环境没有 Web Worker：这条断言保证下面走的就是 workerBridge 的同步兜底分支
  assert.equal(typeof (globalThis as { Worker?: unknown }).Worker, 'undefined');

  const json = makeBigWorldbookJson();
  const file = makeFile(json, '循环依赖探测.json', 'application/json');
  const parsed = await parseImportFile(file);
  assert.equal(parsed.worldbooks.length, 1);

  // 连续调用复用同一份模块实例，仍稳定返回结果
  const again = await parseImportFile(makeFile(json, '循环依赖探测.json', 'application/json'));
  assert.equal(again.worldbooks.length, 1);
  assert.deepEqual(stripVolatile(again), stripVolatile(parsed));
});

test('importWorkerWiring: 静态循环依赖红线——importAssets 只用动态 import 引 workerBridge', () => {
  const importAssetsSrc = readFileSync(path.join(ROOT, 'src/utils/importAssets.ts'), 'utf8');
  const workerBridgeSrc = readFileSync(path.join(ROOT, 'src/utils/workerBridge.ts'), 'utf8');

  // importAssets 不得静态 import workerBridge（静态互引会形成 importAssets ⇄ workerBridge 循环）
  assert.equal(
    /from\s*['"]\.\/workerBridge\.ts['"]/.test(importAssetsSrc),
    false,
    'importAssets.ts 不应静态 import workerBridge.ts'
  );
  assert.match(importAssetsSrc, /import\(\s*['"]\.\/workerBridge\.ts['"]\s*\)/, '应通过动态 import 取 workerBridge');

  // workerBridge 只能以 import type 方式引用 importAssets（类型在编译期擦除，不构成运行时环）
  assert.equal(
    /import\s*\{[^}]*\}\s*from\s*['"]\.\/importAssets\.ts['"]/.test(workerBridgeSrc),
    false,
    'workerBridge.ts 不应值导入 importAssets.ts'
  );
  assert.match(workerBridgeSrc, /import\s+type\s*\{[^}]*\}\s*from\s*['"]\.\/importAssets\.ts['"]/);
});

test('importWorkerWiring: parseImportFile 内部只调 parseImportTextAsync，parseImportText 同步导出保持原样', () => {
  const src = readFileSync(path.join(ROOT, 'src/utils/importAssets.ts'), 'utf8');
  const fnMatch = src.match(/export async function parseImportFile\([\s\S]*?\n}\n/);
  assert.ok(fnMatch, '未找到 parseImportFile 实现');
  const body = fnMatch[0];
  assert.match(body, /parseImportTextAsync\(/, 'parseImportFile 应调用 parseImportTextAsync');
  assert.equal(
    /(?<!Async)parseImportText\(/.test(body),
    false,
    'parseImportFile 不应再直接同步调用 parseImportText'
  );

  // 同步导出仍然在，供 Worker 与既有单测直接调用
  assert.equal(typeof parseImportText, 'function');
  assert.equal(parseImportText('', 'x.txt').warnings.length > 0, true);
});

test('importWorkerWiring: 三处 parseImportFile 调用方保持零改动即获得非阻塞解析', () => {
  const callSites = [
    'src/components/SessionsDrawer.tsx',
    'src/components/settings/CharactersPanel.tsx',
    'src/components/settings/PersonasPanel.tsx',
  ];
  for (const rel of callSites) {
    const src = readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /parseImportFile\s*\(/, `${rel} 应继续直接调用 parseImportFile`);
    assert.equal(/parseImportTextAsync/.test(src), false, `${rel} 不应自己接入 Worker`);
  }
});

test('importWorkerWiring: parseImportFile 仍拦截超 10MB 文件', async () => {
  const fakeBigFile = new File([new Uint8Array(16)], 'huge.json', { type: 'application/json' });
  Object.defineProperty(fakeBigFile, 'size', { value: MAX_IMPORT_CHARS + 1024 });
  await assert.rejects(() => parseImportFile(fakeBigFile), /10 MB/);
});

/* ────────────────────────── 上下文透视门控 ────────────────────────── */

const character: Character = {
  id: 'c1',
  name: '林晚',
  avatar: '🌟',
  tagline: '港口酒馆的老板',
  personality: '沉稳、护短',
  scenario: '酒馆吧台前',
  speakingStyle: '慢条斯理',
  firstMessage: '欢迎光临，{{user}}。',
  exampleDialogue: '',
  createdAt: 1,
};

const persona: UserPersona = { id: 'p1', name: '旅人', avatar: '🧑', description: '路过此地的旅人' };

const worldbook: Worldbook = {
  id: 'wb1',
  name: '星尘港设定',
  description: '',
  globalLore: '星尘港终年笼罩在海雾里。',
  entries: [
    {
      id: 'e1',
      title: '港口钟声',
      keywords: ['钟声'],
      content: '每逢午夜敲响三次。'.repeat(4),
      enabled: true,
      order: 10,
      alwaysActive: true,
    },
  ],
};

const apiConfig: ApiConfig = {
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 1000,
  contextWindow: 20,
  systemDirective: '',
};

const history: ChatMessage[] = Array.from({ length: 6 }, (_, i) => ({
  id: `m${i}`,
  role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
  content: `第 ${i + 1} 条消息：钟声在港口回荡。`,
  timestamp: i + 1,
}));

const session: ChatSession = {
  id: 's1',
  title: '初遇',
  characterId: 'c1',
  personaId: 'p1',
  worldbookId: 'wb1',
  messages: history,
  updatedAt: 1,
};

function makePreviewInput(over: Partial<ContextPreviewInput> = {}): ContextPreviewInput {
  return {
    activeSession: session,
    activeCharacter: character,
    activePersona: persona,
    activeWorldbook: worldbook,
    activeSessionCast: [],
    personas: [persona],
    characters: [character],
    sessions: [session],
    summaries: [],
    apiConfig,
    ...over,
  };
}

test('contextPreview: enabled === false 时直接返回 null，不读取任何入参字段', () => {
  const poison = new Proxy({} as ContextPreviewInput, {
    get(_target, prop) {
      throw new Error(`enabled=false 时不应读取 ${String(prop)}`);
    },
  });
  // 不抛错即证明未触发世界书匹配 / BM25 检索 / 提示词拼接
  assert.equal(buildContextPreview(poison, false), null);
  assert.equal(buildContextPreview(makePreviewInput(), false), null);
  assert.equal(buildContextPreview(null, false), null);
});

test('contextPreview: 缺角色 / 缺面具 / 缺输入时返回 null（与拆分前一致）', () => {
  assert.equal(buildContextPreview(null, true), null);
  assert.equal(buildContextPreview(makePreviewInput({ activeCharacter: null }), true), null);
  assert.equal(buildContextPreview(makePreviewInput({ activePersona: null }), true), null);
  assert.equal(buildContextPreview(makePreviewInput({ activeSession: null }), true), null);
});

test('contextPreview: enabled 时组装结果与直接调用 buildPromptMessages 完全一致', () => {
  const expected = buildPromptMessages({
    character,
    persona,
    worldbook,
    history,
    apiConfig,
    sceneMode: 'multi',
    cast: [],
    allowNewCast: apiConfig.autoCast !== false,
    allPersonaNames: [persona.name],
    plot: undefined,
    localMemory: '',
    worldMemory: '',
  });

  const actual = buildContextPreview(makePreviewInput(), true);
  assert.ok(actual, '应返回组装结果');
  assert.deepEqual(actual!.messages, expected.messages);
  assert.equal(actual!.estimatedChars, expected.estimatedChars);
  assert.equal(actual!.estimatedTokens, expected.estimatedTokens);
  assert.equal(actual!.omittedCount, expected.omittedCount);
  assert.deepEqual(actual!.breakdown.sections, expected.breakdown.sections);
  assert.deepEqual(actual!.matchedEntries, expected.matchedEntries);

  // 关闭后再打开仍能拿到完整结果（门控是无状态的）
  assert.equal(buildContextPreview(makePreviewInput(), false), null);
  assert.deepEqual(buildContextPreview(makePreviewInput(), true), actual);
});
