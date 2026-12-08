import React, { useMemo } from 'react';
import { InlineErrorBoundary } from './ErrorBoundary';
import { SandboxFrame } from './SandboxFrame';
import { cn } from './ui/cn';

interface MessageContentProps {
  content: string;
  /**
   * surface：气泡在页面底色上（AI 回复），旁白用暖色、对白用高亮色；
   * accent：气泡本身是彩色渐变（我的发言），旁白只降透明度，避免撞色。
   */
  tone?: 'surface' | 'accent';
}

type ContentSegment =
  | { kind: 'text'; value: string }
  | { kind: 'html'; value: string };

/**
 * 识别文本中的前端状态栏 / HTML 卡片块：
 * 1. ```html ... ``` 代码块（内部含 HTML 标签）
 * 2. 顶层成对的 <html>...</html> / <style>...</style> / <details>...</details> /
 *    <div ...>...</div> / <section ...>...</section> / <table ...>...</table>
 */
const HTML_BLOCK_RE =
  /(```html\s*\n[\s\S]*?<[a-zA-Z][^>]*>[\s\S]*?\n```|<html[\s>][\s\S]*?<\/html>|<style[\s>][\s\S]*?<\/style>(?:\s*<(?:div|section|table|details)[\s>][\s\S]*?<\/(?:div|section|table|details)>)?|<(div|section|table|details)(?:\s[^>]*)?>[\s\S]*?<\/\2>)/gi;

function splitContentSegments(raw: string): ContentSegment[] {
  if (!raw || (!raw.includes('<') && !raw.includes('```html'))) {
    return [{ kind: 'text', value: raw }];
  }

  const segments: ContentSegment[] = [];
  let lastIndex = 0;
  HTML_BLOCK_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = HTML_BLOCK_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const textPart = raw.slice(lastIndex, match.index);
      if (textPart.trim()) {
        segments.push({ kind: 'text', value: textPart });
      }
    }
    let html = match[0];
    if (/^```html/i.test(html)) {
      html = html.replace(/^```html\s*\n?/i, '').replace(/\n?```$/, '');
    }
    segments.push({ kind: 'html', value: html });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    const tail = raw.slice(lastIndex);
    if (tail.trim() || segments.length === 0) {
      segments.push({ kind: 'text', value: tail });
    }
  }

  return segments.length > 0 ? segments : [{ kind: 'text', value: raw }];
}

/**
 * 角色扮演文本的轻量排版：
 * - *动作 / 旁白* → 斜体 + 暖色，和对白区分开
 * - “对话” 或 "对话" → 加粗高亮
 * - 内嵌 HTML/CSS/JS 状态栏卡片 → 在隔离 iframe 沙盒中安全渲染
 */
export const MessageContent: React.FC<MessageContentProps> = React.memo(
  ({ content, tone = 'surface' }) => {
    const segments = useMemo(() => splitContentSegments(content), [content]);

    const actionClass =
      tone === 'surface' ? 'italic text-[color:var(--prose-action)]' : 'italic opacity-75';
    const speechClass =
      tone === 'surface' ? 'font-medium text-[color:var(--prose-speech)]' : 'font-medium';

    const renderInline = (line: string, lineIdx: number) => {
      // 匹配 *...* 或 “...” 或 "..."
      const tokens = line.split(/(\*[^*]+\*|“[^”]+”|"[^"]+")/g);
      return tokens.map((token, idx) => {
        if (!token) return null;
        const key = `${lineIdx}-${idx}`;
        if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
          return (
            <span key={key} className={actionClass}>
              {token.slice(1, -1)}
            </span>
          );
        }
        if (
          (token.startsWith('“') && token.endsWith('”')) ||
          (token.startsWith('"') && token.endsWith('"'))
        ) {
          return (
            <span key={key} className={speechClass}>
              {token}
            </span>
          );
        }
        return <span key={key}>{token}</span>;
      });
    };

    return (
      <div className="space-y-2 text-[15px] leading-[1.75] break-words">
        {segments.map((seg, segIdx) => {
          if (seg.kind === 'html') {
            return (
              <InlineErrorBoundary key={`html-${segIdx}`} fallbackText="状态卡片渲染异常，已安全隔离。">
                <SandboxFrame html={seg.value} />
              </InlineErrorBoundary>
            );
          }
          const paragraphs = seg.value.split(/\n/);
          return (
            <React.Fragment key={`text-${segIdx}`}>
              {paragraphs.map((line, i) =>
                line.trim() === '' ? (
                  <div key={i} className={cn('h-1')} />
                ) : (
                  <p key={i} className="whitespace-pre-wrap">
                    {renderInline(line, i)}
                  </p>
                )
              )}
            </React.Fragment>
          );
        })}
      </div>
    );
  }
);
