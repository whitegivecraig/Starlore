import type { ChatMessage, Worldbook } from '../types/index.ts';

export interface LocationCardStatus {
  /** 当前识别到的地点名称；无记录时为 null */
  location: string | null;
  /** 来源：变量表 / 剧情地点标记 / 激活的世界书 / 无 */
  source: 'variable' | 'marker' | 'worldbook' | 'none';
  /** 当前时间（若变量表有记录） */
  time: string | null;
  /** 当前天气或氛围（若变量表有记录） */
  weather: string | null;
  /** 匹配到的世界书地点条目标题与摘要 */
  loreTitle: string | null;
  loreSummary: string | null;
}

const LOCATION_KEYS = [
  '当前地点',
  '地点',
  '所在位置',
  '当前位置',
  '当前场景',
  '场景',
  'location',
  'place',
  'scene',
];

const TIME_KEYS = ['当前时间', '时间', '时段', '日期', 'time', 'date'];
const WEATHER_KEYS = ['天气', '气候', '氛围', '环境', 'weather', 'atmosphere'];

function pickVariableValue(
  variables: Record<string, string | number | boolean> | undefined,
  keys: string[]
): string | null {
  if (!variables) return null;
  const entries = Object.entries(variables);
  for (const candidate of keys) {
    const lower = candidate.toLowerCase();
    for (const [k, v] of entries) {
      if (k.trim().toLowerCase() === lower) {
        const text = String(v).trim();
        if (text) return text;
      }
    }
  }
  return null;
}

function extractLatestPlaceMarker(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const content = messages[i].content;
    if (!content) continue;
    const cnMatches = [...content.matchAll(/【新地点[：:]\s*([^|\]]+?)(?:\|[^\]]*)?】/g)];
    if (cnMatches.length > 0) {
      const name = cnMatches[cnMatches.length - 1][1]?.trim();
      if (name) return name;
    }
    const bracketMatches = [...content.matchAll(/\[\[地点[：:]\s*([^\]]+)\]\]/g)];
    if (bracketMatches.length > 0) {
      const name = bracketMatches[bracketMatches.length - 1][1]?.trim();
      if (name) return name;
    }
  }
  return null;
}

function findMatchingLore(
  locationName: string,
  worldbook: Worldbook | undefined
): { title: string; summary: string } | null {
  if (!worldbook || !locationName) return null;
  const lower = locationName.toLowerCase();
  const entry = worldbook.entries.find((e) => {
    if (!e.enabled) return false;
    if (e.title.trim().toLowerCase() === lower) return true;
    return e.keywords.some((kw) => kw.trim().toLowerCase() === lower);
  });
  if (!entry) return null;
  const clean = entry.content.trim().replace(/\s+/g, ' ');
  return {
    title: entry.title,
    summary: clean.length > 110 ? `${clean.slice(0, 110)}…` : clean,
  };
}

/**
 * 综合当前会话变量、最近消息里的地点标记与激活的世界书条目，
 * 解析出右侧「当前地点小卡片」要展示的结构化状态。
 */
export function resolveCurrentLocationStatus(opts: {
  variables?: Record<string, string | number | boolean>;
  messages: ChatMessage[];
  worldbook?: Worldbook;
  matchedEntryTitles?: string[];
}): LocationCardStatus {
  const { variables, messages, worldbook, matchedEntryTitles = [] } = opts;

  const varLocation = pickVariableValue(variables, LOCATION_KEYS);
  const time = pickVariableValue(variables, TIME_KEYS);
  const weather = pickVariableValue(variables, WEATHER_KEYS);

  if (varLocation) {
    const lore = findMatchingLore(varLocation, worldbook);
    return {
      location: varLocation,
      source: 'variable',
      time,
      weather,
      loreTitle: lore?.title ?? null,
      loreSummary: lore?.summary ?? null,
    };
  }

  const markerLocation = extractLatestPlaceMarker(messages);
  if (markerLocation) {
    const lore = findMatchingLore(markerLocation, worldbook);
    return {
      location: markerLocation,
      source: 'marker',
      time,
      weather,
      loreTitle: lore?.title ?? null,
      loreSummary: lore?.summary ?? null,
    };
  }

  if (worldbook && matchedEntryTitles.length > 0) {
    for (const title of matchedEntryTitles) {
      const entry = worldbook.entries.find(
        (e) => e.enabled && e.title === title && !e.alwaysActive
      );
      if (entry) {
        const clean = entry.content.trim().replace(/\s+/g, ' ');
        return {
          location: entry.title,
          source: 'worldbook',
          time,
          weather,
          loreTitle: entry.title,
          loreSummary: clean.length > 110 ? `${clean.slice(0, 110)}…` : clean,
        };
      }
    }
  }

  return {
    location: null,
    source: 'none',
    time,
    weather,
    loreTitle: null,
    loreSummary: null,
  };
}
