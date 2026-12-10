import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ApiConfig,
  Character,
  ChatSession,
  MediaConfig,
  UserPersona,
  Worldbook,
} from '../src/types/index.ts';
import {
  applyActions,
  captureSnapshot,
  createMemoryUiPrefs,
  describeAction,
  filterActionsByExistingRefs,
  revertSnapshot,
  validateAction,
  type AgentAction,
  type WorkbenchState,
} from '../src/utils/agentWorkbench.ts';
import { CREATION_LIMITS } from '../src/utils/agentWorkbench/schema.ts';

const apiConfig = {
  temperature: 0.75,
  topP: 0.9,
  maxTokens: 1536,
  apiKey: 'sk-should-never-leak',
  baseUrl: 'https://api.example.com/v1',
  model: 'gpt-4o-mini',
  systemDirective: '',
  promptPreset: [],
} as unknown as ApiConfig;

const mediaConfig = {
  image: { stylePrompt: '', autoPrompt: true, size: '1024x1024', maxEdge: 768 },
  voice: { autoRead: false, autoFromCard: true, ttsSpeed: 1, ttsProvider: 'browser' },
} as unknown as MediaConfig;

const session = {
  id: 's1',
  title: '存档',
  characterId: 'c-main',
  personaId: 'p1',
  sceneMode: 'multi',
  messages: [],
  updatedAt: 1,
  castIds: [],
} as unknown as ChatSession;

const existingCharacter = {
  id: 'c-main',
  name: '主角',
  avatar: '🦊',
  tagline: '',
  personality: '',
  scenario: '',
  speakingStyle: '',
  firstMessage: '',
  exampleDialogue: '',
  createdAt: 1,
} as Character;

const existingWorldbook = {
  id: 'wb-existing',
  name: '旧世界',
  description: '',
  globalLore: '',
  entries: [],
} as Worldbook;

function makeState(patch: Partial<WorkbenchState> = {}): WorkbenchState {
  return {
    apiConfig,
    mediaConfig,
    textRules: [],
    worldbooks: [existingWorldbook],
    session,
    characters: [existingCharacter],
    personas: [] as UserPersona[],
    ...patch,
  };
}

const ok = (raw: unknown): AgentAction => {
  const res = validateAction(raw);
  assert.equal(res.ok, true, `应当通过校验：${JSON.stringify(raw)}`);
  return (res as { ok: true; action: AgentAction }).action;
};

const bad = (raw: unknown, pattern?: RegExp) => {
  const res = validateAction(raw);
  assert.equal(res.ok, false, `应当被拒绝：${JSON.stringify(raw)}`);
  if (pattern && !res.ok) assert.match(res.reason, pattern);
};

// ───────────────────────────── 提示词预设 ─────────────────────────────

test('创作: create_prompt_preset 以当前预设为底座并补齐内置块', () => {
  const action = ok({
    type: 'create_prompt_preset',
    name: '冷硬侦探',
    blocks: [
      { name: '文风', content: '用冷硬的短句，少形容词，多动作与对白。' },
      { name: '视角', role: 'system', content: '第三人称限知，只写 {{char}} 能看到的东西。' },
      { name: '节奏', role: 'system', content: '每轮推进一个明确的事件，不要原地打转。', position: 'at_depth', depth: 1 },
    ],
  });
  assert.equal(action.type, 'create_prompt_preset');

  const result = applyActions(makeState(), [action], createMemoryUiPrefs());
  const blocks = result.state.apiConfig.promptPreset ?? [];
  const custom = blocks.filter((b) => b.kind === 'custom');
  assert.equal(custom.length, 3, '三个自定义块都写进去了');
  assert.equal(custom[0].name, '文风');
  assert.equal(custom[2].position, 'at_depth');
  assert.equal(custom[2].depth, 1);
  // 内置块由 normalizePromptBlocks 补齐，创作不会把核心能力挤掉
  assert.ok(blocks.some((b) => b.builtinKey === 'chat_history'), '内置对话历史块必须保留');
  assert.ok(result.changes.some((c) => c.path === 'promptPreset'));
});

test('创作: apply_prompt_template 使用内置模板并保留 @D 块', () => {
  const action = ok({ type: 'apply_prompt_template', template: 'trpg_dm' });
  const result = applyActions(makeState(), [action], createMemoryUiPrefs());
  const blocks = result.state.apiConfig.promptPreset ?? [];
  assert.ok(blocks.some((b) => b.position === 'at_depth' && b.depth === 1), '缺少 DM 裁定块');

  const lite = applyActions(
    makeState(),
    [ok({ type: 'apply_prompt_template', template: 'lite_fast' })],
    createMemoryUiPrefs()
  );
  const cast = (lite.state.apiConfig.promptPreset ?? []).find((b) => b.builtinKey === 'cast');
  assert.equal(cast?.enabled, false, '极简模板应关闭配角调度');
});

test('创作: 预设块超量与空正文被拦下', () => {
  const tooMany = {
    type: 'create_prompt_preset',
    blocks: Array.from({ length: CREATION_LIMITS.presetBlocks + 1 }, (_, i) => ({
      name: `块${i}`,
      content: '内容',
    })),
  };
  bad(tooMany, /最多/);
  bad({ type: 'create_prompt_preset', blocks: [{ name: '空', content: '   ' }] }, /正文不能为空/);
  bad({ type: 'apply_prompt_template', template: 'fancy' }, /template/);
});

// ───────────────────────────── 角色与面具 ─────────────────────────────

test('创作: create_character 生成完整角色卡并加入在场人物', () => {
  const action = ok({
    type: 'create_character',
    character: {
      name: '  沈砚  ',
      personality: '表面冷淡的验尸官，习惯用指尖敲桌面。',
      tagline: '验尸官 · 强迫症',
      firstMessage: '“{{user}}，别碰那具尸体。”',
    },
  });
  assert.equal(action.type, 'create_character');
  if (action.type !== 'create_character') return;
  assert.equal(action.character.name, '沈砚', '姓名去掉首尾空白');
  assert.equal(action.character.addToScene, true, '默认加入本场');

  const result = applyActions(makeState(), [action], createMemoryUiPrefs());
  assert.equal(result.created.characters.length, 1);
  const created = result.created.characters[0];
  assert.equal(created.name, '沈砚');
  assert.equal(created.avatar, '🎭', '未指定头像时给占位 emoji');
  assert.equal(created.origin, 'manual');
  assert.ok(result.state.session.castIds?.includes(created.id), '应加入在场人物');
  // 主角位置不动
  assert.equal(result.state.session.characterId, 'c-main');
});

test('创作: create_character 缺性格被拒、超长姓名截断', () => {
  bad({ type: 'create_character', character: { name: '只有名字' } }, /性格/);
  const clipped = ok({
    type: 'create_character',
    character: { name: '名'.repeat(30), personality: '设定' },
  });
  if (clipped.type !== 'create_character') return assert.fail('类型不符');
  assert.equal(clipped.character.name.length, CREATION_LIMITS.characterNameChars);
});

test('创作: create_persona 生成面具', () => {
  const action = ok({
    type: 'create_persona',
    persona: { name: '调查员', description: '1920 年代私家侦探，怕水。' },
  });
  const result = applyActions(makeState(), [action], createMemoryUiPrefs());
  assert.equal(result.created.personas.length, 1);
  assert.equal(result.created.personas[0].avatar, '🙂');
  assert.equal(result.created.personas[0].name, '调查员');
});

// ───────────────────────────── 世界书 ─────────────────────────────

test('创作: create_worldbook 建书并绑定当前存档', () => {
  const action = ok({
    type: 'create_worldbook',
    bindToSession: true,
    worldbook: {
      name: '雾港',
      description: '常年被雾笼罩的港口城市。',
      globalLore: '雾里有东西，入夜后不要开窗。',
      entries: [
        { title: '雾灯', keywords: ['雾灯', '灯塔'], content: '只在雾夜亮起的青色灯。' },
        { title: '渡口', keywords: ['渡口'], content: '摆渡人收的不是钱。' },
      ],
    },
  });
  const result = applyActions(makeState(), [action], createMemoryUiPrefs());
  assert.equal(result.created.worldbooks.length, 1);
  const wb = result.created.worldbooks[0];
  assert.equal(wb.name, '雾港');
  assert.equal(wb.entries.length, 2);
  assert.ok(wb.entries.every((e) => e.id.startsWith('wbe')));
  // 新建的世界书不能同时出现在「字段修改」切片里，否则会被当成已存在
  assert.equal(result.state.worldbooks.length, 1);
  assert.equal(result.state.session.worldbookId, wb.id, '应绑定到新书');
});

test('创作: create_worldbook_entry 与 create_text_rule 支持批量', () => {
  const entries = ok({
    type: 'create_worldbook_entry',
    worldbookId: 'wb-existing',
    entries: [
      { title: '甲', content: '第一条', keywords: ['a', 'b'] },
      { title: '乙', content: '第二条' },
    ],
  });
  const entryResult = applyActions(makeState(), [entries], createMemoryUiPrefs());
  assert.equal(entryResult.state.worldbooks[0].entries.length, 2);

  const rules = ok({
    type: 'create_text_rule',
    rules: [
      { name: '去星号', find: '\\*', replace: '', isRegex: true },
      { name: '纯文本', find: '【', replace: '', isRegex: false },
    ],
  });
  const ruleResult = applyActions(makeState(), [rules], createMemoryUiPrefs());
  assert.equal(ruleResult.state.textRules.length, 2);
  assert.equal(describeAction(rules).label, '新建 2 条正文规则');
});

test('创作: 引用了不存在的世界书时角色卡被丢弃', () => {
  const action = ok({
    type: 'create_character',
    character: { name: '某人', personality: '设定', worldbookId: 'wb-missing' },
  });
  const { kept, dropped } = filterActionsByExistingRefs([action], {
    personaIds: [],
    worldbookIds: ['wb-existing'],
  });
  assert.equal(kept.length, 0);
  assert.match(dropped[0].reason, /世界书不存在/);
});

// ───────────────────────────── 撤销 ─────────────────────────────

test('撤销: 快照覆盖设置类改动与新建对象引用', () => {
  const ui = createMemoryUiPrefs({ theme: 'dark', enterKeyMode: 'send' });
  const state = makeState();
  const snapshot = captureSnapshot(state, ui);

  const actions = [
    ok({ type: 'create_prompt_preset', blocks: [{ name: '风格', content: '短句。' }] }),
    ok({ type: 'apply_prompt_template', template: 'lite_fast' }),
  ];
  const applied = applyActions(state, actions, ui);
  assert.ok(applied.state.apiConfig.promptPreset?.length);

  const reverted = revertSnapshot(snapshot, ui);
  assert.equal(reverted.apiConfig.promptPreset, apiConfig.promptPreset, '预设应回到快照版本');
  assert.equal(reverted.characters, state.characters);
  assert.deepEqual(reverted.session.castIds, state.session.castIds);
});

test('撤销: snapshot 保留 worldbookId 缺失语义', () => {
  const ui = createMemoryUiPrefs();
  const noWb = { ...session };
  delete (noWb as Record<string, unknown>).worldbookId;
  const snapshot = captureSnapshot(makeState({ session: noWb }), ui);
  const reverted = revertSnapshot(snapshot, ui);
  assert.equal(
    Object.prototype.hasOwnProperty.call(reverted.session, 'worldbookId'),
    false,
    '原状态没有这个键，撤销后也不能凭空出现'
  );
});

// ───────────────────────────── 描述文案 ─────────────────────────────

test('创作: describeAction 覆盖全部新动作', () => {
  assert.equal(
    describeAction(ok({ type: 'create_character', character: { name: '甲', personality: '乙' } })).label,
    '新建角色卡'
  );
  assert.match(
    describeAction(ok({ type: 'create_worldbook', worldbook: { name: '雾港', entries: [] } })).detail,
    /雾港/
  );
  assert.equal(
    describeAction(ok({ type: 'create_persona', persona: { name: '调查员', description: '侦探' } })).label,
    '新建面具'
  );
});
