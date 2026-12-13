import test from 'node:test';
import assert from 'node:assert/strict';
import type { Character, ChatMessage, UserPersona } from '../src/types/index.ts';
import {
  buildRelaySpeechInstruction,
  buildSpotlightCastMembers,
  resolveResponderById,
  resolveResponderByName,
  resolveResponderFromMessage,
  resolveTheaterTurnPlan,
} from '../src/components/chat/generationHelpers.ts';
import { AUTO_REPLY } from '../src/components/chat/types.ts';

const mainChar: Character = {
  id: 'char-main',
  name: '白苏苏',
  avatar: '🦊',
  tagline: '温柔又狡黠的伙伴',
  personality: '细心观察',
  appearance: '',
  scenario: '',
  firstMessage: '',
  speakingStyle: '',
};

const castChar: Character = {
  id: 'char-cast-1',
  name: '林探长',
  avatar: '🕵️',
  tagline: '老练刑警',
  personality: '冷静严谨',
  appearance: '',
  scenario: '',
  firstMessage: '',
  speakingStyle: '简短干脆',
};

const persona: UserPersona = {
  id: 'persona-1',
  name: '陈默',
  avatar: '🙂',
  description: '私家侦探',
};

const ctx = {
  activeCharacter: mainChar,
  personas: [persona],
  cast: [castChar],
};

test('generationHelpers: resolves responder by id, name, and message', () => {
  assert.equal(resolveResponderById(AUTO_REPLY, ctx).kind, 'auto');
  assert.equal(resolveResponderById(castChar.id, ctx).name, '林探长');
  assert.equal(resolveResponderById('missing', ctx).kind, 'main');

  assert.equal(resolveResponderByName('  白苏苏 ', ctx)?.kind, 'main');
  assert.equal(resolveResponderByName('林探长', ctx)?.kind, 'cast');
  assert.equal(resolveResponderByName('陈默', ctx)?.kind, 'persona');
  assert.equal(resolveResponderByName('路人甲', ctx), null);

  const msg: ChatMessage = {
    id: 'm1',
    role: 'assistant',
    content: 'hi',
    timestamp: 1,
    speakerId: castChar.id,
    speakerName: castChar.name,
  };
  assert.equal(resolveResponderFromMessage(msg, ctx).kind, 'cast');
});

test('generationHelpers: resolveTheaterTurnPlan respects preferred speaker and director goal', () => {
  const autoPlan = resolveTheaterTurnPlan({
    lastSpeakerName: '白苏苏',
    directorGoal: '围绕钥匙争执',
    preferredSpeakerId: 'auto',
    isMultiScene: true,
    ctx,
  });
  assert.equal(autoPlan.targetResponder.kind, 'auto');
  assert.equal(autoPlan.theaterPrompt.includes('围绕钥匙争执'), true);

  const castPlan = resolveTheaterTurnPlan({
    lastSpeakerName: '白苏苏',
    preferredSpeakerId: castChar.id,
    isMultiScene: true,
    ctx,
  });
  assert.equal(castPlan.targetResponder.kind, 'cast');
  assert.equal(castPlan.targetResponder.name, '林探长');
  assert.equal(castPlan.theaterPrompt.includes('由「林探长」接续'), true);
});

// ── 分角接力：候选整理与单角色指令 ───────────────────────────────────────

test('分角接力: 候选只保留在场人物，带上真实沉默轮次与账本立场', () => {
  const messages: ChatMessage[] = [
    { id: 'r1', role: 'user', content: '我们各自找线索', timestamp: 1 },
    { id: 'r2', role: 'assistant', content: '“这边。”', timestamp: 2, speakerId: 'char-cast-1', speakerName: '林探长' },
    { id: 'r3', role: 'user', content: '我先去后巷。', timestamp: 3 },
  ];
  const members = buildSpotlightCastMembers({
    lead: mainChar,
    cast: [castChar, { ...castChar, id: 'char-cast-2', name: '周行' }],
    messages,
    presentCharacterIds: ['char-main', 'char-cast-1'],
    stances: { 'char-main': '想替同伴掩护', 'char-cast-1': '想尽快结案' },
  });
  assert.deepEqual(
    members.map((m) => m.id),
    ['char-main', 'char-cast-1']
  );
  assert.equal(members[0].silentTurns, 3);
  assert.equal(members[1].silentTurns, 1);
  assert.equal(members[0].stance, '想替同伴掩护');
  assert.equal(members[1].stance, '想尽快结案');

  // 没有在场列表时全员参选，重复 id 不重复登场
  const all = buildSpotlightCastMembers({
    lead: mainChar,
    cast: [castChar, castChar],
    messages: [],
  });
  assert.deepEqual(
    all.map((m) => m.id),
    ['char-main', 'char-cast-1']
  );
  assert.deepEqual(all.map((m) => m.stance), [undefined, undefined]);
});

test('分角接力指令: 只扮演一人，禁止替玩家 / 其他 NPC 代言', () => {
  const text = buildRelaySpeechInstruction({ speakerName: '林探长' });
  assert.match(text, /本条回复只扮演「林探长」一人/);
  assert.match(text, /2~4 句/);
  assert.match(text, /严禁替玩家做决定/);
  assert.match(text, /严禁替其他在场 NPC 发言/);
  // 未达沉默阈值 / 无立场 / 无 TRPG 时不附加额外指令
  assert.equal(text.includes('【聚光灯】'), false);
  assert.equal(text.includes('此刻的立场'), false);
  assert.equal(text.includes('规则驱动'), false);
});

test('分角接力指令: 沉默过久、立场、接力人数与 TRPG 检定都写进指令', () => {
  const text = buildRelaySpeechInstruction({
    speakerName: '周行',
    silentTurns: 4,
    stance: '怕被当成凶手',
    trpgPreset: 'coc7',
    remainingSpeakers: 1,
  });
  assert.match(text, /已连续 4 轮没有真正参与/);
  assert.match(text, /怕被当成凶手/);
  assert.match(text, /还有 1 位角色要接话/);
  assert.match(text, /【检定：技能或属性\|DC数字】/);

  // 关闭 TRPG（none）时不啰嗝检定要求
  const noTrpg = buildRelaySpeechInstruction({ speakerName: '周行', trpgPreset: 'none' });
  assert.equal(noTrpg.includes('规则驱动'), false);
});
