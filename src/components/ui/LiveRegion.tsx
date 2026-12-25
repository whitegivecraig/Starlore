import React, { useEffect, useRef, useState } from 'react';
import { ANNOUNCE_EVENT } from '../../utils/announce.ts';

/** 挂载于 App 根部的视觉隐藏实时播报区 */
export const LiveRegion: React.FC = () => {
  const [text, setText] = useState('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (!detail) return;
      // 先清空再写入，确保相同文案隔一段时间后也能重新触发读屏
      setText('');
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setText(detail);
        timerRef.current = null;
      }, 20);
    };
    window.addEventListener(ANNOUNCE_EVENT, handler);
    return () => {
      window.removeEventListener(ANNOUNCE_EVENT, handler);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
    >
      {text}
    </div>
  );
};
