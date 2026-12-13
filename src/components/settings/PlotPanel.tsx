import React, { useRef, useState } from 'react';
import { FileUp, Info, Plus, RotateCcw, Route, Save, Trash2, Upload } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import { uid } from '../../utils/id.ts';
import type { PlotPlan, TrpgRulePreset } from '../../types/index.ts';
import { normalizePlotPlan, parsePlotText } from '../../utils/plotPlan.ts';
import { TRPG_PRESET_LABELS } from '../../utils/trpgEngine.ts';
import { readImportFile } from '../../utils/importAssets.ts';
import { Alert, Button, Field, IconButton, Input, Modal, Select, Switch, Textarea } from '../ui/index.ts';

/**
 * 剧情玩法：玩家给「当前存档」定一个大致走向和玩法规则。
 * 不覆盖角色卡/世界书，也不改全局系统指令；保存后下一次生成就会生效。
 */
interface EditorState {
  sessionId: string;
  revision: string;
  draft: PlotPlan;
  dirty: boolean;
  notice: string | null;
}

export const PlotPanel: React.FC = () => {
  const { activeSession, updateSessionMeta } = useAppStore();
  const revision = JSON.stringify(activeSession.plot ?? null);
  const [editor, setEditor] = useState<EditorState>(() => ({
    sessionId: activeSession.id,
    revision,
    draft: normalizePlotPlan(activeSession.plot),
    dirty: false,
    notice: null,
  }));

  /** 导入弹窗：粘贴文本和选文件共用一块输入 */
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // 模型自动勾选目标、切换存档后，以存档里的真实数据为准；
  // 玩家正在编辑时不覆盖草稿。用渲染期调整派生状态，避免多余的一轮渲染。
  if (
    editor.sessionId !== activeSession.id ||
    (!editor.dirty && editor.revision !== revision)
  ) {
    setEditor({
      sessionId: activeSession.id,
      revision,
      draft: normalizePlotPlan(activeSession.plot),
      dirty: false,
      notice: null,
    });
  }

  const { draft, dirty, notice } = editor;
  const change = (patch: Partial<PlotPlan>) => {
    setEditor((prev) => ({
      ...prev,
      draft: { ...prev.draft, ...patch },
      dirty: true,
      notice: null,
    }));
  };

  const updateGoal = (id: string, patch: Partial<PlotPlan['goals'][number]>) => {
    change({
      goals: draft.goals.map((g) => (g.id === id ? { ...g, ...patch } : g)),
    });
  };

  const handleSave = () => {
    const plan = normalizePlotPlan(draft);
    updateSessionMeta(activeSession.id, { plot: plan });
    setEditor({
      sessionId: activeSession.id,
      revision: JSON.stringify(plan),
      draft: plan,
      dirty: false,
      notice: `已保存到存档「${activeSession.title}」，下一次回复开始生效`,
    });
  };

  /** 导入只填草稿，不直接落盘：让用户先看一眼再保存 */
  const applyImport = (raw: string) => {
    const parsed = parsePlotText(raw);
    setEditor((prev) => ({
      ...prev,
      draft: parsed.plan,
      dirty: true,
      notice: `已导入${parsed.filled.join('、')}${
        parsed.source === 'json' ? '（JSON）' : ''
      }，并自动打开「启用剧情规划」；检查后点「保存到本存档」生效`,
    }));
    setImportOpen(false);
    setImportText('');
    setImportError(null);
  };

  const handleImportConfirm = () => {
    setImportError(null);
    try {
      applyImport(importText);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '导入失败');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportError(null);
    try {
      applyImport(await readImportFile(file));
    } catch (err) {
      setImportError(err instanceof Error ? err.message : '读取文件失败');
    }
  };

  const doneCount = draft.goals.filter((g) => g.done).length;

  return (
    <>
      <div className="space-y-4">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
          <Route className="h-4 w-4 text-accent" />
          剧情玩法
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-fg-muted">
          给当前存档定一个大致走向和玩法：模型会照着它推进，但不会替你决定说什么。
          每个存档各自独立，切换存档不会串剧情。
        </p>
      </div>

      <Switch
        checked={draft.enabled}
        onChange={(enabled) => change({ enabled })}
        label="启用剧情规划"
        description="关闭后完全不注入提示词，回到纯自由对话"
      />

      <Switch
        checked={activeSession.relayMode === true}
        onChange={(relayMode) => updateSessionMeta(activeSession.id, { relayMode })}
        label="分角接力发言（推荐跑团开启）"
        description="多人同场时先挑出 1~2 位真正需要开口的角色，逐个生成独立短气泡，各自带自己的模型与知情范围；关闭则沿用一条长回复里所有 NPC 一起说话。"
      />
      {activeSession.relayMode === true && (activeSession.sceneMode ?? 'multi') !== 'multi' && (
        <p className="flex gap-1.5 rounded-[var(--radius-control)] border border-line bg-raised px-2.5 py-2 text-[11px] leading-relaxed text-fg-muted">
          <Info className="mt-px h-3.5 w-3.5 shrink-0 text-accent" />
          当前是「单线隔离」模式，分角接力只对多人同场生效；需要同场互动请先到「面具」页切到多人同场。
        </p>
      )}

      <Field
        label="大致剧情"
        hint="只写方向与背景即可，例如「三人要在三天内查明旧港失踪案的真相，线索指向那封没有署名的信」。写得太细会剥夺临场感。"
      >
        <Textarea
          rows={4}
          value={draft.premise}
          onChange={(e) => change({ premise: e.target.value })}
          placeholder="这段故事大概要往哪走？"
        />
      </Field>

      <Field
        label="玩法规则"
        hint="一行一条。例如：每轮末尾给两个可选行动 / 悬疑推进，每轮只给一条新线索 / 不要替我决定结果。"
      >
        <Textarea
          rows={4}
          value={draft.rules}
          onChange={(e) => change({ rules: e.target.value })}
          placeholder={'悬疑推进，每轮只给一条新线索\n每次回复末尾给出两个可选行动'}
        />
      </Field>

      <Field label="遵循强度">
        <Select
          value={draft.strictness ?? 'balanced'}
          onChange={(e) =>
            change({ strictness: e.target.value as PlotPlan['strictness'] })
          }
        >
          <option value="loose">宽松 · 只作参考，优先自然对话</option>
          <option value="balanced">顺势引导 · 尊重我的临时行动</option>
          <option value="strict">严格 · 按大纲一步步推进</option>
        </Select>
      </Field>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 text-[11px] text-fg-muted">
            阶段目标（按顺序推进）
            {draft.goals.length > 0 && (
              <span className="ml-1.5 text-fg-subtle">
                已完成 {doneCount}/{draft.goals.length}
              </span>
            )}
          </div>
          <Button
            size="xs"
            icon={<Plus className="h-3 w-3" />}
            className="shrink-0"
            onClick={() =>
              change({
                goals: [
                  ...draft.goals,
                  { id: uid('goal'), text: '', done: false },
                ],
              })
            }
          >
            添加目标
          </Button>
        </div>
        {draft.goals.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-dashed border-line px-3 py-3 text-[11px] text-fg-subtle">
            可选：把大剧情拆成几个阶段，模型会在正文中自然推进，达成后自动勾上。
          </p>
        ) : (
          <div className="space-y-1.5">
            {draft.goals.map((goal, i) => (
              <div key={goal.id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={goal.done}
                  onChange={(e) => updateGoal(goal.id, { done: e.target.checked })}
                  title={goal.done ? '标记为未完成' : '标记为已完成'}
                  className="h-3.5 w-3.5 shrink-0 accent-accent cursor-pointer"
                />
                <span className="w-4 shrink-0 text-[11px] tabular-nums text-fg-subtle">
                  {i + 1}.
                </span>
                <Input
                  value={goal.text}
                  onChange={(e) => updateGoal(goal.id, { text: e.target.value })}
                  placeholder="这一阶段要发生什么？"
                  className={goal.done ? 'text-fg-subtle line-through' : ''}
                />
                <IconButton
                  label="删除这个目标"
                  onClick={() =>
                    change({ goals: draft.goals.filter((g) => g.id !== goal.id) })
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>

      <Field
        label="TRPG 规则驱动模式（骰子与检定）"
        hint="开启后在聊天输入框支持 /roll 1d20+3、/coc 55 等指令，AI 也会给出可一键投骰的检定提示。"
      >
        <Select
          value={draft.trpgPreset ?? 'none'}
          onChange={(e) => change({ trpgPreset: e.target.value as TrpgRulePreset })}
        >
          {(Object.keys(TRPG_PRESET_LABELS) as TrpgRulePreset[]).map((key) => (
            <option key={key} value={key}>
              {TRPG_PRESET_LABELS[key].label} — {TRPG_PRESET_LABELS[key].desc}
            </option>
          ))}
        </Select>
      </Field>

      <p className="flex gap-1.5 rounded-[var(--radius-control)] border border-line bg-raised px-2.5 py-2 text-[11px] leading-relaxed text-fg-muted">
        <Info className="mt-px h-3.5 w-3.5 shrink-0 text-accent" />
        模型在正文最后输出【剧情进度：序号】时，对应目标会自动打勾；标记不会显示在剧情里。
        也可以自己勾选，改动会在保存后生效。
      </p>

      {notice && <p className="text-[11px] text-success-fg">{notice}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          icon={<Save className="h-3.5 w-3.5" />}
          onClick={handleSave}
          disabled={!dirty}
        >
          保存到本存档
        </Button>
        <Button
          icon={<Upload className="h-3.5 w-3.5" />}
          onClick={() => {
            setImportOpen(true);
            setImportError(null);
          }}
          title="从存档备份、Markdown 或纯文本导入剧情"
        >
          导入
        </Button>
        <Button
          variant="ghost"
          icon={<RotateCcw className="h-3.5 w-3.5" />}
          onClick={() => {
            setEditor({
              sessionId: activeSession.id,
              revision,
              draft: normalizePlotPlan(activeSession.plot),
              dirty: false,
              notice: null,
            });
          }}
          disabled={!dirty}
        >
          放弃修改
        </Button>
      </div>
      </div>

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="导入剧情"
        subtitle="整包备份、单个存档的 JSON，或带「大致剧情 / 玩法规则 / 阶段目标」小标题的 Markdown、纯文本都可以。"
        icon={<FileUp className="h-4 w-4 text-accent" />}
        z={86}
        maxWidthClass="max-w-lg"
        closeLabel="关闭导入"
        footer={
          <>
            <span className="text-[11px] text-fg-subtle">
              导入只填草稿，确认无误再点「保存到本存档」
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <Button size="sm" onClick={() => setImportOpen(false)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                icon={<FileUp className="h-3.5 w-3.5" />}
                disabled={!importText.trim()}
                onClick={handleImportConfirm}
              >
                识别并填入
              </Button>
            </div>
          </>
        }
      >
        <div className="space-y-3">
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.md,.markdown,.txt,application/json,text/markdown,text/plain"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <Button
            size="sm"
            icon={<Upload className="h-3.5 w-3.5" />}
            onClick={() => importInputRef.current?.click()}
          >
            选择文件
          </Button>

          <Field label="或者直接粘贴">
            <Textarea
              rows={9}
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setImportError(null);
              }}
              placeholder={
                '大致剧情：三人要在三天内查明旧港失踪案的真相\n\n玩法规则：\n悬疑推进，每轮只给一条新线索\n每次回复末尾给出两个可选行动\n\n阶段目标：\n1. 找到那封没有署名的信\n2. 见到码头的老看守'
              }
            />
          </Field>

          {importError && <Alert tone="danger">{importError}</Alert>}

          <p className="text-[11px] leading-relaxed text-fg-subtle">
            认不出的格式会把整段文字当作「大致剧情」。JSON 会优先读 <code>plot</code>{' '}
            字段，也支持整个存档备份。
          </p>
        </div>
      </Modal>
    </>
  );
};
