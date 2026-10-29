// Round 35: proves the audio-language switch is gapless in a real browser.
//   npx tsx scripts/gapless-check.ts
// Builds a 60 s test video with two audio tracks (440 Hz / 880 Hz tones), serves it the way the BFF does (video variant +
// per-language AudioSidecar renditions behind one master playlist), plays it in headless Chromium with hls.js, switches
// the language mid-play and listens to what the <video> element actually outputs (WebAudio tap): the longest silent run
// around the switch, whether the picture kept moving, and that the new tone arrives.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { AudioSidecar, audioPlaylist, withAudioRenditions } from '../server/src/audiohls';

const dir = mkdtempSync(join(tmpdir(), 'gapless-'));
const DUR = 60;
const file = join(dir, 'two.mkv');
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=24:duration=${DUR}`, '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${DUR}`, '-f', 'lavfi', '-i', `sine=frequency=880:sample_rate=48000:duration=${DUR}`, '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '72', '-c:a', 'libopus', file]);
// the "Jellyfin" side: the video as 3 s fMP4 segments (muxed audio included, like Jellyfin's variant)
const vdir = join(dir, 'v');
execFileSync('sh', ['-c', `mkdir -p ${vdir} && ffmpeg -v error -i ${file} -map 0:v -c:v copy -an -f hls -hls_time 3 -hls_playlist_type vod -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename ${vdir}/%d.m4s ${vdir}/main.m3u8`]);
const side = new AudioSidecar({ cacheDir: dir, readRate: 0, codec: 'opus' });
const R = [
  { index: 1, name: 'Low', lang: 'eng', isDefault: true },
  { index: 2, name: 'High', lang: 'deu', isDefault: false },
];
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="vp09.00.10.08",RESOLUTION=320x180\nmain.m3u8\n';

const server = createServer(async (req, res) => {
  const u = new URL(req.url ?? '/', 'http://x');
  const p = u.pathname;
  const send = (body: Buffer | string, type: string) => res.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*' }).end(body);
  try {
    if (p === '/') return send(`<video id=v playsinline></video><script src="/hls.js"></script>`, 'text/html');
    if (p === '/hls.js') return send(readFileSync('node_modules/hls.js/dist/hls.min.js'), 'text/javascript');
    if (p === '/master.m3u8') return send(withAudioRenditions(master, R, 1, (rel) => `/v/${rel}`, (i) => `/a/${i}.m3u8`, 'opus')!, 'application/vnd.apple.mpegurl');
    if (p.startsWith('/v/')) return send(readFileSync(join(vdir, p.slice(3))), p.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4');
    let m = /^\/a\/(\d+)\.m3u8$/.exec(p);
    if (m) return send(audioPlaylist(DUR, `/a/${m[1]}`), 'application/vnd.apple.mpegurl');
    m = /^\/a\/(\d+)\/(init\.mp4|(\d+)\.m4s)$/.exec(p);
    if (m) {
      const buf = await side.read(`t-${m[1]}`, file, Number(m[1]), m[2] === 'init.mp4' ? 'init' : Number(m[3]));
      if (!buf) return res.writeHead(504).end();
      return send(buf, 'audio/mp4');
    }
    res.writeHead(404).end();
  } catch (e) {
    res.writeHead(500).end(String(e));
  }
});
await new Promise<void>((r) => server.listen(0, r));
console.log('server up');
const port = (server.address() as { port: number }).port;

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
console.log('browser up');
const page = await browser.newPage();
if (process.env.GL_DEBUG) page.on('request', (r) => console.log('req', r.url().replace(/^.*:\d+/, '')));
page.on('console', (m) => process.env.GL_DEBUG && console.log('console', m.text()));
page.on('pageerror', (e) => console.log('pageerror', e.message));
await page.addInitScript('window.__name = (f) => f; window.__verbose = ' + (process.env.GL_VERBOSE ? 'true' : 'false'));
await page.goto(`http://localhost:${port}/`);
const result = await page.evaluate(async () => {
  const w = window as unknown as { Hls: any };
  const v = document.getElementById('v') as HTMLVideoElement;
  const hls = new w.Hls({ debug: !!(window as any).__verbose });
  hls.on(w.Hls.Events.ERROR, (_e: unknown, d: any) => console.log('hlserr', d.type, d.details, d.fatal, d.reason ?? '', d.error?.message ?? '', d.sourceBufferName ?? '', d.frag?.sn ?? '', d.frag?.type ?? ''));
  hls.on(w.Hls.Events.AUDIO_TRACK_SWITCHED, (_e: unknown, d: any) => console.log('switched', d.id));
  hls.loadSource('/master.m3u8');
  hls.attachMedia(v);
  await new Promise<void>((r) => hls.on(w.Hls.Events.MANIFEST_PARSED, () => r()));
  const ac = new AudioContext();
  const src = ac.createMediaElementSource(v);
  const an = ac.createAnalyser();
  an.fftSize = 2048;
  src.connect(an);
  an.connect(ac.destination);
  await ac.resume();
  await v.play();
  const buf = new Float32Array(an.fftSize);
  const log: { t: number; hz: number; rms: number }[] = [];
  let silentRun = 0, maxSilent = 0, lastTime = v.currentTime, frozenMs = 0, maxFrozen = 0;
  const sample = () => {
    an.getFloatTimeDomainData(buf);
    let sum = 0, cross = 0;
    for (let i = 0; i < buf.length; i++) {
      sum += buf[i] * buf[i];
      if (i && (buf[i] < 0) !== (buf[i - 1] < 0)) cross++;
    }
    const rms = Math.sqrt(sum / buf.length);
    const hz = (cross / 2) / (buf.length / ac.sampleRate);
    log.push({ t: performance.now(), hz, rms });
    if (rms < 0.005) silentRun += 25; else { maxSilent = Math.max(maxSilent, silentRun); silentRun = 0; }
    if (v.currentTime === lastTime && !v.paused) frozenMs += 25; else { maxFrozen = Math.max(maxFrozen, frozenMs); frozenMs = 0; lastTime = v.currentTime; }
  };
  const iv = setInterval(sample, 25);
  await new Promise((r) => setTimeout(r, 8000));
  const before = log.slice(-20).map((l) => l.hz);
  maxSilent = 0; silentRun = 0; maxFrozen = 0; frozenMs = 0;
  const t0 = v.currentTime;
  hls.nextAudioTrack = 1;
  await new Promise((r) => setTimeout(r, 6000));
  const after = log.slice(-20).map((l) => l.hz);
  const out: Record<string, unknown> = { switchedAt: t0, maxSilentMs: Math.max(maxSilent, silentRun), maxFrozenVideoMs: Math.max(maxFrozen, frozenMs), hzBefore: Math.round(before.reduce((a, b) => a + b, 0) / before.length), hzAfter: Math.round(after.reduce((a, b) => a + b, 0) / after.length) };
  // a seek far ahead, then back to the first language: the sidecar starts new jobs and the timeline must still line up
  v.currentTime = 40;
  await new Promise((r) => setTimeout(r, 5000));
  const afterSeek = log.slice(-20).map((l) => l.hz);
  out.seekedTo = v.currentTime;
  out.hzAfterSeek = Math.round(afterSeek.reduce((a, b) => a + b, 0) / afterSeek.length);
  hls.nextAudioTrack = 0;
  await new Promise((r) => setTimeout(r, 6000));
  const back = log.slice(-20).map((l) => l.hz);
  out.hzBack = Math.round(back.reduce((a, b) => a + b, 0) / back.length);
  out.endedAt = v.currentTime;
  clearInterval(iv);
  return out;
});
console.log(JSON.stringify(result));
await browser.close();
server.close();
side.close();
rmSync(dir, { recursive: true, force: true });
const r = result as Record<string, number>;
const ok = r.hzAfterSeek > 840 && r.hzAfterSeek < 920 && r.hzBack > 400 && r.hzBack < 480 && result.hzBefore > 400 && result.hzBefore < 480 && result.hzAfter > 840 && result.hzAfter < 920 && result.maxSilentMs <= 50 && result.maxFrozenVideoMs <= 100;
console.log(ok ? 'GAPLESS OK' : 'GAPLESS FAILED');
process.exit(ok ? 0 : 1);
