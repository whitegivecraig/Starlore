import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EmptyReplyError,
  formatEmptyReplyError,
  isEmptyReplyError,
  runStreamWithEmptyRetry,
} from '../src/utils/emptyReplyGuard.ts';
import { extractVariableUpdates } from '../src/utils/macroEngine.ts';
import { computeVarDiff, findPrevVariablesBefore, guardVariableUpdates } from '../src/utils/varDiff.ts';
import { applyVarSyncOps, parseVarSyncOps } from '../src/utils/varSidecarSync.ts';
import { buildExtContextSection } from '../src/utils/promptStages.ts';
import {
  BUILTIN_PRESET_TEMPLATES,
  QUICK_REINFORCE_BLOCKS,
  buildPresetFromTemplate,
  createQuickReinforceBlock,
} from '../src/utils/promptPreset.ts';
import { parseExtensionInput } from '../src/utils/extensionRegistry.ts';
import { isSameNpcName, parseNpcMarkers } from '../src/utils/npcCast.ts';
import { registerStoryCharactersInState } from '../src/store/domains/characterActions.ts';
import { updateSessionVariablesInState } from '../src/store/domains/sessionActions.ts';
import { applyApiParamRule, parseApiParamCompatError } from '../src/utils/apiParamCompat.ts';
import { getProtocolAdapter } from '../src/utils/llmProtocols.ts';
import { planOffline, validateAction } from '../src/utils/agentWorkbench.ts';
import type { ApiConfig, Character, ChatMessage, ChatSession } from '../src/types/index.ts';
import type { PersistedState } from '../src/store/useAppStore.ts';

test('emptyReplyGuard: 彻底空包自动重试 1 次，第二次成功则返回正文', async () => {
  let calls = 0;
  const text = await runStreamWithEmptyRetry(
    async () => {
      calls += 1;
      return calls === 1 ? { text: '   ', reasoningChars: 0 } : { text: '正常回复', reasoningChars: 0 };
    },
    { retryDelayMs: 0 }
  );
  assert.equal(calls, 2);
  assert.equal(text, '正常回复');
});

test('emptyReplyGuard: 连续空包抛出 empty_body 并给出中文提示', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      runStreamWithEmptyRetry(
        async () => {
          calls += 1;
          return { text: '', reasoningChars: 0 };
        },
        { maxRetries: 1, retryDelayMs: 0 }
      ),
    (err: unknown) => {
      assert.ok(isEmptyReplyError(err));
      assert.equal((err as EmptyReplyError).kind, 'empty_body');
      assert.equal((err as EmptyReplyError).attempts, 2);
      const formatted = formatEmptyReplyError(err as EmptyReplyError);
      assert.match(formatted.title, /空内容/);
      return true;
    }
  );
  assert.equal(calls, 2);
});

test('emptyReplyGuard: 仅输出思考过程时直接抛出 reasoning_only，不盲目重试', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      runStreamWithEmptyRetry(
        async () => {
          calls += 1;
          return { text: '', reasoningChars: 880 };
        },
        { maxRetries: 1, retryDelayMs: 0 }
      ),
    (err: unknown) => {
      assert.ok(isEmptyReplyError(err));
      assert.equal((err as EmptyReplyError).kind, 'reasoning_only');
      const formatted = formatEmptyReplyError(err as EmptyReplyError);
      assert.match(formatted.hint, /880/);
      return true;
    }
  );
  assert.equal(calls, 1);
});

test('varDiff & guardVariableUpdates: 单轮好感防爆夹紧 ±12 且计算清晰微回执', () => {
  const base = { 艾琳_好感: 30, 金币: 100 };
  const parsed = extractVariableUpdates(
    "<UpdateVariable>\n_.add('艾琳_好感', 9999)\n_.add('金币', -25)\n_.set('艾琳_心情', '微怒')\n</UpdateVariable>\n正文。",
    base
  );
  assert.equal(parsed.variables['艾琳_好感'], 42);
  assert.equal(parsed.variables['金币'], 75);
  assert.equal(parsed.variables['艾琳_心情'], '微怒');

  const diffs = computeVarDiff(base, parsed.variables);
  assert.deepEqual(
    diffs.map((d) => d.text),
    ['艾琳·好感 +12', '金币 -25', '艾琳·心情 → 微怒']
  );
});

test('guardVariableUpdates: 过滤原型污染与 NaN/Infinity 并限制极端数值', () => {
  const res = guardVariableUpdates(
    { 金币: 10 },
    { 金币: Number.NaN, 积分: 9e15, 艾琳_好感: -50 }
  );
  assert.equal(res.variables['金币'], 10);
  assert.equal(res.variables['积分'], 1_000_000_000);
  assert.equal(res.variables['艾琳_好感'], 0);
  assert.ok(res.clampedKeys.includes('积分'));
});

test('computeVarDiff: 忽略 ext_ctx:* 与 __global__:* 内部键', () => {
  const diffs = computeVarDiff(
    { 艾琳_好感: 50 },
    { 艾琳_好感: 52, 'ext_ctx:行囊': '火折子x2', '__global__:flag': 1 }
  );
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].text, '艾琳·好感 +2');

  const msgs = [
    { id: '1', role: 'assistant', content: 'a', timestamp: 1, variables: { 艾琳_好感: 50 } },
    { id: '2', role: 'user', content: 'b', timestamp: 2 },
    { id: '3', role: 'assistant', content: 'c', timestamp: 3, variables: { 艾琳_好感: 52 } },
  ] as ChatMessage[];
  assert.deepEqual(findPrevVariablesBefore(msgs, 2), { 艾琳_好感: 50 });
});

test('varSidecarSync: 解析补算 JSON 并应用单轮护栏', () => {
  const ops = parseVarSyncOps(
    '```json\n{"updates":[{"op":"add","key":"艾琳_好感","value":80},{"op":"set","key":"艾琳_心情","value":"警惕"},{"op":"set","key":"ext_ctx:hack","value":"x"}]}\n```'
  );
  assert.equal(ops.length, 2);
  const res = applyVarSyncOps({ 艾琳_好感: 40 }, ops);
  assert.equal(res.changed, true);
  assert.equal(res.nextVariables['艾琳_好感'], 52);
  assert.equal(res.nextVariables['艾琳_心情'], '警惕');
});

test('buildExtContextSection: 收敛 ext_ctx:* 摘要并严守长度预算', () => {
  assert.equal(buildExtContextSection({ 艾琳_好感: 50 }), '');
  const section = buildExtContextSection({
    'ext_ctx:行囊': '火折子x2、银两 35 两',
    'ext_ctx:状态': '轻伤，体力 60%',
    普通变量: 123,
  });
  assert.match(section, /扩展面板同步状态/);
  assert.match(section, /行囊：火折子x2、银两 35 两/);
  assert.doesNotMatch(section, /普通变量/);
});

test('promptPreset: 新增 immersive_strict 模板与可追加强化块', () => {
  assert.ok(BUILTIN_PRESET_TEMPLATES.some((t) => t.id === 'immersive_strict'));
  const blocks = buildPresetFromTemplate('immersive_strict');
  assert.ok(blocks.some((b) => b.kind === 'custom' && b.position === 'at_depth' && b.depth === 1));
  assert.ok(blocks.some((b) => b.kind === 'custom' && (b.content ?? '').includes('Anti-Godmodding')));
  assert.equal(QUICK_REINFORCE_BLOCKS.length, 4);
  const quick = createQuickReinforceBlock('strict_compliance');
  assert.equal(quick.position, 'at_depth');
  assert.equal(quick.depth, 1);
  const prefill = createQuickReinforceBlock('assistant_prefill');
  assert.equal(prefill.role, 'assistant');
  assert.equal(prefill.depth, 0);
});

test('extensionRegistry: HTML 单文件导入自动识别 world:read 与 cast:read', () => {
  const ext = parseExtensionInput(
    '<title>状态面板</title><script>window.Starlore.getWorldState(); window.Starlore.getCast();</script>'
  );
  assert.ok(ext.permissions.includes('world:read' as never));
  assert.ok(ext.permissions.includes('cast:read' as never));
});

test('npcCast: 防影分身去重覆盖空白/引号/大小写/称谓变体，且不误合并无关重字名', () => {
  assert.equal(isSameNpcName('艾琳', '「艾 琳」'), true);
  assert.equal(isSameNpcName('Alice', 'alice'), true);
  assert.equal(isSameNpcName('艾琳', '老板娘艾琳'), true);
  assert.equal(isSameNpcName('沈默', '沈默队长'), true);
  assert.equal(isSameNpcName('张三', '张三丰'), false);
  assert.equal(isSameNpcName('林一', '林二'), false);

  const parsed = parseNpcMarkers(
    '【新登场：艾琳|酒保|温柔|温和】\n【新登场：「老板娘艾琳」|酒保|温柔|温和】\n【新登场：张长老|长老|严厉|冷峻】'
  );
  assert.deepEqual(
    parsed.map((n) => n.name),
    ['艾琳', '张长老']
  );

  const prev = {
    characters: [{ id: 'c1', name: '艾琳' } as Character],
    personas: [{ id: 'p1', name: '旅人' }],
    sessions: [{ id: 's1', title: '测试', characterId: 'c1', personaId: 'p1', messages: [], castIds: [] } as unknown as ChatSession],
  } as unknown as PersistedState;
  const reg = registerStoryCharactersInState(prev, 's1', [
    { name: '艾琳小姐', tagline: '酒保', personality: '', speakingStyle: '' },
    { name: '「旅人」', tagline: '玩家', personality: '', speakingStyle: '' },
    { name: '陈老板', tagline: '掌柜', personality: '', speakingStyle: '' },
  ]);
  assert.deepEqual(
    reg.result.map((c) => c.name),
    ['陈老板']
  );
});

test('sessionActions: updateSessionVariablesInState 支持就地微调与传 null 删除键', () => {
  const prev = {
    sessions: [{ id: 's1', variables: { 金币: 100, 境界: '筑基' }, updatedAt: 1 } as unknown as ChatSession],
  } as unknown as PersistedState;
  const edited = updateSessionVariablesInState(prev, 's1', { 金币: 250, 境界: null });
  assert.deepEqual(edited.sessions[0].variables, { 金币: 250 });
  const cleared = updateSessionVariablesInState(edited, 's1', { 金币: null });
  assert.equal(cleared.sessions[0].variables, undefined);
});

test('apiParamCompat & llmProtocols: 末尾 assistant 预填在 DeepSeek Beta 加 prefix，在严格接口自动降级', () => {
  const dsPayload = getProtocolAdapter('openai').buildRequest(
    { baseUrl: 'https://api.deepseek.com/beta', apiKey: 'k', model: 'deepseek-chat' } as ApiConfig,
    [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '*灯光微暗，*' },
    ],
    true
  );
  const dsMsgs = dsPayload.body.messages as Array<{ role: string; content: string; prefix?: boolean }>;
  assert.equal(dsMsgs[1].prefix, true);

  const rule = parseApiParamCompatError(400, 'This model does not support assistant message prefill');
  assert.deepEqual(rule, { kind: 'no_assistant_prefill' });

  const anthropicBody: Record<string, unknown> = {
    messages: [
      { role: 'user', content: '推开门' },
      { role: 'assistant', content: '*门轴发出低响，*' },
    ],
  };
  assert.equal(applyApiParamRule('anthropic', anthropicBody, rule!), true);
  assert.equal((anthropicBody.messages as Array<{ role: string }>).length, 1);
  assert.match((anthropicBody.messages as Array<{ content: string }>)[0].content, /门轴发出低响/);

  const geminiBody: Record<string, unknown> = {
    contents: [
      { role: 'user', parts: [{ text: '推开门' }] },
      { role: 'model', parts: [{ text: '*门轴发出低响，*' }] },
    ],
  };
  assert.equal(applyApiParamRule('gemini', geminiBody, rule!), true);
  assert.equal((geminiBody.contents as Array<{ role: string }>).length, 1);
  assert.match((geminiBody.contents as Array<{ parts: Array<{ text: string }> }>)[0].parts[0].text, /门轴发出低响/);
});

test('macroEngine: 被 max_tokens 截断的未闭合 <UpdateVariable> 自动抢救完整行并剥离残留尾巴', () => {
  const truncatedWithOp = extractVariableUpdates(
    "她压低声音。\n\n<UpdateVariable>\n_.add('艾琳_好感', 2)\n_.set('艾琳_心情', '微",
    { 艾琳_好感: 50 }
  );
  assert.equal(truncatedWithOp.cleanedText, '她压低声音。');
  assert.equal(truncatedWithOp.changed, true);
  assert.equal(truncatedWithOp.variables['艾琳_好感'], 52);
  assert.equal(truncatedWithOp.variables['艾琳_心情'], undefined);

  const truncatedEmpty = extractVariableUpdates("巷子归于寂静。\n\n<UpdateVariable>", { 艾琳_好感: 50 });
  assert.equal(truncatedEmpty.cleanedText, '巷子归于寂静。');
  assert.equal(truncatedEmpty.changed, false);
});

test('agentWorkbench: 支持新近功能白名单字段、immersive_strict 模板及离线快捷指令', () => {
  const apiRes = validateAction({
    type: 'update_api_config',
    patch: {
      replyLengthChars: 600,
      antiRepeat: 'strong',
      firstTokenTimeoutSec: 180,
      idleTimeoutSec: 60,
      autoWorldState: true,
      autoFactGuard: true,
    },
  });
  assert.equal(apiRes.ok, true);

  const sessionRes = validateAction({
    type: 'update_session_settings',
    patch: { relayMode: true },
  });
  assert.equal(sessionRes.ok, true);

  const tplRes = validateAction({
    type: 'apply_prompt_template',
    template: 'immersive_strict',
  });
  assert.equal(tplRes.ok, true);

  assert.deepEqual(planOffline('开启强防复读').actions, [
    { type: 'update_api_config', patch: { antiRepeat: 'strong' } },
  ]);
  assert.deepEqual(planOffline('开启世界账本').actions, [
    { type: 'update_api_config', patch: { autoWorldState: true } },
  ]);
  assert.deepEqual(planOffline('开启分角接力').actions, [
    { type: 'update_session_settings', patch: { relayMode: true } },
  ]);
  assert.deepEqual(planOffline('切换强遵守沉浸剧场').actions, [
    { type: 'apply_prompt_template', template: 'immersive_strict' },
  ]);
});
