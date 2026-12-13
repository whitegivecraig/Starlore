import type { ApiConfig, Character, VoiceProfile, Worldbook } from '../types/index.ts';
import { isLocalBaseUrl } from './llmClient.ts';
import { requestTaskChatCompletion, resolveSidecarApiConfig } from './sidecarClient.ts';
import { buildImagePrompt, sceneTextForImage } from './mediaClient.ts';

/**
 * 媒体导演：生图和朗读都不该由用户手动拼提示词，而是让软件先读懂角色卡与当前剧情，
 * 再决定「这个人长什么样、该怎么拍」「这个人该用什么声音、怎么念」。
 *
 * 两条链路都遵循同一个原则：
 *   1. 先用文本模型「导」一次（便宜、可控），拿结构化结果；
 *   2. 模型不可用 / 调用失败时，退回关键词规则，保证功能永远不哑火。
 */

/* ── 角色卡指纹：卡片改了，缓存自动失效 ─────────────────── */

export function characterSignature(c: Character): string {
  const raw = [c.name, c.tagline, c.personality, c.speakingStyle, c.appearance]
    .map((s) => (s || '').trim())
    .join('|');
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function hasDirectorCredentials(cfg: ApiConfig): boolean {
  return !!(cfg.apiKey.trim() || isLocalBaseUrl(cfg.baseUrl)) && !!cfg.model.trim();
}

/** 没有 Key 又不是本地服务时，别发注定 401 的请求，直接用规则兜底；同时检查旁路小模型配置 */
export function canUseDirectorModel(apiConfig: ApiConfig): boolean {
  const { config: sidecar } = resolveSidecarApiConfig(apiConfig, 'mediaDirector');
  return hasDirectorCredentials(sidecar) || hasDirectorCredentials(apiConfig);
}

/* ── 声音画像 ───────────────────────────────────────────── */

/** 接口音色表：给模型一个可选范围，避免它编出不存在的音色名 */
const VOICE_MENU = [
  'alloy（中性，平稳均衡，适合旁白感）',
  'echo（男声，温和沉稳）',
  'fable（中性偏叙事，略带英伦腔）',
  'onyx（男声，低沉厚重，适合年长或压迫感）',
  'nova（女声，清亮年轻）',
  'shimmer（女声，柔和轻软）',
  'coral（女声，明亮活泼）',
  'verse（男声，明亮有表现力）',
  'ballad（男声，柔和带感情）',
  'ash（中性，偏低略沙哑）',
  'sage（女声，成熟冷静）',
];

const VOICE_NAMES = VOICE_MENU.map((v) => v.split('（')[0]);

const GENDERS = ['male', 'female', 'neutral'] as const;
const AGES = ['child', 'teen', 'young', 'middle', 'old'] as const;

type Gender = VoiceProfile['gender'];
type Age = VoiceProfile['age'];

/** 关键词 → 音色/语速/画像。模型没连上时的兜底，也用来给模型的结果做校验 */
const VOICE_RULES: Array<{
  test: RegExp;
  voice: string;
  speed: number;
  gender: Gender;
  age: Age;
  tone: string;
}> = [
  { test: /(孩童|小孩|少年|正太|萝莉|稚气|童声)/, voice: 'fable', speed: 1.06, gender: 'neutral', age: 'child', tone: '声音偏稚嫩清亮，语速稍快，句尾带着跳动的情绪' },
  { test: /(苍老|年迈|耄耋|老人|老者|沙哑|沧桑)/, voice: 'onyx', speed: 0.86, gender: 'male', age: 'old', tone: '声音低沉沙哑，语速缓慢，尾音下沉，像被时间磨过' },
  { test: /(低沉|磁性|厚重|压迫|威严|冷硬|粗粝)/, voice: 'onyx', speed: 0.92, gender: 'male', age: 'middle', tone: '声音低而稳，吐字沉着，音量不大但有分量' },
  { test: /(清冷|冷淡|疏离|淡漠|冷静|理智|克制)/, voice: 'sage', speed: 0.96, gender: 'female', age: 'young', tone: '语调平稳偏冷，起伏很小，停顿干净，不带多余情绪' },
  { test: /(温柔|柔和|轻软|软糯|温吞|细腻|体贴)/, voice: 'shimmer', speed: 0.94, gender: 'female', age: 'young', tone: '声音轻柔，语速偏慢，句尾微微上扬，带一点笑意' },
  { test: /(活泼|元气|俏皮|明朗|跳脱|开朗|爽快)/, voice: 'coral', speed: 1.1, gender: 'female', age: 'young', tone: '声音明亮，节奏轻快，情绪外放，尾音干脆' },
  { test: /(少年|青年男|少年感|清朗)/, voice: 'verse', speed: 1.02, gender: 'male', age: 'teen', tone: '声音清亮有弹性，语速中等偏快，情绪来得直接' },
  { test: /(成熟|稳重|可靠|从容|优雅)/, voice: 'ballad', speed: 0.95, gender: 'male', age: 'middle', tone: '声音温厚，节奏从容，把话说得很稳' },
];

export function heuristicVoiceProfile(c: Character): VoiceProfile {
  const text = [c.speakingStyle, c.personality, c.tagline, c.appearance, c.name]
    .filter(Boolean)
    .join(' ');
  const hit = VOICE_RULES.find((rule) => rule.test.test(text));
  const direction =
    (hit ? hit.tone : '声音自然，语速中等，语气随剧情起伏') +
    (c.speakingStyle ? `；说话方式：${c.speakingStyle.trim().slice(0, 60)}` : '');
  return {
    voice: hit?.voice ?? 'alloy',
    speed: hit?.speed ?? 1,
    gender: hit?.gender ?? 'neutral',
    age: hit?.age ?? 'young',
    direction,
    source: 'rule',
    key: characterSignature(c),
    createdAt: Date.now(),
  };
}

function clampSpeed(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1.5, Math.max(0.7, Math.round(n * 100) / 100));
}

/**
 * 读角色卡推断声音：性别年龄 → 音色、语速、演绎提示。
 * 失败时静默退回关键词规则，不打断朗读。
 */
export async function inferVoiceProfile(
  character: Character,
  apiConfig: ApiConfig
): Promise<VoiceProfile> {
  const fallback = heuristicVoiceProfile(character);
  if (!canUseDirectorModel(apiConfig)) return fallback;

  const card = [
    `姓名：${character.name}`,
    character.tagline && `定位：${character.tagline}`,
    character.personality && `性格：${character.personality}`,
    character.speakingStyle && `说话方式：${character.speakingStyle}`,
    character.appearance && `外貌气质：${character.appearance}`,
    character.scenario && `所处场景：${character.scenario}`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const raw = await requestTaskChatCompletion({
      apiConfig,
      task: 'mediaDirector',
      temperature: 0.4,
      maxTokens: 400,
      messages: [
        {
          role: 'system',
          content:
            '你是配音导演。读角色卡，判断这个角色真正该用什么声音说话，然后从给定音色表里挑最接近的一个。\n' +
            `可选音色：\n${VOICE_MENU.join('\n')}\n\n` +
            '判断依据：性别、年龄感、音色质感（清亮/沙哑/低沉/柔和）、语速快慢、情绪底色。\n' +
            '只输出一个 JSON 对象，不要解释、不要代码块：\n' +
            '{"voice":"音色名","speed":0.95,"gender":"male|female|neutral","age":"child|teen|young|middle|old",' +
            '"direction":"给配音演员的演绎提示，40~60字，写清音色质感、语速、口音或习惯、情绪底色"}',
        },
        { role: 'user', content: card },
      ],
    });

    const parsed = parseJsonObject(raw);
    if (!parsed) return fallback;

    const voice = String(parsed.voice ?? '').trim().toLowerCase();
    const gender = GENDERS.includes(parsed.gender as Gender)
      ? (parsed.gender as Gender)
      : fallback.gender;
    const age = AGES.includes(parsed.age as Age) ? (parsed.age as Age) : fallback.age;
    const direction = String(parsed.direction ?? '').trim();

    return {
      voice: VOICE_NAMES.includes(voice) ? voice : fallback.voice,
      speed: clampSpeed(parsed.speed, fallback.speed),
      gender,
      age,
      direction: direction || fallback.direction,
      source: 'llm',
      key: characterSignature(character),
      createdAt: Date.now(),
    };
  } catch {
    return fallback;
  }
}

/* ── 画面分镜 ───────────────────────────────────────────── */

export type SceneSize = 'square' | 'portrait' | 'landscape';

export interface SceneDirection {
  prompt: string;
  size: SceneSize;
  /** 景别，界面上给个一句提示，让用户知道 AI 想怎么拍 */
  shot: string;
  source: 'llm' | 'fallback';
}

const SIZE_PIXELS: Record<SceneSize, string> = {
  square: '1024x1024',
  portrait: '832x1216',
  landscape: '1216x832',
};

export function sizeToPixels(size: SceneSize): string {
  return SIZE_PIXELS[size] ?? SIZE_PIXELS.square;
}

function normalizeSize(value: unknown): SceneSize {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'portrait' || v === 'landscape' || v === 'square') return v;
  return 'square';
}

/** 分镜结果按「角色卡 + 正文 + 画风」缓存，来回开关弹窗不重复烧 token */
const SCENE_CACHE = new Map<string, SceneDirection>();
const SCENE_CACHE_MAX = 24;

function cacheGet(key: string): SceneDirection | undefined {
  const hit = SCENE_CACHE.get(key);
  if (hit) {
    // 命中后挪到最后，保持 LRU 顺序
    SCENE_CACHE.delete(key);
    SCENE_CACHE.set(key, hit);
  }
  return hit;
}

function cacheSet(key: string, value: SceneDirection) {
  SCENE_CACHE.set(key, value);
  while (SCENE_CACHE.size > SCENE_CACHE_MAX) {
    const oldest = SCENE_CACHE.keys().next().value;
    if (!oldest) break;
    SCENE_CACHE.delete(oldest);
  }
}

function worldbookBrief(worldbook?: Worldbook | null, text?: string): string {
  if (!worldbook) return '';
  const parts: string[] = [];
  if (worldbook.globalLore) parts.push(worldbook.globalLore.trim().slice(0, 260));
  const body = text || '';
  const matched = worldbook.entries.filter(
    (e) => e.enabled && (e.alwaysActive || e.keywords.some((k) => k && body.includes(k)))
  );
  matched.slice(0, 3).forEach((e) => parts.push(`${e.title}：${e.content.trim().slice(0, 140)}`));
  return parts.join('\n');
}

export interface SceneRequest {
  character: Character;
  /** 这条回复的正文 */
  text: string;
  /** 上一条的结尾，帮模型理解「此刻」的上下文 */
  previousText?: string;
  worldbook?: Worldbook | null;
  stylePrompt?: string;
  apiConfig: ApiConfig;
  /** 忽略缓存重新分镜（用户点「重新分镜」时用） */
  fresh?: boolean;
}

/**
 * 把一段剧情「拍」成画面：先判断景别与构图，再写出生图提示词。
 * 对话多就拍说话的人，环境描写多就拍空镜——这个判断交给模型，别让用户自己选。
 */
export async function directSceneImage(req: SceneRequest): Promise<SceneDirection> {
  const { character, apiConfig, stylePrompt } = req;
  const scene = sceneTextForImage(req.text, 700);
  const style = (stylePrompt || '').trim();
  const cacheKey = [
    characterSignature(character),
    style,
    scene.slice(0, 120),
    scene.length,
  ].join('#');

  const cached = req.fresh ? undefined : cacheGet(cacheKey);
  if (cached) return cached;

  const fallback = (): SceneDirection => ({
    prompt: buildImagePrompt({
      subject: {
        name: character.name,
        description: [character.appearance, character.tagline, character.personality]
          .filter(Boolean)
          .join('；'),
      },
      scene: sceneTextForImage(req.text),
      stylePrompt: style,
    }),
    size: 'square',
    shot: '中景',
    source: 'fallback',
  });

  if (!canUseDirectorModel(apiConfig)) return fallback();

  const card = [
    `姓名：${character.name}`,
    character.appearance && `外貌与穿着：${character.appearance}`,
    character.personality && `性格气质：${character.personality}`,
    character.tagline && `身份定位：${character.tagline}`,
  ]
    .filter(Boolean)
    .join('\n');
  const lore = worldbookBrief(req.worldbook, req.text);
  const prev = sceneTextForImage(req.previousText || '', 220);

  try {
    const raw = await requestTaskChatCompletion({
      apiConfig,
      task: 'mediaDirector',
      temperature: 0.8,
      maxTokens: 500,
      messages: [
        {
          role: 'system',
          content:
            '你是影视分镜师，同时精通文生图提示词。读角色卡和这段剧情，判断「这一格该拍什么」，再写成可直接生图的提示词。\n\n' +
            '判断规则：\n' +
            '1. 以对话为主、没有场景变化 → 拍说话的人，近景或中景，抓住这句话对应的神情和动作。\n' +
            '2. 正文主要在描写环境、没有人物动作 → 拍空镜（只拍场景），用环境讲气氛。\n' +
            '3. 出现了两个以上人物在同一空间互动 → 中景或全景，把人放进同一个画面。\n' +
            '4. 有明确的动作或位置变化 → 跟着动作拍，写清姿态与朝向。\n\n' +
            '提示词要求：中文，90~160 字，一段话不分点；必须写到「谁（外貌特征与穿着）在哪（环境细节）做什么（动作神态）」+' +
            '光线与色调；只写画面里看得见的东西，不要出现「这张图」「画面中」「请生成」这类指令词，不要加解释。\n\n' +
            '只输出一个 JSON 对象，不要代码块：\n' +
            '{"shot":"特写|近景|中景|全景|空镜","size":"portrait|square|landscape","prompt":"提示词"}\n' +
            'size 怎么选：单人半身或特写→portrait；双人同框、开阔环境→landscape；对称构图、静物特写→square。',
        },
        {
          role: 'user',
          content: [
            `【角色卡】\n${card}`,
            lore && `【世界观】\n${lore}`,
            prev && `【上一段】\n${prev}`,
            `【这一段剧情】\n${scene}`,
            style && `【统一画风】\n${style}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
    });

    const parsed = parseJsonObject(raw);
    const prompt = String(parsed?.prompt ?? '').trim();
    if (!prompt) return fallback();

    const result: SceneDirection = {
      prompt: style ? `${style}。${prompt}` : prompt,
      size: normalizeSize(parsed?.size),
      shot: String(parsed?.shot ?? '中景').trim() || '中景',
      source: 'llm',
    };
    cacheSet(cacheKey, result);
    return result;
  } catch {
    return fallback();
  }
}

/** 角色立绘图：和场景图不是一回事，要的是「设定稿」而不是「剧照」 */
export async function directPortrait(req: {
  character: Character;
  stylePrompt?: string;
  apiConfig: ApiConfig;
}): Promise<SceneDirection> {
  const { character, apiConfig } = req;
  const style = (req.stylePrompt || '').trim();
  const fallback: SceneDirection = {
    prompt: buildImagePrompt({
      subject: {
        name: character.name,
        description: [character.appearance, character.tagline, character.personality]
          .filter(Boolean)
          .join('；'),
      },
      scene: '半身肖像立绘，四分之三侧脸，背景柔和虚化，神情与人物性格一致',
      stylePrompt: style,
    }),
    size: 'portrait',
    shot: '半身立绘',
    source: 'fallback',
  };
  if (!canUseDirectorModel(apiConfig)) return fallback;

  const card = [
    `姓名：${character.name}`,
    character.appearance && `外貌与穿着：${character.appearance}`,
    character.personality && `性格气质：${character.personality}`,
    character.tagline && `身份定位：${character.tagline}`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const raw = await requestTaskChatCompletion({
      apiConfig,
      task: 'mediaDirector',
      temperature: 0.7,
      maxTokens: 400,
      messages: [
        {
          role: 'system',
          content:
            '你是角色设定画师。读角色卡，写一段生成「角色立绘」的中文提示词。\n' +
            '要求：半身像、四分之三侧脸、视线看向镜头外、干净柔和的纯色或虚化背景、' +
            '写清发型发色、瞳色、五官气质、服装与配饰细节、姿态；光线柔和均匀，突出人物性格。\n' +
            '90~140 字，一段话不分点，只写画面里看得见的东西，不要解释、不要代码块。',
        },
        { role: 'user', content: [card, style && `统一画风：${style}`].filter(Boolean).join('\n\n') },
      ],
    });
    const prompt = raw.trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '');
    if (!prompt) return fallback;
    return {
      prompt: style ? `${style}。${prompt}` : prompt,
      size: 'portrait',
      shot: '半身立绘',
      source: 'llm',
    };
  } catch {
    return fallback;
  }
}

/* ── 工具 ───────────────────────────────────────────────── */

/** 模型有时会包一层 ```json，所以只取第一个 { 到最后一个 } */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(raw.slice(start, end + 1));
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
