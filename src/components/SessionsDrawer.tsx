import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Download,
  Loader2,
  MessageSquarePlus,
  Package,
  Search,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  useAppActions,
  useAppEntities,
  useAppSessions,
} from '../store/useAppStore.ts';
import { downloadTextFile, safeFileName, sessionToMarkdown } from '../utils/exportMarkdown.ts';
// 只在导入导出时才用到：773 行的解析器不该进首屏主包，改成点击时再按需加载
import type { ParsedImport, StoryDraft } from '../utils/importAssets.ts';
import { latestSummaryOf, resolvedWorldbookId } from '../utils/sessionMemory.ts';
import { filterSessionsByQuery } from '../utils/chatSearch.ts';
import {
  formatSessionTimelineBadge,
  sortSessionsInGroup,
  type SessionGroupSortMode,
} from '../utils/sessionSort.ts';
import { CHAT_FIND_REQUEST_EVENT } from '../utils/workbenchEvents.ts';
import { AvatarInline } from './Avatar.tsx';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  EmptyState,
  Field,
  IconButton,
  Input,
  Select,
} from './ui/index.ts';
import { cn } from './ui/cn.ts';

interface SessionsPanelProps {
  /** 选中存档后的回调：抽屉模式下用来顺手关抽屉；常驻侧栏不用传 */
  onSessionPicked?: () => void;
  /** 常驻侧栏里没有「关闭」按钮 */
  showClose?: boolean;
  onClose?: () => void;
  /** 标题左侧插槽：宽屏常驻时放拖拽排序把手 */
  headerLeading?: React.ReactNode;
}

/**
 * 存档面板本体：当前存档配置 + 新建剧情 + 搜索 + 存档列表。
 * 窄屏塞进抽屉，宽屏（lg+）直接常驻在聊天左侧，同一份组件两种用法。
 */
export const SessionsPanel: React.FC<SessionsPanelProps> = React.memo(({
  onSessionPicked,
  showClose,
  onClose,
  headerLeading,
}) => {
  // 缩小订阅面：列表依赖存档切片，角色/世界书/面具来自实体切片，操作走稳定 actions
  const { sessions, activeSession } = useAppSessions();
  const { characters, personas, worldbooks, summaries } = useAppEntities();
  const {
    switchSession,
    createSession,
    deleteSession,
    importStory,
    importSessionBundle,
    updateSessionMeta,
  } = useAppActions();

  const [showNewChat, setShowNewChat] = useState(false);
  const [newChatWorldbookId, setNewChatWorldbookId] = useState('__inherit__');
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<SessionGroupSortMode>('recent');
  const [parsedBundle, setParsedBundle] = useState<ParsedImport | null>(null);
  const [includeAttachedAssets, setIncludeAttachedAssets] = useState(true);
  const [storyDrafts, setStoryDrafts] = useState<StoryDraft[]>([]);
  const [draftIndex, setDraftIndex] = useState(0);
  const [storyTitle, setStoryTitle] = useState('');
  const [storyCharacterId, setStoryCharacterId] = useState('');
  const [storyPersonaId, setStoryPersonaId] = useState('');
  const [storyWorldbookId, setStoryWorldbookId] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const draft = storyDrafts[draftIndex] ?? null;

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  // 标题 / 角色名之外也匹配消息正文；matchCounts 给「靠正文召回」的会话打徽标
  const { filtered, matchCounts } = useMemo(
    () =>
      filterSessionsByQuery(
        sessions,
        (id) => characters.find((c) => c.id === id)?.name,
        query
      ),
    [sessions, characters, query]
  );

  // 按世界观分组：存档标题不必改，列表直接显示「世界观 → 存档」的归属
  const groupedSessions = useMemo(() => {
    const groups = new Map<string, { name: string; items: typeof sessions }>();
    for (const s of filtered) {
      const bookId = resolvedWorldbookId(s, characters);
      const key = bookId || '__none__';
      const name = worldbooks.find((w) => w.id === bookId)?.name || '未绑定世界观';
      const group = groups.get(key) ?? { name, items: [] };
      group.items.push(s);
      groups.set(key, group);
    }
    return [...groups.values()]
      .sort((a, b) =>
        a.name === '未绑定世界观' ? 1 : b.name === '未绑定世界观' ? -1 : a.name.localeCompare(b.name)
      )
      .map((group) => ({ ...group, items: sortSessionsInGroup(group.items, sortMode) }));
  }, [filtered, characters, worldbooks, sortMode]);

  // 有任意存档设置了时间线锚点、或列表本身有多个存档时，才露出排序切换，避免旧档单一存档时被打扰
  const hasTimelineAnchor = useMemo(
    () =>
      sessions.some(
        (s) => typeof s.timelineOrder === 'number' && Number.isFinite(s.timelineOrder)
      ),
    [sessions]
  );

  const handleExportCurrent = () => {
    const character =
      characters.find((c) => c.id === activeSession.characterId) || characters[0];
    if (!character) return;
    const cast = (activeSession.castIds ?? [])
      .map((id) => characters.find((c) => c.id === id))
      .filter((c): c is NonNullable<typeof c> => !!c);
    const markdown = sessionToMarkdown({
      session: activeSession,
      character,
      personas,
      cast,
      summary: latestSummaryOf(summaries, activeSession.id)?.content,
    });
    downloadTextFile(`${safeFileName(activeSession.title)}.md`, markdown);
  };

  /** 导出完整存档包 JSON（含角色、配角、世界书、面具、长期摘要与变量） */
  const handleExportBundle = async () => {
    const { exportSessionBundleJson } = await import('../utils/importAssets.ts');
    const json = exportSessionBundleJson({
      session: activeSession,
      characters,
      worldbooks,
      personas,
      summaries,
    });
    downloadTextFile(`${safeFileName(activeSession.title)}.starlore.json`, json);
  };

  /** 一键导入：支持单存档整包 JSON、全量备份、剧情 JSON/Markdown、或带世界书的酒馆 PNG/JSON 卡 */
  const handleStoryFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportError(null);
    setImporting(true);
    try {
      const { parseImportFile } = await import('../utils/importAssets.ts');
      const parsed = await parseImportFile(file);
      const hasAssets =
        parsed.stories.length > 0 ||
        parsed.characters.length > 0 ||
        parsed.worldbooks.length > 0;
      if (!hasAssets) {
        setImportError(
          parsed.warnings.join('；') ||
            '没有在这个文件里找到可导入的存档、角色卡或世界书'
        );
        return;
      }
      const first = parsed.stories[0];
      setParsedBundle(parsed);
      setIncludeAttachedAssets(true);
      setStoryDrafts(parsed.stories);
      setDraftIndex(0);
      setStoryTitle(
        first?.title ||
          parsed.characters[0]?.name ||
          parsed.worldbooks[0]?.name ||
          '导入存档'
      );
      setStoryCharacterId(
        characters.find((c) => c.name === first?.sourceCharacterName)?.id ||
          activeSession.characterId ||
          characters[0]?.id ||
          ''
      );
      setStoryPersonaId(
        personas.find((p) => p.name === first?.sourcePersonaName)?.id ||
          activeSession.personaId ||
          personas[0]?.id ||
          ''
      );
      setStoryWorldbookId(
        worldbooks.find((w) => w.name === first?.sourceWorldbookName)?.id ||
          activeSession.worldbookId ||
          ''
      );
      setShowNewChat(false);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '读取存档文件失败');
    } finally {
      setImporting(false);
    }
  };

  const pickDraft = (index: number) => {
    const next = storyDrafts[index];
    if (!next) return;
    setDraftIndex(index);
    setStoryTitle(next.title);
    setStoryCharacterId(
      characters.find((c) => c.name === next.sourceCharacterName)?.id || storyCharacterId
    );
    setStoryWorldbookId(
      worldbooks.find((w) => w.name === next.sourceWorldbookName)?.id || storyWorldbookId
    );
  };

  const hasBundleAssets =
    !!parsedBundle &&
    (parsedBundle.characters.length > 0 || parsedBundle.worldbooks.length > 0);
  const showImportPreview = !!parsedBundle && (!!draft || hasBundleAssets);

  const confirmStoryImport = () => {
    if (!parsedBundle) return;
    if (includeAttachedAssets && hasBundleAssets) {
      importSessionBundle({
        parsed: parsedBundle,
        storyIndex: draftIndex,
        titleOverride: storyTitle.trim() || undefined,
        fallbackCharacterId: storyCharacterId || characters[0]?.id,
        fallbackPersonaId: storyPersonaId || personas[0]?.id,
        fallbackWorldbookId: storyWorldbookId || undefined,
      });
    } else if (draft) {
      importStory(
        { ...draft, title: storyTitle.trim() || draft.title },
        {
          characterId: storyCharacterId || characters[0]?.id,
          personaId: storyPersonaId || personas[0]?.id,
          worldbookId: storyWorldbookId || undefined,
        }
      );
    }
    setParsedBundle(null);
    setStoryDrafts([]);
    setImportError(null);
    onSessionPicked?.();
  };

  return (
    <div className="flex h-full w-full flex-col">
      <header
        className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 pb-3"
        style={{ paddingTop: 'max(0.75rem, var(--safe-top, env(safe-area-inset-top, 0px)))' }}
      >
        <h2 className="flex min-w-0 items-center gap-1 text-sm font-semibold text-fg">
          {headerLeading}
          <span className="truncate">剧情存档与分支</span>
        </h2>
        <div className="flex items-center gap-1">
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.png,.md,.markdown,.txt,.starlorepack,application/json,image/png,text/markdown,text/plain"
            onChange={(e) => void handleStoryFile(e)}
            className="hidden"
          />
          <IconButton
            label={importing ? '正在解析导入文件…' : '导入存档 / 角色卡 / 世界书（支持整包一步导入）'}
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
          >
            {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          </IconButton>
          <IconButton
            label="导出完整存档包（JSON，含角色+世界书+剧情+摘要）"
            onClick={handleExportBundle}
          >
            <Package className="h-4 w-4" />
          </IconButton>
          <IconButton label="导出当前剧情为 Markdown" onClick={handleExportCurrent}>
            <Download className="h-4 w-4" />
          </IconButton>
          {showClose && onClose && (
            <IconButton label="关闭存档面板" onClick={onClose}>
              <X className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      </header>

      {importError && !showImportPreview && (
        <div className="border-b border-line p-3">
          <Alert tone="danger">{importError}</Alert>
        </div>
      )}

      {/* 导入存档/整包预览 */}
      {showImportPreview && (
        <div className="space-y-2 border-b border-line bg-inset p-3">
          <div className="text-[11px] font-medium text-fg">
            {draft
              ? `导入存档预览 · ${draft.messages.length} 条消息`
              : '导入资产并新建存档'}
            {storyDrafts.length > 1 ? `（共 ${storyDrafts.length} 段）` : ''}
          </div>
          {hasBundleAssets && (
            <div className="space-y-1.5 rounded-lg border border-line bg-raised px-2.5 py-2 text-[11px] text-fg-muted">
              <div>
                随附资产：
                {[
                  parsedBundle.worldbooks.length > 0
                    ? `${parsedBundle.worldbooks.length} 本世界书`
                    : '',
                  parsedBundle.characters.length > 0
                    ? `${parsedBundle.characters.length} 个角色`
                    : '',
                  parsedBundle.personas && parsedBundle.personas.length > 0
                    ? `${parsedBundle.personas.length} 个面具`
                    : '',
                  draft?.summaries?.length
                    ? `${draft.summaries.length} 条摘要`
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              {draft && (
                <label className="flex items-center gap-1.5 text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeAttachedAssets}
                    onChange={(e) => setIncludeAttachedAssets(e.target.checked)}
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
            onChange={(e) => setStoryTitle(e.target.value)}
            placeholder="存档名称"
            aria-label="导入存档名称"
          />
          {(!includeAttachedAssets || !hasBundleAssets) && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="主角">
              <Select
                value={storyCharacterId}
                onChange={(e) => setStoryCharacterId(e.target.value)}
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
                onChange={(e) => setStoryPersonaId(e.target.value)}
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
                onChange={(e) => setStoryWorldbookId(e.target.value)}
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
            <Button
              size="xs"
              onClick={() => {
                setParsedBundle(null);
                setStoryDrafts([]);
              }}
            >
              取消
            </Button>
            <Button size="xs" variant="primary" onClick={confirmStoryImport}>
              {includeAttachedAssets && hasBundleAssets ? '一步导入整个存档' : '导入并打开'}
            </Button>
          </div>
        </div>
      )}

      {/* 当前存档配置 */}
      <div className="space-y-2 border-b border-line bg-raised/50 p-3">
        <div className="text-[11px] font-medium text-fg-muted">当前存档配置</div>
        <Input
          value={activeSession.title}
          onChange={(e) => updateSessionMeta(activeSession.id, { title: e.target.value })}
          placeholder="存档名称"
          aria-label="存档名称"
        />
        <div className="grid grid-cols-2 gap-2">
          <Field
            label={
              <span className="flex items-center gap-1">
                <User className="h-3 w-3" /> 我的身份
              </span>
            }
          >
            <Select
              value={activeSession.personaId}
              onChange={(e) => updateSessionMeta(activeSession.id, { personaId: e.target.value })}
              aria-label="我的身份"
            >
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.avatar} {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={
              <span className="flex items-center gap-1">
                <BookOpen className="h-3 w-3" /> 绑定世界书
              </span>
            }
          >
            <Select
              value={activeSession.worldbookId || ''}
              onChange={(e) =>
                updateSessionMeta(activeSession.id, {
                  worldbookId: e.target.value || undefined,
                })
              }
              aria-label="绑定世界书"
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
      </div>

      {/* 新建剧情 */}
      <div className="p-3 pb-2">
        <Button
          variant="primary"
          size="md"
          className="w-full"
          icon={<MessageSquarePlus className="h-4 w-4" />}
          onClick={() => setShowNewChat((v) => !v)}
        >
          开启新剧情存档
        </Button>

        {showNewChat && (
          <div className="mt-2 max-h-64 space-y-2 overflow-y-auto rounded-xl border border-line bg-inset p-2">
            <Field label="归属世界观" hint="同一个世界观下的存档可以互相传递剧情记忆（在剧情记忆里开启）">
              <Select
                value={newChatWorldbookId}
                onChange={(e) => setNewChatWorldbookId(e.target.value)}
              >
                <option value="__inherit__">继承角色默认（推荐）</option>
                <option value="">不绑定世界观</option>
                {worldbooks.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="px-1 text-[11px] text-fg-muted">选择角色开始：</div>
            {characters.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  createSession({
                    characterId: c.id,
                    worldbookId:
                      newChatWorldbookId === '__inherit__' ? undefined : newChatWorldbookId,
                  });
                  setShowNewChat(false);
                  onSessionPicked?.();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover cursor-pointer"
              >
                <AvatarInline
                  value={c.avatar}
                  className="flex h-5 w-5 items-center justify-center text-base leading-none"
                />
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium text-fg">{c.name}</span>
                  <span className="block truncate text-[11px] text-fg-subtle">{c.tagline}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 搜索 */}
      <div className="px-3 pt-1">
        <div className="flex items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-inset px-2 py-1.5 transition-colors focus-within:border-accent">
          <Search className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索存档名 / 角色 / 消息内容"
            aria-label="搜索存档"
            className="h-6 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-subtle outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="text-fg-subtle hover:text-fg cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* 排序切换：默认「最近」；存在时间线锚点或多个存档时提供「时间线」先后视图 */}
      {(hasTimelineAnchor || sessions.length > 1) && (
        <div className="flex items-center justify-end px-3 pt-1.5">
          <div
            role="group"
            aria-label="存档排序方式"
            className="flex rounded-full border border-line bg-inset p-0.5 text-[11px]"
          >
            {(
              [
                { mode: 'recent', label: '最近' },
                { mode: 'timeline', label: '时间线' },
              ] as const
            ).map(({ mode, label }) => (
              <button
                key={mode}
                type="button"
                aria-pressed={sortMode === mode}
                onClick={() => setSortMode(mode)}
                className={cn(
                  'cursor-pointer rounded-full px-2 py-0.5 transition-colors',
                  sortMode === mode
                    ? 'bg-raised font-medium text-fg'
                    : 'text-fg-subtle hover:text-fg'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 存档列表 */}
      <div className="flex-1 space-y-1.5 overflow-y-auto px-3 pb-4 pt-2">
        {filtered.length === 0 && (
          <EmptyState
            title={query ? `没有匹配「${query}」的存档` : '还没有任何存档'}
            hint={query ? '换个关键词试试，或者清空搜索看全部。' : '点上方「开启新剧情存档」挑一个角色开始。'}
          />
        )}
        {groupedSessions.map((group) => (
          <div key={group.name} className="space-y-1.5">
            <div className="flex items-center gap-1.5 px-1 pt-2 text-[11px] text-fg-muted">
              <BookOpen className="h-3 w-3 shrink-0" />
              <span className="truncate">{group.name}</span>
              <span className="text-fg-subtle">（{group.items.length}）</span>
            </div>
            {group.items.map((s) => {
              const char = characters.find((c) => c.id === s.characterId);
              const isActive = s.id === activeSession.id;
              const msgHitCount = matchCounts.get(s.id) ?? 0;
              const timelineBadge = formatSessionTimelineBadge(s);
              return (
                <div
                  key={s.id}
                  onClick={() => {
                    switchSession(s.id);
                    // 靠消息正文召回的会话：带搜索词跳进去，并直接打开当前存档查找栏
                    if (query.trim() && msgHitCount > 0) {
                      window.dispatchEvent(
                        new CustomEvent(CHAT_FIND_REQUEST_EVENT, { detail: query.trim() })
                      );
                    }
                    onSessionPicked?.();
                  }}
                  className={cn(
                    'group flex cursor-pointer items-center justify-between gap-2 rounded-xl border p-2.5 transition-colors',
                    isActive
                      ? 'border-accent-line bg-accent-soft'
                      : 'border-transparent bg-raised/40 hover:bg-hover'
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <AvatarInline
                      value={char?.avatar || '✨'}
                      className="flex h-6 w-6 items-center justify-center text-lg leading-none"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-fg">{s.title}</div>
                      <div
                        className={cn(
                          'truncate text-[11px] tabular-nums',
                          isActive ? 'text-fg-muted' : 'text-fg-subtle'
                        )}
                      >
                        {s.messages.length} 条消息
                        {msgHitCount > 0 && (
                          <span className="text-warn-fg"> · {msgHitCount} 处命中</span>
                        )}
                        {' · '}
                        {new Date(s.updatedAt).toLocaleDateString()}
                      </div>
                    </div>
                  </div>
                  {timelineBadge && (
                    <Badge tone="info" className="max-w-[6.5rem] truncate">
                      {timelineBadge}
                    </Badge>
                  )}
                  <IconButton
                    size="icon-sm"
                    variant={confirmDeleteId === s.id ? 'danger' : 'ghost'}
                    label={confirmDeleteId === s.id ? '再点一次确认删除存档' : '删除存档'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirmDeleteId === s.id) {
                        setConfirmDeleteId(null);
                        deleteSession(s.id);
                      } else {
                        setConfirmDeleteId(s.id);
                      }
                    }}
                    className={cn(
                      'transition-opacity',
                      confirmDeleteId === s.id
                        ? 'opacity-100'
                        : 'opacity-70 sm:opacity-0 sm:group-hover:opacity-100'
                    )}
                  >
                    {confirmDeleteId === s.id ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </IconButton>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
});

/** 窄屏用的抽屉外壳；宽屏由 App 直接渲染 SessionsPanel */
export const SessionsDrawer: React.FC<{ open: boolean; onClose: () => void }> = ({
  open,
  onClose,
}) => (
  <Drawer
    open={open}
    onClose={onClose}
    hideHeader
    widthClass="w-[88vw] max-w-xs"
    bodyClassName="flex flex-col p-0"
  >
    <SessionsPanel showClose onClose={onClose} onSessionPicked={onClose} />
  </Drawer>
);
