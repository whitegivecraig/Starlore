import React, { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { splitContentSegments, tokenizeInline } from '../utils/messageParser.ts';
import { InlineErrorBoundary } from './ErrorBoundary.tsx';
import { SandboxFrame } from './SandboxFrame.tsx';
import { cn } from './ui/cn.ts';

interface MessageContentProps {
  content: string;
  /**
   * surface：气泡在页面底色上（AI 回复），旁白用暖色、对白用高亮色；
   * accent：气泡本身是彩色渐变（我的发言），旁白只降透明度，避免撞色。
   */
  tone?: 'surface' | 'accent';
  /** 是否正在流式生成中：用于折叠尚未闭合的 HTML 状态卡源码 */
  streaming?: boolean;
}

/**
 * 角色扮演文本的轻量排版：
 * - 支持基础 Markdown（**粗体**、*动作/斜体*、`行内代码`、# 标题、> 引用、列表、--- 分隔线、代码块）
 * - “对话” 或 "对话" → 加粗高亮
 * - 内嵌 HTML/CSS/JS 状态栏卡片 → 在隔离 iframe 沙盒中安全渲染（流式未闭合时自动折叠占位）
 */
const LONG_MESSAGE_THRESHOLD = 12_000;
const LONG_MESSAGE_PREVIEW = 6_000;

export const MessageContent: React.FC<MessageContentProps> = React.memo(
  ({ content, tone = 'surface', streaming = false }) => {
    const [expanded, setExpanded] = useState(false);
    const isLong = !streaming && content.length > LONG_MESSAGE_THRESHOLD;
    const visibleContent = useMemo(() => {
      if (!isLong || expanded) return content;
      const cut = content.lastIndexOf('\n', LONG_MESSAGE_PREVIEW);
      const end = cut > LONG_MESSAGE_PREVIEW * 0.5 ? cut : LONG_MESSAGE_PREVIEW;
      return `${content.slice(0, end)}\n…`;
    }, [content, isLong, expanded]);

    const segments = useMemo(
      () => splitContentSegments(visibleContent, streaming),
      [visibleContent, streaming]
    );

    const actionClass =
      tone === 'surface' ? 'italic text-[color:var(--prose-action)]' : 'italic opacity-75';
    const speechClass =
      tone === 'surface' ? 'font-medium text-[color:var(--prose-speech)]' : 'font-medium';
    const codeClass =
      tone === 'surface'
        ? 'rounded bg-inset px-1.5 py-0.5 font-mono text-[13px] text-fg'
        : 'rounded bg-black/20 px-1.5 py-0.5 font-mono text-[13px]';

    const renderInline = (line: string, lineIdx: number) => {
      const tokens = tokenizeInline(line);
      return tokens.map((token, idx) => {
        const key = `${lineIdx}-${idx}`;
        switch (token.kind) {
          case 'code':
            return (
              <code key={key} className={codeClass}>
                {token.value}
              </code>
            );
          case 'bold-italic':
            return (
              <strong key={key} className={cn('font-semibold', actionClass)}>
                {token.value}
              </strong>
            );
          case 'bold':
            return (
              <strong key={key} className="font-semibold">
                {token.value}
              </strong>
            );
          case 'action':
            return (
              <span key={key} className={actionClass}>
                {token.value}
              </span>
            );
          case 'speech':
            return (
              <span key={key} className={speechClass}>
                {token.value}
              </span>
            );
          default:
            return <span key={key}>{token.value}</span>;
        }
      });
    };

    const renderLine = (line: string, i: number) => {
      const trimmed = line.trim();
      if (trimmed === '') {
        return <div key={i} className="h-1.5" />;
      }
      if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        return <hr key={i} className="my-2.5 border-line" />;
      }
      const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (heading) {
        const level = heading[1].length;
        const sizeCls =
          level === 1
            ? 'text-base font-bold'
            : level === 2
              ? 'text-[15px] font-bold'
              : 'text-sm font-semibold';
        return (
          <div key={i} className={cn('pt-1', sizeCls)}>
            {renderInline(heading[2], i)}
          </div>
        );
      }
      if (trimmed.startsWith('> ')) {
        return (
          <blockquote
            key={i}
            className={cn(
              'border-l-2 pl-2.5 whitespace-pre-wrap',
              tone === 'surface'
                ? 'border-accent/50 text-fg-muted'
                : 'border-white/40 opacity-90'
            )}
          >
            {renderInline(trimmed.slice(2), i)}
          </blockquote>
        );
      }
      const ul = /^[-*•]\s+(.+)$/.exec(trimmed);
      if (ul) {
        return (
          <div key={i} className="flex gap-2 pl-1">
            <span className="select-none opacity-60">•</span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap">{renderInline(ul[1], i)}</span>
          </div>
        );
      }
      const ol = /^(\d+[.)])\s+(.+)$/.exec(trimmed);
      if (ol) {
        return (
          <div key={i} className="flex gap-1.5 pl-1">
            <span className="shrink-0 select-none opacity-70 tabular-nums">{ol[1]}</span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap">{renderInline(ol[2], i)}</span>
          </div>
        );
      }
      return (
        <p key={i} className="whitespace-pre-wrap">
          {renderInline(line, i)}
        </p>
      );
    };

    return (
      <div
        className={cn(
          'space-y-2 text-[15px] break-words',
          tone === 'surface' ? 'leading-[1.82]' : 'leading-relaxed'
        )}
      >
        {segments.map((seg, segIdx) => {
          if (seg.kind === 'html') {
            return (
              <InlineErrorBoundary
                key={`html-${segIdx}`}
                fallbackText="状态卡片渲染异常，已安全隔离。"
              >
                <SandboxFrame html={seg.value} />
              </InlineErrorBoundary>
            );
          }
          if (seg.kind === 'html-pending') {
            return (
              <div
                key={`html-pending-${segIdx}`}
                className="flex items-center gap-2 rounded-xl border border-line bg-inset/80 px-3 py-2 text-xs text-fg-muted"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                <span>正在绘制交互状态卡片…</span>
              </div>
            );
          }
          if (seg.kind === 'code') {
            return (
              <pre
                key={`code-${segIdx}`}
                className="overflow-x-auto rounded-xl border border-line bg-inset p-3 font-mono text-xs leading-relaxed text-fg"
              >
                <code>{seg.value}</code>
              </pre>
            );
          }
          const paragraphs = seg.value.split(/\n/);
          return (
            <React.Fragment key={`text-${segIdx}`}>
              {paragraphs.map((line, i) => renderLine(line, i))}
            </React.Fragment>
          );
        })}
        {isLong && (
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                tone === 'surface'
                  ? 'border-line bg-inset text-fg-muted hover:border-accent-line hover:text-fg'
                  : 'border-white/25 bg-black/15 text-white/90 hover:bg-black/25'
              )}
            >
              {expanded
                ? '收起长文'
                : `展开全文（共 ${content.length.toLocaleString()} 字）`}
            </button>
          </div>
        )}
      </div>
    );
  }
);
