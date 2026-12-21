import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ImagePlus,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Users,
  WandSparkles,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { uid } from '../../utils/id.ts';
import { parseImportFile } from '../../utils/importAssets.ts';
import { buildImagePrompt } from '../../utils/mediaClient.ts';
import type { SceneDirection } from '../../utils/mediaDirector.ts';
import {
  directPersonaPortrait,
  generatePersonaFromDescription,
  refinePersonaNotes,
} from '../../utils/personaAi.ts';
import { cardBaseline, isRealDialogue } from '../../utils/cardRefineState.ts';
import { AvatarInline } from '../Avatar.tsx';
import { ImageStudio } from '../ImageStudio.tsx';
import { Alert, Badge, Button, Field, IconButton, Input, SectionCard, Textarea } from '../ui/index.ts';
import { cn } from '../ui/cn.ts';
import type { UserPersona } from '../../types/index.ts';

const SCENE_MODES = [
  {
    key: 'multi' as const,
    label: '多人同场',
    desc: '所有面具的发言都进上下文，按发言人区分',
  },
  {
    key: 'solo' as const,
    label: '单线隔离',
    desc: '只有当前面具的发言进上下文，旧发言只显示',
  },
];

function uniquePersonaName(base: string, existingNames: Set<string>): string {
  const clean = base.trim() || '导入面具';
  if (!existingNames.has(clean)) {
    existingNames.add(clean);
    return clean;
  }
  let idx = 2;
  while (existingNames.has(`${clean} (${idx})`)) idx += 1;
  const next = `${clean} (${idx})`;
  existingNames.add(next);
  return next;
}

export const PersonasPanel: React.FC = () => {
  const {
    personas,
    activeSession,
    sessions,
    apiConfig,
    mediaConfig,
    upsertPersona,
    deletePersona,
    updateSessionMeta,
  } = useAppStore();

  const [editing, setEditing] = useState<UserPersona | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showGenerate, setShowGenerate] = useState(false);
  const [genDescription, setGenDescription] = useState('');
  const [genBusy, setGenBusy] = useState(false);
  const [portrait, setPortrait] = useState<{
    prompt: string;
    direct: () => Promise<SceneDirection>;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  const sceneMode = activeSession.sceneMode ?? 'multi';

  const startNew = () => {
    setError(null);
    setNotice(null);
    setEditing({
      id: uid('persona'),
      name: '新身份',
      avatar: '🎭',
      description: '',
    });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.name.trim()) return;
    upsertPersona({
      ...editing,
      name: editing.name.trim(),
      aiNotes: editing.aiNotes?.trim() || undefined,
    });
    setEditing(null);
  };

  const openPortrait = (persona: UserPersona) => {
    setPortrait({
      prompt: buildImagePrompt({
        subject: {
          name: persona.name,
          description: [persona.description, persona.aiNotes].filter(Boolean).join('；'),
        },
        scene: '半身肖像立绘，四分之三侧脸，背景柔和虚化，神情自然贴合身份气质',
        stylePrompt: mediaConfig.image.stylePrompt,
      }),
      direct: () =>
        directPersonaPortrait({
          persona,
          stylePrompt: mediaConfig.image.stylePrompt,
          apiConfig,
        }),
    });
  };

  /**
   * 优化面具：绝对不改动 persona.name 与 persona.description（用户输入），
   * 只生成/更新独立的补充档案 aiNotes。
   */
  const handleOptimize = async (p: UserPersona, inEditor = false) => {
    if (busyId) return;
    if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) {
      setError('还没配置模型：先在「设置 → 模型与引擎 → 接口与模型」里连上本地服务或填入 API Key');
      return;
    }
    setBusyId(p.id);
    setError(null);
    setNotice(null);
    setImporting(true);
    try {
      const targetSession =
        activeSession.personaId === p.id
          ? activeSession
          : sessions.find((s) => s.personaId === p.id) ?? activeSession;
      const context = (targetSession?.messages ?? []).filter(isRealDialogue).slice(-20);
      const { aiNotes } = await refinePersonaNotes({
        persona: p,
        apiConfig,
        newMessages: context,
        session: targetSession,
      });
      if (!aiNotes) {
        setNotice('当前没有需要补充的新细节（你的原始设定保持不变）');
        return;
      }
      const nextMeta = {
        ...cardBaseline(targetSession),
        lastRefinedAt: Date.now(),
        source: 'manual' as const,
      };
      if (inEditor) {
        setEditing((prev) =>
          prev && prev.id === p.id ? { ...prev, aiNotes, refineMeta: nextMeta } : prev
        );
        setNotice('已更新「AI 补充档案」（上方你的原始设定完全未动，记得保存）');
      } else {
        upsertPersona({
          ...p,
          aiNotes,
          refineMeta: nextMeta,
        });
        setNotice(`已为「${p.name}」补充 AI 剧情档案（原始设定保持不变）`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '优化面具失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerate = async () => {
    const desc = genDescription.trim();
    if (!desc || genBusy) return;
    if (!apiConfig.model.trim() && !apiConfig.apiKey.trim()) {
      setError('还没配置模型：先在「设置 → 模型与引擎 → 接口与模型」里连上本地服务或填入 API Key');
      return;
    }
    setGenBusy(true);
    setError(null);
    setNotice(null);
    setImporting(true);
    try {
      const generated = await generatePersonaFromDescription(desc, apiConfig);
      setEditing({
        id: uid('persona'),
        name: generated.name,
        avatar: generated.avatar,
        description: generated.description,
      });
      setShowGenerate(false);
      setGenDescription('');
      setNotice('已根据描述生成面具草稿，可检查微调后保存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成面具失败');
    } finally {
      setGenBusy(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    setImporting(true);
    try {
      const parsed = await parseImportFile(file);
      const existingNames = new Set(personas.map((p) => p.name));
      const toImport: UserPersona[] = [];

      if (parsed.personas && parsed.personas.length > 0) {
        for (const p of parsed.personas) {
          toImport.push({
            ...p,
            id: uid('persona'),
            name: uniquePersonaName(p.name, existingNames),
          });
        }
      } else if (parsed.characters.length > 0) {
        // 也支持把酒馆 PNG/JSON 角色卡直接作为「我」的面具导入
        for (const c of parsed.characters) {
          const desc = [
            c.tagline && `定位：${c.tagline}`,
            c.appearance && `外貌：${c.appearance}`,
            c.personality && `性格与背景：${c.personality}`,
            c.speakingStyle && `说话习惯：${c.speakingStyle}`,
          ]
            .filter(Boolean)
            .join('\n');
          toImport.push({
            id: uid('persona'),
            name: uniquePersonaName(c.name, existingNames),
            avatar: c.avatar || '🎭',
            description: desc || c.scenario || '',
          });
        }
      } else if (file.name.toLowerCase().endsWith('.json')) {
        // 兜底：识别单张或数组形式的面具 JSON（{ name, avatar?, description? }）
        const text = await file.text();
        const raw = JSON.parse(text) as unknown;
        const list = Array.isArray(raw) ? raw : [raw];
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const name = typeof rec.name === 'string' ? rec.name.trim() : '';
          if (!name) continue;
          const desc =
            typeof rec.description === 'string'
              ? rec.description
              : typeof rec.persona === 'string'
                ? rec.persona
                : '';
          toImport.push({
            id: uid('persona'),
            name: uniquePersonaName(name, existingNames),
            avatar: typeof rec.avatar === 'string' && rec.avatar.trim() ? rec.avatar : '🎭',
            description: desc,
            aiNotes: typeof rec.aiNotes === 'string' && rec.aiNotes.trim() ? rec.aiNotes : undefined,
          });
        }
      }

      if (toImport.length === 0) {
        setError(
          parsed.warnings.join('；') ||
            '没有在这个文件里找到面具（支持面具 JSON、整包备份或酒馆 PNG/JSON 角色卡）'
        );
        return;
      }

      for (const p of toImport) {
        upsertPersona(p);
      }
      setNotice(`已导入 ${toImport.length} 个身份面具`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入面具失败');
    } finally {
      setImporting(false);
    }
  };

  if (editing) {
    const hasPortrait =
      editing.avatar.startsWith('data:') || editing.avatar.startsWith('http');
    const isExisting = personas.some((p) => p.id === editing.id);

    return (
      <form onSubmit={handleSave} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">编辑用户身份面具</h3>
            {editing.aiNotes?.trim() && <Badge tone="info">含 AI 补充</Badge>}
          </div>
          <Button variant="ghost" size="xs" onClick={() => setEditing(null)}>
            返回列表
          </Button>
        </div>

        {error && <Alert tone="danger">{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        <div className="grid grid-cols-4 gap-2">
          <Field label="头像" className="col-span-1">
            <div className="flex items-center gap-1.5">
              <AvatarInline
                value={editing.avatar || '🎭'}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line bg-inset text-xl leading-none"
              />
              <Input
                type="text"
                value={hasPortrait ? '' : editing.avatar}
                onChange={(e) => setEditing({ ...editing, avatar: e.target.value })}
                placeholder={hasPortrait ? 'AI 画像' : '🎭'}
                className="text-center text-base"
              />
            </div>
          </Field>
          <Field label="我的名称 / 称呼 *" className="col-span-3">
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
            头像可以填 emoji / 图片 URL，也可以让 AI 按面具设定画一张立绘
          </span>
          <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
            {hasPortrait && (
              <Button size="xs" onClick={() => setEditing({ ...editing, avatar: '🎭' })}>
                清除图片
              </Button>
            )}
            <Button
              size="xs"
              variant="art"
              icon={<ImagePlus className="h-3.5 w-3.5" />}
              onClick={() => openPortrait(editing)}
              title="按面具设定生成一张头像立绘"
            >
              AI 画像
            </Button>
          </div>
        </div>

        <Field
          label="身份设定（你的原始输入，AI 绝不改动）"
          hint="这里由你完全掌控，无论是手动还是自动优化，都不会修改或覆盖此栏内容。"
        >
          <Textarea
            rows={4}
            value={editing.description}
            onChange={(e) => setEditing({ ...editing, description: e.target.value })}
            placeholder="例如：一名刚觉醒的引潮者，性格沉稳，随身带着一只作为锚定物的旧怀表..."
          />
        </Field>

        <Field
          label="AI 剧情补充档案（可选，独立于你的设定）"
          aside={
            <div className="flex items-center gap-1.5">
              {editing.aiNotes?.trim() && (
                <Button
                  size="xs"
                  onClick={() => setEditing({ ...editing, aiNotes: '' })}
                  title="清空 AI 补充内容"
                >
                  清空
                </Button>
              )}
              <Button
                size="xs"
                variant="accent-soft"
                icon={
                  busyId === editing.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )
                }
                disabled={busyId !== null}
                onClick={() => void handleOptimize(editing, true)}
                title="结合原始设定与近期剧情，仅在此栏补充状态与细节，不改动上方原始输入"
              >
                {busyId === editing.id ? '生成中…' : 'AI 优化'}
              </Button>
            </div>
          }
          hint="开启「自动优化角色卡」后，也会把剧情中新出现的随身物、处境或关系变化补充在这里。"
        >
          <Textarea
            rows={3}
            value={editing.aiNotes ?? ''}
            onChange={(e) => setEditing({ ...editing, aiNotes: e.target.value })}
            placeholder="点击右上角「AI 优化」自动补充，或留空不使用"
          />
        </Field>

        <div className="flex justify-end gap-2 pt-2">
          <Button size="md" onClick={() => setEditing(null)}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="md" icon={<Save className="h-3.5 w-3.5" />}>
            保存面具
          </Button>
        </div>

        {portrait && (
          <ImageStudio
            open
            title={`为「${editing.name}」画一张头像`}
            hint="AI 会先按面具设定写一版提示词；点「用这张」会立即替换头像。"
            initialPrompt={portrait.prompt}
            initialSize="832x1216"
            direct={portrait.direct}
            directLabel="重新构思"
            onClose={() => setPortrait(null)}
            onPick={(image) => {
              const existing = isExisting ? personas.find((p) => p.id === editing.id) : undefined;
              if (existing) {
                upsertPersona({ ...existing, avatar: image.url });
              }
              setEditing((prev) => (prev ? { ...prev, avatar: image.url } : prev));
              setPortrait(null);
              setNotice(existing ? '已替换面具头像' : '已生成头像，点击「保存面具」后生效');
            }}
          />
        )}
      </form>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          定义「我」在剧情中的名称与身份，AI 会据此调整称呼与互动方式
        </p>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 self-start">
          <input
            ref={importInputRef}
            type="file"
            accept=".png,.json,image/png,application/json"
            className="hidden"
            onChange={(e) => void handleImportFile(e)}
            aria-label="导入面具文件"
          />
          <Button
            size="sm"
            loading={importing}
            icon={importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            onClick={() => importInputRef.current?.click()}
            title="导入面具 JSON、整包备份或酒馆 PNG/JSON 角色卡作为面具"
          >
            {importing ? '解析中…' : '导入'}
          </Button>
          <Button
            size="sm"
            variant="accent-soft"
            icon={<WandSparkles className="h-3.5 w-3.5" />}
            onClick={() => {
              setError(null);
              setNotice(null);
              setShowGenerate((v) => !v);
            }}
            title="用一句话描述，自动生成面具草稿"
          >
            AI 生成
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={startNew}
          >
            新建面具
          </Button>
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}

      {showGenerate && (
        <SectionCard
          title="AI 生成面具"
          icon={<WandSparkles className="h-3.5 w-3.5 text-accent" />}
          aside={
            <Button size="xs" variant="ghost" onClick={() => setShowGenerate(false)}>
              收起
            </Button>
          }
          bodyClassName="space-y-2.5"
        >
          <Textarea
            rows={3}
            value={genDescription}
            onChange={(e) => setGenDescription(e.target.value)}
            placeholder="描述你想扮演的身份，例如：一名流浪星际的维修工，嘴硬心软，随身带着一只磨损的工具箱……"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-fg-subtle">
              生成后会落入编辑框，你可以逐字修改后再保存
            </span>
            <Button
              size="sm"
              variant="primary"
              icon={
                genBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <WandSparkles className="h-3.5 w-3.5" />
                )
              }
              disabled={genBusy || !genDescription.trim()}
              onClick={() => void handleGenerate()}
            >
              {genBusy ? '生成中…' : '生成面具'}
            </Button>
          </div>
        </SectionCard>
      )}

      <SectionCard
        title="本存档的场景模式"
        icon={<Users className="h-3.5 w-3.5 text-accent" />}
        aside={
          <span className="text-[11px] text-fg-subtle">
            {sceneMode === 'multi' ? '适合多人在场' : '适合单人时间线'}
          </span>
        }
        bodyClassName="grid gap-2 sm:grid-cols-2"
      >
        {SCENE_MODES.map((opt) => {
          const active = sceneMode === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() => updateSessionMeta(activeSession.id, { sceneMode: opt.key })}
              aria-pressed={active}
              className={cn(
                'flex h-full w-full flex-col items-start justify-start rounded-[var(--radius-control)] border p-2.5 text-left transition-colors cursor-pointer',
                active
                  ? 'border-accent-line bg-accent-soft'
                  : 'border-line bg-inset hover:border-line-strong'
              )}
            >
              <div className="flex items-center gap-1 text-xs font-medium text-fg">
                {active && <Check className="h-3 w-3 text-accent" />}
                {opt.label}
              </div>
              <div className="mt-1 text-[11px] leading-snug text-fg-muted">{opt.desc}</div>
            </button>
          );
        })}
      </SectionCard>

      <div className="space-y-2">
        {personas.map((p) => {
          const isActive = activeSession.personaId === p.id;
          return (
            <div
              key={p.id}
              className={cn(
                'flex flex-col gap-2 rounded-xl border p-3 transition-colors sm:flex-row sm:items-center sm:justify-between sm:gap-3',
                isActive ? 'border-accent-line bg-accent-soft' : 'border-line bg-raised'
              )}
            >
              <div
                onClick={() => setEditing(p)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setEditing(p);
                  }
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"
              >
                <AvatarInline
                  value={p.avatar || '🎭'}
                  className="flex h-8 w-8 shrink-0 items-center justify-center text-xl leading-none"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-fg">{p.name}</span>
                    {p.aiNotes?.trim() && <Badge tone="info">含 AI 补充</Badge>}
                  </div>
                  <div className="truncate text-xs text-fg-muted">
                    {p.description || '点击编辑身份描述'}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5 self-end sm:self-center">
                <Button
                  size="xs"
                  variant="accent-soft"
                  icon={
                    busyId === p.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )
                  }
                  disabled={busyId !== null}
                  onClick={() => void handleOptimize(p, false)}
                  title="仅更新独立的「AI 补充档案」，绝不改动你的原始设定"
                >
                  {busyId === p.id ? '生成中' : '优化'}
                </Button>
                <Button
                  size="xs"
                  variant={isActive ? 'primary' : 'secondary'}
                  icon={isActive ? <Check className="h-3.5 w-3.5" /> : undefined}
                  onClick={() => updateSessionMeta(activeSession.id, { personaId: p.id })}
                >
                  {isActive ? '当前使用' : '切换'}
                </Button>
                {personas.length > 1 && (
                  <IconButton
                    variant={confirmDeleteId === p.id ? 'danger' : 'ghost'}
                    label={confirmDeleteId === p.id ? '再点一次确认删除面具' : '删除面具'}
                    onClick={() => {
                      if (confirmDeleteId === p.id) {
                        setConfirmDeleteId(null);
                        deletePersona(p.id);
                      } else {
                        setConfirmDeleteId(p.id);
                      }
                    }}
                  >
                    {confirmDeleteId === p.id ? (
                      <Check className="h-4 w-4" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                  </IconButton>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
