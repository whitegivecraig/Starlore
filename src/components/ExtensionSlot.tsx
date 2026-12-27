import React, { Suspense, lazy, useContext, useMemo } from 'react';
import { AppConfigContext } from '../store/useAppStore.ts';
import type { StarloreExtension } from '../types/index.ts';

/**
 * 轻量扩展槽位：
 * - 无匹配启用扩展时返回 null（零 DOM、零 CSS、不下载 SandboxFrame chunk）；
 * - 内部 lazy() 按需加载 SandboxFrame，避免拖大首屏入口包体；
 * - 内联极简槽位匹配，避免把 extensionManifestV2 / extensionRegistry 拉入主入口。
 */
const LazySandboxFrame = lazy(() =>
  import('./SandboxFrame.tsx').then((m) => ({ default: m.SandboxFrame }))
);

export type ExtensionSlotName = 'side-panel' | 'composer-bar' | 'message-footer';

interface ExtensionSlotProps {
  slot: ExtensionSlotName;
  onSendDirective?: (text: string) => void;
}

type SlottedExt = StarloreExtension & { slots?: readonly string[] };

const matchesSlot = (ext: SlottedExt, slot: ExtensionSlotName): boolean => {
  if (!ext.enabled) return false;
  if (Array.isArray(ext.slots) && ext.slots.length > 0) return ext.slots.includes(slot);
  return (ext.mount || 'side-panel') === slot;
};

export const ExtensionSlot: React.FC<ExtensionSlotProps> = React.memo(({ slot, onSendDirective }) => {
  const cfg = useContext(AppConfigContext);
  const extensions = cfg?.extensions;

  const matched = useMemo(() => {
    if (!extensions || extensions.length === 0) return [];
    return (extensions as SlottedExt[]).filter((ext) => matchesSlot(ext, slot));
  }, [extensions, slot]);

  if (matched.length === 0) return null;

  return (
    <Suspense fallback={null}>
      {matched.map((ext) => (
        <LazySandboxFrame
          key={`${slot}:${ext.id}`}
          extId={ext.id}
          html={ext.html}
          title={ext.name}
          permissions={ext.permissions}
          onSendDirective={onSendDirective}
        />
      ))}
    </Suspense>
  );
});
