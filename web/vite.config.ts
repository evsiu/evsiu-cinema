import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AliasOptions, Plugin } from 'vite';
import { build as esbuild, transform as esbuildTransform } from 'esbuild';
import { createHash } from 'node:crypto';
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
//  - hls.js stays the FULL build, not hls.js/light: the light build has no alternate-audio renditions, and every converted
//    audio track is one (the BFF's own AAC next to Jellyfin's video-only picture, server/src/playback/audiohls.ts). With light, a film
//    whose sound the browser can't decode (E-AC-3 Atmos on Chrome) played with no sound at all (7 Dec 2026).
export const resolveAliases: AliasOptions = [
  { find: /^lodash-es$/, replacement: fileURLToPath(new URL('./src/vendor/lodash-lite.ts', import.meta.url)) },
  { find: /^\.\/Validator\/StyleValidator\.js$/, replacement: fileURLToPath(new URL('./src/vendor/dicebear-style-validator-stub.ts', import.meta.url)) },
  { find: /^\.\/Validator\/OptionsValidator\.js$/, replacement: fileURLToPath(new URL('./src/vendor/dicebear-options-validator-stub.ts', import.meta.url)) },
];

/**
 * How each collection is found (its keyword, studio and title lists) is the server's business: 13 KB of the first load, on every device, that
 * the app never reads. The app's copy of the registry keeps only which kinds a collection has. The built-in sample data (its own chunk) does
 * plan collections, so shared/catalog/collections-plan.ts gets the full lists there.
 */
export function slimCollections(): Plugin {
  const ID = '\0collection-sources';
  const read = async (file: string) => {
    const r = await esbuild({ entryPoints: [file], bundle: true, write: false, format: 'esm', platform: 'neutral' });
    const m = (await import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0]!.contents).toString('base64')}`)) as { COLLECTIONS: { id: string; source: { movie?: unknown; tv?: unknown } }[] };
    return m.COLLECTIONS;
  };
  const file = fileURLToPath(new URL('../shared/catalog/collections.ts', import.meta.url));
  return {
    name: 'evsiu-slim-collections',
    apply: 'build',
    enforce: 'pre',
    resolveId: (id) => (id === ID ? ID : undefined),
    async load(id) {
      return id === ID ? `export default ${JSON.stringify(Object.fromEntries((await read(file)).map((c) => [c.id, c.source])))}` : undefined;
    },
    async transform(code, id) {
      if (id === file) {
        const from = code.indexOf('export const COLLECTIONS: readonly CollectionDef[] = [');
        const to = code.indexOf('\n];', from);
        if (from < 0 || to < 0) throw new Error('shared/catalog/collections.ts: COLLECTIONS is not where web/vite.config.ts slimCollections looks for it');
        const slim = (await read(file)).map((c) => ({ ...c, source: { ...(c.source.movie ? { movie: {} } : {}), ...(c.source.tv ? { tv: {} } : {}) } }));
        return { code: `${code.slice(0, from)}export const COLLECTIONS: readonly CollectionDef[] = ${JSON.stringify(slim)};${code.slice(to + 3)}`, map: null };
      }
      if (id.endsWith('/shared/catalog/collections-plan.ts')) {
        if (!code.includes('def.source')) throw new Error('shared/catalog/collections-plan.ts no longer reads def.source (web/vite.config.ts slimCollections)');
        return { code: `import __sources from ${JSON.stringify(ID)};\n${code.replace(/\bdef\.source\b/g, '(__sources[def.id] ?? def.source)')}`, map: null };
      }
      return undefined;
    },
  };
}

// <link rel=preload> for the fonts the first screen sets (hero title Jost 300, rows Jost 500, UI Plex Sans 400). Main build
// only: the Tizen package loads from local files and the single-file demo inlines everything.
// Batch 9: the Player chunk is NOT preloaded from index.html any more (44 KB gz on the first-load path of every page, 271 KB
// against a 250 KB budget); main.tsx prefetchChunks() imports it 2.5 s after launch, in idle time, which is long before a Play press.
export function preloadHints(): Plugin {
  const FONTS = [/jost-latin-300-normal-[\w-]+\.woff2$/, /jost-latin-500-normal-[\w-]+\.woff2$/, /ibm-plex-sans-latin-400-normal-[\w-]+\.woff2$/];
  let base = '/';
  // the launch hints under a name of their own (31 Dec 2026): under their plain name they were asked for anew at every start, and what they ask for
  // waited for that answer (90 ms on a phone away from home)
  let hints = 'boot-hints.js';
  return {
    name: 'evsiu-preload-hints',
    apply: 'build',
    configResolved(c) {
      base = c.base;
    },
    async buildStart() {
      const { code } = await esbuildTransform(readFileSync(join(root, 'public/boot-hints.js'), 'utf8'), { minify: true, target: 'es2015' });
      hints = `assets/boot-hints-${createHash('sha256').update(code).digest('base64url').slice(0, 8)}.js`;
      this.emitFile({ type: 'asset', fileName: hints, source: code });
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
        // the Home hero picture of the last visit, asked for before the bundle parses (public/boot-hints.js). First in the page and high: an async
        // script is otherwise the last thing a browser asks for
        tags.push({ tag: 'script', attrs: { src: base + hints, async: true, fetchpriority: 'high' }, injectTo: 'head-prepend' as const });
        // the start-screen watchdog (public/boot-watch.js): reloads a start that never draws; base-absolute so deep links (/brand/x) find it.
        // Async (31 Dec 2026): the app's own code runs once the page is parsed, and a plain script at its end made it wait for one more answer
        // from the server, at every start. Asked for before the app's code, so it is there to see that fail
        tags.push({ tag: 'script', attrs: { src: base + 'boot-watch.js', async: true, fetchpriority: 'high' }, injectTo: 'head-prepend' as const });
        return tags;
      },
    },
  };
}

/**
 * A part of the app that did not load is asked for once more before anything else happens. Safari keeps a script whose request was lost
 * (a weak connection, or cancelled because the page before this one was still loading it) as failed, for the next page and after a reload
 * too: no request goes out again and the page ends on "This page hit a problem" (24 Dec 2026). Reading the files with fetch() first makes
 * it let go of them. Safari and Firefox also remember the failure for as long as the page is open, so the last try is under another address
 * (?again; the first one can never start in that page, so nothing runs twice). A part that is really gone fails each time and goes on to
 * app/updateCheck.ts, which reloads the page.
 */
export function askAgain(): Plugin {
  const swap = (code: string, from: RegExp, to: string) => {
    if (!from.test(code)) throw new Error(`vite's preload helper changed: ${from} is not in it (web/vite.config.ts askAgain)`);
    return code.replace(from, to);
  };
  return {
    name: 'evsiu-ask-again',
    apply: 'build',
    enforce: 'post',
    transform(code, id) {
      if (!id.includes('vite/preload-helper')) return;
      const again = swap(code, /baseModule\(\)\.catch\(handlePreloadError\)/,
`baseModule().catch(() => new Promise((r) => setTimeout(r, 150))
          .then(() => Promise.all([...(deps || []).filter((d) => d.endsWith(".js")).map((d) => assetsURL(d, importerUrl)), ...(String(baseModule).match(/[\\w.-]+\\.js(?=["'\`])/g) || []).map((f) => new URL(f, import.meta.url).href)]
            .map((u) => fetch(u, { credentials: "same-origin" }).then((x) => x.arrayBuffer()).catch(() => 0))))
          .then(baseModule)).catch(() => {
          self.__again = "?again";
          try { return baseModule(); } finally { self.__again = ""; }
        }).catch(handlePreloadError)`);
      return {
        code: swap(again, /link\.addEventListener\(\s*"error",\s*\(\) => rej\((new Error\([^)]*\))\)\s*\)/,
          'link.addEventListener("error", () => setTimeout(() => { const l = link.cloneNode(); l.addEventListener("load", res); l.addEventListener("error", () => rej($1)); link.replaceWith(l); }, 150))'),
        map: null,
      };
    },
    // after vite's own pass over the finished files, which needs the plain addresses
    generateBundle: {
      order: 'post',
      handler(_o, bundle) {
        let n = 0;
        for (const f of Object.values(bundle)) if (f.type === 'chunk') f.code = f.code.replace(/\bimport\((["'`])(\.\/[\w.-]+\.js)\1\)/g, (_m, q: string, file: string) => (n++, `import(${q}${file}${q}+(self.__again||""))`));
        if (!n) throw new Error('no part of the app is loaded on demand any more? (web/vite.config.ts askAgain)');
      },
    },
  };
}

// Main build: served by the BFF (server/) or any static host. BASE can be overridden for sub-path hosting.
export default defineConfig({
  root,
  base: process.env.BASE ?? '/',
  plugins: [slimCollections(), react(), libassAssets(), preloadHints(), buildJson(), swVersion(), askAgain()],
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
        manualChunks: { hls: ['hls.js'] },
      },
    },
  },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8080' } },
  preview: { port: 4173 },
});
