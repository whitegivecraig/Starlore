/**
 * 导入存档 / 整包预览面板（v0.7.4 M2 从 SessionsDrawer 抽出的小组件）。
 *
 * 只负责「看清要导什么、挑一段、定名字、确认」，所有状态由 SessionsDrawer 持有并注入。
 */

import React from 'react';
import type { Character, UserPersona, Worldbook } from '../types/index.ts';
import type { ParsedImport, StoryDraft } from '../utils/importAssets.ts';
import { Alert, Button, Field, Input, Select } from './ui/index.ts';

export interface SessionImportPreviewProps {
  parsedBundle: ParsedImport;
  draft: StoryDraft | null;
  storyDrafts: StoryDraft[];
  draftIndex: number;
  pickDraft: (index: number) => void;
  includeAttachedAssets: boolean;
  onIncludeAttachedAssetsChange: (value: boolean) => void;
  hasBundleAssets: boolean;
  storyTitle: string;
  onStoryTitleChange: (value: string) => void;
  storyCharacterId: string;
  onStoryCharacterChange: (value: string) => void;
  storyPersonaId: string;
  onStoryPersonaChange: (value: string) => void;
  storyWorldbookId: string;
  onStoryWorldbookChange: (value: string) => void;
  characters: Character[];
  personas: UserPersona[];
  worldbooks: Worldbook[];
  importError: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export const SessionImportPreview: React.FC<SessionImportPreviewProps> = ({
  parsedBundle,
  draft,
  storyDrafts,
  draftIndex,
  pickDraft,
  includeAttachedAssets,
  onIncludeAttachedAssetsChange,
  hasBundleAssets,
  storyTitle,
  onStoryTitleChange,
  storyCharacterId,
  onStoryCharacterChange,
  storyPersonaId,
  onStoryPersonaChange,
  storyWorldbookId,
  onStoryWorldbookChange,
  characters,
  personas,
  worldbooks,
  importError,
  onCancel,
  onConfirm,
}) => (
  <div className="space-y-2 border-b border-line bg-inset p-3">
    <div className="text-[11px] font-medium text-fg">
      {draft ? `导入存档预览 · ${draft.messages.length} 条消息` : '导入资产并新建存档'}
      {storyDrafts.length > 1 ? `（共 ${storyDrafts.length} 段）` : ''}
    </div>
    {hasBundleAssets && (
      <div className="space-y-1.5 rounded-lg border border-line bg-raised px-2.5 py-2 text-[11px] text-fg-muted">
        <div>
          随附资产：
          {[
            parsedBundle.worldbooks.length > 0 ? `${parsedBundle.worldbooks.length} 本世界书` : '',
            parsedBundle.characters.length > 0 ? `${parsedBundle.characters.length} 个角色` : '',
            parsedBundle.personas && parsedBundle.personas.length > 0
              ? `${parsedBundle.personas.length} 个面具`
              : '',
            draft?.summaries?.length ? `${draft.summaries.length} 条摘要` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
        {draft && (
          <label className="flex items-center gap-1.5 text-fg cursor-pointer">
            <input
              type="checkbox"
              checked={includeAttachedAssets}
              onChange={(e) => onIncludeAttachedAssetsChange(e.target.checked)}
              className="accent-accent"
            />
            一并导入随附的世界书与角色卡并自动绑定
          </label>
        )}
      </div>
    )}
    {storyDrafts.length > 1 && (
      <Select
        value={String(draftIndex)}
        onChange={(e) => pickDraft(Number(e.target.value))}
        aria-label="选择要导入的剧情"
      >
        {storyDrafts.map((d, i) => (
          <option key={`${d.title}-${i}`} value={i}>
            {d.title}（{d.messages.length} 条）
          </option>
        ))}
      </Select>
    )}
    <Input
      value={storyTitle}
      onChange={(e) => onStoryTitleChange(e.target.value)}
      placeholder="存档名称"
      aria-label="导入存档名称"
    />
    {(!includeAttachedAssets || !hasBundleAssets) && (
      <div className="grid grid-cols-2 gap-2">
        <Field label="主角">
          <Select
            value={storyCharacterId}
            onChange={(e) => onStoryCharacterChange(e.target.value)}
            aria-label="导入剧情主角"
          >
            {characters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="我的身份">
          <Select
            value={storyPersonaId}
            onChange={(e) => onStoryPersonaChange(e.target.value)}
            aria-label="导入剧情身份"
          >
            {personas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="绑定世界书">
          <Select
            value={storyWorldbookId}
            onChange={(e) => onStoryWorldbookChange(e.target.value)}
            aria-label="导入剧情世界书"
          >
            <option value="">无世界书</option>
            {worldbooks.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    )}
    {parsedBundle?.warnings && parsedBundle.warnings.length > 0 && (
      <Alert tone="info">{parsedBundle.warnings.join('；')}</Alert>
    )}
    {importError && <Alert tone="danger">{importError}</Alert>}
    <div className="flex justify-end gap-1.5">
      <Button size="xs" onClick={onCancel}>
        取消
      </Button>
      <Button size="xs" variant="primary" onClick={onConfirm}>
        {includeAttachedAssets && hasBundleAssets ? '一步导入整个存档' : '导入并打开'}
      </Button>
    </div>
  </div>
);