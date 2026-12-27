import type { ApiConfig, ImageGenConfig, MessageImage } from '../types/index.ts';
import { requestTaskChatCompletion } from './sidecarClient.ts';
import { blobToDataUrl, compressDataUrl } from './imageTools.ts';
import { readErrorDetail, resolveEndpoint } from './mediaHttp.ts';
import {
  DEFAULT_IMAGE_STRIP_RULES,
  buildImageRequestSpec,
  detectVendor,
  findStripField,
} from './mediaProviders.ts';
import { normalizeRelayBaseUrl } from './llmModels.ts';
import { nativeFetch } from './nativeHttp.ts';

/** 入库时的图片最长边：768 的 JPEG 大约 70~120KB，塞进 localStorage 才不至于一次几张就爆配额 */
const DEFAULT_MAX_EDGE = 768;

const shrinkDataUrl = compressDataUrl;

export function imageReady(image: ImageGenConfig): boolean {
  return !!image.model.trim();
}

/** 各家支持的尺寸不一样：把界面上的「竖/横构图」映射成模型认的值 */
function adjustSize(size: string, model: string): string {
  const m = model.toLowerCase();
  const [w, h] = size.split('x').map((n) => parseInt(n, 10));
  if (!w || !h) return size;
  const portrait = h > w;
  const landscape = w > h;
  if (m.includes('dall-e-3')) {
    return portrait ? '1024x1792' : landscape ? '1792x1024' : '1024x1024';
  }
  if (m.includes('gpt-image')) {
    return portrait ? '1024x1536' : landscape ? '1536x1024' : '1024x1024';
  }
  if (m.includes('kolors')) {
    return portrait ? '960x1280' : landscape ? '1280x960' : '1024x1024';
  }
  if (m.includes('cogview')) {
    return portrait ? '768x1344' : landscape ? '1344x768' : '1024x1024';
  }
  return size;
}

export async function generateImage(opts: {
  image: ImageGenConfig;
  apiConfig: ApiConfig;
  prompt: string;
  size?: string;
  signal?: AbortSignal;
}): Promise<MessageImage> {
  const { image, apiConfig, signal } = opts;
  const prompt = opts.prompt.trim();
  if (!prompt) throw new Error('提示词不能为空');

  const model = image.model.trim();
  if (!model) {
    throw new Error('还没选生图模型：到「设置 → 模型与引擎 → 生图与语音」先选供应商，再从下拉里挑一个模型');
  }

  const { baseUrl: rawBaseUrl, apiKey } = resolveEndpoint(image, apiConfig);
  const baseUrl = normalizeRelayBaseUrl(rawBaseUrl) || rawBaseUrl;
  const size = adjustSize(opts.size || image.size || '1024x1024', model);
  const vendor = detectVendor(baseUrl);
  const spec = buildImageRequestSpec({ baseUrl, apiKey, model, prompt, size, vendor });
  const payload: Record<string, unknown> = { ...spec.body };
  const stripRules = spec.stripRules ?? DEFAULT_IMAGE_STRIP_RULES;
  const maxAttempts = Math.max(3, stripRules.length + 1);

  let res: Response | null = null;
  let lastErrorDetail = '';
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    res = await nativeFetch(spec.url, {
      method: 'POST',
      headers: spec.headers,
      signal,
      body: JSON.stringify(payload),
    });
    if (res.ok) break;

    const detail = await readErrorDetail(res);
    lastErrorDetail = detail;
    const stripField = findStripField(res.status, detail, payload, stripRules);
    if (stripField) {
      delete payload[stripField];
      continue;
    }
    throw new Error(`生图请求失败 (${res.status})：${detail}`);
  }

  if (!res || !res.ok) {
    throw new Error(
      lastErrorDetail
        ? `生图请求失败 (${res?.status ?? 400})：${lastErrorDetail}`
        : '生图请求失败：接口没有返回结果'
    );
  }

  const data = await res.json();
  const first = data?.data?.[0] ?? data?.images?.[0] ?? data?.result?.images?.[0];
  let url = '';
  if (typeof first === 'string') {
    url = /^https?:\/\//.test(first) ? first : `data:image/png;base64,${first}`;
  } else if (first) {
    const b64 = first.b64_json || first.image || first.b64 || '';
    if (b64) url = String(b64).startsWith('data:') ? String(b64) : `data:image/png;base64,${b64}`;
    else if (typeof first.url === 'string') url = first.url;
  }
  if (!url) {
    throw new Error('接口返回里没有图片数据（预期 data[0].b64_json 或 data[0].url）');
  }

  if (/^https?:\/\//.test(url)) {
    try {
      const imgRes = await nativeFetch(url, { signal });
      if (imgRes.ok) url = await blobToDataUrl(await imgRes.blob());
    } catch {
      // 跨域取不到就保留原链接，至少能显示
    }
  }

  url = await shrinkDataUrl(url, image.maxEdge && image.maxEdge > 128 ? image.maxEdge : DEFAULT_MAX_EDGE);

  return {
    url,
    prompt,
    size,
    model,
    createdAt: Date.now(),
  };
}

/** 把一条消息里的正文收成适合画图的场景描述 */
export function sceneTextForImage(content: string, max = 260): string {
  return content
    .replace(/【[^】]*】/g, ' ')
    .replace(/\*+/g, '')
    .replace(/^[\s>#-]+/gm, '')
    .replace(/[“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function buildImagePrompt(params: {
  subject: { name: string; description: string };
  scene?: string;
  stylePrompt?: string;
}): string {
  const lines: string[] = [];
  const style = params.stylePrompt?.trim();
  if (style) lines.push(`画面风格：${style}`);
  lines.push(
    `主体：${params.subject.name}${params.subject.description ? ` —— ${params.subject.description}` : ''}`
  );
  if (params.scene) lines.push(`场景与动作：${params.scene}`);
  lines.push(
    '构图要求：人物特征、服装与场景保持一致，环境与人物融合，情绪贴合剧情，画面中不要出现文字、字幕、水印或边框。'
  );
  return lines.join('\n');
}

/** 让当前文本模型把草稿润色成更像样的生图提示词 */
export async function polishImagePrompt(draft: string, apiConfig: ApiConfig): Promise<string> {
  const out = await requestTaskChatCompletion({
    apiConfig,
    task: 'mediaDirector',
    messages: [
      {
        role: 'system',
        content:
          '你是文生图提示词工程师。把用户给出的画面描述改写成一段更适合文生图模型的提示词：' +
          '保留人物外貌、服装、动作、场景、光线、镜头与情绪，补上缺失但合理的细节；' +
          '如果描述是中文且模型更适配英文，就用英文写，反之保持中文。' +
          '只输出提示词本身，不要解释、不要引号、不要分点。',
      },
      { role: 'user', content: draft },
    ],
    maxTokens: 420,
    temperature: 0.7,
  });
  return out.trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '');
}

/** 估算本地已存配图占用的字节数（base64 约为原文的 3/4） */
export function estimateImageBytes(url: string): number {
  return Math.round((url?.length ?? 0) * 0.75);
}
