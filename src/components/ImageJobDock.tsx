import React from 'react';
import { AlertTriangle, Check, ImagePlus, Loader2, RotateCcw, X } from 'lucide-react';
import { Button, IconButton } from './ui/index.ts';
import type { MessageImage } from '../types/index.ts';

/**
 * 后台配图任务。生图接口动辄十几二十秒，让用户盯着弹窗等不合理：
 * 提交后立刻关掉工作台，任务在这里排队跑，跑完浮一张卡片提醒，一键采用到消息上。
 */
export interface ImageJob {
  id: string;
  sessionId: string;
  sessionTitle: string;
  messageId: string;
  prompt: string;
  size: string;
  status: 'running' | 'done' | 'error';
  image?: MessageImage;
  error?: string;
}

interface ImageJobDockProps {
  jobs: ImageJob[];
  onAdopt: (id: string) => void;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
  onPreview: (image: MessageImage) => void;
}

export const ImageJobDock: React.FC<ImageJobDockProps> = ({
  jobs,
  onAdopt,
  onRetry,
  onDismiss,
  onPreview,
}) => {
  if (jobs.length === 0) return null;

  return (
    <div
      className="pointer-events-none absolute bottom-28 right-3 z-40 flex w-[min(19rem,calc(100%-1.5rem))] flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      {jobs.map((job) => {
        const preview = job.image;
        return (
          <div
            key={job.id}
            className="pointer-events-auto rounded-xl border border-line-strong bg-raised/95 p-2.5 shadow-pop backdrop-blur"
          >
            <div className="flex items-start gap-2">
              {job.status === 'running' && (
                <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-art" />
              )}
              {job.status === 'error' && (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
              )}
              {job.status === 'done' && preview && (
                <button
                  type="button"
                  onClick={() => onPreview(preview)}
                  className="shrink-0 cursor-pointer"
                  title="查看大图"
                >
                  <img
                    src={preview.url}
                    alt="生成的配图"
                    className="h-10 w-10 rounded-lg border border-line object-cover"
                  />
                </button>
              )}

              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium text-fg">
                  {job.status === 'running'
                    ? '正在生成配图…'
                    : job.status === 'done'
                      ? '配图已完成'
                      : '配图失败'}
                </p>
                <p className="mt-0.5 max-h-8 overflow-hidden text-[10px] leading-relaxed text-fg-subtle">
                  {job.status === 'error' ? job.error : job.sessionTitle}
                </p>
              </div>

              <IconButton
                size="icon-sm"
                label={job.status === 'running' ? '取消这次配图' : '关闭提示'}
                onClick={() => onDismiss(job.id)}
              >
                <X className="h-3 w-3" />
              </IconButton>
            </div>

            {job.status === 'done' && preview && (
              <div className="mt-2 flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="success"
                  icon={<Check className="h-3 w-3" />}
                  onClick={() => onAdopt(job.id)}
                >
                  采用到这条消息
                </Button>
                <Button
                  size="xs"
                  icon={<ImagePlus className="h-3 w-3" />}
                  onClick={() => onPreview(preview)}
                >
                  查看
                </Button>
              </div>
            )}

            {job.status === 'error' && (
              <div className="mt-2 flex items-center gap-1.5">
                <Button
                  size="xs"
                  icon={<RotateCcw className="h-3 w-3" />}
                  onClick={() => onRetry(job.id)}
                >
                  重试
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
