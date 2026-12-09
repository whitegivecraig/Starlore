export type ContentSegment =
  | { kind: 'text'; value: string }
  | { kind: 'html'; value: string }
  | { kind: 'html-pending' }
  | { kind: 'code'; lang: string; value: string };

/**
 * 识别文本中的前端状态栏 / HTML 卡片块与普通代码块：
 * 1. ```html ... ``` 代码块（内部含 HTML 标签）
 * 2. 顶层成对的 <html> / <style> / <details> / <div> / <section> / <table>
 * 3. 其他 ```lang ... ``` 代码块
 */
const BLOCK_RE =
  /(```([a-zA-Z0-9_-]*)\s*\n[\s\S]*?\n```|<html[\s>][\s\S]*?<\/html>|<style[\s>][\s\S]*?<\/style>(?:\s*<(?:div|section|table|details)[\s>][\s\S]*?<\/(?:div|section|table|details)>)?|<(div|section|table|details)(?:\s[^>]*)?>[\s\S]*?<\/\3>)/gi;

/** 检测流式末尾是否正在输出尚未闭合的 HTML 卡片，避免半截源码闪烁 */
const PENDING_HTML_TAIL_RE =
  /(```html\s*\n[\s\S]*$|<(?:html|style|div|section|table|details)(?:\s[^>]*)?>[\s\S]*$)/i;

export function splitContentSegments(raw: string, streaming = false): ContentSegment[] {
  if (!raw) return [{ kind: 'text', value: raw }];

  const segments: ContentSegment[] = [];
  let lastIndex = 0;
  BLOCK_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = BLOCK_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const textPart = raw.slice(lastIndex, match.index);
      if (textPart.trim()) {
        segments.push({ kind: 'text', value: textPart });
      }
    }

    const full = match[0];
    if (full.startsWith('```')) {
      const lang = (match[2] ?? '').toLowerCase();
      const inner = full.replace(/^```[a-zA-Z0-9_-]*\s*\n?/, '').replace(/\n?```$/, '');
      if (lang === 'html' && /<[a-zA-Z][^>]*>/.test(inner)) {
        segments.push({ kind: 'html', value: inner });
      } else {
        segments.push({ kind: 'code', lang, value: inner });
      }
    } else {
      segments.push({ kind: 'html', value: full });
    }
    lastIndex = match.index + full.length;
  }

  if (lastIndex < raw.length) {
    const tail = raw.slice(lastIndex);
    if (streaming) {
      const pendingMatch = PENDING_HTML_TAIL_RE.exec(tail);
      if (pendingMatch && pendingMatch.index !== undefined) {
        const before = tail.slice(0, pendingMatch.index);
        if (before.trim()) {
          segments.push({ kind: 'text', value: before });
        }
        segments.push({ kind: 'html-pending' });
        return segments;
      }
    }
    if (tail.trim() || segments.length === 0) {
      segments.push({ kind: 'text', value: tail });
    }
  }

  return segments.length > 0 ? segments : [{ kind: 'text', value: raw }];
}

export type InlineToken =
  | { kind: 'code'; value: string }
  | { kind: 'bold-italic'; value: string }
  | { kind: 'bold'; value: string }
  | { kind: 'action'; value: string }
  | { kind: 'speech'; value: string }
  | { kind: 'text'; value: string };

const INLINE_RE =
  /(`[^`\n]+`|\*\*\*[^*\n]+\*\*\*|\*\*[^*\n]+\*\*|\*[^*\n]+\*|“[^”\n]+”|"[^"\n]+")/g;

export function tokenizeInline(line: string): InlineToken[] {
  if (!line) return [];
  const tokens: InlineToken[] = [];
  let last = 0;
  INLINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_RE.exec(line)) !== null) {
    if (m.index > last) {
      tokens.push({ kind: 'text', value: line.slice(last, m.index) });
    }
    const tok = m[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      tokens.push({ kind: 'code', value: tok.slice(1, -1) });
    } else if (tok.startsWith('***') && tok.endsWith('***')) {
      tokens.push({ kind: 'bold-italic', value: tok.slice(3, -3) });
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      tokens.push({ kind: 'bold', value: tok.slice(2, -2) });
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      tokens.push({ kind: 'action', value: tok.slice(1, -1) });
    } else {
      tokens.push({ kind: 'speech', value: tok });
    }
    last = m.index + tok.length;
  }
  if (last < line.length) {
    tokens.push({ kind: 'text', value: line.slice(last) });
  }
  return tokens;
}
