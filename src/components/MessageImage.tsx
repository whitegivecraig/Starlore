import React, { useEffect } from 'react';
import { Download, X } from 'lucide-react';
import { IconButton } from './ui/index.ts';
import { BACK_PRIORITY_SUBMENU } from '../utils/androidBackStack.ts';
import { useAndroidBack } from '../hooks/useAndroidBack.ts';
import type { MessageImage as MessageImageType } from '../types/index.ts';

/** 气泡里的配图：点击开大图，高度受限，不抢正文的注意力 */
export const MessageImageCard: React.FC<{
  image: MessageImageType;
  onOpen: () => void;
}> = ({ image, onOpen }) => (
  <button
    type="button"
    onClick={onOpen}
    className="group/img relative block w-full overflow-hidden rounded-xl border border-line bg-inset cursor-pointer"
    title="点击查看大图"
  >
    <img
      src={image.url}
      alt="剧情配图"
      loading="lazy"
      className="max-h-[380px] w-full object-cover transition-transform duration-300 group-hover/img:scale-[1.02]"
    />
    <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] text-white/85 opacity-0 backdrop-blur transition-opacity group-hover/img:opacity-100">
      查看大图
    </span>
  </button>
);

export const ImageLightbox: React.FC<{
  image: MessageImageType;
  onClose: () => void;
}> = ({ image, onClose }) => {
  useAndroidBack(true, onClose, true, BACK_PRIORITY_SUBMENU);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[90] flex flex-col items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="配图大图"
      onClick={onClose}
    >
      <div
        className="flex max-h-full w-full max-w-3xl flex-col gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] text-slate-400">
            {image.model ? `${image.model} · ` : ''}
            {image.size || ''}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <a
              href={image.url}
              download={`starlore-${image.createdAt}.jpg`}
              className="flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/20"
              title="保存图片"
              onClick={(e) => e.stopPropagation()}
            >
              <Download className="h-3.5 w-3.5" />
              保存
            </a>
            <IconButton
              label="关闭大图"
              onClick={onClose}
              className="text-slate-300 hover:bg-white/15"
            >
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        </div>

        <img
          src={image.url}
          alt="剧情配图"
          className="max-h-[75dvh] w-full rounded-xl border border-white/10 object-contain"
        />

        {image.prompt && (
          <details className="text-[11px] text-slate-400">
            <summary className="cursor-pointer select-none hover:text-slate-200">
              查看生成提示词
            </summary>
            <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-white/[0.04] p-2 leading-relaxed">
              {image.prompt}
            </p>
          </details>
        )}
      </div>
    </div>
  );
};
