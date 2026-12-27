import type { Character, Worldbook, WorldbookEntry } from '../types/index.ts';
import type { TextRule } from './regexRules.ts';

/**
 * 导出标准 SillyTavern / TavernAI 角色卡（V2/V3 兼容 JSON 与 PNG）
 *
 * - JSON：默认输出 chara_card_v2 结构，传 `{ specVersion: 'v3' }` 时输出 chara_card_v3（spec_version: '3.0'）；
 * - PNG：将角色头像渲染为 PNG 后，在 IEND 前注入 `chara`（V2）与 `ccv3`（V3）两个 tEXt 块，
 *   可被 SillyTavern / RisuAI / Chub 及本应用无损识别。
 */

export interface CardExportOptions {
  /** 导出规格版本，默认 'v2'（向后兼容）；'v3' 输出 chara_card_v3 / spec_version: '3.0' */
  specVersion?: 'v2' | 'v3';
  /** 可选附加文本规则，将映射为 data.extensions.regex_scripts（保留原始 flags 与 placement 最小子集） */
  regexScripts?: TextRule[];
}

const VALID_REGEX_PLACEMENTS = new Set([0, 1, 2, 3, 5, 6]);

function normalizeRegexScriptFlags(rawFlags: string): string {
  const seen = new Set<string>();
  for (const ch of rawFlags) {
    if ('dgimsuvy'.includes(ch)) seen.add(ch);
  }
  if (seen.has('u') && seen.has('v')) seen.delete('v');
  return [...seen].join('');
}

function formatExportFindRegex(findRaw: string, fallbackFlags?: unknown, isRegex?: unknown): string {
  const trimmed = findRaw.trim();
  const match = /^\/([\s\S]+)\/([dgimsuvy]*)$/.exec(trimmed);
  if (match) return `/${match[1]}/${normalizeRegexScriptFlags(match[2])}`;
  if (typeof fallbackFlags === 'string' && fallbackFlags.trim() && isRegex !== false) {
    return `/${trimmed}/${normalizeRegexScriptFlags(fallbackFlags)}`;
  }
  return trimmed;
}

function filterRegexPlacement(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item === 'number' && Number.isInteger(item) && VALID_REGEX_PLACEMENTS.has(item) && !out.includes(item)) {
      out.push(item);
    }
  }
  return out.length > 0 ? out : undefined;
}

function normalizeExtensionsForExport(
  extRaw: Record<string, unknown>,
  extraRules?: TextRule[]
): Record<string, unknown> {
  const hasRawScripts = Array.isArray(extRaw.regex_scripts);
  const hasExtraRules = Array.isArray(extraRules) && extraRules.length > 0;
  if (!hasRawScripts && !hasExtraRules) return extRaw;

  const scripts: unknown[] = [];
  if (hasRawScripts) {
    for (const item of extRaw.regex_scripts as unknown[]) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        scripts.push(item);
        continue;
      }
      const script = item as Record<string, unknown>;
      const next: Record<string, unknown> = { ...script };
      if (typeof script.findRegex === 'string' && script.findRegex.trim()) {
        next.findRegex = formatExportFindRegex(script.findRegex, script.flags, script.isRegex);
      }
      const placement = filterRegexPlacement(script.placement);
      if (placement) next.placement = placement;
      else if ('placement' in next) delete next.placement;
      scripts.push(next);
    }
  } else if (hasExtraRules) {
    for (const rule of extraRules) {
      if (!rule.find.trim()) continue;
      scripts.push({
        scriptName: rule.name,
        findRegex: formatExportFindRegex(rule.find, rule.flags, rule.isRegex),
        replaceString: rule.replace,
        disabled: !rule.enabled,
        placement: [2],
      });
    }
  }

  return { ...extRaw, regex_scripts: scripts };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function worldbookToCharacterBook(worldbook: Worldbook | undefined) {
  if (!worldbook || worldbook.entries.length === 0) return undefined;
  return {
    name: worldbook.name,
    description: worldbook.description || '',
    entries: worldbook.entries.map((entry: WorldbookEntry, index: number) => {
      const logicMap: Record<NonNullable<WorldbookEntry['logicMode']>, number> = {
        and_any: 0,
        not_all: 1,
        not_any: 2,
        and_all: 3,
      };
      const roleMap: Record<NonNullable<WorldbookEntry['role']>, number> = {
        system: 0,
        user: 1,
        assistant: 2,
      };
      const rawEntry = entry as WorldbookEntry & {
        case_sensitive?: boolean;
        match_whole_words?: boolean;
        group?: string;
        tavernExtensions?: {
          case_sensitive?: boolean;
          match_whole_words?: boolean;
          group?: string;
        };
      };
      const cs = rawEntry.case_sensitive ?? rawEntry.tavernExtensions?.case_sensitive;
      const mww = rawEntry.match_whole_words ?? rawEntry.tavernExtensions?.match_whole_words;
      const grp = (rawEntry.group ?? rawEntry.tavernExtensions?.group ?? '').trim();
      return {
        id: index,
        keys: entry.useRegex
          ? entry.keywords.map((k) => (/^\/.+\/[dgimsuvy]*$/.test(k) ? k : `/${k}/i`))
          : entry.keywords,
        secondary_keys: entry.secondaryKeywords ?? [],
        selectiveLogic: entry.logicMode ? logicMap[entry.logicMode] : 0,
        content: entry.content,
        enabled: entry.enabled,
        insertion_order: entry.order ?? 100,
        constant: entry.alwaysActive,
        name: entry.title,
        comment: entry.title,
        use_regex: Boolean(entry.useRegex),
        scan_depth: entry.scanDepth ?? 0,
        probability: entry.probability ?? 100,
        recursive: Boolean(entry.recursive),
        position: entry.position === 'at_depth' ? 4 : 0,
        ...(typeof cs === 'boolean' ? { case_sensitive: cs } : {}),
        ...(typeof mww === 'boolean' ? { match_whole_words: mww } : {}),
        ...(grp ? { group: grp } : {}),
        extensions: {
          probability: entry.probability ?? 100,
          sticky: entry.sticky ?? 0,
          cooldown: entry.cooldown ?? 0,
          delay: entry.delay ?? 0,
          position: entry.position === 'at_depth' ? 4 : 0,
          depth: entry.depth ?? 4,
          role: entry.role ? roleMap[entry.role] : 0,
          ...(typeof cs === 'boolean' ? { case_sensitive: cs } : {}),
          ...(typeof mww === 'boolean' ? { match_whole_words: mww } : {}),
          ...(grp ? { group: grp } : {}),
        },
      };
    }),
  };
}

export function buildTavernCardPayload(
  character: Character,
  worldbook?: Worldbook,
  spec: 'chara_card_v2' | 'chara_card_v3' = 'chara_card_v2',
  options?: Pick<CardExportOptions, 'regexScripts'>
): Record<string, unknown> {
  const descriptionParts = [character.tagline, character.personality, character.appearance ? `外貌：${character.appearance}` : '']
    .map((s) => s.trim())
    .filter(Boolean);
  const characterBook = worldbookToCharacterBook(worldbook);

  const extRaw = character.tavernExtensions ?? {};
  const extensions = normalizeExtensionsForExport(extRaw, options?.regexScripts);
  const groupOnlyGreetings = Array.isArray(extRaw.group_only_greetings)
    ? extRaw.group_only_greetings.filter((g): g is string => typeof g === 'string' && !!g.trim())
    : [];
  const spriteMap = character.emotionAvatars;
  const v3Assets =
    spec === 'chara_card_v3' && spriteMap
      ? Object.entries(spriteMap)
          .filter(([, uri]) => typeof uri === 'string' && !!uri.trim())
          .map(([emotion, uri]) => {
            const clean = uri!.trim();
            return {
              type: 'emotion',
              name: emotion,
              uri: clean,
              ext: clean.includes('image/webp') ? 'webp' : clean.includes('image/jpeg') ? 'jpg' : 'png',
            };
          })
      : [];

  const data: Record<string, unknown> = {
    name: character.name,
    description: descriptionParts.join('\n\n'),
    personality: character.speakingStyle ? `说话风格：${character.speakingStyle}` : '',
    scenario: character.scenario || '',
    first_mes: character.firstMessage || '',
    mes_example: character.exampleDialogue || '',
    creator_notes: character.creatorNotes || '',
    system_prompt: character.systemPrompt || '',
    post_history_instructions: character.authorNote || '',
    alternate_greetings: character.alternateGreetings ?? [],
    tags: character.tags ?? [],
    creator: '星语剧场 (textai)',
    character_version: '1.0',
    extensions,
    ...(spec === 'chara_card_v3' && groupOnlyGreetings.length > 0
      ? { group_only_greetings: groupOnlyGreetings }
      : {}),
    ...(v3Assets.length > 0 ? { assets: v3Assets } : {}),
    ...(characterBook ? { character_book: characterBook } : {}),
  };

  return {
    spec,
    spec_version: spec === 'chara_card_v3' ? '3.0' : '2.0',
    data,
  };
}

export function exportTavernCardJson(
  character: Character,
  worldbook?: Worldbook,
  options?: CardExportOptions
): string {
  const spec = options?.specVersion === 'v3' ? 'chara_card_v3' : 'chara_card_v2';
  return JSON.stringify(buildTavernCardPayload(character, worldbook, spec, options), null, 2);
}

/* ── PNG 编码与 tEXt 块注入 ──────────────────────────────── */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeTextChunk(keyword: string, text: string): Uint8Array {
  const encoder = new TextEncoder();
  const keyBytes = encoder.encode(keyword);
  const textBytes = encoder.encode(text);
  const dataLen = keyBytes.length + 1 + textBytes.length;

  const chunk = new Uint8Array(12 + dataLen);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataLen, false);
  chunk.set([0x74, 0x45, 0x58, 0x74], 4); // 'tEXt'
  chunk.set(keyBytes, 8);
  chunk[8 + keyBytes.length] = 0; // null separator
  chunk.set(textBytes, 8 + keyBytes.length + 1);

  const crcVal = crc32(chunk.subarray(4, 8 + dataLen));
  view.setUint32(8 + dataLen, crcVal, false);
  return chunk;
}

function injectPngTextChunks(
  pngBuffer: ArrayBuffer,
  entries: Array<{ keyword: string; text: string }>
): Blob {
  const src = new Uint8Array(pngBuffer);
  // 查找 IEND 块起点（从末尾倒数 12 字节或遍历块）
  let pos = 8;
  let iendOffset = src.length - 12;
  const view = new DataView(pngBuffer);
  while (pos + 12 <= src.length) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(src[pos + 4], src[pos + 5], src[pos + 6], src[pos + 7]);
    if (type === 'IEND') {
      iendOffset = pos;
      break;
    }
    pos += 12 + len;
  }

  const chunks = entries.map((e) => makeTextChunk(e.keyword, e.text));
  const extraLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(src.length + extraLen);

  out.set(src.subarray(0, iendOffset), 0);
  let cursor = iendOffset;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  out.set(src.subarray(iendOffset), cursor);

  return new Blob([out], { type: 'image/png' });
}

async function renderAvatarToPngBuffer(character: Character): Promise<ArrayBuffer> {
  const avatar = (character.avatar || '').trim();
  const isImage = avatar.startsWith('data:image/') || /^https?:\/\//i.test(avatar);

  if (isImage) {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('avatar load failed'));
        el.src = avatar;
      });
      const maxEdge = 768;
      const longest = Math.max(img.width, img.height, 1);
      const scale = longest > maxEdge ? maxEdge / longest : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
        if (blob) return await blob.arrayBuffer();
      }
    } catch {
      /* 图片跨域或加载失败时退回绘制文字卡片 */
    }
  }

  // Emoji / 文字头像：绘制一张 512x768 角色卡封面
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 768;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 导出 PNG');

  const grad = ctx.createLinearGradient(0, 0, 512, 768);
  grad.addColorStop(0, '#1e1b4b');
  grad.addColorStop(1, '#312e81');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 768);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '140px sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(avatar && !isImage ? avatar : '🌟', 256, 300);

  ctx.font = 'bold 36px sans-serif';
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(character.name.slice(0, 14), 256, 470);

  if (character.tagline) {
    ctx.font = '20px sans-serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(character.tagline.slice(0, 22), 256, 525);
  }

  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!blob) throw new Error('生成 PNG 失败');
  return await blob.arrayBuffer();
}

export async function exportTavernCardPng(
  character: Character,
  worldbook?: Worldbook
): Promise<Blob> {
  const pngBuffer = await renderAvatarToPngBuffer(character);
  const v2Json = JSON.stringify(buildTavernCardPayload(character, worldbook, 'chara_card_v2'));
  const v3Json = JSON.stringify(buildTavernCardPayload(character, worldbook, 'chara_card_v3'));
  return injectPngTextChunks(pngBuffer, [
    { keyword: 'chara', text: encodeUtf8Base64(v2Json) },
    { keyword: 'ccv3', text: encodeUtf8Base64(v3Json) },
  ]);
}
