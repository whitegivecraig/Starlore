import React, { useRef, useState } from 'react';
import { ImagePlus, Loader2, Sparkles, Trash2, Upload, Wand2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { Character } from '../../types/index.ts';
import type { EmotionTag } from '../../utils/emotionSprite.ts';
import { blobToDataUrl, compressDataUrl } from '../../utils/imageTools.ts';
import { buildImagePrompt, generateImage } from '../../utils/mediaImage.ts';
import { AvatarInline } from '../Avatar.tsx';
import { Alert, Button, Input } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';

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

interface EmotionSpritesSectionProps {
  editing: Character;
  onChange: React.Dispatch<React.SetStateAction<Character | null>>;
}

export const EmotionSpritesSection: React.FC<EmotionSpritesSectionProps> = ({
  editing,
  onChange,
}) => {
  const { apiConfig, mediaConfig } = useAppStore();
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

    onChange((prev) => (prev ? { ...prev, emotionAvatars: next } : prev));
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
            {spriteBusyKey === 'batch' ? `AI 生成中 ${spriteProgress ?? ''}` : 'AI 补全未设情绪'}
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
                <span className="truncate text-[11px] font-medium text-fg">{slot.label}</span>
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
  );
};
