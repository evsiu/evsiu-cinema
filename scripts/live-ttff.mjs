#!/usr/bin/env node
// Live time-to-first-frame bench in a REAL browser: hls.js (the version the web player ships) playing a sliding live window of real
// H.264/AAC MPEG-TS segments (encoded with ffmpeg, see --media) from a rate-limited local origin, in headless Chromium.
// It measures what a configuration of the web player costs on a link of a given speed:
//   first frame  = loadSource() -> first painted video frame (requestVideoFrameCallback)
//   top rung     = loadSource() -> the first frame painted from the best rendition (how fast the picture reaches full quality)
//   stalls       = waiting events after the first frame during the first 30 s (stability)
//
//   node scripts/live-ttff.mjs --media /tmp/media [--runs 3] [--links lan,20,8,4] [--cases baseline,lowest,...] [--cpu 6] [--json out.json]
//
// --media is a folder with r360/ r540/ r720/ r1080/ (6 s segments, `ffmpeg -f hls ...`, 120 s long) and optionally s720/ (2 s segments).
// Not the real service (no relay, no provider): this isolates the PLAYER and the segment/ladder choice, which is what the start-up
// timeline of docs/live-startup.md section 5 is about.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const MEDIA = arg('media', '/tmp/media');
const RUNS = Number(arg('runs', 3));
const LINKS = arg('links', 'lan,20,8,4').split(',');
const SEG = Number(arg('seg', 6));
const CPU = Number(arg('cpu', 1)); // CPU slowdown factor (a Fire TV stick is roughly 4-6x slower than a desktop core)
const WINDOW = 6;
const LADDER = [['r360', 900_000, '640x360'], ['r540', 1_800_000, '960x540'], ['r720', 2_500_000, '1280x720'], ['r1080', 4_500_000, '1920x1080']];

// hls.js settings the web player uses today for a live channel (web/src/player/Player.tsx); the cases below change them
const CURRENT = { abrEwmaDefaultEstimate: 20_000_000, capLevelToPlayerSize: false, liveSyncDurationCount: 5, liveMaxLatencyDurationCount: 14, maxBufferLength: 40, manifestLoadingTimeOut: 15_000, levelLoadingTimeOut: 15_000, fragLoadingTimeOut: 25_000, fragLoadingMaxRetry: 4, liveBackBufferLength: 20, levelLoadingMaxRetry: 8, levelLoadingRetryDelay: 1000, manifestLoadingMaxRetry: 2, startFragPrefetch: true, maxBufferHole: 1.5, nudgeMaxRetry: 12, nudgeOffset: 0.2 };
export const CASES = {
  baseline: { cfg: {} },
  lowest: { cfg: { startLevel: 0, abrEwmaDefaultEstimate: 500_000 } },
  lowest_est20: { cfg: { startLevel: 0 } },
  est_by_link: { cfg: { __estimate: true } },
  progressive: { cfg: { progressive: true } },
  sync3: { cfg: { liveSyncDurationCount: 3 } },
  ramp: { cfg: { startLevel: 0, __ramp: true } },
  prog_est: { cfg: { progressive: true, __estimate: true } },
  prog_low: { cfg: { progressive: true, startLevel: 0 } },
  prog_low_flush: { cfg: { progressive: true, startLevel: 0, __flush: true } },
  prog_low_ramp: { cfg: { progressive: true, startLevel: 0, __ramp: true } },
};

const mime = (f) => (f.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : f.endsWith('.ts') ? 'video/mp2t' : f.endsWith('.js') || f.endsWith('.mjs') ? 'text/javascript' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream');
const hlsJs = readFileSync(join(root, 'node_modules/hls.js/dist/hls.min.js'));

/** link = "lan" (unthrottled) or Mbit/s; rtt = ms before the first byte of every response */
function linkOf(name) { return name === 'lan' ? { bps: 0, rtt: 5 } : { bps: Number(name) * 1e6 / 8, rtt: 40 }; }

const sessions = new Map();
const PAGE = `<!doctype html><meta charset=utf-8><video id=v muted playsinline autoplay></video><script src="/hls.js"></script><script>
const q = new URLSearchParams(location.search); const cfg = JSON.parse(q.get('cfg')); const url = q.get('url'); const link = +q.get('linkMbps');
const t0 = performance.now(); const R = { first: null, top: null, levels: [], stalls: 0, frags: [], err: null, done: false };
const v = document.getElementById('v'); let topLevel = -1;
const hls = new Hls(cfg.hls);
if (cfg.estimate) { /* start by measured link: pretend we know it */ }
hls.on(Hls.Events.MANIFEST_PARSED, (e, d) => { topLevel = d.levels.length - 1; R.manifest = performance.now() - t0; });
hls.on(Hls.Events.FRAG_LOADED, (e, d) => { R.frags.push([Math.round(performance.now() - t0), d.frag.level, d.frag.sn, Math.round(d.frag.stats.loaded / 1024)]);
  if (cfg.ramp && R.frags.length === 1 && topLevel > 0) { hls.nextLevel = topLevel; } });
hls.on(Hls.Events.FRAG_BUFFERED, (e, d) => { if (cfg.flush && !R.flushed && topLevel > 0 && d.frag.level === 0) { R.flushed = true; hls.currentLevel = topLevel; } });
hls.on(Hls.Events.ERROR, (e, d) => { if (d.fatal) R.err = d.details; });
let playingLevel = -1;
hls.on(Hls.Events.FRAG_CHANGED, (e, d) => { playingLevel = d.frag.level; R.levels.push([Math.round(performance.now() - t0), playingLevel]); if (playingLevel === topLevel && R.top === null && R.first !== null) R.top = performance.now() - t0; });
const rvfc = () => { if (R.first === null) { R.first = performance.now() - t0; if (playingLevel === topLevel && R.top === null) R.top = R.first; } v.requestVideoFrameCallback(rvfc); };
v.requestVideoFrameCallback(rvfc);
v.addEventListener('waiting', () => { if (R.first !== null) R.stalls++; });
hls.loadSource(url); hls.attachMedia(v); v.play().catch(() => {});
setTimeout(() => { R.done = true; window.__R = R; }, 30000);
window.__get = () => R;
</script>`;

export async function startOrigin() {
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    if (p === '/hls.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(hlsJs);
    if (p === '/page') return void res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    // /m/<link>/<sid>/master.m3u8 | /m/<link>/<sid>/<rung>/index.m3u8 | /m/<link>/<sid>/<rung>/segN.ts
    const m = /^\/m\/([^/]+)\/([^/]+)\/(.+)$/.exec(p);
    if (!m) return void res.writeHead(404).end();
    const [, linkName, sid, rest] = m;
    const link = linkOf(linkName);
    const s = sessions.get(sid) ?? (sessions.set(sid, { t0: Date.now() }), sessions.get(sid));
    const segDur = SEG;
    const dir = (r) => join(MEDIA, r);
    const seq = Math.floor((Date.now() - s.t0) / 1000 / segDur) + 8; // the window starts well into the stream
    const send = (code, headers, body) => {
      setTimeout(() => {
        if (res.destroyed) return;
        if (!body || !link.bps || !Buffer.isBuffer(body) || body.length < 20_000) return void res.writeHead(code, { ...headers, 'access-control-allow-origin': '*', 'content-length': String(body ? body.length : 0) }).end(body);
        res.writeHead(code, { ...headers, 'access-control-allow-origin': '*', 'content-length': String(body.length) });
        let off = 0; const per = Math.max(1, Math.round(link.bps / 50));
        const tick = setInterval(() => { if (res.destroyed) return clearInterval(tick); const n = Math.min(per, body.length - off); res.write(body.subarray(off, off + n)); off += n; if (off >= body.length) { clearInterval(tick); res.end(); } }, 20);
        res.on('close', () => clearInterval(tick));
      }, link.rtt);
    };
    if (rest === 'master.m3u8') {
      const rungs = (u.searchParams.get('rungs') ?? 'r360,r540,r720,r1080').split(',');
      const lines = ['#EXTM3U', ...LADDER.filter((r) => rungs.includes(r[0])).flatMap(([n, bw, res]) => [`#EXT-X-STREAM-INF:BANDWIDTH=${bw + 64000},RESOLUTION=${res},CODECS="avc1.640028,mp4a.40.2"`, `${n}/index.m3u8`])];
      return send(200, { 'content-type': mime('a.m3u8') }, Buffer.from(lines.join('\n') + '\n'));
    }
    const pm = /^([^/]+)\/index\.m3u8$/.exec(rest);
    if (pm) {
      const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${segDur}`, `#EXT-X-MEDIA-SEQUENCE:${seq - WINDOW + 1}`];
      for (let n = seq - WINDOW + 1; n <= seq; n++) lines.push(`#EXTINF:${segDur}.000,`, `seg${n}.ts`);
      return send(200, { 'content-type': mime('a.m3u8'), 'cache-control': 'no-store' }, Buffer.from(lines.join('\n') + '\n'));
    }
    const sm = /^([^/]+)\/seg(\d+)\.ts$/.exec(rest);
    if (sm) {
      const f = join(dir(sm[1]), `seg${sm[2]}.ts`);
      if (!existsSync(f)) return void res.writeHead(404).end();
      return send(200, { 'content-type': 'video/mp2t' }, readFileSync(f));
    }
    res.writeHead(404).end();
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { port: server.address().port, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }) };
}

const median = (xs) => { const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };

export async function main() {
  const { chromium } = createRequire(join(root, 'package.json'))('playwright-core');
  if (!existsSync(join(MEDIA, 'DONE')) && !existsSync(join(MEDIA, 'r1080'))) throw new Error(`no media in ${MEDIA}`);
  const o = await startOrigin();
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const names = arg('cases', Object.keys(CASES).join(',')).split(',');
  const out = [];
  try {
    for (const link of LINKS) {
      for (const name of names) {
        const c = CASES[name];
        if (!c) throw new Error(`unknown case ${name}`);
        const rows = [];
        for (let i = 0; i < RUNS; i++) {
          const sid = `${name}-${link}-${i}-${Date.now()}`;
          const ctx = await browser.newContext();
          const page = await ctx.newPage();
          if (CPU > 1) { const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU }); }
          const cfg = { ...CURRENT, ...c.cfg };
          const flags = { ramp: !!cfg.__ramp, estimate: !!cfg.__estimate, flush: !!cfg.__flush };
          delete cfg.__ramp; delete cfg.__estimate; delete cfg.__flush;
          if (flags.estimate && link !== 'lan') cfg.abrEwmaDefaultEstimate = Number(link) * 1e6 * 0.8; // "the app knows the link": the estimate IS the link
          const url = `http://127.0.0.1:${o.port}/m/${link}/${sid}/master.m3u8`;
          await page.goto(`http://127.0.0.1:${o.port}/page?url=${encodeURIComponent(url)}&linkMbps=${link === 'lan' ? 0 : link}&cfg=${encodeURIComponent(JSON.stringify({ hls: cfg, ...flags }))}`);
          await page.waitForFunction(() => window.__get().first !== null && window.__get().top !== null, null, { timeout: 40_000 }).catch(() => undefined);
          await page.waitForTimeout(Number(arg('observe', 12_000)));
          const R = await page.evaluate(() => window.__get());
          rows.push(R);
          await ctx.close();
        }
        const r = { link, case: name, first: median(rows.map((x) => x.first)), top: median(rows.map((x) => x.top)), stalls: rows.reduce((a, x) => a + x.stalls, 0), err: rows.map((x) => x.err).filter(Boolean)[0] ?? null, runs: rows.length };
        out.push(r);
        console.log(`${String(link).padEnd(5)} ${name.padEnd(14)} first ${String(Math.round(r.first ?? -1)).padStart(6)} ms   best rung ${r.top === null ? '    never' : String(Math.round(r.top)).padStart(6) + ' ms'}   stalls ${r.stalls}${r.err ? '  ERR ' + r.err : ''}`);
      }
    }
  } finally {
    await browser.close();
    await o.close();
  }
  const j = arg('json', '');
  if (j) (await import('node:fs')).writeFileSync(j, JSON.stringify(out, null, 2));
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
