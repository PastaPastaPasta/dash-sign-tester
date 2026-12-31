import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  optimizeDeps: { exclude: ['@dashevo/evo-sdk', '@dashevo/wasm-sdk'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 16000 },
})
