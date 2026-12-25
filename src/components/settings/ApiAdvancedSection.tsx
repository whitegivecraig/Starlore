import React from 'react';
import { ChevronRight, Sliders } from 'lucide-react';
import { DEFAULT_API_CONFIG } from '../../data/defaults.ts';
import type { ApiConfig } from '../../types/index.ts';
import { Button, Field, Range, SectionCard, Switch, Textarea } from '../ui/index.ts';

interface ApiAdvancedSectionProps {
  apiConfig: ApiConfig;
  updateApiConfig: (patch: Partial<ApiConfig>) => void;
}

export const ApiAdvancedSection: React.FC<ApiAdvancedSectionProps> = ({
  apiConfig,
  updateApiConfig,
}) => (
  <details
    data-setting-anchor="api-advanced"
    className="group rounded-xl border border-line bg-surface/40"
  >
    <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-3.5 py-2.5 text-xs font-medium text-fg hover:bg-hover/60">
      <span className="inline-flex items-center gap-2">
        <Sliders className="h-3.5 w-3.5 text-accent" />
        进阶参数与自动化（采样 / 思考开关 / 后台任务 / 导演指令）
      </span>
      <ChevronRight className="h-3.5 w-3.5 text-fg-muted transition-transform group-open:rotate-90" />
    </summary>
    <div className="border-t border-line/60 p-3">
      <SectionCard title="进阶调优与自动化" icon={<Sliders className="h-3.5 w-3.5 text-accent" />}>
        <details className="rounded-[var(--radius-control)] border border-line bg-inset px-3 py-2">
          <summary className="cursor-pointer select-none text-xs text-fg">
            高级采样（中英混杂 / 脏 token 调优）
          </summary>
          <div className="space-y-3 pt-3">
            <p className="text-[11px] leading-relaxed text-fg-subtle">
              本地小模型偶尔会在中文里蹦出孤立英文词（如「Tell 出来」「笑 pocket 一下」），
              本质是长尾低概率 token 被抽中，Q4 量化会加剧这一点。压低创意度 + 截断长尾通常能解决。
              min_p 与重复惩罚只对本地服务发送，云端接口不会收到不支持的字段。
            </p>
            <Field label={`top_p 核采样 (${apiConfig.topP ?? 0.9})`}>
              <Range
                min="0.5"
                max="1"
                step="0.05"
                value={apiConfig.topP ?? 0.9}
                onChange={(e) => updateApiConfig({ topP: parseFloat(e.target.value) })}
              />
            </Field>
            <Field label={`min_p 长尾阈值 (${apiConfig.minP ?? 0.05})`}>
              <Range
                min="0"
                max="0.2"
                step="0.01"
                value={apiConfig.minP ?? 0.05}
                onChange={(e) => updateApiConfig({ minP: parseFloat(e.target.value) })}
              />
            </Field>
            <Field label={`重复惩罚 (${apiConfig.repetitionPenalty ?? 1.05})`}>
              <Range
                min="1"
                max="1.3"
                step="0.01"
                value={apiConfig.repetitionPenalty ?? 1.05}
                onChange={(e) =>
                  updateApiConfig({ repetitionPenalty: parseFloat(e.target.value) })
                }
              />
            </Field>
            <Button
              size="xs"
              onClick={() =>
                updateApiConfig({
                  temperature: DEFAULT_API_CONFIG.temperature,
                  topP: DEFAULT_API_CONFIG.topP,
                  minP: DEFAULT_API_CONFIG.minP,
                  repetitionPenalty: DEFAULT_API_CONFIG.repetitionPenalty,
                })
              }
            >
              恢复推荐值（温度 0.75 / top_p 0.9 / min_p 0.05）
            </Button>
          </div>
        </details>

        <Switch
          checked={apiConfig.disableThinking !== false}
          onChange={(checked) => updateApiConfig({ disableThinking: checked })}
          label="关闭模型思考（推荐本地推理开启）"
          description="思考型模型会先跑几百 token 的推理再开口，首字要等好几秒。关掉后直接出正文。"
        />

        <Switch
          checked={apiConfig.autoCast !== false}
          onChange={(checked) => updateApiConfig({ autoCast: checked })}
          label="剧情自动登场人物（推荐开启）"
          description="模型会按剧情需要自然引入新人物，并在聊天里自动登记成角色卡，挂到当前存档的「登场人物」里。关掉后回到「只有主角 + 我的面具」的经典模式。"
        />

        <Switch
          checked={apiConfig.innerThought === true}
          onChange={(checked) => updateApiConfig({ innerThought: checked })}
          label="两段式内心独白（导演 2.0，默认关闭）"
          description="每次回复前先让当前角色单独写 1–2 句只有自己知道的动机与判断，再据此生成正文，气泡里可折叠查看。独白不会进入其他角色的上下文；会多一次模型调用，建议在「旁路小模型」里把「导演内心独白」分流到小模型（旁路失败会直接跳过，不会让主模型多等一轮），也可在角色卡上按角色开关。"
        />

        <Switch
          checked={apiConfig.autoWorldState !== false}
          onChange={(checked) => updateApiConfig({ autoWorldState: checked })}
          label="世界账本自动演化（推荐开启）"
          description="每轮回复后让模型或旁路小模型输出一条增量补丁，自动更新地点、时间、天气、在场人物与关键物品；同时自动记录「离队去向与返程约定」，到点自然把角色带回场内。关掉后只能在世界状态面板手动编辑。"
        />

        <Switch
          checked={apiConfig.autoRefineCards === true}
          onChange={(checked) => updateApiConfig({ autoRefineCards: checked })}
          label="自动优化角色卡（默认关闭，按需开启）"
          description="开启后会在空闲或累积新对话时在后台调用当前文本模型，微调性格细节、口吻、场景与外观（不动姓名、头像与开场白）。注意：后台调用会额外消耗 Token 额度；按量付费用户建议保持关闭，需要时到「登场角色」手动点优化。注意：自动优化会直接写回全局角色卡；如果你用同一角色玩多条不同年代或平行时间线，建议保持关闭以免设定跨线串味。"
        />

        {apiConfig.autoRefineCards === true && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={`空闲多久后优化（${apiConfig.autoRefineIdleMinutes ?? 2} 分钟）`}>
                <Range
                  min="1"
                  max="15"
                  step="1"
                  value={apiConfig.autoRefineIdleMinutes ?? 2}
                  onChange={(e) =>
                    updateApiConfig({ autoRefineIdleMinutes: parseInt(e.target.value, 10) || 2 })
                  }
                />
              </Field>
              <Field label={`累计多少条新消息后优化（${apiConfig.autoRefineMessageThreshold ?? 16} 条）`}>
                <Range
                  min="6"
                  max="60"
                  step="2"
                  value={apiConfig.autoRefineMessageThreshold ?? 16}
                  onChange={(e) =>
                    updateApiConfig({
                      autoRefineMessageThreshold: parseInt(e.target.value, 10) || 16,
                    })
                  }
                />
              </Field>
            </div>
            <p className="-mt-1 text-[11px] leading-relaxed text-fg-subtle">
              若同一角色卡用于多条平行 / 不同年代时间线，建议保持本开关关闭，避免一条线的设定被自动写进另一条。
            </p>
          </>
        )}

        <Switch
          checked={apiConfig.autoSummary === true}
          onChange={(checked) => updateApiConfig({ autoSummary: checked })}
          label="长剧情自动总结（默认关闭，按需开启）"
          description="开启后在攒够对话条数且空闲时，自动调用当前模型将旧摘要与新剧情合并为长期记忆。注意：会额外消耗 Token 额度并可能触发云端并发限流；按量付费用户建议保持关闭，改在「剧情记忆」中手动触发总结。"
        />

        {apiConfig.autoSummary === true && (
          <Field
            label={`累计多少条新消息后总结（${apiConfig.autoSummaryMessages ?? 30} 条）`}
            hint="建议 20~50。太短会频繁调用模型，太长则丢失早期细节。"
          >
            <Range
              min="8"
              max="120"
              step="2"
              value={apiConfig.autoSummaryMessages ?? 30}
              onChange={(e) =>
                updateApiConfig({
                  autoSummaryMessages: parseInt(e.target.value, 10) || 30,
                })
              }
            />
          </Field>
        )}

        <Field label="全局导演系统指令（System Directive）">
          <Textarea
            rows={4}
            value={apiConfig.systemDirective}
            onChange={(e) => updateApiConfig({ systemDirective: e.target.value })}
          />
        </Field>
      </SectionCard>
    </div>
  </details>
);
