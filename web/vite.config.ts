import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Requests keep the address of this dev server, because Twiggy refuses changes that come from another site. */
const twiggy = { target: process.env.TWIGGY_URL ?? 'http://localhost:3000', changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: Object.fromEntries(['/api', '/mcp', '/oauth', '/.well-known'].map((path) => [path, twiggy])),
  },
});
