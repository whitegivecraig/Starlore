import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAppActions, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import type { ExtensionPermission } from '../types/index.ts';
import { readCharacterAffection } from '../utils/affection.ts';
import { hasExtensionPermission } from '../utils/extensionRegistry.ts';
import {
  buildBridgeScript,
  buildSandboxDocument,
  describeBridgeError,
  interpretFrameMessage,
  type BridgeErrorReport,
  type BridgeTheme,
  type FrameRequest,
} from '../utils/sandboxBridge.ts';
import {
  allowCardHosts,
  buildSandboxCsp,
  detectExternalRefs,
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

function themeCssTokens(theme: 'light' | 'dark'): BridgeTheme {
  const isLight = theme === 'light';
  const fallback: BridgeTheme = {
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
const MAX_STORED_ERRORS = 12;

/**
 * 沙盒化前端卡片 / 扩展面板渲染器：
 * - 仅授予 allow-scripts，不授予 allow-same-origin，隔离 localStorage / IndexedDB 与主站 DOM；
 * - 通过 ResizeObserver + postMessage 自适应高度；
 * - 协议逻辑、API 规范、变量清洗与错误通道统一收敛在 utils/sandboxBridge.ts；
 * - 同步主站亮/暗主题底色与字体，有脚本异常时在外框显示可折叠的报错徽标。
 */
export const SandboxFrame: React.FC<SandboxFrameProps> = React.memo(
  ({ html, title = '角色状态卡片', permissions = DEFAULT_INLINE_PERMISSIONS, onSendDirective }) => {
    const frameId = useId();
    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const [height, setHeight] = useState(120);
    const [errorState, setErrorState] = useState<{
      docKey: string;
      list: BridgeErrorReport[];
      open: boolean;
    }>({ docKey: '', list: [], open: false });
    // 用户点过「允许加载」后靠这个计数触发重渲染，重新计算域名授权
    const [, bumpConsent] = useState(0);
    const external = useMemo(() => detectExternalRefs(html), [html]);
    const allowExternal =
      external.hosts.length > 0 && external.hosts.every((host) => isCardHostAllowed(host));

    useEffect(() => subscribeCardConsent(() => bumpConsent((v) => v + 1)), []);

    const { activeSession } = useAppSessions();
    const { activeCharacter, activePersona, activeSessionCast } = useAppEntities();
    const { updateSessionVariables } = useAppActions();

    const perms = useMemo(
      () => ({
        varsRead: hasExtensionPermission(permissions, 'vars:read'),
        varsWrite: hasExtensionPermission(permissions, 'vars:write'),
        sessionRead: hasExtensionPermission(permissions, 'session:read'),
        directiveSend: hasExtensionPermission(permissions, 'directive:send'),
        roomRead: hasExtensionPermission(permissions, 'room:read'),
      }),
      [permissions]
    );
    const roomStatus = useRoomStatus();

    const variablesRef = useRef(activeSession?.variables ?? {});
    const worldStateRef = useRef(activeSession?.worldState ?? null);
    const castRef = useRef(
      (activeSessionCast ?? []).map((c) => ({ id: c.id, name: c.name, tagline: c.tagline }))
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
    const roomInfoRef = useRef<{
      active: boolean;
      phase: string | null;
      onlineCount: number;
      beat: RoomBeatEvent['beat'] | null;
    }>({ active: false, phase: null, onlineCount: 0, beat: null });

    const docKey = `${allowExternal ? '1' : '0'}:${html}`;
    const frameErrors = errorState.docKey === docKey ? errorState.list : [];
    const showErrors = errorState.docKey === docKey && errorState.open;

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
      if (perms.varsRead) {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'starlore-vars-sync', id: frameId, variables: variablesRef.current },
          '*'
        );
      }
    }, [activeSession?.variables, frameId, perms.varsRead]);

    useEffect(() => {
      worldStateRef.current = activeSession?.worldState ?? null;
      if (perms.sessionRead) {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'starlore-world-sync', id: frameId, worldState: worldStateRef.current },
          '*'
        );
      }
    }, [activeSession?.worldState, frameId, perms.sessionRead]);

    useEffect(() => {
      roomInfoRef.current = {
        active: roomStatus.active,
        phase: roomStatus.phase,
        onlineCount: roomStatus.onlineCount,
        beat: roomStatus.beat,
      };
      if (perms.roomRead) {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'starlore-room-sync', id: frameId, room: roomInfoRef.current },
          '*'
        );
      }
    }, [roomStatus.active, roomStatus.phase, roomStatus.onlineCount, roomStatus.beat, frameId, perms.roomRead]);

    useEffect(() => {
      castRef.current = (activeSessionCast ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        tagline: c.tagline,
      }));
      if (perms.sessionRead) {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'starlore-cast-sync', id: frameId, cast: castRef.current },
          '*'
        );
      }
    }, [activeSessionCast, frameId, perms.sessionRead]);

    useEffect(() => {
      if (!perms.sessionRead) return;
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
    }, [perms.sessionRead, activeSession.id, frameId]);

    useEffect(() => {
      const replyFor = (what: FrameRequest) => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        const msg =
          what === 'vars'
            ? { type: 'starlore-vars-sync', variables: variablesRef.current }
            : what === 'session'
              ? { type: 'starlore-session-sync', info: sessionInfoRef.current }
              : what === 'world'
                ? { type: 'starlore-world-sync', worldState: worldStateRef.current }
                : what === 'cast'
                  ? { type: 'starlore-cast-sync', cast: castRef.current }
                  : { type: 'starlore-room-sync', room: roomInfoRef.current };
        win.postMessage({ ...msg, id: frameId }, '*');
      };
      const onMessage = (event: MessageEvent) => {
        if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
        const action = interpretFrameMessage(event.data, frameId, perms);
        if (!action) return;
        if (action.kind === 'height') {
          setHeight(action.height);
        } else if (action.kind === 'request') {
          replyFor(action.what);
        } else if (action.kind === 'vars-write') {
          updateSessionVariables(activeSession.id, action.patch);
        } else if (action.kind === 'directive') {
          onSendDirective?.(action.text);
        } else if (action.kind === 'error') {
          setErrorState((prev) => {
            const base = prev.docKey === docKey ? prev.list : [];
            const open = prev.docKey === docKey ? prev.open : false;
            return { docKey, list: [...base.slice(-(MAX_STORED_ERRORS - 1)), action.error], open };
          });
        }
      };
      window.addEventListener('message', onMessage);
      return () => window.removeEventListener('message', onMessage);
    }, [frameId, docKey, activeSession.id, updateSessionVariables, perms, onSendDirective]);

    const srcDoc = useMemo(() => {
      const tokens = themeCssTokens(readHostTheme());
      return buildSandboxDocument({
        html,
        csp: buildSandboxCsp(allowExternal),
        bridge: buildBridgeScript(frameId, perms, tokens.theme),
        tokens,
      });
    }, [html, frameId, perms, allowExternal]);

    return (
      <div className="my-1.5 space-y-1">
        {external.count > 0 && !allowExternal && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-surface/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-fg-muted">
            <span>
              这张卡片引用了 {external.count} 处外部资源
              {external.hosts.length > 0 &&
                `（${external.hosts.slice(0, 3).join('、')}${external.hosts.length > 3 ? ' 等' : ''}）`}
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
        {frameErrors.length > 0 && (
          <div className="rounded-lg border border-line bg-surface/70 px-2.5 py-1 text-[11px] leading-relaxed text-warn-fg">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  setErrorState((prev) =>
                    prev.docKey === docKey ? { ...prev, open: !prev.open } : prev
                  )
                }
                className="cursor-pointer text-left hover:underline"
              >
                沙盒脚本报错 {frameErrors.length} 条{showErrors ? '（收起）' : '（展开查看）'}
              </button>
              <button
                type="button"
                onClick={() => setErrorState({ docKey, list: [], open: false })}
                className="cursor-pointer text-fg-subtle hover:text-fg"
              >
                清除
              </button>
            </div>
            {showErrors && (
              <ul className="mt-1 space-y-0.5 break-all text-fg-muted">
                {frameErrors.map((err, i) => (
                  <li key={`${err.kind}-${err.line ?? 0}-${i}`}>{describeBridgeError(err)}</li>
                ))}
              </ul>
            )}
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
