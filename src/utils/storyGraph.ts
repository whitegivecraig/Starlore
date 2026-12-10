import type { Character, ChatSession, SessionSummary, UserPersona } from '../types/index.ts';

export interface StoryTreeNode {
  session: ChatSession;
  depth: number;
  children: StoryTreeNode[];
}

export interface TimelineChapter {
  id: string;
  title: string;
  fromIndex: number;
  toIndex: number;
  messageCount: number;
  anchorMessageId?: string;
  preview: string;
  summary?: string;
  source: 'summary' | 'chunk';
}

export interface SessionStateDiff {
  messageCountA: number;
  messageCountB: number;
  variableDiffs: Array<{
    key: string;
    valueA: string | number | undefined;
    valueB: string | number | undefined;
  }>;
  castOnlyInA: string[];
  castOnlyInB: string[];
  goalsDoneA: string[];
  goalsDoneB: string[];
}

/**
 * 将存档列表组织为分支森林（支持孤儿节点容错：若父存档已删，自动提升为根节点）。
 */
export function buildSessionBranchTree(sessions: ChatSession[]): StoryTreeNode[] {
  const byId = new Map<string, ChatSession>();
  for (const s of sessions) byId.set(s.id, s);

  const childrenMap = new Map<string, ChatSession[]>();
  const roots: ChatSession[] = [];

  for (const s of sessions) {
    if (s.parentSessionId && s.parentSessionId !== s.id && byId.has(s.parentSessionId)) {
      const list = childrenMap.get(s.parentSessionId) ?? [];
      list.push(s);
      childrenMap.set(s.parentSessionId, list);
    } else {
      roots.push(s);
    }
  }

  const sortSessions = (list: ChatSession[]) =>
    [...list].sort((a, b) => (a.branchCreatedAt ?? a.updatedAt) - (b.branchCreatedAt ?? b.updatedAt));

  const visited = new Set<string>();
  const toNode = (session: ChatSession, depth: number): StoryTreeNode => {
    visited.add(session.id);
    const rawChildren = sortSessions(childrenMap.get(session.id) ?? []);
    const children: StoryTreeNode[] = [];
    for (const child of rawChildren) {
      if (!visited.has(child.id)) {
        children.push(toNode(child, depth + 1));
      }
    }
    return { session, depth, children };
  };

  return [...roots]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((r) => toNode(r, 0));
}

/**
 * 为单个存档生成时间线章节节点：优先按已有 SessionSummary 切分，剩余或无摘要部分按每 12 条消息分段。
 */
export function buildSessionTimeline(
  session: ChatSession,
  summaries: SessionSummary[]
): TimelineChapter[] {
  const msgs = session.messages;
  if (msgs.length === 0) return [];

  const sessionSummaries = summaries
    .filter((s) => s.sessionId === session.id)
    .sort((a, b) => a.fromIndex - b.fromIndex || a.toIndex - b.toIndex);

  const chapters: TimelineChapter[] = [];
  let cursor = 0;

  for (let i = 0; i < sessionSummaries.length; i += 1) {
    const sum = sessionSummaries[i];
    const from = Math.max(cursor, Math.min(sum.fromIndex, msgs.length - 1));
    const to = Math.max(from + 1, Math.min(sum.toIndex, msgs.length));
    const anchor = msgs[from];
    chapters.push({
      id: `sum-${sum.id}`,
      title: `第 ${chapters.length + 1} 幕（消息 ${from + 1}–${to}）`,
      fromIndex: from,
      toIndex: to,
      messageCount: to - from,
      anchorMessageId: anchor?.id,
      preview: (anchor?.content || '').replace(/\s+/g, ' ').trim().slice(0, 72),
      summary: sum.content,
      source: 'summary',
    });
    cursor = to;
  }

  const CHUNK_SIZE = 12;
  while (cursor < msgs.length) {
    const from = cursor;
    const to = Math.min(msgs.length, from + CHUNK_SIZE);
    const anchor = msgs[from];
    chapters.push({
      id: `chunk-${from}-${to}`,
      title:
        chapters.length === 0 && from === 0
          ? `序幕（消息 1–${to}）`
          : `近期推进（消息 ${from + 1}–${to}）`,
      fromIndex: from,
      toIndex: to,
      messageCount: to - from,
      anchorMessageId: anchor?.id,
      preview: (anchor?.content || '').replace(/\s+/g, ' ').trim().slice(0, 72),
      source: 'chunk',
    });
    cursor = to;
  }

  return chapters;
}

/**
 * 对比两个分支存档的关键状态差异（变量、在场配角、剧情目标）。
 */
export function diffSessions(
  sessionA: ChatSession,
  sessionB: ChatSession,
  characters: Character[]
): SessionStateDiff {
  const varsA = sessionA.variables ?? {};
  const varsB = sessionB.variables ?? {};
  const allKeys = Array.from(new Set([...Object.keys(varsA), ...Object.keys(varsB)])).sort();

  const variableDiffs = allKeys
    .filter((k) => varsA[k] !== varsB[k])
    .map((key) => ({ key, valueA: varsA[key], valueB: varsB[key] }));

  const nameOf = (id: string) => characters.find((c) => c.id === id)?.name || id;
  const setA = new Set(sessionA.castIds ?? []);
  const setB = new Set(sessionB.castIds ?? []);

  const castOnlyInA = [...setA].filter((id) => !setB.has(id)).map(nameOf);
  const castOnlyInB = [...setB].filter((id) => !setA.has(id)).map(nameOf);

  const goalsDoneA = (sessionA.plot?.goals ?? []).filter((g) => g.done).map((g) => g.text);
  const goalsDoneB = (sessionB.plot?.goals ?? []).filter((g) => g.done).map((g) => g.text);

  return {
    messageCountA: sessionA.messages.length,
    messageCountB: sessionB.messages.length,
    variableDiffs,
    castOnlyInA,
    castOnlyInB,
    goalsDoneA,
    goalsDoneB,
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * 导出单文件「互动小说战报」HTML（可直接在浏览器阅读或分享）。
 */
export function exportStoryReportHtml(params: {
  session: ChatSession;
  character: Character;
  personas: UserPersona[];
  cast: Character[];
  summary?: string;
}): string {
  const { session, character, personas, cast, summary } = params;
  const personaMap = new Map(personas.map((p) => [p.id, p]));
  const title = escapeHtml(session.title);
  const charName = escapeHtml(character.name);

  const blocks = session.messages
    .map((m) => {
      const contentHtml = escapeHtml(m.content).replace(/\n/g, '<br/>');
      const imgHtml = m.image?.url
        ? `<div class="img-wrap"><img src="${escapeHtml(m.image.url)}" alt="scene"/></div>`
        : '';

      if (m.role === 'user' && m.kind === 'directive') {
        return `<div class="turn directive"><div class="speaker">🎬 导演旁白</div><div class="body">${contentHtml}</div></div>`;
      }
      if (m.role === 'user') {
        const pName = escapeHtml(
          (m.personaId && personaMap.get(m.personaId)?.name) || m.personaName || '我'
        );
        return `<div class="turn user"><div class="speaker">🎭 ${pName}</div><div class="body">${contentHtml}</div>${imgHtml}</div>`;
      }
      const castSpeaker = m.speakerId ? cast.find((c) => c.id === m.speakerId)?.name : undefined;
      const speakerLabel = m.speakerName || castSpeaker || character.name;
      return `<div class="turn assistant"><div class="speaker">✨ ${escapeHtml(speakerLabel)}</div><div class="body">${contentHtml}</div>${imgHtml}</div>`;
    })
    .join('\n');

  const summaryBlock = summary?.trim()
    ? `<section class="summary"><h2>📜 剧情摘要</h2><p>${escapeHtml(summary.trim()).replace(/\n/g, '<br/>')}</p></section>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title} · 星语剧场战报</title>
<style>
  body { margin: 0; padding: 24px 16px 48px; background: #0f1117; color: #e5e7eb; font-family: system-ui, -apple-system, sans-serif; line-height: 1.75; }
  main { max-width: 760px; margin: 0 auto; }
  header { border-bottom: 1px solid #262936; padding-bottom: 16px; margin-bottom: 24px; }
  h1 { font-size: 22px; margin: 0 0 6px; color: #f8fafc; }
  .meta { font-size: 12px; color: #94a3b8; }
  .summary { background: #181b25; border: 1px solid #2b3040; border-radius: 12px; padding: 14px 16px; margin-bottom: 24px; font-size: 13px; color: #cbd5e1; }
  .summary h2 { font-size: 14px; margin: 0 0 8px; color: #a5b4fc; }
  .turn { margin-bottom: 16px; padding: 14px 16px; border-radius: 12px; border: 1px solid #262936; background: #151821; }
  .turn.user { background: #1a2130; border-color: #2c3a54; }
  .turn.directive { background: #1d1927; border-color: #3b2f54; font-style: italic; }
  .speaker { font-size: 12px; font-weight: 600; color: #93c5fd; margin-bottom: 6px; }
  .turn.user .speaker { color: #86efac; }
  .turn.directive .speaker { color: #d8b4fe; }
  .img-wrap { margin-top: 10px; }
  .img-wrap img { max-width: 100%; border-radius: 8px; }
</style>
</head>
<body>
<main>
  <header>
    <h1>${title}</h1>
    <div class="meta">主角：${charName} · 共 ${session.messages.length} 条消息 · 由 星语剧场 Starlore 导出</div>
  </header>
  ${summaryBlock}
  ${blocks}
</main>
</body>
</html>`;
}
