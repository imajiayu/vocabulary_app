import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import { courseDefinitions } from './src/features/courses/build/definitionsPlugin'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [vue(), courseDefinitions()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
    host: '0.0.0.0',
    open: true,
    proxy: {
      // 所有后端路由统一走 5001：/api/relations/* · /api/tts/* · /api/ai/* · /api/health
      '/api': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    rollupOptions: {
      output: {
        chunkFileNames: 'js/[name]-[hash].js',
        entryFileNames: 'js/[name]-[hash].js',
        assetFileNames: '[ext]/[name]-[hash].[ext]',
        manualChunks: {
          'vue-vendor': ['vue', 'vue-router', 'pinia'],
          'echarts': ['echarts/core', 'echarts/charts', 'echarts/components', 'echarts/renderers'],
        },
      },
    },
    chunkSizeWarningLimit: 500,
  },
  test: {
    // 固定的假凭证：单测不依赖 .env.local（CI 干净检出也能跑），也绝不会连到真实 Supabase
    env: {
      VITE_SUPABASE_URL: 'http://localhost:54321',
      VITE_SUPABASE_ANON_KEY: 'test-anon-key',
      VITE_API_BASE_URL: '',
    },
  },
})
