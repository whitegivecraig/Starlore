import React, { useState } from 'react';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  RULE_TEMPLATES,
  applyTextRules,
  makeRule,
  ruleError,
  type TextRule,
} from '../../utils/regexRules.ts';
import { MessageContent } from '../MessageContent.tsx';
import { Alert, Button, EmptyState, IconButton, Input, Textarea } from '../ui/index.ts';

const PREVIEW_TEXT = [
  '*她挑了挑眉*，把杯子推过来。',
  '',
  '“你迟到了。”……（注：这里系统提示不要太长）',
  '',
  '',
  '窗外的雨还在下。',
].join('\n');

/**
 * 正文显示规则：模型口癖、多余括号、格式脏东西，在展示层就地改掉。
 * 只改显示，不改存档原文——导出和同步仍然是原始内容。
 */
export const TextRulesPanel: React.FC = () => {
  const { textRules, setTextRules } = useAppStore();
  const [preview, setPreview] = useState(PREVIEW_TEXT);

  const update = (id: string, patch: Partial<TextRule>) => {
    setTextRules(textRules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
  };
  const remove = (id: string) => {
    setTextRules(textRules.filter((rule) => rule.id !== id));
  };
  const addRule = () => setTextRules([...textRules, makeRule()]);

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-xs leading-relaxed text-fg-muted">
          按顺序执行：先按查找内容替换，再显示出来。只影响界面上的文字，存档与导出保持原文
        </p>
        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
          <Button
            size="sm"
            variant="art"
            icon={<Sparkles className="h-3.5 w-3.5" />}
            onClick={() =>
              setTextRules([
                ...textRules,
                ...RULE_TEMPLATES.map((tpl) => makeRule({ ...tpl, enabled: false })),
              ])
            }
            title="加入三条常用示例（默认不启用）"
          >
            示例
          </Button>
          <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={addRule}>
            添加规则
          </Button>
        </div>
      </div>

      {textRules.length === 0 ? (
        <EmptyState
          icon={<Sparkles className="h-5 w-5" />}
          title="还没有规则"
          hint="想让模型少说「（注：……）」、把 ... 统一成 ……，都可以在这里加一条。"
        />
      ) : (
        <div className="space-y-2">
          {textRules.map((rule, index) => {
            const err = ruleError(rule);
            return (
              <div key={rule.id} className="space-y-2 rounded-xl border border-line bg-raised p-3">
                <div className="flex items-center gap-2">
                  <span className="w-5 shrink-0 text-[11px] tabular-nums text-fg-subtle">
                    {index + 1}
                  </span>
                  <Input
                    type="text"
                    value={rule.name}
                    onChange={(e) => update(rule.id, { name: e.target.value })}
                    placeholder="规则名称（只是给你自己看的）"
                    className="flex-1 py-1.5"
                  />
                  <label className="flex shrink-0 items-center gap-1 text-[11px] text-fg-muted">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => update(rule.id, { enabled: e.target.checked })}
                      className="accent-accent"
                    />
                    启用
                  </label>
                  <IconButton size="icon-sm" label="删除规则" onClick={() => remove(rule.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-fg-muted">查找</span>
                    <Textarea
                      rows={2}
                      value={rule.find}
                      onChange={(e) => update(rule.id, { find: e.target.value })}
                      placeholder={rule.isRegex ? '（注：[^）]*）' : '要替换掉的原文'}
                      className="py-1.5 font-mono text-[12px]"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-fg-muted">替换为（留空即删除）</span>
                    <Textarea
                      rows={2}
                      value={rule.replace}
                      onChange={(e) => update(rule.id, { replace: e.target.value })}
                      placeholder="替换后的文字"
                      className="py-1.5 font-mono text-[12px]"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-fg-muted">
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={rule.isRegex}
                      onChange={(e) => update(rule.id, { isRegex: e.target.checked })}
                      className="accent-accent"
                    />
                    按正则
                  </label>
                  {rule.isRegex && (
                    <label className="flex items-center gap-1">
                      flags
                      <Input
                        type="text"
                        value={rule.flags}
                        onChange={(e) => update(rule.id, { flags: e.target.value })}
                        placeholder="gi"
                        className="max-w-16 px-1.5 py-1 text-center font-mono"
                      />
                    </label>
                  )}
                </div>

                {err && <Alert tone="danger" icon={false}>{`正则写错了：${err}`}</Alert>}
              </div>
            );
          })}
        </div>
      )}

      <div className="space-y-1.5 rounded-xl border border-line bg-inset p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-fg">效果预览</span>
          <Button size="xs" variant="ghost" onClick={() => setPreview(PREVIEW_TEXT)}>
            重置
          </Button>
        </div>
        <Textarea
          rows={4}
          value={preview}
          onChange={(e) => setPreview(e.target.value)}
          className="py-1.5 font-mono text-[12px]"
        />
        <div className="rounded-lg border border-line bg-surface px-3 py-2">
          <MessageContent content={applyTextRules(preview, textRules)} />
        </div>
      </div>
    </div>
  );
};
