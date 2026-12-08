import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore';

interface SandboxFrameProps {
  html: string;
}

/**
 * 沙盒化前端卡片渲染器（用于酒馆状态栏 / 好感度面板 / HTML+CSS+JS 卡片）：
 * - 仅授予 allow-scripts，不授予 allow-same-origin，隔离 localStorage / IndexedDB 与主站 DOM；
 * - 通过 ResizeObserver + postMessage 自适应高度；
 * - 提供受限的 window.Starlore 变量桥接（只允许读取/更新当前存档的轻量变量表）；
 * - 同步主站亮/暗主题底色与字体，避免刺眼白底或样式割裂。
 */
export const SandboxFrame: React.FC<SandboxFrameProps> = React.memo(({ html }) => {
  const frameId = useId();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(120);
  const { activeSession, updateSessionVariables } = useAppStore();
  const variablesRef = useRef(activeSession?.variables ?? {});

  useEffect(() => {
    variablesRef.current = activeSession?.variables ?? {};
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.postMessage(
        { type: 'starlore-vars-sync', id: frameId, variables: variablesRef.current },
        '*'
      );
    }
  }, [activeSession?.variables, frameId]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as {
        type?: string;
        id?: string;
        height?: number;
        key?: unknown;
        value?: unknown;
        patch?: unknown;
      } | null;
      if (!data || data.id !== frameId) return;

      if (
        data.type === 'starlore-frame-height' &&
        typeof data.height === 'number' &&
        Number.isFinite(data.height)
      ) {
        setHeight(Math.max(36, Math.min(2000, Math.ceil(data.height))));
        return;
      }

      if (data.type === 'starlore-vars-request') {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'starlore-vars-sync', id: frameId, variables: variablesRef.current },
          '*'
        );
        return;
      }

      if (
        data.type === 'starlore-var-set' &&
        typeof data.key === 'string' &&
        (typeof data.value === 'string' || typeof data.value === 'number')
      ) {
        updateSessionVariables(activeSession.id, { [data.key]: data.value });
        return;
      }

      if (data.type === 'starlore-vars-patch' && data.patch && typeof data.patch === 'object') {
        updateSessionVariables(
          activeSession.id,
          data.patch as Record<string, string | number>
        );
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameId, activeSession.id, updateSessionVariables]);

  const srcDoc = useMemo(() => {
    const isLight =
      typeof document !== 'undefined' &&
      document.documentElement.getAttribute('data-theme') === 'light';
    const fg = isLight ? '#1e293b' : '#e2e8f0';
    const muted = isLight ? '#64748b' : '#94a3b8';
    const border = isLight ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.12)';
    const surface = isLight ? 'rgba(255,255,255,0.75)' : 'rgba(15,23,42,0.45)';

    const bridgeScript = `<script>
(function() {
  var id = ${JSON.stringify(frameId)};
  var cachedVars = {};
  var listeners = [];
  window.Starlore = {
    getVars: function() { return Object.assign({}, cachedVars); },
    setVar: function(key, value) {
      if (typeof key !== 'string') return;
      if (typeof value !== 'string' && typeof value !== 'number') return;
      cachedVars[key] = value;
      window.parent.postMessage({ type: 'starlore-var-set', id: id, key: key, value: value }, '*');
    },
    updateVars: function(patch) {
      if (!patch || typeof patch !== 'object') return;
      Object.assign(cachedVars, patch);
      window.parent.postMessage({ type: 'starlore-vars-patch', id: id, patch: patch }, '*');
    },
    onVarsChange: function(fn) {
      if (typeof fn === 'function') listeners.push(fn);
    }
  };
  window.addEventListener('message', function(ev) {
    if (ev.data && ev.data.type === 'starlore-vars-sync' && ev.data.id === id) {
      cachedVars = ev.data.variables || {};
      listeners.forEach(function(fn) { try { fn(Object.assign({}, cachedVars)); } catch(e) {} });
    }
  });
  function postHeight() {
    var h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0
    );
    window.parent.postMessage({ type: 'starlore-frame-height', id: id, height: h }, '*');
  }
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(postHeight).observe(document.documentElement);
  }
  window.addEventListener('load', function() {
    postHeight();
    window.parent.postMessage({ type: 'starlore-vars-request', id: id }, '*');
  });
  setTimeout(postHeight, 50);
  setTimeout(postHeight, 250);
})();
</script>`;

    if (/<html[\s>]/i.test(html)) {
      if (/<\/body>/i.test(html)) {
        return html.replace(/<\/body>/i, `${bridgeScript}</body>`);
      }
      return `${html}${bridgeScript}`;
    }

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root {
    color-scheme: ${isLight ? 'light' : 'dark'};
    --fg: ${fg};
    --fg-muted: ${muted};
    --border: ${border};
    --surface: ${surface};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--fg);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13.5px;
    line-height: 1.55;
    overflow-x: auto;
  }
</style>
</head>
<body>${html}${bridgeScript}</body>
</html>`;
  }, [html, frameId]);

  return (
    <iframe
      ref={iframeRef}
      title="角色状态卡片"
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      style={{ height: `${height}px` }}
      className="my-1.5 w-full rounded-xl border border-line/70 bg-transparent"
    />
  );
});
