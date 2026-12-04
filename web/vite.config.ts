import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

/**
 * 开发期把 /api 与 /static 反代到 FastAPI（8099），生产期由 FastAPI 直接托管 dist。
 * 这样浏览器里永远是同源请求，不需要为环境写两套 API 基址。
 */
const BACKEND = process.env.XIYUE_API ?? 'http://127.0.0.1:8099'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5199,
    strictPort: true,
    proxy: {
      '/api': { target: BACKEND, changeOrigin: true },
      '/static': { target: BACKEND, changeOrigin: true },
    },
  },
  /* 预览生产包时也要能打到后端。
     dist 里的请求是同源的 /api/*，没有 proxy 就是 404 —— 于是"编排点了没反应"。
     注意预览端口必须避开后端端口：同端口会让 proxy 转发回自己。 */
  preview: {
    port: 8100,
    strictPort: true,
    proxy: {
      '/api': { target: BACKEND, changeOrigin: true },
      '/static': { target: BACKEND, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // 舞台引擎是一整块大模块，单独分出来，避免首屏被它拖慢
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes('/node_modules/three/') || id.endsWith('/src/stage/page-turn.js')) return 'page-turn'
          return id.includes('/src/stage/') ? 'stage-engine' : undefined
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.spec.ts'],
  },
})
