import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTrpgPromptRule,
  parseCheckRequests,
  parseRollCommand,
  rollDiceExpression,
} from '../src/utils/trpgEngine.ts';

test('trpgEngine: rollDiceExpression evaluates standard dice with modifiers and nat 20/1', () => {
  const nat20 = rollDiceExpression('1d20+3', () => 0.99);
  assert.ok(nat20);
  assert.equal(nat20.rolls[0], 20);
  assert.equal(nat20.total, 23);
  assert.equal(nat20.outcomeLabel, '大成功 (Nat 20)');

  const multi = rollDiceExpression('2d6-1', () => 0.5);
  assert.ok(multi);
  assert.deepEqual(multi.rolls, [4, 4]);
  assert.equal(multi.total, 7);
});

test('trpgEngine: rollDiceExpression evaluates CoC 7e skill tiers accurately', () => {
  // skill = 60 -> extreme <= 12, hard <= 30, regular <= 60
  const crit = rollDiceExpression('coc 60', () => 0.0); // roll = 1
  assert.equal(crit?.outcomeLabel, '大成功');

  const extreme = rollDiceExpression('coc 60', () => 0.09); // roll = 10
  assert.equal(extreme?.outcomeLabel, '极难成功');

  const hard = rollDiceExpression('coc 60', () => 0.24); // roll = 25
  assert.equal(hard?.outcomeLabel, '困难成功');

  const regular = rollDiceExpression('coc 60', () => 0.49); // roll = 50
  assert.equal(regular?.outcomeLabel, '普通成功');

  const fumble = rollDiceExpression('coc 40', () => 0.97); // roll = 98 (>= 96 when skill < 50)
  assert.equal(fumble?.outcomeLabel, '大失败');
});

test('trpgEngine: parseRollCommand parses /roll, /r, and /coc commands', () => {
  assert.equal(parseRollCommand('普通对话'), null);
  const r1 = parseRollCommand('/r 1d20', () => 0.5);
  assert.equal(r1?.total, 11);
  const r2 = parseRollCommand('/roll 2d8+2', () => 0.0);
  assert.equal(r2?.total, 4);
  const r3 = parseRollCommand('/coc 50', () => 0.1);
  assert.equal(r3?.mode, 'coc');
});

test('trpgEngine: parseCheckRequests extracts Chinese and English check tags without duplicates', () => {
  const text = `你推开厚重的铁门。\n【检定：侦查|DC15】\n[CHECK: 敏捷 / DC14]\n【检定：侦查|DC15】\n【检定：图书馆使用|技能65】`;
  const checks = parseCheckRequests(text);
  assert.equal(checks.length, 3);
  assert.deepEqual(checks[0], {
    label: '侦查',
    target: 15,
    mode: 'dc',
    raw: '【检定：侦查|DC15】',
  });
  assert.deepEqual(checks[1], {
    label: '图书馆使用',
    target: 65,
    mode: 'coc',
    raw: '【检定：图书馆使用|技能65】',
  });
  assert.deepEqual(checks[2], {
    label: '敏捷',
    target: 14,
    mode: 'dc',
    raw: '[CHECK: 敏捷 / DC14]',
  });
});

test('trpgEngine: buildTrpgPromptRule returns empty for none and rules for dnd5e/coc7', () => {
  assert.equal(buildTrpgPromptRule('none'), '');
  assert.equal(buildTrpgPromptRule('dnd5e').includes('DND 5E'), true);
  assert.equal(buildTrpgPromptRule('coc7').includes('克苏鲁'), true);
});

test('trpgEngine: rollDiceExpression supports advantage/disadvantage kh/kl keep modifiers', () => {
  const seq = [0.15, 0.85]; // rolls on d20: 4 and 18
  let i = 0;
  const adv = rollDiceExpression('2d20kh1', () => seq[i++ % seq.length]);
  assert.ok(adv);
  assert.deepEqual(adv.rolls, [4, 18]);
  assert.equal(adv.total, 18);

  i = 0;
  const dis = rollDiceExpression('2d20kl1', () => seq[i++ % seq.length]);
  assert.ok(dis);
  assert.deepEqual(dis.rolls, [4, 18]);
  assert.equal(dis.total, 4);

  const statSeq = [0.0, 0.5, 0.99, 0.5]; // rolls on d6: 1, 4, 6, 4 -> top 3 = 6+4+4 = 14
  let j = 0;
  const stat = rollDiceExpression('4d6kh3+1', () => statSeq[j++ % statSeq.length]);
  assert.ok(stat);
  assert.equal(stat.total, 15);
});
