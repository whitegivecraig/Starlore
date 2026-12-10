import React from 'react';
import { BookOpen, Clock, CloudSun, MapPin, X } from 'lucide-react';
import type { LocationCardStatus } from '../../utils/locationCard.ts';

interface LocationCardProps {
  status: LocationCardStatus;
  onClose: () => void;
  onOpenWorldbooks: () => void;
}

const SOURCE_LABELS: Record<LocationCardStatus['source'], string> = {
  variable: '变量同步',
  marker: '剧情识别',
  worldbook: '世界书',
  none: '待识别',
};

export const LocationCard: React.FC<LocationCardProps> = ({
  status,
  onClose,
  onOpenWorldbooks,
}) => {
  return (
    <aside
      aria-label="当前地点状态卡片"
      className="mx-3 mt-2 shrink-0 rounded-2xl border border-line bg-raised/92 px-3 py-2.5 text-xs shadow-pop backdrop-blur sm:absolute sm:top-3 sm:right-4 sm:z-20 sm:mx-0 sm:mt-0 sm:w-64"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-accent" />
          <span className="truncate">当前地点</span>
          <span className="shrink-0 rounded-full border border-line/70 bg-surface/80 px-1.5 py-0.5 text-[10px] font-normal text-fg-subtle">
            {SOURCE_LABELS[status.source]}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭地点卡片"
          className="rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-1.5 space-y-1.5">
        <div className="text-sm font-semibold text-fg">
          {status.location || '尚未记录当前地点'}
        </div>

        {(status.time || status.weather) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
            {status.time && (
              <span className="inline-flex items-center gap-1 rounded-md bg-surface/80 px-1.5 py-0.5">
                <Clock className="h-3 w-3 text-accent" />
                {status.time}
              </span>
            )}
            {status.weather && (
              <span className="inline-flex items-center gap-1 rounded-md bg-surface/80 px-1.5 py-0.5">
                <CloudSun className="h-3 w-3 text-accent" />
                {status.weather}
              </span>
            )}
          </div>
        )}

        {status.loreSummary ? (
          <p className="line-clamp-3 rounded-lg bg-inset/60 px-2 py-1.5 text-[11px] leading-relaxed text-fg-muted">
            {status.loreSummary}
          </p>
        ) : (
          !status.location && (
            <p className="text-[11px] leading-relaxed text-fg-subtle">
              剧情切换到新场景、触发世界书地点词条，或变量表写入「当前地点 / location」后会自动更新。
            </p>
          )
        )}

        <div className="flex justify-end pt-0.5">
          <button
            type="button"
            onClick={onOpenWorldbooks}
            className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline cursor-pointer"
          >
            <BookOpen className="h-3 w-3" />
            世界书地点设定
          </button>
        </div>
      </div>
    </aside>
  );
};
