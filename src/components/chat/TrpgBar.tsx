import React, { useState } from 'react';
import { Dices, Send, X } from 'lucide-react';
import type { PendingCheckRequest } from '../../utils/trpgEngine.ts';
import { rollDiceExpression } from '../../utils/trpgEngine.ts';
import { Button } from '../ui/index.ts';

const QUICK_DICE: { label: string; expr: string; title: string }[] = [
  { label: '1d20', expr: '1d20', title: '投 1d20' },
  { label: '优势', expr: '2d20kh1', title: 'DND 优势：投 2d20 取高值' },
  { label: '劣势', expr: '2d20kl1', title: 'DND 劣势：投 2d20 取低值' },
  { label: '1d100', expr: '1d100', title: '投 1d100（百分骰）' },
  { label: '2d6', expr: '2d6', title: '投 2d6' },
  { label: '1d6', expr: '1d6', title: '投 1d6' },
];

interface TrpgBarProps {
  pendingChecks: PendingCheckRequest[];
  diceTrayOpen: boolean;
  isStreaming: boolean;
  onQuickCheck: (label: string, target: number, mode: 'dc' | 'coc') => void;
  onSendRollSummary: (summaryText: string) => void;
  onCloseTray: () => void;
}

export const TrpgBar: React.FC<TrpgBarProps> = ({
  pendingChecks,
  diceTrayOpen,
  isStreaming,
  onQuickCheck,
  onSendRollSummary,
  onCloseTray,
}) => {
  const [customExpr, setCustomExpr] = useState('');
  const [exprError, setExprError] = useState(false);

  if (pendingChecks.length === 0 && !diceTrayOpen) return null;

  const triggerCustomRoll = () => {
    const raw = customExpr.trim();
    if (!raw || isStreaming) return;
    const normalized = raw.startsWith('/') ? raw.replace(/^\/(?:roll|r)\s+/i, '').replace(/^\/coc\s+/i, 'coc ') : raw;
    const result = rollDiceExpression(normalized);
    if (!result) {
      setExprError(true);
      return;
    }
    setExprError(false);
    setCustomExpr('');
    onSendRollSummary(result.summaryText);
  };

  return (
    <div className="mx-3 mb-2 space-y-1.5 sm:mx-5">
      {pendingChecks.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-warn-line/60 bg-warn-soft/40 px-3 py-1.5 text-xs">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warn-fg">
            <Dices className="h-3.5 w-3.5" />
            待检定：
          </span>
          {pendingChecks.map((chk) => (
            <Button
              key={`${chk.mode}-${chk.label}-${chk.target}`}
              size="xs"
              disabled={isStreaming}
              onClick={() => onQuickCheck(chk.label, chk.target, chk.mode)}
              title={
                chk.mode === 'coc'
                  ? `投 1d100（技能 ${chk.target}）`
                  : `投 1d20 对比 DC ${chk.target}`
              }
            >
              <Dices className="h-3 w-3" />
              {chk.label} ({chk.mode === 'coc' ? `技能 ${chk.target}` : `DC ${chk.target}`})
            </Button>
          ))}
        </div>
      )}

      {diceTrayOpen && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-raised/90 px-3 py-2 text-xs shadow-sm">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-muted">
            <Dices className="h-3.5 w-3.5 text-accent" />
            骰子盘
          </span>
          {QUICK_DICE.map((d) => (
            <Button
              key={d.expr}
              size="xs"
              disabled={isStreaming}
              title={d.title}
              onClick={() => {
                const res = rollDiceExpression(d.expr);
                if (res) onSendRollSummary(res.summaryText);
              }}
            >
              {d.label}
            </Button>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              triggerCustomRoll();
            }}
            className="flex min-w-[150px] flex-1 items-center gap-1"
          >
            <input
              type="text"
              value={customExpr}
              onChange={(e) => {
                setCustomExpr(e.target.value);
                if (exprError) setExprError(false);
              }}
              placeholder="自定义如 2d6+3 / coc 65"
              className={`min-w-0 flex-1 rounded-lg border bg-surface/80 px-2 py-1 text-[11px] text-fg placeholder:text-fg-subtle focus:outline-none ${
                exprError ? 'border-danger-line' : 'border-line'
              }`}
            />
            <Button
              type="submit"
              size="xs"
              variant="primary"
              disabled={isStreaming || !customExpr.trim()}
              title="投掷自定义骰子并发送结果"
            >
              <Send className="h-3 w-3" />
              投掷
            </Button>
          </form>
          <button
            type="button"
            onClick={onCloseTray}
            className="ml-auto rounded p-1 text-fg-muted hover:bg-hover cursor-pointer"
            aria-label="收起骰子盘"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
