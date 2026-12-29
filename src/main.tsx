import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { tryAutoReloadForChunk } from './components/ui/lazyRetry.ts'
import { initUiSkinAndApi } from './utils/uiSkins.ts'
import { watchAndroidSystemBars } from './utils/androidSystemBars.ts'
import { loadReadingPrefs } from './utils/readingPrefs.ts'
import { applyReadingPrefsToRoot } from './utils/readingPrefsDom.ts'

initUiSkinAndApi();
// Android 原生状态栏 / 导航栏跟随当前皮肤底色（含琥珀羊皮卷 / 浅色 / 自定义）
watchAndroidSystemBars();
// 首帧渲染前先把阅读偏好写进 CSS 变量，避免刷新时光标 / 字号闪一下
applyReadingPrefsToRoot(loadReadingPrefs());

// Vite 动态分片预加载失败（常见于刚发版后旧标签页点击未加载模块）时自动刷新恢复
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  tryAutoReloadForChunk();
});

declare global {
  interface Window {
    __STARLORE_MOUNTED__?: boolean;
    __TAURI_INTERNALS__?: {
      invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    };
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

window.__STARLORE_MOUNTED__ = true;
// 通知桌面端已完成首帧挂载，停止启动期 WebView2 GPU 崩溃观察并清理启动探针
if (typeof window.__TAURI_INTERNALS__?.invoke === 'function') {
  void window.__TAURI_INTERNALS__.invoke('app_ready').catch(() => {});
}
