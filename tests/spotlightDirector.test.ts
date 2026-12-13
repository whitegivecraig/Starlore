import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage } from '../src/types/index.ts';
import {
  MAX_SPOTLIGHT_SPEAKERS,
  SPOTLIGHT_SILENT_THRESHOLD,
  buildSpotlightDispatchPrompt,
  computeCastSilentTurns,
  dispatchSpotlightSpeakers,
  parseSpotlightSelection,
  pickSpotlightSpeakersByRule,
  type SpotlightCastMember,
  type SpotlightInput,
} from '../src/utils/directorEngine.ts';

let seq = 0;
function msg(
  role: ChatMessage['role'],
  content: string,
  extra: Partial<ChatMessage> = {}
): ChatMessage {
  seq += 1;
  return { id: `s-${seq}`, role, content, timestamp: seq, ...extra };
}

const NAMES = { 'char-lin': '林晚', 'char-chen': '陈默', 'char-zhou': '周行' };
const PRESENT = ['char-lin', 'char-chen', 'char-zhou'];

function castOf(silentTurns: Record<string, number>): SpotlightCastMember[] {
  return PRESENT.map((id) => ({
    id,
    name: NAMES[id as keyof typeof NAMES],
    silentTurns: silentTurns[id] ?? 0,
  }));
}

// ── 连续沉默轮次 ────────────────────────────────────────────────────────────

test('聚光灯: 从最近一条消息往回数各角色的连续沉默轮次', () => {
  const messages = [
    msg('user', '我先看看四周', { personaName: '旅人' }),
    msg('assistant', '“别乱走。”', { speakerId: 'char-lin', speakerName: '林晚' }),
    msg('user', '我推开仓库的门'),
    msg('assistant', '“里面有人。”', { speakerId: 'char-chen', speakerName: '陈默' }),
    msg('user', '我往里走了两步'),
  ];
  const silent = computeCastSilentTurns(messages, PRESENT, { castNames: NAMES });
  // 陈默最近一条 assistant 就说过话；林晚在他之前一轮；周行从未出现
  assert.equal(silent['char-chen'], 1);
  assert.equal(silent['char-lin'], 3);
  assert.equal(silent['char-zhou'], 5);
});

test('聚光灯: 正文提到名字也算「被看见」，系统提示不算一轮戏', () => {
  const messages = [
    msg('system', '【系统提示】不要出戏'),
    msg('assistant', '陈默把灯举高了一点。'),
    msg('user', '我问他看到了什么'),
  ];
  const silent = computeCastSilentTurns(messages, ['char-chen'], { castNames: NAMES });
  // 陈默被旁白提及 → 连续沉默在那一轮归零，只有更晚的一条 user 消息计数
  assert.equal(silent['char-chen'], 1);
});

test('聚光灯: 没给名字时只看 speakerId，脏数据与空在场列表都不抛错', () => {
  const messages = [
    msg('assistant', '“走这边。”', { speakerName: '陈默' }),
    msg('assistant', '“……”.'),
    msg('user', '跟上'),
  ];
  // 没有名字映射：「陈默」出现但不作为 speakerId，因此不视为参与
  const silent = computeCastSilentTurns(messages, ['char-chen']);
  assert.equal(silent['char-chen'], 3);

  assert.deepEqual(computeCastSilentTurns([], []), {});
  assert.deepEqual(
    computeCastSilentTurns(null as unknown as ChatMessage[], ['  ', '', 'char-chen']),
    { 'char-chen': 0 }
  );
});

test('聚光灯: 长对话按扫描窗口截断，返回值永远是有限数字', () => {
  const messages = Array.from({ length: 200 }, (_, i) =>
    msg(i % 2 === 0 ? 'user' : 'assistant', `第 ${i} 条`)
  );
  const silent = computeCastSilentTurns(messages, ['char-zhou'], {
    castNames: NAMES,
    maxScan: 12,
  });
  assert.equal(silent['char-zhou'], 12);
});

// ── 确定性规则挑人 ──────────────────────────────────────────────────────────

function spotlight(overrides: Partial<SpotlightInput> = {}): SpotlightInput {
  return {
    playerAction: '我环顾四周',
    cast: castOf({}),
    ...overrides,
  };
}

test('聚光灯规则: @点名 / 对话直接指向的角色优先开口', () => {
  const selection = pickSpotlightSpeakersByRule(
    spotlight({
      playerAction: '@陈默 你还撑得住吗？',
      cast: castOf({ 'char-lin': 9, 'char-chen': 0, 'char-zhou': 9 }),
    })
  );
  assert.equal(selection.speakerIds[0], 'char-chen');
  assert.equal(selection.source, 'rule');
  assert.deepEqual(selection.addressedIds, ['char-chen']);
  // 空位按沉默轮次补位，但不超过上限
  assert.ok(selection.speakerIds.length <= MAX_SPOTLIGHT_SPEAKERS);
  assert.ok(selection.reason.includes('陈默'));
});

test('聚光灯规则: 没人被点名时优先照顾连续 3 轮以上没开口的配角', () => {
  const selection = pickSpotlightSpeakersByRule(
    spotlight({
      playerAction: '我把地图摊在桌上',
      cast: castOf({ 'char-lin': 0, 'char-chen': 2, 'char-zhou': 6 }),
    })
  );
  assert.deepEqual(selection.speakerIds, ['char-zhou']);
  assert.deepEqual(selection.neglectedIds, ['char-zhou']);
  assert.match(selection.reason, /连续 6 轮/);
});

test('聚光灯规则: 每轮最多 2 位，被点名者不再重复补位', () => {
  const selection = pickSpotlightSpeakersByRule(
    spotlight({
      playerAction: '林晚，你怎么看？',
      cast: castOf({ 'char-lin': 5, 'char-chen': 5, 'char-zhou': 5 }),
    })
  );
  assert.equal(selection.speakerIds.length, 2);
  assert.equal(selection.speakerIds[0], 'char-lin');
  assert.equal(selection.speakerIds.filter((id) => id === 'char-lin').length, 1);
  assert.equal(
    pickSpotlightSpeakersByRule(
      spotlight({ maxSpeakers: 9, cast: castOf({ 'char-chen': 6, 'char-zhou': 5 }) })
    ).speakerIds.length,
    2
  );
  assert.equal(MAX_SPOTLIGHT_SPEAKERS, 2);
  assert.equal(SPOTLIGHT_SILENT_THRESHOLD, 3);
});

test('聚光灯规则: 全场刚开过口就不硬凑台词，只让最久没开口的一位接一句', () => {
  const noneNeeded = pickSpotlightSpeakersByRule(
    spotlight({ cast: castOf({ 'char-lin': 0, 'char-chen': 0, 'char-zhou': 0 }) })
  );
  assert.deepEqual(noneNeeded.speakerIds, []);
  assert.match(noneNeeded.reason, /不强行/);

  const quietest = pickSpotlightSpeakersByRule(
    spotlight({ cast: castOf({ 'char-lin': 0, 'char-chen': 2, 'char-zhou': 1 }) })
  );
  assert.deepEqual(quietest.speakerIds, ['char-chen']);
});

test('聚光灯规则: 玩家手动指定的人选压过一切规则，未知 id 与空候选都安全', () => {
  const manual = pickSpotlightSpeakersByRule(
    spotlight({
      playerAction: '林晚你先说',
      preferredSpeakerIds: ['char-zhou'],
      cast: castOf({ 'char-lin': 8, 'char-chen': 4, 'char-zhou': 0 }),
    })
  );
  assert.deepEqual(manual.speakerIds, ['char-zhou']);

  const ignored = pickSpotlightSpeakersByRule(
    spotlight({ preferredSpeakerIds: ['char-missing'], cast: castOf({ 'char-zhou': 5 }) })
  );
  assert.deepEqual(ignored.speakerIds, ['char-zhou']);

  const empty = pickSpotlightSpeakersByRule({ playerAction: '', cast: [] });
  assert.deepEqual(empty.speakerIds, []);
  assert.match(empty.reason, /没有在场 NPC/);
});

test('聚光灯规则: 脏候选（缺 id / 缺名 / 重复）被收敛，不抛错', () => {
  const selection = pickSpotlightSpeakersByRule({
    playerAction: '随便看看',
    cast: [
      { id: 'char-lin', name: '林晚', silentTurns: 4 },
      { id: 'char-lin', name: '林晚（重复）', silentTurns: 9 },
      { id: '', name: '无名', silentTurns: 9 },
      { id: 'char-zhou', name: '   ', silentTurns: 9 },
      null as unknown as SpotlightCastMember,
    ],
  });
  assert.deepEqual(selection.speakerIds, ['char-lin']);
  assert.deepEqual(selection.names, ['林晚']);
});

// ── 旁路小模型调度 + 解析 ────────────────────────────────────────────────────

test('聚光灯调度: 提示词列出在场 NPC、沉默轮次、当前意图与挑人规则', () => {
  const prompt = buildSpotlightDispatchPrompt({
    playerAction: '@陈默 灯还亮着吗？',
    location: '旧仓库',
    cast: [{ id: 'char-chen', name: '陈默', silentTurns: 4, stance: '想尽快离开这里' }],
  });
  assert.match(prompt, /聚光灯调度/);
  assert.match(prompt, /@陈默 灯还亮着吗/);
  assert.match(prompt, /旧仓库/);
  assert.match(prompt, /陈默（连续 4 轮没开口｜当前意图：想尽快离开这里）/);
  assert.match(prompt, /不超过 2 位/);
  assert.match(prompt, /"speakers"/);
});

test('聚光灯解析: 名字或 id 都能对上，未登记与重复的人选被丢弃', () => {
  const cast = castOf({ 'char-lin': 1, 'char-chen': 4, 'char-zhou': 7 });
  const parsed = parseSpotlightSelection(
    '```json\n{"speakers":["陈默","char-zhou","陈默","路人甲","未知"],"reason":"点名 + 沉默补位"}\n```',
    cast
  );
  assert.deepEqual(parsed?.speakerIds, ['char-chen', 'char-zhou']);
  assert.deepEqual(parsed?.names, ['陈默', '周行']);
  assert.equal(parsed?.reason, '点名 + 沉默补位');

  assert.equal(parseSpotlightSelection('{"speakers":["路人甲"]}', cast), null);
  assert.equal(parseSpotlightSelection('完全没有 JSON', cast), null);
  assert.equal(parseSpotlightSelection(undefined as unknown as string, cast), null);
  // 最多 2 位：多给的候选被截断
  const capped = parseSpotlightSelection(
    '{"speakers":["林晚","陈默","周行"]}',
    cast,
    2
  );
  assert.equal(capped?.speakerIds.length, 2);
});

test('聚光灯调度: 旁路可用时采用小模型结果，失败 / 非法 / 抛错都回退规则', async () => {
  const input = spotlight({
    playerAction: '我看向门口',
    cast: castOf({ 'char-lin': 0, 'char-chen': 5, 'char-zhou': 2 }),
  });

  const viaSidecar = await dispatchSpotlightSpeakers({
    input,
    request: async () => '{"speakers":["林晚"],"reason":"门口的方向只有她知道"}',
  });
  assert.equal(viaSidecar.source, 'sidecar');
  assert.deepEqual(viaSidecar.speakerIds, ['char-lin']);
  assert.match(viaSidecar.reason, /门口/);

  const invalid = await dispatchSpotlightSpeakers({
    input,
    request: async () => '{"speakers":["不存在的人"]}',
  });
  assert.equal(invalid.source, 'rule');
  assert.deepEqual(invalid.speakerIds, ['char-chen']);

  const broken = await dispatchSpotlightSpeakers({
    input,
    request: async () => {
      throw new Error('sidecar down');
    },
  });
  assert.equal(broken.source, 'rule');
  assert.deepEqual(broken.speakerIds, ['char-chen']);

  const pureRule = await dispatchSpotlightSpeakers({ input });
  assert.equal(pureRule.source, 'rule');
  assert.deepEqual(pureRule.speakerIds, ['char-chen']);
});