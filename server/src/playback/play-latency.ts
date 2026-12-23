// Play-start latency helpers (kept out of catalog.ts so they can be unit-tested with fakes):
//   · retargetInfo(): re-aim a cached / earlier PlaybackInfo answer at a new PlaySessionId and start position. Only a transcode bakes
//     either into its URL, so nothing has to be asked of Jellyfin again.
//   · TranscodePrestarter: while the client is still loading the playlists, fetch the HLS init segment and segment 0 from Jellyfin
//     with the same PlaySessionId, so ffmpeg is already running when the player asks. Fire and forget: errors are swallowed, it has a
//     short timeout, it never blocks the Play response, and it stands down when the client got there first.
//   · multiAudioGate(): the reason the gapless-audio (AAC sidecar) path was or was not chosen, for the [play-audio] log line.

/** set (or, with undefined, remove) one query parameter, case-insensitively; the rest of the URL is untouched */
export function setQueryParam(url: string, key: string, value: string | number | undefined): string {
  const i = url.indexOf('?');
  const path = i < 0 ? url : url.slice(0, i);
  const qs = i < 0 ? '' : url.slice(i + 1);
  const rest = qs.split('&').filter((kv) => kv && kv.split('=')[0]!.toLowerCase() !== key.toLowerCase());
  if (value !== undefined) rest.push(`${key}=${value}`);
  return rest.length ? `${path}?${rest.join('&')}` : path;
}

/** an HLS playlist URL (Jellyfin's dynamic HLS: master.m3u8 / main.m3u8) */
const isHlsUrl = (url: string) => /\.m3u8(\?|$)/i.test(url);

/**
 * The Jellyfin transcode URL for another play session / start position (StartTimeTicks is left out at 0, as Jellyfin does).
 * An HLS URL never carries StartTimeTicks: Jellyfin builds its own HLS URLs without it (the player seeks to the start), and its
 * segment endpoint answers 400 "StartTimeTicks is not allowed" to every segment of a playlist that has it. Re-aiming a cached
 * answer with it was the endless spinner on a second resume of the same episode (7 Dec 2026).
 */
export function retargetTranscodeUrl(url: string, o: { playSessionId?: string; startSec?: number }): string {
  let u = url;
  if (o.playSessionId !== undefined) u = setQueryParam(u, 'PlaySessionId', o.playSessionId);
  if (isHlsUrl(u)) u = setQueryParam(u, 'StartTimeTicks', undefined);
  else if (o.startSec !== undefined) u = setQueryParam(u, 'StartTimeTicks', o.startSec > 0 ? Math.round(o.startSec * 10_000_000) : undefined);
  return u;
}

interface InfoLike {
  PlaySessionId?: string | null;
  MediaSources?: { TranscodingUrl?: string | null }[] | null;
}

/** a copy of a PlaybackInfo answer for a new play session; a transcode's URL follows the new session id and start position */
export function retargetInfo<T extends InfoLike>(info: T, o: { playSessionId?: string; startSec?: number }): T {
  const c = structuredClone(info);
  if (o.playSessionId !== undefined) c.PlaySessionId = o.playSessionId;
  for (const m of c.MediaSources ?? []) if (m.TranscodingUrl) m.TranscodingUrl = retargetTranscodeUrl(m.TranscodingUrl, o);
  return c;
}

export interface MultiAudioGateInput {
  protocol: 'hls' | 'direct';
  isLive: boolean;
  preview: boolean;
  transcodingUrl?: string | null;
  path?: string | null;
  audioTracks: number;
  clientClass?: string;
  env?: string;
  /** codec of the audio track that will play (Jellyfin's MediaStream.Codec) */
  audioCodec?: string;
  /** how many channels that track has */
  audioChannels?: number;
}

/** Jellyfin 10.11's converted audio lands 0.3-1 s late for the first seconds after a seek (measured by tests/av-sync on
 *  AC3, DTS and TrueHD sources: +351 / +821 / +981 ms) while the BFF's own audio track is exact there. A single-language
 *  play whose audio Jellyfin converts therefore takes the BFF's track, made with the same channel count Jellyfin would
 *  have sent (stereo, or up to 5.1); a stream copy (exact on seek) stays on Jellyfin's. */
const sameCodec = (a: string) => ({ dca: 'dts', mlp: 'truehd' } as Record<string, string>)[a] ?? a;
export function jellyfinConvertsAudio(url: string | null | undefined, sourceCodec: string | undefined, sourceChannels?: number): boolean {
  if (!sourceCodec) return false;
  const q = new URLSearchParams((url ?? '').split('?')[1] ?? '');
  const out = (q.get('AudioCodec') ?? '').toLowerCase().split(',').filter(Boolean).map(sameCodec);
  if (!out.length) return false;
  // a codec the device takes, with more channels than it has speakers for (AAC 5.1 on a stereo output), is converted all the same
  return !out.includes(sameCodec(sourceCodec.toLowerCase())) || (sourceChannels ?? 0) > (transcodeChannels(url) ?? Infinity);
}

/** the audio channels Jellyfin's transcode will put out, from its URL (undefined when it does not say) */
export function transcodeChannels(url: string | null | undefined): number | undefined {
  const q = new URLSearchParams((url ?? '').split('?')[1] ?? '');
  const n = Number(q.get('AudioChannels') ?? q.get('TranscodingMaxAudioChannels') ?? q.get('MaxAudioChannels'));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** null when the pre-checks pass (the file must still be readable / the master URL parse), else why the sidecar path is off */
export function multiAudioGate(i: MultiAudioGateInput): string | null {
  if (i.isLive) return 'live';
  if (i.protocol !== 'hls') return 'direct';
  if (i.preview) return 'preview';
  if (!i.transcodingUrl) return 'no-transcoding-url';
  if (!/[?&]SegmentContainer=mp4(&|$)/i.test(i.transcodingUrl)) return 'not-fmp4';
  if (!i.path) return 'no-path';
  // one language: Jellyfin's own audio, unless Jellyfin converts it (see jellyfinConvertsAudio)
  if (i.audioTracks < 2 && !jellyfinConvertsAudio(i.transcodingUrl, i.audioCodec, i.audioChannels)) return 'single-audio';
  if (i.env === 'off') return 'env-off';
  if (i.clientClass === 'tizen') return 'tizen';
  return null;
}

export interface PrestartOptions {
  fetchImpl: typeof fetch;
  /** Jellyfin's base URL */
  baseUrl: string;
  authHeader: (token: string) => string;
  timeoutMs?: number;
  max?: number;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}

export type PrestartOutcome = 'started' | 'duplicate' | 'client-first' | 'failed' | 'off';

const SEGMENT_PATH = /\.(mp4|m4s|ts|aac)(\?|$)|\/hls1\//i;
/** a request the client makes for media (not a playlist) — from then on it has started the transcode itself */
export const isSegmentRequest = (path: string): boolean => SEGMENT_PATH.test(path) && !/\.m3u8(\?|$)/i.test(path);

/** the media segment of an HLS media playlist that holds `atSec` (sum of #EXTINF), else the last one; segment 0 for 0 (pure) */
export function segmentAt(playlist: string, atSec = 0): { uri: string; index: number } | undefined {
  let t = 0;
  let dur = 0;
  let index = 0;
  let last: { uri: string; index: number } | undefined;
  for (const raw of playlist.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) continue;
    const inf = /^#EXTINF:([\d.]+)/i.exec(l);
    if (inf) { dur = Number(inf[1]) || 0; continue; }
    if (l.startsWith('#')) continue;
    last = { uri: l, index };
    if (atSec <= 0 || t + dur > atSec) return last;
    t += dur;
    index++;
  }
  return last;
}

/** the fMP4 init segment of Jellyfin's dynamic HLS (hls1/<name>/-1.mp4) */
export const isInitRequest = (path: string): boolean => /\/-1\.mp4(\?|$)/i.test(path);

type Entry = { clientAt?: number; outcome?: PrestartOutcome; resume?: boolean; issued?: Promise<void>; markIssued?: () => void; onInit?: (initUrl: string) => void };

export class TranscodePrestarter {
  private seen = new Map<string, Entry>();
  /** counters for diagnostics */
  stats = { started: 0, duplicate: 0, clientFirst: 0, failed: 0 };

  constructor(private o: PrestartOptions) {}

  /** the client asked for this play session's media: a prestart still running stands down, a later one is not started */
  noteClient(playSessionId: string, path: string): void {
    if (!isSegmentRequest(path)) return;
    const e = this.seen.get(playSessionId);
    // a resume's prestart asks for the resume segment, not the init one: the player's init request must not stop it (holdInit waits for it)
    if (e?.resume && isInitRequest(path)) return;
    if (e) e.clientAt ??= Date.now();
    else this.remember(playSessionId, { clientAt: Date.now() });
  }

  /**
   * The player's init-segment request of a resume. Sent to Jellyfin before the prestart's request for the resume segment, it starts
   * ffmpeg at 0:00 (9 Dec live: 11-14 s for the init, then a restart with -ss for the player's segment, then a fault and a reload). Held
   * until that segment has been asked for (ffmpeg then starts at the resume point and writes the init file), at most `maxMs`.
   */
  async holdInit(playSessionId: string, path: string, maxMs = 4_000): Promise<void> {
    const e = this.seen.get(playSessionId);
    if (!e?.resume || !e.issued || !isInitRequest(path)) return;
    await Promise.race([e.issued, new Promise<void>((r) => { const t = setTimeout(r, maxMs); t.unref?.(); })]);
  }

  private remember(id: string, e: Entry): void {
    this.seen.set(id, e);
    const max = this.o.max ?? 300;
    while (this.seen.size > max) this.seen.delete(this.seen.keys().next().value as string);
  }

  /**
   * Start the init segment + segment 0 of this transcode in the background (a resume: only the segment that holds `startSec`, see run). Returns at once (the work is not awaited by the Play);
   * the promise it hands back settles when the prestart is done and is for tests only. At most one per PlaySessionId.
   */
  /**
   * `onInit`: the init segment's Jellyfin URL, handed over once asking for it can no longer start ffmpeg at 0:00 (the resume segment has
   * been asked for). The BFF's audio sidecar reads the picture's timing from it, so its sound is not held until the player gets round to
   * the picture (Fire TV asks for the sound first: 10 Dec, 4 s waits on the first two sound pieces of a resume).
   */
  start(playSessionId: string, transcodingUrl: string, token: string, startSec = 0, onInit?: (initUrl: string) => void): { outcome: PrestartOutcome; done: Promise<PrestartOutcome> } {
    const prior = this.seen.get(playSessionId);
    if (prior) {
      const outcome = prior.clientAt !== undefined ? 'client-first' : 'duplicate';
      this.stats[outcome === 'client-first' ? 'clientFirst' : 'duplicate']++;
      return { outcome, done: Promise.resolve(outcome) };
    }
    const entry: Entry = { resume: startSec > 0, onInit };
    entry.issued = new Promise<void>((r) => { entry.markIssued = r; });
    this.remember(playSessionId, entry);
    const done = this.run(entry, transcodingUrl, token, startSec).catch((): PrestartOutcome => 'failed').then((r) => {
      entry.outcome = r;
      entry.markIssued?.();
      if (r === 'started') this.stats.started++;
      else if (r === 'client-first') this.stats.clientFirst++;
      else this.stats.failed++;
      return r;
    });
    return { outcome: 'started', done };
  }

  private async get(url: string, token: string, signal: AbortSignal): Promise<Response> {
    const r = await this.o.fetchImpl(url, { headers: { Authorization: this.o.authHeader(token) }, signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r;
  }

  private async run(entry: Entry, transcodingUrl: string, token: string, startSec = 0): Promise<PrestartOutcome> {
    const signal = AbortSignal.timeout(this.o.timeoutMs ?? 12_000);
    const base = `${this.o.baseUrl.replace(/\/$/, '')}/${transcodingUrl.replace(/^\/+/, '')}`;
    const resolve = (rel: string, from: string) => new URL(rel, from).toString();
    const first = (text: string): string | undefined => text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.trim();
    // master → the first variant playlist
    const master = await (await this.get(base, token, signal)).text();
    const variant = first(master);
    if (!variant) return 'failed';
    if (entry.clientAt !== undefined) return 'client-first';
    const variantUrl = resolve(variant, base);
    const main = await (await this.get(variantUrl, token, signal)).text();
    const map = /#EXT-X-MAP:[^\r\n]*URI="([^"]+)"/i.exec(main)?.[1];
    const seg = segmentAt(main, startSec);
    if (!seg) return 'failed';
    // the client got to the media first: ffmpeg is running because of it
    if (entry.clientAt !== undefined) return 'client-first';
    const jobs: Promise<unknown>[] = [];
    // A resume asks for the segment that holds the resume point and nothing before it. Fetching the init segment or segment 0 started
    // ffmpeg at 0:00; the player's request for its segment then made Jellyfin kill it and start again with -ss (9 Dec, Spider-Man at
    // 1:34:02: 16 s at 0:00 first). Started at segment N, ffmpeg writes the init file too, so the player's init request is served from disk.
    if (map && seg.index === 0) jobs.push(this.get(resolve(map, variantUrl), token, signal).then((r) => r.arrayBuffer()));
    // the segment answers once ffmpeg has written it: headers are enough, the body is not needed
    jobs.push(this.get(resolve(seg.uri, variantUrl), token, signal).then((r) => r.body?.cancel().catch(() => undefined)));
    // Jellyfin starts ffmpeg as soon as it has the segment request; let a held init request through a moment later
    setTimeout(() => {
      entry.markIssued?.();
      if (map) entry.onInit?.(resolve(map, variantUrl));
    }, 300).unref?.();
    await Promise.all(jobs);
    return 'started';
  }
}
