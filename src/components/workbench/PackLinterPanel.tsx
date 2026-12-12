import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, Wand2 } from 'lucide-react';
import type { Character, UserPersona, Worldbook } from '../../types/index.ts';
import type { TextRule } from '../../utils/regexRules.ts';
import {
  applyLintFix,
  lintModPack,
  simulatePromptDryRun,
  type LintFixResult,
  type LintIssue,
  type LintSeverity,
} from '../../utils/packLinter.ts';
import { Alert, Badge, Button, Input, type Tone } from '../ui/index.ts';

interface PackLinterPanelProps {
  character?: Character;
  worldbook?: Worldbook;
  regexRules: TextRule[];
  persona?: UserPersona;
  variables?: Record<string, string | number>;
  /** 写回修复结果：按字段落到角色卡 / 面具 / 世界书 / 正文规则 */
  onApplyFix?: (patch: LintFixResult['patch']) => void;
}

const SEVERITY_TONE: Record<LintSeverity, Tone> = {
  error: 'danger',
  warn: 'warn',
  info: 'info',
};

const SEVERITY_LABEL: Record<LintSeverity, string> = {
  error: '错误',
  warn: '警告',
  info: '提示',
};

export const PackLinterPanel: React.FC<PackLinterPanelProps> = ({
  character,
  worldbook,
  regexRules,
  persona,
  variables,
  onApplyFix,
}) => {
  const [dryInput, setDryInput] = useState('');
  const [drySeed, setDrySeed] = useState('dry-run');
  /** 待确认的自动修复：先摊开差异，点确认才写回 */
  const [pendingFix, setPendingFix] = useState<{
    title: string;
    result: LintFixResult;
  } | null>(null);
  const [fixNotice, setFixNotice] = useState<string | null>(null);

  const lintInput = useMemo(
    () => ({ character, worldbook, regexRules, persona, variables }),
    [character, worldbook, regexRules, persona, variables]
  );

  const issues: LintIssue[] = useMemo(() => lintModPack(lintInput), [lintInput]);

  const dryResult = useMemo(() => {
    const trimmed = dryInput.trim();
    if (!trimmed) return null;
    return simulatePromptDryRun({
      input: trimmed,
      character,
      worldbook,
      regexRules,
      worldState: variables,
      seed: drySeed || 'dry-run',
    });
  }, [dryInput, character, worldbook, regexRules, variables, drySeed]);

  return (
    // 不再写死 52dvh：跟随弹窗剩余高度，软键盘弹出时整体收缩而不是把输入区顶出屏幕
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
      {/* 静态体检区块 */}
      <section className="space-y-2 rounded-xl border border-line bg-raised/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
            <ShieldAlert className="h-3.5 w-3.5 text-accent" />
            <span>模组静态体检</span>
          </div>
          <Badge tone={issues.length === 0 ? 'success' : 'warn'}>
            {issues.length === 0 ? '0 项问题' : `${issues.length} 项待确认`}
          </Badge>
        </div>

        {issues.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-dashed border-line px-3 py-2 text-[11px] text-fg-muted">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
            <span>
              当前角色卡、世界书（{worldbook?.entries.length ?? 0} 条）、正文规则（{regexRules.length} 条）未发现死词条、坏正则或未初始化变量。
            </span>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {issues.map((issue, idx) => (
              <li
                key={`${issue.targetType}-${issue.targetId}-${idx}`}
                className="rounded-lg border border-line bg-surface px-2.5 py-2 text-[11px]"
              >
                <div className="flex items-center gap-1.5">
                  <Badge tone={SEVERITY_TONE[issue.severity]}>{SEVERITY_LABEL[issue.severity]}</Badge>
                  <span className="font-medium text-fg">{issue.message}</span>
                </div>
                <div className="mt-1 flex items-start gap-2">
                  <p className="min-w-0 flex-1 text-fg-subtle">{issue.suggestion}</p>
                  {issue.fix && onApplyFix && (
                    <Button
                      size="xs"
                      variant="ghost"
                      icon={<Wand2 className="h-3 w-3" />}
                      onClick={() => {
                        setFixNotice(null);
                        setPendingFix({
                          title: issue.message,
                          result: applyLintFix(lintInput, issue),
                        });
                      }}
                    >
                      一键修复
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {/* 修复预览：确认前不写任何存档 */}
        {pendingFix && (
          <div className="space-y-1.5 rounded-lg border border-accent-line bg-accent/10 px-2.5 py-2 text-[11px]">
            <div className="font-medium text-fg">修复预览</div>
            <p className="text-fg-muted">{pendingFix.title}</p>
            {pendingFix.result.changes.length === 0 ? (
              <p className="text-fg-subtle">这条问题已经不需要再改（可能此前已手动修复）。</p>
            ) : (
              <ul className="list-disc space-y-0.5 pl-4 text-fg-muted">
                {pendingFix.result.changes.map((change) => (
                  <li key={change}>{change}</li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setPendingFix(null)}>
                取消
              </Button>
              <Button
                size="xs"
                variant="primary"
                disabled={pendingFix.result.changes.length === 0}
                onClick={() => {
                  onApplyFix?.(pendingFix.result.patch);
                  setFixNotice(`已写入 ${pendingFix.result.changes.length} 项修复，可重新体检确认。`);
                  setPendingFix(null);
                }}
              >
                确认写入
              </Button>
            </div>
          </div>
        )}

        {fixNotice && (
          <Alert tone="success" icon={false}>
            {fixNotice}
          </Alert>
        )}
      </section>

      {/* 零成本 Dry-Run 试跑区块 */}
      <section className="space-y-2.5 rounded-xl border border-line bg-raised/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
            <Play className="h-3.5 w-3.5 text-accent" />
            <span>零成本 Dry-Run 试跑</span>
          </div>
          <span className="text-[10px] text-fg-subtle">不调用模型、不花 Token</span>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={dryInput}
            onChange={(e) => setDryInput(e.target.value)}
            placeholder="输入一句模拟台词，预览世界书命中与正则清洗效果…"
            aria-label="模拟玩家输入"
            enterKeyHint="done"
            className="h-10 sm:h-9"
          />
          <Button
            size="md"
            variant="secondary"
            onClick={() => setDrySeed(`dry-${Date.now()}`)}
            disabled={!dryInput.trim()}
            title="换一个随机种子，复测带概率的世界书条目"
            className="h-10 w-full shrink-0 sm:h-9 sm:w-auto"
          >
            换种子重测
          </Button>
        </div>

        {!dryResult ? (
          <Alert tone="info">
            输入任意台词后，可立即预览：命中了哪些世界书条目、正则清洗前后文本对比、字符与 Token 估算。
          </Alert>
        ) : (
          <div className="space-y-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-fg-subtle">命中世界书：</span>
              {dryResult.matchedTitles.length === 0 ? (
                <Badge tone="neutral">0 条</Badge>
              ) : (
                dryResult.matchedTitles.map((title, idx) => (
                  <Badge key={`${title}-${idx}`} tone="info">
                    {title}
                  </Badge>
                ))
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-lg border border-line bg-surface p-2">
                <div className="mb-1 flex items-center justify-between text-[10px] text-fg-subtle">
                  <span>清洗前（含宏展开）</span>
                  <span>
                    {dryResult.beforeRegex.chars} 字 / ~{dryResult.beforeRegex.tokens} tok
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words text-fg">{dryResult.beforeRegex.text}</p>
              </div>

              <div className="rounded-lg border border-line bg-surface p-2">
                <div className="mb-1 flex items-center justify-between text-[10px] text-fg-subtle">
                  <span>清洗后（最终展示）</span>
                  <span>
                    {dryResult.afterRegex.chars} 字 / ~{dryResult.afterRegex.tokens} tok
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words text-fg">{dryResult.afterRegex.text}</p>
              </div>
            </div>

            {dryResult.regexChanged && (
              <div className="flex items-center gap-1.5 text-[10px] text-fg-muted">
                <AlertTriangle className="h-3 w-3 text-accent" />
                <span>
                  正则规则已生效，字符变化 {dryResult.charsSaved >= 0 ? `-${dryResult.charsSaved}` : `+${-dryResult.charsSaved}`} 字（约 {dryResult.tokensSaved >= 0 ? `-${dryResult.tokensSaved}` : `+${-dryResult.tokensSaved}`} tok）。
                </span>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
