import type { Character, Worldbook } from '../types/index.ts';
import type { StarlorePack } from './starlorePack.ts';
import {
  characterBookToWorldbook,
  parseTavernCardJson,
  type ImportedCharacter,
} from './cardImport.ts';

/**
 * 其它平台模组包适配层
 *
 * 工坊/订阅源里除了本应用导出的 .starlorepack，也允许直接装「别的平台适配过来的包」：
 * - SillyTavern / TavernAI / Chub 角色卡 JSON（V1 平铺、V2/V3 的 { spec, data }），含卡内 character_book
 * - 独立导出的 Lorebook / 角色书 JSON（entries 为数组或对象映射）
 *
 * 统一思路：先认出平台指纹 → 复用 cardImport 的字段映射 → 组装成标准 StarlorePack，
 * 后续安装、版本检测、lint 全部走既有链路，不再为外部格式单开分支。
 */

export interface AdaptedPackResult {
  pack: StarlorePack;
  warnings: string[];
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/* ── 平台指纹 ─────────────────────────────────────────────── */

export type ForeignPayloadKind =
  | { kind: 'characters'; label: string }
  | { kind: 'worldbook'; label: string };

/** 只认「能转成我们格式」的外部数据；本应用自己的世界书也会命中 worldbook，调用方需先试 StarlorePack */
export function detectForeignPayload(value: unknown): ForeignPayloadKind | null {
  const records = Array.isArray(value) ? value.map(asRecord) : [asRecord(value)];
  const usable = records.filter((r): r is Record<string, unknown> => !!r);

  let charHits = 0;
  for (const rec of usable) {
    const res = parseTavernCardJson(rec);
    if (res && res.characters.length > 0) charHits += 1;
  }
  if (charHits > 0) {
    return { kind: 'characters', label: charHits > 1 ? `${charHits} 张角色卡` : '酒馆角色卡' };
  }

  for (const rec of usable) {
    if (rec.character_book && asRecord(rec.character_book)?.entries != null) {
      return { kind: 'characters', label: '带世界书的酒馆角色卡' };
    }
    if (rec.entries != null) {
      const list = Array.isArray(rec.entries)
        ? rec.entries
        : Object.values(asRecord(rec.entries) ?? {});
      if (list.some((e) => asRecord(e) && (asRecord(e)!.content != null || asRecord(e)!.text != null))) {
        return { kind: 'worldbook', label: 'Lorebook 世界书' };
      }
    }
  }
  return null;
}

/* ── 字段别名归一（覆盖各平台的常见写法） ───────────────────── */

function normalizeForeignEntry(raw: unknown): Record<string, unknown> | null {
  const entry = asRecord(raw);
  if (!entry) return null;
  const out: Record<string, unknown> = { ...entry };

  // 内容：content → text / body / description
  if (out.content == null) {
    for (const key of ['text', 'body', 'description']) {
      if (typeof out[key] === 'string') {
        out.content = out[key];
        break;
      }
    }
  }
  // 关键词：keys / keywords → key / triggers / words
  if (out.keys == null && out.keywords == null) {
    for (const key of ['key', 'triggers', 'words', 'trigger_words']) {
      if (out[key] != null) {
        out.keys = out[key];
        break;
      }
    }
  }
  // 注释：comment → desc / name
  if (out.comment == null && out.name == null) {
    for (const key of ['desc', 'comment', 'title']) {
      if (typeof out[key] === 'string') {
        out.comment = out[key];
        break;
      }
    }
  }
  // 禁用标记：disable → enabled=false
  if (out.disable === true && out.enabled == null) out.enabled = false;
  return out;
}

/** 适配 Lorebook JSON（顶层 entries 为数组或对象映射；也兼容整张 character_book） */
export function adaptLorebookJson(
  value: unknown,
  fallbackName: string,
  warnings: string[]
): Worldbook | null {
  const record = asRecord(value);
  if (!record) return null;
  const rawEntries = Array.isArray(record.entries)
    ? record.entries
    : asRecord(record.entries)
      ? Object.values(record.entries as Record<string, unknown>)
      : null;
  if (!rawEntries) return null;

  const normalized = rawEntries
    .map(normalizeForeignEntry)
    .filter((e): e is Record<string, unknown> => !!e);
  const probe = asRecord({ ...record, entries: normalized });
  const book = characterBookToWorldbook(probe, fallbackName);
  if (!book) {
    warnings.push('Lorebook 里没有可用条目（缺少 content）');
    return null;
  }
  const base = (fallbackName || '导入世界书').trim() || '导入世界书';
  return {
    ...book,
    id: `wb-adapt-${Math.random().toString(36).slice(2, 8)}`,
    name: book.name?.trim() ? book.name.trim() : base,
  };
}

/* ── 组装标准 StarlorePack ────────────────────────────────── */

/**
 * 卡内 character_book 的条目先做别名归一，再交给 cardImport 映射；
 * 否则只写了 text / triggers 的外部条目会被当成「缺 content」丢掉。
 */
function normalizeCardPayload(value: unknown): unknown {
  const record = asRecord(value);
  if (!record) return value;
  const inner = asRecord(record.data);
  if (inner) return { ...record, data: normalizeCardPayload(inner) };
  const book = asRecord(record.character_book);
  if (!book || book.entries == null) return record;
  const rawEntries = Array.isArray(book.entries)
    ? book.entries
    : Object.values(asRecord(book.entries) ?? {});
  const entries = rawEntries
    .map(normalizeForeignEntry)
    .filter((e): e is Record<string, unknown> => !!e);
  return { ...record, character_book: { ...book, entries } };
}

function finalizeCharacter(ch: ImportedCharacter, index: number, wbId?: string): Character {
  const { attachWorldbook: _ignored, importedTextRules: _rules, ...rest } = ch;
  return {
    ...rest,
    id: `char-adapt-${index}-${Math.random().toString(36).slice(2, 8)}`,
    ...(wbId ? { worldbookId: wbId } : {}),
  };
}

/**
 * 把外部平台数据适配成标准 StarlorePack；无法识别时返回 null（调用方保持原有报错）。
 * warnings 用于把「忽略了什么」告诉用户（外链立绘、未启用的正则等）。
 */
export function adaptForeignPayload(
  value: unknown,
  fallbackName: string
): AdaptedPackResult | null {
  const detected = detectForeignPayload(value);
  if (!detected) return null;

  const warnings: string[] = [];
  const characters: Character[] = [];
  const worldbooks: Worldbook[] = [];
  const textRules: import('./regexRules.ts').TextRule[] = [];

  const items: unknown[] = Array.isArray(value) ? value : [value];

  if (detected.kind === 'characters') {
    let charIndex = 0;
    for (const item of items) {
      const parsed = parseTavernCardJson(normalizeCardPayload(item));
      if (!parsed || parsed.characters.length === 0) continue;
      warnings.push(...parsed.warnings);
      for (const imported of parsed.characters) {
        let wbId: string | undefined;
        if (imported.attachWorldbook) {
          wbId = `wb-adapt-${charIndex}-${Math.random().toString(36).slice(2, 8)}`;
          worldbooks.push({
            ...imported.attachWorldbook,
            id: wbId,
            entries: imported.attachWorldbook.entries.map((e, i) => ({
              ...e,
              id: `${wbId}-${i}`,
            })),
          });
        }
        if (imported.importedTextRules) {
          const seen = new Set(textRules.map((r) => `${r.find}=>${r.replace}`));
          for (const rule of imported.importedTextRules) {
            const key = `${rule.find}=>${rule.replace}`;
            if (!seen.has(key)) {
              seen.add(key);
              textRules.push(rule);
            }
          }
        }
        characters.push(finalizeCharacter(imported, charIndex, wbId));
        charIndex += 1;
      }
    }
  } else {
    const book = adaptLorebookJson(value, fallbackName, warnings);
    if (!book) return null;
    worldbooks.push(book);
  }

  if (characters.length === 0 && worldbooks.length === 0) return null;

  const pack: StarlorePack = {
    format: 'starlorepack',
    schemaVersion: 1,
    createdAt: Date.now(),
    name: fallbackName?.trim() || '导入的外部模组包',
    description: `从其它平台适配而来（${detected.label}）`,
    mediaPool: {},
    characters,
    worldbooks,
    textRules,
    extensions: [],
    adaptedFrom: { platform: 'sillytavern', note: detected.label },
  };
  return { pack, warnings };
}

/** 文本入口：先 JSON.parse，再交给 adaptForeignPayload；坏 JSON 返回 null */
export function adaptForeignPackText(text: string, fallbackName: string): AdaptedPackResult | null {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return adaptForeignPayload(JSON.parse(trimmed), fallbackName);
  } catch {
    return null;
  }
}

export type ForeignPackFormat =
  | 'starlorepack'
  | 'charx'
  | 'st-png'
  | 'st-json'
  | 'lorebook'
  | 'unknown';

/** 探测外部模组包格式（文件名 / 可选前导魔数），不触发重型解析器加载 */
export function detectForeignPackFormat(fileName: string, bytes?: Uint8Array): ForeignPackFormat {
  const name = (fileName || '').trim().toLowerCase();
  if (
    bytes &&
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'st-png';
  }
  if (name.endsWith('.charx')) return 'charx';
  if (
    bytes &&
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  ) {
    return 'charx';
  }
  if (name.endsWith('.starlorepack') || name.endsWith('.starlorepack.json')) return 'starlorepack';
  if (name.endsWith('.png')) return 'st-png';
  if (name.endsWith('.json')) {
    if (name.includes('lorebook') || name.includes('worldbook')) return 'lorebook';
    return 'st-json';
  }
  return 'unknown';
}

export interface CharxAdapter {
  parseCharxFile: typeof import('./charxImport.ts').parseCharxFile;
  parseCharxBuffer: typeof import('./charxImport.ts').parseCharxBuffer;
  adaptCharxToPack: (
    input: ArrayBuffer | Uint8Array,
    fallbackName: string
  ) => Promise<AdaptedPackResult | null>;
}

/** 懒加载 .charx 适配器（动态 import，首屏 0 B 开销） */
export async function loadCharxAdapter(): Promise<CharxAdapter> {
  const mod = await import('./charxImport.ts');
  return {
    parseCharxFile: mod.parseCharxFile,
    parseCharxBuffer: mod.parseCharxBuffer,
    adaptCharxToPack: async (input, fallbackName) => {
      const result = await mod.parseCharxBuffer(input);
      if (result.characters.length === 0) return null;
      const characters: Character[] = [];
      const worldbooks: Worldbook[] = [];
      const textRules: import('./regexRules.ts').TextRule[] = [];
      result.characters.forEach((imported, idx) => {
        let wbId: string | undefined;
        if (imported.attachWorldbook) {
          wbId = `wb-adapt-${idx}-${Math.random().toString(36).slice(2, 8)}`;
          worldbooks.push({
            ...imported.attachWorldbook,
            id: wbId,
            entries: imported.attachWorldbook.entries.map((e, i) => ({ ...e, id: `${wbId}-${i}` })),
          });
        }
        if (imported.importedTextRules) {
          const seen = new Set(textRules.map((r) => `${r.find}=>${r.replace}`));
          for (const rule of imported.importedTextRules) {
            const key = `${rule.find}=>${rule.replace}`;
            if (!seen.has(key)) {
              seen.add(key);
              textRules.push(rule);
            }
          }
        }
        characters.push(finalizeCharacter(imported, idx, wbId));
      });
      const pack: StarlorePack = {
        format: 'starlorepack',
        schemaVersion: 1,
        createdAt: Date.now(),
        name: fallbackName?.trim() || characters[0]?.name || '导入的 .charx 角色包',
        description: '从 RisuAI .charx 适配而来',
        mediaPool: result.mediaAssets,
        characters,
        worldbooks,
        textRules,
        extensions: [],
        adaptedFrom: { platform: 'risuai', note: '.charx' },
      };
      return { pack, warnings: result.warnings };
    },
  };
}
