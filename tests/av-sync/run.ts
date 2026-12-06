// A/V sync measurement on the synthetic clips (tests/av-sync/clips.sh), through every path the app plays:
//   source   the file itself (direct play; the browser's demuxer applies edit lists)
//   jf       Jellyfin's own HLS transcode (fMP4, video + its muxed audio), from the start and after a seek to 7:13
//   sidecar  the BFF's per-language AAC renditions (server/src/audiohls.ts) against Jellyfin's video timeline: from the
//            start, after a seek to 7:13, after an audio-language switch at 3:00, and across the whole file (drift)
// Usage: CLIPS=<dir> [JF_URL=http://127.0.0.1:8096 JF_TOKEN=… JF_USER=…] npx tsx tests/av-sync/run.ts [--out report.json]
// Exit 1 when any measured |offset| > LIMIT_MS (20).
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AudioSidecar, SEG_SEC, segmentOf } from '../../server/src/audiohls';
import { buildDeviceProfile } from '../../shared/quality/profile';
import { capsFromProbe } from '../../shared/quality/caps';
import { PROBES } from '../fixtures/probes';
import { beeps, flashes, offsets, startTimes, summary } from './marks';

const LIMIT_MS = Number(process.env.LIMIT_MS ?? 20);
const CLIPS = process.env.CLIPS ?? 'av-clips';
const JF = process.env.JF_URL;
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : 'av-sync-report.json';
const work = mkdtempSync(join(tmpdir(), 'evsiu-av-'));
const SEEK_SEC = 7 * 60 + 13;
const SWITCH_SEC = 3 * 60;

type Row = { clip: string; path: string; n: number; min: number; max: number; worst: number; note?: string };
const rows: Row[] = [];
const facts: Record<string, unknown> = {};
const add = (clip: string, path: string, o: number[], note?: string) => {
  const s = summary(o);
  rows.push({ clip, path, ...s, ...(note ? { note } : {}) });
  console.log(`${clip.padEnd(26)} ${path.padEnd(34)} n=${String(s.n).padStart(3)} worst=${String(s.worst).padStart(7)} ms  [${s.min} … ${s.max}]${note ? `  ${note}` : ''}`);
};

const cat = (name: string, parts: Buffer[]) => {
  const f = join(work, name);
  writeFileSync(f, Buffer.concat(parts));
  return f;
};

function audioIndexes(file: string): number[] {
  const r = spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return r.stdout.trim().split('\n').filter(Boolean).map(Number);
}
function duration(file: string): number {
  const r = spawnSync(process.env.FFPROBE ?? 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return Number(r.stdout.trim());
}

// ---------- sidecar ----------
async function sidecarRange(sc: AudioSidecar, key: string, file: string, index: number, from: number, to: number): Promise<string> {
  const init = await sc.read(key, file, index, 'init');
  if (!init) throw new Error(`sidecar: no init for ${key}`);
  const parts = [init];
  for (let s = from; s <= to; s++) {
    const b = await sc.read(key, file, index, s);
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
type JfPlay = { init: string; segs: string[]; base: string };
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
  return { init: vdir + init, segs: main.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => vdir + l), base: vdir };
}
async function jfRange(p: JfPlay, name: string, from: number, to: number): Promise<string> {
  const parts = [Buffer.from(await (await jfGet(p.init)).arrayBuffer())];
  for (let s = from; s <= to && s < p.segs.length; s++) parts.push(Buffer.from(await (await jfGet(p.segs[s])).arrayBuffer()));
  return cat(name, parts);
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

    // sidecar: whole file from 0, a seek job, and the second language from 3:00
    const whole = await sidecarRange(sc, `${clip}-a${aidx[0]}`, file, aidx[0], 0, lastSeg);
    const scWhole = beeps(whole);
    const seek = await sidecarRange(sc, `${clip}-seek-a${aidx[0]}`, file, aidx[0], seekSeg, Math.min(lastSeg, seekSeg + 3));
    const scSeek = beeps(seek);
    let scSwitch: number[] | null = null;
    if (aidx[1] !== undefined) scSwitch = beeps(await sidecarRange(sc, `${clip}-a${aidx[1]}`, file, aidx[1], segmentOf(SWITCH_SEC), segmentOf(SWITCH_SEC) + 3));
    sc.killPlay(clip);

    // the sidecar on its own: its timeline against the source's (zero = the file's start, as Jellyfin's start_at_zero)
    const zero = (facts[`start-${clip}`] as { format?: number }).format || 0;
    const srcRel = srcFlash.map((x) => x - zero);
    add(clip, 'sidecar vs source timeline', offsets(srcRel, scWhole));
    add(clip, 'sidecar seek 7:13 vs source', offsets(srcRel, scSeek));

    const id = items.get(f);
    if (!JF || !id) continue;
    // Jellyfin's transcode: its own muxed audio against its video (the single-language path)
    const p = await jfPlay(id, aidx[0]);
    const jfWhole = await jfRange(p, `${clip}-jf.mp4`, 0, p.segs.length - 1);
    const jfFl = flashes(jfWhole);
    facts[`jf-first-flash-${clip}`] = jfFl[0];
    add(clip, 'jellyfin hls (own audio)', offsets(jfFl, beeps(jfWhole)));
    const jfSeekFile = await jfRange(p, `${clip}-jf-seek.mp4`, seekSeg - 0, Math.min(p.segs.length - 1, seekSeg + 3));
    const jfSeekFl = flashes(jfSeekFile);
    add(clip, 'jellyfin hls seek 7:13 (own audio)', offsets(jfSeekFl, beeps(jfSeekFile)));
    // the gapless-language path: Jellyfin's picture + the sidecar's sound on one timeline
    add(clip, 'sidecar + jf video, from start', offsets(jfFl, scWhole));
    add(clip, 'sidecar + jf video, seek 7:13', offsets(jfSeekFl, scSeek));
    add(clip, 'sidecar seek vs jf continuous', offsets(jfFl, scSeek), 'restart must not move the timeline');
    if (scSwitch) add(clip, 'sidecar switch @3:00 + jf video', offsets(jfFl, scSwitch));
    // a full video transcode (low bitrate forces it) keeps the same timeline
    const pt = await jfPlay(id, aidx[0], 2_000_000);
    const jfT = await jfRange(pt, `${clip}-jf-tc.mp4`, 0, 20);
    const jfTFl = flashes(jfT);
    add(clip, 'jellyfin video transcode (own audio)', offsets(jfTFl, beeps(jfT)));
    add(clip, 'sidecar + jf video transcode', offsets(jfTFl, scWhole));
  }
  sc.close();
  const bad = rows.filter((r) => r.n === 0 || Math.abs(r.worst) > LIMIT_MS);
  writeFileSync(out, JSON.stringify({ limitMs: LIMIT_MS, ffmpeg: spawnSync(process.env.FFMPEG ?? 'ffmpeg', ['-version'], { encoding: 'utf8' }).stdout.split('\n')[0], rows, facts }, null, 2));
  console.log(`\n${rows.length} measurements, ${bad.length} over ${LIMIT_MS} ms or empty → ${out}`);
  process.exit(bad.length ? 1 : 0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
