import React, { useState } from 'react';
import { AudioLines, Download, FolderDown, ImagePlus, Save, Sparkles, Trash2 } from 'lucide-react';
import type { SceneDirection } from '../../utils/mediaDirector.ts';
import { ImageStudio } from '../ImageStudio.tsx';
import { AvatarInline } from '../Avatar.tsx';
import { Alert, Button, Field, Input, Select, Textarea } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import type { ApiProfile, Character, StageModelLocalRef, Worldbook } from '../../types/index.ts';
import {
  formatStageAssetSize,
  importStageModel,
  isStageAssetAvailable,
  pickStageModelSource,
  removeStageModel,
} from '../../utils/stageAssets.ts';
import { EmotionSpritesSection } from './EmotionSpritesSection.tsx';

interface CharacterEditorFormProps {
  editing: Character;
  worldbooks: Worldbook[];
  apiProfiles?: ApiProfile[];
  busyId: string | null;
  voiceBusy: boolean;
  notice: string | null;
  error: string | null;
  portrait: { prompt: string; direct: () => Promise<SceneDirection> } | null;
  onChange: React.Dispatch<React.SetStateAction<Character | null>>;
  onBack: () => void;
  onSave: (e: React.FormEvent) => void;
  onComplete: (c: Character) => void;
  onOpenPortrait: (c: Character) => void;
  onClosePortrait: () => void;
  onPickPortrait: (imageUrl: string) => void;
  onInferVoice: () => void;
  onExport: (c: Character, format: 'png' | 'json' | 'starlorepack') => void;
}

export const CharacterEditorForm: React.FC<CharacterEditorFormProps> = ({
  editing,
  worldbooks,
  apiProfiles,
  busyId,
  voiceBusy,
  notice,
  error,
  portrait,
  onChange,
  onBack,
  onSave,
  onComplete,
  onOpenPortrait,
  onClosePortrait,
  onPickPortrait,
  onInferVoice,
  onExport,
}) => {
  const hasPortrait =
    editing.avatar.startsWith('data:') || editing.avatar.startsWith('http');

  // 本地模型导入只在 Starlore 桌面客户端内可用（原生文件选择器 + asset 协议）。
  const stageAssetAvailable = isStageAssetAvailable();
  const [stageImportBusy, setStageImportBusy] = useState(false);
  const [stageImportError, setStageImportError] = useState<string | null>(null);

  const applyImportedStageModel = (local: StageModelLocalRef) => {
    onChange({ ...editing, stageModel: { type: local.kind, local } });
  };

  const handlePickStageSource = async (kind: 'file' | 'dir') => {
    setStageImportError(null);
    try {
      const source = await pickStageModelSource(kind);
      if (!source) return;
      setStageImportBusy(true);
      const local = await importStageModel(editing.id, source);
      applyImportedStageModel(local);
    } catch (err) {
      setStageImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setStageImportBusy(false);
    }
  };

  const handleRemoveStageLocal = async () => {
    setStageImportError(null);
    const prev = editing.stageModel;
    try {
      await removeStageModel(editing.id);
      onChange({
        ...editing,
        stageModel: { type: prev?.type ?? 'sprite', modelUrl: prev?.modelUrl },
      });
    } catch (err) {
      setStageImportError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <form onSubmit={onSave} className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-fg">
          {editing.origin === 'story' ? '完善剧情人物' : '编辑角色卡'}
        </h3>
        <Button variant="ghost" size="xs" onClick={onBack}>
          返回列表
        </Button>
      </div>

      {editing.origin === 'story' && (
        <Alert
          tone="success"
          icon={false}
          action={
            <Button
              size="xs"
              variant="success"
              icon={<Sparkles className="h-3 w-3" />}
              loading={busyId === editing.id}
              onClick={() => onComplete(editing)}
            >
              {busyId === editing.id ? '生成中…' : 'AI 优化'}
            </Button>
          }
        >
          这张卡是剧情中自动登记的，设定可以在这里优化或改写；它会按角色卡与最近剧情一起微调。
        </Alert>
      )}

      <div className="grid grid-cols-4 gap-2">
        <Field label="头像" className="col-span-1">
          <div className="flex items-center gap-1.5">
            <AvatarInline
              value={editing.avatar || '🌟'}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-inset text-xl leading-none"
            />
            <Input
              type="text"
              value={hasPortrait ? '' : editing.avatar}
              onChange={(e) => onChange({ ...editing, avatar: e.target.value })}
              placeholder={hasPortrait ? 'AI 画像' : '🌟'}
              className="text-center text-base"
            />
          </div>
        </Field>
        <Field label="角色名称 *" className="col-span-3">
          <Input
            required
            type="text"
            value={editing.name}
            onChange={(e) => onChange({ ...editing, name: e.target.value })}
          />
        </Field>
      </div>

      <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-line bg-raised p-2.5 sm:flex-row sm:items-center sm:justify-between">
        <span className="min-w-0 text-[11px] leading-relaxed text-fg-muted">
          头像可以填 emoji / 图片 URL，也可以让 AI 按「外观」画一张立绘
        </span>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          {hasPortrait && (
            <Button size="xs" onClick={() => onChange({ ...editing, avatar: '🌟' })}>
              清除图片
            </Button>
          )}
          <Button
            size="xs"
            variant="art"
            icon={<ImagePlus className="h-3.5 w-3.5" />}
            onClick={() => onOpenPortrait(editing)}
            title="用「外观」描述生成一张角色立绘，作为头像"
          >
            AI 画像
          </Button>
        </div>
      </div>

      <Field label="一句话定位 / 副标题">
        <Input
          type="text"
          value={editing.tagline}
          onChange={(e) => onChange({ ...editing, tagline: e.target.value })}
          placeholder="例如：星尘酒馆老板娘 · 见多识广的倾听者"
        />
      </Field>

      <Field
        label="外观（生图用）"
        aside="年龄 · 发型 · 眉眼 · 服装 · 气质"
        hint="聊天里给这段剧情配图、生成角色立绘时，都会带上这段描述来保持人物形象一致。"
      >
        <Textarea
          rows={2}
          value={editing.appearance || ''}
          onChange={(e) => onChange({ ...editing, appearance: e.target.value })}
          placeholder="例如：二十七八岁的女性，深棕色短发挽在耳后，琥珀色眼睛，深绿色调酒师长围裙，左腕戴旧金属手环"
        />
      </Field>

      <Field
        label="朗读音色"
        aside={editing.voiceProfile ? `${editing.voiceProfile.speed.toFixed(2)}×` : undefined}
        action={
          <Button
            size="xs"
            variant="info"
            loading={voiceBusy}
            icon={<AudioLines className="h-3 w-3" />}
            disabled={!editing.name.trim()}
            onClick={onInferVoice}
            title="读一遍这张角色卡，判断该用什么音色、语速和语气"
          >
            按角色卡推断
          </Button>
        }
        hint="留空则每次朗读前自动推断（设置里可关）。手填的音色永远优先；换厂商时会自动换算成该厂商的音色（智谱是 tongtong 这类中文名）。"
      >
        <Input
          type="text"
          value={editing.voice || ''}
          onChange={(e) => onChange({ ...editing, voice: e.target.value })}
          placeholder="留空自动推断；也可填 nova / alloy（OpenAI）或 tongtong / xiaochen（智谱）"
        />
      </Field>

      {editing.voiceProfile && (
        <Field
          label="演绎提示（给配音看的）"
          hint="写清音色质感、语速、停顿与情绪底色。gpt-4o-mini-tts 这类支持 Instructions 的模型会照着演；改角色卡后会自动重新推断。"
        >
          <Textarea
            rows={3}
            value={editing.voiceProfile.direction}
            onChange={(e) =>
              onChange({
                ...editing,
                voiceProfile: { ...editing.voiceProfile!, direction: e.target.value },
              })
            }
          />
        </Field>
      )}
      {notice && <Alert tone="success">{notice}</Alert>}

      <Field label="默认绑定世界观 / 世界书">
        <Select
          value={editing.worldbookId || ''}
          onChange={(e) => onChange({ ...editing, worldbookId: e.target.value || undefined })}
        >
          <option value="">不绑定世界书</option>
          {worldbooks.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </Select>
      </Field>

      {apiProfiles && apiProfiles.length > 0 && (
        <Field
          label="专属接口配置档（导演 2.0）"
          hint="留空则跟随当前全局接口；绑定后在多人剧场中由该角色发言时自动切换到指定模型与密钥。"
        >
          <Select
            value={editing.apiProfileId || ''}
            onChange={(e) => onChange({ ...editing, apiProfileId: e.target.value || undefined })}
          >
            <option value="">跟随全局当前接口</option>
            {apiProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}（{p.config.model || '未填模型'}）
              </option>
            ))}
          </Select>
        </Field>
      )}

      <Field
        label="内心独白（导演 2.0）"
        hint="发言前先让该角色私下讲 1–2 句动机，建议配合旁路小模型使用；选「关闭」可让配角省掉这一次请求，选「开启」则即使全局关闭也会为这个角色生成。"
      >
        <Select
          value={editing.innerThought === undefined ? '' : editing.innerThought ? 'on' : 'off'}
          onChange={(e) =>
            onChange({
              ...editing,
              innerThought: e.target.value === '' ? undefined : e.target.value === 'on',
            })
          }
        >
          <option value="">跟随全局开关</option>
          <option value="on">开启（仅该角色）</option>
          <option value="off">关闭（仅该角色）</option>
        </Select>
      </Field>

      <Field label="性格与核心设定（支持 {{char}} 与 {{user}}）">
        <Textarea
          rows={3}
          value={editing.personality}
          onChange={(e) => onChange({ ...editing, personality: e.target.value })}
        />
      </Field>

      <Field label="说话风格与口癖">
        <Textarea
          rows={2}
          value={editing.speakingStyle}
          onChange={(e) => onChange({ ...editing, speakingStyle: e.target.value })}
        />
      </Field>

      <Field label="当前剧情场景">
        <Textarea
          rows={3}
          value={editing.scenario}
          onChange={(e) => onChange({ ...editing, scenario: e.target.value })}
        />
      </Field>

      <Field
        label="关系现状"
        hint="记录对 {{user}} 与其他在场人物的态度及信任变化；开启「自动优化角色卡」后也会随剧情自动更新。"
      >
        <Textarea
          rows={2}
          value={editing.relationships || ''}
          onChange={(e) => onChange({ ...editing, relationships: e.target.value })}
          placeholder="例如：对 {{user}}：表面疏离，但会在暗处留一盏灯。"
        />
      </Field>

      <Field
        label="开场白"
        action={
          editing.alternateGreetings && editing.alternateGreetings.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-fg-subtle">备用：</span>
              {editing.alternateGreetings.map((g, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onChange({ ...editing, firstMessage: g })}
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[11px] cursor-pointer border',
                    editing.firstMessage === g
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-surface-2 text-fg-muted hover:text-fg'
                  )}
                  title={`切换为第 ${idx + 1} 条备用开场白`}
                >
                  #{idx + 1}
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        <Textarea
          rows={4}
          value={editing.firstMessage}
          onChange={(e) => onChange({ ...editing, firstMessage: e.target.value })}
        />
      </Field>

      <details className="rounded-xl border border-line bg-inset/60 px-3 py-2.5">
        <summary className="cursor-pointer select-none text-xs font-medium text-fg">
          进阶设定（示例对话 / 系统追加 / 作者注释 / 初始好感 / BGM）
        </summary>
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="开局初始好感（0–100）"
              hint="留空则按人际关系/人设自动推断（如世仇 5 / 恋人 82）"
            >
              <Input
                type="number"
                min={0}
                max={100}
                value={editing.initialAffection ?? ''}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  onChange({
                    ...editing,
                    initialAffection:
                      raw === '' ? undefined : Math.max(0, Math.min(100, Math.round(Number(raw) || 0))),
                  });
                }}
                placeholder="留空自动推断（默认 30）"
              />
            </Field>
            <Field label="开局初始心情" hint="留空则随关系与初始好感自动匹配">
              <Input
                value={editing.initialMood ?? ''}
                onChange={(e) =>
                  onChange({
                    ...editing,
                    initialMood: e.target.value || undefined,
                  })
                }
                placeholder="例如：敌视 / 戒备 / 温柔"
              />
            </Field>
          </div>

          <Field label="对话示例（可选，帮助固定文风）">
            <Textarea
              rows={3}
              value={editing.exampleDialogue}
              onChange={(e) => onChange({ ...editing, exampleDialogue: e.target.value })}
            />
          </Field>

          <Field
            label="系统提示追加（可选）"
            hint="会拼在系统消息里，优先级高于普通设置。用来固定叙述视角、人称、禁忌内容；SillyTavern 卡里的 system_prompt 会自动填到这里。"
          >
            <Textarea
              rows={3}
              value={editing.systemPrompt || ''}
              onChange={(e) => onChange({ ...editing, systemPrompt: e.target.value })}
              placeholder="例如：始终用第三人称限知视角叙述，不要替玩家决定行动。"
            />
          </Field>

          <Field
            label="作者注释（可选，插在最近几轮里）"
            hint="会被插到对话历史倒数第 4 条之前，越接近结尾越能压住文风漂移。写一句「保持冷硬短句，不要煽情」这类要求即可；SillyTavern 卡里的 post_history_instructions 会自动填到这里。"
          >
            <Textarea
              rows={2}
              value={editing.authorNote || ''}
              onChange={(e) => onChange({ ...editing, authorNote: e.target.value })}
              placeholder="例如：保持克制的短句，不要描写心理活动。"
            />
          </Field>

          {/* 作者备注只是从酒馆卡原样带过来的说明，不参与提示词；有内容就只读展示，避免导入了却看不到 */}
          {editing.creatorNotes?.trim() ? (
            <Field label="作者备注（来自原卡，只读）" hint="SillyTavern 卡的 creator_notes，仅展示，不进提示词">
              <p className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-inset/60 px-3 py-2 text-[11px] leading-relaxed text-fg-muted">
                {editing.creatorNotes.trim()}
              </p>
            </Field>
          ) : null}

          <Field
            label="专属背景音乐 URL（可选）"
            hint="顶栏开启背景氛围音时优先播放此音频；留空则使用内置轻柔环境音。"
          >
            <Input
              type="url"
              value={editing.bgmUrl || ''}
              onChange={(e) => onChange({ ...editing, bgmUrl: e.target.value })}
              placeholder="https://.../bgm.mp3"
            />
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="角色舞台形象" hint="在聊天状态栏点击「舞台」展开互动立绘 / 3D">
              <Select
                value={editing.stageModel?.type || 'sprite'}
                onChange={(e) => {
                  const next = e.target.value as 'none' | 'sprite' | 'vrm' | 'live2d' | 'rig';
                  const prev = editing.stageModel;
                  // 换类型时丢掉不再适用的本地模型引用，避免舞台渲染错分支。
                  const keepLocal =
                    prev?.local &&
                    (next === 'vrm' || next === 'live2d' || next === 'rig') &&
                    prev.local.kind === next;
                  onChange({
                    ...editing,
                    stageModel: {
                      type: next,
                      ...(prev?.modelUrl ? { modelUrl: prev.modelUrl } : {}),
                      ...(keepLocal ? { local: prev.local } : {}),
                    },
                  });
                }}
              >
                <option value="sprite">情绪差分立绘（零依赖）</option>
                <option value="vrm">VRM 3D 模型（按需加载）</option>
                <option value="live2d">Live2D 适配器（按需加载）</option>
                <option value="rig">自定义 2D 网格绑定 RIG（JSON + parts 贴图）</option>
                <option value="none">关闭舞台</option>
              </Select>
            </Field>
            {(editing.stageModel?.type === 'vrm' ||
              editing.stageModel?.type === 'live2d' ||
              editing.stageModel?.type === 'rig') && (
              <Field
                label={
                  editing.stageModel.type === 'vrm'
                    ? 'VRM 模型 URL'
                    : editing.stageModel.type === 'rig'
                      ? 'RIG 清单 JSON URL'
                      : 'Live2D model3.json URL'
                }
                hint={
                  editing.stageModel?.local
                    ? '已导入本地模型，舞台优先使用本地资产；此处 URL 仅作备用'
                    : stageAssetAvailable
                      ? '支持自托管 HTTPS 或本地 CORS 服务地址'
                      : '网页版只渲染情绪差分立绘：3D / Live2D 舞台需要桌面客户端。地址会随存档保存，换到客户端即生效'
                }
              >
                <Input
                  type="url"
                  value={editing.stageModel?.modelUrl || ''}
                  onChange={(e) =>
                    onChange({
                      ...editing,
                      stageModel: {
                        type: editing.stageModel?.type || 'vrm',
                        modelUrl: e.target.value,
                        ...(editing.stageModel?.local ? { local: editing.stageModel.local } : {}),
                      },
                    })
                  }
                  placeholder={
                    editing.stageModel.type === 'vrm'
                      ? 'https://.../character.vrm'
                      : editing.stageModel.type === 'rig'
                        ? 'https://.../rig.json（含 parts/ 贴图）'
                        : 'https://.../model.model3.json'
                  }
                />
              </Field>
            )}
          </div>

          {(editing.stageModel?.type === 'vrm' ||
            editing.stageModel?.type === 'live2d' ||
            editing.stageModel?.type === 'rig') && (
            <Field
              label="本地模型包导入"
              hint={
                stageAssetAvailable
                  ? '支持 ZIP 压缩包、Live2D 的 *.model3.json（可选整目录）、VRM 的 *.vrm / *.glb / *.gltf，以及声明 "format": "custom-2d-mesh-rig-v1" 的 RIG JSON（连同 parts/ 贴图）。按角色隔离存放，重复导入同类型将替换旧模型。'
                  : '本地导入仅在 Starlore 桌面客户端内可用，浏览器版请使用上方 URL。'
              }
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  {stageAssetAvailable ? (
                    <>
                      <Button
                        size="xs"
                        variant="accent-soft"
                        icon={<FolderDown className="h-3 w-3" />}
                        loading={stageImportBusy}
                        onClick={() => handlePickStageSource('file')}
                      >
                        导入模型文件（ZIP / RIG / VRM）
                      </Button>
                      <Button
                        size="xs"
                        variant="secondary"
                        icon={<FolderDown className="h-3 w-3" />}
                        loading={stageImportBusy}
                        onClick={() => handlePickStageSource('dir')}
                      >
                        选择模型目录
                      </Button>
                    </>
                  ) : null}
                  {editing.stageModel?.local ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-success-fg">
                      <span className="max-w-64 truncate" title={editing.stageModel.local.entryPath}>
                        {editing.stageModel.local.displayName}
                      </span>
                      <span>
                        ·{' '}
                        {editing.stageModel.local.kind === 'live2d'
                          ? 'Live2D'
                          : editing.stageModel.local.kind === 'rig'
                            ? 'RIG'
                            : 'VRM'}
                      </span>
                      {formatStageAssetSize(editing.stageModel.local.sizeBytes) ? (
                        <span>· {formatStageAssetSize(editing.stageModel.local.sizeBytes)}</span>
                      ) : null}
                      <button
                        type="button"
                        onClick={handleRemoveStageLocal}
                        className="inline-flex items-center gap-0.5 rounded-md border border-line px-1.5 py-0.5 text-[11px] text-fg-muted hover:text-danger-fg cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        移除
                      </button>
                    </span>
                  ) : (
                    <span className="text-[11px] text-fg-subtle">未导入本地模型</span>
                  )}
                </div>
                {stageImportError && <Alert tone="danger">{stageImportError}</Alert>}
              </div>
            </Field>
          )}

          {(editing.stageModel?.type || 'sprite') === 'sprite' && (
            <EmotionSpritesSection editing={editing} onChange={onChange} />
          )}
        </div>
      </details>

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            icon={<Download className="h-3.5 w-3.5" />}
            onClick={() => onExport(editing, 'png')}
            title="导出为 SillyTavern V2/V3 兼容 PNG 角色卡"
          >
            导出酒馆 PNG
          </Button>
          <Button
            size="sm"
            onClick={() => onExport(editing, 'json')}
            title="导出为 SillyTavern V2 兼容 JSON 角色卡"
          >
            导出 JSON
          </Button>
          <Button
            size="sm"
            onClick={() => onExport(editing, 'starlorepack')}
            title="导出为 .starlorepack 一键模组包（含绑定世界书、差分立绘哈希去重与正文规则）"
          >
            导出模组包
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button size="md" onClick={onBack}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="md"
            icon={<Save className="h-3.5 w-3.5" />}
          >
            保存角色卡
          </Button>
        </div>
      </div>

      {portrait && (
        <ImageStudio
          open
          title={`为「${editing.name}」画一张立绘`}
          hint="AI 会先按角色卡写一版设定稿；不满意可以改提示词、换竖构图，或让它重新构思。点「用这张」会把头像替换成这张图，保存角色卡后生效。"
          initialPrompt={portrait.prompt}
          initialSize="832x1216"
          direct={portrait.direct}
          directLabel="重新构思"
          onClose={onClosePortrait}
          onPick={(image) => onPickPortrait(image.url)}
        />
      )}
    </form>
  );
};
