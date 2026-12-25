import React from 'react';
import { Minus, Plus, Type } from 'lucide-react';
import { useReadingPrefs } from '../../hooks/useReadingPrefs.ts';
import { READING_FONT_SIZES } from '../../utils/readingPrefs.ts';

/**
 * 顶栏「更多玩法 / 更多操作」菜单里的阅读字号快捷行。
 * 只做 A− / A+ 两键微调，完整设置仍走 设置 → 模型与引擎 → 界面与正文 → 正文阅读。
 */
export const ReadingQuickItem: React.FC = () => {
  const { prefs, stepFontSize } = useReadingPrefs();
  const minSize = READING_FONT_SIZES[0];
  const maxSize = READING_FONT_SIZES[READING_FONT_SIZES.length - 1];
  const btnClass =
    'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line bg-inset text-fg-muted transition-colors hover:border-accent-line hover:text-fg disabled:cursor-default disabled:opacity-35 cursor-pointer';

  return (
    <div
      data-reading-quick
      className="mt-0.5 flex items-center gap-2 border-t border-line/70 px-2 pb-1 pt-2 text-xs text-fg-muted"
    >
      <span className="shrink-0 text-fg-subtle">
        <Type className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1 truncate">阅读字号</span>
      <button
        type="button"
        aria-label="减小正文字号"
        disabled={prefs.fontSize <= minSize}
        onClick={() => stepFontSize(-1)}
        className={btnClass}
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <span className="min-w-9 text-center text-[11px] tabular-nums text-fg">{prefs.fontSize}px</span>
      <button
        type="button"
        aria-label="增大正文字号"
        disabled={prefs.fontSize >= maxSize}
        onClick={() => stepFontSize(1)}
        className={btnClass}
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};