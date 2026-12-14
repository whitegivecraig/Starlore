import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAppActions, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import type { ExtensionPermission } from '../types/index.ts';
import { readCharacterAffection } from '../utils/affection.ts';
import { hasExtensionPermission } from '../utils/extensionRegistry.ts';
import {
  allowCardHosts,
  buildSandboxCsp,
  detectExternalRefs,
  injectSandboxCsp,
  isCardHostAllowed,
  subscribeCardConsent,
} from '../utils/sandboxPolicy.ts';
import { TURN_END_EVENT, type TurnEndDetail } from '../utils/workbenchEvents.ts';
import { useRoomStatus } from '../hooks/useRoomStatus.ts';
import type { RoomBeatEvent } from '../utils/roomProtocol.ts';
import { Button } from './ui/index.ts';

function readHostTheme(): 'light' | 'dark' {
  return typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light'
    ? 'light'
    : 'dark';
}

function themeCssTokens(theme: 'light' | 'dark') {
  const isLight = theme === 'light';
  const fallback = {
    theme,
    fg: isLight ? '#1e293b' : '#e2e8f0',
    muted: isLight ? '#64748b' : '#94a3b8',
    border: isLight ? 'rgba(15,23,42,0.12)' : 'rgba(255,255,255,0.12)',
    surface: isLight ? 'rgba(255,255,255,0.75)' : 'rgba(15,23,42,0.45)',
  };
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
    return fallback;
  }
  const cs = getComputedStyle(document.documentElement);
  const pick = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  return {
    theme,
    fg: pick('--fg', fallback.fg),
    muted: pick('--fg-muted', fallback.muted),
    border: pick('--line', fallback.border),
    surface: pick('--bg-raised', fallback.surface),
  };
}

interface SandboxFrameProps {
  html: string;
  title?: string;
  permissions?: ExtensionPermission[];
  onSendDirective?: (text: string) => void;
}

const DEFAULT_INLINE_PERMISSIONS: ExtensionPermission[] = ['vars:read', 'vars:write'];

/**
 * 沙盒化前端卡片 / 扩展面板渲染器：
 * - 仅授予 allow-scripts，不授予 allow-same-origin，隔离 localStorage / IndexedDB 与主站 DOM；
 * - 通过 ResizeObserver + postMessage 自适应高度；
 * - 按权限白名单提供 window.Starlore 桥接（变量读写、只读会话摘要、
 *   只读世界状态与登场角色、回合结束订阅、受控旁白指令）；
 * - 同步主站亮/暗主题底色与字体，避免刺眼白底或样式割裂。
 */
export const SandboxFrame: React.FC<SandboxFrameProps> = React.memo(
  ({ html, title = '角色状态卡片', permissions = DEFAULT_INLINE_PERMISSIONS, onSendDirective }) => {
    const frameId = useId();
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const [height, setHeight] = useState(120);
    // 用户点过「允许加载」后靠这个计数触发重渲染，重新计算域名授权
    const [, bumpConsent] = useState(0);
    const external = useMemo(() => detectExternalRefs(html), [html]);
    const allowExternal =
      external.hosts.length > 0 && external.hosts.every((host) => isCardHostAllowed(host));

    useEffect(() => subscribeCardConsent(() => bumpConsent((v) => v + 1)), []);
    // 只订阅卡片真正要用的切片：存档（变量/世界状态/消息数）+ 实体 + 稳定 actions，
    // 配置类更新与无关 action 变化不会触发这个 React.memo 卡片重渲染。
    const { activeSession } = useAppSessions();
    const { activeCharacter, activePersona, activeSessionCast } = useAppEntities();
    const { updateSessionVariables } = useAppActions();

    const canReadVars = hasExtensionPermission(permissions, 'vars:read');
    const canWriteVars = hasExtensionPermission(permissions, 'vars:write');
    const canReadSession = hasExtensionPermission(permissions, 'session:read');
    const canSendDirective = hasExtensionPermission(permissions, 'directive:send');
    // 房间状态只暴露公开信息（在房 / 身份 / 在线人数 / 当前节拍），不含任何私密剧情
    const canReadRoom = hasExtensionPermission(permissions, 'room:read');
    const roomStatus = useRoomStatus();

    const variablesRef = useRef(activeSession?.variables ?? {});
    /** 只读世界状态：卡片脚本拿到的是快照，改不动主站存档 */
    const worldStateRef = useRef(activeSession?.worldState ?? null);
    /** 只读登场角色：只暴露展示所需字段，不把完整角色卡（含私密设定）塞给卡片 */
    const castRef = useRef(
      (activeSessionCast ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        tagline: c.tagline,
      }))
    );
    const mainAffection = readCharacterAffection(
      activeSession?.variables ?? {},
      activeCharacter.name,
      activeCharacter
    );
    const sessionInfoRef = useRef({
      sessionId: activeSession.id,
      title: activeSession.title,
      characterName: activeCharacter.name,
      personaName: activePersona.name,
      messageCount: activeSession.messages.length,
      affection: mainAffection.score,
      mood: mainAffection.mood,
      theme: readHostTheme(),
    });

    useEffect(() => {
      sessionInfoRef.current = {
        sessionId: activeSession.id,
        title: activeSession.title,
        characterName: activeCharacter.name,
        personaName: activePersona.name,
        messageCount: activeSession.messages.length,
        affection: mainAffection.score,
        mood: mainAffection.mood,
        theme: readHostTheme(),
      };
    }, [
      activeSession.id,
      activeSession.title,
      activeSession.messages.length,
      activeCharacter.name,
      activePersona.name,
      mainAffection.score,
      mainAffection.mood,
    ]);

    useEffect(() => {
      if (typeof document === 'undefined') return;
      const syncTheme = () => {
        const tokens = themeCssTokens(readHostTheme());
        sessionInfoRef.current = { ...sessionInfoRef.current, theme: tokens.theme };
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'starlore-theme-sync', id: frameId, ...tokens },
          '*'
        );
      };
      const obs = new MutationObserver(syncTheme);
      obs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'data-ui-skin'],
      });
      window.addEventListener('starlore-ui-skin-change', syncTheme);
      return () => {
        obs.disconnect();
        window.removeEventListener('starlore-ui-skin-change', syncTheme);
      };
    }, [frameId]);

    useEffect(() => {
      variablesRef.current = activeSession?.variables ?? {};
      const win = iframeRef.current?.contentWindow;
      if (win && canReadVars) {
        win.postMessage(
          { type: 'starlore-vars-sync', id: frameId, variables: variablesRef.current },
          '*'
        );
      }
    }, [activeSession?.variables, frameId, canReadVars]);

    // 世界状态与登场角色只读同步：变化时主动推给卡片，卡片也可随时请求
    useEffect(() => {
      worldStateRef.current = activeSession?.worldState ?? null;
      const win = iframeRef.current?.contentWindow;
      if (win && canReadSession) {
        win.postMessage(
          { type: 'starlore-world-sync', id: frameId, worldState: worldStateRef.current },
          '*'
        );
      }
    }, [activeSession?.worldState, frameId, canReadSession]);

    // 公开房间状态只读同步（room:read）：在房 / 身份 / 在线人数 / 当前节拍
    const roomInfoRef = useRef<{
      active: boolean;
      phase: string | null;
      onlineCount: number;
      beat: RoomBeatEvent['beat'] | null;
    }>({ active: false, phase: null, onlineCount: 0, beat: null });
    useEffect(() => {
      roomInfoRef.current = {
        active: roomStatus.active,
        phase: roomStatus.phase,
        onlineCount: roomStatus.onlineCount,
        beat: roomStatus.beat,
      };
      const win = iframeRef.current?.contentWindow;
      if (win && canReadRoom) {
        win.postMessage(
          { type: 'starlore-room-sync', id: frameId, room: roomInfoRef.current },
          '*'
        );
      }
    }, [
      roomStatus.active,
      roomStatus.phase,
      roomStatus.onlineCount,
      roomStatus.beat,
      frameId,
      canReadRoom,
    ]);

    useEffect(() => {
      castRef.current = (activeSessionCast ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        tagline: c.tagline,
      }));
      const win = iframeRef.current?.contentWindow;
      if (win && canReadSession) {
        win.postMessage({ type: 'starlore-cast-sync', id: frameId, cast: castRef.current }, '*');
      }
    }, [activeSessionCast, frameId, canReadSession]);

    // 一轮回复完成 → 转发给卡片，供 window.Starlore.onTurnEnd 订阅
    useEffect(() => {
      if (!canReadSession) return;
      const onTurnEnd = (event: Event) => {
        const detail = (event as CustomEvent<TurnEndDetail>).detail;
        if (!detail || detail.sessionId !== activeSession.id) return;
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: 'starlore-turn-end',
            id: frameId,
            turn: {
              messageId: detail.messageId,
              speakerName: detail.speakerName,
              content: detail.content,
            },
          },
          '*'
        );
      };
      window.addEventListener(TURN_END_EVENT, onTurnEnd);
      return () => window.removeEventListener(TURN_END_EVENT, onTurnEnd);
    }, [canReadSession, activeSession.id, frameId]);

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
          text?: unknown;
          room?: unknown;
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

        if (data.type === 'starlore-vars-request' && canReadVars) {
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'starlore-vars-sync', id: frameId, variables: variablesRef.current },
            '*'
          );
          return;
        }

        if (data.type === 'starlore-session-request' && canReadSession) {
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'starlore-session-sync', id: frameId, info: sessionInfoRef.current },
            '*'
          );
          return;
        }

        if (data.type === 'starlore-world-request' && canReadSession) {
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'starlore-world-sync', id: frameId, worldState: worldStateRef.current },
            '*'
          );
          return;
        }

        if (data.type === 'starlore-cast-request' && canReadSession) {
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'starlore-cast-sync', id: frameId, cast: castRef.current },
            '*'
          );
          return;
        }

        if (data.type === 'starlore-room-request' && canReadRoom) {
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'starlore-room-sync', id: frameId, room: roomInfoRef.current },
            '*'
          );
          return;
        }

        if (
          data.type === 'starlore-var-set' &&
          canWriteVars &&
          typeof data.key === 'string' &&
          (typeof data.value === 'string' || typeof data.value === 'number')
        ) {
          updateSessionVariables(activeSession.id, { [data.key]: data.value });
          return;
        }

        if (
          data.type === 'starlore-vars-patch' &&
          canWriteVars &&
          data.patch &&
          typeof data.patch === 'object' &&
          !Array.isArray(data.patch)
        ) {
          const cleanPatch: Record<string, string | number> = {};
          for (const [k, v] of Object.entries(data.patch as Record<string, unknown>)) {
            if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) {
              cleanPatch[k] = v;
            }
          }
          if (Object.keys(cleanPatch).length > 0) {
            updateSessionVariables(activeSession.id, cleanPatch);
          }
          return;
        }

        if (
          data.type === 'starlore-directive-send' &&
          canSendDirective &&
          typeof data.text === 'string' &&
          data.text.trim()
        ) {
          onSendDirective?.(data.text.trim());
        }
      };
      window.addEventListener('message', onMessage);
      return () => window.removeEventListener('message', onMessage);
    }, [
      frameId,
      activeSession.id,
      updateSessionVariables,
      canReadVars,
      canWriteVars,
      canReadSession,
      canSendDirective,
      canReadRoom,
      onSendDirective,
    ]);

    const srcDoc = useMemo(() => {
      const initialTokens = themeCssTokens(readHostTheme());
      const isLight = initialTokens.theme === 'light';
      const { fg, muted, border, surface } = initialTokens;

      const bridgeScript = `<script>
(function() {
  var id = ${JSON.stringify(frameId)};
  var perms = ${JSON.stringify({
    varsRead: canReadVars,
    varsWrite: canWriteVars,
    sessionRead: canReadSession,
    directiveSend: canSendDirective,
    roomRead: canReadRoom,
  })};
  var cachedVars = {};
  var cachedWorldState = null;
  var cachedCast = [];
  var cachedTheme = ${JSON.stringify(initialTokens.theme)};
  var cachedRoom = { active: false, phase: null, onlineCount: 0, beat: null };
  var listeners = [];
  var sessionListeners = [];
  var sessionResolvers = [];
  var turnEndListeners = [];
  var themeListeners = [];
  var roomListeners = [];
  function warnPerm(perm, action) {
    try { console.warn('[Starlore Sandbox] 缺少权限 "' + perm + '"，已拦截 ' + action); } catch(e) {}
  }
  function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch(e) { return value; }
  }
  var api = {
    permissions: Object.assign({}, perms),
    getTheme: function() { return cachedTheme; },
    onThemeChange: function(fn) {
      if (typeof fn === 'function') themeListeners.push(fn);
    },
    getVars: function() {
      if (!perms.varsRead) { warnPerm('vars:read', 'getVars'); return {}; }
      return Object.assign({}, cachedVars);
    },
    getVariables: function() { return api.getVars(); },
    setVar: function(key, value) {
      if (!perms.varsWrite) { warnPerm('vars:write', 'setVar'); return false; }
      if (typeof key !== 'string') return false;
      if (typeof value !== 'string' && typeof value !== 'number') return false;
      cachedVars[key] = value;
      window.parent.postMessage({ type: 'starlore-var-set', id: id, key: key, value: value }, '*');
      return true;
    },
    setVariable: function(key, value) { return api.setVar(key, value); },
    updateVars: function(patch) {
      if (!perms.varsWrite) { warnPerm('vars:write', 'updateVars'); return false; }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
      Object.assign(cachedVars, patch);
      window.parent.postMessage({ type: 'starlore-vars-patch', id: id, patch: patch }, '*');
      return true;
    },
    onVarsChange: function(fn) {
      if (typeof fn === 'function') listeners.push(fn);
    },
    getSessionInfo: function(fn) {
      if (!perms.sessionRead) {
        warnPerm('session:read', 'getSessionInfo');
        return Promise.resolve(null);
      }
      if (typeof fn === 'function') sessionListeners.push(fn);
      return new Promise(function(resolve) {
        sessionResolvers.push(resolve);
        window.parent.postMessage({ type: 'starlore-session-request', id: id }, '*');
      });
    },
    /** 只读世界状态快照：时间 / 天气 / 地点 / 在场角色 / 物品 / 标记 */
    getWorldState: function() {
      if (!perms.sessionRead) { warnPerm('session:read', 'getWorldState'); return null; }
      return cloneJson(cachedWorldState);
    },
    /** 只读登场角色列表（id / 名字 / 一句话设定），不含完整角色卡 */
    getCast: function() {
      if (!perms.sessionRead) { warnPerm('session:read', 'getCast'); return []; }
      return cloneJson(cachedCast);
    },
    /** 只读公开房间状态：在房 / 身份 / 在线人数 / 当前节拍；无私密剧情 */
    getRoomInfo: function() {
      if (!perms.roomRead) { warnPerm('room:read', 'getRoomInfo'); return null; }
      return cloneJson(cachedRoom);
    },
    /** 订阅公开房间状态变化（节拍切换、成员上下线） */
    onRoomChange: function(fn) {
      if (!perms.roomRead) { warnPerm('room:read', 'onRoomChange'); return; }
      if (typeof fn === 'function') roomListeners.push(fn);
    },
    /** 订阅「一轮回复完成」；回调参数为 { messageId, speakerName, content } */
    onTurnEnd: function(fn) {
      if (!perms.sessionRead) { warnPerm('session:read', 'onTurnEnd'); return; }
      if (typeof fn === 'function') turnEndListeners.push(fn);
    },
    sendDirective: function(text) {
      if (!perms.directiveSend) { warnPerm('directive:send', 'sendDirective'); return false; }
      if (typeof text !== 'string' || !text.trim()) return false;
      window.parent.postMessage({ type: 'starlore-directive-send', id: id, text: text.trim() }, '*');
      return true;
    },
    triggerSlash: function(cmd) { return api.sendDirective(cmd); }
  };
  window.Starlore = api;
  if (typeof window.getVariables !== 'function') window.getVariables = api.getVariables;
  if (typeof window.triggerSlash !== 'function') window.triggerSlash = api.triggerSlash;
  window.addEventListener('message', function(ev) {
    if (!ev.data || ev.data.id !== id) return;
    if (ev.data.type === 'starlore-vars-sync') {
      cachedVars = ev.data.variables || {};
      listeners.forEach(function(fn) { try { fn(Object.assign({}, cachedVars)); } catch(e) {} });
    } else if (ev.data.type === 'starlore-session-sync') {
      var info = ev.data.info || {};
      sessionListeners.forEach(function(fn) { try { fn(Object.assign({}, info)); } catch(e) {} });
      while (sessionResolvers.length) {
        var r = sessionResolvers.shift();
        try { r(Object.assign({}, info)); } catch(e) {}
      }
    } else if (ev.data.type === 'starlore-world-sync') {
      cachedWorldState = ev.data.worldState || null;
    } else if (ev.data.type === 'starlore-cast-sync') {
      cachedCast = ev.data.cast || [];
    } else if (ev.data.type === 'starlore-room-sync') {
      cachedRoom = ev.data.room || cachedRoom;
      roomListeners.forEach(function(fn) { try { fn(cloneJson(cachedRoom)); } catch(e) {} });
    } else if (ev.data.type === 'starlore-turn-end') {
      var turn = ev.data.turn || {};
      turnEndListeners.forEach(function(fn) { try { fn(cloneJson(turn)); } catch(e) {} });
    } else if (ev.data.type === 'starlore-theme-sync') {
      cachedTheme = ev.data.theme || 'dark';
      var root = document.documentElement;
      if (root && root.style) {
        root.style.colorScheme = cachedTheme;
        if (ev.data.fg) root.style.setProperty('--fg', ev.data.fg);
        if (ev.data.muted) root.style.setProperty('--fg-muted', ev.data.muted);
        if (ev.data.border) root.style.setProperty('--border', ev.data.border);
        if (ev.data.surface) root.style.setProperty('--surface', ev.data.surface);
      }
      themeListeners.forEach(function(fn) { try { fn(cachedTheme); } catch(e) {} });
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
    window.parent.postMessage({ type: 'starlore-world-request', id: id }, '*');
    window.parent.postMessage({ type: 'starlore-cast-request', id: id }, '*');
    window.parent.postMessage({ type: 'starlore-room-request', id: id }, '*');
  });
  setTimeout(postHeight, 50);
  setTimeout(postHeight, 250);
})();
</script>`;

      const csp = buildSandboxCsp(allowExternal);

      if (/<html[\s>]/i.test(html)) {
        const withCsp = injectSandboxCsp(html, csp);
        if (/<\/body>/i.test(withCsp)) {
          return withCsp.replace(/<\/body>/i, `${bridgeScript}</body>`);
        }
        return `${withCsp}${bridgeScript}`;
      }

      return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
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
    }, [html, frameId, canReadVars, canWriteVars, canReadSession, canSendDirective, canReadRoom, allowExternal]);

    return (
      <div className="my-1.5 space-y-1">
        {external.count > 0 && !allowExternal && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-surface/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-fg-muted">
            <span>
              这张卡片引用了 {external.count} 处外部资源
              {external.hosts.length > 0 && `（${external.hosts.slice(0, 3).join('、')}${
                external.hosts.length > 3 ? ' 等' : ''
              }）`}
              ，已默认拦截，避免向第三方暴露你的 IP 与访问时间。
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => allowCardHosts(external.hosts)}
              className="shrink-0"
            >
              允许加载
            </Button>
          </div>
        )}
        <iframe
          ref={iframeRef}
          title={title}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          style={{ height: `${height}px` }}
          className="w-full rounded-xl border border-line/70 bg-transparent"
        />
      </div>
    );
  }
);
