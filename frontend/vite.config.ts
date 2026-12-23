import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const { GOMOKU_BACKEND = 'http://127.0.0.1:8080' } = loadEnv(mode, '.', 'GOMOKU_');
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      fs: {
        allow: ['./', ...['board.mjs', 'replay.mjs'].map(
          file => fileURLToPath(new URL(`../gomoku/static/${file}`, import.meta.url)),
        )],
      },
      proxy: {
        '/api/': { target: GOMOKU_BACKEND },
        '/ws/': { target: GOMOKU_BACKEND, ws: true },
        '/static/': { target: GOMOKU_BACKEND },
      },
    },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  };
});
