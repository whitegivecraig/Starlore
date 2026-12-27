import React from 'react';
import type { PackPrecheckResult } from '../../utils/packPrecheck.ts';
import type { StarlorePackSummary } from '../../utils/starlorePack.ts';
import { Alert, Badge, Button } from '../ui/index.ts';

interface ModulePackPrecheckProps {
  summary: StarlorePackSummary;
  precheck: PackPrecheckResult;
  notes?: string[];
  onCancel: () => void;
  onConfirm: () => void;
}

export const ModulePackPrecheck: React.FC<ModulePackPrecheckProps> = ({
  summary,
  precheck,
  notes = [],
  onCancel,
  onConfirm,
}) => (
  <div className="space-y-3 rounded-xl border border-line-strong bg-surface p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs font-medium text-fg">「{summary.name}」将导入</span>
      <Badge tone="neutral">角色 {summary.characters}</Badge>
    </div>

    <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
      <div className="rounded-lg bg-hover px-2 py-1.5">
        <div className="font-semibold text-fg">{summary.worldbooks}</div>
        <div className="text-fg-muted">世界书</div>
      </div>
      <div className="rounded-lg bg-hover px-2 py-1.5">
        <div className="font-semibold text-fg">{summary.textRules}</div>
        <div className="text-fg-muted">规则</div>
      </div>
      <div className="rounded-lg bg-hover px-2 py-1.5">
        <div className="font-semibold text-fg">{summary.extensions}</div>
        <div className="text-fg-muted">扩展</div>
      </div>
      <div className="rounded-lg bg-hover px-2 py-1.5">
        <div className="font-semibold text-fg">{summary.mediaRefs}</div>
        <div className="text-fg-muted">媒体引用</div>
      </div>
    </div>

    <p className="text-[11px] leading-relaxed text-fg-muted">
      {summary.deduplicatedMedia > 0
        ? `媒体按内容哈希去重，已省下 ${summary.deduplicatedMedia} 次重复存储；`
        : ''}
      {summary.uiSkinId ? `附带 UI 皮肤（${summary.uiSkinId}）；` : '不含 UI 皮肤；'}
      {summary.trpgPreset ? `附带 TRPG 规则（${summary.trpgPreset}）；` : '不含 TRPG 规则；'}
      {summary.promptBlocks > 0 ? `附带 ${summary.promptBlocks} 个提示块。` : '不含提示词预设。'}
    </p>

    {notes.length > 0 && (
      <Alert tone="info">
        <ul className="space-y-0.5 text-[11px]">
          {notes.slice(0, 4).map((note, i) => (
            <li key={i}>{note}</li>
          ))}
        </ul>
      </Alert>
    )}

    <div className="space-y-1.5" data-testid="pack-precheck">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-fg">
        <span>导入前预检</span>
        {precheck.issues.length === 0 ? (
          <Badge tone="success">未发现风险</Badge>
        ) : (
          <>
            {precheck.errors > 0 && <Badge tone="danger">{precheck.errors} 项错误</Badge>}
            {precheck.warns > 0 && <Badge tone="warn">{precheck.warns} 项告警</Badge>}
            {precheck.infos > 0 && <Badge tone="neutral">{precheck.infos} 项提示</Badge>}
          </>
        )}
      </div>
      {precheck.extensionNotices.map((n) => (
        <Alert key={n.id} tone={n.risky ? 'warn' : 'info'}>
          <span className="text-[11px]">
            扩展「{n.name}」将获得权限：{n.labels.join('、')}
          </span>
        </Alert>
      ))}
      {precheck.issues.length > 0 && (
        <ul className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
          {precheck.issues.slice(0, 20).map((issue, i) => (
            <li
              key={`${issue.targetType}-${issue.targetId}-${i}`}
              className="rounded-lg border border-line px-2 py-1.5 text-[11px]"
            >
              <div className="flex items-center gap-1.5">
                <Badge
                  tone={
                    issue.severity === 'error'
                      ? 'danger'
                      : issue.severity === 'warn'
                        ? 'warn'
                        : 'neutral'
                  }
                >
                  {issue.severity === 'error' ? '错误' : issue.severity === 'warn' ? '告警' : '提示'}
                </Badge>
                <span className="min-w-0 font-medium text-fg">{issue.message}</span>
              </div>
              <p className="mt-0.5 text-fg-subtle">{issue.suggestion}</p>
            </li>
          ))}
          {precheck.issues.length > 20 && (
            <li className="text-[11px] text-fg-muted">
              另有 {precheck.issues.length - 20} 项未展开，可导入后到工作台体检查看。
            </li>
          )}
        </ul>
      )}
    </div>

    <div className="flex justify-end gap-2">
      <Button size="sm" onClick={onCancel}>
        取消
      </Button>
      <Button size="sm" variant="primary" onClick={onConfirm}>
        {precheck.errors > 0 ? '已知风险，仍要导入' : '确认导入'}
      </Button>
    </div>
  </div>
);
