import type { Character, PlotPlan, StarloreExtension, Worldbook } from '../../types/index.ts';
import type { TextRule } from '../../utils/regexRules.ts';
import type { StarlorePack } from '../../utils/starlorePack.ts';
import type { DiscoverPackItem } from '../../utils/discoverFeed.ts';
import { TIDE_WORLDBOOK } from './worldbook.ts';
import { TIDE_CHARACTERS } from './characters.ts';

export { TIDE_WORLDBOOK, TIDE_WORLDBOOK_ID } from './worldbook.ts';
export {
  TIDE_CHARACTERS,
  TIDE_PLAYER_PERSONA,
  DIRECTOR,
  SHEN_MO,
  LIN_XIAOMAN,
  GU_YAN,
  CHI_CHAO,
  FANG_YU,
  YAN_PO,
  A_LI,
} from './characters.ts';

/**
 * 《潮汐之下》可分享模组包（.starlorepack）。
 * 内容与内置预设同源，额外携带正文清洗正则与只读状态栏扩展，
 * 让拿到这份文件的人一键直装即可开团。
 */

export const TIDE_TEXT_RULES: TextRule[] = [
  {
    id: 'tide-rule-quotes',
    name: '统一中文引号',
    find: '「([^」]*)」',
    replace: '“$1”',
    isRegex: true,
    flags: 'g',
    enabled: true,
  },
  {
    id: 'tide-rule-tilde',
    name: '统一波浪号',
    find: '~{2,}',
    replace: '——',
    isRegex: true,
    flags: 'g',
    enabled: true,
  },
  {
    id: 'tide-rule-debug',
    name: '清除调试标记',
    find: '[DEBUG]',
    replace: '',
    isRegex: false,
    flags: 'g',
    enabled: true,
  },
];

/** 只读状态栏：展示盐蚀进度 / 当前潮涌等级 / 锚定物，零写入 */
const TIDE_STATUS_BAR: StarloreExtension = {
  id: 'tide-ext-status',
  name: '潮汐状态栏（只读）',
  version: '1.0.0',
  description:
    '读取存档变量，显示盐蚀进度、所在区域潮涌等级与锚定物状态；只读，不修改任何数据。',
  author: 'Starlore Team',
  mount: 'side-panel',
  enabled: true,
  permissions: ['vars:read', 'session:read'],
  updatedAt: 1735689600000,
  html: `<style>
  .tide-status { font-size: 12px; display: flex; flex-direction: column; gap: 8px; }
  .tide-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .tide-pill { padding: 2px 8px; border-radius: 999px; background: rgba(56,189,248,0.18); color: #38bdf8; font-weight: 600; }
  .tide-hint { font-size: 10px; opacity: 0.72; line-height: 1.5; margin: 0; }
</style>
<div class="tide-status">
  <div class="tide-row"><span>盐蚀进度</span><span id="tide-salt" class="tide-pill">—</span></div>
  <div class="tide-row"><span>潮涌等级</span><span id="tide-zone" class="tide-pill">—</span></div>
  <div class="tide-row"><span>锚定物</span><span id="tide-anchor" class="tide-pill">—</span></div>
  <p class="tide-hint">《潮汐之下》只读状态栏：变量由剧情或导演指令写入，本面板不产生任何副作用。</p>
</div>
<script>
  // getVars() 是同步方法（返回当前缓存的变量快照），不是 Promise；
  // 首批变量由宿主在 load 后异步推送，所以必须配合 onVarsChange 刷新。
  function render(vars) {
    var salt = vars && (vars['盐蚀进度'] ?? vars['盐蚀']);
    document.getElementById('tide-salt').textContent = salt === undefined ? '未记录' : String(salt);
    var zone = vars && (vars['潮涌等级'] ?? vars['区域等级']);
    document.getElementById('tide-zone').textContent = zone === undefined ? '未记录' : String(zone);
    var anchor = vars && (vars['锚定物'] ?? vars['anchor']);
    document.getElementById('tide-anchor').textContent = anchor === undefined ? '未记录' : String(anchor);
  }
  Starlore.onVarsChange(render);
  render(Starlore.getVars());
</script>`,
};

export const TIDE_PACK_NAME = '潮汐之下 · 跑团预设包';

/**
 * 包专属「剧情玩法」规划：安装到已有存档时写入 session.plot，
 * 让玩家打开「剧情玩法」就能看到三幕走向与阶段目标。
 */
export const TIDE_PLOT: PlotPlan = {
  enabled: true,
  premise:
    '近二十年潮汐加速上涌。{{user}} 是一名新觉醒的引潮者，在市中心地铁站的中涌中第一次引潮，随即被退潮会、观测局、涨潮派三方同时找上；而盐民聚居区正挤在下一场大涌的必经之路上。',
  rules:
    '第一幕每轮只给一条新线索；第二幕每次关键抉择后给出两个可选行动；第三幕允许临时崩坏与代价判定。\n不替 {{user}} 决定结果；每次回复保留可互动的记忆化现象或钩子；真相按表层→中层→深层逐步解锁。',
  goals: [
    { id: 'tide-g1', text: '完成首次觉醒并做出第一次站队选择', done: false },
    { id: 'tide-g2', text: '首次进入潮涌区，发现记忆化异常并牵出封印失败线索', done: false },
    { id: 'tide-g3', text: '取得林小满的部分证据，理解中层真相', done: false },
    { id: 'tide-g4', text: '应对赤潮制造的中涌，明确自己在涨潮派中的位置', done: false },
    { id: 'tide-g5', text: '把盐婆的预言带话给三方，直面盐民清理事件', done: false },
    { id: 'tide-g6', text: '大涌前夜选定路线：压制 / 引导 / 公开 / 撤离', done: false },
    { id: 'tide-g7', text: '在潮涌区核心面对潮汐低语，落定结局分支', done: false },
  ],
  strictness: 'balanced',
  trpgPreset: 'custom',
};

export const TIDE_PACK: StarlorePack = {
  format: 'starlorepack',
  schemaVersion: 1,
  createdAt: 1735689600000,
  name: TIDE_PACK_NAME,
  description:
    '现代超自然跑团完整预设：潮汐世界观世界书 + 7 张关键 NPC 卡 + 分层真相 + 导演手册（三幕大纲 / 第一场逐场脚本 / 随机表），附只读潮汐状态栏与正文清洗规则。',
  mediaPool: {},
  characters: TIDE_CHARACTERS as Character[],
  worldbooks: [TIDE_WORLDBOOK] as Worldbook[],
  textRules: TIDE_TEXT_RULES,
  extensions: [TIDE_STATUS_BAR],
  trpgPreset: 'custom',
  plot: TIDE_PLOT,
};

/** 工坊卡片用的索引条目（若日后要接入 DiscoverModal 的模组工坊） */
export const TIDE_DISCOVER_PACK_ITEM: DiscoverPackItem = {
  id: 'builtin-tide-below',
  name: '潮汐之下（内置·现代超自然跑团）',
  version: '1.0.0',
  description:
    '六模块完整 RP 预设：世界书、势力详表、NPC 卡阵、物品能力表、三幕剧情大纲与第一场逐场脚本，一键直装即可开团。',
  author: 'Starlore Team',
  license: 'MIT 原创',
  tags: ['内置', '跑团', '现代超自然', '多角色', '世界书', '盐蚀'],
  hardwarePresets: ['local8g', 'cloudSaver'],
  pack: TIDE_PACK,
};

export default TIDE_PACK;
