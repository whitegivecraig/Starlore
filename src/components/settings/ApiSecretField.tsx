import React, { useState } from 'react';
import { ClipboardPaste, Eye, EyeOff } from 'lucide-react';
import { Input } from '../ui/index.ts';

interface ApiSecretFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
}

/**
 * API Key / 代理令牌专用输入控件：
 * - 支持明文/密文切换，避开部分安卓 ROM 对 `type="password"` 强制拉起禁用粘贴的安全键盘；
 * - 提供一键剪贴板粘贴按钮，并在粘贴与失焦时自动去除首尾空白/换行，减少莫名 401。
 */
export const ApiSecretField: React.FC<ApiSecretFieldProps> = ({
  value,
  onChange,
  placeholder,
  ariaLabel,
}) => {
  const [revealed, setRevealed] = useState(false);
  const [pasteHint, setPasteHint] = useState<string | null>(null);

  const handlePaste = async () => {
    setPasteHint(null);
    try {
      const text = await navigator.clipboard.readText();
      const cleaned = text.trim();
      if (!cleaned) {
        setPasteHint('剪贴板为空');
        return;
      }
      onChange(cleaned);
      setPasteHint('已粘贴');
    } catch {
      // 浏览器未授剪贴板读权限时自动切为明文，方便安卓长按直接粘贴
      setRevealed(true);
      setPasteHint('已切换明文，请直接在框内长按粘贴');
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <Input
          type={revealed ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => {
            const trimmed = value.trim();
            if (trimmed !== value) onChange(trimmed);
          }}
          placeholder={placeholder}
          aria-label={ariaLabel}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-0 flex-1 font-mono"
        />
        <button
          type="button"
          onClick={() => setRevealed((v) => !v)}
          aria-label={revealed ? '隐藏密钥' : '显示密钥'}
          title={revealed ? '隐藏密钥' : '显示明文（安卓安全键盘无法粘贴时可切换）'}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-inset text-fg-muted transition-colors hover:bg-hover hover:text-fg cursor-pointer"
        >
          {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={() => void handlePaste()}
          aria-label="从剪贴板粘贴"
          title="从剪贴板一键粘贴并去除首尾空格"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-inset text-fg-muted transition-colors hover:bg-hover hover:text-fg cursor-pointer"
        >
          <ClipboardPaste className="h-4 w-4" />
        </button>
      </div>
      {pasteHint && <p className="text-[11px] text-fg-subtle">{pasteHint}</p>}
    </div>
  );
};
