import React from 'react';

/**
 * 头像既可能是 emoji，也可能是 AI 画像（data URL / http 链接）。
 * 各处列表直接插值 emoji 会在一行里铺满 base64，所以统一走这个组件。
 */
export const AvatarInline: React.FC<{ value: string; className?: string }> = ({
  value,
  className = '',
}) => {
  const isImage = !!value && (value.startsWith('data:') || value.startsWith('http'));
  if (isImage) {
    return (
      <img
        src={value}
        alt=""
        // 外链头像不外带 referer，减少第三方站点拿到的信息
        referrerPolicy="no-referrer"
        loading="lazy"
        className={`object-cover rounded-full shrink-0 ${className}`}
      />
    );
  }
  return <span className={`shrink-0 ${className}`}>{value || '✨'}</span>;
};
