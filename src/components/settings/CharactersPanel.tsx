import React, { useRef, useState } from 'react';
import { Compass, Loader2, Plus, Upload, Users, WandSparkles } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { uid } from '../../utils/id.ts';
import { generateCharacterFromDescription } from '../../utils/characterGenerator.ts';
import { refineCharacterCard } from '../../utils/cardRefiner.ts';
import { isRealDialogue, markManualEdit, pendingRefineStats } from '../../utils/cardRefineState.ts';
import { parseImportFile } from '../../utils/importAssets.ts';
import { exportTavernCardJson, exportTavernCardPng } from '../../utils/cardExport.ts';
import { buildStarlorePack } from '../../utils/starlorePack.ts';
import { buildImagePrompt } from '../../utils/mediaClient.ts';
import { directPortrait, inferVoiceProfile, type SceneDirection } from '../../utils/mediaDirector.ts';
import { Alert, Button } from '../ui/index.ts';
import { DiscoverModal } from '../DiscoverModal.tsx';
import type { Character } from '../../types/index.ts';
import { CharacterEditorForm } from './CharacterEditorForm.tsx';
import { CharacterGenerateView } from './CharacterGenerateView.tsx';
import { CharacterRow } from './CharacterRow.tsx';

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
  const [showGenerate, setShowGenerate] = useState(false);
  const [showDiscover, setShowDiscover] = useState(false);
  const [genDescription, setGenDescription] = useState('');
  const [genBusy, setGenBusy] = useState(false);
  const [portrait, setPortrait] = useState<{
    prompt: string;
    direct: () => Promise<SceneDirection>;
  } | null>(null);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [importing, setImporting] = useState(false);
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
    setImporting(true);
    try {
      const session =
        activeSession.characterId === c.id || activeSession.castIds?.includes(c.id)
          ? activeSession
          : sessions.find(
              (s) => s.characterId === c.id || s.castIds?.includes(c.id)
            );
      const fresh = pendingRefineStats(c, session).newMessages;
      const context =
        fresh.length >= 2 ? fresh : (session?.messages ?? []).filter(isRealDialogue).slice(-16);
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
      upsertCharacter(
        { ...c, ...patch, lastSeenAt: Date.now() },
        { refineMeta: markManualEdit(session, c, true) }
      );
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
    setImporting(true);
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
    setImporting(true);
    try {
      const parsed = await parseImportFile(file);
      if (parsed.characters.length === 0) {
        setError(
          parsed.warnings.join('；') ||
            '没有在这个文件里找到角色卡（支持 PNG 酒馆卡、角色 JSON 或整包备份）'
        );
        return;
      }
      const { added, renamed, worldbooks: wbCount } = importCharacters(parsed.characters);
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
      if (wbCount > 0) parts.push(`连带 ${wbCount} 本世界书`);
      if (addedRules > 0) parts.push(`${addedRules} 条正文正则（默认未启用，可在「正文规则」里打开）`);
      if (renamed > 0) parts.push(`${renamed} 个重名已自动加后缀`);
      if (parsed.warnings.length > 0) parts.push(parsed.warnings.slice(0, 2).join('；'));
      setNotice(parts.join('，'));
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入角色卡失败');
    } finally {
      setImporting(false);
    }
  };

  const handleExportCard = async (char: Character, format: 'png' | 'json' | 'starlorepack') => {
    setError(null);
    setNotice(null);
    const wb = char.worldbookId ? worldbooks.find((w) => w.id === char.worldbookId) : undefined;
    const safeName = (char.name || 'character').replace(/[\\/:*?"<>|]/g, '_');
    try {
      let blob: Blob;
      if (format === 'starlorepack') {
        const { pack, mediaRefsCount, uniqueMediaCount } = await buildStarlorePack({
          name: `${char.name} 模组包`,
          characters: [char],
          worldbooks: wb ? [wb] : [],
          textRules,
        });
        blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeName}.starlorepack`;
        a.click();
        URL.revokeObjectURL(url);
        setNotice(
          `已导出「${char.name}.starlorepack」模组包（含 ${wb ? '1 本世界书、' : ''}${uniqueMediaCount} 个去重媒体资源，引用 ${mediaRefsCount} 次）`
        );
        return;
      }
      blob =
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

  if (showGenerate) {
    return (
      <CharacterGenerateView
        description={genDescription}
        busy={genBusy}
        error={error}
        onChangeDescription={setGenDescription}
        onBack={() => {
          setShowGenerate(false);
          setError(null);
        }}
        onGenerate={() => void handleGenerate()}
      />
    );
  }

  if (editing) {
    return (
      <CharacterEditorForm
        editing={editing}
        worldbooks={worldbooks}
        apiProfiles={apiConfig.profiles}
        busyId={busyId}
        voiceBusy={voiceBusy}
        notice={notice}
        error={error}
        portrait={portrait}
        onChange={setEditing}
        onBack={() => setEditing(null)}
        onSave={handleSave}
        onComplete={(c) => void handleComplete(c)}
        onOpenPortrait={openPortrait}
        onClosePortrait={() => setPortrait(null)}
        onPickPortrait={(url) => {
          const existing = characters.find((c) => c.id === editing.id);
          if (existing) {
            upsertCharacter({ ...existing, avatar: url });
          }
          setEditing((prev) => (prev ? { ...prev, avatar: url } : prev));
          setPortrait(null);
          setNotice(existing ? '已替换角色头像' : '已生成头像，点击「保存角色卡」后生效');
        }}
        onInferVoice={() => void inferVoice()}
        onExport={(c, fmt) => void handleExportCard(c, fmt)}
      />
    );
  }

  const renderRow = (c: Character) => (
    <CharacterRow
      key={c.id}
      character={c}
      busy={busyId === c.id}
      canDelete={characters.length > 1}
      onEdit={setEditing}
      onComplete={(char) => void handleComplete(char)}
      onStartChat={(char) => {
        createSession({ characterId: char.id });
        onCloseModal();
      }}
      onExportPng={(char) => void handleExportCard(char, 'png')}
      onDelete={deleteCharacter}
    />
  );

  return (
    <div className="space-y-3">
      <div
        data-setting-anchor="char-toolbar"
        className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          自定义角色性格、说话风格、初始场景与开场白；开启自动优化后会按新剧情微调角色卡。角色卡字段（含人际关系与外观）对所有使用该角色的存档全局生效；若用于多条平行 / 不同年代时间线，手动或自动优化前请留意跨线影响。
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.png,.starlorepack,application/json,image/png"
            aria-label="导入角色卡文件"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <Button
            size="sm"
            loading={importing}
            icon={importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            onClick={() => importInputRef.current?.click()}
            title="导入酒馆角色卡 PNG（V2/V3）、角色 JSON（含 TavernAI）或整包备份"
          >
            {importing ? '解析中…' : '导入'}
          </Button>
          <Button
            size="sm"
            icon={<Compass className="h-3.5 w-3.5" />}
            onClick={() => setShowDiscover(true)}
            title="浏览内置 MIT 原创示例剧本，或加载自建订阅源"
          >
            示例库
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

      <DiscoverModal
        open={showDiscover}
        onClose={() => setShowDiscover(false)}
        onImportedAndChat={onCloseModal}
      />
    </div>
  );
};
