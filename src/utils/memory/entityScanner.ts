/**
 * 零成本确定性实体扫描器：从对话文本里捞出高置信度专名，供事实守卫与会话账本使用。
 * 纯函数、零外部依赖：不调用模型、不读写存档、不依赖浏览器 API，可单测也可在 worker 复用。
 */

import type { ChatMessage } from '../../types/index.ts';import type { SessionFactKind } from '../../types/memory.ts';

export interface ScannedEntity {
  subject: string;
  kind: SessionFactKind;
  aliases: string[];
  excerpt: string;
  msgIndex: number;
  visibleToCharacterIds?: string[];
}

/** 高频口语 / 代词 / 应答词：引号里出现也不当作专名 */
const STOP_WORDS = new Set(
  `我们 你们 他们 她们 它们 自己 这个 那个 这里 那里 哪里 什么 怎么 为什么 多少 谁 哪个 哪些
   不知道 记得 好的 没事 因为 所以 但是 可是 然后 就是 不是 没有 可以 可能 一定 一起 一点
   一些 东西 事情 地方 时候 今天 明天 昨天 现在 已经 要是 如果 虽然 不过 而且 或者 还是
   其实 应该 需要 觉得 知道 明白 告诉 说话 回来 出去 进来 起来 过来 过去 这么 那么 怎样
   真的 好吧 没关系 对不起 谢谢 请问 有人 没人 大家 别人 对方 彼此 双方 一切 所有 任何 每个
   有的 一样 一直 一下 一次 一件 一个 一位 一名 一只 一条 一张 一本 一把 一座 一间 一处
   一口 一份 一枚 一块 一片 一根 一支 一颗 一粒 一盏 一面 一幅 一篇 一封 最好 非常 十分
   特别 比较 相当 极其 格外 更加 最为
   固化 跳动 重演 生长 撞击 吞噬 重写 异常 校准 审视 反抗 安抚 适应 失重 搅乱 接住
   弹射 咔哒 对谈 下游 主宰 继续 开始 出现 消失 扭曲 撕裂 崩溃 坍塌 爆发 共鸣 压缩
   锚定 封印 循环 观察 警惕 试探 警告 提示 呼唤 沉默 低语 震颤 闪烁 漂浮 蔓延 渗透
   十秒钟 一瞬间 三分钟 几秒`.split(/\s+/).filter(Boolean)
);

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff';
const CJK_RE = new RegExp(`[${CJK}]`);
/** 引号对（直角优先）：嵌套时内层取更短片段，避免外层弯引号把 「锚点」 吞掉 */
const QUOTE_RES: ReadonlyArray<RegExp> = [
  /「([^「」]{1,40})」/g,
  /『([^『』]{1,40})』/g,
  /“([^“”]{1,40})”/g,
  /《([^《》]{1,40})》/g,
];
/** kind 推断关键词：先看主锚点词自身，再看周边上下文，最后退回线索 */
const KIND_RULES: ReadonlyArray<{ kind: SessionFactKind; words: readonly string[] }> = [
  { kind: 'item', words: ['铜牌', '钥匙', '信物', '货', '药', '刀', '剑', '书', '账簿', '盒', '戒', '佩', '盐'] },
  { kind: 'place', words: ['客栈', '酒馆', '柴房', '码头', '车站', '巷', '城', '港', '村', '殿', '楼', '室'] },
  { kind: 'entity', words: ['号', '船', '舰', '会', '帮', '派', '社', '局', '司'] },
  { kind: 'promise', words: ['约', '见面', '子时', '明晚', '三天后', '答应', '承诺', '务必'] },
];

/** 辅助别名候选：场景 / 物品 / 时间名词，命中原句即可作为辅助触发词 */
const ALIAS_LEXICON = new Set(
  `铜牌 钥匙链 钥匙 信物 账簿 木匣 牌位 货箱 货舱 柴房 客房 码头 车站 客栈 酒馆 仓库 灯塔 城门 巷子 宅院 庄园 宫殿
   船坞 船帆 铁锚 子时三刻 子时 三更 黄昏 黎明 天亮 涨潮 退潮 搁浅 暴雨 浓雾 风暴 集市 黑市 赌场 拳场 祠堂 会馆 镖局
   帮派 商会 学宫 书院 药铺 铁匠铺 当铺 钱庄 银号 驿站 渡口 钟楼 鼓楼 塔楼 庭院 后院 地窖 密室 暗道 密道 山洞 矿洞
   矿井 海滩 礁石 孤岛 沙洲 沼泽 森林 山路 官道 帐篷 篝火`.split(/\s+/).filter(Boolean)
);

const LEADING_NOISE = '那这该此其某每各整满全一几多少半';
const MEASURE_WORDS = '个只条张本把艘座间处口份枚块片根支颗粒盏面幅篇封位名群批伙叠摞串束簇丛堆摊';
const DEGREE_ADVERBS = '最很太挺怪';
const PARTICLES = '的了着过是在有和与跟把被从向往到于对给用让使';
const RIGHT_BOUNDARY = '的了着过是有和与跟把被从向往到于对给用里上中下内外旁前后间口头底顶侧角心门窗边面方处所场看说想记知道听见过拿送收藏丢扔买卖找遇碰开走坐站睡醒哭笑问答应叫喊来回去进出起落挂放约收埋锁系贴写在画的呢吗吧啊呀哦嗯';
/** 引号内文本是否够格当专名：2~12 字、含中文、无标点空白、非停用词 */
function isValidSubject(subject: string): boolean {
  const chars = Array.from(subject);
  if (chars.length < 2 || chars.length > 12 || !CJK_RE.test(subject)) return false;
  if (/[\s\p{P}\p{S}]/u.test(subject) || STOP_WORDS.has(subject.toLowerCase())) return false;
  return !/[的吗呢吧啊呀哦嗯嘛啦罢]/.test(subject);
}

/** kind 推断：主锚点词自带标记优先，其次看所在句子里的上下文关键词 */
function inferKind(subject: string, context: string): SessionFactKind {
  for (const pass of [subject, context]) {
    for (const rule of KIND_RULES) {
      if (rule.words.some((word) => pass.includes(word))) return rule.kind;
    }
  }
  return 'clue';
}

/** 去掉候选词边缘的指示词 / 量词 / 程度副词 / 结构助词 */
function cleanAliasToken(token: string): string {
  let out = token.replace(new RegExp(`^[${LEADING_NOISE}${MEASURE_WORDS}${DEGREE_ADVERBS}]+`, 'u'), '');
  out = out.replace(/的.*$/, '').replace(new RegExp(`[${PARTICLES}]+$`, 'u'), '');
  return out;
}

function isValidAlias(token: string, subject: string): boolean {
  if (token.length < 2 || token.length > 8 || !CJK_RE.test(token)) return false;
  if (/[\s\p{P}\p{S}]/u.test(token) || STOP_WORDS.has(token.toLowerCase())) return false;
  // 「我们不知道」这类整段口语不能当触发词
  if ([...STOP_WORDS].some((w) => w.length >= 2 && token.includes(w))) return false;
  return !subject.includes(token) && !token.includes(subject);
}

/** 取主锚点词左侧紧邻的名词片段（如「搁浅的｜灰鲸号」→ 搁浅） */
function leftAlias(content: string, end: number): string {
  const window = content.slice(Math.max(0, end - 10), end).replace(new RegExp(`[^${CJK}]+$`, 'u'), '');
  const run = window.match(new RegExp(`[${CJK}]+$`))?.[0] ?? '';
  return cleanAliasToken(run).slice(-6);
}

/** 取主锚点词右侧紧邻的名词片段（如「青雀｜铜牌在桌上」→ 铜牌） */
function rightAlias(content: string, start: number): string {
  const window = content
    .slice(start, start + 12)
    .replace(new RegExp(`^[^${CJK}]+`, 'u'), '')
    .replace(new RegExp(`^[${PARTICLES}]+`, 'u'), '');
  const run = window.match(new RegExp(`^[${CJK}]+`))?.[0] ?? '';
  let cut = 0;
  while (cut < run.length && !RIGHT_BOUNDARY.includes(run[cut])) cut += 1;
  return cleanAliasToken(run.slice(0, cut)).slice(0, 6);
}

function collectAliases(content: string, subject: string, sentence: string): string[] {
  const aliases: string[] = [];
  const push = (token: string) => {
    const cleaned = token.trim();
    if (!isValidAlias(cleaned, subject) || aliases.includes(cleaned)) return;
    if (aliases.some((kept) => kept.includes(cleaned) || cleaned.includes(kept))) return;
    aliases.push(cleaned);
  };
  let from = 0;
  while (aliases.length < 3) {
    const at = content.indexOf(subject, from);
    if (at < 0) break;
    push(leftAlias(content, at));
    push(rightAlias(content, at + subject.length));
    from = at + subject.length;
  }
  if (aliases.length < 3) {
    const ranked = [...ALIAS_LEXICON].map((word) => ({ word, at: sentence.indexOf(word) }))
      .filter((entry) => entry.at >= 0)
      .sort((a, b) => a.at - b.at);
    for (const { word } of ranked) {
      push(word);
      if (aliases.length >= 3) break;
    }
  }
  return aliases;
}

/** 截取包含该词的完整单句，硬上限 90 字 */
function clipExcerpt(sentence: string): string {
  const chars = Array.from(sentence.trim());
  return chars.length <= 90 ? chars.join('') : `${chars.slice(0, 89).join('')}…`;
}

/** 定位某个下标所在的完整句子（按句末标点切分） */
function findSentence(content: string, index: number): string {
  const before = content.slice(0, index);
  const after = content.slice(index);
  let start = 0;
  for (const mark of ['。', '！', '？', '；', '\n']) {
    const at = before.lastIndexOf(mark);
    if (at + 1 > start) start = at + 1;
  }
  const matched = after.search(/[。！？；\n]/);
  return content.slice(start, matched >= 0 ? index + matched + 1 : content.length).trim();
}

/**
 * 扫描对话里的高置信度专名候选。
 * - 仅从 startIndex 开始向后扫描；msgIndex 为消息在传入数组中的真实下标。
 * - existingSubjects 中的主锚点（大小写不敏感）直接跳过；同一次调用内部也按 subject 去重。
 * - 单次最多返回 16 条，按出现顺序排列，并原样继承源消息的战争迷雾可见性。
 */
export function scanDialogueEntities(
  messages: readonly ChatMessage[],
  startIndex: number,
  existingSubjects?: ReadonlySet<string>
): ScannedEntity[] {
  const list = Array.isArray(messages) ? messages : [];
  const start = Number.isFinite(startIndex) && startIndex > 0 ? Math.floor(startIndex) : 0;
  const seen = new Set<string>();
  for (const raw of existingSubjects ?? []) {
    const key = String(raw).trim().toLowerCase();
    if (key) seen.add(key);
  }
  const out: ScannedEntity[] = [];
  for (let i = start; i < list.length; i += 1) {
    const message = list[i];
    if (!message || typeof message.content !== 'string' || !message.content.trim()) continue;
    const content = message.content;
    // 先收集全部引号对；嵌套时（如 “…「霜盐」…”）外层会盖住内层，重叠取更短的内层
    const spans: Array<{ start: number; end: number; subject: string }> = [];
    for (const re of QUOTE_RES) {
      for (const match of content.matchAll(re)) {
        const subject = (match[1] ?? '').trim();
        if (!isValidSubject(subject)) continue;
        spans.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, subject });
      }
    }
    spans.sort((a, b) => a.end - a.start - (b.end - b.start));
    const picked: typeof spans = [];
    for (const s of spans) {
      if (picked.some((p) => s.start < p.end && p.start < s.end)) continue;
      picked.push(s);
    }
    picked.sort((a, b) => a.start - b.start);
    const hits: Array<{ subject: string; index: number }> = picked.map((s) => ({ subject: s.subject, index: s.start }));
    for (const hit of hits) {
      if (out.length >= 16) return out;
      const key = hit.subject.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const sentence = findSentence(content, hit.index);
      const visible = Array.isArray(message.visibleToCharacterIds)
        ? message.visibleToCharacterIds
        : undefined;
      out.push({
        subject: hit.subject,
        kind: inferKind(hit.subject, sentence),
        aliases: collectAliases(content, hit.subject, sentence),
        excerpt: clipExcerpt(sentence),
        msgIndex: i,
        ...(visible && visible.length > 0 ? { visibleToCharacterIds: [...visible] } : {}),
      });
    }
  }
  return out;
}
