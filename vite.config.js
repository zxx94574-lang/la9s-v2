import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react()],
  // 服务器版（--mode server）：本地数据库引擎换成空壳，少打包约 400 KB
  resolve: mode === 'server' ? { alias: [{ find: /^@electric-sql\/pglite(\/contrib\/pgcrypto)?$/, replacement: fileURLToPath(new URL('./src/db/pglite.stub.js', import.meta.url)) }] } : {},
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  worker: { format: 'es' },
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 4000,
    // artifact 版只能是一个 JS: 按需加载的模块 (Excel 导出) 也内联进去
    rollupOptions: process.env.VITE_ARTIFACT === '1' ? { output: { inlineDynamicImports: true } } : {} },
}));
