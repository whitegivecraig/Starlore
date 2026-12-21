import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { tryAutoReloadForChunk } from './components/ui/lazyRetry.ts'
import { initUiSkinAndApi } from './utils/uiSkins.ts'
import { loadReadingPrefs } from './utils/readingPrefs.ts'
import { applyReadingPrefsToRoot } from './utils/readingPrefsDom.ts'

initUiSkinAndApi();
// 首帧渲染前先把阅读偏好写进 CSS 变量，避免刷新时光标 / 字号闪一下
applyReadingPrefsToRoot(loadReadingPrefs());

// Vite 动态分片预加载失败（常见于刚发版后旧标签页点击未加载模块）时自动刷新恢复
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  tryAutoReloadForChunk();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
