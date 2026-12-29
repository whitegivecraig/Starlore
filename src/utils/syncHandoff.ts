/**
 * 手机 → 电脑编排接力（Mobile ↔ Desktop Handoff）
 *
 * 手机上做世界书 / 预设编排 / 扩展面板太繁琐：点击引导条只负责「打开导出同步码流程并聚焦」，
 * 不得在打开时自动生成、上传或导出任何内容——尤其是绝不能自动导出 API Key
 * （同步包本身在 buildSyncBundle / stripStateSecrets 阶段就已清空全部凭据）。
 */

/** 与 Tailwind 的 md 断点（768px）对齐：≤767px 视为手机端 */
export const DESKTOP_HANDOFF_MEDIA_QUERY = '(max-width: 767px)';

export interface DesktopHandoffIntent {
  /** 固定落在「导出同步码」模式：手机生成短码 → 电脑导入接力 */
  mode: 'export';
  /** 自动滚动并聚焦到导出操作区（局域网中转 / 云端短码 / 离线码） */
  focusExport: true;
  /** 永远不自动开始导出：必须由用户手动点击生成按钮 */
  autoStart: false;
}

export function buildDesktopHandoffIntent(): DesktopHandoffIntent {
  return { mode: 'export', focusExport: true, autoStart: false };
}