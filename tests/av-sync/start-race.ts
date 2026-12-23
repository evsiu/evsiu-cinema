// A start in a real browser with the player's own hls.js set-up (web/src/player/hlsTuning.ts), while sound parts and picture come in at
// different moments. 23 Dec: a sound part that came in right after the picture's clock was found got lost and the start froze.
// Needs ffmpeg and Google Chrome (or PW_CHROMIUM=<path>; the browser must play H.264 + AAC): npx tsx tests/av-sync/start-race.ts   (OLD=1 shows the fault: the sound's parts are never held)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const OLD = process.env.OLD === '1';
const dir = mkdtempSync(join(tmpdir(), 'start-race-'));
const ff = (...a: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { cwd: dir });
const hls = (sec: string, init: string, seg: string, list: string) => ['-f', 'hls', '-hls_time', sec, '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', init, '-hls_segment_filename', seg, list];
ff('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '72', '-keyint_min', '72', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', ...hls('3', 'vinit.mp4', 'v%d.m4s', 'v.m3u8'));
ff('-f', 'lavfi', '-i', 'sine=440:r=48000', '-t', '30.72', '-ac', '2', '-c:a', 'aac', '-b:a', '192k', ...hls('0.64', 'ainit.mp4', 'p%d.m4s', 'p.m3u8'));

const page = `import Hls, { FetchLoader } from 'hls.js'; import * as t from './web/src/player/hlsTuning';
window.start = (u) => { const v = document.querySelector('video'); const s = t.soundFirstLoader(FetchLoader);
  const h = new Hls({ startPosition: 9.5, ...t.HLS_DEFAULTS, ...t.VOD_LOAD_POLICIES, fLoader: s.fLoader });
  ${OLD ? "for (let cc = 0; cc < 2; cc++) s.watch({ on: (_e, fn) => fn('', { id: 'main', frag: { cc } }) }, '');" : 's.watch(h, Hls.Events.INIT_PTS_FOUND);'}
  h.loadSource(u); h.attachMedia(v); v.play().catch(() => {}); };`;
const js = (await build({ stdin: { contents: page, resolveDir: process.cwd(), loader: 'js' }, bundle: true, write: false, format: 'iife' })).outputFiles[0].text;

const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",DEFAULT=YES,AUTOSELECT=YES,URI="a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,CODECS="avc1.42c00d,mp4a.40.2",AUDIO="a"\nv.m3u8\n';
const SOUND = '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI="ainit.mp4"\n' + Array.from({ length: 8 }, (_, i) => `#EXTINF:3.84,\na${i}.m4s\n`).join('') + '#EXT-X-ENDLIST\n';
const srv = createServer((q, s) => {
  void (async () => {
    // /<ms before a picture piece>-<ms between sound parts>/<file>
    const m = /^\/(\d+)-(\d+)\/([\w.]+)$/.exec(q.url ?? '');
    if (!m) return void s.setHeader('content-type', 'text/html').end(`<video muted></video><script>${js.replaceAll('</script', '<\\/script')}</script>`);
    const [, pic, gap, f] = m;
    if (f === 'm.m3u8') return void s.end(MASTER);
    if (f === 'a.m3u8') return void s.end(SOUND);
    const a = /^a(\d+)\.m4s$/.exec(f);
    if (a) {
      await wait(20);
      for (let k = 0; k < 6; k++) {
        if (k) await wait(Number(gap));
        s.write(readFileSync(join(dir, `p${Number(a[1]) * 6 + k}.m4s`)));
      }
      return void s.end();
    }
    if (/^v\d+\.m4s$/.test(f)) await wait(Number(pic));
    s.end(readFileSync(join(dir, f)));
  })().catch(() => s.writeHead(404).end());
}).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

const cases = [0, 5, 20, 60].flatMap((gap) => [0, 20, 60, 100, 140, 180, 240, 300, 400].map((pic) => `${pic}-${gap}`));
const total = cases.length;
const frozen: string[] = [];
const b = await chromium.launch({ ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : { channel: 'chrome' }), args: ['--autoplay-policy=no-user-gesture-required'] });
const probe = await b.newPage();
await probe.goto(base);
if (!(await probe.evaluate(() => MediaSource.isTypeSupported('video/mp4; codecs="avc1.42c00d,mp4a.40.2"')))) throw new Error(`this browser (${b.version()}) cannot play H.264 + AAC: nothing was tested`);
await probe.close();
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let c = cases.shift(); c; c = cases.shift()) {
      const p = await b.newPage();
      await p.goto(base);
      await p.evaluate((u) => (window as unknown as { start: (u: string) => void }).start(u), `${base}/${c}/m.m3u8`);
      // 9.5 s to past the end of the first sound piece (11.52 s) and the next
      const ok = await p.waitForFunction(() => document.querySelector('video')!.currentTime > 12.5, undefined, { timeout: 12_000 }).then(() => true, () => false);
      if (!ok) frozen.push(c);
      await p.close();
    }
  }),
);
await b.close();
srv.close();
console.log(`${total} starts, ${frozen.length} frozen${frozen.length ? ` (picture ms-gap ms: ${frozen.join(', ')})` : ''}`);
process.exit(frozen.length ? 1 : 0);
