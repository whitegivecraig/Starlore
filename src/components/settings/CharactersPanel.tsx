import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  AudioLines,
  Download,
  ImagePlus,
  MessageSquare,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Users,
  WandSparkles,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { uid } from '../../utils/id';
import { generateCharacterFromDescription } from '../../utils/characterGenerator';
import { refineCharacterCard } from '../../utils/cardRefiner';
import { isRealDialogue, pendingRefineStats } from '../../utils/cardRefineState';
import { parseImportFile } from '../../utils/importAssets';
import { exportTavernCardJson, exportTavernCardPng } from '../../utils/cardExport';
import { buildImagePrompt } from '../../utils/mediaClient';
import { directPortrait, inferVoiceProfile, type SceneDirection } from '../../utils/mediaDirector';
import { ImageStudio } from '../ImageStudio';
import { AvatarInline } from '../Avatar';
import { Alert, Badge, Button, Field, IconButton, Input, Select, Textarea } from '../ui';
import { cn } from '../ui/cn';
import type { Character } from '../../types';

interface CharactersPanelProps {
  onCloseModal: () => void;
}

const DEFAULT_FIRST_MESSAGE =
  '*{{char}} 抬起头看向 {{user}}，露出温和的笑容。*\n\n“你好呀，{{user}}，今天想去哪里走走？”';

export const CharactersPanel: React.FC<CharactersPanelProps> = ({ onCloseModal }) => {
  const {
    characters,
    sessions,
    activeSession,
    worldbooks,
    apiConfig,
    mediaConfig,
    textRules,
    upsertCharacter,
    deleteCharacter,
    importCharacters,
    setTextRules,
    createSession,
  } = useAppStore();

  const [editing, setEditing] = useState<Character | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // AI 生成角色：描述 → 生成 → 落入编辑表单让用户确认
  const [showGenerate, setShowGenerate] = useState(false);
  const [genDescription, setGenDescription] = useState('');
  const [genBusy, setGenBusy] = useState(false);
  /** 正在为哪个角色画立绘：先给草稿，再让导演按角色卡写一版更细的 */
  const [portrait, setPortrait] = useState<{
    prompt: string;
    direct: () => Promise<SceneDirection>;
  } | null>(null);
  /** 正在按角色卡推断声音 */
  const [voiceBusy, setVoiceBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const storyChars = characters.filter((c) => c.origin === 'story');
  const manualChars = characters.filter((c) => c.origin !== 'story');

  const startNew = () => {
    setEditing({
      id: uid('char'),
      name: '新角色',
      avatar: '🌟',
      tagline: '',
      personality: '',
      scenario: '',
      speakingStyle: '',
      firstMessage: DEFAULT_FIRST_MESSAGE,
      exampleDialogue: '',
      worldbookId: worldbooks[0]?.id,
      createdAt: Date.now(),
      origin: 'manual',
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.name.trim()) return;
    upsertCharacter(editing, { markManualEdit: true });
    setEditing(null);
  };

  /** 手动优化也走同一套「角色卡 + 新剧情」逻辑，而不是只读卡片本身 */
  const handleComplete = async (c: Character) => {
    if (busyId) return;
    if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) {
      setError('还没配置模型：先在「模型与数据」里连上本地服务或填入 API Key');
      return;
    }
    setBusyId(c.id);
    setError(null);
    setNotice(null);
    try {
      const session =
        activeSession.characterId === c.id || activeSession.castIds?.includes(c.id)
          ? activeSession
          : sessions.find(
              (s) => s.characterId === c.id || s.castIds?.includes(c.id)
            );
      const fresh = pendingRefineStats(c, session).newMessages;
      // 没有新剧情时（比如刚建好的卡）退回最近几条对话当参考
      const context = fresh.length >= 2 ? fresh : (session?.messages ?? []).filter(isRealDialogue).slice(-16);
      const { patch } = await refineCharacterCard({
        character: c,
        apiConfig,
        newMessages: context,
        session,
      });
      if (Object.keys(patch).length === 0) {
        setNotice('这张角色卡已是最新，没有需要改的地方');
        return;
      }
      upsertCharacter({ ...c, ...patch, lastSeenAt: Date.now() }, { markManualEdit: true });
      setNotice(`已按角色卡与最近剧情优化「${c.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '优化角色卡失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerate = async () => {
    const desc = genDescription.trim();
    if (!desc || genBusy) return;
    if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) {
      setError('还没配置模型：先在「模型与数据」里连上本地服务或填入 API Key');
      return;
    }
    setGenBusy(true);
    setError(null);
    setNotice(null);
    try {
      const generated = await generateCharacterFromDescription(desc, apiConfig);
      setEditing({
        id: uid('char'),
        name: generated.name || '新角色',
        avatar: generated.avatar || '🌟',
        tagline: generated.tagline || '',
        personality: generated.personality || '',
        scenario: generated.scenario || '',
        speakingStyle: generated.speakingStyle || '',
        firstMessage: generated.firstMessage || DEFAULT_FIRST_MESSAGE,
        exampleDialogue: generated.exampleDialogue || '',
        worldbookId: worldbooks[0]?.id,
        createdAt: Date.now(),
        origin: 'manual',
      });
      setShowGenerate(false);
      setGenDescription('');
      setNotice('已根据描述生成角色，可检查微调后保存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成角色失败');
    } finally {
      setGenBusy(false);
    }
  };

  /** 导入角色卡：PNG 酒馆卡 / 单张或数组 JSON / 整包备份都能识别 */
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const parsed = await parseImportFile(file);
      if (parsed.characters.length === 0) {
        setError(
          parsed.warnings.join('；') ||
            '没有在这个文件里找到角色卡（支持 PNG 酒馆卡、角色 JSON 或整包备份）'
        );
        return;
      }
      const { added, renamed, worldbooks } = importCharacters(parsed.characters);
      const incomingRules = parsed.characters.flatMap((c) => c.importedTextRules ?? []);
      let addedRules = 0;
      if (incomingRules.length > 0) {
        const seen = new Set(textRules.map((r) => `${r.isRegex ? 'r' : 's'}:${r.find}=>${r.replace}`));
        const fresh = incomingRules.filter((r) => {
          const key = `${r.isRegex ? 'r' : 's'}:${r.find}=>${r.replace}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        if (fresh.length > 0) {
          setTextRules([...textRules, ...fresh]);
          addedRules = fresh.length;
        }
      }
      const parts = [`已导入 ${added} 张角色卡`];
      if (worldbooks > 0) parts.push(`连带 ${worldbooks} 本世界书`);
      if (addedRules > 0) parts.push(`${addedRules} 条正文正则`);
      if (renamed > 0) parts.push(`${renamed} 个重名已自动加后缀`);
      if (parsed.warnings.length > 0) parts.push(parsed.warnings[0]);
      setNotice(parts.join('，'));
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入角色卡失败');
    }
  };

  const handleExportCard = async (char: Character, format: 'png' | 'json') => {
    setError(null);
    setNotice(null);
    const wb = char.worldbookId ? worldbooks.find((w) => w.id === char.worldbookId) : undefined;
    const safeName = (char.name || 'character').replace(/[\\/:*?"<>|]/g, '_');
    try {
      const blob =
        format === 'png'
          ? await exportTavernCardPng(char, wb)
          : new Blob([exportTavernCardJson(char, wb)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice(`已导出「${char.name}」为标准酒馆 ${format.toUpperCase()} 卡`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出角色卡失败');
    }
  };

  const openPortrait = (char: Character) => {
    setPortrait({
      prompt: buildImagePrompt({
        subject: {
          name: char.name,
          description: [char.appearance, char.tagline, char.personality]
            .filter(Boolean)
            .join('；'),
        },
        scene: '半身肖像立绘，四分之三侧脸，背景柔和虚化，神情与人物性格一致',
        stylePrompt: mediaConfig.image.stylePrompt,
      }),
      direct: () =>
        directPortrait({
          character: char,
          stylePrompt: mediaConfig.image.stylePrompt,
          apiConfig,
        }),
    });
  };

  /** 让软件按角色卡判断这个人该用什么声音，填进音色与演绎提示 */
  const inferVoice = async () => {
    if (!editing || voiceBusy) return;
    setVoiceBusy(true);
    setError(null);
    setNotice(null);
    try {
      const profile = await inferVoiceProfile(editing, apiConfig);
      setEditing({ ...editing, voice: profile.voice, voiceProfile: profile });
      setNotice(
        `已按角色卡推断：${profile.voice} · ${profile.speed.toFixed(2)}× · ${
          profile.source === 'llm' ? '模型判断' : '关键词兜底（模型没连上）'
        }`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '推断音色失败');
    } finally {
      setVoiceBusy(false);
    }
  };

  /* ── AI 生成角色 ─────────────────────────────────────── */
  if (showGenerate) {
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
            <WandSparkles className="h-4 w-4 text-accent" /> AI 生成角色
          </h3>
          <Button
            variant="ghost"
            size="xs"
            icon={<ArrowLeft className="h-3.5 w-3.5" />}
            onClick={() => {
              setShowGenerate(false);
              setError(null);
            }}
          >
            返回列表
          </Button>
        </div>

        <p className="text-[11px] leading-relaxed text-fg-muted">
          用一句话或几句话描述你想要的角色——外貌、身份、性格、说话方式、你们的关系都行。
          描述越具体，生成的角色越贴合。生成后可以逐项修改再保存。
        </p>

        <Field label="角色描述">
          <Textarea
            autoFocus
            rows={7}
            value={genDescription}
            onChange={(e) => setGenDescription(e.target.value)}
            placeholder={
              '例如：一个在废土上修机械的沉默少女，脸上总带着油污，嘴硬心软，看到流浪小动物会偷偷喂食，说话很短、喜欢用“啧”开头。她和我是旧识，第一次重逢是在暴雨里的加油站。'
            }
          />
        </Field>

        <div className="grid gap-2 text-[11px] text-fg-subtle sm:grid-cols-2">
          <div className="rounded-[var(--radius-control)] border border-line bg-raised p-2.5">
            <span className="text-fg">会生成</span>
            <div className="mt-1 leading-relaxed">
              姓名 · 头像 · 定位 · 性格 · 口吻 · 场景 · 开场白 · 对话示例
            </div>
          </div>
          <div className="rounded-[var(--radius-control)] border border-line bg-raised p-2.5">
            <span className="text-fg">立体感</span>
            <div className="mt-1 leading-relaxed">外在习惯 + 内心执念 + 一个缺点 + 反差记忆点</div>
          </div>
        </div>

        {error && <Alert tone="danger">{error}</Alert>}

        <div className="flex justify-end">
          <Button
            variant="primary"
            size="md"
            icon={<WandSparkles className="h-3.5 w-3.5" />}
            loading={genBusy}
            disabled={!genDescription.trim()}
            onClick={() => void handleGenerate()}
          >
            {genBusy ? '生成中…' : '生成角色'}
          </Button>
        </div>
      </div>
    );
  }

  /* ── 编辑角色卡 ───────────────────────────────────────── */
  if (editing) {
    const hasPortrait =
      editing.avatar.startsWith('data:') || editing.avatar.startsWith('http');
    return (
      <form onSubmit={handleSave} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-fg">
            {editing.origin === 'story' ? '完善剧情人物' : '编辑角色卡'}
          </h3>
          <Button variant="ghost" size="xs" onClick={() => setEditing(null)}>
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
                onClick={() => void handleComplete(editing)}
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
                onChange={(e) => setEditing({ ...editing, avatar: e.target.value })}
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
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          </Field>
        </div>

        <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-line bg-raised p-2.5 sm:flex-row sm:items-center sm:justify-between">
          <span className="min-w-0 text-[11px] leading-relaxed text-fg-muted">
            头像可以填 emoji / 图片 URL，也可以让 AI 按「外观」画一张立绘
          </span>
          <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
            {hasPortrait && (
              <Button size="xs" onClick={() => setEditing({ ...editing, avatar: '🌟' })}>
                清除图片
              </Button>
            )}
            <Button
              size="xs"
              variant="art"
              icon={<ImagePlus className="h-3.5 w-3.5" />}
              onClick={() => openPortrait(editing)}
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
            onChange={(e) => setEditing({ ...editing, tagline: e.target.value })}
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
            onChange={(e) => setEditing({ ...editing, appearance: e.target.value })}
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
              onClick={() => void inferVoice()}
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
            onChange={(e) => setEditing({ ...editing, voice: e.target.value })}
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
                setEditing({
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
            onChange={(e) => setEditing({ ...editing, worldbookId: e.target.value || undefined })}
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
            onChange={(e) => setEditing({ ...editing, personality: e.target.value })}
          />
        </Field>

        <Field label="说话风格与口癖">
          <Textarea
            rows={2}
            value={editing.speakingStyle}
            onChange={(e) => setEditing({ ...editing, speakingStyle: e.target.value })}
          />
        </Field>

        <Field label="当前剧情场景">
          <Textarea
            rows={3}
            value={editing.scenario}
            onChange={(e) => setEditing({ ...editing, scenario: e.target.value })}
          />
        </Field>

        <Field
          label="关系现状"
          hint="记录对 {{user}} 与其他在场人物的态度及信任变化；开启「自动优化角色卡」后也会随剧情自动更新。"
        >
          <Textarea
            rows={2}
            value={editing.relationships || ''}
            onChange={(e) => setEditing({ ...editing, relationships: e.target.value })}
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
                    onClick={() => setEditing({ ...editing, firstMessage: g })}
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
            onChange={(e) => setEditing({ ...editing, firstMessage: e.target.value })}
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
                    setEditing({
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
                    setEditing({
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
                onChange={(e) => setEditing({ ...editing, exampleDialogue: e.target.value })}
              />
            </Field>

            <Field
              label="系统提示追加（可选）"
              hint="会拼在系统消息里，优先级高于普通设置。用来固定叙述视角、人称、禁忌内容；SillyTavern 卡里的 system_prompt 会自动填到这里。"
            >
              <Textarea
                rows={3}
                value={editing.systemPrompt || ''}
                onChange={(e) => setEditing({ ...editing, systemPrompt: e.target.value })}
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
                onChange={(e) => setEditing({ ...editing, authorNote: e.target.value })}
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
                onChange={(e) => setEditing({ ...editing, bgmUrl: e.target.value })}
                placeholder="https://.../bgm.mp3"
              />
            </Field>
          </div>
        </details>

        {error && <Alert tone="danger">{error}</Alert>}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              icon={<Download className="h-3.5 w-3.5" />}
              onClick={() => void handleExportCard(editing, 'png')}
              title="导出为 SillyTavern V2/V3 兼容 PNG 角色卡"
            >
              导出酒馆 PNG
            </Button>
            <Button
              size="sm"
              onClick={() => void handleExportCard(editing, 'json')}
              title="导出为 SillyTavern V2 兼容 JSON 角色卡"
            >
              导出 JSON
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button size="md" onClick={() => setEditing(null)}>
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
            onClose={() => setPortrait(null)}
            onPick={(image) => {
              const existing = characters.find((c) => c.id === editing.id);
              if (existing) {
                upsertCharacter({ ...existing, avatar: image.url });
              }
              setEditing((prev) => (prev ? { ...prev, avatar: image.url } : prev));
              setPortrait(null);
              setNotice(existing ? '已替换角色头像' : '已生成头像，点击「保存角色卡」后生效');
            }}
          />
        )}
      </form>
    );
  }

  /* ── 角色列表 ─────────────────────────────────────────── */
  const renderRow = (c: Character) => (
    <div
      key={c.id}
      className="flex flex-col gap-2 rounded-xl border border-line bg-raised p-3 transition-colors hover:border-line-strong sm:flex-row sm:items-center sm:justify-between sm:gap-3"
    >
      <div
        onClick={() => setEditing(c)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setEditing(c);
          }
        }}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"
      >
        <span
          className={cn(
            'flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border text-xl',
            c.origin === 'story'
              ? 'border-success-line bg-success-soft'
              : 'border-accent-line bg-accent-soft'
          )}
        >
          <AvatarInline
            value={c.avatar}
            className="flex h-full w-full items-center justify-center text-xl object-cover"
          />
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 truncate text-sm font-medium text-fg">
            {c.name}
            {c.origin === 'story' && <Badge tone="success">剧情登场</Badge>}
            {c.cardRefine?.source?.startsWith('auto') && <Badge tone="info">已自动优化</Badge>}
          </span>
          <span className="block truncate text-xs text-fg-muted">
            {c.tagline || '点击编辑角色设定'}
          </span>
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-1.5 sm:shrink-0">
        <Button
          size="xs"
          variant="success"
          icon={<Sparkles className="h-3.5 w-3.5" />}
          loading={busyId === c.id}
          onClick={() => void handleComplete(c)}
          title="按角色卡与最近剧情优化这张角色卡（也可在设置里开启自动优化）"
        >
          {busyId === c.id ? '生成中' : '优化'}
        </Button>
        <Button
          size="xs"
          variant="accent-soft"
          icon={<MessageSquare className="h-3.5 w-3.5" />}
          onClick={() => {
            createSession({ characterId: c.id });
            onCloseModal();
          }}
          title="使用此角色开启新对话"
        >
          开聊
        </Button>
        <IconButton
          label="导出酒馆 PNG 卡"
          onClick={() => void handleExportCard(c, 'png')}
        >
          <Download className="h-4 w-4" />
        </IconButton>
        {characters.length > 1 && (
          <IconButton label="删除角色" onClick={() => deleteCharacter(c.id)}>
            <Trash2 className="h-4 w-4" />
          </IconButton>
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      <div
        data-setting-anchor="char-toolbar"
        className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          自定义角色性格、说话风格、初始场景与开场白；开启自动优化后会按新剧情微调角色卡
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.png,application/json,image/png"
            aria-label="导入角色卡文件"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <Button
            size="sm"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => importInputRef.current?.click()}
            title="导入酒馆角色卡 PNG（V2/V3）、角色 JSON（含 TavernAI）或整包备份"
          >
            导入
          </Button>
          <Button
            variant="art"
            size="sm"
            icon={<WandSparkles className="h-3.5 w-3.5" />}
            onClick={() => {
              setShowGenerate(true);
              setError(null);
              setNotice(null);
            }}
            title="用一句话描述，自动生成完整角色卡"
          >
            AI 生成
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={startNew}
          >
            新建角色
          </Button>
        </div>
      </div>

      {notice && <Alert tone="success">{notice}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}

      <div className="space-y-2">{manualChars.map(renderRow)}</div>

      {storyChars.length > 0 && (
        <div className="space-y-2 pt-1">
          <div className="flex items-center gap-1.5 text-[11px] text-success-fg">
            <Users className="h-3.5 w-3.5" />
            剧情中自动登场（{storyChars.length}）
            <span className="font-normal text-fg-subtle">
              · 聊天里出现新人物时会自动登记到这里
            </span>
          </div>
          {storyChars.map(renderRow)}
        </div>
      )}
    </div>
  );
};
