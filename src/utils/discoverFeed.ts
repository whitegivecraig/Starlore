import type { ImportedCharacter } from './cardImport.ts';
import { uid } from './id.ts';
import type { Worldbook } from '../types/index.ts';

export interface DiscoverFeedEntryInput {
  title: string;
  keywords: string[];
  content: string;
  order?: number;
  alwaysActive?: boolean;
}

export interface DiscoverCardItem {
  id: string;
  name: string;
  avatar: string;
  tagline: string;
  tags: string[];
  license: string;
  author?: string;
  personality: string;
  speakingStyle: string;
  scenario: string;
  firstMessage: string;
  exampleDialogue?: string;
  relationships?: string;
  worldbook?: {
    name: string;
    description?: string;
    globalLore?: string;
    entries: DiscoverFeedEntryInput[];
  };
}

export interface DiscoverFeed {
  name: string;
  license: string;
  items: DiscoverCardItem[];
}

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

export function parseDiscoverFeedJson(rawText: string): DiscoverFeed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('订阅源不是合法的 JSON 格式');
  }

  const root =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;

  const rawItems = Array.isArray(parsed)
    ? parsed
    : Array.isArray(root?.items)
      ? root.items
      : null;

  if (!rawItems) {
    throw new Error('订阅源缺少 items 数组');
  }

  const feedLicense = asStr(root?.license, '未声明（导入前请自行确认授权）');
  const feedName = asStr(root?.name, '自定义订阅源');

  const items: DiscoverCardItem[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const row = rawItems[i];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const obj = row as Record<string, unknown>;
    const name = asStr(obj.name);
    if (!name) continue;

    const tags = Array.isArray(obj.tags)
      ? obj.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      : [];

    let worldbook: DiscoverCardItem['worldbook'];
    if (obj.worldbook && typeof obj.worldbook === 'object' && !Array.isArray(obj.worldbook)) {
      const wb = obj.worldbook as Record<string, unknown>;
      const wbName = asStr(wb.name);
      const rawEntries = Array.isArray(wb.entries) ? wb.entries : [];
      const entries: DiscoverFeedEntryInput[] = [];
      for (const e of rawEntries) {
        if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
        const eo = e as Record<string, unknown>;
        const title = asStr(eo.title);
        const content = asStr(eo.content);
        if (!title || !content) continue;
        entries.push({
          title,
          keywords: Array.isArray(eo.keywords)
            ? eo.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
            : [],
          content,
          order: typeof eo.order === 'number' ? eo.order : 100,
          alwaysActive: Boolean(eo.alwaysActive),
        });
      }
      if (wbName || entries.length > 0) {
        worldbook = {
          name: wbName || `${name}的世界观`,
          description: asStr(wb.description),
          globalLore: asStr(wb.globalLore),
          entries,
        };
      }
    }

    items.push({
      id: asStr(obj.id, `feed-${i}`),
      name,
      avatar: asStr(obj.avatar, '🌟'),
      tagline: asStr(obj.tagline),
      tags,
      license: asStr(obj.license, feedLicense),
      author: asStr(obj.author) || undefined,
      personality: asStr(obj.personality),
      speakingStyle: asStr(obj.speakingStyle),
      scenario: asStr(obj.scenario),
      firstMessage: asStr(obj.firstMessage, `*${name} 看向 {{user}}。*\n\n“你好，{{user}}。”`),
      exampleDialogue: asStr(obj.exampleDialogue) || undefined,
      relationships: asStr(obj.relationships) || undefined,
      worldbook,
    });
  }

  return { name: feedName, license: feedLicense, items };
}

export function toImportedCharacter(item: DiscoverCardItem): ImportedCharacter {
  let attachWorldbook: Worldbook | undefined;
  if (item.worldbook) {
    attachWorldbook = {
      id: uid('wb'),
      name: item.worldbook.name,
      description: item.worldbook.description || '',
      globalLore: item.worldbook.globalLore || '',
      entries: item.worldbook.entries.map((e) => ({
        id: uid('wbe'),
        title: e.title,
        keywords: e.keywords,
        content: e.content,
        enabled: true,
        order: e.order ?? 100,
        alwaysActive: Boolean(e.alwaysActive),
      })),
    };
  }

  return {
    id: uid('char'),
    name: item.name,
    avatar: item.avatar || '🌟',
    tagline: item.tagline,
    personality: item.personality,
    scenario: item.scenario,
    speakingStyle: item.speakingStyle,
    firstMessage: item.firstMessage,
    exampleDialogue: item.exampleDialogue ?? '',
    relationships: item.relationships,
    createdAt: Date.now(),
    origin: 'manual',
    attachWorldbook,
  };
}
