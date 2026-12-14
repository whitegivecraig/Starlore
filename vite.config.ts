import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { exposeLan, localLlmProxyPlugin } from './scripts/devProxyPlugin.ts'

// 向后兼容：此前从 vite.config.ts 引入的本地代理中间件，现迁往 scripts/devProxyPlugin.ts
export { createLocalProxyMiddleware } from './scripts/devProxyPlugin.ts'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string
}
const appVersion = pkg.version || '0.2.0'

// 部署到子路径时：VITE_BASE=rp npm run build  →  base 变成 /rp/
// 不传或传 / 则按根路径构建，方便本地 dev / preview
const rawBase = process.env.VITE_BASE?.trim() || '/'
const base =
  rawBase === '/' ? '/' : `/${rawBase.replace(/^\/+|\/+$/g, '')}/`

export default defineConfig({
  base,
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  server: { host: exposeLan ? true : '127.0.0.1' },
  preview: { host: exposeLan ? true : '127.0.0.1' },
  plugins: [react(), tailwindcss(), localLlmProxyPlugin()],
  build: {
    // 主入口长期被「单个 500kB+ chunk」警告盯着；拆 vendor 后按真实首屏体积设阈值。
    // 当前主块 ~403kB（已含 appUpdater/反馈等必然静态引用的模块），留出迭代余量
    chunkSizeWarningLimit: 448,
    rollupOptions: {
      output: {
        /**
         * Rolldown 的分包配置（`output.manualChunks` 已 deprecated，且只接受函数形式）。
         *
         * 目标不是「减少首屏字节」——静态引用该下的还是会下——而是把几乎不变的运行时
         * 与天天在改的业务代码分开：react / 图标库单独成块后可以长期缓存，
         * 业务迭代时用户只需重新下载 main 块。
         *
         * 真正减少首屏字节要靠动态 import：见 SessionsDrawer 里的 importAssets。
         */
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 3,
            },
            {
              name: 'icons',
              test: /node_modules[\\/]lucide-react[\\/]/,
              priority: 2,
            },
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
})
