import type { ApiConfig, Character, OpenAIMessage } from '../types/index.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';

/**
 * 用一句自然语言描述生成一个立体角色。
 *
 * 与 npcCast.generateCharacterCard 的区别：那个是「已有名字+剧情片段 → 补全」，
 * 这个是「只有用户描述 → 从零创造」，连名字、头像、开场白都由模型给全。
 */

const FIELD_LABELS: Record<string, keyof Character> = {
  姓名: 'name',
  名字: 'name',
  名称: 'name',
  头像: 'avatar',
  定位: 'tagline',
  一句话定位: 'tagline',
  副标题: 'tagline',
  性格: 'personality',
  性格设定: 'personality',
  核心设定: 'personality',
  口吻: 'speakingStyle',
  说话风格: 'speakingStyle',
  说话口吻: 'speakingStyle',
  场景: 'scenario',
  剧情场景: 'scenario',
  当前场景: 'scenario',
  开场白: 'firstMessage',
  初始台词: 'firstMessage',
  对话示例: 'exampleDialogue',
  示例对话: 'exampleDialogue',
};

/** 块头行：【姓名】/ [性格] / ## 口吻 / 场景： 都认 */
function matchFieldTitle(line: string): keyof Character | null {
  const m = line.match(
    /^\s*(?:[#>*-]\s*)*[【[]?\s*([^】\]\n]{1,8}?)\s*[】\]]?\s*[:：]?\s*$/
  );
  if (!m) return null;
  return FIELD_LABELS[m[1].trim()] ?? null;
}

function cleanName(name: string): string {
  return name
    .trim()
    .replace(/^[“"'《]+|[”"'》]+$/g, '')
    .replace(/[（(][^）)]*[）)]$/, '')
    .replace(/[。！？!?]$/, '')
    .trim();
}

/** 从一段结构化文本里解析出角色字段 */
export function parseGeneratedCharacter(raw: string): Partial<Character> {
  const result: Record<string, string> = {};
  let current: keyof Character | null = null;
  const buf: string[] = [];

  const flush = () => {
    if (current) {
      const text = buf.join('\n').trim();
      if (text) result[current] = text;
    }
    buf.length = 0;
  };

  for (const line of raw.split(/\r?\n/)) {
    const field = matchFieldTitle(line);
    if (field) {
      flush();
      current = field;
    } else if (current) {
      buf.push(line);
    }
  }
  flush();

  const out: Partial<Character> = {};
  if (result.name) out.name = cleanName(result.name).slice(0, 30);
  if (result.avatar) {
    const emoji = Array.from(result.avatar.trim()).find((ch) => !/[\s\w\u4e00-\u9fa5，。、：:]/u.test(ch));
    out.avatar = emoji || '✨';
  }
  if (result.tagline) out.tagline = result.tagline.slice(0, 120);
  if (result.personality) out.personality = result.personality;
  if (result.speakingStyle) out.speakingStyle = result.speakingStyle;
  if (result.scenario) out.scenario = result.scenario;
  if (result.firstMessage) out.firstMessage = result.firstMessage;
  if (result.exampleDialogue) out.exampleDialogue = result.exampleDialogue;
  return out;
}

const SYSTEM_PROMPT = `你是角色设定师，为一款 AI 角色扮演应用创作角色卡。用户会给一段随口的自然语言描述，你要把它变成一个立体、能深入互动的角色。

【什么是"立体"】
不要只堆标签式形容词（"温柔、善良、活泼"）。要给角色具体的、能被记住的东西：
- 外在：一个可见的习惯或小动作、独特的说话方式；
- 内在：一个执念、心结或真正想要的东西，以及一个明显的缺点或软肋；
- 反差：表面与内心的一点不一致，让角色不像模板。
性格字段里要把这几样都自然写出来，而不是列清单。

【字段要求】
- 姓名：若用户已指定就用用户的，否则起一个贴合设定的名字；只写名字本身。
- 头像：只输出一个最能代表角色的 emoji。
- 定位：一句"身份 · 特质"式的短副标题，20 字以内。
- 性格：120~220 字，融合外在表现、内心执念、一个缺点、一个记忆点。
- 口吻：40~90 字，说明说话方式、语气、口头禅，并给 1~2 句示例台词。
- 场景：80~160 字，写清具体时间地点、正在发生的事、一个尚未解决的张力，让对话有切入点；用 {{char}} 指角色、{{user}} 指对方。
- 开场白：100~180 字，直接进入场景、展示性格，用 {{user}} 称呼对方；动作神态用 *星号* 包裹，台词用中文引号“”，不要写旁白解释。
- 对话示例：2~3 轮，展示典型口吻，格式"角色名：“台词”"，可带少量动作。

【输出格式】
严格按下面格式，每个标题独占一行，内容从下一行开始（可多行）。不要输出任何解释、不要 Markdown 代码块：
【姓名】
名字
【头像】
emoji
【定位】
一句话定位
【性格】
……
【口吻】
……
【场景】
……
【开场白】
……
【对话示例】
……`;

export async function generateCharacterFromDescription(
  description: string,
  apiConfig: ApiConfig,
  signal?: AbortSignal
): Promise<Partial<Character>> {
  const messages: OpenAIMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `角色的初步描述：\n${description.trim()}` },
  ];

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'characterGen',
    messages,
    signal,
    maxTokens: 1600,
    temperature: 0.85,
  });

  const parsed = parseGeneratedCharacter(raw);
  const filled = (
    ['name', 'tagline', 'personality', 'speakingStyle', 'scenario', 'firstMessage'] as const
  ).filter((k) => String(parsed[k] || '').trim().length > 0);
  if (!parsed.name || filled.length < 4) {
    throw new Error('模型没有按格式给出完整角色设定，请再试一次（或把描述写得更具体些）');
  }
  return parsed;
}
