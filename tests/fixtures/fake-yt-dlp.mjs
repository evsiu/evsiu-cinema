#!/usr/bin/env node
// A stand-in for yt-dlp (round 11 preview tests): prints a `-j` JSON line whose "googlevideo" URLs point at local test
// media, or fails the way the real one does from a CGNAT IP. Controlled by the video key and env:
//   FAKE_YTDLP_MEDIA    base URL of the test media (http://127.0.0.1:<port>/reel.mp4) — required to resolve
//   FAKE_YTDLP_DELAY_MS resolution time (default 0)
//   FAKE_YTDLP_EXPIRE_S URL lifetime (default 6 h)
//   FAKE_YTDLP_LOG      append one line per invocation (client + key) — tests count resolutions
//   FAKE_YTDLP_VERSION  what --version prints (default 2026.08.19)
//   keys: Bot…        → "Sign in to confirm you're not a bot" on every client
//         Gone…       → "Video unavailable"
//         Mweb…       → web_embedded bot-checks, mweb answers with a progressive 360p (itag 18)
//         Tvonly…     → only tv_embedded answers (embedding disabled for web_embedded), with 1080p
//         Webonly…    → only web_embedded answers (tv_embedded refuses), with 1080p
//         Drm…        → tv_embedded lists encrypted (has_drm "maybe") HLS rungs; web_embedded answers a muxed 1080p HLS
//         LowRes…     → every client answers a progressive 360p (a trailer that exists only in low quality)
//         Crash…      → exits 1 with an unknown error
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write(`${process.env.FAKE_YTDLP_VERSION ?? '2026.08.19'}\n`);
  process.exit(0);
}
const url = args[args.length - 1] ?? '';
const key = /[?&]v=([^&]+)/.exec(url)?.[1] ?? '';
const client = /player_client=([\w-]+)/.exec(args[args.indexOf('--extractor-args') + 1] ?? '')?.[1] ?? '?';
if (process.env.FAKE_YTDLP_LOG) appendFileSync(process.env.FAKE_YTDLP_LOG, `${client} ${key}\n`);
const delay = Number(process.env.FAKE_YTDLP_DELAY_MS ?? 0);
await new Promise((r) => setTimeout(r, delay));

const fail = (msg) => {
  process.stderr.write(`ERROR: [youtube] ${key}: ${msg}\n`);
  process.exit(1);
};
if (key.startsWith('Bot')) fail('Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.');
if (key.startsWith('Gone')) fail('Video unavailable. This video is no longer available');
if (key.startsWith('Crash')) fail('Something unexpected happened');
if (key.startsWith('Mweb') && client !== 'mweb') fail('Sign in to confirm you’re not a bot.');
if (key.startsWith('Tvonly') && client !== 'tv_embedded') fail('Video unavailable. The uploader has not made this video available in your country');
if (key.startsWith('Webonly') && client !== 'web_embedded') fail('Video unavailable. This video is not available');
const base = process.env.FAKE_YTDLP_MEDIA;
if (!base) fail('no FAKE_YTDLP_MEDIA');
const exp = Math.floor(Date.now() / 1000) + Number(process.env.FAKE_YTDLP_EXPIRE_S ?? 6 * 3600);
const u = (q) => `${base}?${q}&id=${key}&expire=${exp}&ip=203.0.113.7`;
// the live-fake serves reel.webm (Opus) unless FAKE_YT_H264=1 (AAC): report the codec it really serves
const acodec = process.env.FAKE_YTDLP_ACODEC ?? 'mp4a.40.2';
const headers = { 'User-Agent': 'Mozilla/5.0 (fake yt-dlp)', Accept: '*/*', 'Accept-Language': 'en-us,en;q=0.5' };
let out;
if (key.startsWith('Drm') && client === 'web_embedded') {
  out = { id: key, duration: 60, format_id: '96', url: u('itag=96'), height: 1080, vcodec: 'avc1.640028', acodec, protocol: 'm3u8_native', http_headers: headers, formats: [] };
} else if (client === 'mweb' || key.startsWith('LowRes')) {
  out = { id: key, duration: 60, format_id: '18', url: u('itag=18'), height: 360, vcodec: 'avc1.42001E', acodec, protocol: 'https', http_headers: headers, formats: [] };
} else {
  const v = { format_id: '137', url: u('itag=137'), height: 1080, vcodec: 'avc1.640028', acodec: 'none', protocol: 'https', tbr: 1500 };
  const a = { format_id: '140', url: u('itag=140'), height: null, vcodec: 'none', acodec, protocol: 'https', tbr: 128 };
  const v720 = { format_id: '136', url: u('itag=136'), height: 720, vcodec: 'avc1.4d401f', acodec: 'none', protocol: 'https', tbr: 900 };
  const vp9 = { format_id: '247', url: u('itag=247'), height: 720, vcodec: 'vp9', acodec: 'none', protocol: 'https', tbr: 1000 };
  const drm = key.startsWith('Drm') ? [{ format_id: '292', url: u('itag=292'), height: 1080, vcodec: 'avc1.640028', acodec: 'none', protocol: 'm3u8_native', tbr: 8589, has_drm: 'maybe' }] : [];
  out = { id: key, duration: 60, format_id: '137+140', height: 1080, requested_formats: [v, a], formats: [a, vp9, v720, v, ...drm], http_headers: headers };
}
process.stdout.write(`${JSON.stringify(out)}\n`);
