// Image proxy load test (round 9): a cold cache, a title page's 40 images plus a home page's 150, TMDB answering in
// 200–800 ms with 2 % failures. Every image must resolve (the real image, or a fast failure the client turns into its
// procedural art) within 5 s; per-image p95 < 1.5 s. Run once with every request at once (HTTP/2, e.g. through NPM)
// and once through 6 connections (a browser on plain HTTP/1.1).
//   npx tsx scripts/imagebench.ts [--out bench-results/imagebench.json]
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { buildApp } from '../server/src/app';
import { loadConfig } from '../server/src/config';
import { loadSecret, Signer } from '../server/src/security/security';
import { fakeArt, startFakes } from '../tests/contract/fakes';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'bench-results/imagebench.json';
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length - 1) * p + 0.5))];

// the fake's art generator runs inside the "upstream": pre-generate so its CPU isn't counted as BFF time
for (const w of [185, 300, 342, 632 / 1.5, 500, 780, 1280, 2000]) for (const a of [1.5, 0.5625]) for (let k = 0; k < 7; k++) await fakeArt(w, a, k);

async function run(label: string, connections: number) {
  const fakes = await startFakes({ realisticImages: true, latencyRange: { images: [200, 800], seed: 11 }, imageFailRate: 0.02 });
  const cache = mkdtempSync(join(tmpdir(), 'evsiu-imgb-'));
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'k', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cache, WEB_DIR: '/x' });
  const { app } = await buildApp(cfg);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const sg = new Signer(loadSecret(cache));
  const urls: string[] = [];
  // title page: 1 backdrop (1920), 12 stills (w=400), 15 cast (w=185), 12 similar posters (w=342)
  const add = (src: string, w: number) => urls.push(`${base}/api/img?src=${encodeURIComponent(src)}&sig=${sg.sign(src)}&w=${w}`);
  add(`tmdb:w1280:/${label}titleB.jpg`, 1920);
  for (let i = 0; i < 12; i++) add(`tmdb:w500:/${label}still${i}B.jpg`, 400);
  for (let i = 0; i < 15; i++) add(`tmdb:h632:/${label}cast${i}.jpg`, 185);
  for (let i = 0; i < 12; i++) add(`tmdb:w500:/${label}sim${i}poster.jpg`, 342);
  // home: 5 hero backdrops (2560) + 145 posters (w=342)
  for (let i = 0; i < 5; i++) add(`tmdb:w1280:/${label}hero${i}B.jpg`, 2560);
  for (let i = 0; i < 145; i++) add(`tmdb:w500:/${label}home${i}poster.jpg`, 342);
  const t0 = performance.now();
  const per: { ms: number; status: number; kind: string }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const u = urls[next++];
      const t = performance.now();
      const r = await fetch(u, { headers: { accept: 'image/avif,image/webp,*/*' } }).catch(() => null);
      await r?.arrayBuffer().catch(() => null);
      per.push({ ms: performance.now() - t, status: r?.status ?? 0, kind: r?.headers.get('x-evsiu-fallback') ? 'fallback' : r?.headers.get('x-evsiu-image') === 'original' ? 'original' : 'encoded' });
    }
  };
  await Promise.all(Array.from({ length: Math.min(connections, urls.length) }, worker));
  const all = performance.now() - t0;
  // warm: the same page again (memory / disk cache)
  next = 0;
  const cold = per.splice(0);
  const t1 = performance.now();
  await Promise.all(Array.from({ length: Math.min(connections, urls.length) }, worker));
  const warmAll = performance.now() - t1;
  const res = {
    label, connections, images: urls.length, allResolvedMs: Math.round(all), p50: Math.round(pct(cold.map((x) => x.ms), 0.5)), p95: Math.round(pct(cold.map((x) => x.ms), 0.95)), max: Math.round(Math.max(...cold.map((x) => x.ms))),
    ok: cold.filter((x) => x.status === 200).length, fallback: cold.filter((x) => x.kind === 'fallback').length, original: cold.filter((x) => x.kind === 'original').length, encoded: cold.filter((x) => x.kind === 'encoded' && x.status === 200).length, unresolved: cold.filter((x) => x.status === 0).length,
    warmAllMs: Math.round(warmAll), warmP95: Math.round(pct(per.map((x) => x.ms), 0.95)),
  };
  await app.close();
  await fakes.close();
  return res;
}

const results = [await run('h2', 1000), await run('h1', 6)];
for (const r of results) console.log(JSON.stringify(r));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ measuredAt: new Date().toISOString(), tmdbLatencyMs: [200, 800], failRate: 0.02, results }, null, 2));
process.exit(0);
