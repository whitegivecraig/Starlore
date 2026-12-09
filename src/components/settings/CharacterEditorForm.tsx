import React, { useRef, useState } from 'react';
import { AudioLines, Download, ImagePlus, Loader2, Save, Sparkles, Trash2, Upload, Wand2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { SceneDirection } from '../../utils/mediaDirector';
import type { EmotionTag } from '../../utils/emotionSprite';
import { blobToDataUrl, compressDataUrl } from '../../utils/imageTools';
import { buildImagePrompt, generateImage } from '../../utils/mediaImage';
import { ImageStudio } from '../ImageStudio';
import { AvatarInline } from '../Avatar';
import { Alert, Button, Field, Input, Select, Textarea } from '../ui';
import { cn } from '../ui/cn';
import type { Character, Worldbook } from '../../types';

interface CharacterEditorFormProps {
  editing: Character;
  worldbooks: Worldbook[];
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
  onExport: (c: Character, format: 'png' | 'json') => void;
}

const EMOTION_SLOTS: Array<{
  key: EmotionTag;
  label: string;
  aliases: RegExp;
  promptHint: string;
}> = [
  {
    key: 'neutral',
    label: '平静 / 默认',
    aliases: /neutral|default|normal|平静|默认|常驻/i,
    promptHint: 'calm neutral expression, looking at viewer, upper body character sprite portrait, clean background',
  },
  {
    key: 'happy',
    label: '开心 / 微笑',
    aliases: /happy|smile|joy|开心|微笑|高兴|笑/i,
    promptHint: 'warm cheerful smile, bright eyes, happy expression, upper body character sprite portrait, clean background',
  },
  {
    key: 'sad',
    label: '难过 / 落泪',
    aliases: /sad|cry|tear|难过|悲伤|哭|委屈/i,
    promptHint: 'sad melancholic expression, teary glistening eyes, upper body character sprite portrait, clean background',
  },
  {
    key: 'angry',
    label: '生气 / 愤怒',
    aliases: /angry|mad|rage|生气|愤怒|怒/i,
    promptHint: 'angry furrowed brows, sharp fierce glare, intense expression, upper body character sprite portrait, clean background',
  },
  {
    key: 'shy',
    label: '害羞 / 脸红',
    aliases: /shy|blush|害羞|羞涩|脸红/i,
    promptHint: 'blushing cheeks, shy embarrassed expression, looking slightly aside, upper body character sprite portrait, clean background',
  },
  {
    key: 'surprised',
    label: '惊讶 / 吃惊',
    aliases: /surprised|shock|惊讶|震惊|吃惊/i,
    promptHint: 'wide-eyed surprised expression, slightly parted lips, upper body character sprite portrait, clean background',
  },
];

export const CharacterEditorForm: React.FC<CharacterEditorFormProps> = ({
  editing,
  worldbooks,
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
  const { apiConfig, mediaConfig } = useAppStore();
  const hasPortrait =
    editing.avatar.startsWith('data:') || editing.avatar.startsWith('http');
  const batchSpriteRef = useRef<HTMLInputElement | null>(null);
  const [spriteBusyKey, setSpriteBusyKey] = useState<EmotionTag | 'batch' | null>(null);
  const [spriteProgress, setSpriteProgress] = useState<string | null>(null);
  const [spriteErr, setSpriteErr] = useState<string | null>(null);

  const setEmotionAvatar = (key: EmotionTag, value: string) => {
    const next = { ...(editing.emotionAvatars ?? {}) };
    if (value.trim()) {
      next[key] = value.trim();
    } else {
      delete next[key];
    }
    onChange((prev) =>
      prev
        ? {
            ...prev,
            emotionAvatars: Object.keys(next).length > 0 ? next : undefined,
          }
        : prev
    );
  };

  const handleUploadSprite = async (key: EmotionTag, file?: File | null) => {
    if (!file) return;
    try {
      const raw = await blobToDataUrl(file);
      const compressed = await compressDataUrl(raw, 512);
      setEmotionAvatar(key, compressed);
    } catch {
      /* ignore */
    }
  };

  const handleBatchUploadSprites = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next = { ...(editing.emotionAvatars ?? {}) };
    const fallbackOrder: EmotionTag[] = ['happy', 'shy', 'angry', 'sad', 'surprised', 'neutral'];
    let fallbackIdx = 0;

    for (const file of Array.from(files)) {
      try {
        const raw = await blobToDataUrl(file);
        const compressed = await compressDataUrl(raw, 512);
        const matched = EMOTION_SLOTS.find((slot) => slot.aliases.test(file.name));
        const targetKey = matched?.key ?? fallbackOrder[fallbackIdx++ % fallbackOrder.length];
        next[targetKey] = compressed;
      } catch {
        /* ignore */
      }
    }

    onChange((prev) =>
      prev ? { ...prev, emotionAvatars: next } : prev
    );
  };

  const buildSpritePrompt = (slot: (typeof EMOTION_SLOTS)[number]) =>
    buildImagePrompt({
      subject: {
        name: editing.name || '角色',
        description:
          editing.appearance?.trim() ||
          [editing.tagline, editing.personality].filter(Boolean).join('，') ||
          '二次元角色立绘',
      },
      scene: slot.promptHint,
      stylePrompt: mediaConfig.image.stylePrompt,
    });

  const handleGenerateOneSprite = async (slot: (typeof EMOTION_SLOTS)[number]) => {
    if (spriteBusyKey) return;
    setSpriteErr(null);
    setSpriteBusyKey(slot.key);
    try {
      const img = await generateImage({
        image: mediaConfig.image,
        apiConfig,
        prompt: buildSpritePrompt(slot),
      });
      setEmotionAvatar(slot.key, img.url);
    } catch (err) {
      setSpriteErr(err instanceof Error ? err.message : '生成差分立绘失败');
    } finally {
      setSpriteBusyKey(null);
    }
  };

  const handleGenerateMissingSprites = async () => {
    if (spriteBusyKey) return;
    const missing = EMOTION_SLOTS.filter((s) => !editing.emotionAvatars?.[s.key]?.trim());
    if (missing.length === 0) return;
    setSpriteErr(null);
    setSpriteBusyKey('batch');
    try {
      for (let i = 0; i < missing.length; i += 1) {
        const slot = missing[i];
        setSpriteProgress(`${i + 1}/${missing.length}`);
        const img = await generateImage({
          image: mediaConfig.image,
          apiConfig,
          prompt: buildSpritePrompt(slot),
        });
        setEmotionAvatar(slot.key, img.url);
      }
    } catch (err) {
      setSpriteErr(err instanceof Error ? err.message : '批量生成差分立绘失败');
    } finally {
      setSpriteBusyKey(null);
      setSpriteProgress(null);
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
                onChange={(e) =>
                  onChange({
                    ...editing,
                    stageModel: {
                      ...editing.stageModel,
                      type: e.target.value as 'none' | 'sprite' | 'vrm' | 'live2d',
                    },
                  })
                }
              >
                <option value="sprite">情绪差分立绘（零依赖）</option>
                <option value="vrm">VRM 3D 模型（按需加载）</option>
                <option value="live2d">Live2D 适配器（按需加载）</option>
                <option value="none">关闭舞台</option>
              </Select>
            </Field>
            {(editing.stageModel?.type === 'vrm' || editing.stageModel?.type === 'live2d') && (
              <Field
                label={editing.stageModel.type === 'vrm' ? 'VRM 模型 URL' : 'Live2D model3.json URL'}
                hint="支持自托管 HTTPS 或本地CORS服务地址"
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
                      },
                    })
                  }
                  placeholder={
                    editing.stageModel.type === 'vrm'
                      ? 'https://.../character.vrm'
                      : 'https://.../model.model3.json'
                  }
                />
              </Field>
            )}
          </div>

          {(editing.stageModel?.type || 'sprite') === 'sprite' && (
            <div className="space-y-2 rounded-xl border border-line bg-inset/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-fg">情绪差分立绘 / 头像导入</div>
                  <div className="text-[11px] text-fg-subtle">
                    按回复情绪自动切换；未配置的情绪会沿用角色主头像。支持多选批量导入（按文件名如 happy / 害羞 自动匹配）。
                  </div>
                </div>
                <input
                  ref={batchSpriteRef}
                  type="file"
                  accept="image/*"
                  multiple
                  aria-label="批量导入差分立绘"
                  onChange={(e) => {
                    void handleBatchUploadSprites(e.target.files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    disabled={!!spriteBusyKey}
                    onClick={() => void handleGenerateMissingSprites()}
                    title="调用当前生图模型为尚未配置的情绪自动生成差分立绘"
                  >
                    {spriteBusyKey === 'batch' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {spriteBusyKey === 'batch'
                      ? `AI 生成中 ${spriteProgress ?? ''}`
                      : 'AI 补全未设情绪'}
                  </Button>
                  <Button
                    size="xs"
                    icon={<Upload className="h-3.5 w-3.5" />}
                    onClick={() => batchSpriteRef.current?.click()}
                  >
                    批量导入多张
                  </Button>
                </div>
              </div>

              {spriteErr && <Alert tone="danger">{spriteErr}</Alert>}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {EMOTION_SLOTS.map((slot) => {
                  const val = editing.emotionAvatars?.[slot.key] || '';
                  const inputId = `sprite-${slot.key}`;
                  return (
                    <div
                      key={slot.key}
                      className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface/80 p-2"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[11px] font-medium text-fg">
                          {slot.label}
                        </span>
                        {val && (
                          <button
                            type="button"
                            onClick={() => setEmotionAvatar(slot.key, '')}
                            aria-label={`清除${slot.label}立绘`}
                            className="rounded p-0.5 text-fg-subtle hover:text-danger-fg cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-inset">
                          <AvatarInline
                            value={val || editing.avatar}
                            className={cn(
                              'flex h-full w-full items-center justify-center object-cover text-lg',
                              !val && 'opacity-45'
                            )}
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <input
                            id={inputId}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              void handleUploadSprite(slot.key, e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                          <label
                            htmlFor={inputId}
                            className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-[10px] font-medium text-fg hover:bg-hover cursor-pointer"
                          >
                            <ImagePlus className="h-3 w-3" />
                            {val ? '更换图片' : '导入图片'}
                          </label>
                          <button
                            type="button"
                            disabled={!!spriteBusyKey}
                            onClick={() => void handleGenerateOneSprite(slot)}
                            className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-accent-line/60 bg-accent-soft/60 px-2 py-1 text-[10px] font-medium text-fg hover:bg-accent-soft disabled:opacity-50 cursor-pointer"
                          >
                            {spriteBusyKey === slot.key ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Wand2 className="h-3 w-3 text-accent" />
                            )}
                            {spriteBusyKey === slot.key ? '生成中…' : 'AI 生成'}
                          </button>
                        </div>
                      </div>

                      <Input
                        type="url"
                        value={val.startsWith('data:') ? '' : val}
                        onChange={(e) => setEmotionAvatar(slot.key, e.target.value)}
                        placeholder={val.startsWith('data:') ? '已导入本地图片' : '或粘贴图片 URL'}
                        className="py-1 text-[10px]"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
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
