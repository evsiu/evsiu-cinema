import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import compat from './postcss-compat.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));

// libass (ASS/SSA subtitles) runs in a Web Worker that loads its .wasm next to itself, so the files keep fixed names
// under /libass/ instead of going through the hashed asset pipeline (same approach as jellyfin-web).
const LIBASS = ['subtitles-octopus-worker.js', 'subtitles-octopus-worker.wasm', 'subtitles-octopus-worker-legacy.js', 'default.woff2'];
const libassDir = fileURLToPath(new URL('../node_modules/@jellyfin/libass-wasm/dist/js/', import.meta.url));
export function libassAssets(): Plugin {
  return {
    name: 'evsiu-libass',
    generateBundle() {
      for (const f of LIBASS) this.emitFile({ type: 'asset', fileName: `libass/${f}`, source: readFileSync(libassDir + f) });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/\/libass\/([\w.-]+)$/);
        if (!m || !LIBASS.includes(m[1])) return next();
        res.setHeader('content-type', m[1].endsWith('.wasm') ? 'application/wasm' : m[1].endsWith('.js') ? 'text/javascript' : 'font/woff2');
        res.end(readFileSync(libassDir + m[1]));
      });
    },
  };
}

// Main build: served by the BFF (server/) or any static host. BASE can be overridden for sub-path hosting.
export default defineConfig({
  root,
  base: process.env.BASE ?? '/',
  plugins: [react(), libassAssets()],
  // Tizen 6.5 ≈ Chromium 85 is the oldest engine we ship to (see postcss-compat.mjs and tests/unit/compat.test.ts)
  css: { postcss: { plugins: [compat()] } },
  define: { __BUILD_TIME__: JSON.stringify(new Date().toISOString()) },
  build: {
    outDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    emptyOutDir: true,
    target: 'es2019',
    cssTarget: 'chrome85',
    sourcemap: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        manualChunks: { hls: ['hls.js'] },
      },
    },
  },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8080' } },
  preview: { port: 4173 },
});
