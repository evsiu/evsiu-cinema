// A/V sync measurement on the synthetic clips (tests/av-sync/clips.sh), through every path the app plays:
//   source   the file itself (direct play; the browser's demuxer applies edit lists)
//   jf       Jellyfin's own HLS transcode (fMP4, video + its muxed audio), from the start and after a seek to 7:13
//   sidecar  the BFF's per-language AAC renditions (server/src/playback/audiohls.ts) against Jellyfin's video timeline: from the
//            start, after a seek to 7:13, after an audio-language switch at 3:00, and across the whole file (drift)
// Usage: CLIPS=<dir> [JF_URL=http://127.0.0.1:8096 JF_TOKEN=… JF_USER=…] npx tsx tests/av-sync/run.ts [--out report.json]
// Exit 1 when any measured |offset| > LIMIT_MS (20).
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AudioSidecar, SEG_SEC, segmentOf } from '../../server/src/playback/audiohls';
import { multiAudioGate } from '../../server/src/playback/play-latency';
import { buildDeviceProfile } from '../../shared/quality/profile';
import { capsFromProbe } from '../../shared/quality/caps';
import { PROBES } from '../fixtures/probes';
import { beeps, flashes, offsets, startTimes, summary } from './marks';
import { alignToVideo, audioIdsOfInit, dropEdits, shiftTracks, stripAudioInit, stripAudioSegment, trackEdits } from '../../server/src/playback/fmp4';

const LIMIT_MS = Number(process.env.LIMIT_MS ?? 20);
const CLIPS = process.env.CLIPS ?? 'av-clips';
const JF = process.env.JF_URL;
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'av-sync-report.json';
const work = mkdtempSync(join(tmpdir(), 'evsiu-av-'));
const SEEK_SEC = 7 * 60 + 13;
const SWITCH_SEC = 3 * 60;

type Row = { clip: string; path: string; n: number; min: number; max: number; worst: number; note?: string; info?: boolean };
const rows: Row[] = [];
const facts: Record<string, unknown> = {};
/** info rows (the "before" state, a path the BFF does not serve for that file) are reported but do not fail the run */
const add = (clip: string, path: string, o: number[], note?: string, info = false) => {
  const s = summary(o);
  rows.push({ clip, path, ...s, ...(note ? { note } : {}), ...(info ? { info } : {}) });
  console.log(`${clip.padEnd(26)} ${path.padEnd(34)} n=${String(s.n).padStart(3)} worst=${String(s.worst).padStart(7)} ms  [${s.min} … ${s.max}]${note ? `  ${note}` : ''}`);
  // an over-limit row lists every offset, in order: tells a one-off boundary beep from a constant shift
  if (!info && Math.abs(s.worst) > 20) console.log(`${''.padEnd(26)} offsets ${JSON.stringify(o)}`);
};

const cat = (name: string, parts: Buffer[]) => {
  const f = join(work, name);
  writeFileSync(f, Buffer.concat(parts));
  return f;
};

function audioCodec(file: string, index: number): string {
  return spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-select_streams', String(index), '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim();
}
function audioIndexes(file: string): number[] {
  const r = spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return r.stdout.trim().split('\n').filter(Boolean).map(Number);
}
function duration(file: string): number {
  const r = spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return Number(r.stdout.trim());
}

// ---------- sidecar ----------
async function sidecarRange(sc: AudioSidecar, key: string, file: string, index: number, from: number, to: number, videoShiftSec = 0): Promise<string> {
  // made like a play on a surround setup would get it (up to 5.1, as Jellyfin's conversion would have been)
  const ch = Number(spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-select_streams', String(index), '-show_entries', 'stream=channels', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim()) || 2;
  sc.layout(key, Math.min(ch, 6));
  const init = await sc.read(key, file, index, 'init');
  if (!init) throw new Error(`sidecar: no init for ${key}`);
  const parts = [init];
  for (let s = from; s <= to; s++) {
    const b = await sc.read(key, file, index, s, videoShiftSec);
    if (!b) throw new Error(`sidecar: segment ${s} of ${key} not made`);
    parts.push(b);
  }
  return cat(`${key}-${from}-${to}.mp4`, parts);
}

// ---------- Jellyfin ----------
const jfAuth = () => ({ Authorization: `MediaBrowser Client="evsiu-av-sync", Device="ci", DeviceId="evsiu-av-sync", Version="1", Token="${process.env.JF_TOKEN}"` });
async function jfGet(path: string): Promise<Response> {
  const r = await fetch(`${JF}${path.startsWith('/') ? '' : '/'}${path}`, { headers: jfAuth(), signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`jellyfin ${r.status} ${path.slice(0, 120)}`);
  return r;
}
async function jfItems(): Promise<Map<string, string>> {
  const r = (await (await jfGet(`/Items?Recursive=true&IncludeItemTypes=Movie,Video&Fields=Path&UserId=${process.env.JF_USER}`)).json()) as { Items: { Id: string; Path?: string }[] };
  return new Map(r.Items.filter((i) => i.Path).map((i) => [i.Path!.split('/').pop()!, i.Id]));
}
type JfPlay = { init: string; segs: string[]; base: string; durs: number[]; tu: string };
/** the Jellyfin segment that holds second t (its segments are not the sidecar's 3.84 s) */
const jfSegmentOf = (p: JfPlay, t: number) => {
  let at = 0;
  for (let i = 0; i < p.durs.length; i++) if ((at += p.durs[i]) > t) return i;
  return p.durs.length - 1;
};
async function jfPlay(itemId: string, audioIndex: number, maxBitrate?: number): Promise<JfPlay> {
  const caps = capsFromProbe('chromium', PROBES.chromium);
  const body = { DeviceProfile: buildDeviceProfile(caps, maxBitrate ? { maxBitrate } : {}) };
  const q = new URLSearchParams({ UserId: process.env.JF_USER!, StartTimeTicks: '0', IsPlayback: 'true', AutoOpenLiveStream: 'true', AudioStreamIndex: String(audioIndex), MaxStreamingBitrate: String(maxBitrate ?? 200_000_000), EnableDirectPlay: 'false', EnableDirectStream: 'false' });
  const r = await fetch(`${JF}/Items/${itemId}/PlaybackInfo?${q}`, { method: 'POST', headers: { ...jfAuth(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const info = (await r.json()) as { MediaSources: { TranscodingUrl?: string }[] };
  const tu = info.MediaSources?.[0]?.TranscodingUrl;
  if (!tu) throw new Error(`jellyfin: no TranscodingUrl for ${itemId}`);
  const master = await (await jfGet(tu)).text();
  const dir = tu.slice(0, tu.indexOf('master.m3u8'));
  const variant = master.split('\n').find((l) => l && !l.startsWith('#'))!;
  const main = await (await jfGet(dir + variant)).text();
  const vdir = (dir + variant).slice(0, (dir + variant).lastIndexOf('/') + 1);
  const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(main)?.[1];
  if (!init) throw new Error('jellyfin: no EXT-X-MAP (not fMP4?)');
  facts[`jf-url-${itemId}`] = tu.replace(/(api_key|ApiKey)=[^&]*/gi, '');
  return { init: vdir + init, segs: main.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => vdir + l), base: vdir, tu, durs: [...main.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1])) };
}
/** a range of Jellyfin's pieces three ways: as Jellyfin sends them, as the BFF passes them on (edit lists baked in), and as
 *  the BFF passes the picture alone for the gapless-language path (its audio cut out) */
async function jfRange(p: JfPlay, name: string, from: number, to: number): Promise<{ raw: string; bff: string; video: string; videoShiftSec: number }> {
  const init = Buffer.from(await (await jfGet(p.init)).arrayBuffer());
  const segs: Buffer[] = [];
  for (let s = from; s <= to && s < p.segs.length; s++) segs.push(Buffer.from(await (await jfGet(p.segs[s])).arrayBuffer()));
  const edits = trackEdits(init);
  if (!edits) throw new Error('jellyfin init not understood');
  facts[`edits-${name}`] = edits;
  const shifts = alignToVideo(edits);
  const ids = audioIdsOfInit(init)!;
  const vInit = dropEdits(stripAudioInit(init)!)!;
  return {
    raw: cat(name, [init, ...segs]),
    bff: cat(`bff-${name}`, [dropEdits(init)!, ...segs.map((x) => (shifts.size ? shiftTracks(x, shifts)! : x))]),
    video: cat(`video-${name}`, [vInit, ...segs.map((x) => stripAudioSegment(x, ids)!)]),
    videoShiftSec: edits.find((e) => e.handler === 'vide')?.shiftSec ?? 0,
  };
}

async function main() {
  const files = readdirSync(CLIPS).filter((f) => /^sync-.*\.(mkv|mp4|ts)$/.test(f)).sort();
  const sc = new AudioSidecar({ cacheDir: join(work, 'sidecar'), readRate: 0, maxJobs: 8 });
  const items = JF ? await jfItems() : new Map<string, string>();
  for (const f of files) {
    const file = join(CLIPS, f);
    const clip = f.replace(/\.\w+$/, '');
    const dur = duration(file);
    const aidx = audioIndexes(file);
    facts[`start-${clip}`] = startTimes(file);
    const seekSeg = segmentOf(SEEK_SEC);
    const lastSeg = Math.ceil(dur / SEG_SEC) - 1;

    // source (direct play): the demuxer applies edit lists
    const srcFlash = flashes(file, { editlist: true });
    add(clip, 'source (direct play)', offsets(srcFlash, beeps(file, { editlist: true })));

    const zero = (facts[`start-${clip}`] as { format?: number }).format || 0;
    const srcRel = srcFlash.map((x) => x - zero);
    const id = items.get(f);
    const sidecar = async (tag: string, shift: number) => {
      const whole = beeps(await sidecarRange(sc, `${clip}-${tag}-a${aidx[0]}`, file, aidx[0], 0, lastSeg, shift));
      const seek = beeps(await sidecarRange(sc, `${clip}-${tag}-seek-a${aidx[0]}`, file, aidx[0], seekSeg, Math.min(lastSeg, seekSeg + 3), shift));
      const sw = aidx[1] !== undefined ? beeps(await sidecarRange(sc, `${clip}-${tag}-a${aidx[1]}`, file, aidx[1], segmentOf(SWITCH_SEC), segmentOf(SWITCH_SEC) + 3, shift)) : null;
      sc.killPlay(`${clip}-${tag}`);
      return { whole, seek, sw };
    };
    if (!JF || !id) {
      // the sidecar on its own (no video delay): its timeline against the source's (zero = the file's start)
      const a = await sidecar('solo', 0);
      add(clip, 'sidecar vs source timeline', offsets(srcRel, a.whole));
      add(clip, 'sidecar seek 7:13 vs source', offsets(srcRel, a.seek));
      continue;
    }
    // Jellyfin from the start, and after a seek (a fresh play session, so it really restarts its transcode there)
    const p = await jfPlay(id, aidx[0]);
    const jw = await jfRange(p, `${clip}-jf.mp4`, 0, p.segs.length - 1);
    const ps = await jfPlay(id, aidx[0]);
    const jSeek = jfSegmentOf(ps, SEEK_SEC);
    const js = await jfRange(ps, `${clip}-jf-seek.mp4`, jSeek, Math.min(ps.segs.length - 1, jSeek + 5));
    const jfFl = flashes(jw.raw);
    const jfSeekFl = flashes(js.raw);
    add(clip, 'before: jellyfin as sent (own audio)', offsets(jfFl, beeps(jw.raw)), 'before', true);
    // does the BFF serve this file's audio itself (catalog.ts multiAudioGate)? Then Jellyfin's own audio never plays
    const own = multiAudioGate({ protocol: 'hls', isLive: false, preview: false, transcodingUrl: p.tu, path: file, audioTracks: aidx.length, audioCodec: audioCodec(file, aidx[0]) }) !== null;
    const ownNote = own ? undefined : "not served: the BFF's audio track plays";
    add(clip, 'jellyfin video: seek vs continuous', offsets(jfFl, jfSeekFl), 'flash vs flash');
    // single-language path, as the BFF serves it: MSE view and edit-list view are the same (no edit lists left)
    const bFl = flashes(jw.bff);
    add(clip, 'jf hls via BFF (own audio)', offsets(bFl, beeps(jw.bff)), ownNote, !own);
    add(clip, 'jf hls via BFF, players applying edits', offsets(flashes(jw.bff, { editlist: true }), beeps(jw.bff, { editlist: true })), ownNote, !own);
    add(clip, 'jf hls via BFF, seek 7:13', offsets(flashes(js.bff), beeps(js.bff)), ownNote, !own);
    // gapless-language path: the BFF's video-only picture + the sidecar's sound
    const vFl = flashes(jw.video);
    const vSeekFl = flashes(js.video);
    const sc1 = await sidecar('jf', jw.videoShiftSec);
    facts[`marks-${clip}`] = { videoShiftSec: jw.videoShiftSec, vFlashes: vFl.slice(0, 4), vSeekFlashes: vSeekFl.slice(0, 6), scBeeps: sc1.whole.slice(0, 4), scSeekBeeps: sc1.seek.slice(0, 8) };
    console.log(clip, JSON.stringify(facts[`marks-${clip}`]));
    add(clip, 'sidecar + video, from start', offsets(vFl, sc1.whole));
    add(clip, 'sidecar + video, seek 7:13', offsets(vSeekFl, sc1.seek));
    add(clip, 'sidecar seek vs continuous video', offsets(vFl, sc1.seek));
    if (sc1.sw) add(clip, 'sidecar switch @3:00 + video', offsets(vFl, sc1.sw));
    // a full video transcode (a low bitrate forces it)
    const pt = await jfPlay(id, aidx[0], 2_000_000);
    const jt = await jfRange(pt, `${clip}-jf-tc.mp4`, 0, 20);
    const ownTc = multiAudioGate({ protocol: 'hls', isLive: false, preview: false, transcodingUrl: pt.tu, path: file, audioTracks: aidx.length, audioCodec: audioCodec(file, aidx[0]) }) !== null;
    add(clip, 'jf video transcode via BFF (own audio)', offsets(flashes(jt.bff), beeps(jt.bff)), ownTc ? undefined : "not served: the BFF's audio track plays", !ownTc);
    const sc2 = jt.videoShiftSec === jw.videoShiftSec ? sc1 : await sidecar('tc', jt.videoShiftSec);
    add(clip, 'sidecar + video transcode', offsets(flashes(jt.video), sc2.whole));
  }
  sc.close();
  const bad = rows.filter((r) => !r.info && (r.n === 0 || Math.abs(r.worst) > LIMIT_MS));
  writeFileSync(out, JSON.stringify({ limitMs: LIMIT_MS, ffmpeg: spawnSync(process.env.FFMPEG ?? 'ffmpeg', ['-version'], { encoding: 'utf8' }).stdout.split('\n')[0], rows, facts }, null, 2));
  console.log(`\n${rows.length} measurements, ${bad.length} over ${LIMIT_MS} ms or empty → ${out}`);
  process.exit(bad.length ? 1 : 0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
