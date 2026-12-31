import type { ChatMessage } from '../types/index.ts';
import {
  affectionTier,
  inferInitialAffection,
  readCharacterAffection,
  type AffectionCharacterSeed,
  type AffectionTier,
} from './affection.ts';

/**
 * 好感度变化记录。
 *
 * 不新增存档字段：直接复用每条消息的 `variables` 快照推导时间线。
 * 因此重生成、删消息、剧情分支回滚后，记录会跟着快照一起变化，不会出现
 * 「显示的历史和当前存档对不上」的情况。
 */
export interface AffectionHistoryEntry {
  id: string;
  messageId: string;
  characterName: string;
  from: number;
  to: number;
  delta: number;
  fromMood: string;
  mood: string;
  timestamp: number;
  excerpt: string;
  speakerName?: string;
  tier: AffectionTier;
}

export interface AffectionHistorySummary {
  name: string;
  changes: number;
  positiveChanges: number;
  negativeChanges: number;
  positiveTotal: number;
  negativeTotal: number;
  net: number;
  start: number;
  end: number;
  peak: number;
  lowest: number;
  mood: string;
}

const EXCERPT_LIMIT = 64;

function excerptOf(content: string | undefined): string {
  if (!content) return '（无正文）';
  const cleaned = content
    .replace(/<UpdateVariable(?:\s[^>]*)?>[\s\S]*?<\/UpdateVariable>/gi, ' ')
    .replace(/<UpdateVariable(?:\s[^>]*)?>[\s\S]*$/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*`>[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '（无正文）';
  return cleaned.length > EXCERPT_LIMIT ? `${cleaned.slice(0, EXCERPT_LIMIT)}…` : cleaned;
}

/** 从消息快照推导每个角色的好感/心情变化；按消息顺序返回（旧 → 新） */
export function buildAffectionHistory(
  messages: readonly ChatMessage[],
  characters: readonly AffectionCharacterSeed[]
): AffectionHistoryEntry[] {
  const seeds = new Map<string, AffectionCharacterSeed>();
  for (const seed of characters) {
    const name = seed.name?.trim();
    if (name && !seeds.has(name)) seeds.set(name, seed);
  }
  if (seeds.size === 0) return [];

  type State = { score: number; mood: string };
  const last = new Map<string, State>();
  for (const [name, seed] of seeds) {
    const initial = inferInitialAffection(seed);
    last.set(name, { score: initial.score, mood: initial.mood });
  }

  const entries: AffectionHistoryEntry[] = [];
  for (const message of messages) {
    const vars = message.variables;
    if (!vars) continue;
    for (const [name, seed] of seeds) {
      const current = readCharacterAffection(vars, name, seed);
      const previous = last.get(name) ?? inferInitialAffection(seed);
      if (current.score !== previous.score || current.mood !== previous.mood) {
        entries.push({
          id: `${message.id}:${name}`,
          messageId: message.id,
          characterName: name,
          from: previous.score,
          to: current.score,
          delta: current.score - previous.score,
          fromMood: previous.mood,
          mood: current.mood,
          timestamp: message.timestamp,
          excerpt: excerptOf(message.content),
          ...(message.speakerName?.trim() ? { speakerName: message.speakerName.trim() } : {}),
          tier: affectionTier(current.score),
        });
      }
      last.set(name, { score: current.score, mood: current.mood });
    }
  }
  return entries;
}

/** 按角色汇总净变化、增减次数与区间，供界面展示「本场累计」 */
export function summarizeAffectionHistory(
  entries: readonly AffectionHistoryEntry[]
): AffectionHistorySummary[] {
  const byName = new Map<string, AffectionHistorySummary>();
  for (const entry of entries) {
    let summary = byName.get(entry.characterName);
    if (!summary) {
      summary = {
        name: entry.characterName,
        changes: 0,
        positiveChanges: 0,
        negativeChanges: 0,
        positiveTotal: 0,
        negativeTotal: 0,
        net: 0,
        start: entry.from,
        end: entry.to,
        peak: entry.from,
        lowest: entry.from,
        mood: entry.mood,
      };
      byName.set(entry.characterName, summary);
    }
    summary.changes += 1;
    summary.net += entry.delta;
    if (entry.delta > 0) {
      summary.positiveChanges += 1;
      summary.positiveTotal += entry.delta;
    } else if (entry.delta < 0) {
      summary.negativeChanges += 1;
      summary.negativeTotal += -entry.delta;
    }
    summary.end = entry.to;
    summary.peak = Math.max(summary.peak, entry.to);
    summary.lowest = Math.min(summary.lowest, entry.to);
    summary.mood = entry.mood;
  }
  return Array.from(byName.values());
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '未知时间';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** 生成可复制的纯文本记录（含心情变化与剧情摘录） */
export function formatAffectionHistory(entries: readonly AffectionHistoryEntry[]): string {
  if (entries.length === 0) return '本场还没有好感度变化记录。';
  const lines = [`星语剧场 · 好感度变化记录（共 ${entries.length} 次）`];
  for (const entry of entries) {
    const mood =
      entry.fromMood === entry.mood ? entry.mood : `${entry.fromMood} → ${entry.mood}`;
    const sign = entry.delta > 0 ? '+' : '';
    lines.push(
      `[${formatTime(entry.timestamp)}] ${entry.characterName} ${entry.from} → ${entry.to} (${sign}${entry.delta}) · 心情 ${mood}`
    );
    lines.push(`    ${entry.excerpt}`);
  }
  return lines.join('\n');
}
