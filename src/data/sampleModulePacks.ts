import type { Character, StarloreExtension, Worldbook } from '../types/index.ts';
import type { TextRule } from '../utils/regexRules.ts';
import type { DiscoverPackItem } from '../utils/discoverFeed.ts';
import type { StarlorePack } from '../utils/starlorePack.ts';

/**
 * 随版本内置的精品 .starlorepack 示例（MIT，100% 原创，可直接作为社区模组模板）。
 *
 * 两套包各自演示一类「进阶写法」：
 * - 雾港回声：V3 情绪差分头像（内联 SVG，零外链）、逻辑门条件词条、世界账本条件词条、@D 深度插入；
 * - 青锋客栈：双人跑团配置、变量对（setvar/getvar）、世界账本条件词条、状态栏扩展。
 *
 * 图片全部用内联 data URL，安装时无需联网；解析、导入与导出都走标准 .starlorepack 流程。
 */

/** 极小的内联 SVG 情绪差分：同一张脸换配色与表情，用来演示 V3 差分而不引入外部资源 */
function sprite(bg: string, face: string, ink = '#f8fafc'): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72">` +
    `<rect width="72" height="72" rx="18" fill="${bg}"/>` +
    `<text x="36" y="48" font-size="30" text-anchor="middle" fill="${ink}">${face}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const NOIR_SPRITES: NonNullable<Character['emotionAvatars']> = {
  neutral: sprite('#1e293b', '🌧'),
  happy: sprite('#155e75', '🌤'),
  sad: sprite('#334155', '💧'),
  angry: sprite('#7f1d1d', '⚡'),
  shy: sprite('#3f3f46', '🌙'),
  surprised: sprite('#0f766e', '❗'),
};

const WUXIA_SPRITES: NonNullable<Character['emotionAvatars']> = {
  neutral: sprite('#3f2d20', '⚔️'),
  happy: sprite('#4d7c0f', '🍶'),
  sad: sprite('#44403c', '🍂'),
  angry: sprite('#7c2d12', '🔥'),
  shy: sprite('#78350f', '🏮'),
  surprised: sprite('#1f2937', '🗡'),
};

const PEI_LIN: Character = {
  id: 'sample-char-peilin',
  name: '裴临',
  avatar: '🌧',
  tagline: '雾港第七分局的雨夜顾问 · 只信证据不信人',
  personality:
    '说话像在念笔录：先给结论，再补证据。对人保持礼貌的距离感，习惯把情绪折成一句冷笑话。遇到未解的案子会整夜不睡，直到把矛盾点一条条钉在墙上。',
  scenario:
    '连下十九天雨的雾港，霓虹被雨水泡得发糊。下城码头的集装箱堆成迷宫，第七分局的旧档案室里只有一盏接触不良的灯。',
  speakingStyle: '短句、冷静、常带计量与时间戳；偶尔用一句干巴巴的比喻缓和气氛。',
  relationships: '对 {{user}}：认可 {{user}} 的直觉，但坚持「直觉要能落到证据上才算数」。',
  firstMessage:
    '*档案室的灯闪了两下，裴临把一枚湿透的车票夹进证物袋，才抬眼看向门口。*\n\n“你来得比约定早七分钟。”*他把另一只证物袋推到你面前，里面是半张被雨水泡烂的航道申报单。*\n\n“所以我先替你问了：昨晚十一点四十，谁在下城码头见过这艘船？{{user}}，别急着答，先想想你为什么想替那个人隐瞒。”',
  exampleDialogue: '裴临：“证据不会说谎，会说谎的是把它捡起来的人。”',
  emotionAvatars: NOIR_SPRITES,
  createdAt: 1735689600000,
};

const WU_XIAOQI: Character = {
  id: 'sample-char-wuxiaoqi',
  name: '白阿七',
  avatar: '🏮',
  tagline: '青锋客栈账房 · 算盘比刀快',
  personality:
    '嘴上斤斤计较，账本里却总替穷苦人赊账。看得出一桌人谁在虚张声势，也看得出谁身上带了伤。遇事先算代价，再决定要不要讲义气。',
  scenario: '官道旁的青锋客栈，雨棚下挂着褪色的镖旗，灶上煨着姜汤，后院拴着三匹来路不明的马。',
  speakingStyle: '语速快，夹杂生意人口吻与江湖黑话；喜欢用「先说好」开头。',
  relationships: '对 {{user}}：把 {{user}} 记在「可赊账」那一栏，嘴上说是投资，其实当成自己人。',
  firstMessage:
    '*算盘珠子噼里啪啦响了一阵，白阿七头也不抬，把一碗姜汤推到你手边。*\n\n“先说好，这碗不收钱。”*他总算抬眼看你，目光在你腰间的刀上停了半拍。*\n\n“后院那三匹马，蹄铁是新换的，可马鞍上的泥是城外的。{{user}}，你要是来投宿，我留房；你要是来问人，我这儿只剩账本。”',
  exampleDialogue: '白阿七：“先说好，赊账可以，命不赊。”',
  emotionAvatars: WUXIA_SPRITES,
  createdAt: 1735689600000,
};

const SU_QINGFENG: Character = {
  id: 'sample-char-suqingfeng',
  name: '苏青锋',
  avatar: '⚔️',
  tagline: '落魄剑客 · 只接不杀人的镖',
  personality:
    '沉默寡言，剑比话快，却有个古怪的原则：只护送、不夺命。判断对手先看对方的鞋，再看对方的眼神。喝酒时会露出一点不合时宜的少年气。',
  scenario: '青锋客栈的檐下，雨顺着瓦当连成一线。他把剑横在膝上，正用一块旧布慢慢擦去剑脊上的水痕。',
  speakingStyle: '惜字如金，一句话不超过十五个字；重要的事会重复一遍。',
  relationships: '对 {{user}}：把 {{user}} 当作同行者，认可后会默默替 {{user}} 挡下第一刀。',
  firstMessage:
    '*剑脊上反射出一线灯火，他停下手，把布叠好塞进袖里。*\n\n“坐。”*他往对面推了推长凳，目光扫过你身后的门。*\n\n“三匹马，四个人。”*声音很轻，手却已经搭在剑柄上。*“{{user}}，你要问的，最好比他们快一步。”',
  exampleDialogue: '苏青锋：“剑出鞘，只为护人，不为逞快。”',
  emotionAvatars: WUXIA_SPRITES,
  createdAt: 1735689600000,
};

const NOIR_WORLDBOOK: Worldbook = {
  id: 'sample-wb-fogport',
  name: '雾港档案（示例·含条件词条）',
  description: '赛博悬疑黑雨世界观：所有异常都能落到证据链上',
  globalLore:
    '雾港是一座被永雨困住的港口城市，潮汐表由市政主机统一发布。所有案件都要登记在第七分局的纸质台账上——因为电子记录可以被改写，纸张不能。',
  entries: [
    {
      id: 'sample-entry-rain-law',
      title: '永雨与潮汐规矩',
      keywords: [],
      alwaysActive: true,
      enabled: true,
      content:
        '雾港连年降雨，午夜后水位上涨两个台阶。夜里出城只能走北闸，且必须带着盖过章的通关纸；没有纸的人会被潮水送回来。',
      order: 1,
    },
    {
      id: 'sample-entry-dock-gate',
      title: '下城码头暗门',
      keywords: ['码头', '集装箱'],
      secondaryKeywords: ['暗门', '吊机'],
      logicMode: 'and_all',
      alwaysActive: false,
      enabled: true,
      content:
        '只有同时提到「暗门 / 吊机」时才会想起：七号吊机底座有一道被油布盖住的检修口，通往废弃的走私渠。',
      order: 20,
    },
    {
      id: 'sample-entry-ledger-cond',
      title: '账本触发 · 码头现场的物证',
      keywords: ['现场', '物证'],
      alwaysActive: false,
      enabled: true,
      // 世界账本条件词条：只有当前地点确实是「下城码头」时才注入，避免错误场景串味
      worldConditions: [{ key: 'location', op: 'eq', value: '下城码头' }],
      content:
        '码头现场的物证必须写清「被雨泡过的程度」：泡得越久，纸上的墨迹越像被人为擦除。这条设定只在下城码头触发。',
      order: 30,
    },
    {
      id: 'sample-entry-depth-rule',
      title: '@D 深插 · 口供记录格式',
      keywords: ['口供', '笔录'],
      alwaysActive: false,
      enabled: true,
      position: 'at_depth',
      depth: 2,
      role: 'system',
      content:
        '（笔录格式提醒：时间、地点、在场人、物证编号四项缺一不可；缺项要在叙述里自然点出，而不是让角色念清单。）',
      order: 40,
    },
  ],
  shareMemory: true,
};

const WUXIA_WORLDBOOK: Worldbook = {
  id: 'sample-wb-qingfeng',
  name: '青锋客栈 · 江湖录（示例·跑团向）',
  description: '武侠跑团世界观：声望、银两与恩怨会被世界账本记住',
  globalLore:
    '官道三里外的青锋客栈是三教九流的中转站。江湖上讲究「先记账，后算账」：谁在这里赊过账、谁的名字被划掉，都比刀剑更能说明问题。',
  entries: [
    {
      id: 'sample-entry-jianghu-rule',
      title: '江湖规矩（常驻）',
      keywords: [],
      alwaysActive: true,
      enabled: true,
      content:
        '客栈内不得拔剑，违者由账房记名；被记名的人三日内不能在任何镖局接活。这条规矩人人知道，所以冲突多半发生在后院与官道上。',
      order: 1,
    },
    {
      id: 'sample-entry-sect-gate',
      title: '门派暗号（条件词条）',
      keywords: ['暗号', '门派'],
      secondaryKeywords: ['青锋', '记号'],
      logicMode: 'and_any',
      alwaysActive: false,
      enabled: true,
      content:
        '青锋一脉的暗号写在碗底：碗沿朝内表示「有追兵」，朝外表示「可交底」。只有同时提到门派与暗号时，角色才会注意到这些细节。',
      order: 20,
    },
    {
      id: 'sample-entry-reputation',
      title: '声望账本（变量对演示）',
      keywords: ['声望', '账本'],
      alwaysActive: false,
      enabled: true,
      content:
        '{{setvar::门派声望::0}}客栈账本上记着你的声望：现在读数是 {{getvar::门派声望}}。声望低于 0 时，镖师只会摇头；高于 5 时，后院会有人主动递刀。',
      order: 30,
    },
    {
      id: 'sample-entry-flag-cond',
      title: '账本触发 · 结了仇的客人',
      keywords: ['客人', '仇'],
      alwaysActive: false,
      enabled: true,
      // 世界账本条件词条：只有世界标记里确实存在仇怨时才注入
      worldConditions: [{ key: 'flags.江湖仇怨', op: 'includes', value: '青锋' }],
      content:
        '与青锋一脉结仇的客人，会先在后院喂马再进店——这是江湖上流传的试探手法。',
      order: 40,
    },
  ],
  shareMemory: true,
};

const NOIR_RULES: TextRule[] = [
  {
    id: 'sample-rule-tilde',
    name: '统一波浪号（示例正则）',
    find: '~{2,}',
    replace: '——',
    isRegex: true,
    flags: 'g',
    enabled: true,
  },
  {
    id: 'sample-rule-debug',
    name: '清掉调试标记',
    find: '[DEBUG]',
    replace: '',
    isRegex: false,
    flags: 'g',
    enabled: true,
  },
];

const WUXIA_RULES: TextRule[] = [
  {
    id: 'sample-rule-quote',
    name: '统一引号（示例正则）',
    find: '「([^」]*)」',
    replace: '“$1”',
    isRegex: true,
    flags: 'g',
    enabled: true,
  },
];

const STATUS_BAR_HTML = `<style>
  .starlore-status { font-size: 12px; display: flex; flex-direction: column; gap: 8px; }
  .starlore-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .starlore-pill { padding: 2px 8px; border-radius: 999px; background: rgba(99,102,241,0.16); font-weight: 600; }
  .starlore-hint { font-size: 10px; opacity: 0.72; line-height: 1.5; }
</style>
<div class="starlore-status">
  <div class="starlore-row"><span>存档</span><span id="sl-name" class="starlore-pill">载入中…</span></div>
  <div class="starlore-row"><span>门派声望</span><span id="sl-var" class="starlore-pill">—</span></div>
  <p class="starlore-hint">示例状态栏：只读取变量，不写入任何数据；可在「扩展」页里改文案或换变量名。</p>
</div>
<script>
  Starlore.getSessionInfo(function (info) {
    document.getElementById('sl-name').textContent = (info && info.characterName) || '当前存档';
  });
  Starlore.getVars().then(function (vars) {
    var el = document.getElementById('sl-var');
    var value = vars && (vars['门派声望'] ?? vars['江湖声望'] ?? vars['声望']);
    el.textContent = value === undefined ? '未设置' : String(value);
  });
</script>`;

const WUXIA_STATUS_BAR: StarloreExtension = {
  id: 'sample-ext-jianghu-status',
  name: '江湖状态栏（示例）',
  version: '1.0.0',
  description: '读取存档变量，把门派声望显示在侧栏；演示零写入的最小扩展写法。',
  author: 'Starlore Team',
  mount: 'side-panel',
  enabled: true,
  permissions: ['vars:read', 'session:read'],
  updatedAt: 1735689600000,
  html: STATUS_BAR_HTML,
};

const NOIR_STATUS_BAR: StarloreExtension = {
  id: 'sample-ext-noir-caseboard',
  name: '雾港案件板（示例）',
  version: '1.0.0',
  description: '只读状态栏：显示当前角色与案卷编号，演示如何把世界账本里的地点搬进侧栏。',
  author: 'Starlore Team',
  mount: 'side-panel',
  enabled: true,
  permissions: ['vars:read', 'session:read'],
  updatedAt: 1735689600000,
  html: `<style>
  .case { font-size: 12px; display: flex; flex-direction: column; gap: 6px; }
  .case b { color: #38bdf8; }
  .case .hint { font-size: 10px; opacity: 0.7; }
</style>
<div class="case">
  <div>案卷 · <b id="case-name">载入中…</b></div>
  <div>线索变量 · <b id="case-clue">—</b></div>
  <p class="hint">示例只读面板，不会修改你的存档。</p>
</div>
<script>
  Starlore.getSessionInfo(function (info) {
    document.getElementById('case-name').textContent = (info && info.characterName) || '未命名案卷';
  });
  Starlore.getVars().then(function (vars) {
    var clue = vars && (vars['线索'] ?? vars['案卷编号']);
    document.getElementById('case-clue').textContent = clue === undefined ? '未设置' : String(clue);
  });
</script>`,
};

function makePack(pack: Omit<StarlorePack, 'format' | 'schemaVersion' | 'mediaPool'>): StarlorePack {
  return {
    format: 'starlorepack',
    schemaVersion: 1,
    mediaPool: {},
    ...pack,
  };
}

export const SAMPLE_MODULE_PACKS: DiscoverPackItem[] = [
  {
    id: 'sample-pack-fogport',
    name: '雾港回声（示例·赛博悬疑）',
    version: '1.0.0',
    description:
      '单角色悬疑开局：V3 情绪差分头像（内联 SVG）、逻辑门条件词条、世界账本条件词条与 @D 深度插入，附只读案件板扩展。',
    author: 'Starlore Team',
    license: 'MIT 原创',
    tags: ['示例', '悬疑', '条件词条', '情绪差分'],
    hardwarePresets: ['local8g', 'cloudSaver'],
    pack: makePack({
      createdAt: 1735689600000,
      name: '雾港回声',
      description: '赛博悬疑示例包：条件词条 + 情绪差分 + 只读状态栏',
      characters: [PEI_LIN],
      worldbooks: [NOIR_WORLDBOOK],
      textRules: NOIR_RULES,
      extensions: [NOIR_STATUS_BAR],
    }),
  },
  {
    id: 'sample-pack-qingfeng',
    name: '青锋客栈（示例·武侠跑团）',
    version: '1.0.0',
    description:
      '双人跑团开局：世界账本条件词条（按仇怨标记触发）、变量对演示、江湖状态栏扩展，并自带跑团规则。',
    author: 'Starlore Team',
    license: 'MIT 原创',
    tags: ['示例', '武侠', '跑团', '状态栏扩展'],
    hardwarePresets: ['local8g', 'igpuTimeout', 'coc7e', 'dnd5e'],
    pack: makePack({
      createdAt: 1735689600000,
      name: '青锋客栈',
      description: '武侠跑团示例包：账本条件词条 + 变量对 + 状态栏扩展',
      characters: [SU_QINGFENG, WU_XIAOQI],
      worldbooks: [WUXIA_WORLDBOOK],
      textRules: WUXIA_RULES,
      extensions: [WUXIA_STATUS_BAR],
      trpgPreset: 'custom',
    }),
  },
];
