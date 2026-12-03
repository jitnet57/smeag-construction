import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Builds src/sw.ts (the service worker, which shares the offline outbox code
// with the page) into one classic script at <outDir>/sw.js.
function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'brightem-service-worker',
    apply: 'build',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    async closeBundle() {
      await build({
        configFile: false,
        publicDir: false,
        logLevel: 'warn',
        build: {
          outDir,
          emptyOutDir: false,
          sourcemap: false,
          lib: {
            entry: fileURLToPath(new URL('./src/sw.ts', import.meta.url)),
            formats: ['iife'],
            name: 'brightemServiceWorker',
            fileName: () => 'sw.js',
          },
        },
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  server: {
    port: 5173,
    open: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
