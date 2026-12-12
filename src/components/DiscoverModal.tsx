import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Compass,
  Download,
  Globe,
  MessageSquare,
  Package,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { STARTER_PACKS } from '../data/starterPacks.ts';
import { SAMPLE_MODULE_PACKS } from '../data/sampleModulePacks.ts';
import { useAppStore } from '../store/useAppStore.ts';
import type { TrpgRulePreset } from '../types/index.ts';
import {
  annotatePackIndex,
  buildHardwarePresetPatch,
  HARDWARE_PRESETS,
  parseDiscoverFeedJson,
  readInstalledPackVersions,
  recordInstalledPackVersion,
  resolveHardwarePreset,
  toImportedCharacter,
  type DiscoverCardItem,
  type DiscoverPackItem,
  type HardwarePresetId,
  type PackUpdateState,
} from '../utils/discoverFeed.ts';
import { parseStarlorePack } from '../utils/starlorePack.ts';
import { normalizePlotPlan } from '../utils/plotPlan.ts';
import { applyUiSkin, type UiSkinId } from '../utils/uiSkins.ts';
import { Alert, Badge, Button, Input, Modal, Textarea } from './ui/index.ts';

interface DiscoverModalProps {
  open: boolean;
  onClose: () => void;
  onImportedAndChat?: () => void;
}

/** 工坊卡片上的版本状态角标 */
const PACK_UPDATE_BADGE: Record<
  PackUpdateState,
  { text: string; tone: 'info' | 'warn' | 'success' | 'neutral' }
> = {
  new: { text: '新包', tone: 'info' },
  update: { text: '可更新', tone: 'warn' },
  same: { text: '已最新', tone: 'success' },
  downgrade: { text: '本地版本更高', tone: 'neutral' },
  unknown: { text: '版本未知', tone: 'neutral' },
};

export const DiscoverModal: React.FC<DiscoverModalProps> = ({
  open,
  onClose,
  onImportedAndChat,
}) => {
  const {
    characters,
    textRules,
    apiConfig,
    activeSession,
    activeSessionId,
    importCharacters,
    importWorldbooks,
    setTextRules,
    upsertExtension,
    updateApiConfig,
    updateSessionMeta,
    createSession,
  } = useAppStore();
  const [tab, setTab] = useState<'starter' | 'feed' | 'workshop'>('starter');
  const [selectedTag, setSelectedTag] = useState<string>('全部');
  const [feedUrl, setFeedUrl] = useState('');
  const [feedRawJson, setFeedRawJson] = useState('');
  const [feedItems, setFeedItems] = useState<DiscoverCardItem[]>([]);
  const [feedPacks, setFeedPacks] = useState<DiscoverPackItem[]>([]);
  const [installedPacks, setInstalledPacks] = useState<Record<string, string>>(() =>
    readInstalledPackVersions()
  );
  const [installingId, setInstallingId] = useState<string | null>(null);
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

  /** 工坊索引 + 本地已装版本 → 每张卡片都带「新包 / 可更新 / 已最新」状态；内置示例包排在最前 */
  const indexedPacks = useMemo(
    () => annotatePackIndex([...SAMPLE_MODULE_PACKS, ...feedPacks], installedPacks),
    [feedPacks, installedPacks]
  );

  /** 一键套用硬件预设：只改采样/上下文/后台任务，不动接口地址与密钥 */
  const handleApplyHardwarePreset = (id: HardwarePresetId) => {
    const preset = resolveHardwarePreset(id);
    const patch = buildHardwarePresetPatch(id, apiConfig);
    if (!preset || !patch) return;
    updateApiConfig(patch);
    setError(null);
    setNotice(
      `已套用「${preset.label}」硬件预设${patch.model ? `（模型 ${patch.model}）` : '（模型名保持不变）'}，可到「模型与全局设置」继续微调。`
    );
  };

  /** 直装 .starlorepack：内联包直接解析，远程包先拉取文本；装完记录版本用于更新检测 */
  const handleInstallPack = async (item: DiscoverPackItem) => {
    if (installingId) return;
    setError(null);
    setNotice(null);
    setInstallingId(item.id);
    try {
      let payload: string | unknown = item.pack;
      if (!payload && item.downloadUrl) {
        const res = await fetch(item.downloadUrl);
        if (!res.ok) throw new Error(`下载模组包失败（HTTP ${res.status}）`);
        payload = await res.text();
      }
      const parsed = payload ? parseStarlorePack(payload) : null;
      if (!parsed) throw new Error('不是有效的 .starlorepack 模组包（缺少格式标识或角色数据）');
      const { pack } = parsed;

      const charResult = importCharacters(pack.characters);
      const wbResult = importWorldbooks(pack.worldbooks);
      if (pack.textRules.length > 0) {
        const existing = new Set(textRules.map((r) => r.id));
        setTextRules([...textRules, ...pack.textRules.filter((r) => !existing.has(r.id))]);
      }
      for (const ext of pack.extensions) upsertExtension(ext);
      if (pack.promptBlocks && pack.promptBlocks.length > 0) {
        updateApiConfig({ promptPreset: pack.promptBlocks });
      }
      if (pack.uiSkinId) {
        applyUiSkin(pack.uiSkinId as UiSkinId);
      }
      if (pack.trpgPreset && activeSessionId) {
        const plot = normalizePlotPlan({
          ...(activeSession?.plot ?? {}),
          trpgPreset: pack.trpgPreset as TrpgRulePreset,
          enabled: true,
        });
        updateSessionMeta(activeSessionId, { plot });
      }

      setInstalledPacks(recordInstalledPackVersion(item.id, item.version));
      setNotice(
        `已直装「${pack.name}」v${item.version}：新增角色 ${charResult.added} 个、世界书 ${wbResult.added} 本。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '安装模组包失败');
    } finally {
      setInstallingId(null);
    }
  };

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
      setFeedPacks(feed.packs);
      setFeedMeta({ name: feed.name, license: feed.license });
      if (feed.items.length === 0 && feed.packs.length === 0) {
        setError('订阅源里没有可识别的角色条目或模组包');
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
      setFeedPacks(feed.packs);
      setFeedMeta({ name: feed.name, license: feed.license });
      if (feed.items.length === 0 && feed.packs.length === 0) {
        setError('JSON 中没有可识别的角色条目或模组包');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析 JSON 失败');
    }
  };

  const renderPack = (
    item: DiscoverPackItem & { updateState: PackUpdateState; installedVersion?: string }
  ) => {
    const updateBadge = PACK_UPDATE_BADGE[item.updateState];
    const busy = installingId === item.id;
    const sizeLabel =
      typeof item.sizeBytes === 'number'
        ? item.sizeBytes >= 1024 * 1024
          ? `${(item.sizeBytes / 1024 / 1024).toFixed(1)} MB`
          : `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB`
        : null;
    return (
      <div key={item.id} className="space-y-2 rounded-xl border border-line bg-raised p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-accent-line bg-accent-soft">
              <Package className="h-4 w-4 text-accent" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold text-fg">{item.name}</span>
                <Badge tone="info">v{item.version}</Badge>
                <Badge tone={updateBadge.tone}>{updateBadge.text}</Badge>
                <Badge tone="neutral">{item.license}</Badge>
                {sizeLabel && <Badge tone="neutral">{sizeLabel}</Badge>}
              </div>
              <p className="truncate text-xs text-fg-muted">
                {item.author ? `${item.author} · ` : ''}
                {item.description || '未提供简介'}
              </p>
            </div>
          </div>
        </div>

        {(item.tags.length > 0 || item.minAppVersion) && (
          <div className="flex flex-wrap items-center gap-1">
            {item.tags.map((t) => (
              <span
                key={t}
                className="rounded-md bg-inset px-1.5 py-0.5 text-[10px] text-fg-subtle"
              >
                {t}
              </span>
            ))}
            {item.minAppVersion && (
              <span className="rounded-md bg-warn-soft px-1.5 py-0.5 text-[10px] text-warn-fg">
                需要应用 ≥ {item.minAppVersion}
              </span>
            )}
            {item.installedVersion && (
              <span className="text-[10px] text-fg-subtle">本地已装 v{item.installedVersion}</span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap gap-1.5">
            {item.hardwarePresets.map((presetId) => {
              const preset = resolveHardwarePreset(presetId);
              if (!preset) return null;
              return (
                <Button
                  key={presetId}
                  size="xs"
                  variant="ghost"
                  icon={<Zap className="h-3.5 w-3.5" />}
                  title={preset.description}
                  onClick={() => handleApplyHardwarePreset(presetId)}
                >
                  套用{preset.label}
                </Button>
              );
            })}
          </div>
          <Button
            size="xs"
            variant="primary"
            loading={busy}
            disabled={installingId !== null && !busy}
            icon={<Download className="h-3.5 w-3.5" />}
            onClick={() => void handleInstallPack(item)}
          >
            {item.updateState === 'update'
              ? '更新直装'
              : item.installedVersion
                ? '重新安装'
                : '一键直装'}
          </Button>
        </div>
      </div>
    );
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
      title="原创示例、订阅源与模组工坊"
      subtitle="内置 MIT 示范剧本、自建 JSON 订阅源，或直接安装 .starlorepack 模组包"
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
          <Button
            size="sm"
            variant={tab === 'workshop' ? 'primary' : 'ghost'}
            icon={<Package className="h-3.5 w-3.5" />}
            onClick={() => {
              setTab('workshop');
              setError(null);
            }}
          >
            模组工坊（.starlorepack）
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
        ) : tab === 'feed' ? (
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
        ) : (
          <div className="space-y-3">
            <Alert tone="info" icon={<ShieldCheck className="h-4 w-4" />}>
              工坊直装会把 .starlorepack 里的角色卡、世界书、正文规则、扩展与提示词预设一次性写进本地；
              远程包需要清单提供下载地址。安装前请自行确认授权与内容安全。
            </Alert>

            {indexedPacks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-inset/40 px-3 py-6 text-center text-[11px] leading-relaxed text-fg-muted">
                还没有模组包索引。先在「自建 / 订阅源」加载一份含 <code>packs</code> 字段的 JSON：
                每个包至少需要 <code>id / name / version</code>，以及 <code>downloadUrl</code> 或内联
                <code>pack</code>。
              </div>
            ) : (
              <div className="space-y-2">{indexedPacks.map(renderPack)}</div>
            )}

            <div className="space-y-2 rounded-xl border border-line bg-inset/40 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-fg">硬件预设向导</span>
                <span className="text-[10px] text-fg-subtle">
                  本机已装 {Object.keys(installedPacks).length} 个模组包
                </span>
              </div>
              <p className="text-[10px] leading-relaxed text-fg-subtle">
                按机器条件一键套用接口与采样参数；只改上下文、输出上限与后台任务，不动接口地址和密钥。
              </p>
              <div className="flex flex-wrap gap-1.5">
                {HARDWARE_PRESETS.map((preset) => (
                  <Button
                    key={preset.id}
                    size="xs"
                    variant="secondary"
                    icon={<Zap className="h-3.5 w-3.5" />}
                    title={preset.description}
                    onClick={() => handleApplyHardwarePreset(preset.id)}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
