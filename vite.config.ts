/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const PROXY_PORT = process.env.PROXY_PORT ?? '3001';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: `http://localhost:${PROXY_PORT}`, changeOrigin: true },
    },
    watch: { ignored: ['**/src-tauri/**', '**/server/**'] },
  },
  // Lazily imported editors: pre-bundle their deps so first use doesn't trigger a dev reload.
  optimizeDeps: {
    include: [
      'graphql',
      'cm6-graphql',
      '@codemirror/legacy-modes/mode/clike',
      '@codemirror/legacy-modes/mode/go',
      '@codemirror/legacy-modes/mode/javascript',
      '@codemirror/legacy-modes/mode/powershell',
      '@codemirror/legacy-modes/mode/python',
      '@codemirror/legacy-modes/mode/ruby',
      '@codemirror/legacy-modes/mode/rust',
      '@codemirror/legacy-modes/mode/shell',
      '@codemirror/legacy-modes/mode/swift',
    ],
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: { target: 'es2022', outDir: 'dist', chunkSizeWarningLimit: 1500 },
  test: { include: ['src/**/*.test.ts', 'server/src/**/*.test.ts', 'cli/**/*.test.ts'], exclude: ['cli/dist/**', '**/node_modules/**'] },
});
