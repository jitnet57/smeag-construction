import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { build, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// MediaPipe face-guide wasm (≈15 MB). Served from this site under /mediapipe/
// instead of a CDN so the check camera's face guide works offline. Copied from
// node_modules at build time (not committed); the model file is in public/.
const MEDIAPIPE_WASM = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
const mediapipeWasmDir = path.join(
  path.dirname(createRequire(import.meta.url).resolve('@mediapipe/tasks-vision')),
  'wasm'
);

function mediapipeWasm(): Plugin {
  let outDir = '';
  return {
    name: 'brightem-mediapipe-wasm',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = req.url?.split('?')[0].replace(/^\/mediapipe\//, '');
        if (!name || !MEDIAPIPE_WASM.includes(name)) return next();
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        fs.createReadStream(path.join(mediapipeWasmDir, name)).pipe(res);
      });
    },
    writeBundle() {
      const dest = path.join(outDir, 'mediapipe');
      fs.mkdirSync(dest, { recursive: true });
      for (const f of MEDIAPIPE_WASM) fs.copyFileSync(path.join(mediapipeWasmDir, f), path.join(dest, f));
    },
  };
}

/** Every file of the build, as site paths (no source maps, no sw.js itself). */
function listBuild(dir: string, base = ''): string[] {
  return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((e) => {
    const rel = `${base}/${e.name}`;
    if (e.isDirectory()) return listBuild(dir, rel);
    if (e.name.endsWith('.map') || rel === '/sw.js' || rel === '/index.html') return [];
    return [rel];
  });
}

// Builds src/sw.ts (the service worker, which shares the offline outbox code
// with the page) into one classic script at <outDir>/sw.js, with the list of
// files to precache baked in — so lazily loaded chunks (e.g. the face guide)
// are on the phone before it ever goes offline.
function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'brightem-service-worker',
    apply: 'build',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir);
    },
    async closeBundle() {
      const files = listBuild(outDir);
      await build({
        configFile: false,
        publicDir: false,
        logLevel: 'warn',
        define: {
          __PRECACHE__: JSON.stringify(files.filter((f) => !f.startsWith('/mediapipe/'))),
          __PRECACHE_FACE__: JSON.stringify(files.filter((f) => f.startsWith('/mediapipe/'))),
        },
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
  plugins: [react(), mediapipeWasm(), serviceWorker()],
  server: {
    port: 5173,
    open: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
