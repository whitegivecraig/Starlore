/**
 * 加入房间下方的中转设置块：默认 / 自建中转展示、填写自建中转、保存测速与恢复默认。
 */

import React from 'react';
import { Badge, Button, Input } from '../ui/index.ts';

export interface RelayProbeState {
  ok?: boolean;
  msg: string;
  testing?: boolean;
}

export function RoomRelaySettings({
  usingDefaultRelay,
  relayUrl,
  editing,
  draft,
  probe,
  hasCustomRelay,
  isNativeApp,
  onToggleEdit,
  onChangeDraft,
  onSave,
  onReset,
}: {
  usingDefaultRelay: boolean;
  relayUrl: string;
  editing: boolean;
  draft: string;
  probe: RelayProbeState | null;
  hasCustomRelay: boolean;
  isNativeApp: boolean;
  onToggleEdit: () => void;
  onChangeDraft: (value: string) => void;
  onSave: () => void;
  onReset: () => void;
}): React.ReactElement {
  return (
    <div className="rounded-xl border border-line bg-raised/60 p-2.5 text-[11px] leading-relaxed text-fg-subtle">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <Badge tone={usingDefaultRelay ? 'neutral' : 'success'}>
            {usingDefaultRelay ? '默认中转' : '自建中转'}
          </Badge>
          <span className="truncate font-mono text-fg-muted">{relayUrl || '未配置'}</span>
        </span>
        <Button size="xs" variant="secondary" onClick={onToggleEdit}>
          {editing ? '收起' : '填写自建中转'}
        </Button>
      </div>
      {usingDefaultRelay && !editing && (
        <p className="mt-1">
          {isNativeApp
            ? '桌面/APP 端无内置公网中转：建房前请先填写自建中转（Cloudflare Worker / Docker）；加房可直接粘贴好友发来的邀请链接或跨端口令。'
            : '当前走站点默认中转；多人长期开房建议自建 Cloudflare Worker / Docker 中转（见仓库 docs/deploy-relay.md），避免单台服务器负载集中。'}
        </p>
      )}
      {editing && (
        <div className="mt-2 space-y-1.5">
          <Input
            value={draft}
            onChange={(e) => onChangeDraft(e.target.value)}
            placeholder="https://your-worker.workers.dev 或 https://your-domain/sync-relay"
            className="font-mono text-[11px]"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" variant="primary" disabled={probe?.testing} onClick={() => void onSave()}>
              {probe?.testing ? '探测中…' : '保存并测速'}
            </Button>
            {hasCustomRelay && (
              <Button size="xs" variant="ghost" onClick={onReset}>
                恢复默认
              </Button>
            )}
            <span className="text-[10px] text-fg-subtle">
              部署教程见仓库 <code className="font-mono">docs/deploy-relay.md</code>
            </span>
          </div>
          {probe && (
            <p className={probe.ok === false ? 'text-danger-fg' : 'text-fg-muted'}>{probe.msg}</p>
          )}
        </div>
      )}
    </div>
  );
}
