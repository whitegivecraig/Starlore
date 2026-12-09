import test from 'node:test';
import assert from 'node:assert/strict';
import type { Character, ChatMessage, UserPersona } from '../src/types/index.ts';
import {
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
