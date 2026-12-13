import type { Character, ChatMessage, ChatSession } from '../types/index.ts';
import { buildAffectionHistory, summarizeAffectionHistory } from './affectionHistory.ts';

/**
 * 关系图谱：把散落在角色卡、世界账本与消息快照里的关系信号聚合成一张可审视的图。
 *
 * 纯派生式（与 storyGraph.ts 同风格）：不新增存档字段、不读写状态、不改入参。
 * 旧存档（v0.4.2 及更早）没有 worldState / visibleToCharacterIds 也能出图，
 * 只是相应类别的边为空。
 */

export type RelationEdgeKind = 'setting' | 'affinity' | 'interaction';

/** 玩家节点的稳定伪 id：不来自任何角色卡，保证跨存档一致 */
export const PLAYER_NODE_ID = '__player__';

/** 好感净变化映射到权重的阈值（满值 ±1）：50 分约等于「明显变好/变坏」 */
const AFFINITY_WEIGHT_THRESHOLD = 50;
/** 设定边的固定权重：有原文托底，但不参与频次归一化 */
const SETTING_WEIGHT = 0.35;
/** 节点数超过该值时视图退化为分组列表（守住首屏性能） */
export const RELATION_GRAPH_FORCE_LAYOUT_LIMIT = 30;

export interface RelationNode {
  id: string;
  name: string;
  kind: 'player' | 'character';
  /** 来自 WorldLedger.presentCharacterIds；玩家恒为 true */
  present: boolean;
}

export interface RelationEdge {
  source: string;
  target: string;
  kind: RelationEdgeKind;
  /** -1 .. 1：设定边固定正值，affinity 正负分色，interaction 取 0..1 */
  weight: number;
  /** setting 边的角色卡原文（截断） / affinity 边的净变化描述 */
  label?: string;
  evidenceMsgIds?: string[];
  /** interaction 专用：双向都有共现证据才是「互相知情」，否则视为被迷雾隔离的单向边 */
  mutual?: boolean;
}

export interface UnlinkedSettingItem {
  characterId: string;
  characterName: string;
  text: string;
}

export interface RelationGraph {
  nodes: RelationNode[];
  edges: RelationEdge[];
  /** 缺名 / 脏 id 被跳过的角色引用数（含 cast / present / speaker 三个来源） */
  skippedCount: number;
  /** 未匹配到任何已知角色名的设定文本条数（原文仍留在角色卡里，不入图） */
  unlinkedSettingCount: number;
  /** 未匹配到已知角色名的具体设定原文列表，供界面展开排查 */
  unlinkedSettings?: UnlinkedSettingItem[];
}

export function clampRelationWeight(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

const SETTING_LABEL_LIMIT = 96;

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

interface BuildInput {
  characters: readonly Character[];
  session: ChatSession;
  messages: readonly ChatMessage[];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchSettingName(text: string, lowerName: string): { matched: boolean; masked: string } {
  const escaped = escapeRegExp(lowerName);
  const isAsciiWord = /^[a-z0-9 _-]+$/i.test(lowerName);
  const pattern = isAsciiWord
    ? `(?<![a-z0-9_])${escaped}(?![a-z0-9_])`
    : `${escaped}(?!们)`;
  const re = new RegExp(pattern, 'gi');
  let matched = false;
  const masked = text.replace(re, (m) => {
    matched = true;
    return ' '.repeat(m.length);
  });
  return { matched, masked };
}

/**
 * 构建关系图。
 *
 * - 节点：session.castIds ∪ worldState.presentCharacterIds ∪ 消息里出现过的 speakerId，外加玩家节点；
 *   缺名 / 空 id / 查无此人的引用跳过并计数。
 * - setting 边：角色卡 relationships 原文里按「已知角色名出现」连边（本期不做 NLP 抽取）。
 * - affinity 边：复用 buildAffectionHistory 的角色汇总净变化，映射到 [-1, 1]，正负分色。
 * - interaction 边：消息 speakerId × visibleToCharacterIds 共现；双向都有才 mutual，
 *   单向边保留并交给视图用虚线表达「被迷雾隔离」。
 */
export function buildRelationGraph(input: BuildInput): RelationGraph {
  const { characters, session, messages } = input;

  const nodes = new Map<string, RelationNode>();
  let skippedCount = 0;
  let unlinkedSettingCount = 0;
  const unlinkedSettings: UnlinkedSettingItem[] = [];

  const bumpSkip = () => {
    skippedCount += 1;
  };

  const charById = new Map<string, Character>();
  const charByName = new Map<string, Character>();
  for (const c of characters) {
    const id = typeof c?.id === 'string' ? c.id.trim() : '';
    if (!id) {
      bumpSkip();
      continue;
    }
    charById.set(id, c);
    const name = c.name?.trim();
    if (name) charByName.set(name.toLowerCase(), c);
  }

  const addNode = (id: string, name: string, kind: 'player' | 'character') => {
    const trimmedId = id.trim();
    const trimmedName = name?.trim();
    if (!trimmedId || !trimmedName) {
      bumpSkip();
      return;
    }
    if (nodes.has(trimmedId)) return;
    nodes.set(trimmedId, {
      id: trimmedId,
      name: trimmedName,
      kind,
      present: false,
    });
  };

  // 1) 出场表 → 2) 在场表 → 3) 消息发言人，逐级补节点
  const castIds = Array.isArray(session.castIds) ? session.castIds : [];
  for (const rawId of castIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    const c = id ? charById.get(id) : undefined;
    if (!c || !c.name?.trim()) {
      bumpSkip();
      continue;
    }
    addNode(c.id, c.name, 'character');
  }

  const presentIds = Array.isArray(session.worldState?.presentCharacterIds)
    ? session.worldState?.presentCharacterIds
    : [];
  for (const rawId of presentIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    const c = id ? charById.get(id) : undefined;
    if (!c || !c.name?.trim()) {
      bumpSkip();
      continue;
    }
    addNode(c.id, c.name, 'character');
    const node = nodes.get(c.id);
    if (node) node.present = true;
  }

  for (const m of messages) {
    const speakerId = typeof m?.speakerId === 'string' ? m.speakerId.trim() : '';
    if (!speakerId) continue;
    if (nodes.has(speakerId)) continue;
    const c = charById.get(speakerId);
    if (c?.name?.trim()) {
      addNode(c.id, c.name, 'character');
      continue;
    }
    const speakerName = m.speakerName?.trim();
    if (speakerName) {
      // 配角还没建卡：允许先以消息里的名字入图，保持证据链完整
      addNode(speakerId, speakerName, 'character');
    } else {
      bumpSkip();
    }
  }

  // 玩家节点始终存在（哪怕没有任何消息）
  const playerNode: RelationNode = {
    id: PLAYER_NODE_ID,
    name: '玩家',
    kind: 'player',
    present: true,
  };
  if (!nodes.has(PLAYER_NODE_ID)) nodes.set(PLAYER_NODE_ID, playerNode);

  // ── setting 边：角色卡人际关系原文按「提到谁就连谁」 ─────────────────────
  // 设定里点名的角色即使没进出场表 / 在场表，也补成节点（关系本身就是证据）。
  const edges: RelationEdge[] = [];
  const knownNames = [...charByName.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const c of characters) {
    // 旧存档 / 导入损坏时可能出现 null、非对象条目：跳过并计数，绝不让整张图崩掉
    if (!c || typeof c !== 'object') {
      bumpSkip();
      continue;
    }
    const text = c.relationships?.trim();
    if (!text) continue;
    addNode(c.id, c.name, 'character');
    let remaining = text.toLowerCase();
    const matched: Character[] = [];
    const matchedNames = new Set<string>();
    for (const [lowerName, target] of knownNames) {
      if (target.id === c.id || matchedNames.has(lowerName)) continue;
      const res = matchSettingName(remaining, lowerName);
      if (res.matched) {
        matched.push(target);
        matchedNames.add(lowerName);
        remaining = res.masked;
      }
    }
    if (matched.length === 0) {
      unlinkedSettingCount += 1;
      unlinkedSettings.push({
        characterId: c.id,
        characterName: c.name,
        text: truncate(text, SETTING_LABEL_LIMIT),
      });
      continue;
    }
    for (const target of matched) {
      addNode(target.id, target.name, 'character');
      edges.push({
        source: c.id,
        target: target.id,
        kind: 'setting',
        weight: SETTING_WEIGHT,
        label: truncate(text, SETTING_LABEL_LIMIT),
      });
    }
  }

  // ── affinity 边：好感净变化 ─────────────────────────────────────────────
  const seeds = characters
    .filter((c): c is Character => !!c && typeof c === 'object')
    .map((c) => ({
    name: c.name,
    relationships: c.relationships,
    tagline: c.tagline,
    personality: c.personality,
    scenario: c.scenario,
    firstMessage: c.firstMessage,
    initialAffection: c.initialAffection,
    initialMood: c.initialMood,
  }));
  const history = buildAffectionHistory(messages as ChatMessage[], seeds);
  const summaries = summarizeAffectionHistory(history);
  const evidenceByCharacter = new Map<string, string[]>();
  for (const entry of history) {
    const list = evidenceByCharacter.get(entry.characterName) ?? [];
    if (!list.includes(entry.messageId)) list.push(entry.messageId);
    evidenceByCharacter.set(entry.characterName, list);
  }
  for (const summary of summaries) {
    if (summary.net === 0) continue;
    const char =
      characters.find((c) => c.name?.trim() === summary.name && nodes.has(c.id)) ??
      characters.find((c) => c.name?.trim() === summary.name);
    const sourceId = char ? char.id.trim() : '';
    if (!sourceId || !nodes.has(sourceId)) continue;
    const sign = summary.net > 0 ? '+' : '';
    edges.push({
      source: sourceId,
      target: PLAYER_NODE_ID,
      kind: 'affinity',
      weight: clampRelationWeight(summary.net / AFFINITY_WEIGHT_THRESHOLD),
      label: `好感净变化 ${sign}${summary.net}`,
      evidenceMsgIds: (evidenceByCharacter.get(summary.name) ?? []).slice(0, 20),
    });
  }

  // ── interaction 边：谁说话时谁在场（可见） ──────────────────────────────
  // 端点直接存在计数条目里，避免脏 id 含 '|' 时 split 解析错位
  const pairCounts = new Map<string, { a: string; b: string; ab: number; ba: number; evidence: string[] }>();
  const orderedPairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const actorIdOf = (m: ChatMessage): string => (typeof m.speakerId === 'string' ? m.speakerId.trim() : '');
  const visibleIdsOf = (m: ChatMessage): string[] =>
    Array.isArray(m.visibleToCharacterIds) ? m.visibleToCharacterIds : [];

  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    const actor = actorIdOf(m);
    if (!actor || !nodes.has(actor)) continue;
    for (const rawTarget of visibleIdsOf(m)) {
      const target = typeof rawTarget === 'string' ? rawTarget.trim() : '';
      if (!target || target === actor || !nodes.has(target)) continue;
      const [a, b] = actor < target ? [actor, target] : [target, actor];
      const key = orderedPairKey(actor, target);
      const entry = pairCounts.get(key) ?? { a, b, ab: 0, ba: 0, evidence: [] };
      if (actor < target) entry.ab += 1;
      else entry.ba += 1;
      if (m.id && !entry.evidence.includes(m.id) && entry.evidence.length < 20) {
        entry.evidence.push(m.id);
      }
      pairCounts.set(key, entry);
    }
  }

  if (pairCounts.size > 0) {
    const maxTotal = Math.max(...Array.from(pairCounts.values()).map((v) => v.ab + v.ba), 1);
    for (const value of pairCounts.values()) {
      const total = value.ab + value.ba;
      edges.push({
        source: value.a,
        target: value.b,
        kind: 'interaction',
        weight: clampRelationWeight(total / maxTotal),
        label: value.ab > 0 && value.ba > 0 ? '互相知情' : '单方知情',
        evidenceMsgIds: value.evidence,
        mutual: value.ab > 0 && value.ba > 0,
      });
    }
  }

  return {
    nodes: Array.from(nodes.values()),
    edges,
    skippedCount,
    unlinkedSettingCount,
    unlinkedSettings,
  };
}

/** 供视图使用：取出某个角色的邻接边（含对端名称），按权重绝对值降序 */
export function relationsOf(
  graph: RelationGraph,
  nodeId: string
): Array<{ edge: RelationEdge; other: RelationNode | undefined }> {
  return graph.edges
    .filter((e) => e.source === nodeId || e.target === nodeId)
    .map((edge) => {
      const otherId = edge.source === nodeId ? edge.target : edge.source;
      return { edge, other: graph.nodes.find((n) => n.id === otherId) };
    })
    .sort((a, b) => Math.abs(b.edge.weight) - Math.abs(a.edge.weight));
}
