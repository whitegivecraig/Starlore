import test from 'node:test';
import assert from 'node:assert/strict';
import { detectEmotion, resolveEmotionAvatar } from '../src/utils/emotionSprite.ts';
import type { Character } from '../src/types/index.ts';

const baseChar: Character = {
  id: 'c1',
  name: '艾琳',
  avatar: '🍸',
  tagline: '',
  personality: '',
  scenario: '',
  speakingStyle: '',
  firstMessage: '',
  exampleDialogue: '',
  createdAt: 0,
  emotionAvatars: {
    angry: '😠',
    shy: '😳',
    happy: '😊',
  },
};

test('emotionSprite: moodHint takes precedence over body-text keywords', () => {
  const text = '她的心跳仿佛停止了，眼神冰冷地盯着你。';
  assert.equal(detectEmotion(text), 'shy');
  assert.equal(detectEmotion(text, '极度厌恶'), 'angry');
  assert.equal(resolveEmotionAvatar(baseChar, text, '极度厌恶'), '😠');
});

test('emotionSprite: falls back to text regex when moodHint is neutral or empty', () => {
  const text = '她忍不住弯起眼笑了。';
  assert.equal(detectEmotion(text, '平静'), 'happy');
  assert.equal(detectEmotion(text, ''), 'happy');
  assert.equal(resolveEmotionAvatar(baseChar, text, '平静'), '😊');
});
