/**
 * Agent 工作台 · 纯逻辑层（统一门面）
 *
 * 这是历史 import 路径的兼容层：内部按职责拆到 `agentWorkbench/` 子模块，
 * 这里把全部公共符号 re-export 出来，保证 `from './agentWorkbench.ts'` 的
 * 所有既有调用方与单测零改动。
 *
 * 只做三件事：把自然语言变成「受控的变更计划」、严格校验这份计划、
 * 以及在应用前后维护可回滚的双层快照。
 * 不引入 React、不直接读写 DOM、不碰真实 store；UI 偏好经 UiPrefsPort 注入。
 *
 * 安全底线：
 * - 任何触及凭据或接口地址的字段，整条 Action 直接拒绝，而不是静默丢弃该字段；
 * - 模型只能「提议」，真正落库前必须过白名单 + 类型 + 枚举 + 数值范围四道校验；
 * - 越界数值夹到边界（用户本意明确），非法枚举直接拒绝（猜错意图更危险）。
 */

// ── 共享类型与常量 ─────────────────────────────────────────────────────
export * from './agentWorkbench/types.ts';

// ── 字段规格白名单 ─────────────────────────────────────────────────────
export * from './agentWorkbench/schema.ts';

// ── Action 校验 ────────────────────────────────────────────────────────
export * from './agentWorkbench/validation.ts';

// ── 离线兜底 ───────────────────────────────────────────────────────────
export * from './agentWorkbench/offlineParser.ts';

// ── 应用、快照与撤销 ───────────────────────────────────────────────────
export * from './agentWorkbench/executor.ts';

// 事件名定义在 workbenchEvents.ts，这里沿用历史的转发出口
export { ENTER_KEY_SYNC_EVENT, TOGGLE_VIEW_EVENT } from './workbenchEvents.ts';
