import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';
import type { ApiConfig, ApiConnection, ApiProfile, ChatMessage } from '../src/types/index.ts';
import {
  DEFAULT_PLANNED_TURNS,
  MAX_INNER_THOUGHT_CHARS,
  buildInnerThoughtPrompt,
  parseInnerThought,
  resolveCharacterApiConfig,
  resolveInnerThoughtEnabled,
  resolveTheaterBeat,
} from '../src/utils/directorEngine.ts';
import type { TheaterBeat } from '../src/utils/directorEngine.ts';

function baseConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    ...DEFAULT_API_CONFIG,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-global',
    model: 'deepseek-chat',
    ...overrides,
  };
}

function makeProfile(id: string, name: string, overrides: Partial<ApiConfig> = {}): ApiProfile {
  const config: ApiConnection = baseConfig(overrides);
  return { id, name, config, createdAt: 1, updatedAt: 1 };
}

const globalConfig = baseConfig();
const profiles: ApiProfile[] = [
  makeProfile('api-fast', '快模型', {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-fast',
    model: 'gpt-4o-mini',
  }),
  makeProfile('api-local', '本地推理', {
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    model: 'qwen3:8b',
  }),
];

test('导演 2.0 · 分角色绑档：命中档位返回该档完整配置且不修改入参', () => {
  const result = resolveCharacterApiConfig({ apiProfileId: 'api-local' }, globalConfig, profiles);
  assert.notEqual(result, globalConfig);
  assert.equal(result.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(result.model, 'qwen3:8b');
  assert.equal(result.apiKey, '');
  assert.equal(result.activeProfileId, 'api-local');
  assert.deepEqual(
    result.profiles?.map((p) => p.id),
    ['api-fast', 'api-local']
  );
  // 全局配置与档位列表都保持原样
  assert.equal(globalConfig.model, 'deepseek-chat');
  assert.equal(globalConfig.activeProfileId, undefined);
  assert.equal(profiles[1].config.model, 'qwen3:8b');
});

test('导演 2.0 · 分角色绑档：未绑定 / 档位不存在 / 脏档位一律回退全局配置', () => {
  assert.equal(resolveCharacterApiConfig({}, globalConfig, profiles), globalConfig);
  assert.equal(resolveCharacterApiConfig(undefined, globalConfig, profiles), globalConfig);
  assert.equal(
    resolveCharacterApiConfig({ apiProfileId: 'not-exist' }, globalConfig, profiles),
    globalConfig
  );
  const dirtyProfiles = [...profiles, { id: 'broken' } as ApiProfile];
  assert.equal(
    resolveCharacterApiConfig({ apiProfileId: 'broken' }, globalConfig, dirtyProfiles),
    globalConfig
  );
  // 空字符串同样视为未绑定
  assert.equal(resolveCharacterApiConfig({ apiProfileId: '   ' }, globalConfig, profiles), globalConfig);
});

test('导演 2.0 · 分角色绑档：未显式传 profiles 时读取全局配置自带的档位表', () => {
  const withProfiles: ApiConfig = {
    ...globalConfig,
    profiles,
    activeProfileId: 'api-local',
  };
  const result = resolveCharacterApiConfig({ apiProfileId: 'api-fast' }, withProfiles);
  assert.equal(result.model, 'gpt-4o-mini');
  assert.equal(result.apiKey, 'sk-fast');
  assert.equal(result.activeProfileId, 'api-fast');
});

const character = {
  name: '林晚',
  tagline: '旧书店里嘴硬心软的老板娘',
  personality: '冷静、戒备心强，习惯用玩笑掩饰在意',
  speakingStyle: '短句，偶尔用反问',
  relationships: '对玩家仍有戒备，但已经开始信任',
  apiProfileId: 'api-fast',
};

let messageSeq = 0;
function makeMessage(
  role: ChatMessage['role'],
  content: string,
  extra: Partial<ChatMessage> = {}
): ChatMessage {
  messageSeq += 1;
  return { id: `m-${messageSeq}`, role, content, timestamp: messageSeq, ...extra };
}

test('导演 2.0 · 内心独白三态开关：角色卡显式设置优先，缺省跟随全局', () => {
  assert.equal(resolveInnerThoughtEnabled({}, true), true);
  assert.equal(resolveInnerThoughtEnabled({}, false), false);
  assert.equal(resolveInnerThoughtEnabled(null, true), true);
  assert.equal(resolveInnerThoughtEnabled(undefined, false), false);
  // 角色卡显式开/关都能越级生效，长剧情里可以只让关键角色动脑
  assert.equal(resolveInnerThoughtEnabled({ innerThought: true }, false), true);
  assert.equal(resolveInnerThoughtEnabled({ innerThought: false }, true), false);
  // 脏数据（非布尔）按缺省处理
  assert.equal(
    resolveInnerThoughtEnabled({ innerThought: 'yes' as unknown as boolean }, true),
    true
  );
});

test('导演 2.0 · 内心独白提示词：注入人设、最近剧情与世界局势，并要求只输出 1–2 句', () => {
  const messages = Array.from({ length: 8 }, (_, i) =>
    makeMessage(i % 2 === 0 ? 'user' : 'assistant', `第${i + 1}条剧情`)
  );
  const prompt = buildInnerThoughtPrompt(character, messages, {
    timeLabel: '暴雨夜',
    location: '旧书店',
    weather: '暴雨',
  });

  assert.match(prompt, /林晚/);
  assert.match(prompt, /1–2 句/);
  assert.match(prompt, /内心独白/);
  assert.match(prompt, /冷静、戒备心强/);
  assert.match(prompt, /旧书店/);
  assert.match(prompt, /暴雨夜/);
  assert.match(prompt, /第8条剧情/);
  // 只回看最近 6 条，更早的剧情不进入提示词
  assert.doesNotMatch(prompt, /第1条剧情/);
  assert.doesNotMatch(prompt, /第2条剧情/);
});

test('导演 2.0 · 内心独白提示词：区分玩家、角色与导演指令的发言归属', () => {
  const prompt = buildInnerThoughtPrompt(character, [
    makeMessage('user', '我推门进去', { personaName: '旅行者' }),
    makeMessage('assistant', '你来得真晚。', { speakerName: '林晚' }),
    makeMessage('user', '时间跳到第二天清晨', { kind: 'directive' }),
  ]);
  assert.match(prompt, /旅行者：我推门进去/);
  assert.match(prompt, /林晚：你来得真晚。/);
  assert.match(prompt, /【导演指令】时间跳到第二天清晨/);
  assert.doesNotMatch(prompt, /【当前局势】/);
});

test('导演 2.0 · 内心独白清洗：剥掉标签、引号、代码围栏并压平换行', () => {
  assert.equal(
    parseInnerThought('```text\n内心独白：“ 我不能再退让了，\n否则今晚谁都走不掉。 ”\n```'),
    '我不能再退让了，否则今晚谁都走不掉。'
  );
  assert.equal(parseInnerThought('【我必须先拿到那把钥匙。】'), '我必须先拿到那把钥匙。');
  assert.equal(parseInnerThought('** 我不能输。 **'), '我不能输。');
});

test('导演 2.0 · 内心独白清洗：过滤拒答、空内容与纯标点，但不误杀正常心理活动', () => {
  assert.equal(parseInnerThought('抱歉，作为 AI 我无法继续这个角色扮演。'), '');
  assert.equal(parseInnerThought('As an AI, I cannot continue this roleplay.'), '');
  assert.equal(parseInnerThought('   \n  '), '');
  assert.equal(parseInnerThought('……'), '');
  assert.equal(parseInnerThought(null as unknown as string), '');
  // 正常心理活动不应被当成拒答
  assert.equal(
    parseInnerThought('我无法确定他是否在说谎，但今晚必须试探一下。'),
    '我无法确定他是否在说谎，但今晚必须试探一下。'
  );
});

test('导演 2.0 · 内心独白清洗：超长内容按 200 字裁剪', () => {
  const parsed = parseInnerThought('心'.repeat(MAX_INNER_THOUGHT_CHARS + 60));
  assert.equal(Array.from(parsed).length, MAX_INNER_THOUGHT_CHARS);
  assert.equal(parsed, '心'.repeat(MAX_INNER_THOUGHT_CHARS));
});

const BEAT_ORDER: TheaterBeat[] = ['daily', 'foreshadow', 'conflict', 'climax'];

test('导演 2.0 · 挂机剧场节奏：默认规划下四阶段单调演进且不越过高潮', () => {
  let lastRank = -1;
  for (let turn = 0; turn < DEFAULT_PLANNED_TURNS; turn += 1) {
    const { phase } = resolveTheaterBeat(turn);
    const rank = BEAT_ORDER.indexOf(phase);
    assert.ok(rank >= lastRank, `第 ${turn + 1} 轮节奏出现回退：${phase}`);
    lastRank = rank;
  }
  assert.equal(resolveTheaterBeat(0).phase, 'daily');
  assert.equal(resolveTheaterBeat(DEFAULT_PLANNED_TURNS - 1).phase, 'climax');
  assert.equal(resolveTheaterBeat(DEFAULT_PLANNED_TURNS * 3).phase, 'climax');
});

test('导演 2.0 · 挂机剧场节奏：按计划总轮数切分阶段边界', () => {
  assert.equal(resolveTheaterBeat(0, 10).phase, 'daily');
  assert.equal(resolveTheaterBeat(3, 10).phase, 'daily'); // 40%
  assert.equal(resolveTheaterBeat(4, 10).phase, 'foreshadow'); // 50%
  assert.equal(resolveTheaterBeat(5, 10).phase, 'foreshadow'); // 60%
  assert.equal(resolveTheaterBeat(6, 10).phase, 'conflict'); // 70%
  assert.equal(resolveTheaterBeat(7, 10).phase, 'conflict'); // 80%
  assert.equal(resolveTheaterBeat(8, 10).phase, 'climax'); // 90%
  assert.equal(resolveTheaterBeat(9, 10).phase, 'climax');
});

test('导演 2.0 · 挂机剧场节奏：单轮计划直接进入高潮，非法轮数收敛为安全值', () => {
  assert.equal(resolveTheaterBeat(0, 1).phase, 'climax');
  assert.equal(resolveTheaterBeat(-5, 10).phase, 'daily');
  assert.equal(resolveTheaterBeat(Number.NaN, 10).phase, 'daily');
  assert.equal(resolveTheaterBeat(0, 0).phase, resolveTheaterBeat(0).phase);
  assert.equal(resolveTheaterBeat(0, -3).phase, resolveTheaterBeat(0).phase);
});

test('导演 2.0 · 挂机剧场节奏：每阶段提示词不同且带轮次信息', () => {
  const daily = resolveTheaterBeat(0, 10);
  const foreshadow = resolveTheaterBeat(4, 10);
  const conflict = resolveTheaterBeat(6, 10);
  const climax = resolveTheaterBeat(9, 10);

  assert.match(daily.prompt, /第 1 \/ 10 轮/);
  assert.match(daily.prompt, /日常/);
  assert.match(foreshadow.prompt, /伏笔/);
  assert.match(conflict.prompt, /冲突/);
  assert.match(climax.prompt, /高潮/);
  assert.equal(
    new Set([daily.prompt, foreshadow.prompt, conflict.prompt, climax.prompt]).size,
    4
  );
  assert.match(resolveTheaterBeat(0).prompt, /挂机剧场/);
});
