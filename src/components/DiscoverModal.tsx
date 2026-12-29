import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Compass,
  Download,
  Globe,
  MessageSquare,
  Package,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import { useAppActions, useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import type { TrpgRulePreset } from '../types/index.ts';
import { getAppVersion } from '../utils/appUpdater.ts';
import {
  addFeedSource,
  annotatePackIndex,
  buildHardwarePresetPatch,
  checkMinAppVersion,
  checkPackDependencies,
  fetchValidatedFeed,
  formatPackSize,
  HARDWARE_PRESETS,
  mergeFeedResults,
  parseDiscoverFeedJson,
  readFeedSources,
  readInstalledPackVersions,
  recordInstalledPackVersion,
  removeFeedSource,
  resolveAndVerifyPackPayload,
  resolveHardwarePreset,
  resolvePackDownloadUrl,
  toImportedCharacter,
  updateFeedSourceMeta,
  type DiscoverCardItem,
  type DiscoverPackItem,
  type FeedSource,
  type HardwarePresetId,
  type PackUpdateState,
} from '../utils/discoverFeed.ts';
import { parseStarlorePack } from '../utils/starlorePack.ts';
import { adaptForeignPackText, adaptForeignPayload } from '../utils/packAdapters.ts';
import { normalizePlotPlan } from '../utils/plotPlan.ts';
import { applyUiSkin, type UiSkinId } from '../utils/uiSkins.ts';
import { Alert, Badge, Button, Input, Modal, Textarea } from './ui/index.ts';

interface DiscoverModalProps {
  open: boolean;
  onClose: () => void;
  onImportedAndChat?: () => void;
}

const PACK_UPDATE_BADGE: Record<PackUpdateState, { text: string; tone: 'info' | 'warn' | 'success' | 'neutral' }> = {
  new: { text: '新包', tone: 'info' },
  update: { text: '可更新', tone: 'warn' },
  same: { text: '已最新', tone: 'success' },
  downgrade: { text: '本地版本更高', tone: 'neutral' },
  unknown: { text: '版本未知', tone: 'neutral' },
};

type VerifyBadgeState = { state: 'ok' | 'fail'; message: string };

export const DiscoverModal: React.FC<DiscoverModalProps> = ({ open, onClose, onImportedAndChat }) => {
  const { textRules, apiConfig } = useAppConfig();
  const { characters } = useAppEntities();
  const { activeSession, activeSessionId } = useAppSessions();
  const {
    importCharacters,
    importWorldbooks,
    setTextRules,
    upsertExtension,
    updateApiConfig,
    updateSessionMeta,
    createSession,
  } = useAppActions();

  const appVersion = useMemo(() => getAppVersion(), []);
  const [tab, setTab] = useState<'feed' | 'workshop'>('feed');
  const [sources, setSources] = useState<FeedSource[]>(() => readFeedSources());
  const [feedUrl, setFeedUrl] = useState('');
  const [feedRawJson, setFeedRawJson] = useState('');
  const [feedItems, setFeedItems] = useState<DiscoverCardItem[]>([]);
  const [feedPacks, setFeedPacks] = useState<DiscoverPackItem[]>([]);
  const [installedPacks, setInstalledPacks] = useState<Record<string, string>>(() => readInstalledPackVersions());
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [verifyStates, setVerifyStates] = useState<Record<string, VerifyBadgeState>>({});
  const [feedMeta, setFeedMeta] = useState<{ name: string; license: string; schemaVersion?: 1 | 2 } | null>(null);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const existingNames = useMemo(() => new Set(characters.map((c) => c.name.trim())), [characters]);
  const installedIds = useMemo(() => new Set(Object.keys(installedPacks)), [installedPacks]);
  const indexedPacks = useMemo(() => annotatePackIndex(feedPacks, installedPacks), [feedPacks, installedPacks]);
  const availablePackIds = useMemo(() => new Set(indexedPacks.map((p) => p.id)), [indexedPacks]);

  const handleApplyHardwarePreset = (id: HardwarePresetId) => {
    const preset = resolveHardwarePreset(id);
    const patch = buildHardwarePresetPatch(id, apiConfig);
    if (!preset || !patch) return;
    updateApiConfig(patch);
    setError(null);
    setNotice(`已套用「${preset.label}」硬件预设${patch.model ? `（模型 ${patch.model}）` : '（模型名保持不变）'}，可到「设置 → 模型与媒体 → 接口与模型」继续微调。`);
  };

  /** 手动拉取单个或全部启用订阅源（严禁自动轮询） */
  const refreshSources = async (targets: FeedSource[], mergeIntoExisting = false) => {
    if (targets.length === 0 || loadingFeed) return;
    setLoadingFeed(true);
    setError(null);
    setNotice(null);
    const fetched: Array<{ sourceUrl: string; feed: ReturnType<typeof parseDiscoverFeedJson> }> = [];
    const errors: string[] = [];

    for (const src of targets) {
      try {
        const { rawText } = await fetchValidatedFeed(src.url);
        const feed = parseDiscoverFeedJson(rawText);
        fetched.push({ sourceUrl: src.url, feed });
        setSources(updateFeedSourceMeta(src.id, {
          lastFetchedAt: Date.now(), lastStatus: 'ok', lastError: undefined,
          feedName: feed.name, schemaVersion: feed.schemaVersion ?? 1,
          itemCount: feed.items.length, packCount: feed.packs.length,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : '拉取订阅源失败';
        errors.push(`${src.feedName || src.url}：${msg}`);
        setSources(updateFeedSourceMeta(src.id, { lastFetchedAt: Date.now(), lastStatus: 'error', lastError: msg }));
      }
    }

    if (fetched.length > 0) {
      const merged = mergeFeedResults(fetched);
      if (mergeIntoExisting) {
        const updatedUrl = fetched[0].sourceUrl;
        setFeedItems((prev) => [...prev.filter((i) => i.sourceUrl !== updatedUrl), ...merged.items]);
        setFeedPacks((prev) =>
          mergeFeedResults([{ sourceUrl: '', feed: { items: [], packs: prev.filter((p) => p.sourceUrl !== updatedUrl) } }, ...fetched]).packs
        );
      } else {
        setFeedItems(merged.items);
        setFeedPacks(merged.packs);
      }
      const first = fetched[0].feed;
      setFeedMeta(
        fetched.length === 1
          ? { name: first.name, license: first.license, schemaVersion: first.schemaVersion }
          : { name: `已合并 ${fetched.length} 个订阅源`, license: '请以各条目协议为准', schemaVersion: 2 }
      );
      setNotice(`已手动刷新 ${fetched.length} 个订阅源：角色 ${merged.items.length} 条、模组包 ${merged.packs.length} 个。`);
    }
    if (errors.length > 0) setError(errors.join('；'));
    setLoadingFeed(false);
  };

  const handleAddAndFetchUrl = async () => {
    const raw = feedUrl.trim();
    if (!raw || loadingFeed) return;
    setError(null);
    setNotice(null);
    const added = addFeedSource(raw);
    if (!added.ok) {
      const existing = added.sources.find((s) => s.url === raw || added.error.includes('已在列表'));
      if (existing) { await refreshSources([existing], true); return; }
      setError(added.error);
      return;
    }
    setSources(added.sources);
    setFeedUrl('');
    await refreshSources([added.source], true);
  };

  const handleRemoveSource = (id: string) => {
    setSources(removeFeedSource(id));
    setNotice('已移除订阅源（已安装的本地模组包不受影响）。');
  };

  /** 直装 .starlorepack：先校验 minAppVersion 与 HTTPS，下载后强校验 SHA-256，不匹配直接拒装 */
  const handleInstallPack = async (item: DiscoverPackItem) => {
    if (installingId) return;
    setError(null);
    setNotice(null);
    const compat = checkMinAppVersion(item.minAppVersion, appVersion);
    if (!compat.compatible) { setError(compat.reason ?? '应用版本不兼容，已拦截安装'); return; }

    setInstallingId(item.id);
    try {
      const { payload, verification } = await resolveAndVerifyPackPayload(item);
      if (verification.expected) {
        setVerifyStates((prev) => ({
          ...prev,
          [item.id]: { state: 'ok', message: `SHA-256 已通过（${verification.actual?.slice(0, 10)}…）` },
        }));
      }

      const parsed = payload ? parseStarlorePack(payload) : null;
      let pack = parsed?.pack ?? null;
      let adaptedFrom: { platform: string; note?: string } | undefined;
      let adaptedWarnings: string[] = [];
      if (!pack && payload) {
        const adapted = typeof payload === 'string' ? adaptForeignPackText(payload, item.name) : adaptForeignPayload(payload, item.name);
        if (adapted) {
          pack = adapted.pack;
          adaptedFrom = pack.adaptedFrom;
          adaptedWarnings = adapted.warnings;
        }
      }
      if (!pack) {
        throw new Error('不是有效的 .starlorepack 模组包，也不像可适配的外部平台数据（SillyTavern / TavernAI 角色卡或 Lorebook）');
      }

      const charResult = importCharacters(pack.characters);
      const wbResult = importWorldbooks(pack.worldbooks);
      if (pack.textRules.length > 0) {
        const existing = new Set(textRules.map((r) => r.id));
        setTextRules([...textRules, ...pack.textRules.filter((r) => !existing.has(r.id))]);
      }
      for (const ext of pack.extensions) upsertExtension(ext);
      if (pack.promptBlocks && pack.promptBlocks.length > 0) updateApiConfig({ promptPreset: pack.promptBlocks });
      if (pack.uiSkinId) applyUiSkin(pack.uiSkinId as UiSkinId);
      if (pack.trpgPreset && activeSessionId) {
        updateSessionMeta(activeSessionId, { plot: normalizePlotPlan({ ...(activeSession?.plot ?? {}), trpgPreset: pack.trpgPreset as TrpgRulePreset, enabled: true }) });
      }
      if (pack.plot && activeSessionId) {
        updateSessionMeta(activeSessionId, { plot: normalizePlotPlan({ ...(activeSession?.plot ?? {}), ...pack.plot, enabled: true }) });
      }

      setInstalledPacks(recordInstalledPackVersion(item.id, item.version));
      const depStatus = checkPackDependencies(item.dependencies, [...installedIds, item.id], availablePackIds);
      const plotMsg = pack.plot && activeSessionId ? '，并写入本存档剧情大纲' : '';
      const originMsg = adaptedFrom ? `，已适配自 ${adaptedFrom.platform}${adaptedFrom.note ? `（${adaptedFrom.note}）` : ''}` : '';
      const warnParts = [...adaptedWarnings, ...(depStatus.hint ? [depStatus.hint] : [])];
      setNotice(`已直装「${pack.name}」v${item.version}${originMsg}：新增角色 ${charResult.added} 个、世界书 ${wbResult.added} 本${plotMsg}${warnParts.length > 0 ? `；注意：${warnParts.join('；')}` : ''}。`);
    } catch (err) {
      const message = err instanceof Error ? err.message : '安装模组包失败';
      if (message.includes('SHA-256')) setVerifyStates((prev) => ({ ...prev, [item.id]: { state: 'fail', message } }));
      setError(message);
    } finally {
      setInstallingId(null);
    }
  };

  const handleImportItem = (item: DiscoverCardItem, startChat = false) => {
    setError(null);
    const char = toImportedCharacter(item);
    const { added, worldbooks } = importCharacters([char]);
    if (startChat) {
      createSession({ characterId: char.id });
      onImportedAndChat?.();
      onClose();
      return;
    }
    setNotice(`已导入「${item.name}」${worldbooks > 0 ? `（含配套世界书「${char.attachWorldbook?.name}」）` : ''}（共新增 ${added} 张角色卡）`);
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
      setFeedMeta({ name: feed.name, license: feed.license, schemaVersion: feed.schemaVersion });
      if (feed.items.length === 0 && feed.packs.length === 0) setError('JSON 中没有可识别的角色条目或模组包');
    } catch (err) {
      setError(err instanceof Error ? err.message : '解析 JSON 失败');
    }
  };

  const renderPack = (item: DiscoverPackItem & { updateState: PackUpdateState; installedVersion?: string }) => {
    const updateBadge = PACK_UPDATE_BADGE[item.updateState];
    const busy = installingId === item.id;
    const compat = checkMinAppVersion(item.minAppVersion, appVersion);
    const depStatus = checkPackDependencies(item.dependencies, installedIds, availablePackIds);
    const urlCheck = item.downloadUrl ? resolvePackDownloadUrl(item.downloadUrl, item.sourceUrl) : null;
    const verify = verifyStates[item.id];
    const sizeLabel = formatPackSize(item.sizeBytes);
    const blocked = !compat.compatible || Boolean(!item.pack && urlCheck && !urlCheck.ok);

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
                {verify?.state === 'ok' && <Badge tone="success">SHA-256 已通过</Badge>}
                {verify?.state === 'fail' && <Badge tone="danger">SHA-256 校验失败</Badge>}
                {!verify && item.sha256 && <Badge tone="info">SHA-256 保护</Badge>}
              </div>
              <p className="truncate text-xs text-fg-muted">{item.author ? `${item.author} · ` : ''}{item.description || '未提供简介'}</p>
            </div>
          </div>
        </div>

        {(item.tags.length > 0 || item.minAppVersion || item.installedVersion || item.sha256) && (
          <div className="flex flex-wrap items-center gap-1">
            {item.tags.map((t) => <span key={t} className="rounded-md bg-inset px-1.5 py-0.5 text-[11px] text-fg-subtle">{t}</span>)}
            {item.minAppVersion && (
              <span className={compat.compatible ? 'rounded-md bg-inset px-1.5 py-0.5 text-[11px] text-fg-subtle' : 'rounded-md bg-warn-soft px-1.5 py-0.5 text-[11px] text-warn-fg'}>
                需要应用 ≥ {item.minAppVersion}（当前 {appVersion}）
              </span>
            )}
            {item.sha256 && <span className="rounded-md bg-inset px-1.5 py-0.5 font-mono text-[10px] text-fg-subtle" title={item.sha256}>sha256:{item.sha256.slice(0, 10)}…</span>}
            {item.installedVersion && <span className="text-[11px] text-fg-subtle">本地已装 v{item.installedVersion}</span>}
          </div>
        )}

        {(!compat.compatible || verify?.state === 'fail') && (
          <div className="flex items-center gap-1.5 rounded-lg bg-warn-soft px-2 py-1 text-[11px] text-warn-fg">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>{!compat.compatible ? compat.reason : verify?.message}</span>
          </div>
        )}
        {depStatus.hint && (
          <div className="flex items-center gap-1.5 rounded-lg bg-inset px-2 py-1 text-[11px] text-fg-muted">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn-fg" />
            <span>{depStatus.hint}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap gap-1.5">
            {item.hardwarePresets.map((presetId) => {
              const preset = resolveHardwarePreset(presetId);
              if (!preset) return null;
              return (
                <Button key={presetId} size="xs" variant="ghost" icon={<Zap className="h-3.5 w-3.5" />} title={preset.description} onClick={() => handleApplyHardwarePreset(presetId)}>
                  套用{preset.label}
                </Button>
              );
            })}
          </div>
          <Button size="xs" variant="primary" loading={busy} disabled={blocked || (installingId !== null && !busy)} icon={<Download className="h-3.5 w-3.5" />} onClick={() => void handleInstallPack(item)}>
            {!compat.compatible ? '需升级应用' : item.updateState === 'update' ? '更新直装' : item.installedVersion ? '重新安装' : '一键直装'}
          </Button>
        </div>
      </div>
    );
  };

  const renderCard = (item: DiscoverCardItem) => (
    <div key={`${item.sourceUrl ?? 'local'}-${item.id}`} className="space-y-2 rounded-xl border border-line bg-raised p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-accent-line bg-accent-soft text-xl">{item.avatar}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-semibold text-fg">{item.name}</span>
              <Badge tone="info">{item.license}</Badge>
              {item.worldbook && <Badge tone="success">附带世界书</Badge>}
              {existingNames.has(item.name) && <Badge tone="neutral">本地已有同名</Badge>}
            </div>
            <p className="truncate text-xs text-fg-muted">{item.tagline}</p>
          </div>
        </div>
      </div>
      <p className="line-clamp-2 text-[11px] leading-relaxed text-fg-muted">{item.personality}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap gap-1">{item.tags.map((t) => <span key={t} className="rounded-md bg-inset px-1.5 py-0.5 text-[11px] text-fg-subtle">{t}</span>)}</div>
        <div className="flex items-center gap-1.5">
          <Button size="xs" icon={<Download className="h-3.5 w-3.5" />} onClick={() => handleImportItem(item, false)}>导入</Button>
          <Button size="xs" variant="primary" icon={<MessageSquare className="h-3.5 w-3.5" />} onClick={() => handleImportItem(item, true)}>导入并开聊</Button>
        </div>
      </div>
    </div>
  );

  return (
    <Modal open={open} onClose={onClose} z={70} maxWidthClass="max-w-2xl" icon={<Compass className="h-4 w-4 text-accent" />} title="订阅源与模组工坊" subtitle="支持多源 HTTPS Feed v2、SHA-256 完整性校验与 .starlorepack 模组包直装">
      <div className="space-y-3">
        <div className="flex items-center gap-1.5 border-b border-line pb-2">
          <Button size="sm" variant={tab === 'feed' ? 'primary' : 'ghost'} icon={<Globe className="h-3.5 w-3.5" />} onClick={() => { setTab('feed'); setError(null); }}>自建 / 订阅源（BYO）</Button>
          <Button size="sm" variant={tab === 'workshop' ? 'primary' : 'ghost'} icon={<Package className="h-3.5 w-3.5" />} onClick={() => { setTab('workshop'); setError(null); }}>模组工坊（{indexedPacks.length}）</Button>
        </div>

        {notice && <Alert tone="success">{notice}</Alert>}
        {error && <Alert tone="danger">{error}</Alert>}

        {tab === 'feed' ? (
          <div className="space-y-3">
            <Alert tone="info" icon={<ShieldCheck className="h-4 w-4" />}>
              星语剧场不托管也不内置第三方角色库。仅接受 HTTPS（或本机 localhost / 127.0.0.1）静态 JSON 清单；所有拉取均由您手动触发，绝不后台轮询或执行远程脚本。
            </Alert>
            <div className="flex gap-2">
              <Input type="url" value={feedUrl} onChange={(e) => setFeedUrl(e.target.value)} placeholder="https://example.github.io/packs/feed.json" />
              <Button variant="primary" size="sm" loading={loadingFeed} disabled={!feedUrl.trim()} icon={<Plus className="h-3.5 w-3.5" />} onClick={() => void handleAddAndFetchUrl()}>添加并拉取</Button>
            </div>
            {sources.length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-line bg-inset/40 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-fg">已保存订阅源（{sources.length}）</span>
                  <Button size="xs" variant="secondary" loading={loadingFeed} icon={<RefreshCw className="h-3 w-3" />} onClick={() => void refreshSources(sources.filter((s) => s.enabled))}>手动刷新全部</Button>
                </div>
                {sources.map((src) => (
                  <div key={src.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-raised px-2.5 py-1.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="truncate font-medium text-fg">{src.feedName || src.label || '未命名源'}</span>
                        {src.schemaVersion && <Badge tone="neutral">v{src.schemaVersion}</Badge>}
                        {src.lastStatus === 'ok' && <Badge tone="success">已拉取</Badge>}
                        {src.lastStatus === 'error' && <Badge tone="danger">失败</Badge>}
                      </div>
                      <p className="truncate text-[11px] text-fg-subtle">{src.url}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button size="xs" variant="ghost" loading={loadingFeed} icon={<RefreshCw className="h-3 w-3" />} onClick={() => void refreshSources([src], true)}>刷新</Button>
                      <Button size="xs" variant="ghost" icon={<Trash2 className="h-3 w-3" />} onClick={() => handleRemoveSource(src.id)}>移除</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <details className="rounded-xl border border-line bg-inset/50 px-3 py-2">
              <summary className="cursor-pointer text-[11px] text-fg-muted">或直接粘贴订阅源 JSON（支持本地离线解析 v1 / v2）</summary>
              <div className="mt-2 space-y-2">
                <Textarea rows={4} value={feedRawJson} onChange={(e) => setFeedRawJson(e.target.value)} placeholder='{"schemaVersion":2,"name":"我的示例源","license":"CC0-1.0","items":[],"packs":[]}' />
                <div className="flex justify-end"><Button size="xs" onClick={handleParseRawJson} disabled={!feedRawJson.trim()}>解析 JSON</Button></div>
              </div>
            </details>
            {feedMeta && (
              <div className="flex items-center justify-between text-xs text-fg-muted">
                <span>来源：{feedMeta.name}{feedMeta.schemaVersion ? `（Feed v${feedMeta.schemaVersion}）` : ''}</span>
                <span>声明协议：{feedMeta.license}</span>
              </div>
            )}
            {feedItems.length > 0 && <div className="space-y-2">{feedItems.map(renderCard)}</div>}
          </div>
        ) : (
          <div className="space-y-3">
            <Alert tone="info" icon={<ShieldCheck className="h-4 w-4" />}>
              工坊直装支持 Feed v1 / v2 模组包与外部平台角色卡自动适配；声明了 <code>sha256</code> 的远程包会在安装前强校验完整性，不匹配立即拒装；低于 <code>minAppVersion</code> 的包会提示升级并拦截。
            </Alert>
            {indexedPacks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line bg-inset/40 px-3 py-6 text-center text-[11px] leading-relaxed text-fg-muted">
                还没有模组包索引。先在「自建 / 订阅源」添加 HTTPS 订阅源或解析含 <code>packs</code> 字段的 JSON（可用 <code>scripts/build-feed.mjs</code> 离线生成）。
              </div>
            ) : <div className="space-y-2">{indexedPacks.map(renderPack)}</div>}
            <div className="space-y-2 rounded-xl border border-line bg-inset/40 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-fg">硬件预设向导</span>
                <span className="text-[11px] text-fg-subtle">本机已装 {Object.keys(installedPacks).length} 个模组包</span>
              </div>
              <p className="text-[11px] leading-relaxed text-fg-subtle">按机器条件一键套用接口与采样参数；只改上下文、输出上限与后台任务，不动接口地址和密钥。</p>
              <div className="flex flex-wrap gap-1.5">
                {HARDWARE_PRESETS.map((preset) => (
                  <Button key={preset.id} size="xs" variant="secondary" icon={<Zap className="h-3.5 w-3.5" />} title={preset.description} onClick={() => handleApplyHardwarePreset(preset.id)}>{preset.label}</Button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
