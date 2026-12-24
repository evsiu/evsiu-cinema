// Jumps in a real browser with the player's own stream set-up (web/src/player/hls.ts attachStream), while sound and picture come in at
// different moments. 24 Dec, live: a jump back stood still for 20 s although every piece had arrived; no sound piece after the first was asked for.
// Needs ffmpeg and Google Chrome (or PW_CHROMIUM=<path>; the browser must play H.264 + AAC): npx tsx tests/av-sync/jump-race.ts
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const SEC = 600;
/** bytes added to every picture piece */
const PAD = Number(process.env.PAD ?? 0);
const dir = mkdtempSync(join(tmpdir(), 'jump-race-'));
const ff = (...a: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { cwd: dir });
const hls = (sec: string, init: string, seg: string, list: string) => ['-f', 'hls', '-hls_time', sec, '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', init, '-hls_segment_filename', seg, list];
// key frames like a film's: a stretch every 4 s, then quick cuts. The list falls behind its 3 s in the first and catches up in the second
const KEYS = (() => { const o: string[] = []; for (let t = 0, i = 1; t < SEC; i++) { o.push(t.toFixed(3)); t += i % 40 < 14 ? 4 : 0.6 + ((i * 37) % 20) / 10; } return o.join(','); })();
// B-frames, like every film: the picture's first clock is not 0
ff('-f', 'lavfi', '-i', 'color=black:s=64x36:r=24', '-t', String(SEC), '-vf', "geq=lum='30+floor(mod(T,180))':cb=128:cr=128", // the brightness tells the second
   '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-force_key_frames', KEYS, '-g', '240', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', ...hls('0.001', 'vinit.mp4', 'g%d.m4s', 'g.m3u8'));
ff('-f', 'lavfi', '-i', 'sine=440:r=48000', '-t', String(SEC), '-ac', '2', '-c:a', 'aac', '-b:a', '192k', ...hls('3.84', 'ainit.mp4', 'a%d.m4s', 'a.m3u8'));

// The picture's pieces as Jellyfin makes them from a film it copies (web/src/player/pieceTimes.ts): the playlist cuts at the first key frame at
// or after 3 s, 6 s, 9 s... of the FILM; an ffmpeg run started by a jump counts its 3, 6, 9 s from where it began, so its pieces drift off the list
const gops = [...readFileSync(join(dir, 'g.m3u8'), 'utf8').matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));
const at: number[] = [0];
for (const d of gops) at.push(at[at.length - 1]! + d);
/** the first groups of the pieces cut from group `g` on */
const cut = (g: number): number[] => {
  const o = [g];
  for (let i = g + 1, n = 1; i < gops.length; i++) if (at[i]! - at[g]! >= 3 * n - 1e-6) { o.push(i); n++; }
  return o;
};
const listed = cut(0);
const VLIST = ['#EXTM3U', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:12', '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MAP:URI="vinit.mp4"', ...listed.flatMap((g, i) => [`#EXTINF:${(at[listed[i + 1] ?? gops.length]! - at[g]!).toFixed(6)},`, `v${i}.m4s`]), '#EXT-X-ENDLIST', ''].join('\n');
interface Run { from: number; groups: number[]; files: Map<number, [number, number]> }
const runs = new Map<string, Run>();
/** piece `n` as the server has it: left by an earlier run, made by this one, or the reason to start a new run at it */
const piece = (key: string, n: number): Buffer => {
  let r = runs.get(key);
  const have = r?.files.get(n);
  if (!have && (!r || n < r.from || n > r.from + r.files.size + 24)) runs.set(key, (r = { from: n, groups: cut(listed[n]!), files: r?.files ?? new Map<number, [number, number]>() }));
  if (!have) for (let i = r!.from; i <= n + 12 && r!.groups[i - r!.from] !== undefined; i++) r!.files.set(i, [r!.groups[i - r!.from]!, r!.groups[i - r!.from + 1] ?? gops.length]);
  const [a, z] = r!.files.get(n)!;
  return Buffer.concat(Array.from({ length: z - a }, (_x, i) => readFileSync(join(dir, `g${a + i}.m4s`))));
};

const page = `import { attachStream } from './web/src/player/hls';
window.start = (u, at) => { const v = document.querySelector('video'); window.log = [];
  attachStream(v, u, 'hls', { startSec: at, config: { debug: false }, onHls: (h, C) => { window.h = h; for (const e of ['FRAG_LOADING','FRAG_BUFFERED','BUFFER_FLUSHING','BUFFER_FLUSHED','ERROR']) h.on(C.Events[e], (_n, d) => window.log.push(Math.round(performance.now()) + ' ' + e + ' ' + (d.frag ? d.frag.type + ' ' + d.frag.sn : (d.type || '') + ' ' + (d.startOffset ?? '') + '-' + (d.endOffset ?? '')) + ' ' + (d.details || ''))); } });
};
/** the film's second in the picture on screen (mod 180) */
window.shows = () => { const v = document.querySelector('video'); const c = document.createElement('canvas'); c.width = 8; c.height = 8; const x = c.getContext('2d'); x.drawImage(v, 0, 0, 8, 8); return [v.currentTime, (x.getImageData(4, 4, 1, 1).data[0] - (30 - 16) * 255 / 219) * 219 / 255]; };
window.why = () => { const h = window.h, v = document.querySelector('video'); const r = (b) => { const o = []; for (let i = 0; b && i < b.length; i++) o.push(b.start(i).toFixed(1) + '-' + b.end(i).toFixed(1)); return o.join(' '); };
  const a = h.audioStreamController ?? h.networkControllers.find((c) => c.playlistType === 'audio'); const m = h.networkControllers.find((c) => c.playlistType === 'main');
  return JSON.stringify({ t: v.currentTime, ready: v.readyState, seeking: v.seeking, buf: r(v.buffered), abuf: r(a?.mediaBuffer?.buffered), a: a && { st: a.state, cur: a.fragCurrent?.sn, next: a.nextLoadPosition, wait: !!a.waitingData, main: a.mainFragLoading?.frag.sn, q: String(h.bufferController?.operationQueue ?? '').trim(), vEnd: h.bufferController?.lastVideoAppendEnd, flushing: a.flushing, buffering: a.buffering }, m: m && { st: m.state, cur: m.fragCurrent?.sn }, log: window.log.slice(-26) }); };`;
const js = (await build({ stdin: { contents: page, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'iife', define: { 'import.meta.env.VITE_DEMO': '"0"' },
  // OLD=<commit>: the same jumps with the player of that commit
  plugins: process.env.OLD ? [{ name: 'old', setup: (x) => void x.onLoad({ filter: /player[\\/]hls\.ts$/ }, () => ({ contents: execFileSync('git', ['show', `${process.env.OLD}:web/src/player/hls.ts`], { encoding: 'utf8' }), loader: 'ts' })) }] : [] })).outputFiles[0].text;

const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",DEFAULT=YES,AUTOSELECT=YES,URI="a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=16584693,CODECS="avc1.42c00d,mp4a.40.2",AUDIO="a"\nv.m3u8\n';
const srv = createServer((q, s) => {
  void (async () => {
    // /<ms before a picture piece>-<ms before the first sound piece of a jump>/<file>
    const m = /^\/(\d+)-(\d+)\/([\w.]+)$/.exec(q.url ?? '');
    if (!m) return void s.setHeader('content-type', 'text/html').end(`<video muted autoplay></video><script>${js.replaceAll('</script', '<\\/script')}</script>`);
    const [, pic, snd, f] = m;
    if (f === 'm.m3u8') return void s.end(MASTER);
    const k = /^([av])(\d+)\.m4s$/.exec(f);
    if (k) {
      const key = `${pic}-${snd}`;
      const n = Number(k[2]);
      if (k[1] === 'v') await wait(Number(pic));
      else { if (n !== (lastSound.get(key) ?? -9) + 1) await wait(Number(snd)); lastSound.set(key, n); }
    }
    if (f === 'v.m3u8') return void s.end(VLIST);
    const data = k?.[1] === 'v' ? piece(`${pic}-${snd}`, Number(k[2])) : readFileSync(join(dir, f));
    if (!k || !PAD) return void s.end(data);
    // a real 4K piece's weight (an empty "free" box after the media), arriving in slices
    const pad = Buffer.alloc(k[1] === 'v' ? PAD : 0);
    if (pad.length) { pad.writeUInt32BE(pad.length, 0); pad.write('free', 4, 'latin1'); }
    const all = Buffer.concat([data, pad]);
    s.setHeader('content-length', all.length);
    for (let i = 0; i < all.length; i += 1_000_000) { s.write(all.subarray(i, i + 1_000_000)); await wait(4); }
    s.end();
  })().catch(() => s.writeHead(404).end());
}).listen(0, '127.0.0.1');
const lastSound = new Map<string, number>();
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

// <picture ms>-<first sound ms>: slow and quick picture, sound before and after it
const cases = (process.env.CASES?.split(',') ?? [10, 150, 700, 1600].flatMap((pic) => [0, 300, 1200, 2500].map((snd) => `${pic}-${snd}`)));
const ROUNDS = Number(process.env.ROUNDS ?? 8);
const SPOTS = [100, 110, 150, 300, 105, 480, 103, 520, 140, 305, 470];
let jumps = 0;
const waits: number[] = [];
const wrong: string[] = [];
const frozen: string[] = [];
const b = await chromium.launch({ ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : { channel: 'chrome' }), args: ['--autoplay-policy=no-user-gesture-required'] });
/** the same jumps every run */
const dice = (seed: number) => () => ((seed = (seed * 48271) % 2147483647) % 1000) / 1000;
await Promise.all(
  Array.from({ length: Number(process.env.TABS ?? 8) }, async () => {
    for (let c = cases.shift(); c; c = cases.shift()) {
      const p = await b.newPage();
      // MBPS=20 RTT=60: a phone's connection
      if (process.env.MBPS) {
        const bytes = (Number(process.env.MBPS) * 1e6) / 8;
        await (await p.context().newCDPSession(p)).send('Network.emulateNetworkConditions', { offline: false, latency: Number(process.env.RTT ?? 60), downloadThroughput: bytes, uploadThroughput: bytes });
      }
      const [pic, snd] = c.split('-').map(Number);
      const rnd = dice(pic * 7919 + snd * 31 + 17 + Number(process.env.SEED ?? 0));
      await p.goto(base);
      await p.evaluate((u) => (window as unknown as { start: (u: string, at: number) => void }).start(u, 100), `${base}/${c}/m.m3u8`);
      let to = 100;
      const path = ['start 100'];
      for (let r = 0; r < ROUNDS; r++) {
        // one to three jumps, the next one often before the last has landed
        for (let k = r ? 1 + Math.floor(rnd() * 3) : 0; k > 0; k--) {
          to = SPOTS[Math.floor(rnd() * SPOTS.length)] + Math.round(rnd() * 8);
          await p.evaluate((x) => void (document.querySelector('video')!.currentTime = x), to);
          jumps++;
          const gap = k > 1 ? Math.round(rnd() * 1.5 * (pic + 200)) : 0;
          path.push(`${to} +${gap}`);
          await p.waitForTimeout(gap);
        }
        const asked = Date.now();
        const ok = await p.waitForFunction((x) => { const v = document.querySelector('video')!; return v.currentTime > x + 0.3 && v.currentTime < x + 30 && !v.seeking; }, to, { timeout: (process.env.MBPS ? 25_000 : 5_000) + 2 * (pic + snd) }).then(() => true, () => false);
        if (!ok) { frozen.push(`${c} at ${to}`); console.log(`FROZEN ${c} [${path.slice(-5).join(', ')}]: ` + (await p.evaluate(() => (window as unknown as { why: () => string }).why()))); break; }
        waits.push(Date.now() - asked);
        const [now, seen] = await p.evaluate(() => (window as unknown as { shows: () => number[] }).shows());
        const off = ((seen! - Math.floor(now! % 180) + 270) % 180) - 90;
        if (Math.abs(off) > 2) wrong.push(`${c} at ${to}: the picture is ${off.toFixed(0)} s off`);
        await p.waitForTimeout(Math.round(rnd() * 2500));
      }
      await p.close();
    }
  }),
);
await b.close();
srv.close();
waits.sort((x, y) => x - y);
console.log(`${jumps} starts and jumps: ${frozen.length} frozen, ${wrong.length} at the wrong place; wait middle ${waits[waits.length >> 1]} ms, one in ten over ${waits[Math.floor(waits.length * 0.9)]} ms, slowest ${waits[waits.length - 1]} ms`);
for (const w of [...frozen, ...wrong].slice(0, 12)) console.log('  ' + w);
process.exit(frozen.length + wrong.length ? 1 : 0);
