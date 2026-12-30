import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

function normalizeViteBasePath(rawBase?: string): string {
  const trimmed = rawBase?.trim();
  if (trimmed === undefined || trimmed.length === 0 || trimmed === '/') {
    return '/';
  }
  if (trimmed === './') {
    return './';
  }
  const stripped = trimmed.replace(/^\/+|\/+$/g, '');
  return stripped.length > 0 ? `/${stripped}/` : '/';
}

export default defineConfig({
  base: normalizeViteBasePath(process.env.VITE_BASE_PATH),
  plugins: [
    react(),
    tailwindcss(),
    nodePolyfills({
      include: ['buffer', 'crypto', 'events', 'process', 'stream', 'util'],
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
  ],
  server: {
    fs: {
      allow: ['../..'],
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
