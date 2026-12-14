/**
 * 档案尾部区块：自定义 MVU 状态卡、本场世界书、剧情阶段目标与侧栏沙盒扩展。
 *
 * 从 SceneStatusDrawer 抽出的 memo 区块，统一处理「管理入口」跳转回调。
 */
import React from 'react';
import { BookOpen, Puzzle, Route, Sliders } from 'lucide-react';
import type { ChatSession, StarloreExtension, Worldbook } from '../../types/index.ts';
import type { readCustomVariables } from '../../utils/affection.ts';
import { SandboxFrame } from '../SandboxFrame.tsx';
import { Badge, Button, EmptyState, SectionCard } from '../ui/index.ts';

interface SceneExtensionsSectionProps {
  customVars: ReturnType<typeof readCustomVariables>;
  activeWorldbook?: Worldbook;
  matchedEntries: string[];
  plot: NonNullable<ChatSession['plot']> | null;
  sideExtensions: StarloreExtension[];
  onManageWorldbooks: () => void;
  onAdjustPlot: () => void;
  onManageExtensions: () => void;
  onSendDirective?: (text: string) => void;
}

export const SceneExtensionsSection: React.FC<SceneExtensionsSectionProps> = React.memo(({
  customVars,
  activeWorldbook,
  matchedEntries,
  plot,
  sideExtensions,
  onManageWorldbooks,
  onAdjustPlot,
  onManageExtensions,
  onSendDirective,
}) => (
  <>
    {/* ── 自定义 MVU 状态变量 ─────────────────────────── */}
    {customVars.length > 0 && (
      <SectionCard
        title="自定义状态 / 属性变量"
        icon={<Sliders className="h-3.5 w-3.5 text-accent" />}
        bodyClassName="grid grid-cols-2 gap-2"
      >
        {customVars.map((item) => (
          <div
            key={item.key}
            className="rounded-xl border border-line bg-inset/60 px-2.5 py-2"
          >
            <div className="truncate text-[11px] text-fg-muted">{item.key}</div>
            <div className="mt-0.5 truncate text-xs font-semibold text-fg tabular-nums">
              {String(item.value)}
            </div>
          </div>
        ))}
      </SectionCard>
    )}

    {/* ── 已激活的世界书与设定 ────────────────────────── */}
    <SectionCard
      title="本场世界书与触发条目"
      icon={<BookOpen className="h-3.5 w-3.5 text-accent" />}
      aside={
        <button
          type="button"
          onClick={onManageWorldbooks}
          className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
        >
          管理世界书
        </button>
      }
      bodyClassName="space-y-2"
    >
      {activeWorldbook ? (
        <>
          <div className="text-xs text-fg-muted">
            当前绑定：<span className="font-medium text-fg">{activeWorldbook.name}</span>（共{' '}
            {activeWorldbook.entries.length} 条）
          </div>
          {matchedEntries.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {matchedEntries.map((title) => (
                <Badge key={title} tone="success">
                  {title}
                </Badge>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-fg-subtle">
              本轮暂无关键词条目命中，随剧情提到地名/物品/势力会自动激活。
            </p>
          )}
        </>
      ) : (
        <EmptyState
          icon={<BookOpen className="h-4 w-4" />}
          title="暂未绑定世界书"
          hint="剧情里出现【新地点】或【新设定】时会自动创建并绑定。"
        />
      )}
    </SectionCard>

    {/* ── 剧情阶段目标 ───────────────────────────────── */}
    {plot && plot.goals.length > 0 && (
      <SectionCard
        title="剧情阶段目标"
        icon={<Route className="h-3.5 w-3.5 text-accent" />}
        aside={
          <Button size="xs" onClick={onAdjustPlot}>
            调整大纲
          </Button>
        }
        bodyClassName="space-y-1.5"
      >
        {plot.goals.map((g, i) => (
          <div key={g.id} className="flex items-start gap-2 text-xs">
            <Badge tone={g.done ? 'success' : 'neutral'}>{g.done ? '已达成' : `#${i + 1}`}</Badge>
            <span className={g.done ? 'text-fg-muted line-through' : 'text-fg'}>{g.text}</span>
          </div>
        ))}
      </SectionCard>
    )}

    {/* ── 侧栏沙盒扩展面板 ────────────────────────────── */}
    {sideExtensions.map((ext) => (
      <SectionCard
        key={ext.id}
        title={ext.name}
        icon={<Puzzle className="h-3.5 w-3.5 text-accent" />}
        aside={
          <button
            type="button"
            onClick={onManageExtensions}
            className="shrink-0 rounded px-1 py-1 text-[11px] text-accent hover:underline cursor-pointer"
          >
            管理扩展
          </button>
        }
      >
        <SandboxFrame
          html={ext.html}
          title={ext.name}
          permissions={ext.permissions}
          onSendDirective={onSendDirective}
        />
      </SectionCard>
    ))}
  </>
));
