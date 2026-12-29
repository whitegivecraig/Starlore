import { useEffect } from 'react';
import {
  registerBackHandler,
  BACK_PRIORITY_MODAL,
  type BackCloseHandler,
} from '../utils/androidBackStack.ts';

export {
  BACK_PRIORITY_DRAWER,
  BACK_PRIORITY_MODAL,
  BACK_PRIORITY_SUBMENU,
} from '../utils/androidBackStack.ts';

/** 浮层打开期间注册 Android 返回键关闭回调；关闭或卸载自动注销 */
export function useAndroidBack(
  open: boolean,
  onClose: BackCloseHandler,
  enabled = true,
  priority: number = BACK_PRIORITY_MODAL
): void {
  useEffect(() => {
    if (!open || !enabled) return;
    return registerBackHandler(onClose, priority);
  }, [open, enabled, onClose, priority]);
}