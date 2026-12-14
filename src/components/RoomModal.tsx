/**
 * 联机同房跑团 · 房间面板（外层协调）
 *
 * 一个面板两种身份：DM 创建房间拿邀请码 RM-<roomId>.<key> 发给朋友；
 * 玩家粘贴邀请码加入，看成员列表与「房间动态」流，发言走指令上行。
 * 面板收起（点 X / 面板外）只隐藏 UI，房间在后台保持在线；只有底部按钮才结束会话。
 *
 * 本文件只负责弹窗外壳与跨面板状态 / 动作；设置页与房主 / 玩家两条面板见 ./room/。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { LogOut, Users } from 'lucide-react';
import { useAppActions, useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import type { Character, ChatSession } from '../types/index.ts';
import { copyText } from '../utils/clipboard.ts';
import {
  buildRoomCrossAppToken,
  buildRoomShareUrl,
  extractRoomInviteFromUrl,
  isTauriOrigin,
} from '../utils/syncUrl.ts';
import type { RoomRuleset } from '../utils/roomProtocol.ts';
import { useRoomChannel } from '../hooks/useRoomChannel.ts';
import { Alert, Button, Modal } from './ui/index.ts';
import { SceneStrip } from './room/RoomShared.tsx';
import { RoomSetupScreen } from './room/RoomSetupScreen.tsx';
import { RoomHostPanel } from './room/RoomHostPanel.tsx';
import { RoomGuestPanel } from './room/RoomGuestPanel.tsx';
import {
  useRoomDerivations,
  useRoomScene,
  useSelectedSession,
} from './room/useRoomDerived.ts';
import { useRoomRelaySettings } from './room/useRoomRelaySettings.ts';

/**
 * 默认开放认领的角色：优先用存档的 castIds；存档没配 castIds 时退回全部角色，
 * 与下方「开放认领角色」展示池保持一致（避免展示了却一个都没勾选）。
 */
function defaultSelectableRoleIds(session: ChatSession, all: Character[]): string[] {
  const known = new Set(all.map((c) => c.id));
  const castIds = session.castIds ?? [];
  const pool = castIds.length > 0 ? castIds : all.map((c) => c.id);
  return pool.filter((id) => known.has(id));
}

interface RoomModalProps {
  open: boolean;
  onClose: () => void;
  initialInvite?: { code: string; relayUrl?: string } | null;
  onConsumeInitialInvite?: () => void;
}

export const RoomModal: React.FC<RoomModalProps> = ({
  open,
  onClose,
  initialInvite,
  onConsumeInitialInvite,
}) => {
  const config = useAppConfig();
  const entities = useAppEntities();
  const sessionsSlice = useAppSessions();
  const storeActions = useAppActions();
  const characters = entities.characters;
  const activeSession = sessionsSlice.activeSession;
  const sessions = sessionsSlice.sessions;
  const switchSession = storeActions.switchSession;
  const apiConfig = config.apiConfig;
  const updateApiConfig = storeActions.updateApiConfig;
  const { state, relayUrl, usingDefaultRelay, actions } = useRoomChannel();
  const [nickname, setNickname] = useState('');
  const [joinCode, setJoinCode] = useState(() => initialInvite?.code ?? '');
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [inviteAutoNotice, setInviteAutoNotice] = useState<string | null>(() => {
    if (!initialInvite) return null;
    return initialInvite.relayUrl
      ? `已从邀请链接自动填入房间码与中转地址（${initialInvite.relayUrl}），填写昵称即可加入。`
      : '已从邀请链接自动填入房间码，填写昵称即可加入。';
  });
  const relay = useRoomRelaySettings(
    initialInvite?.relayUrl,
    apiConfig.syncRelayUrl,
    updateApiConfig
  );
  const [wide, setWide] = useState(false);

  /** 建房要素：剧本 / 规则模式 / 世界观简介 / 开放认领角色 */
  const [selectedSessionId, setSelectedSessionId] = useState(activeSession.id);
  const [ruleset, setRuleset] = useState<RoomRuleset>('free');
  const [worldTitle, setWorldTitle] = useState(activeSession.title || '');
  const [worldSummary, setWorldSummary] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>(() =>
    defaultSelectableRoleIds(activeSession, characters)
  );

  const inRoom = state.phase !== 'setup';

  useEffect(() => {
    if (!initialInvite) return;
    if (!inRoom && initialInvite.relayUrl) {
      updateApiConfig({ syncRelayUrl: initialInvite.relayUrl });
    }
    onConsumeInitialInvite?.();
  }, [initialInvite, inRoom, onConsumeInitialInvite, updateApiConfig]);

  /** 角色名优先用 host 下发的公开列表，旧存档没这个角色时再退回本地 */
  const characterName = (id?: string) => {
    if (!id) return undefined;
    return (
      state.characters.find((c) => c.id === id)?.name ?? characters.find((c) => c.id === id)?.name
    );
  };

  /** guest 的角色以 host 成员表下发的绑定为准（房主可改派）；未绑定时为 undefined */
  const myCharacterId = useMemo(() => {
    if (state.phase !== 'guest') return undefined;
    return state.members.find((m) => m.peerId === state.myPeerId)?.characterId || undefined;
  }, [state.phase, state.members, state.myPeerId]);

  const { visibleEvents, latestTurnAt, currentBeat, actionProgress } = useRoomDerivations(
    state,
    characters,
    myCharacterId
  );

  /** 房间阶段：新快照缺字段时按 lobby 处理（老房主兼容性） */
  const roomPhase = state.snapshot?.roomPhase ?? 'lobby';
  const worldIntro = state.snapshot?.worldIntro;
  const playableRoles = state.snapshot?.playableRoles ?? [];
  const memberNameOf = (peerId?: string) =>
    peerId ? (state.members.find((m) => m.peerId === peerId)?.name ?? '未知成员') : undefined;

  const { sceneWorld, presentNames, showSceneBar } = useRoomScene(
    state,
    activeSession,
    characters,
    currentBeat
  );
  const sceneStrip = (
    <SceneStrip
      timeLabel={sceneWorld?.timeLabel}
      location={sceneWorld?.location}
      weather={sceneWorld?.weather}
      presentNames={presentNames}
      beat={currentBeat}
    />
  );

  const { selectedSession, castCharacters } = useSelectedSession(
    sessions,
    selectedSessionId,
    activeSession,
    characters
  );

  /** 切换剧本时自动填充世界观标题 / 简介与默认开放认领角色（仍可编辑） */
  const handleSelectSession = (id: string) => {
    setSelectedSessionId(id);
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    setWorldTitle(s.title || '');
    const premise = s.plot?.premise?.trim() ?? '';
    const rules = s.plot?.rules?.trim() ?? '';
    setWorldSummary([premise, rules].filter(Boolean).join('\n'));
    setSelectedRoleIds(defaultSelectableRoleIds(s, characters));
  };

  const toggleSelectedRole = (id: string) => {
    setSelectedRoleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  /** 收起面板：只隐藏 UI，房间（host 广播 / guest 轮询）在后台继续保持在线 */
  const handleDismiss = () => {
    onClose();
  };

  /** 显式结束会话：host 关房 / guest 离房；结束后回到未加入状态 */
  const handleLeave = async () => {
    await actions.leaveRoom();
  };

  const handleCopy = async () => {
    if (!state.invitationCode) return;
    if (await copyText(state.invitationCode)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const isNativeApp =
    typeof window !== 'undefined' && isTauriOrigin(window.location.origin);

  const handleCopyLink = async () => {
    if (!state.invitationCode || typeof window === 'undefined') return;
    const usableRelay =
      relayUrl && /^https?:\/\//i.test(relayUrl) && !isTauriOrigin(relayUrl)
        ? relayUrl
        : undefined;
    const shareText = isNativeApp
      ? buildRoomCrossAppToken(state.invitationCode, usableRelay)
      : buildRoomShareUrl(
          window.location.origin,
          window.location.pathname,
          state.invitationCode,
          usableRelay
        );
    if (await copyText(shareText)) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1500);
    }
  };

  const handleJoinRoom = async () => {
    const extracted = extractRoomInviteFromUrl(joinCode);
    const code = extracted ? extracted.code : joinCode;
    const relayOverride = extracted?.relayUrl;
    if (relayOverride) {
      updateApiConfig({ syncRelayUrl: relayOverride });
      relay.changeDraft(relayOverride);
    }
    setInviteAutoNotice(null);
    await actions.joinRoom(code, nickname, undefined, relayOverride);
  };

  /**
   * 创建房间：先把主界面切到所选剧本（房间的世界状态 / 角色表跟随它），
   * 再把世界观简介与开放认领角色随快照下发，阶段置为 lobby。
   */
  const handleCreateRoom = async () => {
    if (selectedSessionId !== activeSession.id) switchSession(selectedSessionId);
    await actions.startHost(nickname, {
      sessionId: selectedSessionId,
      ruleset,
      worldTitle: worldTitle.trim(),
      worldSummary: worldSummary.trim(),
      playableRoleIds: selectedRoleIds,
    });
  };

  return (
    <Modal
      open={open}
      onClose={handleDismiss}
      title={
        state.phase === 'host'
          ? '联机房间 · 我是 DM'
          : state.phase === 'guest'
            ? '联机房间 · 我是玩家'
            : '联机同房跑团'
      }
      icon={<Users className="h-4 w-4 text-accent" />}
      subtitle={
        inRoom ? (
          state.phase === 'host' ? (
            `房间号 ${state.snapshot?.roomId ?? ''} · ${state.members.length} 名成员 · 把邀请码发给朋友`
          ) : (
            `房间号 ${state.snapshot?.roomId ?? ''} · ${state.members.length} 名成员 · 发言会送到 DM 的输入框`
          )
        ) : (
          '同一存档多人同房：DM 开房，玩家用邀请码加入；只同步消息增量，不广播整包存档。'
        )
      }
      maxWidthClass={wide ? 'max-w-4xl' : 'max-w-lg'}
      footer={
        inRoom ? (
          <Button
            variant={state.phase === 'host' ? 'danger' : 'secondary'}
            icon={<LogOut className="h-3.5 w-3.5" />}
            onClick={() => void handleLeave()}
          >
            {state.phase === 'host' ? '关闭房间' : '离开房间'}
          </Button>
        ) : undefined
      }
    >
      {state.error && (
        <Alert tone="danger" className="mb-3" title="房间操作失败">
          {state.error}
        </Alert>
      )}
      {state.notice && (
        <Alert tone="warn" className="mb-3" title="提示">
          {state.notice}
        </Alert>
      )}

      {!inRoom && (
        <RoomSetupScreen
          nickname={nickname}
          onNicknameChange={setNickname}
          joinCode={joinCode}
          onJoinCodeChange={setJoinCode}
          inviteAutoNotice={inviteAutoNotice}
          busy={state.busy}
          sessions={sessions}
          selectedSessionId={selectedSessionId}
          ruleset={ruleset}
          worldTitle={worldTitle}
          worldSummary={worldSummary}
          castCharacters={castCharacters}
          selectedRoleIds={selectedRoleIds}
          relayUrl={relayUrl}
          usingDefaultRelay={usingDefaultRelay}
          relayEditing={relay.editing}
          relayDraft={relay.draft}
          relayProbe={relay.probe}
          hasCustomRelay={!!apiConfig.syncRelayUrl?.trim()}
          isNativeApp={isNativeApp}
          onSelectSession={handleSelectSession}
          onChangeRuleset={setRuleset}
          onWorldTitleChange={setWorldTitle}
          onWorldSummaryChange={setWorldSummary}
          onToggleSelectedRole={toggleSelectedRole}
          onCreateRoom={handleCreateRoom}
          onJoinRoom={handleJoinRoom}
          onToggleRelayEdit={relay.toggleEdit}
          onChangeRelayDraft={relay.changeDraft}
          onSaveRelay={relay.save}
          onResetRelay={relay.reset}
        />
      )}

      {inRoom &&
        (state.phase === 'host' ? (
          <RoomHostPanel
            state={state}
            actions={actions}
            relayUrl={relayUrl}
            usingDefaultRelay={usingDefaultRelay}
            copied={copied}
            copiedLink={copiedLink}
            isNativeApp={isNativeApp}
            onCopy={handleCopy}
            onCopyLink={handleCopyLink}
            visibleEvents={visibleEvents}
            currentBeat={currentBeat}
            roomPhase={roomPhase}
            worldIntro={worldIntro}
            fallbackTitle={selectedSession.title}
            playableRoles={playableRoles}
            memberNameOf={memberNameOf}
            actionProgress={actionProgress}
            sceneStrip={sceneStrip}
            showSceneBar={showSceneBar}
            wide={wide}
            onToggleWide={() => setWide((v) => !v)}
          />
        ) : (
          <RoomGuestPanel
            state={state}
            actions={actions}
            myCharacterId={myCharacterId}
            characterName={characterName}
            visibleEvents={visibleEvents}
            latestTurnAt={latestTurnAt}
            roomPhase={roomPhase}
            worldIntro={worldIntro}
            fallbackTitle={selectedSession.title}
            playableRoles={playableRoles}
            memberNameOf={memberNameOf}
            sceneStrip={sceneStrip}
            showSceneBar={showSceneBar}
            wide={wide}
            onToggleWide={() => setWide((v) => !v)}
          />
        ))}

      {inRoom && (
        <p className="text-center text-[11px] leading-relaxed text-fg-subtle/80">
          收起面板（点 X / 面板外）房间仍保持在线；只有点下方按钮才会结束。
        </p>
      )}
    </Modal>
  );
};
