// Batch 9: first-view cost of a poster / backdrop row with and without the BFF prewarm, using REAL TMDB pictures as the upstream.
//   npx tsx scripts/prewarmbench.ts <dir with .jpg files>      (each file stands for one title's art: poster = w500 JPEG, backdrop = w1280 JPEG)
// For N pictures at the widths a TV asks for (poster 320 AVIF, backdrop 1920 WebP): (a) cold, no prewarm: what the first view gets (bytes, ms);
// (b) after prewarm: the same request.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { ImageCache } from '../server/src/images';
import { loadConfig } from '../server/src/config';

const dir = process.argv[2]!;
const files = readdirSync(dir).filter((f) => /\.jpe?g$/i.test(f));
const upstream = new Map<string, Buffer>();
for (const f of files) {
  upstream.set(`/w500/${f}`, await sharp(join(dir, f)).resize({ width: 500 }).jpeg({ quality: 80 }).toBuffer()); // TMDB's own w500 rendition
  upstream.set(`/w1280/${f}`, await sharp(join(dir, f)).resize({ width: 1280 }).jpeg({ quality: 80 }).toBuffer());
}
const fetchImpl = (async (url: string) => {
  const p = new URL(url).pathname.replace('/t/p', '');
  await new Promise((r) => setTimeout(r, 60)); // CDN latency
  const b = upstream.get(p);
  return b ? new Response(b, { headers: { 'content-type': 'image/jpeg' } }) : new Response('', { status: 404 });
}) as unknown as typeof fetch;
const mk = () => new ImageCache(loadConfig({ MODE: 'live', JELLYFIN_URL: 'http://x', JELLYFIN_API_KEY: 'k', SEERR_URL: 'http://y', TMDB_IMAGE_BASE: 'http://t/t/p', CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-pw-')), WEB_DIR: '/x' }), fetchImpl);
const srcs = [...files.map((f) => `tmdb:w1280:/${f}`), ...files.map((f) => `tmdb:w500:/${f}`)];
const want = (src: string) => (src.startsWith('tmdb:w1280') ? { w: 1920, format: 'webp' as const, webpOk: true } : { w: 320, format: 'avif' as const, webpOk: true });
async function firstView(c: ImageCache) {
  let bytes = 0, ms = 0, orig = 0;
  for (const s of srcs) {
    const t = Date.now();
    const r = await c.get(s, want(s));
    ms += Date.now() - t;
    if ('failed' in r) continue;
    bytes += r.body.length;
    if (r.passthrough) orig++;
  }
  return { bytes: Math.round(bytes / 1024), avgMs: Math.round(ms / srcs.length), servedAsOriginal: orig, of: srcs.length };
}
const cold = mk();
console.log('cold, no prewarm   ', await firstView(cold));
const warm = mk();
for (const s of srcs) warm.noteRequest(s, want(s).w, want(s).format, true); // a client asked for these shapes lately
warm.prewarm(srcs, { max: srcs.length, perSrc: 1 });
const t0 = Date.now();
while (warm.prewarmStats.warmed + warm.prewarmStats.skipped < srcs.length && Date.now() - t0 < 120_000) await new Promise((r) => setTimeout(r, 100));
console.log(`prewarm took ${Date.now() - t0} ms in the background`);
console.log('after prewarm      ', await firstView(warm));
process.exit(0);
