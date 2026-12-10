import type { ApiConfig, ChatMessage, ChatSession, UserPersona } from '../types/index.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';
import { buildImagePrompt } from './mediaClient.ts';
import { type SceneDirection } from './mediaDirector.ts';

export interface GeneratedPersonaDraft {
  name: string;
  avatar: string;
  description: string;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 根据一句话或一段描述生成新的用户身份面具草稿（落入编辑表单供用户确认）。
 */
export async function generatePersonaFromDescription(
  description: string,
  apiConfig: ApiConfig
): Promise<GeneratedPersonaDraft> {
  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'characterGen',
    temperature: 0.75,
    maxTokens: 700,
    messages: [
      {
        role: 'system',
        content:
          '你是角色扮演（RP）身份面具设计助手。用户会给你一段关于「我在剧情中扮演的身份」的描述，请整理成清晰、好用的用户面具。\n' +
          '只输出一个 JSON 对象，字段如下：\n' +
          '{\n' +
          '  "name": "面具名称或称呼（简短自然）",\n' +
          '  "avatar": "1个最贴合的 emoji",\n' +
          '  "description": "120~260字中文身份设定：包含外貌气质、职业/立场、性格习惯、随身物件或背景动机"\n' +
          '}\n' +
          '不要输出任何解释或 markdown 代码块以外的多余文字。',
      },
      { role: 'user', content: description.trim() },
    ],
  });

  const obj = parseJsonObject(raw);
  if (!obj) {
    throw new Error('模型返回格式不是有效 JSON，请重试或换个模型');
  }
  const name = String(obj.name ?? '').trim() || '新身份';
  const avatar = String(obj.avatar ?? '').trim() || '🎭';
  const desc = String(obj.description ?? '').trim() || description.trim();
  return { name, avatar, description: desc };
}

/**
 * 面具的 AI 优化：
 * 严格约束：绝对不修改用户的原始输入（persona.name 与 persona.description），
 * 只结合原始设定与近期剧情，生成/更新独立的补充档案 `aiNotes`。
 */
export async function refinePersonaNotes(params: {
  persona: UserPersona;
  apiConfig: ApiConfig;
  newMessages: ChatMessage[];
  session?: ChatSession;
  signal?: AbortSignal;
}): Promise<{ aiNotes: string | null }> {
  const { persona, apiConfig, newMessages, session, signal } = params;
  const dialogue = newMessages
    .slice(-24)
    .map((m) => {
      const speaker =
        m.role === 'user' ? persona.name : m.speakerId || session?.title || '角色';
      return `${speaker}：${m.content.slice(0, 320)}`;
    })
    .join('\n');

  const raw = await requestTaskChatCompletion({
    apiConfig,
    task: 'cardRefine',
    temperature: 0.45,
    maxTokens: 500,
    signal,
    messages: [
      {
        role: 'system',
        content:
          '你是剧情档案整理助手。请根据用户的「原始面具设定」与「近期剧情」，为该面具补充一段简练的「AI 剧情补充档案」。\n' +
          '重要规则：\n' +
          '1. 用户的原始设定绝对不能被改写、推翻或重复抄录；你只输出补充性的新信息（例如：剧情里新展现的习惯、当前处境、随身物品、与他人的关系进展、近期受伤/状态变化等）。\n' +
          '2. 如果近期没有值得补充的新细节，或现有补充已经足够，请返回空字符串 ""。\n' +
          '3. 只输出一个 JSON 对象：{"aiNotes": "补充内容（80~200字，中文）"}。',
      },
      {
        role: 'user',
        content: [
          `面具名称：${persona.name}`,
          `用户原始设定（只读参考，勿重复）：${persona.description || '（用户暂未填写）'}`,
          persona.aiNotes?.trim() ? `已有 AI 补充：${persona.aiNotes.trim()}` : '',
          dialogue ? `近期剧情：\n${dialogue}` : '（暂无剧情记录，可基于原始设定补足适合互动的行为习惯、外貌细节或随身物件提示）',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
  });

  const obj = parseJsonObject(raw);
  const nextNotes = obj
    ? String(obj.aiNotes ?? '').trim()
    : raw.trim().replace(/^```(?:json)?|```$/g, '').trim();

  if (!nextNotes || nextNotes === (persona.aiNotes ?? '').trim()) {
    return { aiNotes: null };
  }
  return { aiNotes: nextNotes };
}

/**
 * 为面具生成立绘/头像提示词（供 ImageStudio 使用）。
 */
export async function directPersonaPortrait(req: {
  persona: UserPersona;
  stylePrompt?: string;
  apiConfig: ApiConfig;
}): Promise<SceneDirection> {
  const { persona, apiConfig } = req;
  const style = (req.stylePrompt || '').trim();
  const combinedDesc = [persona.description, persona.aiNotes].filter(Boolean).join('；');
  const fallback: SceneDirection = {
    prompt: buildImagePrompt({
      subject: {
        name: persona.name,
        description: combinedDesc || '神秘而富有故事感的主角形象',
      },
      scene: '半身肖像立绘，四分之三侧脸，背景柔和虚化，神情自然贴合身份气质',
      stylePrompt: style,
    }),
    size: 'portrait',
    shot: '半身立绘',
    source: 'fallback',
  };

  if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) return fallback;

  try {
    const raw = await requestTaskChatCompletion({
      apiConfig,
      task: 'mediaDirector',
      temperature: 0.7,
      maxTokens: 350,
      messages: [
        {
          role: 'system',
          content:
            '你是角色设定画师。根据用户面具信息写一段生成「人物头像/半身立绘」的中文提示词。\n' +
            '要求：半身肖像、突出发型发色、五官气质、服装与配饰、柔和虚化背景，90~130字，一段话不分点，只写画面内容。',
        },
        {
          role: 'user',
          content: [
            `名称：${persona.name}`,
            persona.description && `原始设定：${persona.description}`,
            persona.aiNotes && `补充设定：${persona.aiNotes}`,
            style && `统一画风：${style}`,
          ]
            .filter(Boolean)
            .join('\n'),
        },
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
