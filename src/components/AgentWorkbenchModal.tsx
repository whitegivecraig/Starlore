import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Lightbulb,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useAppActions, useAppConfig, useAppEntities, useAppSessions } from '../store/useAppStore.ts';
import { Button, Input, Modal, cn } from './ui/index.ts';
import { PackLinterPanel } from './workbench/PackLinterPanel.tsx';
import { WorkbenchRecommendations } from './workbench/WorkbenchRecommendations.tsx';
import { WorkbenchTurnCard, type WorkbenchTurn } from './workbench/WorkbenchTurnCard.tsx';
import { ScenePresetPicker } from './settings/ScenePresetPicker.tsx';
import {
  applyActions,
  captureSnapshot,
  createBrowserUiPrefs,
  createMemoryUiPrefs,
  filterActionsByExistingRefs,
  planOffline,
  revertSnapshot,
  withResolvedWorldbookTarget,
  type AgentAction,
  type AgentPlan,
  type CreatedEntities,
  type ManualHit,
  type SettingsTabId,
  type ToggleViewId,
  type WorkbenchSnapshot,
  type WorkbenchState,
} from '../utils/agentWorkbench.ts';
import { planOnline } from '../utils/agentPlanner.ts';
import {
  buildFeatureRecommendations,
  type FeatureRecommendation,
  type RecommendationAction,
} from '../utils/featureRecommender.ts';
import { resolvedWorldbookId } from '../utils/sessionMemory.ts';
import { searchManual } from '../data/manualKnowledge.ts';

interface AgentWorkbenchModalProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings: (tab: SettingsTabId) => void;
  onToggleView: (view: ToggleViewId) => void;
}

/** 快捷指令胶囊：改设置与直接创作各覆盖几条最高频的 */
const QUICK_PROMPTS = [
  '做一套悬疑写作预设',
  '写一张冷硬侦探角色卡',
  '搭一个雾港世界观',
  '开启 CoC 跑团模式',
  '把主题换成浅色',
];

const uid = () => `wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export const AgentWorkbenchModal: React.FC<AgentWorkbenchModalProps> = ({
  open,
  onClose,
  onOpenSettings,
  onToggleView,
}) => {
  const config = useAppConfig();
  const entities = useAppEntities();
  const sessionsSlice = useAppSessions();
  const actions = useAppActions();
  const apiConfig = config.apiConfig;
  const mediaConfig = config.mediaConfig;
  const textRules = config.textRules;
  const worldbooks = entities.worldbooks;
  const personas = entities.personas;
  const characters = entities.characters;
  const activeSession = sessionsSlice.activeSession;
  const updateApiConfig = actions.updateApiConfig;
  const updateMediaConfig = actions.updateMediaConfig;
  const setTextRules = actions.setTextRules;
  const upsertWorldbook = actions.upsertWorldbook;
  const upsertCharacter = actions.upsertCharacter;
  const upsertPersona = actions.upsertPersona;
  const deleteCharacter = actions.deleteCharacter;
  const deletePersona = actions.deletePersona;
  const deleteWorldbook = actions.deleteWorldbook;
  const updateSessionMeta = actions.updateSessionMeta;

  const [workbenchTab, setWorkbenchTab] = useState<'chat' | 'linter'>('chat');
  const [turns, setTurns] = useState<WorkbenchTurn[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  /** 最近一次应用的快照：只保留一份，撤销针对最近一次变更 */
  const [undo, setUndo] = useState<{
    turnId: string;
    snapshot: WorkbenchSnapshot;
    created: CreatedEntities;
  } | null>(null);
  const liveManualHits = useMemo(
    () => (input.trim().length >= 2 ? searchManual(input, 3) : []),
    [input]
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const uiPort = useMemo(() => createBrowserUiPrefs(), []);

  const workbenchState: WorkbenchState = useMemo(
    () => ({
      apiConfig,
      mediaConfig,
      textRules,
      worldbooks,
      session: activeSession,
      characters,
      personas,
    }),
    [apiConfig, mediaConfig, textRules, worldbooks, activeSession, characters, personas]
  );

  const onlineReady = apiConfig.baseUrl.trim().length > 0;

  /** 「推荐开启」清单：按当前配置现算，开启后对应条目自动消失 */
  const recommendations = useMemo(
    () =>
      buildFeatureRecommendations({
        apiConfigured: onlineReady,
        autoSummary: Boolean(apiConfig.autoSummary),
        autoRefineCards: Boolean(apiConfig.autoRefineCards),
        autoRead: mediaConfig.voice.autoRead,
        textRuleCount: textRules.length,
        worldbookCount: worldbooks.length,
      }),
    [
      onlineReady,
      apiConfig.autoSummary,
      apiConfig.autoRefineCards,
      mediaConfig.voice.autoRead,
      textRules.length,
      worldbooks.length,
    ]
  );

  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, loading, open]);

  /**
   * 把纯逻辑算出的新状态写回 store；UI 偏好已由端口在 applyActions 里写完。
   *
   * 只写真正变了的切片：`applyActions` 对未改动的切片保持同一引用，
   * 而 `updateSessionMeta` 会推进 `updatedAt`——无条件写会让「只改主题」也把存档顶到列表最前。
   *
   * 新建对象必须先落库再改会话：create_worldbook 会顺手把存档绑到新书，
   * 顺序反了会短暂把存档指到一本还不存在的世界书。
   */
  const commit = useCallback(
    (next: WorkbenchState, created?: CreatedEntities) => {
      if (created) {
        // 新建角色不是「编辑主角卡」，不要顺手重置主角的自动优化水位
        for (const char of created.characters) upsertCharacter(char);
        for (const persona of created.personas) upsertPersona(persona);
        for (const wb of created.worldbooks) upsertWorldbook(wb);
      }
      if (next.apiConfig !== apiConfig) updateApiConfig(next.apiConfig);
      if (next.mediaConfig !== mediaConfig) {
        updateMediaConfig({ image: next.mediaConfig.image, voice: next.mediaConfig.voice });
      }
      if (next.textRules !== textRules) setTextRules(next.textRules);
      for (const wb of next.worldbooks) {
        // 引用变了才写，避免整本世界书无谓落盘
        if (worldbooks.find((w) => w.id === wb.id) !== wb) upsertWorldbook(wb);
      }
      if (next.session !== activeSession) {
        updateSessionMeta(next.session.id, {
          sceneMode: next.session.sceneMode,
          trackAffection: next.session.trackAffection,
          personaId: next.session.personaId,
          // 缺席表示「继承主角的世界书」；写成 undefined 语义等价（消费方按真值判断），
          // 反而是撤销时必须把键删掉才能恢复继承态，所以这里照实传。
          worldbookId: next.session.worldbookId,
          plot: next.session.plot,
          castIds: next.session.castIds,
        });
      }
    },
    [
      apiConfig,
      mediaConfig,
      textRules,
      activeSession,
      updateApiConfig,
      updateMediaConfig,
      setTextRules,
      upsertWorldbook,
      upsertCharacter,
      upsertPersona,
      updateSessionMeta,
      worldbooks,
    ]
  );

  const submit = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || loading) return;
      setInput('');
      setLoading(true);

      const userTurn: WorkbenchTurn = {
        id: uid(),
        role: 'user',
        text,
        manual: [],
        selected: [],
        dropped: [],
      };
      setTurns((prev) => [...prev, userTurn]);

      // 任何一步抛错都必须复位 loading：否则输入框永久禁用、界面卡在「正在规划…」
      try {
        const manual = searchManual(text, 4);
        let plan: AgentPlan;
        let note = '';

        if (onlineReady) {
          try {
            plan = await planOnline({
              input: text,
              apiConfig,
              ctx: {
                state: workbenchState,
                ui: { theme: uiPort.readTheme(), enterKeyMode: uiPort.readEnterKeyMode() },
                manualHits: manual as ManualHit[],
              },
            });
          } catch (err) {
            plan = planOffline(text, { searchManual: () => manual });
            note = `在线规划没成功（${
              err instanceof Error ? err.message : '未知错误'
            }），已自动改用离线规则处理。`;
          }
        } else {
          plan = planOffline(text, { searchManual: () => manual });
          note = '未配置接口地址，当前为离线规则模式（只能识别明确的指令）。';
        }

        const { kept, dropped } = filterActionsByExistingRefs(
          withResolvedWorldbookTarget(
            plan.actions,
            resolvedWorldbookId(activeSession, characters)
          ),
          {
            personaIds: personas.map((p) => p.id),
            worldbookIds: worldbooks.map((w) => w.id),
          }
        );
        const finalPlan: AgentPlan = { ...plan, actions: kept };

        setTurns((prev) => [
          ...prev,
          {
            id: uid(),
            role: 'assistant',
            text: finalPlan.reply,
            engine: finalPlan.engine,
            note,
            plan: finalPlan,
            manual,
            // 默认全选，用户可以逐条取消
            selected: finalPlan.actions.map((_, i) => i),
            dropped: [
              ...dropped.map((d) => d.reason),
              ...finalPlan.rejected.map((r) => r.reason),
            ],
          },
        ]);
      } catch (err) {
        setTurns((prev) => [
          ...prev,
          {
            id: uid(),
            role: 'assistant',
            text: '规划时出错了，请重试或换个说法。',
            engine: 'offline',
            note: err instanceof Error ? err.message : '未知错误',
            manual: [],
            selected: [],
            dropped: [],
          },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [loading, onlineReady, apiConfig, workbenchState, uiPort, personas, worldbooks, characters, activeSession]
  );

  const toggleAction = useCallback((turnId: string, index: number) => {
    setTurns((prev) =>
      prev.map((t) => {
        if (t.id !== turnId || t.applied) return t;
        const has = t.selected.includes(index);
        return {
          ...t,
          selected: has ? t.selected.filter((i) => i !== index) : [...t.selected, index].sort((a, b) => a - b),
        };
      })
    );
  }, []);

  const apply = useCallback(
    (turn: WorkbenchTurn) => {
      if (!turn.plan || turn.applied) return;
      const actions = turn.selected
        .map((i) => turn.plan!.actions[i])
        .filter((a): a is AgentAction => Boolean(a));
      if (actions.length === 0) return;

      const snapshot = captureSnapshot(workbenchState, uiPort);
      const result = applyActions(workbenchState, actions, uiPort);
      commit(result.state, result.created);
      setUndo({ turnId: turn.id, snapshot, created: result.created });

      for (const nav of result.navigations) {
        if (nav.kind === 'settings_tab') onOpenSettings(nav.target as SettingsTabId);
        else onToggleView(nav.target as ToggleViewId);
      }

      setTurns((prev) =>
        prev.map((t) =>
          t.id === turn.id
            ? { ...t, applied: true, changes: result.changes, navigations: result.navigations }
            : t
        )
      );
      if (result.navigations.length > 0) onClose();
    },
    [workbenchState, uiPort, commit, onOpenSettings, onToggleView, onClose]
  );

  const doUndo = useCallback(() => {
    if (!undo) return;
    // 先删掉本次新建的对象，再回滚快照：快照里没有这些 id，
    // 只回滚状态会让「新建的角色/世界书」留在列表里，变成撤不掉的孤儿。
    for (const char of undo.created.characters) deleteCharacter(char.id);
    for (const persona of undo.created.personas) deletePersona(persona.id);
    for (const wb of undo.created.worldbooks) deleteWorldbook(wb.id);
    commit(revertSnapshot(undo.snapshot, uiPort));
    setTurns((prev) => prev.map((t) => (t.id === undo.turnId ? { ...t, undone: true } : t)));
    setUndo(null);
  }, [undo, commit, uiPort, deleteCharacter, deletePersona, deleteWorldbook]);

  const reset = useCallback(() => {
    setTurns([]);
    setUndo(null);
    setInput('');
  }, []);

  /** 推荐清单的落地动作：跳设置页 / 直接开启开关 / 补默认排版规则 */
  const applyRecommendation = useCallback(
    (rec: FeatureRecommendation) => {
      const action: RecommendationAction = rec.action;
      if (action.kind === 'settings') {
        onOpenSettings(action.tab);
        return;
      }
      if (action.kind === 'toggle_api') {
        updateApiConfig({ [action.key]: true });
        return;
      }
      if (action.kind === 'toggle_media_voice_auto_read') {
        updateMediaConfig({ voice: { ...mediaConfig.voice, autoRead: true } });
        return;
      }
      void import('../data/tideBelow/textRules.ts').then(({ TIDE_TEXT_RULES }) => {
        const adding = TIDE_TEXT_RULES.filter((r) => !textRules.some((t) => t.id === r.id));
        if (adding.length > 0) setTextRules([...textRules, ...adding]);
      });
    },
    [
      onOpenSettings,
      updateApiConfig,
      updateMediaConfig,
      mediaConfig.voice,
      textRules,
      setTextRules,
    ]
  );

  /** 待确认的那一轮：只对最近一条未应用的助手消息算预览 */
  const pending = useMemo(
    () =>
      [...turns]
        .reverse()
        .find((t) => t.role === 'assistant' && t.plan && !t.applied && t.plan.actions.length > 0),
    [turns]
  );

  const preview = useMemo(() => {
    if (!pending?.plan) return null;
    const actions = pending.selected
      .map((i) => pending.plan!.actions[i])
      .filter((a): a is AgentAction => Boolean(a));
    if (actions.length === 0) return null;
    // 预览不能真写 localStorage：用一个内存端口跑同一套纯逻辑
    const dryPort = createMemoryUiPrefs({
      theme: uiPort.readTheme(),
      enterKeyMode: uiPort.readEnterKeyMode(),
    });
    return applyActions(workbenchState, actions, dryPort);
  }, [pending, workbenchState, uiPort]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="flex items-center gap-2">
          <span className="truncate">AI 管家 · 内置手册</span>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none',
              onlineReady
                ? 'border-info-line bg-info-soft text-info-fg'
                : 'border-line bg-raised text-fg-muted'
            )}
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                onlineReady ? 'bg-info' : 'bg-fg-subtle'
              )}
            />
            {onlineReady ? '在线模型' : '离线规则模式'}
          </span>
        </span>
      }
      subtitle={
        onlineReady
          ? '改设置或直接创作（预设 / 角色卡 / 世界书）：先预览、确认后应用，可一键撤销。'
          : '离线也能查手册、改常用设置；想让 AI 代写内容需先接模型。'
      }
      icon={<Sparkles className="h-4 w-4 text-accent" />}
      maxWidthClass="max-w-5xl"
      z={60}
      closeLabel="关闭 AI 管家"
      bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button size="xs" variant="ghost" onClick={reset} disabled={turns.length === 0}>
            清空对话
          </Button>
          <div className="flex items-center gap-2">
            {undo && (
              <Button
                size="sm"
                variant="warn"
                icon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={doUndo}
              >
                撤销上一次变更
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
      }
    >
      {/* 顶部模式切换：AI 管家 / 模组体检 & 试跑（下划线页签） */}
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 sm:px-5">
        {(['chat', 'linter'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setWorkbenchTab(tab)}
            className={cn(
              'relative min-h-11 cursor-pointer px-3 pb-2 pt-1 text-xs font-medium transition-colors md:min-h-9',
              workbenchTab === tab ? 'text-accent' : 'text-fg-muted hover:text-fg'
            )}
          >
            {tab === 'chat' ? 'AI 管家' : '模组体检 & 试跑'}
            {workbenchTab === tab && (
              <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent" />
            )}
          </button>
        ))}
      </div>

      {workbenchTab === 'linter' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
          <PackLinterPanel
            character={characters.find((c) => c.id === activeSession?.characterId)}
            worldbook={worldbooks.find(
              (w) => w.id === resolvedWorldbookId(activeSession, characters)
            )}
            regexRules={textRules}
            persona={personas.find((p) => p.id === activeSession?.personaId)}
            variables={activeSession?.variables}
            onApplyFix={(patch) => {
              if (patch.character) upsertCharacter(patch.character);
              if (patch.persona) upsertPersona(patch.persona);
              if (patch.worldbook) upsertWorldbook(patch.worldbook);
              if (patch.regexRules) setTextRules(patch.regexRules);
            }}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3 sm:flex-row sm:gap-4 sm:p-4">
          {/* 左 2/3：对话区（占弹窗主高度） */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
            {/* 场景与硬件一键预设：折叠起来，不抢对话主区 */}
            <details className="shrink-0 rounded-xl border border-line bg-raised/60">
              <summary className="cursor-pointer list-none px-2.5 py-2 text-[11px] font-medium text-fg-muted hover:text-fg">
                场景 / 硬件一键预设（采样 · 超时 · 旁路）
              </summary>
              <div className="border-t border-line/60 p-2">
                <ScenePresetPicker compact />
              </div>
            </details>

            {/* 移动端：推荐开启折叠成顶部一条，不挤占对话高度 */}
            <details className="shrink-0 rounded-2xl border border-line bg-raised/60 sm:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-fg">
                <span className="flex items-center gap-1.5">
                  <Lightbulb className="h-3.5 w-3.5 text-warn" />
                  推荐开启 · {recommendations.length} 条建议
                </span>
                <span className="text-[11px] text-fg-subtle">展开 ▾</span>
              </summary>
              <div className="border-t border-line/60 p-2">
                <WorkbenchRecommendations
                  recommendations={recommendations}
                  onAction={applyRecommendation}
                  compact
                />
              </div>
            </details>

            {/* 对话区：弹性高度，键盘弹出时让位给输入框 */}
            <div
              ref={scrollRef}
              className="min-h-[300px] max-h-[520px] flex-1 space-y-3 overflow-y-auto overflow-x-hidden pr-1"
            >
              {turns.length === 0 && (
                <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line bg-raised/30 px-4 py-6 text-center">
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-accent-soft text-accent">
                    <Wand2 className="h-5 w-5" />
                  </span>
                  <p className="text-sm font-medium text-fg">想调什么、想做什么？直接说。</p>
                  <p className="max-w-sm text-[11px] leading-relaxed text-fg-subtle">
                    改设置：「把回复调得更有想象力一点，开启自动朗读」。
                    <br />
                    做内容：「做一套悬疑写作预设」「写一张冷硬侦探角色卡」「搭一个雾港世界观」。
                    <br />
                    也可以问「为什么世界书没触发？」，我会查内置手册回答。
                  </p>
                </div>
              )}

              {turns.map((turn) => (
                <WorkbenchTurnCard
                  key={turn.id}
                  turn={turn}
                  isPending={turn.id === pending?.id}
                  previewChanges={turn.id === pending?.id && preview ? preview.changes : null}
                  onToggleAction={toggleAction}
                  onApply={apply}
                  onOpenSettings={onOpenSettings}
                  onClose={onClose}
                />
              ))}

              {loading && (
                <div className="flex items-center gap-2 py-0.5 text-[11px] leading-4 text-fg-subtle">
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  </span>
                  <span>正在规划…</span>
                </div>
              )}
            </div>

            {/* 实时模糊联想：输入 ≥2 字即时给出手册直达 */}
            {liveManualHits.length > 0 && (
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-fg-subtle">猜你想找：</span>
                {liveManualHits.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => (hit.tab ? onOpenSettings(hit.tab) : void submit(hit.title))}
                    title={hit.tab ? `直达「${hit.category}」设置页` : hit.content}
                    className="cursor-pointer rounded-full border border-line bg-raised px-2 py-0.5 text-[11px] text-fg-muted transition-colors hover:border-accent/60 hover:text-fg"
                  >
                    {hit.title}
                  </button>
                ))}
              </div>
            )}

            {/* 快捷指令胶囊：贴在输入框上方，横滑一行 */}
            <div className="no-scrollbar -mx-0.5 flex shrink-0 items-center gap-1.5 overflow-x-auto px-0.5">
              {QUICK_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={loading}
                  onClick={() => void submit(p)}
                  className="min-h-10 shrink-0 cursor-pointer whitespace-nowrap rounded-full border border-line bg-raised px-3 py-1.5 text-[11px] text-fg-muted transition-colors hover:border-accent-line hover:text-accent disabled:opacity-45 md:min-h-8"
                >
                  {p}
                </button>
              ))}
            </div>

            {/* 输入框 */}
            <form
              className="flex shrink-0 items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void submit(input);
              }}
            >
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="一句话说要改什么，或问手册…"
                disabled={loading}
                aria-label="向 AI 管家提要求"
                enterKeyHint="send"
                className="h-11 rounded-xl md:h-10"
              />
              <Button
                type="submit"
                size="md"
                variant="primary"
                loading={loading}
                disabled={input.trim().length === 0}
                icon={<Send className="h-3.5 w-3.5" />}
                className="min-h-11 rounded-xl md:min-h-0"
              >
                发送
              </Button>
            </form>
          </div>

          {/* 右 1/3：推荐开启侧栏（桌面；移动端见上方折叠条） */}
          <aside className="hidden w-[16.5rem] shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-raised/60 sm:flex">
            <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2.5">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                <Lightbulb className="h-3.5 w-3.5 text-warn" />
                推荐开启
              </span>
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium leading-none text-accent">
                {recommendations.length} 条
              </span>
            </div>
            <p className="px-3 pb-1 pt-2 text-[11px] leading-relaxed text-fg-subtle">
              按你当前配置自动生成，开启后自动消失
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              <WorkbenchRecommendations
                recommendations={recommendations}
                onAction={applyRecommendation}
              />
            </div>
          </aside>
        </div>
      )}
    </Modal>
  );
};

export default AgentWorkbenchModal;
