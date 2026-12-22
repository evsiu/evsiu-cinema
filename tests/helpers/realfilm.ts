// A small real film for browser tests of sound and subtitles: a different tone per language, text, styled and Blu-ray (picture) subtitles,
// answered by the server's own code (sound pieces, subtitle windows) without a server. ffmpeg makes it on the spot.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audioPlaylist, AudioSidecar, CODEC_STRING, withAudioRenditions } from '../../server/src/playback/audiohls';
import { SubWindows } from '../../server/src/playback/subwindow';

export const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const ff = (...a: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...a]);
export const DUR = 60;
/** in the file's order: English is deliberately neither first nor the default */
export const VOICES = [
  { index: 1, language: 'por', label: 'Portuguese', hz: 900, isDefault: true },
  { index: 2, language: 'eng', label: 'English', hz: 440, isDefault: false },
  { index: 3, language: 'jpn', label: 'Japanese', hz: 1500, isDefault: false },
];
export const SUBS = [
  { index: 4, language: 'por', label: 'Portuguese', codec: 'subrip', format: 'vtt' as const },
  { index: 5, language: 'jpn', label: 'Japanese', codec: 'hdmv_pgs_subtitle', format: 'pgs' as const },
  { index: 6, language: 'fre', label: 'French', codec: 'ass', format: 'ass' as const },
  { index: 7, language: 'eng', label: 'English', codec: 'subrip', format: 'vtt' as const },
];

export interface RealFilm {
  /** the body for one path under the film's base URL, or null (404) */
  answer(path: string): Promise<{ body: Buffer | string; type: string } | null>;
  close(): void;
}

/** @param h264 H.264 with AAC sound (Safari, Firefox, Chrome, Edge); else VP9 with FLAC, which open-source Chromium plays too */
export function realFilm(h264: boolean): RealFilm {
  const d = mkdtempSync(join(tmpdir(), 'realfilm-'));
  const at = (s: number) => `00:00:${String(s).padStart(2, '0')},000`;
  for (const l of ['por', 'eng']) writeFileSync(join(d, `${l}.srt`), [0, 1, 2, 3].map((n) => `${n + 1}\n${at(n * 15 + 1)} --> ${at(n * 15 + 14)}\n${l} line ${n}\n`).join('\n'));
  const media = join(process.cwd(), 'web/src/assets/media');
  const film = join(d, 'film.mkv');
  const codec = h264 ? 'aac' : 'flac';
  ff('-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${DUR}`, ...VOICES.flatMap((v) => ['-f', 'lavfi', '-i', `sine=frequency=${v.hz}:sample_rate=48000:duration=${DUR}`]),
    '-i', join(d, 'por.srt'), '-itsoffset', '1', '-i', join(media, 'reel.en.sup'), '-i', join(media, 'reel.en.ass'), '-i', join(d, 'eng.srt'),
    ...Array.from({ length: 8 }, (_, i) => ['-map', String(i)]).flat(),
    ...(h264 ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'] : ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '500k']),
    '-g', '72', '-c:a', codec, ...(h264 ? [] : ['-sample_fmt:a:1', 's32']), '-ac', '2', '-c:s:0', 'srt', '-c:s:1', 'copy', '-c:s:2', 'copy', '-c:s:3', 'srt', '-t', String(DUR), film);
  const v = join(d, 'v');
  mkdirSync(v);
  ff('-i', film, '-map', '0:v', '-c', 'copy', '-f', 'hls', '-hls_time', '3', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', join(v, '%d.mp4'), join(v, 'main.m3u8'));
  const side = new AudioSidecar({ cacheDir: join(d, 'side'), readRate: 0 });
  for (const a of VOICES) side.layout(`a${a.index}`, 2, { srcChannels: 2, codec, copy: h264, bits: 24 });
  const windows = new SubWindows();
  const HLS = 'application/vnd.apple.mpegurl';
  const spec = (index: number) => `s:${SUBS.findIndex((s) => s.index === index)}`;
  return {
    async answer(path) {
      let m: RegExpExecArray | null;
      if (path === 'master.m3u8')
        return { type: HLS, body: withAudioRenditions(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="${h264 ? 'avc1.42C01E' : 'vp09.00.31.08'},mp4a.40.2",RESOLUTION=640x360\nmain.m3u8\n`,
          VOICES.map((a) => ({ index: a.index, name: a.label, lang: a.language, isDefault: a.isDefault })), 2, (x) => x, (i) => `a${i}/x.m3u8`, CODEC_STRING[codec], 2)! };
      if (/^a\d\/x\.m3u8$/.test(path)) return { type: HLS, body: audioPlaylist(DUR, '.') };
      if ((m = /^a(\d)\/(init|\d+)\.(?:mp4|m4s)$/.exec(path))) {
        const b = await side.read(`a${m[1]}`, film, `a:${Number(m[1]) - 1}`, m[2] === 'init' ? 'init' : Number(m[2]), 0);
        return b ? { type: 'audio/mp4', body: b } : null;
      }
      if ((m = /^s\/(\d)\/(\d+)\.(vtt|sup)$/.exec(path))) {
        const b = m[3] === 'sup' ? await windows.readSup(film, spec(Number(m[1])), Number(m[2])) : await windows.read(film, spec(Number(m[1])), Number(m[2]));
        return b === null ? null : { type: m[3] === 'sup' ? 'application/octet-stream' : 'text/vtt; charset=utf-8', body: b };
      }
      if (path === 'whole.ass') return { type: 'text/plain; charset=utf-8', body: readFileSync(join(media, 'reel.en.ass')) };
      if (/^(main\.m3u8|init\.mp4|\d+\.mp4)$/.test(path)) return { type: path.endsWith('m3u8') ? HLS : 'video/mp4', body: readFileSync(join(v, path)) };
      return null;
    },
    close: () => side.close(),
  };
}
