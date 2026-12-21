import React from 'react';
import { BookOpen, Minus, Plus, RotateCcw } from 'lucide-react';
import { useReadingPrefs } from '../../hooks/useReadingPrefs.ts';
import {
  DEFAULT_READING_PREFS,
  READING_FONT_SIZES,
  type ReadingFontFamily,
  type ReadingFontSize,
  type ReadingLineHeight,
  type ReadingWidth,
} from '../../utils/readingPrefs.ts';
import { MessageContent } from '../MessageContent.tsx';
import { cn } from '../ui/cn.ts';
import { Badge, Button, IconButton, SectionCard } from '../ui/index.ts';

const READING_PREVIEW_TEXT = [
  '*她抬手把窗推开一条缝*，潮湿的风卷着雨声涌进来。',
  '',
  '“你终于来了。”她把伞靠在门边，声音很轻，却刚好盖过屋檐滴水。',
  '',
  '远处的钟楼敲了十一下，桌面上的茶还温着，像是一直在等这一刻。',
].join('\n');

const SIZE_PRESETS: ReadonlyArray<{ label: string; size: ReadingFontSize }> = [
  { label: '小', size: 14 },
  { label: '标准', size: 15 },
  { label: '大', size: 17 },
  { label: '更大', size: 19 },
  { label: '超大', size: 21 },
];

/** 字号对应的语义档位名（与设置页徽标文案一致） */
const describeReadSize = (fontSize: number): string => {
  if (fontSize <= 14) return '小';
  if (fontSize === 15) return '标准';
  if (fontSize <= 17) return '大';
  if (fontSize <= 19) return '更大';
  return '超大';
};

const LINE_HEIGHT_OPTIONS: Array<{ value: ReadingLineHeight; label: string }> = [
  { value: 1.6, label: '紧凑' },
  { value: 1.82, label: '标准' },
  { value: 2.05, label: '宽松' },
];

const WIDTH_OPTIONS: Array<{ value: ReadingWidth; label: string }> = [
  { value: 'standard', label: '标准' },
  { value: 'wide', label: '宽' },
  { value: 'full', label: '铺满' },
];

const FONT_OPTIONS: Array<{ value: ReadingFontFamily; label: string }> = [
  { value: 'system', label: '系统字体' },
  { value: 'serif', label: '衬线字体' },
];

const chipClass = (active: boolean) =>
  cn(
    'rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
    active
      ? 'border-accent bg-accent-soft text-accent-fg'
      : 'border-line bg-raised text-fg-muted hover:border-line-strong hover:text-fg'
  );

/** 正文阅读偏好：字号 / 行高 / 阅读宽度 / 字体。只影响聊天气泡正文，不随存档同步。 */
export const ReadingPrefsSection: React.FC = () => {
  const { prefs, updatePrefs, stepFontSize, resetPrefs } = useReadingPrefs();
  const minSize = READING_FONT_SIZES[0];
  const maxSize = READING_FONT_SIZES[READING_FONT_SIZES.length - 1];
  const isDefault =
    prefs.fontSize === DEFAULT_READING_PREFS.fontSize &&
    prefs.lineHeight === DEFAULT_READING_PREFS.lineHeight &&
    prefs.readingWidth === DEFAULT_READING_PREFS.readingWidth &&
    prefs.fontFamily === DEFAULT_READING_PREFS.fontFamily;

  return (
    <SectionCard
      title="正文阅读"
      icon={<BookOpen className="h-3.5 w-3.5 text-accent" />}
      aside={
        <Badge tone="info">
          {describeReadSize(prefs.fontSize)} · {prefs.fontSize}px
        </Badge>
      }
      bodyClassName="space-y-3"
    >
      <div data-setting-anchor="reading-prefs" className="space-y-3">
        <p className="text-[11px] leading-relaxed text-fg-muted">
          只影响聊天气泡里的正文排版，不改设置面板与顶栏字号。偏好保存在本机，不随存档导出或同步。
        </p>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="w-12 shrink-0 text-[11px] font-medium text-fg">字号</span>
          <div className="flex items-center gap-0.5 rounded-lg border border-line bg-inset px-1 py-0.5">
            <IconButton
              size="icon-sm"
              label="减小正文字号（Alt + −）"
              disabled={prefs.fontSize <= minSize}
              onClick={() => stepFontSize(-1)}
            >
              <Minus className="h-3.5 w-3.5" />
            </IconButton>
            <span
              data-reading-size
              className="min-w-12 text-center text-xs font-semibold tabular-nums text-fg"
            >
              {prefs.fontSize}px
            </span>
            <IconButton
              size="icon-sm"
              label="增大正文字号（Alt + +）"
              disabled={prefs.fontSize >= maxSize}
              onClick={() => stepFontSize(1)}
            >
              <Plus className="h-3.5 w-3.5" />
            </IconButton>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="字号预设">
            {SIZE_PRESETS.map((preset) => (
              <button
                key={preset.size}
                type="button"
                data-reading-preset={`size-${preset.size}`}
                aria-pressed={prefs.fontSize === preset.size}
                onClick={() => updatePrefs({ fontSize: preset.size })}
                className={chipClass(prefs.fontSize === preset.size)}
              >
                {preset.label} {preset.size}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="w-12 shrink-0 text-[11px] font-medium text-fg">行高</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="正文行高">
            {LINE_HEIGHT_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                data-reading-preset={`line-${option.value}`}
                aria-pressed={prefs.lineHeight === option.value}
                onClick={() => updatePrefs({ lineHeight: option.value })}
                className={chipClass(prefs.lineHeight === option.value)}
              >
                {option.label} {option.value}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="w-12 shrink-0 text-[11px] font-medium text-fg">宽度</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="正文阅读宽度">
            {WIDTH_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                data-reading-preset={`width-${option.value}`}
                aria-pressed={prefs.readingWidth === option.value}
                onClick={() => updatePrefs({ readingWidth: option.value })}
                className={chipClass(prefs.readingWidth === option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="w-12 shrink-0 text-[11px] font-medium text-fg">字体</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="正文字体">
            {FONT_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                data-reading-preset={`font-${option.value}`}
                aria-pressed={prefs.fontFamily === option.value}
                onClick={() => updatePrefs({ fontFamily: option.value })}
                className={chipClass(prefs.fontFamily === option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div
          aria-label="阅读效果预览"
          className="space-y-2 rounded-xl border border-line bg-inset/60 p-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-fg-muted">实时预览</span>
            <Button
              size="xs"
              variant="ghost"
              icon={<RotateCcw className="h-3 w-3" />}
              disabled={isDefault}
              onClick={resetPrefs}
            >
              恢复默认
            </Button>
          </div>
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-2.5 py-2.5">
            <div className="flex justify-end">
              <div className="bubble bubble-user">
                <MessageContent content="*我推开门* “今晚的雨真大。”" tone="accent" />
              </div>
            </div>
            <div className="flex justify-start">
              <div className="bubble bubble-ai">
                <MessageContent content={READING_PREVIEW_TEXT} tone="surface" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </SectionCard>
  );
};