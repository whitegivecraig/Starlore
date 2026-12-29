/** Agent 工作台 · 离线兜底：自然语言 → 受控 Action（否决句一律不猜） */
import type { AgentPlan, ManualHit, PlanContext, SettingsTabId } from './types.ts';
import { validateAction } from './validation.ts';
import { describeAction } from './executor.ts';
import { normalizeFuzzyQuery } from '../fuzzyText.ts';

const THEME_DARK_RE = /深色|暗色|夜间|黑夜|暗黑|\bdark\b/i;
const THEME_LIGHT_RE = /浅色|亮色|日间|白天|明亮|\blight\b/i;
const ENTER_NEWLINE_RE = /回车.{0,6}换行|换行.{0,6}回车|enter.{0,6}换行/i;
const ENTER_SEND_RE = /回车.{0,6}发送|发送.{0,6}回车|enter.{0,6}发送/i;
const READ_ON_RE = /(开启|打开|启用|开一下).{0,8}朗读|朗读.{0,6}(开启|打开|启用)/;
const READ_OFF_RE = /(关闭|关掉|停用|别|不要).{0,8}朗读|朗读.{0,6}(关闭|关掉|停用)/;
const SUMMARY_ON_RE = /(开启|打开|启用|开一下).{0,8}(自动摘要|自动总结)|(自动摘要|自动总结).{0,6}(开启|打开|启用)/;
const SUMMARY_OFF_RE = /(关闭|关掉|停用).{0,8}(自动摘要|自动总结)|(自动摘要|自动总结).{0,6}(关闭|关掉|停用)/;
const RAG_ON_RE = /(开启|打开|启用|开一下).{0,8}(rag|历史记忆|记忆检索)|(rag|历史记忆|记忆检索).{0,6}(开启|打开|启用)/i;
const RAG_OFF_RE = /(关闭|关掉|停用).{0,8}(rag|历史记忆|记忆检索)|(rag|历史记忆|记忆检索).{0,6}(关闭|关掉|停用)/i;
const THINKING_OFF_RE = /(关闭|关掉|禁用|停用).{0,8}(思考|推理)|(思考|推理).{0,6}(关闭|关掉|禁用|停用)/;
const THINKING_ON_RE = /(开启|打开|启用).{0,8}(思考|推理)|(思考|推理).{0,6}(开启|打开|启用)/;
const AFFECTION_ON_RE = /(开启|打开|启用).{0,8}(好感度|情绪追踪)|(好感度|情绪追踪).{0,6}(开启|打开|启用)/;
const AFFECTION_OFF_RE = /(关闭|关掉|停用).{0,8}(好感度|情绪追踪)|(好感度|情绪追踪).{0,6}(关闭|关掉|停用)/;
const TRPG_COC_RE = /coc|克苏鲁/i;
const TRPG_DND_RE = /dnd|d20|龙与地下城/i;
const TRPG_CUSTOM_RE = /通用骰子|自由投骰/i;
const TRPG_OFF_RE = /(关闭|关掉|停用|取消).{0,8}(跑团|规则驱动|trpg)|纯叙事/i;
const SOLO_RE = /单人|独白|单线|\bsolo\b/i;
const MULTI_RE = /多人|同场|\bmulti\b/i;
const ANTI_REPEAT_STRONG_RE = /强.{0,4}(防复读|抗复读)|(防复读|抗复读).{0,4}强/;
const ANTI_REPEAT_MILD_RE = /(温和|轻度|开启|打开).{0,4}(防复读|抗复读)/;
const ANTI_REPEAT_OFF_RE = /(关闭|关掉|停用).{0,4}(防复读|抗复读)/;
const WORLD_LEDGER_ON_RE = /(开启|打开|启用).{0,6}世界账本/;
const WORLD_LEDGER_OFF_RE = /(关闭|关掉|停用).{0,6}世界账本/;
const RELAY_ON_RE = /(开启|打开|启用).{0,6}(分角接力|聚光灯)/;
const RELAY_OFF_RE = /(关闭|关掉|停用).{0,6}(分角接力|聚光灯)/;
const STRICT_PRESET_RE = /(切换|启用|开启|套用|换成).{0,6}(强遵守|沉浸剧场|防抢戏预设)/;
const MORE_IMAGINATIVE_RE = /更有(想象力|创意|发散)|脑洞.{0,4}(大|开)|创意.{0,4}(高|拉满)/;
const MORE_RIGOROUS_RE = /更(严谨|保守|稳定|收敛)|别那么(跳|发散)/;
/**
 * 创作类诉求：预设、角色卡、面具、世界书。
 * 离线引擎没有生成能力，必须明说“需要在线引擎”，否则用户会以为功能缺失。
 */
const CREATION_INTENT_RE = /(做|写|生成|配|搭|建|来|整|搞)(一)?(套|张|个|本|组).{0,8}(预设|模板|角色|人设|卡|面具|世界观|世界书|词条|规则)/;

const TAB_KEYWORDS: Array<{ tab: SettingsTabId; re: RegExp }> = [
  { tab: 'characters', re: /登场角色|角色卡|角色面板|建卡|立绘/ },
  { tab: 'worldbooks', re: /世界书|世界观|词条/ },
  { tab: 'personas', re: /面具|身份|persona/i },
  { tab: 'plot', re: /剧情玩法|大纲|阶段目标|跑团设置/ },
  { tab: 'memory', re: /剧情记忆|摘要|总结|rag|embedding/i },
  { tab: 'preset', re: /预设|编排|提示词预设|强遵守|预填|prefill/i },
  { tab: 'text', re: /正文|正则|清洗|字号|排版|皮肤|操作条|外观/ },
  { tab: 'api', re: /接口|模型|旁路|api\s*key|温度|上下文长度|中转|代理|余额|超时|防复读/i },
  { tab: 'media', re: /生图|语音|朗读|tts|画风|壁纸|背景/i },
  { tab: 'extensions', re: /扩展|插件|沙盒|ext_ctx/i },
  { tab: 'sync', re: /同步|备份|导入导出|回车|更新/ },
];

/**
 * 否定词出现在命中位置之前（可隔着几个字）。
 * 「不要深色」「别用暗色」「不要开启朗读」都是**取消**而非**设置**，
 * 早期实现只看关键词、不看否定，于是把「不要深色」执行成了「设为深色」。
 */
const NEGATION_PREFIX_RE = /(?:不要|别|不用|不必|取消|关掉|关闭|停用|去掉|移除|甭|勿|不|没)[^，。,.!！?？\s]{0,4}$/;
/** 否定词紧跟在命中位置之后：「把深色关掉」 */
const NEGATION_SUFFIX_RE = /^\s*(?:关掉|关闭|取消|去掉|移除|停用|不要了|别用了|不用了)/;
/**
 * 否定词 + 关闭类关键词 = 双重否定：「不要关闭朗读」意思是「别关」，不是「关掉」。
 *
 * 这类句子单看 `READ_OFF_RE` 会命中（它的候选里本来就有「不要」），匹配起点就在否定词上，
 * 前后都没有可检测的否定词，所以必须单独拦一道，离线一律不猜。
 */
const NEGATED_OFF_RE = /(?:不要|别|不用|不必|甭|勿)[^，。,.!！?？\s]{0,4}(?:关闭|关掉|停用|取消|去掉|移除)/;

/**
 * 命中位置前后是否带否定词。
 *
 * 离线模式没有读当前值的能力，猜错比不猜更糟（用户说「不要深色」却被切成深色），
 * 所以否定句一律不生成 Action，交给引导文案。
 */
function isNegated(text: string, re: RegExp): boolean {
  if (NEGATED_OFF_RE.test(text)) return true;
  const hit = re.exec(text);
  if (!hit) return false;
  const before = text.slice(Math.max(0, hit.index - 8), hit.index);
  if (NEGATION_PREFIX_RE.test(before)) return true;
  const afterStart = hit.index + hit[0].length;
  return NEGATION_SUFFIX_RE.test(text.slice(afterStart, afterStart + 6));
}

/** 关键词命中且未被否定 */
const wants = (text: string, re: RegExp): boolean => re.test(text) && !isNegated(text, re);

/**
 * 离线规则匹配器：未配置 API Key 时也能响应高频指令。
 * 只覆盖意图明确的说法；含糊的一律不猜，返回空计划并附上手册检索结果。
 */
export function planOffline(input: string, ctx: PlanContext = {}): AgentPlan {
  const text = input.trim();
  const plan: AgentPlan = { reply: '', actions: [], citations: [], rejected: [], engine: 'offline' };
  if (!text) {
    plan.reply = '想调什么设置？可以直接说，比如「把主题换成浅色」「开启自动朗读」。';
    return plan;
  }
  const normalized = normalizeFuzzyQuery(text);

  const push = (raw: unknown) => {
    const res = validateAction(raw);
    if (res.ok) plan.actions.push(res.action);
    else plan.rejected.push({ raw, code: res.code, reason: res.reason });
  };
  const said = (parts: string[]) => parts.join('、');

  if (wants(normalized, THEME_DARK_RE) && !THEME_LIGHT_RE.test(normalized)) {
    push({ type: 'update_ui_prefs', patch: { theme: 'dark' } });
  } else if (wants(normalized, THEME_LIGHT_RE) && !THEME_DARK_RE.test(normalized)) {
    push({ type: 'update_ui_prefs', patch: { theme: 'light' } });
  }

  if (wants(normalized, ENTER_NEWLINE_RE)) {
    push({ type: 'update_ui_prefs', patch: { enterKeyMode: 'newline' } });
  } else if (wants(normalized, ENTER_SEND_RE)) {
    push({ type: 'update_ui_prefs', patch: { enterKeyMode: 'send' } });
  }

  if (wants(normalized, READ_ON_RE)) {
    push({ type: 'update_media_config', patch: { 'voice.autoRead': true } });
  } else if (wants(normalized, READ_OFF_RE)) {
    push({ type: 'update_media_config', patch: { 'voice.autoRead': false } });
  }

  if (wants(normalized, SUMMARY_ON_RE)) {
    push({ type: 'update_api_config', patch: { autoSummary: true } });
  } else if (wants(normalized, SUMMARY_OFF_RE)) {
    push({ type: 'update_api_config', patch: { autoSummary: false } });
  }

  if (wants(normalized, RAG_ON_RE)) {
    push({ type: 'update_api_config', patch: { enableRag: true } });
  } else if (wants(normalized, RAG_OFF_RE)) {
    push({ type: 'update_api_config', patch: { enableRag: false } });
  }

  if (wants(normalized, THINKING_OFF_RE)) {
    push({ type: 'update_api_config', patch: { disableThinking: true } });
  } else if (wants(normalized, THINKING_ON_RE)) {
    push({ type: 'update_api_config', patch: { disableThinking: false } });
  }

  if (wants(normalized, AFFECTION_ON_RE)) {
    push({ type: 'update_session_settings', patch: { trackAffection: true } });
  } else if (wants(normalized, AFFECTION_OFF_RE)) {
    push({ type: 'update_session_settings', patch: { trackAffection: false } });
  }

  if (wants(normalized, TRPG_OFF_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'none' } });
  } else if (wants(normalized, TRPG_COC_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'coc7' } });
  } else if (wants(normalized, TRPG_DND_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'dnd5e' } });
  } else if (wants(normalized, TRPG_CUSTOM_RE)) {
    push({ type: 'update_session_settings', patch: { 'plot.trpgPreset': 'custom' } });
  }

  if (wants(normalized, SOLO_RE) && !MULTI_RE.test(normalized)) {
    push({ type: 'update_session_settings', patch: { sceneMode: 'solo' } });
  } else if (wants(normalized, MULTI_RE) && !SOLO_RE.test(normalized)) {
    push({ type: 'update_session_settings', patch: { sceneMode: 'multi' } });
  }

  if (wants(normalized, ANTI_REPEAT_STRONG_RE)) {
    push({ type: 'update_api_config', patch: { antiRepeat: 'strong' } });
  } else if (wants(normalized, ANTI_REPEAT_OFF_RE)) {
    push({ type: 'update_api_config', patch: { antiRepeat: 'off' } });
  } else if (wants(normalized, ANTI_REPEAT_MILD_RE)) {
    push({ type: 'update_api_config', patch: { antiRepeat: 'mild' } });
  }

  if (wants(normalized, WORLD_LEDGER_ON_RE)) {
    push({ type: 'update_api_config', patch: { autoWorldState: true } });
  } else if (wants(normalized, WORLD_LEDGER_OFF_RE)) {
    push({ type: 'update_api_config', patch: { autoWorldState: false } });
  }

  if (wants(normalized, RELAY_ON_RE)) {
    push({ type: 'update_session_settings', patch: { relayMode: true } });
  } else if (wants(normalized, RELAY_OFF_RE)) {
    push({ type: 'update_session_settings', patch: { relayMode: false } });
  }

  if (wants(normalized, STRICT_PRESET_RE)) {
    push({ type: 'apply_prompt_template', template: 'immersive_strict' });
  }

  // 相对调整与创作类需求都要模型生成内容，离线只做绝对意图
  if (MORE_IMAGINATIVE_RE.test(normalized) || MORE_RIGOROUS_RE.test(normalized)) {
    plan.reply = '「更发散 / 更严谨」这类相对调整需要读取当前参数，请配置接口后由在线引擎处理。';
  } else if (CREATION_INTENT_RE.test(normalized)) {
    plan.reply =
      '创作整套预设、角色卡或世界书需要模型生成内容，请先在「接口与模型」配好文本模型。' +
      '离线模式只能改设置、查手册。';
  }

  if (/故事图|剧情图|关系图/.test(normalized)) {
    push({ type: 'toggle_view', view: 'storyGraph' });
  } else if (/剧场|舞台/.test(normalized) && !STRICT_PRESET_RE.test(normalized)) {
    push({ type: 'toggle_view', view: 'theater' });
  } else if (plan.actions.length === 0) {
    const hitTab = TAB_KEYWORDS.find((k) => k.re.test(normalized));
    if (hitTab && /(打开|跳转|去|进入|看看|设置|配置|在哪|怎么调|想改|调整|管理)/.test(normalized)) {
      push({ type: 'open_settings_tab', tab: hitTab.tab });
    }
  }

  // 手册检索由调用方注入；它出错不该让整个离线兜底崩掉
  let manual: ManualHit[] = [];
  try {
    manual = ctx.searchManual?.(text) ?? [];
  } catch {
    manual = [];
  }
  plan.citations = manual.map((m) => m.id);

  if (plan.actions.length > 0) {
    const labels = plan.actions.map((a) => describeAction(a).label);
    const recognized = `离线模式已识别：${said(labels)}。确认无误后点应用。`;
    // 相对调整的提示不能被覆盖：否则用户以为「更有想象力」也被处理了
    plan.reply = plan.reply ? `${plan.reply}\n${recognized}` : recognized;
  } else if (!plan.reply) {
    plan.reply = manual.length
      ? `没识别出要改的设置，先给你查了手册：${manual.map((m) => m.title).join('、')}。`
      : '没识别出要改的设置。可以说「主题换成浅色」「开启自动朗读」「切到 CoC 跑团」这类明确的指令。';
  }
  return plan;
}
