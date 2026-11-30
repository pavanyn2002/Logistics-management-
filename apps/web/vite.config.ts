import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The API is always reached through the same origin under /api, in dev, preview and production.
const proxy = {
  '/api': { target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000', changeOrigin: false },
};

export default defineConfig({
  plugins: [react()],
  server: { proxy },
  preview: { proxy, port: 4173, strictPort: true },
  build: { outDir: 'dist', sourcemap: false },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
