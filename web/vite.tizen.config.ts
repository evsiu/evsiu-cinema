import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import compat from './postcss-compat.mjs';
import { libassAssets, resolveAliases, slimCollections } from './vite.config';

// Packaged Samsung TV app: a CLASSIC (non-module) single bundle, syntax lowered to Chromium 85 (Tizen 6.5).
// Module scripts loaded from file:// are blocked as cross-origin in Chromium, and a packaged widget is file://-like,
// so the TV build ships one IIFE with every lazy chunk inlined. Tested from file:// in e2e/tizen.spec.ts.
function classicScript(): Plugin {
  return {
    name: 'evsiu-classic-script',
    enforce: 'post',
    transformIndexHtml: (html) =>
      html
        // Samsung's product APIs (webapis.network, avplay) come from the platform's own webapis.js
        .replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/g, '<script src="$WEBAPIS/webapis/webapis.js"></script>\n    <script defer src="$1"></script>')
        .replace(/\s*<link rel="(icon|apple-touch-icon)"[^>]*>/g, '')
        .replace(/<link rel="modulepreload"[^>]*>/g, '')
        .replace(/<link rel="manifest"[^>]*>\n?\s*/, '')
        .replace(/ crossorigin/g, ''),
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [slimCollections(), react(), libassAssets(), classicScript()],
  resolve: { alias: resolveAliases },
  css: { postcss: { plugins: [compat()] } },
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __BUILD_SHA__: JSON.stringify('packaged'),
    __APP_VERSION__: JSON.stringify('packaged'),
    'import.meta.env.VITE_ROUTER': JSON.stringify('hash'),
    'import.meta.env.VITE_SOURCE': JSON.stringify('live'),
    'import.meta.env.VITE_SERVER_SETUP': JSON.stringify('1'),
    'import.meta.env.VITE_TIZEN': JSON.stringify('1'),
  },
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL('../dist/tizen', import.meta.url)),
    emptyOutDir: true,
    target: 'chrome85',
    cssTarget: 'chrome85',
    modulePreload: false,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'assets/app-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' } },
  },
});
