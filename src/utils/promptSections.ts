import type { Character, PlotPlan } from '../types/index.ts';
import { buildAffectionPrompt } from './affection.ts';
import type { VariableMap } from './macroEngine.ts';
import { normalizePlotPlan } from './plotPlan.ts';
import { buildTrpgPromptRule } from './trpgEngine.ts';

export interface SectionResponder {
  kind: 'main' | 'persona' | 'cast' | 'auto';
  id: string;
  name: string;
  description?: string;
  candidates?: string[];
}

export function buildPlotSection(params: {
  plot?: PlotPlan;
  userName: string;
  hasDirective: boolean;
  rp: (s: string) => string;
}): string[] {
  const { userName, hasDirective, rp } = params;
  const result: string[] = [];
  const plot = params.plot?.enabled ? normalizePlotPlan(params.plot) : null;

  if (
    plot &&
    (plot.premise.trim() ||
      plot.rules.trim() ||
      plot.goals.length > 0 ||
      (plot.trpgPreset && plot.trpgPreset !== 'none'))
  ) {
    const plotLines = [`【玩家规定的剧情框架】`];
    if (plot.premise.trim()) {
      plotLines.push(`大致剧情：${rp(plot.premise.trim())}`);
    }
    const rules = plot.rules
      .split('\n')
      .map((line) => line.replace(/^\s*[-•\d.、]+\s*/, '').trim())
      .filter(Boolean);
    if (rules.length > 0) {
      plotLines.push(`玩法规则（逐条遵守）：\n${rules.map((r) => `- ${rp(r)}`).join('\n')}`);
    }
    if (plot.goals.length > 0) {
      const goalLines = plot.goals.map(
        (g, i) => `${i + 1}. [${g.done ? '已达成' : '待推进'}] ${rp(g.text)}`
      );
      plotLines.push(`阶段目标（按序号推进）：\n${goalLines.join('\n')}`);
    }
    const attitude =
      plot.strictness === 'strict'
        ? `严格程度：严格。按上面的走向与玩法推进，不要另起炉灶、不要跳到后续阶段，也不要改写已确立的设定。`
        : plot.strictness === 'loose'
          ? `严格程度：宽松。上面只是氛围与参考方向，优先自然对话，不必刻意赶进度。`
          : `严格程度：顺势引导。主动朝还没达成的目标推进，但尊重 ${userName} 的临时行动；` +
            `${userName} 明确改变方向时以 ${userName} 为准。`;
    plotLines.push(
      attitude,
      `1. ${userName} 的行动、台词与决定由 ${userName} 本人给出，你不要替他/她说出口或安排结果。`,
      `2. 不要把大纲一次讲完：每段只推进当下这一小步，留出 ${userName} 回应的空间。`,
      `3. 已达成的目标不要再当悬念反复铺垫；未达成的目标要自然融进场景，不要像念清单一样说出来。`,
      `4. 正文里不要出现「剧情框架」「玩法规则」「阶段目标」这些字眼，也不要解释你正在遵守它们。`
    );
    if (plot.goals.length > 0) {
      plotLines.push(
        `5. 当一个目标在正文中确实达成时，在整段回复的最后另起一行输出【剧情进度：序号】` +
          `（多个用逗号分隔，例如【剧情进度：1,2】）；序号对应上面的阶段目标。` +
          `只标记真正发生的事，正文里不要提到这个标记。`
      );
    }
    const trpgRule = buildTrpgPromptRule(plot.trpgPreset);
    if (trpgRule) {
      plotLines.push(trpgRule);
    }
    result.push(plotLines.join('\n'));
  }

  if (hasDirective) {
    result.push(
      `【剧情推进规则】\n` +
        `用户可能以【剧情推进指令】给出旁白式要求（例如跳过时间、切换场景、安排某件事发生）。` +
        `这类指令优先于延续当前对话：请据此让世界向前走，直接描写时间流逝、场景变化和人物的后续行动；` +
        `不要把指令当作某个角色的台词，也不要让人物复述或评价它。`
    );
  }

  return result;
}

export function buildCastRulesSections(params: {
  allowNewCast: boolean;
  charName: string;
  userName: string;
  allPersonaNames?: string[];
  cast: Character[];
  activeCast: Character[];
  rp: (s: string) => string;
}): string[] {
  const { allowNewCast, charName, userName, cast, activeCast, rp } = params;
  const result: string[] = [];

  if (allowNewCast) {
    const allPersonaNames = Array.from(
      new Set((params.allPersonaNames ?? [userName]).map((n) => n.trim()).filter(Boolean))
    );
    const existingNames = Array.from(
      new Set([charName, ...allPersonaNames, ...cast.map((c) => c.name.trim()).filter(Boolean)])
    );
    result.push(
      `【人物调度规则】\n` +
        `1. 这是一个会自己运转的世界。除了主角 ${charName}，剧情中可以自然出现其他有名有姓的人物` +
        `（店员、同事、对手、路人、反派等），他们由你一并扮演，各自说话、行动、退场。\n` +
        `2. 不要为了维持「只有两个人对话」而回避新人物；也不要凭空堆砌无关路人，只在剧情需要时引入。\n` +
        `3. 新人物首次登场时，先用一两句交代身份与外貌，再让他/她开口说话；之后保持其性格与口吻前后一致。\n` +
        `4. 当且仅当有新的有名有姓的人物首次登场时，在整段回复的最后另起一行输出登记标记，` +
        `正文里不要解释、也不要提到这个标记：\n` +
        `【新登场：姓名|身份定位|性格关键词|说话口吻】\n` +
        `5. 以下都是已经存在的人物，绝不可以用他们的名字输出「新登场」标记：` +
        `${existingNames.join('、')}。哪怕剧情里提到或要去寻找这些人，也不要把他们当作新人物登记。\n` +
        `6. 新登场人物的名字必须是全新的、不和上面任何一个名字相同；如果剧情需要一个新的牌桌对手或帮手，` +
        `就给他另起一个名字（例如「疤脸机械师」「小修理匠」），不要把已有角色的名字安到他身上。\n` +
        `7. 已经登场过的同名人物不要再输出标记；每段回复最多登记 2 人。\n` +
        `8. 地点、场所、势力地盘不是人物，绝不能写进【新登场】——它们用下面的【地点登记规则】处理。`
    );
    result.push(
      `【地点与世界设定登记规则】\n` +
        `1. 剧情里首次出现有具体名字的地点（如“钢铁坟场”“星尘酒馆”），或地点出现重大状态变化时，在整段回复最后另起一行输出：\n` +
        `【新地点：名称|这里是什么地方|氛围或线索】\n` +
        `2. 剧情里首次出现重要物品/信物、势力/组织、或双方达成的关键契约/规则时，同样可在末尾输出：\n` +
        `【新设定：名称|类型(物品/势力/规则)|简明描述|关联线索】\n` +
        `例：【新设定：黑曜石通行证|物品|地下城三区的身份凭证|背面刻着编号 07】。\n` +
        `正文里不要解释、也不要提到标记本身；每段回复最多登记 2 个地点或设定。`
    );
  }

  if (activeCast.length > 0) {
    result.push(
      `【已登场的配角（由你一并扮演，保持设定一致）】\n` +
        activeCast
          .map((c) => {
            const bits = [
              c.tagline ? `定位：${rp(c.tagline)}` : '',
              c.personality ? `性格：${rp(c.personality)}` : '',
              c.speakingStyle ? `口吻：${rp(c.speakingStyle)}` : '',
              c.relationships ? `关系：${rp(c.relationships)}` : '',
            ].filter(Boolean);
            return `- ${c.name}${bits.length ? `｜${bits.join('｜')}` : ''}`;
          })
          .join('\n') +
        `\n（这些人物可以在场景中自由进出，但不要改写他们已确立的设定；他们的话由你以第三人称旁白的方式带出。）`
    );
  }

  return result;
}

export function buildSceneRulesSections(params: {
  multiSpeaker: boolean;
  speakerNames: string[];
  userName: string;
  charName: string;
  character: Character;
  activeCast: Character[];
  responder: SectionResponder;
  isolatedCount: number;
  trackAffection?: boolean;
  replyLengthChars?: number;
  variables: VariableMap;
  rp: (s: string) => string;
}): string[] {
  const {
    multiSpeaker,
    speakerNames,
    userName,
    charName,
    character,
    activeCast,
    responder,
    isolatedCount,
    variables,
    rp,
  } = params;
  const result: string[] = [];

  if (multiSpeaker || activeCast.length > 0 || responder.kind !== 'main') {
    const others = speakerNames.filter((n) => n !== userName);
    const lines = [`- ${userName}（当前正在和你对话的人）`, `- ${charName}（你扮演的主角）`];
    for (const n of others) lines.push(`- ${n}（同一场景中的另一位人物）`);
    for (const c of activeCast) lines.push(`- ${c.name}（剧情中登场的配角，由你扮演）`);
    if (
      responder.kind !== 'main' &&
      responder.kind !== 'auto' &&
      !lines.some((line) => line.startsWith(`- ${responder.name}`))
    ) {
      lines.push(`- ${responder.name}（本条回复要扮演的人）`);
    }

    result.push(
      `【在场人物】\n` +
        lines.join('\n') +
        `\n（说明：这是一个多人在场的场景。历史记录里 user 发言开头的「名字：」、` +
        `assistant 发言开头的「[名字发言]」都是发言人标识，` +
        `请据此判断每句话是谁说的、说给谁听的，用对应的称呼回应；` +
        `不要混淆不同人物，也不要让一个人物替另一个人物发言或行动。` +
        `你自己的回复正文里不要写这些发言人标识，按【发言人选择规则】或【本条回复的发言人】的要求输出。` +
        (responder.kind === 'main'
          ? `你的回复以 ${charName} 的言行与旁白为主体，需要时再带出其他人物。）`
          : responder.kind === 'auto'
            ? `本条回复的发言人由你根据上一条发言自行判断，并在正文首行按【发言人选择规则】标注。）`
            : `本条回复由 ${responder.name} 发出，请以 ${responder.name} 的身份说话。）`)
    );
  }

  if (responder.kind === 'persona' || responder.kind === 'cast') {
    result.push(
      `【本条回复的发言人：${responder.name}】\n` +
        (responder.description ? `人物设定：${rp(responder.description)}\n` : '') +
        `这一条回复请只写 ${responder.name} 的台词、动作与心理，` +
        `不要代替 ${charName} 或其他人物说话或行动，也不要替 ${userName} 决定要说什么。` +
        `请直接给出 ${responder.name} 对当前情境的自然回应，` +
        `正文里不要解释"现在由我扮演 ${responder.name}"。`
    );
  }

  if (responder.kind === 'auto') {
    const names = Array.from(new Set(responder.candidates ?? [charName, userName]));
    result.push(
      `【发言人选择规则】\n` +
        `这一条由你自己判断该谁回应：如果用户点名、称呼或明显在问某个人，就由那个人回应；` +
        `如果用户只是在旁白或没有明确对象，默认由主角 ${charName} 回应。` +
        `可选发言人：${names.join('、')}。\n` +
        `请在整段回复的**第一行**单独输出一行标记（只写名字，不要解释）：\n` +
        `【发言人：姓名】\n` +
        `从第二行开始写正文。只扮演你选中的那一个人，不要代替其他人说话或行动；` +
        `正文里不要提到这个标记，也不要解释你为什么选了这个人。`
    );
  }

  if (params.trackAffection !== false) {
    const affText = buildAffectionPrompt({
      charName,
      castNames: activeCast.map((c) => c.name),
      characters: [character, ...activeCast],
      variables,
    });
    if (affText) {
      result.push(rp(affText));
    }
  }

  if (isolatedCount > 0) {
    result.push(
      `【上下文说明】\n` +
        `本场景此前还有其他人物的发言，出于身份隔离已不提供给你。` +
        `你只需当作刚刚才遇到「${userName}」，自然接住对方的第一句话即可，不要追问缺失的情节。`
    );
  }

  if (typeof params.replyLengthChars === 'number' && params.replyLengthChars > 0) {
    const target = Math.min(3000, Math.max(60, Math.round(params.replyLengthChars)));
    const minTarget = Math.max(40, Math.round(target * 0.72));
    result.push(
      `【回复篇幅】本次回复正文请控制在约 ${minTarget}–${target} 字，紧凑自然收尾，不要注水凑字数，也不要大幅超出。`
    );
  }

  return result;
}
