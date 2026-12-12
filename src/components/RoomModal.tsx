/**
 * 联机同房跑团 · 房间面板
 *
 * 一个面板两种身份：
 * - DM 创建房间：拿到邀请码 RM-<roomId>.<key>，把它发给朋友即可；
 * - 玩家粘贴邀请码加入：看到成员列表与「房间动态」流，发言走指令上行。
 *
 * 房间生命周期独立于面板：DM 需要回聊天里跑团，面板随时可以收起
 * （点 X / 面板外只隐藏 UI，host 继续广播、guest 继续轮询）；
 * 只有显式点底部「关闭房间 / 离开房间」才结束会话。
 */

import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Crown,
  LogOut,
  ScrollText,
  Send,
  Users,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore.ts';
import { copyText } from '../utils/clipboard.ts';
import {
  isEventVisibleTo,
  type RoomBeatEvent,
  type RoomEvent,
  type RoomTurnEndEvent,
  type RoomWorldPatchEvent,
} from '../utils/roomProtocol.ts';
import { useRoomChannel } from '../hooks/useRoomChannel.ts';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from './ui/index.ts';

interface RoomModalProps {
  open: boolean;
  onClose: () => void;
}

const BEAT_LABEL: Record<RoomBeatEvent['beat'], string> = {
  daily: '日常',
  foreshadow: '伏笔',
  conflict: '冲突',
  climax: '高潮',
};

function RoomEventItem({ event }: { event: RoomEvent }): React.ReactElement {
  if (event.kind === 'turnEnd') {
    const e = event as RoomTurnEndEvent;
    return (
      <div className="rounded-lg border border-line bg-inset px-2.5 py-2">
        <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-fg-subtle">
          <ScrollText className="h-3 w-3 shrink-0" />
          <span>第 {e.turn} 轮{e.speakerName ? ` · ${e.speakerName}` : ''}</span>
          {e.visibleToCharacterIds && e.visibleToCharacterIds.length > 0 && (
            <Badge tone="warn">迷雾</Badge>
          )}
        </div>
        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
          {e.content}
        </p>
      </div>
    );
  }
  if (event.kind === 'directive') {
    return (
      <div className="rounded-lg border border-accent-line bg-accent-soft/40 px-2.5 py-2">
        <div className="mb-0.5 text-[10px] text-fg-subtle">{event.authorName} 的指令</div>
        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">
          {event.text}
        </p>
      </div>
    );
  }
  if (event.kind === 'beat') {
    const beat = (event as RoomBeatEvent).beat;
    return (
      <div className="flex items-center gap-1.5 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[11px] text-fg-muted">
        <BookOpen className="h-3 w-3 shrink-0" />
        导演节拍：{BEAT_LABEL[beat]}
      </div>
    );
  }
  const patch = event as RoomWorldPatchEvent;
  const parts: string[] = [];
  if (patch.location) parts.push(`地点：${patch.location}`);
  if (patch.weather) parts.push(`天气：${patch.weather}`);
  if (patch.presentCharacterIds) parts.push(`在场：${patch.presentCharacterIds.length} 人`);
  return (
    <div className="rounded-lg border border-line bg-raised px-2.5 py-1.5 text-[11px] text-fg-muted">
      世界变化{parts.length ? ` · ${parts.join(' / ')}` : ''}
    </div>
  );
}

export const RoomModal: React.FC<RoomModalProps> = ({ open, onClose }) => {
  const { characters, activeSession } = useAppStore();
  const { state, relayUrl, actions } = useRoomChannel();
  const [nickname, setNickname] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [characterId, setCharacterId] = useState('');
  const [directiveText, setDirectiveText] = useState('');
  const [copied, setCopied] = useState(false);

  const myCharacterId = state.phase === 'guest' ? characterId : undefined;

  /** 战争迷雾：host 看全部，guest 只看与自己角色相关的回合事件 */
  const visibleEvents = useMemo(() => {
    const snap = state.snapshot;
    if (!snap) return [];
    if (state.phase === 'host') return snap.events;
    const allIds = characters.map((c) => c.id);
    return snap.events.filter((e) => isEventVisibleTo(e, myCharacterId, allIds));
  }, [state.snapshot, state.phase, myCharacterId, characters]);

  const characterName = (id?: string) => characters.find((c) => c.id === id)?.name;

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

  const handleSendDirective = async () => {
    const text = directiveText.trim();
    if (!text) return;
    setDirectiveText('');
    await actions.sendDirective(text);
  };

  const inRoom = state.phase !== 'setup';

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
      maxWidthClass="max-w-lg"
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
        <div className="space-y-4">
          <Field label="我的昵称" hint="DM 与玩家都会看到这个名字">
            <Input
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="例如：地下城主 / 旅人甲"
              maxLength={24}
            />
          </Field>

          <div>
            <div className="mb-2 flex items-center gap-2">
              <Crown className="h-3.5 w-3.5 text-accent" />
              <span className="text-xs font-medium text-fg">我是 DM，创建房间</span>
            </div>
            <Button
              variant="primary"
              className="w-full"
              loading={state.busy}
              onClick={() => void actions.startHost(nickname)}
            >
              创建房间并生成邀请码
            </Button>
          </div>

          <div className="flex items-center gap-2 text-[10px] text-fg-subtle">
            <span className="h-px flex-1 bg-line" />
            或者
            <span className="h-px flex-1 bg-line" />
          </div>

          <Field label="我有邀请码，直接加入">
            <Input
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="RM-XXXXXXXX.密钥…"
              className="font-mono"
            />
          </Field>
          <Field label="绑定角色（可选）" hint="绑定后只看到与该角色相关的迷雾消息">
            <Select value={characterId} onChange={(e) => setCharacterId(e.target.value)}>
              <option value="">不绑定（全场公开视角）</option>
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Button
            variant="accent-soft"
            className="w-full"
            loading={state.busy}
            disabled={!joinCode.trim()}
            onClick={() => void actions.joinRoom(joinCode, nickname, characterId || undefined)}
          >
            加入房间
          </Button>

          <p className="text-[10px] leading-relaxed text-fg-subtle">
            中转通道：{relayUrl || '未配置'}
            {activeSession ? ` · 当前存档「${activeSession.title}」` : ''}
          </p>
        </div>
      )}

      {inRoom && (
        <div className="space-y-3">
          {state.phase === 'host' && state.invitationCode && (
            <div className="flex items-center gap-2 rounded-xl border border-accent-line bg-accent-soft/40 px-2.5 py-2">
              <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-fg">
                {state.invitationCode}
              </code>
              <Button size="xs" variant="secondary" icon={copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} onClick={() => void handleCopy()}>
                {copied ? '已复制' : '复制'}
              </Button>
            </div>
          )}

          <div>
            <div className="mb-1.5 text-[11px] text-fg-muted">成员（{state.members.length}）</div>
            <div className="flex flex-wrap gap-1.5">
              {state.members.map((m) => (
                <span
                  key={m.peerId}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-raised px-2 py-1 text-[11px] text-fg"
                >
                  {m.role === 'dm' ? (
                    <Crown className="h-3 w-3 shrink-0 text-accent" />
                  ) : (
                    <Users className="h-3 w-3 shrink-0 text-fg-subtle" />
                  )}
                  <span className="truncate">{m.name}</span>
                  {m.characterId && (
                    <span className="shrink-0 text-fg-subtle">· {characterName(m.characterId) ?? '未知角色'}</span>
                  )}
                </span>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-fg-muted">
              <span>房间动态</span>
              <span className="text-[10px] text-fg-subtle">seq {state.snapshot?.seq ?? 0}</span>
            </div>
            <div className="space-y-1.5">
              {visibleEvents.length === 0 && (
                <p className="rounded-lg border border-dashed border-line px-2.5 py-3 text-center text-[11px] text-fg-subtle">
                  还没有动静：DM 跑一轮，或玩家发一条指令。
                </p>
              )}
              {visibleEvents.map((event, index) => (
                <RoomEventItem key={`${event.kind}-${index}`} event={event} />
              ))}
            </div>
          </div>

          {state.phase === 'guest' && (
            <div>
              <div className="mb-1.5 text-[11px] text-fg-muted">
                我的指令（发出后进入 DM 的输入框，由 DM 决定怎么跑）
              </div>
              <Textarea
                rows={2}
                value={directiveText}
                onChange={(e) => setDirectiveText(e.target.value)}
                placeholder="想做什么？例如：我检定侦查，看看四周有没有埋伏"
                maxLength={500}
              />
              <Button
                variant="primary"
                className="mt-1.5 w-full"
                icon={<Send className="h-3.5 w-3.5" />}
                disabled={!directiveText.trim()}
                onClick={() => void handleSendDirective()}
              >
                发送给 DM
              </Button>
            </div>
          )}
          {state.phase === 'host' && (
            <p className="text-[10px] leading-relaxed text-fg-subtle">
              玩家的指令会出现在上方动态里，并自动填进你的输入框；本地回合结束与世界账本变化会自动同步给所有人。
            </p>
          )}
        </div>
      )}

      {inRoom && (
        <p className="text-center text-[10px] leading-relaxed text-fg-subtle/80">
          收起面板（点 X / 面板外）房间仍保持在线；只有点下方按钮才会结束。
        </p>
      )}
    </Modal>
  );
}
