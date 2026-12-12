import { useEffect } from 'react';
import { resolveViewportInset } from '../utils/mobileViewport.ts';

/**
 * 把可视视口（visualViewport）尺寸同步到 :root：
 * - `--app-vv-h` 当前可视高度；
 * - `--app-vv-top` 可视区域顶部偏移。
 * 底部弹窗与抽屉用这两个变量定位，软键盘弹出时自动抬到键盘之上。
 * 不支持 visualViewport 的浏览器回退到 window.innerHeight，行为与原来一致。
 */
export function useViewportInsets(): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const root = document.documentElement;
    const viewport = window.visualViewport;

    const apply = () => {
      const inset = resolveViewportInset({
        layoutHeight: window.innerHeight,
        visualHeight: viewport?.height,
        offsetTop: viewport?.offsetTop,
      });
      root.style.setProperty('--app-vv-h', `${Math.round(inset.height)}px`);
      root.style.setProperty('--app-vv-top', `${Math.round(inset.top)}px`);
    };

    apply();
    viewport?.addEventListener('resize', apply);
    viewport?.addEventListener('scroll', apply);
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
    return () => {
      viewport?.removeEventListener('resize', apply);
      viewport?.removeEventListener('scroll', apply);
      window.removeEventListener('resize', apply);
      window.removeEventListener('orientationchange', apply);
      root.style.removeProperty('--app-vv-h');
      root.style.removeProperty('--app-vv-top');
    };
  }, []);
}
