/**
 * MVU 变量单轮护栏与变更回执（纯逻辑，零 UI 依赖）。
 *
 * 1. guardVariableUpdates：拦截原型污染键、NaN/Infinity、极端数值溢出，并对内置好感度执行
 *    单轮步长夹紧（±12）与 [0, 100] 边界收敛，避免模型单轮写出 +999999 破坏体验；
 * 2. computeVarDiff：计算本轮相对上一快照的实际变量变动，供消息气泡底部的微回执展示；
 * 3. ext_ctx:* 前缀约定：扩展面板写入的轻量上下文摘要键，自动与普通展示变量区分。
 */
import type { ChatMessage } from '../types/index.ts';
import type { VariableMap } from './macroRegistry.ts';

export const EXT_CTX_PREFIX = 'ext_ctx:';
export const MAX_AFFECTION_TURN_DELTA = 12;
export const MAX_ABS_NUMERIC_VAR = 1_000_000_000;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AFFECTION_KEY_RE = /^(?:.+_)?(好感|好感度)$/;
const MOOD_KEY_RE = /^(?:.+_)?心情$/;

export function isExtContextVarKey(key: string): boolean {
  return key.startsWith(EXT_CTX_PREFIX);
}

export function isAffectionVarKey(key: string): boolean {
  return AFFECTION_KEY_RE.test(key.trim());
}

export function isMoodVarKey(key: string): boolean {
  return MOOD_KEY_RE.test(key.trim());
}

export interface GuardVarResult {
  variables: VariableMap;
  clampedKeys: string[];
}

/** 对 AI 回复产生的变量快照执行安全边界与单轮步长护栏（不修改入参） */
export function guardVariableUpdates(
  baseVars: VariableMap | undefined,
  nextVars: VariableMap
): GuardVarResult {
  const safe: VariableMap = {};
  const clampedKeys: string[] = [];

  for (const [rawKey, rawVal] of Object.entries(nextVars)) {
    const key = rawKey.trim();
    if (!key || UNSAFE_KEYS.has(key)) continue;

    if (typeof rawVal === 'number') {
      if (!Number.isFinite(rawVal)) {
        const prev = baseVars?.[key];
        if (prev !== undefined) safe[key] = prev;
        clampedKeys.push(key);
        continue;
      }
      let val = rawVal;
      if (isAffectionVarKey(key)) {
        const prevRaw = baseVars?.[key];
        const prevNum =
          typeof prevRaw === 'number' && Number.isFinite(prevRaw) ? prevRaw : null;
        if (prevNum !== null) {
          const delta = val - prevNum;
          if (Math.abs(delta) > MAX_AFFECTION_TURN_DELTA) {
            val = prevNum + Math.sign(delta) * MAX_AFFECTION_TURN_DELTA;
            clampedKeys.push(key);
          }
        }
        const bounded = Math.max(0, Math.min(100, Math.round(val)));
        if (bounded !== val && !clampedKeys.includes(key)) clampedKeys.push(key);
        safe[key] = bounded;
        continue;
      }
      if (Math.abs(val) > MAX_ABS_NUMERIC_VAR) {
        val = Math.sign(val) * MAX_ABS_NUMERIC_VAR;
        clampedKeys.push(key);
      }
      safe[key] = val;
    } else if (typeof rawVal === 'string') {
      safe[key] = isMoodVarKey(key) ? rawVal.trim().slice(0, 16) : rawVal;
    }
  }

  return { variables: safe, clampedKeys };
}

export interface VarDiffItem {
  key: string;
  label: string;
  tone: 'success' | 'danger' | 'neutral';
  text: string;
}

function formatVarLabel(key: string): string {
  if (key.includes('_')) return key.replace(/_/g, '·');
  return key;
}

/** 计算两次变量快照之间的差异，过滤内部全局/扩展摘要键 */
export function computeVarDiff(
  prevVars: VariableMap | undefined,
  nextVars: VariableMap | undefined,
  maxItems = 6
): VarDiffItem[] {
  if (!nextVars) return [];
  const prev = prevVars ?? {};
  const diffs: VarDiffItem[] = [];

  for (const [key, after] of Object.entries(nextVars)) {
    if (!key || key.startsWith('__global__:') || isExtContextVarKey(key)) continue;
    const before = prev[key];
    if (before === after) continue;

    const label = formatVarLabel(key);
    if (typeof after === 'number' && typeof before === 'number') {
      const delta = Number((after - before).toFixed(2));
      if (delta === 0) continue;
      const sign = delta > 0 ? '+' : '';
      diffs.push({
        key,
        label,
        tone: delta > 0 ? 'success' : 'danger',
        text: `${label} ${sign}${delta}`,
      });
    } else if (typeof after === 'number' && before === undefined) {
      diffs.push({
        key,
        label,
        tone: after >= 0 ? 'success' : 'danger',
        text: `${label} ${after >= 0 ? '+' : ''}${after}`,
      });
    } else {
      const shown = String(after).trim();
      if (!shown) continue;
      diffs.push({
        key,
        label,
        tone: 'neutral',
        text: `${label} → ${shown.length > 14 ? `${shown.slice(0, 14)}…` : shown}`,
      });
    }
    if (diffs.length >= maxItems) break;
  }

  return diffs;
}

/** 找出 messages[index] 之前最近一条带变量快照的消息变量 */
export function findPrevVariablesBefore(
  messages: readonly ChatMessage[],
  index: number
): VariableMap | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const vars = messages[i]?.variables;
    if (vars && Object.keys(vars).length > 0) return vars;
  }
  return undefined;
}
