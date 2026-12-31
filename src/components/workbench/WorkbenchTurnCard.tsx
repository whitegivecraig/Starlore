import React from 'react';
import { BookOpen, Check, Send, TriangleAlert } from 'lucide-react';
import { Alert, Badge, Button, IconButton } from '../ui/index.ts';
import {
  describeAction,
  type AgentAction,
  type AgentPlan,
  type FieldChange,
  type NavigationIntent,
  type SettingsTabId,
} from '../../utils/agentWorkbench.ts';
import type { ManualSearchResult } from '../../data/manualKnowledge.ts';

/** AI 管家对话里的一轮：用户发言或助手规划（含可勾选变更、已应用结果、手册依据） */
export interface WorkbenchTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  engine?: 'online' | 'offline';
  /** 引擎降级说明：在线失败退回离线时告诉用户为什么 */
  note?: string;
  plan?: AgentPlan;
  manual: ManualSearchResult[];
  /** 用户勾选要应用的 Action 下标 */
  selected: number[];
  /** 引用存在性校验丢掉的 Action 及原因 */
  dropped: string[];
  applied?: boolean;
  undone?: boolean;
  changes?: FieldChange[];
  navigations?: NavigationIntent[];
}

const formatValue = (value: unknown): string => {
  if (value === undefined) return '（未设置）';
  if (value === null) return '（空）';
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (typeof value === 'string') return value === '' ? '（空）' : value;
  if (typeof value === 'number') return String(value);
  return JSON.stringify(value);
};

/** 应用后可以带用户去哪看结果：只认创作类动作，设置类改动原页面就能看到 */
const RESULT_TAB_RULES: Array<{
  match: (action: AgentAction) => boolean;
  id: SettingsTabId;
  label: string;
}> = [
  { match: (a) => a.type === 'create_character', id: 'characters', label: '登场角色' },
  { match: (a) => a.type === 'create_persona', id: 'personas', label: '面具' },
  {
    match: (a) => a.type === 'create_worldbook' || a.type === 'create_worldbook_entry',
    id: 'worldbooks',
    label: '世界书',
  },
  {
    match: (a) => a.type === 'create_prompt_preset' || a.type === 'apply_prompt_template',
    id: 'preset',
    label: '预设编排',
  },
  { match: (a) => a.type === 'create_text_rule', id: 'text', label: '正文规则' },
];

function resultTabs(turn: WorkbenchTurn): Array<{ id: SettingsTabId; label: string }> {
  const actions = turn.plan?.actions ?? [];
  const tabs: Array<{ id: SettingsTabId; label: string }> = [];
  for (const rule of RESULT_TAB_RULES) {
    if (actions.some(rule.match) && !tabs.some((t) => t.id === rule.id)) {
      tabs.push({ id: rule.id, label: rule.label });
    }
  }
  return tabs.slice(0, 3);
}

interface WorkbenchTurnCardProps {
  turn: WorkbenchTurn;
  /** 是否最近一条待确认的轮次：只有它展示「原值 → 新值」变更预览 */
  isPending: boolean;
  /** 选中项的试跑结果（只读 changes）：没有可预览项时为 null */
  previewChanges: FieldChange[] | null;
  onToggleAction: (turnId: string, index: number) => void;
  onApply: (turn: WorkbenchTurn) => void;
  onOpenSettings: (tab: SettingsTabId) => void;
  onClose: () => void;
}

/**
 * AI 管家对话流里的一轮消息：
 * 用户紫色气泡；助手卡片 = 引擎徽标 + 回复正文 + 警告 + 变更预览卡（逐条勾选 + 原值→新值 + 通栏「应用所选」）
 * + 已生效卡（直达设置页）+ 可折叠的手册依据。
 */
export const WorkbenchTurnCard: React.FC<WorkbenchTurnCardProps> = ({
  turn,
  isPending,
  previewChanges,
  onToggleAction,
  onApply,
  onOpenSettings,
  onClose,
}) => {
  if (turn.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-accent-solid px-3.5 py-2 text-xs leading-relaxed text-accent-fg shadow-soft">
          {turn.text}
        </div>
      </div>
    );
  }

  const hasPlan = !!turn.plan && turn.plan.actions.length > 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <Badge tone={turn.engine === 'online' ? 'info' : 'neutral'}>
          {turn.engine === 'online' ? '在线引擎' : '离线规则'}
        </Badge>
        {turn.applied && !turn.undone && <Badge tone="success">已应用</Badge>}
        {turn.undone && <Badge tone="warn">已撤销</Badge>}
      </div>

      {turn.text && (
        <div className="rounded-2xl rounded-bl-md border border-line bg-raised px-3.5 py-2.5 text-xs leading-relaxed text-fg shadow-soft">
          {turn.text}
        </div>
      )}

      {turn.note && (
        <Alert tone="warn" icon={<TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" />}>
          {turn.note}
        </Alert>
      )}

      {turn.dropped.length > 0 && (
        <Alert tone="danger" title="以下变更被拦下，未生效">
          <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
            {turn.dropped.map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        </Alert>
      )}

      {/* 变更预览卡：逐条勾选 + 原值 → 新值 + 通栏应用 */}
      {hasPlan && !turn.applied && turn.plan && (
        <div className="rounded-2xl border border-accent-line bg-accent-soft/40 p-2.5 shadow-soft">
          <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
            <span className="text-xs font-semibold text-fg">变更预览</span>
            <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] tabular-nums text-fg-muted">
              已选 {turn.selected.length} / {turn.plan.actions.length} 项
            </span>
          </div>
          <ul className="space-y-1.5">
            {turn.plan.actions.map((action, i) => {
              const desc = describeAction(action);
              const checked = turn.selected.includes(i);
              return (
                <li key={i}>
                  <label
                    className={
                      'flex cursor-pointer items-start gap-2 rounded-xl border px-2.5 py-2 transition-colors ' +
                      (checked
                        ? 'border-accent-line bg-surface'
                        : 'border-line bg-surface/50 opacity-70 hover:opacity-100')
                    }
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggleAction(turn.id, i)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-fg">{desc.label}</span>
                      <span className="block break-words text-[11px] leading-relaxed text-fg-subtle">
                        {desc.detail}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          {isPending && previewChanges && previewChanges.length > 0 && (
            <div className="mt-2 space-y-1.5 rounded-xl border border-line bg-surface px-2.5 py-2">
              <span className="block text-[11px] font-medium text-fg-muted">原值 → 新值</span>
              {previewChanges.map((c) => (
                <div
                  key={c.path}
                  className="flex flex-wrap items-baseline gap-1.5 text-[11px] leading-relaxed"
                >
                  <span className="text-fg-muted">{c.label}</span>
                  <span className="text-fg-subtle line-through">{formatValue(c.from)}</span>
                  <span className="text-fg-subtle">→</span>
                  <span className="font-semibold text-accent">{formatValue(c.to)}</span>
                  {c.localOnly && <Badge tone="warn">仅本地服务生效</Badge>}
                </div>
              ))}
            </div>
          )}

          <div className="mt-2.5">
            <Button
              size="sm"
              variant="primary"
              icon={<Check className="h-3.5 w-3.5" />}
              disabled={turn.selected.length === 0}
              onClick={() => onApply(turn)}
              className="w-full rounded-xl"
            >
              应用所选
            </Button>
          </div>
        </div>
      )}

      {/* 已应用的结果 */}
      {turn.applied && turn.changes && turn.changes.length > 0 && (
        <div className="rounded-2xl border border-success-line bg-success-soft/40 px-3 py-2.5">
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-success-fg">
            <Check className="h-3.5 w-3.5" />
            已生效
          </span>
          <div className="mt-1 space-y-0.5">
            {turn.changes.map((c) => (
              <div key={c.path} className="text-[11px] leading-relaxed text-fg">
                {c.label}：<span className="text-fg-subtle line-through">{formatValue(c.from)}</span> →{' '}
                <span className="font-medium text-fg">{formatValue(c.to)}</span>
              </div>
            ))}
          </div>
          {/* 新建的东西在设置页里，给一个直达入口，省得用户自己找 */}
          {!turn.undone && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {resultTabs(turn).map((tab) => (
                <Button
                  key={tab.id}
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    // 工作台 z-index 高于设置页，先关掉再跳，否则设置会被压在下面
                    onOpenSettings(tab.id);
                    onClose();
                  }}
                >
                  查看{tab.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 手册引用来源 */}
      {turn.manual.length > 0 && (
        <div className="space-y-1.5">
          <span className="flex items-center gap-1 text-[11px] text-fg-subtle">
            <BookOpen className="h-3 w-3" />
            手册依据
          </span>
          {turn.manual.map((m) => (
            <details key={m.id} className="rounded-lg border border-line bg-surface px-2 py-1.5">
              <summary className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-fg">
                <span className="min-w-0 truncate">{m.title}</span>
                <span className="flex shrink-0 items-center gap-1">
                  <Badge tone="neutral">{m.category}</Badge>
                  {m.tab && (
                    <IconButton
                      size="icon-sm"
                      label={`打开设置：${m.title}`}
                      onClick={() => onOpenSettings(m.tab!)}
                    >
                      <Send className="h-3 w-3" />
                    </IconButton>
                  )}
                </span>
              </summary>
              <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-fg-muted">
                {m.content}
              </p>
            </details>
          ))}
        </div>
      )}
    </div>
  );
};
