import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '../ui/index.ts';
import type { FeatureRecommendation } from '../../utils/featureRecommender.ts';

interface WorkbenchRecommendationsProps {
  recommendations: FeatureRecommendation[];
  onAction: (rec: FeatureRecommendation) => void;
  /** compact：移动端折叠区里用（按钮更小、留白更紧） */
  compact?: boolean;
}

/** 「推荐开启」清单：按当前配置现算，开了自动消失；桌面放右侧栏，移动端放顶部折叠区 */
export const WorkbenchRecommendations: React.FC<WorkbenchRecommendationsProps> = ({
  recommendations,
  onAction,
  compact = false,
}) => {
  if (recommendations.length === 0) {
    return (
      <p className="px-1 py-2 text-[11px] leading-relaxed text-fg-subtle">
        该开的都开好了。想让 AI 代劳，直接在下面说需求。
      </p>
    );
  }
  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      {recommendations.map((rec) => (
        <div
          key={rec.id}
          className="rounded-xl border border-line bg-surface px-2.5 py-2 shadow-soft"
        >
          <p className="text-xs font-medium text-fg">{rec.title}</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-fg-muted">{rec.reason}</p>
          <div className="mt-1.5 flex justify-end">
            <Button
              size="xs"
              variant="accent-soft"
              icon={<ArrowUpRight className="h-3 w-3" />}
              onClick={() => onAction(rec)}
              className="rounded-full"
            >
              {rec.action.label}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
};
