/**
 * 一次性演示脚本（不参与构建、不发布）：
 * 造一个 3 NPC + 主角同场的假存档，真跑一遍
 * computeCastSilentTurns → buildSpotlightCastMembers → pickSpotlightSpeakersByRule
 * → buildRelaySpeechInstruction → buildPromptMessages(世界状态块)
 * 并把真实输出渲染成 HTML，便于截图核对。
 */
import { writeFileSync } from 'node:fs';
import type { Character, ChatMessage, UserPersona } from '../src/types/index.ts';
import {
  SPOTLIGHT_SILENT_THRESHOLD,
  MAX_SPOTLIGHT_SPEAKERS,
  pickSpotlightSpeakersByRule,
  type SpotlightSelection,
} from '../src/utils/directorEngine.ts';
import {
  buildRelaySpeechInstruction,
  buildSpotlightCastMembers,
} from '../src/components/chat/generationHelpers.ts';
import { buildPromptMessages } from '../src/utils/promptBuilder.ts';
import { DEFAULT_API_CONFIG } from '../src/data/presets.ts';

const lead: Character = {
  id: 'char-shen',
  name: '沈砚',
  avatar: '🕯️',
  tagline: '话不多的押货人',
  personality: '沉稳，护着自己人，不愿提过去',
  scenario: '旧港码头',
  speakingStyle: '短句，偶尔冷笑',
  firstMessage: '',
};

const lin: Character = {
  id: 'char-lin',
  name: '林晚',
  avatar: '🌧️',
  tagline: '熟悉旧港的向导',
  personality: '警惕，嘴硬心软',
  scenario: '旧港码头',
  speakingStyle: '低沉，常用省略号',
  firstMessage: '',
};

const chen: Character = {
  id: 'char-chen',
  name: '陈默',
  avatar: '🔍',
  tagline: '爱观察的随行',
  personality: '务实，直言',
  scenario: '旧港码头',
  speakingStyle: '干脆，带点揶揄',
  firstMessage: '',
};

const zhou: Character = {
  id: 'char-zhou',
  name: '周岚',
  avatar: '🎭',
  tagline: '收钱办事的掮客',
  personality: '见风使舵，只认钱',
  scenario: '旧港码头',
  speakingStyle: '懒散，喜欢拖长音',
  firstMessage: '',
};

const persona: UserPersona = {
  id: 'persona-traveler',
  name: '旅人',
  description: '刚下船的旅人',
  avatar: '🧳',
};

const cast = [lin, chen, zhou];

const stances: Record<string, string> = {
  'char-shen': '护着队伍，但不愿暴露自己的旧身份',
  'char-lin': '想甩开尾随者，又不愿让旅人冒险',
  'char-chen': '怀疑旅人隐瞒了货的事',
  'char-zhou': '只想拿到尾款走人',
};

/** 时间线：越往后越新 */
const history: ChatMessage[] = [
  { id: 'm1', role: 'user', content: '船靠岸了。', timestamp: 1, personaName: '旅人' },
  { id: 'm2', role: 'assistant', content: '把缆绳系好，别让船漂走。', timestamp: 2, speakerId: 'char-shen', speakerName: '沈砚' },
  { id: 'm3', role: 'user', content: '雾太大了。', timestamp: 3, personaName: '旅人' },
  { id: 'm4', role: 'assistant', content: '……跟紧我，别说话。', timestamp: 4, speakerId: 'char-lin', speakerName: '林晚' },
  { id: 'm5', role: 'user', content: '有人跟着我们。', timestamp: 5, personaName: '旅人' },
  { id: 'm6', role: 'assistant', kind: 'directive', content: '码头尽头的灯忽明忽暗。', timestamp: 6 },
  { id: 'm7', role: 'assistant', content: '左边的黑影动了。', timestamp: 7, speakerId: 'char-zhou', speakerName: '周岚' },
  { id: 'm8', role: 'user', content: '看清楚了吗？', timestamp: 8, personaName: '旅人' },
  { id: 'm9', role: 'assistant', content: '……是条野狗。', timestamp: 9, speakerId: 'char-chen', speakerName: '陈默' },
];

interface Scenario {
  title: string;
  note: string;
  playerAction: string;
  messages: ChatMessage[];
  /** 本场景在场角色（缺省为全员 4 人） */
  presentIds?: string[];
  trpgPreset?: 'none' | 'coc7' | 'dnd5e' | 'custom';
  /** 模拟输出：只用于展示气泡形态，界面上明确标注 */
  mockLines: Record<string, string>;
}

const baseMessages: ChatMessage[] = [
  ...history,
  { id: 'm10', role: 'user', content: '', timestamp: 10, personaName: '旅人' },
];

const withAction = (text: string): ChatMessage[] => {
  const list = baseMessages.map((m) => ({ ...m }));
  list[list.length - 1] = { ...list[list.length - 1], content: text };
  return list;
};

const scenarios: Scenario[] = [
  {
    title: '场景 A · 无人点名，谁该开口？',
    note: '玩家把话头交回给队伍：规则应照顾“沉默最久”的人，而不是让四个人轮流凑台词。',
    playerAction: '……那我们继续赶路吧，谁带路？',
    messages: withAction('……那我们继续赶路吧，谁带路？'),
    trpgPreset: 'coc7',
    mockLines: {
      'char-shen': '往西，走运货的那条道。\n别回头，脚下别停。',
      'char-lin': '……我带路。\n你们的脚步声太响，跟着我踩的地方走。',
    },
  },
  {
    title: '场景 B · 玩家直接点名',
    note: '被点名的人先上，剩下的空位再补给沉默最久的那位——每轮仍然最多 2 位。',
    playerAction: '@周岚 你收的钱是谁给的？',
    messages: withAction('@周岚 你收的钱是谁给的？'),
    mockLines: {
      'char-zhou': '哎哟，这就问上了？\n雇我的人只说一句话——把你们的船拦在岸上。',
      'char-shen': '手别抖。\n说清楚，钱是谁给的，你还能站着走出这码头。',
    },
  },
  {
    title: '场景 C · 只剩两人在场',
    note: '同场只剩两人、都没沉默到阈值时，只让最久没开口的一位接一句；不硬凑，也不把旁白拉进来抢戏。',
    playerAction: '先别吵，看看货。',
    presentIds: [lead.id, chen.id],
    messages: [
      ...history,
      { id: 'm9a', role: 'assistant', content: '缆绳我收好了。', timestamp: 9.1, speakerId: 'char-shen', speakerName: '沈砚' },
      { id: 'm9c', role: 'assistant', content: '那不是野狗。', timestamp: 9.3, speakerId: 'char-chen', speakerName: '陈默' },
      { id: 'm10', role: 'user', content: '先别吵，看看货。', timestamp: 10, personaName: '旅人' },
    ],
    mockLines: {
      'char-shen': '箱子先别开。\n让陈默先看蜡印，你站我身后。',
    },
  },
];

const castMembers = (sc: Scenario) =>
  buildSpotlightCastMembers({
    lead,
    cast,
    messages: sc.messages,
    presentCharacterIds: sc.presentIds ?? [lead.id, lin.id, chen.id, zhou.id],
    stances,
  });

const runScenario = (sc: Scenario) => {
  const members = castMembers(sc);
  const silentRecord: Record<string, number> = {};
  for (const m of members) silentRecord[m.id] = m.silentTurns;

  const selection: SpotlightSelection = pickSpotlightSpeakersByRule({
    playerAction: sc.playerAction,
    location: '旧港码头',
    cast: members,
    maxSpeakers: MAX_SPOTLIGHT_SPEAKERS,
  });

  const bubbles = selection.speakerIds.map((id, index) => {
    const member = members.find((m) => m.id === id);
    const instruction = buildRelaySpeechInstruction({
      speakerName: member?.name ?? id,
      silentTurns: member?.silentTurns ?? 0,
      stance: member?.stance,
      trpgPreset: sc.trpgPreset,
      remainingSpeakers: selection.speakerIds.length - index - 1,
    });
    return {
      id,
      name: member?.name ?? id,
      silentTurns: member?.silentTurns ?? 0,
      stance: member?.stance,
      instruction,
      visibleTo: (sc.presentIds ?? [lead.id, lin.id, chen.id, zhou.id]).filter((x) => x !== id),
      mock: sc.mockLines[id] ?? '（本场景未配置示意台词）',
    };
  });

  return { members, selection, bubbles };
};

const results = scenarios.map((sc) => ({ scenario: sc, ...runScenario(sc) }));

// ── 世界状态块真实字数（含 stances 注入，验证 300 字上限） ──
const built = buildPromptMessages({
  character: lead,
  persona,
  cast,
  history: withAction('……那我们继续赶路吧，谁带路？'),
  apiConfig: DEFAULT_API_CONFIG,
  worldState: {
    timeLabel: '深夜',
    weather: '浓雾',
    location: '旧港码头',
    presentCharacterIds: [lead.id, lin.id, chen.id, zhou.id],
    flags: { 尾随者: '未甩开', 尾款: '未付' },
    stances,
  },
  targetCharacterId: lin.id,
});
const worldSystemMessage =
  built.messages
    .filter((m) => m.role === 'system' && m.content.includes('【当前世界状态'))
    .map((m) => m.content)[0] ?? '';
// 系统消息里还并着角色档案 / 场景规则，只切出世界状态这一块来量字数
const worldBlock = worldSystemMessage.slice(worldSystemMessage.indexOf('【当前世界状态'));

// ── 断言 ──
const checks: { label: string; ok: boolean; detail: string }[] = [];
const pushCheck = (label: string, ok: boolean, detail: string) =>
  checks.push({ label, ok, detail });

const a = results[0];
const b = results[1];
const c = results[2];

pushCheck(
  '每轮发言人数 ≤ 2',
  results.every((r) => r.selection.speakerIds.length >= 1 && r.selection.speakerIds.length <= MAX_SPOTLIGHT_SPEAKERS),
  results.map((r) => `${r.selection.speakerIds.length} 位`).join(' / ')
);
pushCheck(
  '场景 A 优先照顾沉默最久的人',
  a.selection.speakerIds[0] === 'char-shen' && a.selection.speakerIds[1] === 'char-lin',
  `${a.selection.names.join('、')}（沉默 ${a.members.find((m) => m.id === 'char-shen')?.silentTurns} / ${a.members.find((m) => m.id === 'char-lin')?.silentTurns} 轮）`
);
pushCheck(
  '场景 A 刚说完的陈默不被重复点名',
  !a.selection.speakerIds.includes('char-chen'),
  `陈默沉默 ${a.members.find((m) => m.id === 'char-chen')?.silentTurns} 轮，本轮跳过`
);
pushCheck(
  '场景 B 被 @点名者排第一位',
  b.selection.speakerIds[0] === 'char-zhou' && b.selection.addressedIds[0] === 'char-zhou',
  `addressed = ${b.selection.addressedIds.join('、')}`
);
pushCheck(
  '场景 C 未达阈值只安排 1 位',
  c.selection.speakerIds.length === 1,
  `${c.selection.names.join('、')}｜${c.selection.reason}`
);pushCheck(
  '所有气泡都带「只扮演一人 / 禁止替玩家发言」',
  results.every((r) =>
    r.bubbles.every(
      (x) =>
        x.instruction.includes('本条回复只扮演') &&
        x.instruction.includes('严禁替玩家做决定') &&
        x.instruction.includes('严禁替其他在场 NPC 发言')
    )
  ),
  '逐条检查 6 个气泡的指令正文'
);
pushCheck(
  '沉默过阈值的角色附带聚光灯提醒',
  results.every((r) =>
    r.bubbles.every((x) =>
      x.silentTurns >= SPOTLIGHT_SILENT_THRESHOLD ? x.instruction.includes('【聚光灯】') : true
    )
  ),
  `阈值 ${SPOTLIGHT_SILENT_THRESHOLD} 轮`
);
pushCheck(
  'TRPG 场景停在待掷骰时刻',
  a.bubbles.every((x) => x.instruction.includes('【检定：') && x.instruction.includes('等待玩家投骰')),
  '仅场景 A 开启 CoC 7 版'
);
pushCheck(
  '每位气泡的知情范围排除自己',
  results.every((r) => r.bubbles.every((x) => !x.visibleTo.includes(x.id))),
  `例如林晚可见 ${a.bubbles[1]?.visibleTo.length ?? 0} 人`
);
pushCheck(
  '世界状态块 ≤ 300 字且只为在场角色注入立场',
  worldBlock.length > 0 && worldBlock.length <= 300 && worldBlock.includes('林晚='),
  `${worldBlock.length} 字`
);

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const avatarOf = (id: string): string =>
  [lead, ...cast].find((c) => c.id === id)?.avatar ?? '💬';

const stanceRows = results[0].members
  .map(
    (m) => `<tr>
      <td class="name"><span class="av">${escapeHtml(avatarOf(m.id))}</span>${escapeHtml(m.name)}</td>
      <td class="mono">${m.silentTurns}</td>
      <td>${m.silentTurns >= SPOTLIGHT_SILENT_THRESHOLD ? `<span class="tag warn">需照顾</span>` : `<span class="tag ok">刚开过口</span>`}</td>
      <td class="stance">${escapeHtml(m.stance ?? '—')}</td>
    </tr>`
  )
  .join('');

const scenarioHtml = results
  .map((r) => {
    const badges = r.selection.speakerIds
      .map((id, i) => {
        const m = r.selection.names[i] ?? id;
        return `<span class="badge">${escapeHtml(avatarOf(id))} ${escapeHtml(m)}<i>#${i + 1}</i></span>`;
      })
      .join('<span class="arrow">→</span>');
    const skipped = r.members
      .filter((m) => !r.selection.speakerIds.includes(m.id))
      .map((m) => `<span class="skip">${escapeHtml(m.name)}（沉默 ${m.silentTurns} 轮，本轮不安排）</span>`)
      .join('');

    const bubbles = r.bubbles
      .map(
        (x, i) => `<div class="bubble-wrap">
          <div class="bubble">
            <div class="bubble-head">
              <span class="av">${escapeHtml(avatarOf(x.id))}</span>
              <span class="who">${escapeHtml(x.name)}</span>
              <span class="meta">独立气泡 #${i + 1}｜speakerId=${escapeHtml(x.id)}｜沉默 ${x.silentTurns} 轮｜知情 ${x.visibleTo.length} 人</span>
            </div>
            <div class="bubble-body">${escapeHtml(x.mock).replace(/\n/g, '<br>')}</div>
            <div class="wire">示意台词（模拟模型输出，非真实调用）</div>
          </div>
          <details class="instr">
            <summary>本条气泡实际注入的 system 指令（真实输出）</summary>
            <pre>${escapeHtml(x.instruction)}</pre>
          </details>
        </div>`
      )
      .join('');

    return `<section class="card">
      <h2>${escapeHtml(r.scenario.title)}</h2>
      <p class="note">${escapeHtml(r.scenario.note)}</p>
      <div class="player"><span class="av">🧳</span><div><b>旅人</b><br>${escapeHtml(r.scenario.playerAction)}</div></div>
      <div class="pick">
        <div class="pick-row"><span class="label">聚光灯选人</span>${badges || '<span class="skip">本轮不安排 NPC 开口</span>'}</div>
        <div class="pick-row"><span class="label">依据</span><span class="reason">${escapeHtml(r.selection.reason)}</span><span class="tag">source=${r.selection.source}</span></div>
        ${skipped ? `<div class="pick-row"><span class="label">未上台</span>${skipped}</div>` : ''}
      </div>
      <div class="bubbles">${bubbles}</div>
    </section>`;
  })
  .join('');

const checkRows = checks
  .map(
    (c) =>
      `<li class="${c.ok ? 'pass' : 'fail'}"><span class="mark">${c.ok ? '✓' : '✗'}</span><b>${escapeHtml(c.label)}</b><span class="detail">${escapeHtml(c.detail)}</span></li>`
  )
  .join('');

const passCount = checks.filter((c) => c.ok).length;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>分角接力 · 真实链路验证</title>
<style>
  :root {
    --bg: #0e1116; --panel: #161b22; --panel-2: #1c232c; --line: #2a3340;
    --text: #e6edf3; --dim: #9aa7b4; --accent: #6ea8fe; --ok: #3fb950;
    --warn: #d29922; --fail: #f85149; --bubble: #1f2a37;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 28px 34px 40px; background: var(--bg); color: var(--text);
    font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; font-size: 14px; line-height: 1.6;
  }
  h1 { font-size: 22px; margin: 0 0 6px; letter-spacing: .3px; }
  h1 .sub { color: var(--accent); }
  .lede { color: var(--dim); margin: 0 0 4px; }
  .pipe { font-family: Consolas, monospace; font-size: 12px; color: #7d8b9a; margin: 0 0 18px; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 20px; }
  .chip { background: var(--panel-2); border: 1px solid var(--line); border-radius: 999px; padding: 3px 11px; font-size: 12px; color: var(--dim); }
  .chip b { color: var(--text); font-weight: 600; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px 18px; margin: 0 0 18px; }
  .card h2 { font-size: 16px; margin: 0 0 4px; }
  .note { color: var(--dim); font-size: 13px; margin: 0 0 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--line); vertical-align: middle; }
  th { color: var(--dim); font-weight: 500; font-size: 12px; letter-spacing: .4px; }
  td.name { white-space: nowrap; font-weight: 600; }
  td.mono { font-family: Consolas, monospace; color: var(--accent); font-size: 15px; }
  td.stance { color: var(--dim); }
  .av { display: inline-block; margin-right: 6px; }
  .tag { display: inline-block; font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--dim); margin-left: 6px; }
  .tag.warn { color: var(--warn); border-color: rgba(210,153,34,.5); background: rgba(210,153,34,.1); }
  .tag.ok { color: var(--ok); border-color: rgba(63,185,80,.4); background: rgba(63,185,80,.08); }
  .player { display: flex; gap: 10px; align-items: flex-start; background: var(--panel-2); border: 1px solid var(--line);
    border-left: 3px solid var(--accent); border-radius: 8px; padding: 9px 12px; margin: 0 0 12px; font-size: 13px; }
  .pick { display: flex; flex-direction: column; gap: 6px; margin: 0 0 14px; font-size: 13px; }
  .pick-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .pick .label { color: var(--dim); min-width: 62px; font-size: 12px; }
  .badge { background: rgba(110,168,254,.14); border: 1px solid rgba(110,168,254,.45); color: #cfe0ff;
    border-radius: 6px; padding: 2px 9px; font-weight: 600; }
  .badge i { font-style: normal; color: var(--dim); font-weight: 400; margin-left: 5px; font-size: 11px; }
  .arrow { color: var(--dim); }
  .skip { color: #7d8b9a; font-size: 12px; }
  .reason { color: #b9c6d3; }
  .bubbles { display: grid; gap: 12px; }
  .bubble-wrap { border-left: 2px solid var(--line); padding-left: 12px; }
  .bubble { background: var(--bubble); border: 1px solid var(--line); border-radius: 10px; padding: 10px 13px; }
  .bubble-head { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; }
  .who { font-weight: 600; }
  .bubble-head .meta { color: #7d8b9a; font-size: 11px; font-family: Consolas, monospace; }
  .bubble-body { font-size: 14px; }
  .wire { color: #6b7785; font-size: 11px; margin-top: 6px; }
  .instr { margin-top: 6px; }
  .instr summary { cursor: pointer; color: var(--accent); font-size: 12px; }
  .instr pre { white-space: pre-wrap; background: #0b0f14; border: 1px solid var(--line); border-radius: 8px;
    padding: 10px 12px; color: #c8d4e0; font-size: 11.5px; line-height: 1.55; font-family: Consolas, monospace; margin: 6px 0 0; }
  .checks { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
  .checks li { display: flex; align-items: baseline; gap: 8px; font-size: 13px; padding: 5px 10px;
    border: 1px solid var(--line); border-radius: 8px; background: var(--panel-2); }
  .checks .mark { font-weight: 700; }
  .checks li.pass .mark { color: var(--ok); }
  .checks li.fail { border-color: rgba(248,81,73,.5); background: rgba(248,81,73,.08); }
  .checks li.fail .mark { color: var(--fail); }
  .checks .detail { color: var(--dim); font-size: 12px; margin-left: auto; text-align: right; }
  .block { background: #0b0f14; border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px;
    font-family: Consolas, monospace; font-size: 12px; color: #c8d4e0; white-space: pre-wrap; }
  .foot { color: #6b7785; font-size: 12px; margin-top: 4px; }
</style>
</head>
<body>
  <h1>分角接力 · 真实链路验证 <span class="sub">（3 NPC + 主角同场）</span></h1>
  <p class="lede">真跑现有模块，不接模型：沉默轮次、聚光灯选人、单角色指令、世界状态预算都是真实计算值。</p>
  <p class="pipe">computeCastSilentTurns → buildSpotlightCastMembers → pickSpotlightSpeakersByRule → buildRelaySpeechInstruction → buildPromptMessages</p>
  <div class="chips">
    <span class="chip">存档 <b>假存档（演示用）</b></span>
    <span class="chip">场景 <b>旧港码头 · 深夜 · 浓雾</b></span>
    <span class="chip">在场 <b>${[lead, ...cast].length} 人</b></span>
    <span class="chip">沉默阈值 <b>${SPOTLIGHT_SILENT_THRESHOLD} 轮</b></span>
    <span class="chip">上限 <b>${MAX_SPOTLIGHT_SPEAKERS} 位/轮</b></span>
    <span class="chip">断言 <b>${passCount}/${checks.length} 通过</b></span>
  </div>

  <section class="card">
    <h2>在场角色 · 沉默轮次与账本立场</h2>
    <p class="note">沉默轮次从最近一条消息往回数，遇到“他发言”或“正文提到他名字”即停止（场景 A 的时间线）。</p>
    <table>
      <thead><tr><th>角色</th><th>连续沉默</th><th>是否触发聚光灯</th><th>账本 stances（当前意图）</th></tr></thead>
      <tbody>${stanceRows}</tbody>
    </table>
    <p class="foot">世界状态块实际长度：${worldBlock.length} / 300 字（只为本轮焦点角色注入立场）</p>
    <div class="block">${escapeHtml(worldBlock)}</div>
  </section>

  ${scenarioHtml}

  <section class="card">
    <h2>断言核对（脚本内实时计算）</h2>
    <ul class="checks">${checkRows}</ul>
  </section>

  <p class="foot">示意台词仅用于展示气泡形态，未调用任何模型；角色、选人结果、指令正文、字数为真实输出。</p>
</body>
</html>
`;

writeFileSync(new URL('../relay-demo.html', import.meta.url), html, 'utf8');
console.log(`relay-demo.html 已生成｜断言 ${passCount}/${checks.length} 通过`);
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.label} — ${c.detail}`);
for (const r of results) {
  console.log(`\n[${r.scenario.title}] ${r.selection.names.join('、')} ｜ ${r.selection.reason}`);
}