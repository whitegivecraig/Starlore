import React, { useState } from 'react';

/**
 * 头像既可能是 emoji，也可能是 AI 画像（data URL / http 链接）。
 * 各处列表直接插值 emoji 会在一行里铺满 base64，所以统一走这个组件。
 * 外链头像加载失败（图床挂了 / 防盗链 / 离线）时回退成默认星芒，不显示裂图占位。
 */
export const AvatarInline: React.FC<{ value: string; className?: string }> = ({
  value,
  className = '',
}) => {
  // 记录「哪一条地址加载失败」，地址换了自然重新尝试，无需 effect 里重置状态
  const [failedValue, setFailedValue] = useState<string | null>(null);
  const isImage = !!value && (value.startsWith('data:') || value.startsWith('http'));
  const failed = failedValue !== null && failedValue === value;
  if (isImage && !failed) {
    return (
      <img
        src={value}
        alt=""
        // 外链头像不外带 referer，减少第三方站点拿到的信息
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailedValue(value)}
        className={`object-cover rounded-full shrink-0 ${className}`}
      />
    );
  }
  return <span className={`shrink-0 ${className}`}>{isImage ? '✨' : value || '✨'}</span>;
};
