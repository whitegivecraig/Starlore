import React, { Suspense } from 'react';

/** 顶栏菜单里的阅读字号快捷行按需加载，不占首屏入口预算 */
const ReadingQuickItemInner = React.lazy(() =>
  import('./ReadingQuickItem.tsx').then((m) => ({ default: m.ReadingQuickItem }))
);

export const ReadingQuickItem: React.FC = () => (
  <Suspense fallback={null}>
    <ReadingQuickItemInner />
  </Suspense>
);