import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { tryAutoReloadForChunk } from './components/ui/lazyRetry.ts'
import { initUiSkinAndApi } from './utils/uiSkins.ts'

initUiSkinAndApi();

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
