import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import compat from '../../web/postcss-compat.mjs';
import { libassAssets } from '../../web/vite.config';

// Packaged LG webOS app: the same classic (non-module) single bundle as the Samsung build (web/vite.tizen.config.ts) —
// a packaged webOS app also runs from file://, where module scripts are unreliable — with hash routing, LiveSource and
// the first-run server screen (home-network address; the Cloudflare tunnel is refused). Syntax is lowered to ES2019
// and CSS to Chromium 79 (webOS 6.0 / 2021 sets); `npm run lint:compat` keeps Web APIs at Chromium 85 (webOS 22+ is
// the tested floor). The Magic Remote's Back key (461) is already a back key in web/src/nav/spatial.tsx; on the
// profile picker or the server screen it closes the app (LG: window.close()).
const BACK_SHIM = `<script>(function(){document.addEventListener('keydown',function(e){if(e.keyCode!==461)return;var h=location.hash||'';if(h===''||h==='#'||h==='#/profiles'||h==='#/profiles/'||document.querySelector('[data-testid=server-setup]')){e.preventDefault();e.stopPropagation();window.close();}},true);})();</script>`;

function classicScript(): Plugin {
  return {
    name: 'evsiu-webos-classic',
    enforce: 'post',
    transformIndexHtml: (html) =>
      html
        .replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/g, `${BACK_SHIM}\n    <script defer src="$1"></script>`)
        .replace(/\s*<link rel="(icon|apple-touch-icon)"[^>]*>/g, '')
        .replace(/<link rel="modulepreload"[^>]*>/g, '')
        .replace(/<link rel="manifest"[^>]*>\n?\s*/, '')
        .replace(/ crossorigin/g, ''),
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('../../web', import.meta.url)),
  base: './',
  plugins: [react(), libassAssets(), classicScript()],
  css: { postcss: { plugins: [compat()] } },
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    'import.meta.env.VITE_ROUTER': JSON.stringify('hash'),
    'import.meta.env.VITE_SOURCE': JSON.stringify('live'),
    'import.meta.env.VITE_SERVER_SETUP': JSON.stringify('1'),
    'import.meta.env.VITE_WEBOS': JSON.stringify('1'),
  },
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL('../../dist/webos', import.meta.url)),
    emptyOutDir: true,
    target: 'es2019',
    cssTarget: 'chrome79',
    modulePreload: false,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'app.js', assetFileNames: 'assets/[name]-[hash][extname]' } },
  },
});
