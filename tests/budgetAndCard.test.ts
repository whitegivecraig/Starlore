import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApiConfig, Character, ChatMessage, UserPersona, Worldbook } from '../src/types/index.ts';
import { exportTavernCardJson } from '../src/utils/cardExport.ts';
import {
  estimateTokens,
  pickActiveCast,
  trimHistoryByCharBudget,
} from '../src/utils/contextBudget.ts';
import { parseImportText } from '../src/utils/importAssets.ts';
import {
  buildPromptMessages,
  resolveOpeningName,
  resolveSceneMode,
} from '../src/utils/promptBuilder.ts';

function makeCharacter(id: string, name: string): Character {
  return {
    id,
    name,
    avatar: '🌟',
    tagline: '',
    personality: `${name} 的性格`,
    scenario: '',
    speakingStyle: '',
    firstMessage: `你好，{{user}}，我是${name}。`,
    exampleDialogue: '',
    createdAt: 1,
  };
}

test('contextBudget: estimateTokens handles empty, ASCII, CJK, and mixed text', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('hello world!'), 3);
  assert.equal(estimateTokens('你好世界'), 6);
  assert.ok(estimateTokens('星语剧场 Starlore 2026') > 6);
});

test('contextBudget: pickActiveCast caps at 5 and prioritizes responder & recent mentions', () => {
  const cast = Array.from({ length: 8 }, (_, i) => makeCharacter(`c${i}`, `角色${i}`));
  const recent: ChatMessage[] = [
    { id: 'm1', role: 'user', content: '刚才见到角色1了', createdAt: 1 },
  ];
  const picked = pickActiveCast(cast, recent, { kind: 'cast', id: 'c0' });
  assert.equal(picked.length, 5);
  assert.equal(picked[0].id, 'c0');
  assert.ok(picked.some((c) => c.id === 'c1'));
});

test('contextBudget: trimHistoryByCharBudget keeps at least 2 messages and moves older to omitted', () => {
  const trimmedHistory = [
    { role: 'user' as const, content: 'A'.repeat(3000) },
    { role: 'assistant' as const, content: 'B'.repeat(3000) },
    { role: 'user' as const, content: 'C'.repeat(2000) },
    { role: 'assistant' as const, content: 'D'.repeat(2000) },
  ];
  const res = trimHistoryByCharBudget({
    trimmedHistory,
    omittedHistory: [],
    maxPromptChars: 6000,
    nonHistoryChars: 2000,
  });
  assert.equal(res.trimmedHistory.length, 2);
  assert.equal(res.omittedHistory.length, 2);
  assert.equal(res.trimmedHistory[0].content[0], 'C');
});

test('promptBuilder: resolveSceneMode, resolveOpeningName, and solo isolation', () => {
  assert.equal(resolveSceneMode(undefined), 'multi');
  assert.equal(resolveSceneMode({ sceneMode: 'solo' }), 'solo');

  const history: ChatMessage[] = [
    { id: 'm0', role: 'assistant', content: '开场白', createdAt: 1 },
    { id: 'm1', role: 'user', content: '第一句', personaId: 'p1', personaName: '甲', createdAt: 2 },
    { id: 'm2', role: 'user', content: '第二句', personaId: 'p2', personaName: '乙', createdAt: 3 },
  ];
  assert.equal(resolveOpeningName(history, '乙', 'multi'), '甲');
  assert.equal(resolveOpeningName(history, '乙', 'solo'), '乙');

  const char = makeCharacter('c1', '林晚');
  const persona: UserPersona = { id: 'p2', name: '乙', avatar: '🧑', description: '' };
  const apiConfig: ApiConfig = {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    temperature: 0.7,
    maxTokens: 1000,
    contextWindow: 20,
    systemDirective: '',
  };
  const built = buildPromptMessages({
    character: char,
    persona,
    history,
    apiConfig,
    sceneMode: 'solo',
  });
  assert.equal(built.isolatedCount, 1);
  assert.deepEqual(built.speakerNames, ['甲', '乙']);
});

test('cardExport & importAssets: round-trips SillyTavern V2 JSON with embedded worldbook', () => {
  const char = makeCharacter('c1', '阿澈');
  const wb: Worldbook = {
    id: 'wb1',
    name: '星尘酒馆设定',
    description: '测试世界书',
    globalLore: '酒馆位于港口尽头。',
    entries: [
      {
        id: 'e1',
        title: '港口钟声',
        keywords: ['钟声', '港口'],
        content: '每逢午夜敲响三次。',
        enabled: true,
        order: 10,
      },
    ],
  };
  const json = exportTavernCardJson(char, wb);
  const parsed = parseImportText(json);
  assert.equal(parsed.characters.length, 1);
  assert.equal(parsed.characters[0].name, '阿澈');
  assert.ok(parsed.characters[0].attachWorldbook);
  assert.equal(parsed.characters[0].attachWorldbook?.entries.length, 1);
  assert.equal(parsed.characters[0].attachWorldbook?.entries[0].title, '港口钟声');
});
