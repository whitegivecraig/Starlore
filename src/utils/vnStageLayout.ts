/** 同屏最多展示的在场角色数：再多就挤成一排豆子，视觉小说只留主位 */
export const MAX_ON_STAGE = 3;

/**
 * 竖屏立绘槽位宽度上限：按人数等分舞台，避免固定 26vw 在 360px 宽时
 * 让 3 人互相挤压、2 人又空出大片留白。
 */
export function resolveStageSlotMaxWidth(count: number): string {
  const safe = Number.isFinite(count) ? Math.floor(count) : 0;
  if (safe <= 1) return '62%';
  if (safe === 2) return '44%';
  return '32%';
}
