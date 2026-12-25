import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Brain,
  Check,
  Lightbulb,
  Package,
  Play,
  PlugZap,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { ONBOARDING_STEPS, type OnboardingIcon } from '../data/onboardingSteps.ts';
import { markOnboardingSeen } from '../utils/onboarding.ts';
import { Button, Modal } from './ui/index.ts';

const STEP_ICONS: Record<OnboardingIcon, React.ReactNode> = {
  sparkles: <Sparkles className="h-5 w-5" />,
  plug: <PlugZap className="h-5 w-5" />,
  play: <Play className="h-5 w-5" />,
  book: <BookOpen className="h-5 w-5" />,
  brain: <Brain className="h-5 w-5" />,
  package: <Package className="h-5 w-5" />,
  wand: <Wand2 className="h-5 w-5" />,
};

interface OnboardingTourProps {
  open: boolean;
  onClose: () => void;
  /** 步骤内「去配置模型」等跳转：由 App 关掉教程并打开设置页对应标签 / 锚点 */
  onOpenSettings: (tab: string, anchor?: string, opts?: { openWizard?: boolean }) => void;
  onOpenButler: () => void;
}

/**
 * 新手教程：分步向导，首次启动由 App.tsx 自动弹出一次。
 * 关闭（无论走完还是跳过）都会写入「已看过」标记，之后靠设置页按钮重看。
 */
export const OnboardingTour: React.FC<OnboardingTourProps> = ({
  open,
  onClose,
  onOpenSettings,
  onOpenButler,
}) => {
  // 每次打开由 App 换 key 重新挂载，天然回到第 1 步
  const [index, setIndex] = useState(0);

  const step = ONBOARDING_STEPS[index];
  const isLast = index === ONBOARDING_STEPS.length - 1;

  const finish = () => {
    markOnboardingSeen();
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={finish}
      z={80}
      maxWidthClass="max-w-lg"
      icon={<Sparkles className="h-4 w-4 text-accent" />}
      title={`新手教程 · 第 ${index + 1} / ${ONBOARDING_STEPS.length} 步`}
      subtitle={step.title}
      closeLabel="跳过教程"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={finish}>
            跳过
          </Button>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={index === 0}
              icon={<ArrowLeft className="h-3.5 w-3.5" />}
              onClick={() => setIndex((v) => Math.max(0, v - 1))}
            >
              上一步
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={
                isLast ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <ArrowRight className="h-3.5 w-3.5" />
                )
              }
              onClick={() => (isLast ? finish() : setIndex((v) => v + 1))}
            >
              {isLast ? '开始体验' : '下一步'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        {/* 进度条 */}
        <div className="h-1 overflow-hidden rounded-full bg-inset">
          <div
            className="h-full rounded-full bg-accent transition-all"
            style={{ width: `${((index + 1) / ONBOARDING_STEPS.length) * 100}%` }}
          />
        </div>

        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            {STEP_ICONS[step.icon]}
          </span>
          <div className="space-y-2">
            {step.body.map((para, i) => (
              <p key={i} className="text-[13px] leading-relaxed text-fg">
                {para}
              </p>
            ))}
          </div>
        </div>

        {step.tip && (
          <div className="flex items-start gap-2 rounded-xl border border-line bg-inset/60 px-3 py-2">
            <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
            <p className="text-[12px] leading-relaxed text-fg-muted">{step.tip}</p>
          </div>
        )}

        {step.actions && step.actions.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {step.actions.map((a) => (
              <Button
                key={a.label}
                size="sm"
                variant="secondary"
                icon={
                  a.kind === 'butler' ? (
                    <Wand2 className="h-3.5 w-3.5" />
                  ) : (
                    <ArrowRight className="h-3.5 w-3.5" />
                  )
                }
                onClick={() =>
                  a.kind === 'butler'
                    ? onOpenButler()
                    : onOpenSettings(
                        a.tab ?? 'api',
                        a.anchor,
                        a.openWizard ? { openWizard: true } : undefined
                      )
                }
              >
                {a.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
};
