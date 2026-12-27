import type { ExtensionPermission } from '../types/index.ts';

/** 聊天气泡内联 HTML 卡片的默认权限：只读变量；写变量必须由用户逐卡显式放行 */
export const INLINE_CARD_READ_PERMISSIONS: ExtensionPermission[] = ['vars:read'];
export const INLINE_CARD_WRITE_PERMISSIONS: ExtensionPermission[] = ['vars:read', 'vars:write'];

const WRITE_API_RE = /\b(?:setVar|setVariable|updateVars)\s*\(/;

/** 卡片脚本是否调用了会写变量的桥接 API（据此决定是否展示「允许此卡片修改变量」） */
export function inlineCardNeedsVarsWrite(html: string): boolean {
  return WRITE_API_RE.test(html);
}

export function resolveInlineCardPermissions(
  html: string,
  writeGranted: boolean
): ExtensionPermission[] {
  return writeGranted && inlineCardNeedsVarsWrite(html)
    ? INLINE_CARD_WRITE_PERMISSIONS
    : INLINE_CARD_READ_PERMISSIONS;
}
