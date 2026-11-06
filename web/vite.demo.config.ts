import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import compat from './postcss-compat.mjs';
import { resolveAliases } from './vite.config';

// Single self-contained HTML (MockSource only, hash router, media + fonts inlined) for a click-through demo.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [
    react(),
    viteSingleFile({ removeViteModuleLoader: true }),
    {
      name: 'evsiu-demo-html',
      transformIndexHtml: (html) =>
        html
          .replace(/<link rel="manifest"[^>]*>\n?\s*/, '')
          .replace(/<link rel="apple-touch-icon"[^>]*>\n?\s*/, '')
          .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(readFileSync(fileURLToPath(new URL('./public/icons/icon.svg', import.meta.url)), 'utf8'))}" />`)
          .replace('<title>evsiu Media</title>', '<title>evsiu Media</title>\n    <meta name="robots" content="noindex" />'),
    },
  ],
  define: {
    'import.meta.env.VITE_DEMO': JSON.stringify('1'),
    'import.meta.env.VITE_SOURCE': JSON.stringify('mock'),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __BUILD_SHA__: JSON.stringify('packaged'),
    __APP_VERSION__: JSON.stringify('packaged'),
  },
  publicDir: false,
  resolve: { alias: resolveAliases },
  css: { postcss: { plugins: [compat()] } },
  build: {
    outDir: fileURLToPath(new URL('../dist-demo', import.meta.url)),
    emptyOutDir: true,
    target: 'es2019',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
  },
});
