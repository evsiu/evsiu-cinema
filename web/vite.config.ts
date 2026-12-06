import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AliasOptions, Plugin } from 'vite';
import compat from './postcss-compat.mjs';
import { buildInfo } from '../scripts/buildinfo.mjs';

const BUILD = buildInfo();
// dist/web/build.json: which build this bundle is (the server reports it on /api/config and /healthz; Settings > About shows it)
function buildJson(): Plugin {
  return { name: 'evsiu-build-json', generateBundle() { this.emitFile({ type: 'asset', fileName: 'build.json', source: JSON.stringify(BUILD) }); } };
}
// The service worker's shell cache is named after the build, so a new build's worker retires every older cache on activate
// and can never answer a navigation with a shell from an older release (the fixed 'evsiu-cinema-v1' never changed).
export const SHELL_CACHE = `evsiu-shell-${BUILD.sha}-${Date.parse(BUILD.time) || 0}`;
export const SW_PLACEHOLDER = '__EVSIU_SHELL_CACHE__';
export function swVersion(): Plugin {
  return {
    name: 'evsiu-sw-version',
    apply: 'build',
    writeBundle(opts) {
      const file = join(opts.dir ?? '', 'sw.js');
      if (!existsSync(file)) return;
      const src = readFileSync(file, 'utf8');
      if (!src.includes(SW_PLACEHOLDER)) throw new Error('sw.js lost its shell-cache placeholder');
      writeFileSync(file, src.split(SW_PLACEHOLDER).join(SHELL_CACHE));
    },
  };
}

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

// Round 8 bundle diet, shared by the main, demo and Tizen builds:
//  - lodash-es → web/src/vendor/lodash-lite.ts: norigin-spatial-navigation imports 12 lodash functions, and the real
//    sortBy/filter/findKey pull lodash's whole iteratee machinery (112 KB of the entry chunk)
//  - hls.js → hls.js/light: no EME (no DRM here), no CMCD, no in-manifest subtitle/CEA-608 tracks (subtitles are
//    delivered External and drawn by the app: <track> VTT, libass, PGS canvas), no alternate-audio renditions (Jellyfin
//    muxes one audio track; Player.switchAudio falls back to a new PlaybackInfo session when hls.audioTracks is empty)
export const resolveAliases: AliasOptions = [
  { find: /^lodash-es$/, replacement: fileURLToPath(new URL('./src/vendor/lodash-lite.ts', import.meta.url)) },
  { find: /^hls\.js$/, replacement: 'hls.js/light' },
  { find: /^\.\/Validator\/StyleValidator\.js$/, replacement: fileURLToPath(new URL('./src/vendor/dicebear-style-validator-stub.ts', import.meta.url)) },
];

// <link rel=preload> for the fonts the first screen sets (hero title Jost 300, rows Jost 500, UI Plex Sans 400). Main build
// only: the Tizen package loads from local files and the single-file demo inlines everything.
// Batch 9: the Player chunk is NOT preloaded from index.html any more (44 KB gz on the first-load path of every page, 271 KB
// against a 250 KB budget); main.tsx prefetchChunks() imports it 2.5 s after launch, in idle time, which is long before a Play press.
export function preloadHints(): Plugin {
  const FONTS = [/jost-latin-300-normal-[\w-]+\.woff2$/, /jost-latin-500-normal-[\w-]+\.woff2$/, /ibm-plex-sans-latin-400-normal-[\w-]+\.woff2$/];
  let base = '/';
  return {
    name: 'evsiu-preload-hints',
    apply: 'build',
    configResolved(c) {
      base = c.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {});
        const tags = [];
        for (const re of FONTS) {
          const f = files.find((x) => re.test(x));
          if (f) tags.push({ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: base + f, crossorigin: '' }, injectTo: 'head' as const });
        }
        // the Home hero picture of the last visit, asked for before the bundle parses (public/boot-hints.js)
        tags.push({ tag: 'script', attrs: { src: base + 'boot-hints.js', async: true }, injectTo: 'head' as const });
        return tags;
      },
    },
  };
}

// Main build: served by the BFF (server/) or any static host. BASE can be overridden for sub-path hosting.
export default defineConfig({
  root,
  base: process.env.BASE ?? '/',
  plugins: [react(), libassAssets(), preloadHints(), buildJson(), swVersion()],
  resolve: { alias: resolveAliases },
  // Tizen 6.5 ≈ Chromium 85 is the oldest engine we ship to (see postcss-compat.mjs and tests/unit/compat.test.ts)
  css: { postcss: { plugins: [compat()] } },
  define: { __BUILD_TIME__: JSON.stringify(BUILD.time), __BUILD_SHA__: JSON.stringify(BUILD.sha), __APP_VERSION__: JSON.stringify(BUILD.version), __SHELL_CACHE__: JSON.stringify(SHELL_CACHE) },
  build: {
    outDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    emptyOutDir: true,
    target: 'es2019',
    cssTarget: 'chrome85',
    sourcemap: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // sportsPeople: the people code (photos, featured players, initials badges) that the game, team and player pages share.
        // Left to itself rollup folded it into the sports hub's chunk, so the hub (logos only) loaded it too: 14.7 KB gz against 11.
        manualChunks: (id) => {
          if (/[\/]node_modules[\/]hls\.js[\/]/.test(id)) return 'hls';
          if (/[\/](web[\/]src[\/]components[\/](athlete|portrait)\.tsx?|shared[\/]sports-people\.ts)$/.test(id)) return 'sportsPeople';
          return undefined;
        },
      },
    },
  },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8080' } },
  preview: { port: 4173 },
});
