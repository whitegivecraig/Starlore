import React, { useMemo, useState } from 'react';
import { BookOpen, Compass, Download, Globe, MessageSquare, ShieldCheck } from 'lucide-react';
import { STARTER_PACKS } from '../data/starterPacks.ts';
import { useAppStore } from '../store/useAppStore.ts';
import {
  parseDiscoverFeedJson,
  toImportedCharacter,
  type DiscoverCardItem,
} from '../utils/discoverFeed.ts';
import { Alert, Badge, Button, Input, Modal, Textarea } from './ui/index.ts';

interface DiscoverModalProps {
  open: boolean;
  onClose: () => void;
  onImportedAndChat?: () => void;
}

export const DiscoverModal: React.FC<DiscoverModalProps> = ({
  open,
  onClose,
  onImportedAndChat,
}) => {
  const { characters, importCharacters, createSession } = useAppStore();
  const [tab, setTab] = useState<'starter' | 'feed'>('starter');
  const [selectedTag, setSelectedTag] = useState<string>('全部');
  const [feedUrl, setFeedUrl] = useState('');
  const [feedRawJson, setFeedRawJson] = useState('');
  const [feedItems, setFeedItems] = useState<DiscoverCardItem[]>([]);
  const [feedMeta, setFeedMeta] = useState<{ name: string; license: string } | null>(null);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const allTags = useMemo(() => {
    const set = new Set<string>(['全部']);
    for (const item of STARTER_PACKS) {
      for (const t of item.tags) set.add(t);
    }
    return Array.from(set);
  }, []);

  const visibleStarter = useMemo(() => {
    if (selectedTag === '全部') return STARTER_PACKS;
    return STARTER_PACKS.filter((item) => item.tags.includes(selectedTag));
  }, [selectedTag]);

  const existingNames = useMemo(
    () => new Set(characters.map((c) => c.name.trim())),
    [characters]
  );

  const handleImportItem = (item: DiscoverCardItem, startChat = false) => {
    setError(null);
    const char = toImportedCharacter(item);
    const { added, worldbooks } = importCharacters([char]);
    const wbMsg = worldbooks > 0 ? `（含配套世界书「${char.attachWorldbook?.name}」）` : '';
    if (startChat) {
      createSession({ characterId: char.id });
      onImportedAndChat?.();
      onClose();
      return;
    }
    setNotice(`已导入「${item.name}」${wbMsg}（共新增 ${added} 张角色卡）`);
  };

  const handleLoadFeedUrl = async () => {
    const url = feedUrl.trim();
    if (!url || loadingFeed) return;
    setLoadingFeed(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`拉取订阅源失败（HTTP ${res.status}）`);
      const text = await res.text();
      const feed = parseDiscoverFeedJson(text);
      setFeedItems(feed.items);
      setFeedMeta({ name: feed.name, license: feed.license });
      if (feed.items.length === 0) {
        setError('订阅源里没有可识别的角色条目');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载订阅源失败');
    } finally {
      setLoadingFeed(false);
    }
  };

  const handleParseRawJson = () => {
    const text = feedRawJson.trim();
    if (!text) return;
    setError(null);
    setNotice(null);
    try {
      const feed = parseDiscoverFeedJson(text);
      setFeedItems(feed.items);
      setFeedMeta({ name: feed.name, license: feed.license });
      if (feed.items.length === 0) {
        setError('JSON 中没有可识别的角色条目');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析 JSON 失败');
    }
  };

  const renderCard = (item: DiscoverCardItem) => {
    const importedBefore = existingNames.has(item.name);
    return (
      <div
        key={item.id}
        className="space-y-2 rounded-xl border border-line bg-raised p-3"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-accent-line bg-accent-soft text-xl">
              {item.avatar}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold text-fg">{item.name}</span>
                <Badge tone="info">{item.license}</Badge>
                {item.worldbook && <Badge tone="success">附带世界书</Badge>}
                {importedBefore && <Badge tone="neutral">本地已有同名</Badge>}
              </div>
              <p className="truncate text-xs text-fg-muted">{item.tagline}</p>
            </div>
          </div>
        </div>

        <p className="line-clamp-2 text-[11px] leading-relaxed text-fg-muted">
          {item.personality}
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap gap-1">
            {item.tags.map((t) => (
              <span
                key={t}
                className="rounded-md bg-inset px-1.5 py-0.5 text-[10px] text-fg-subtle"
              >
                {t}
              </span>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              icon={<Download className="h-3.5 w-3.5" />}
              onClick={() => handleImportItem(item, false)}
            >
              导入
            </Button>
            <Button
              size="xs"
              variant="primary"
              icon={<MessageSquare className="h-3.5 w-3.5" />}
              onClick={() => handleImportItem(item, true)}
            >
              导入并开聊
            </Button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      z={70}
      maxWidthClass="max-w-2xl"
      icon={<Compass className="h-4 w-4 text-accent" />}
      title="原创示例与自建订阅源"
      subtitle="内置 MIT 原创示范剧本，或加载你自己的开源 JSON 订阅源"
    >
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 border-b border-line pb-2">
          <Button
            size="sm"
            variant={tab === 'starter' ? 'primary' : 'ghost'}
            icon={<BookOpen className="h-3.5 w-3.5" />}
            onClick={() => {
              setTab('starter');
              setError(null);
            }}
          >
            内置原创示例（MIT）
          </Button>
          <Button
            size="sm"
            variant={tab === 'feed' ? 'primary' : 'ghost'}
            icon={<Globe className="h-3.5 w-3.5" />}
            onClick={() => {
              setTab('feed');
              setError(null);
            }}
          >
            自建 / 订阅源（BYO）
          </Button>
        </div>

        {notice && <Alert tone="success">{notice}</Alert>}
        {error && <Alert tone="danger">{error}</Alert>}

        {tab === 'starter' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag(tag)}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] cursor-pointer border transition ${
                    selectedTag === tag
                      ? 'border-accent bg-accent-soft text-accent'
                      : 'border-line bg-raised text-fg-muted hover:text-fg'
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>

            <div className="space-y-2">{visibleStarter.map(renderCard)}</div>
          </div>
        ) : (
          <div className="space-y-3">
            <Alert tone="info" icon={<ShieldCheck className="h-4 w-4" />}>
              星语剧场不托管也不内置第三方角色库。请仅加载您自建或确认采用 CC0 / CC-BY / MIT
              等合法开源授权的静态 JSON 清单，内容版权由清单提供方与使用者自行确认。
            </Alert>

            <div className="flex gap-2">
              <Input
                type="url"
                value={feedUrl}
                onChange={(e) => setFeedUrl(e.target.value)}
                placeholder="https://example.com/starlore-feed.json"
              />
              <Button
                variant="primary"
                size="sm"
                loading={loadingFeed}
                disabled={!feedUrl.trim()}
                onClick={() => void handleLoadFeedUrl()}
              >
                拉取
              </Button>
            </div>

            <details className="rounded-xl border border-line bg-inset/50 px-3 py-2">
              <summary className="cursor-pointer text-[11px] text-fg-muted">
                或直接粘贴订阅源 JSON（支持本地离线解析）
              </summary>
              <div className="mt-2 space-y-2">
                <Textarea
                  rows={4}
                  value={feedRawJson}
                  onChange={(e) => setFeedRawJson(e.target.value)}
                  placeholder='{"name":"我的示例源","license":"CC0-1.0","items":[{"name":"角色名","personality":"...","firstMessage":"..."}]}'
                />
                <div className="flex justify-end">
                  <Button size="xs" onClick={handleParseRawJson} disabled={!feedRawJson.trim()}>
                    解析 JSON
                  </Button>
                </div>
              </div>
            </details>

            {feedMeta && (
              <div className="flex items-center justify-between text-xs text-fg-muted">
                <span>来源：{feedMeta.name}</span>
                <span>声明协议：{feedMeta.license}</span>
              </div>
            )}

            {feedItems.length > 0 && (
              <div className="space-y-2">{feedItems.map(renderCard)}</div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
