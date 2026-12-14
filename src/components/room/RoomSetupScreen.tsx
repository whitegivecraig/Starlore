/**
 * 未加入房间时的设置页：昵称、建房表单（剧本 / 规则 / 世界观 / 开放认领角色）、
 * 邀请码加入与中转设置。所有状态由 RoomModal 持有，这里只做展示与回调。
 */

import React from 'react';
import { Check, Crown } from 'lucide-react';
import { Alert, Button, Field, Input, Select, Textarea } from '../ui/index.ts';
import type { Character, ChatSession } from '../../types/index.ts';
import type { RoomRuleset } from '../../utils/roomProtocol.ts';
import { RoomRelaySettings, type RelayProbeState } from './RoomRelaySettings.tsx';
import { RULESET_LABEL } from './roomLabels.ts';

export function RoomSetupScreen({
  nickname,
  onNicknameChange,
  joinCode,
  onJoinCodeChange,
  inviteAutoNotice,
  busy,
  sessions,
  selectedSessionId,
  ruleset,
  worldTitle,
  worldSummary,
  castCharacters,
  selectedRoleIds,
  relayUrl,
  usingDefaultRelay,
  relayEditing,
  relayDraft,
  relayProbe,
  hasCustomRelay,
  isNativeApp,
  onSelectSession,
  onChangeRuleset,
  onWorldTitleChange,
  onWorldSummaryChange,
  onToggleSelectedRole,
  onCreateRoom,
  onJoinRoom,
  onToggleRelayEdit,
  onChangeRelayDraft,
  onSaveRelay,
  onResetRelay,
}: {
  nickname: string;
  onNicknameChange: (value: string) => void;
  joinCode: string;
  onJoinCodeChange: (value: string) => void;
  inviteAutoNotice: string | null;
  busy: boolean;
  sessions: ChatSession[];
  selectedSessionId: string;
  ruleset: RoomRuleset;
  worldTitle: string;
  worldSummary: string;
  castCharacters: Character[];
  selectedRoleIds: string[];
  relayUrl: string;
  usingDefaultRelay: boolean;
  relayEditing: boolean;
  relayDraft: string;
  relayProbe: RelayProbeState | null;
  hasCustomRelay: boolean;
  isNativeApp: boolean;
  onSelectSession: (id: string) => void;
  onChangeRuleset: (ruleset: RoomRuleset) => void;
  onWorldTitleChange: (value: string) => void;
  onWorldSummaryChange: (value: string) => void;
  onToggleSelectedRole: (id: string) => void;
  onCreateRoom: () => void;
  onJoinRoom: () => void;
  onToggleRelayEdit: () => void;
  onChangeRelayDraft: (value: string) => void;
  onSaveRelay: () => void;
  onResetRelay: () => void;
}): React.ReactElement {
  return (
    <div className="space-y-4">
      <Field label="我的昵称" hint="DM 与玩家都会看到这个名字">
        <Input
          value={nickname}
          onChange={(e) => onNicknameChange(e.target.value)}
          placeholder="例如：地下城主 / 旅人甲"
          maxLength={24}
        />
      </Field>

      <div>
        <div className="mb-2 flex items-center gap-2">
          <Crown className="h-3.5 w-3.5 text-accent" />
          <span className="text-xs font-medium text-fg">我是 DM，创建房间</span>
        </div>
        <div className="space-y-3 rounded-xl border border-line bg-raised/60 p-3">
          <Field label="选择剧本 / 存档" hint="默认当前存档；世界状态会跟随所选存档">
            <Select value={selectedSessionId} onChange={(e) => onSelectSession(e.target.value)}>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || '未命名剧本'}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="规则模式">
            <Select value={ruleset} onChange={(e) => onChangeRuleset(e.target.value as RoomRuleset)}>
              {(Object.keys(RULESET_LABEL) as RoomRuleset[]).map((r) => (
                <option key={r} value={r}>
                  {RULESET_LABEL[r]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="世界观简介" hint="标题与简介会自动填充，可在此修改后创建">
            <Input
              value={worldTitle}
              onChange={(e) => onWorldTitleChange(e.target.value)}
              placeholder="剧本标题"
              maxLength={60}
            />
            <Textarea
              rows={3}
              value={worldSummary}
              onChange={(e) => onWorldSummaryChange(e.target.value)}
              placeholder="一句话前提 + 玩法规则（自动取自考纲的前提与规则）"
              maxLength={600}
              className="mt-1.5"
            />
          </Field>
          <Field
            label={`开放认领角色（${castCharacters.length}）`}
            hint="来自所选存档的登场角色；勾选后玩家可在大厅自行认领"
          >
            <div className="flex flex-wrap gap-1.5">
              {castCharacters.length === 0 && (
                <span className="text-[11px] text-fg-subtle">
                  该存档没有登场角色，玩家将只能旁观。
                </span>
              )}
              {castCharacters.map((c) => {
                const checked = selectedRoleIds.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onToggleSelectedRole(c.id)}
                    aria-pressed={checked}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                      checked
                        ? 'border-accent-line bg-accent-soft/50 text-fg'
                        : 'border-line bg-inset text-fg-subtle hover:text-fg'
                    }`}
                  >
                    {checked && <Check className="h-3 w-3 text-accent" />}
                    {c.name}
                    {c.tagline ? <span className="text-fg-subtle">· {c.tagline}</span> : null}
                  </button>
                );
              })}
            </div>
          </Field>
        </div>
        <Button
          variant="primary"
          className="mt-2 w-full"
          loading={busy}
          onClick={() => void onCreateRoom()}
        >
          创建房间并生成邀请码
        </Button>
      </div>

      <div className="flex items-center gap-2 text-[11px] text-fg-subtle">
        <span className="h-px flex-1 bg-line" />
        或者
        <span className="h-px flex-1 bg-line" />
      </div>

      <Field label="我有邀请码 / 跨端口令 / 邀请链接，直接加入">
        <Input
          value={joinCode}
          onChange={(e) => onJoinCodeChange(e.target.value)}
          placeholder="RM-XXXX.密钥、RM-XXXX.密钥@中转地址 或邀请链接…"
          className="font-mono"
        />
      </Field>
      {inviteAutoNotice && (
        <Alert tone="info" className="py-1.5 text-[11px]">
          {inviteAutoNotice}
        </Alert>
      )}
      <Button
        variant="accent-soft"
        className="w-full"
        loading={busy}
        disabled={!joinCode.trim()}
        onClick={() => void onJoinRoom()}
      >
        加入房间
      </Button>
      <RoomRelaySettings
        usingDefaultRelay={usingDefaultRelay}
        relayUrl={relayUrl}
        editing={relayEditing}
        draft={relayDraft}
        probe={relayProbe}
        hasCustomRelay={hasCustomRelay}
        isNativeApp={isNativeApp}
        onToggleEdit={onToggleRelayEdit}
        onChangeDraft={onChangeRelayDraft}
        onSave={onSaveRelay}
        onReset={onResetRelay}
      />
      <p className="mt-1">
        支持 Web、Windows 桌面端与 Android APP 互通；加入后在大厅认领角色，未认领只能看全场公开消息。
      </p>
    </div>
  );
}
