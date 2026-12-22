// Live rewind store: a live channel can be rewound, scrubbed and started from the beginning far beyond what the channel's own server keeps.
// Free channels keep only a short window (measured 15 Dec 2026 on 172 sports channels: median 60 s, ESPN 50 s, SEC Network 12 s, Pluto 25 s,
// best 3 min). While a channel plays, the relay keeps the rendition being watched on the server's own disk and hands players a playlist
// that starts where the keeping began and ends at the channel's live edge.
//
// Rules that keep it seamless and lossless:
//  - the bytes are the channel's own (no re-encode): same picture, same sound;
//  - segments keep the channel's own media sequence numbers, so the first playlist of a play is the channel's own window (an instant start,
//    nothing to wait for) and AES-128 keys without an IV stay valid (their IV is the sequence number);
//  - a segment is listed as soon as its download has STARTED, and a player asking for it waits on that same download: no added delay at
//    the live edge, and the player and the store fetch each segment once between them;
//  - one keeping per channel and rendition: two screens on the same channel share it (the second costs no internet at all);
//  - time-based retention (LIVE_REWIND_HOURS, default 4) and a size cap for the whole store (LIVE_REWIND_GB, default 24); a channel nobody has asked for in
//    LIVE_REWIND_IDLE_MIN (default 5) minutes stops and its files are deleted. Nothing is kept for long (Edison: store as little as possible).
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RewindConfig {
  dir: string;
  hours: number;
  maxBytes: number;
  idleMs: number;
}

export function rewindConfigFromEnv(cacheDir: string, env: NodeJS.ProcessEnv = process.env): RewindConfig | null {
  if ((env.LIVE_REWIND ?? 'on') === 'off') return null;
  const hours = Number(env.LIVE_REWIND_HOURS ?? 4);
  const gb = Number(env.LIVE_REWIND_GB ?? 24);
  const idleMin = Number(env.LIVE_REWIND_IDLE_MIN ?? 5);
  return {
    dir: env.LIVE_REWIND_DIR ?? join(cacheDir, 'live-rewind'),
    hours: Number.isFinite(hours) && hours > 0 ? hours : 4,
    maxBytes: (Number.isFinite(gb) && gb > 0 ? gb : 24) * 1024 ** 3,
    idleMs: (Number.isFinite(idleMin) && idleMin > 0 ? idleMin : 5) * 60_000,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// media playlist parsing

export interface UpSeg {
  sn: number;
  dur: number;
  /** EXTINF title part (after the comma) */
  title: string;
  /** absolute upstream URL */
  uri: string;
  /** absolute discontinuity sequence of this segment */
  dseq: number;
  pdt?: string;
  /** the EXT-X-KEY in force: its attributes with an absolute URI (null = none / METHOD=NONE) */
  key: KeyAttrs | null;
  /** the EXT-X-MAP in force: absolute URI (+ BYTERANGE attribute text) */
  map: { uri: string; range?: string } | null;
  /** other per-segment tags (ad cues, DATERANGE, EVSIU-AD), kept verbatim */
  tags: string[];
  gap: boolean;
}

export interface KeyAttrs {
  method: string;
  uri?: string;
  /** IV attribute as written, if any */
  iv?: string;
  /** any other attributes (KEYFORMAT, KEYFORMATVERSIONS), verbatim */
  rest: string;
}

export interface UpPlaylist {
  version: number;
  targetDuration: number;
  segs: UpSeg[];
  endList: boolean;
  /** EXT-X-BYTERANGE segments are not kept (the store keeps whole files) */
  byteRange: boolean;
  independent: boolean;
}

const attr = (line: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|[,:])${name}=("([^"]*)"|[^,]*)`).exec(line);
  return m ? (m[2] ?? m[1]) : undefined;
};

function parseKey(line: string, base: string): KeyAttrs | null {
  const body = line.slice(line.indexOf(':') + 1);
  const method = attr(body, 'METHOD') ?? 'NONE';
  if (method === 'NONE') return null;
  const u = attr(body, 'URI');
  const rest = body
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .filter((p) => !/^(METHOD|URI|IV)=/.test(p))
    .join(',');
  return { method, uri: u ? new URL(u, base).toString() : undefined, iv: attr(body, 'IV'), rest };
}

/** parse a live media playlist (already free of an incomplete tail); `null` for a master or a broken text */
export function parseMediaPlaylist(text: string, base: string): UpPlaylist | null {
  if (!text.trimStart().startsWith('#EXTM3U') || text.includes('#EXT-X-STREAM-INF')) return null;
  const out: UpPlaylist = { version: 3, targetDuration: 0, segs: [], endList: false, byteRange: false, independent: false };
  let sn = 0;
  let dseq = 0;
  let dur = -1;
  let title = '';
  let disc = false;
  let pdt: string | undefined;
  let key: KeyAttrs | null = null;
  let map: UpSeg['map'] = null;
  let gap = false;
  let tags: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#')) {
      if (l.startsWith('#EXT-X-VERSION:')) out.version = Number(l.slice(15)) || 3;
      else if (l.startsWith('#EXT-X-TARGETDURATION:')) out.targetDuration = Number(l.slice(22)) || 0;
      else if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sn = Number(l.slice(22)) || 0;
      else if (l.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) dseq = Number(l.slice(30)) || 0;
      else if (l === '#EXT-X-DISCONTINUITY') disc = true;
      else if (l.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) pdt = l.slice(25);
      else if (l.startsWith('#EXT-X-KEY:')) key = parseKey(l, base);
      else if (l.startsWith('#EXT-X-MAP:')) {
        const u = attr(l.slice(11), 'URI');
        const r = attr(l.slice(11), 'BYTERANGE');
        map = u ? { uri: new URL(u, base).toString(), ...(r ? { range: r } : {}) } : null;
      } else if (l.startsWith('#EXTINF:')) {
        const body = l.slice(8);
        const c = body.indexOf(',');
        dur = parseFloat(c < 0 ? body : body.slice(0, c));
        title = c < 0 ? '' : body.slice(c + 1);
      } else if (l.startsWith('#EXT-X-BYTERANGE')) out.byteRange = true;
      else if (l === '#EXT-X-ENDLIST') out.endList = true;
      else if (l === '#EXT-X-GAP') gap = true;
      else if (l === '#EXT-X-INDEPENDENT-SEGMENTS') out.independent = true;
      else if (l === '#EXTM3U' || l.startsWith('#EXT-X-PLAYLIST-TYPE') || l.startsWith('#EXT-X-SERVER-CONTROL') || l.startsWith('#EXT-X-PART') || l.startsWith('#EXT-X-PRELOAD-HINT') || l.startsWith('#EXT-X-RENDITION-REPORT') || l.startsWith('#EXT-X-SKIP') || l.startsWith('#EXT-X-ALLOW-CACHE')) {
        /* playlist-level or low-latency tags: not carried over */
      } else tags.push(l);
      continue;
    }
    if (dur < 0) continue; // a URI without EXTINF: not a segment we can place
    if (disc) dseq++;
    out.segs.push({ sn, dur, title, uri: new URL(l, base).toString(), dseq, ...(pdt ? { pdt } : {}), key, map, tags, gap });
    sn++;
    dur = -1;
    title = '';
    disc = false;
    pdt = undefined;
    gap = false;
    tags = [];
  }
  if (!out.targetDuration) out.targetDuration = Math.ceil(Math.max(1, ...out.segs.map((s) => s.dur)));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// master playlist: the one rendition that is kept (and its audio)

export interface MasterPick {
  /** absolute URL of the kept video (or muxed) rendition */
  video: string;
  /** absolute URLs of the audio renditions of its group that have their own playlist, by NAME */
  audio: { name: string; uri: string }[];
  /** the master as handed to the player, with `link(role)` in place of each kept URI */
  text: string;
}

const HEVC = /hvc1|hev1|dvh1|dvhe/i;

/**
 * Pick the rendition to keep and cut the master down to it. The kept one is the best H.264 rendition (by bandwidth; the best of all when
 * the device plays HEVC live: the Fire TV app's 4K channels): the one every player
 * on the home network starts and stays on (live starts on the best rendition: liveHlsConfig, Fire TV setInitialBitrateEstimate). The cut
 * master carries only that rendition, so no player can switch to one whose history isn't kept. Text renditions with their own playlist
 * are dropped (no free channel measured has any); captions carried inside the video (CLOSED-CAPTIONS) stay. `null` = keep nothing.
 */
/** the saved-games quality setting as a picture height cap (Settings > Sports > Saved games quality); undefined = best available */
export type SaveQuality = 'best' | '1080' | '720' | '540' | '360';
export function saveCap(q: unknown): number | undefined {
  return q === '1080' || q === '720' || q === '540' || q === '360' ? Number(q) : undefined;
}

/** the Dolby sound a live viewer's device plays; unset = all of it */
export interface LiveSound { ac3: boolean; eac3: boolean }

/**
 * The master without the versions whose sound this device can't play, where another version has the same channel in sound it can (some
 * channels list every picture size three times: AAC, Dolby Digital, Dolby Digital Plus, and the Dolby ones claim the most bandwidth).
 * A version that lists AAC beside Dolby stays: the player picks between them. `role` keeps this viewer's kept copy apart from the
 * Dolby viewers' ('' when nothing was left out: everybody shares one copy).
 */
export function masterForSound(text: string, sound: LiveSound | undefined): { text: string; role: string } {
  const lines = text.split(/\r?\n/);
  const silent = (l: string): boolean => {
    const codecs = attr(l.slice(18), 'CODECS') ?? '';
    if (/mp4a|opus|flac/i.test(codecs)) return false;
    const ac3 = /\bac-3\b/i.test(codecs), eac3 = /\bec-3\b/i.test(codecs), ac4 = /\bac-4\b/i.test(codecs);
    return (ac3 || eac3 || ac4) && !(ac3 && sound?.ac3) && !(eac3 && sound?.eac3);
  };
  if (!sound) return { text, role: '' };
  const tags = lines.filter((l) => l.startsWith('#EXT-X-STREAM-INF:'));
  const heard = tags.filter((l) => !silent(l));
  // nothing to leave out, or nothing (with a picture every device shows) would be left: the player's own checks take over
  if (heard.length === tags.length || !heard.some((l) => !HEVC.test(l))) return { text, role: '' };
  const out: string[] = [];
  let skip = false;
  for (const l of lines) {
    if (l.startsWith('#EXT-X-STREAM-INF:')) skip = silent(l);
    if (!skip) out.push(l);
    else if (l.trim() && !l.startsWith('#')) skip = false;
  }
  return { text: out.join('\n'), role: sound.eac3 ? 'e' : sound.ac3 ? 'd' : 'p' };
}

/**
 * `maxHeight`: the video picked is the best one no taller than this (the smallest one when every rung is taller); the audio stays the
 * group of the uncapped best, so a saved copy and a full-quality watch share one set of audio tracks.
 */
export function pickMaster(text: string, base: string, link: (role: string) => string, allowHevc = false, maxHeight?: number): MasterPick | null {
  const lines = text.split(/\r?\n/);
  type V = { i: number; bw: number; codecs: string; uri: string; audio?: string; h: number };
  const vs: V[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (!l.startsWith('#EXT-X-STREAM-INF:')) continue;
    let j = i + 1;
    while (j < lines.length && (!lines[j]!.trim() || lines[j]!.trim().startsWith('#'))) j++;
    if (j >= lines.length) break;
    const body = l.slice(18);
    const res = /(\d+)x(\d+)/.exec(attr(body, 'RESOLUTION') ?? '');
    vs.push({ i, bw: Number(attr(body, 'BANDWIDTH') ?? 0), codecs: attr(body, 'CODECS') ?? '', uri: new URL(lines[j]!.trim(), base).toString(), audio: attr(body, 'AUDIO'), h: res ? Number(res[2]) : 0 });
  }
  const avc = allowHevc ? vs : vs.filter((v) => !HEVC.test(v.codecs));
  const byBw = [...avc].sort((a, b) => b.bw - a.bw);
  const top = byBw[0];
  if (!top) return null;
  // a rung with no RESOLUTION can't be judged against the cap: only the uncapped pick may use it
  const best = maxHeight ? (byBw.find((v) => v.h && v.h <= maxHeight + 8) ?? [...byBw].filter((v) => v.h).reverse()[0] ?? top) : top;
  const audio: MasterPick['audio'] = [];
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (l.startsWith('#EXT-X-STREAM-INF:') || l.startsWith('#EXT-X-I-FRAME-STREAM-INF')) {
      if (i === best.i) {
        out.push(l, link('v'));
      }
      continue;
    }
    if (l.startsWith('#EXT-X-MEDIA:')) {
      const body = l.slice(13);
      const type = attr(body, 'TYPE');
      const u = attr(body, 'URI');
      if (type === 'AUDIO') {
        if (attr(body, 'GROUP-ID') !== top.audio) continue;
        if (!u) { out.push(l); continue; }
        const name = attr(body, 'NAME') ?? `a${audio.length}`;
        const role = `a${audio.length}`;
        audio.push({ name, uri: new URL(u, base).toString() });
        out.push(l.replace(/URI="[^"]*"/, `URI="${link(role)}"`));
        continue;
      }
      if (type === 'CLOSED-CAPTIONS') out.push(l);
      continue; // SUBTITLES / VIDEO renditions with their own playlists are not kept
    }
    if (l && !l.startsWith('#')) continue; // a variant URI (the kept one was pushed with its tag)
    if (l) out.push(l);
  }
  return { video: best.uri, audio, text: out.join('\n') + '\n' };
}

/**
 * The kept copy's role for a viewer: full quality keeps the shared roles ('v', 'a0'...); a Streaming quality step (Settings, PR 322) gets its
 * own copy per step ('v480', 'q480a0'...), so a 480p viewer and a full-quality viewer of one channel never share a kept rendition (15 Dec
 * 2026: a 480p play opened seconds after an Auto viewer was served the Auto viewer's 1080p copy, and the other way round).
 */
export function rewindRole(role: string, maxHeight?: number, sound = ''): string {
  if (sound) return `${sound}-${rewindRole(role, maxHeight)}`;
  if (!maxHeight) return role;
  return role === 'v' ? `v${maxHeight}` : `q${maxHeight}${role}`;
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// one kept rendition

interface Kept extends Omit<UpSeg, 'uri' | 'key' | 'map'> {
  /** upstream URL (download source) */
  uri: string;
  ext: string;
  key: (KeyAttrs & { k: number }) | null;
  map: { m: number; range?: string } | null;
  /** when it was listed (wall ms) */
  at: number;
  bytes: number;
  /** resolves true once the file is on disk, false when it could not be fetched */
  ready: Promise<boolean>;
  ok: boolean | null;
  /** the bytes of a recent piece, kept in memory so a player near live never waits on the disk */
  buf?: Buffer;
  /** a clock for a piece the channel gives none: when this server saw it (players map the guide's start times with it) */
  estPdt?: string;
}

/** what a held track (a starred game) writes next to its pieces, so a restart or deploy picks the game up again (index.json) */
export interface SavedTrack {
  key: string;
  src: string;
  version: number;
  targetDuration: number;
  independent: boolean;
  holdFrom: number;
  holdUntil: number;
  dseqShift: number;
  keys: { uri: string; file: string }[];
  maps: { uri: string; file: string }[];
  segs: (Omit<Kept, 'ready' | 'buf'>)[];
}

/** a forward jump in numbering (the server fell behind the channel's window: a network blip, a restart) is bridged with gap pieces up to
 *  this long, so the copy from kickoff survives; a longer hole, or numbering that went back, starts again */
const MAX_BRIDGE_S = 3 * 3600;
/** a held piece is never kept longer than this, whatever the guide says */
const MAX_HOLD_MS = 8 * 3_600_000;

export interface RewindDeps {
  fetchText: (url: string) => Promise<{ text: string; url: string } | null>;
  fetchBytes: (url: string) => Promise<Buffer | null>;
  now?: () => number;
  log?: (msg: string) => void;
}

export const trackId = (key: string): string => createHash('sha256').update(key).digest('base64url').slice(0, 16);

const extOf = (u: string): string => /\.(ts|m4s|mp4|aac|ac3|ec3|mp3|cmfv|cmfa|m4a|m4v)(?:[?#]|$)/i.exec(u)?.[1]?.toLowerCase() ?? 'ts';
export const segmentType = (ext: string): string => (ext === 'ts' ? 'video/mp2t' : ext === 'aac' ? 'audio/aac' : ext === 'ac3' || ext === 'ec3' ? 'audio/ac3' : ext === 'mp3' ? 'audio/mpeg' : ext.startsWith('m4a') || ext === 'cmfa' ? 'audio/mp4' : 'video/mp4');

function emitPlaylist(items: { s: Kept; link: (name: string) => string; dseq: number }[], version: number, targetDuration: number, independent: boolean, firstSn?: number): string {
  const first = items[0];
  const td = Math.max(targetDuration, Math.ceil(Math.max(0, ...items.map((x) => x.s.dur))));
  const out = ['#EXTM3U', `#EXT-X-VERSION:${version}`, `#EXT-X-TARGETDURATION:${td}`, `#EXT-X-MEDIA-SEQUENCE:${firstSn ?? first?.s.sn ?? 0}`];
  if (first && first.dseq) out.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${first.dseq}`);
  if (independent) out.push('#EXT-X-INDEPENDENT-SEGMENTS');
  let dseq = first?.dseq ?? 0;
  let keyLine = '';
  let mapLine = '';
  for (const { s, link, dseq: d } of items) {
    if (d !== dseq) out.push('#EXT-X-DISCONTINUITY');
    dseq = d;
    const kl = s.key ? `#EXT-X-KEY:METHOD=${s.key.method}${s.key.k >= 0 ? `,URI="${link(`k${s.key.k}.key`)}"` : ''}${s.key.iv ? `,IV=${s.key.iv}` : ''}${s.key.rest ? `,${s.key.rest}` : ''}` : keyLine ? '#EXT-X-KEY:METHOD=NONE' : '';
    if (kl !== keyLine) { out.push(kl); keyLine = kl === '#EXT-X-KEY:METHOD=NONE' ? '' : kl; }
    const ml = s.map ? `#EXT-X-MAP:URI="${link(`m${s.map.m}.mp4`)}"${s.map.range ? `,BYTERANGE="${s.map.range}"` : ''}` : '';
    if (ml && ml !== mapLine) { out.push(ml); mapLine = ml; }
    if (s.pdt ?? s.estPdt) out.push(`#EXT-X-PROGRAM-DATE-TIME:${s.pdt ?? s.estPdt}`);
    out.push(...s.tags);
    if (s.ok === false) out.push('#EXT-X-GAP');
    out.push(`#EXTINF:${Number(s.dur.toFixed(6))},${s.title}`, link(`${s.sn}.${s.ext}`));
  }
  return out.join('\n') + '\n';
}

/** where a saved copy joins a full-quality watch: the first watched piece (number, clock) and the discontinuity step added from there */
export interface StitchPlan { saved: RewindTrack; sn: number; pdt?: number; k: number }

/**
 * The join of a saved copy (Settings > Sports > Saved games quality) and a full-quality watch of the same channel, or null when they can't
 * be joined (numbered apart, clocks disagree, nothing saved from before the watch). Fixed once made (kept on the watched track), so the
 * numbering players see never goes back.
 */
export function stitchPlan(saved: RewindTrack, live: RewindTrack): StitchPlan | null {
  const had = live.stitchK?.saved === saved ? live.stitchK : undefined;
  const L = live.kept;
  const S = saved.kept;
  if (had) return had;
  if (!L.length || !S.length || Math.abs(saved.newestSn - live.newestSn) > 3) return null;
  const head = L[0]!;
  // same numbering, same moment: where both copies list the same piece with a clock, the clocks must agree
  const twin = S.find((x) => x.sn === head.sn) ?? S.find((x) => L.some((y) => y.sn === x.sn));
  if (twin) {
    const other = L.find((y) => y.sn === twin.sn)!;
    if (twin.pdt && other.pdt && Math.abs(Date.parse(twin.pdt) - Date.parse(other.pdt)) > 1500) return null;
  }
  const before = S.filter((x) => x.sn < head.sn);
  if (!before.length) return null;
  const last = before[before.length - 1]!;
  const pdt = head.pdt ? Date.parse(head.pdt) : NaN;
  live.stitchK = { saved, sn: head.sn, ...(Number.isFinite(pdt) ? { pdt } : {}), k: last.dseq + 1 - head.dseq };
  return live.stitchK;
}

/**
 * One playlist for a watch of a starred game kept in a lower saved quality: the saved copy's pieces from before the watch began, then the
 * full-quality pieces of the watch itself, joined by a discontinuity (the picture size changes there). Live stays full quality; scrubbing
 * back or Start from beginning plays the saved copy. Without a plan (see stitchPlan) only the watched copy is listed. A channel with
 * separate audio needs the same discontinuity in its audio playlists: joinedPlaylist.
 */
export function stitchedPlaylist(saved: RewindTrack, savedLink: (name: string) => string, live: RewindTrack, liveLink: (name: string) => string): string {
  const plan = stitchPlan(saved, live);
  if (!plan) return live.playlist(liveLink);
  const before = saved.kept.filter((x) => x.sn < plan.sn);
  const items = [...before.map((s) => ({ s, link: savedLink, dseq: s.dseq })), ...live.kept.map((s) => ({ s, link: liveLink, dseq: s.dseq + plan.k }))];
  const m = live.meta;
  const sm = saved.meta;
  return emitPlaylist(items, Math.max(m.version, sm.version), Math.max(m.targetDuration, sm.targetDuration), m.independent && sm.independent);
}

/**
 * An audio playlist of a stitched watch: players line audio up with video by discontinuity count, so the audio gets the same step at the
 * same moment (by clock where the pieces carry one: audio pieces are often numbered one apart from video, else by number).
 */
export function joinedPlaylist(t: RewindTrack, link: (name: string) => string, plan: StitchPlan | null): string {
  if (!plan) return t.playlist(link);
  const after = (s: Kept) => (plan.pdt !== undefined && s.pdt ? Date.parse(s.pdt) >= plan.pdt - 500 : s.sn >= plan.sn);
  const m = t.meta;
  return emitPlaylist(t.kept.map((s) => ({ s, link, dseq: s.dseq + (after(s) ? plan.k : 0) })), m.version, m.targetDuration, m.independent);
}

/** players start about five pieces behind live (liveSyncDurationCount 5) */
const START_PIECES = 6;

export class RewindTrack {
  readonly id: string;
  private segs: Kept[] = [];
  private keys: { uri: string; file: string; ready: Promise<boolean> }[] = [];
  private maps: { uri: string; file: string; ready: Promise<boolean> }[] = [];
  private lastSn = -1;
  private targetDuration = 0;
  private version = 3;
  private independent = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private polling = false;
  private fails = 0;
  private stopped = false;
  private bytes = 0;
  private dl = new Set<Promise<boolean>>();
  /** bumped when everything kept is dropped: a download of the old numbering that finishes later is thrown away */
  private gen = 0;
  lastAccess: number;
  /** a reason this track can't be kept (BYTERANGE, VOD, gone upstream): the relay falls back to the channel's own playlist */
  unusable?: string;
  private firstPoll: Promise<void>;

  constructor(
    readonly key: string,
    readonly src: string,
    private readonly dir: string,
    private readonly cfg: RewindConfig,
    private readonly deps: RewindDeps,
    seed?: { text: string; url: string },
    /** is the store over its size cap with this track among those that should give way? (the cap is for the whole store) */
    private readonly overCap: (t: RewindTrack) => boolean = () => this.bytes > this.cfg.maxBytes,
    restored?: SavedTrack,
  ) {
    this.id = trackId(key);
    this.lastAccess = this.now();
    if (restored) this.restore(restored);
    this.firstPoll = this.poll(seed);
  }

  /** a starred game: pieces listed from `from` on are kept until `until` whatever the hours limit (LIVE_REWIND_HOURS) */
  private holdFrom?: number;
  private holdUntil = 0;
  hold(from: number, until: number): void {
    const same = this.holdFrom === from;
    this.holdFrom = from;
    this.holdUntil = same ? Math.max(until, this.holdUntil) : until;
    this.saveSoon();
  }
  get held(): boolean { return this.holdFrom !== undefined && this.now() < this.holdUntil; }
  private isHeld(s: Kept, now: number): boolean {
    return this.holdFrom !== undefined && now < this.holdUntil && s.at >= this.holdFrom && now - s.at < MAX_HOLD_MS;
  }

  private restore(r: SavedTrack): void {
    this.version = r.version;
    this.targetDuration = r.targetDuration;
    this.independent = r.independent;
    this.holdFrom = r.holdFrom;
    this.holdUntil = r.holdUntil;
    this.keys = r.keys.map((k) => ({ ...k, ready: Promise.resolve(true) }));
    this.maps = r.maps.map((m) => ({ ...m, ready: Promise.resolve(true) }));
    this.segs = r.segs.map((x) => ({ ...x, ok: x.ok === true ? true : false, ready: Promise.resolve(x.ok === true) }));
    this.bytes = this.segs.reduce((a, x) => a + x.bytes, 0);
    this.lastSn = this.segs.length ? this.segs[this.segs.length - 1]!.sn : -1;
    this.dseqShift = r.dseqShift ?? 0;
  }

  /** write index.json (held tracks only, at most every 10 s): what a restart needs to list the kept pieces again */
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saveSoon(): void {
    if (this.saveTimer || this.stopped || !this.held) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; void this.saveNow(); }, 10_000);
    this.saveTimer.unref?.();
  }
  /** @internal */ async saveNow(): Promise<void> {
    if (this.stopped || !this.held) return;
    const data: SavedTrack = {
      key: this.key, src: this.src, version: this.version, targetDuration: this.targetDuration, independent: this.independent,
      holdFrom: this.holdFrom!, holdUntil: this.holdUntil, dseqShift: this.dseqShift,
      keys: this.keys.map(({ uri, file }) => ({ uri, file })), maps: this.maps.map(({ uri, file }) => ({ uri, file })),
      // a piece still downloading is written as missing (a restart lists it as a gap)
      segs: this.segs.map(({ ready: _r, buf: _b, ...x }) => ({ ...x, ok: x.ok === true })),
    };
    try {
      await mkdir(this.dir, { recursive: true });
      const tmp = join(this.dir, 'index.json.tmp');
      await writeFile(tmp, JSON.stringify(data));
      if (!this.stopped) await rename(tmp, join(this.dir, 'index.json'));
    } catch { /* the next save tries again */ }
  }

  private now(): number { return (this.deps.now ?? Date.now)(); }

  /** the first playlist has been read (and every segment in it is being fetched) */
  ready(): Promise<void> { return this.firstPoll; }

  touch(): void { this.lastAccess = this.now(); }

  get size(): number { return this.bytes; }
  get count(): number { return this.segs.length; }
  /** seconds kept, oldest to newest listed */
  get span(): number { return this.segs.reduce((a, s) => a + s.dur, 0); }

  private schedule(ms: number): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), ms);
    this.timer.unref?.();
  }

  private async poll(seed?: { text: string; url: string }): Promise<void> {
    if (this.stopped || this.polling) return;
    this.polling = true;
    try {
      const got = seed ?? (await this.deps.fetchText(this.src).catch(() => null));
      const pl = got ? parseMediaPlaylist(got.text, got.url) : null;
      if (!pl) {
        this.fails++;
        if (this.fails >= 6 && !this.segs.length) this.unusable = 'no playlist';
        return;
      }
      this.fails = 0;
      if (pl.byteRange) { this.unusable = 'byterange'; return; }
      if (pl.endList && !this.segs.length) { this.unusable = 'not live'; return; }
      this.targetDuration = Math.max(this.targetDuration, pl.targetDuration);
      this.version = Math.max(this.version, pl.version);
      this.independent ||= pl.independent;
      this.take(pl);
    } finally {
      this.polling = false;
      // twice per target duration: a new segment is listed (and its download started) within half a segment of the channel listing it
      this.schedule(Math.max(1000, ((this.targetDuration || 6) * 1000) / 2));
    }
  }

  private take(pl: UpPlaylist): void {
    if (!pl.segs.length) return;
    // the channel restarted its numbering, went back, or we fell behind its window: what is kept no longer joins up. Start again from its
    // window (a player keeps playing: the next playlist simply starts later) rather than list a hole the player would stall in.
    const now = this.now();
    const added: Kept[] = [];
    if (this.lastSn >= 0) {
      const newest = pl.segs[pl.segs.length - 1]!.sn;
      const next = pl.segs.find((s) => s.sn > this.lastSn);
      const missing = next ? next.sn - this.lastSn - 1 : 0;
      const avg = this.segs.length ? this.span / this.segs.length : this.targetDuration || 6;
      if (newest < this.lastSn - 3 || (missing > 0 && (missing * avg > MAX_BRIDGE_S || !this.segs.length))) {
        this.deps.log?.(`rewind ${this.key}: sequence ${this.lastSn} -> ${next?.sn ?? newest}, starting again`);
        this.dropAll();
      } else if (missing > 0 && next) {
        // fell behind the channel's window (a blip, a restart): the missing pieces are gone upstream. List them as gaps (players skip a
        // gap cleanly) and restart the timeline after them, so everything kept since kickoff stays playable.
        this.deps.log?.(`rewind ${this.key}: ${missing} pieces missed (${this.lastSn + 1}..${next.sn - 1}), bridged with a gap`);
        const last = this.segs[this.segs.length - 1]!;
        const bridgeDseq = last.dseq + 1;
        for (let sn = this.lastSn + 1; sn < next.sn; sn++) {
          const g: Kept = { sn, dur: avg, title: '', uri: '', dseq: bridgeDseq, key: null, map: last.map, tags: [], gap: true, ext: last.ext, at: now, bytes: 0, ok: false, ready: Promise.resolve(false) };
          this.segs.push(g);
        }
        this.lastSn = next.sn - 1;
        this.dseqShift = bridgeDseq + 1 - next.dseq;
      }
    }
    const fresh = pl.segs.filter((s) => s.sn > this.lastSn);
    for (const s of fresh) {
      const ext = extOf(s.uri);
      const key = s.key ? { ...s.key, k: this.keyIndex(s.key.uri) } : null;
      const map = s.map ? { m: this.mapIndex(s.map.uri), ...(s.map.range ? { range: s.map.range } : {}) } : null;
      const seg: Kept = { ...s, dseq: s.dseq + this.dseqShift, ext, key, map, at: now, bytes: 0, ok: s.gap ? false : null, ready: Promise.resolve(false) };
      this.segs.push(seg);
      added.push(seg);
      this.lastSn = s.sn;
    }
    // a first fill (the channel's whole window at once): the pieces a player starts on (the newest few) go first, as the plain relay's
    // start prefetch does, then the older backlog oldest first. Later polls add one or two pieces, in order.
    this.clockUnclocked(added, now);
    const order = added.length > START_PIECES ? [...added.slice(-START_PIECES), ...added.slice(0, -START_PIECES)] : added;
    for (const seg of order) if (!seg.gap) seg.ready = this.download(seg);
    this.trim();
    if (added.length) this.saveSoon();
  }
  /**
   * Pieces without the channel's own clock get one (Start from beginning finds the programme's start by clock, 15 Dec): carried on from
   * the piece before when it joins on, else counted back from now (a piece is listed when it has just finished).
   */
  private clockUnclocked(added: Kept[], now: number): void {
    const todo = added.filter((x) => !x.pdt && !x.gap);
    if (!todo.length) return;
    const first = this.segs.indexOf(added[0]!);
    const prev = first > 0 ? this.segs[first - 1]! : undefined;
    const prevClock = prev && !prev.gap ? (prev.pdt ?? prev.estPdt) : undefined;
    if (prevClock) {
      let t = Date.parse(prevClock) + prev!.dur * 1000;
      for (const x of added) { if (!x.pdt) x.estPdt = new Date(t).toISOString(); t += x.dur * 1000; }
      return;
    }
    let t = now;
    for (let i = added.length - 1; i >= 0; i--) { const x = added[i]!; t -= x.dur * 1000; if (!x.pdt) x.estPdt = new Date(t).toISOString(); }
  }
  /** discontinuity numbers added after a bridged gap (the channel's own count is kept, shifted past the gap's own step) */
  private dseqShift = 0;

  private keyIndex(uri?: string): number {
    if (!uri) return -1;
    let i = this.keys.findIndex((k) => k.uri === uri);
    if (i < 0) {
      i = this.keys.length;
      const file = join(this.dir, `k${i}.key`);
      this.keys.push({ uri, file, ready: this.fetchTo(uri, file) });
    }
    return i;
  }

  private mapIndex(uri: string): number {
    let i = this.maps.findIndex((m) => m.uri === uri);
    if (i < 0) {
      i = this.maps.length;
      const file = join(this.dir, `m${i}.mp4`);
      this.maps.push({ uri, file, ready: this.fetchTo(uri, file) });
    }
    return i;
  }

  private async fetchTo(uri: string, file: string): Promise<boolean> {
    for (let attempt = 0; attempt < 3 && !this.stopped; attempt++) {
      const buf = await this.deps.fetchBytes(uri).catch(() => null);
      if (buf && buf.length) {
        await mkdir(this.dir, { recursive: true });
        await writeFile(file, buf);
        return true;
      }
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
    }
    return false;
  }

  /** at most three downloads at once per track: the first window (the backlog) arrives fast, and later polls add one or two at a time.
   * A piece a player asks for never waits behind the backlog: it starts at once (see file()). */
  private slots = 3;
  private waiting: { sn: number; go: () => void }[] = [];
  private async slot<T>(sn: number, f: () => Promise<T>): Promise<T> {
    if (this.slots <= 0) await new Promise<void>((go) => this.waiting.push({ sn, go }));
    this.slots--;
    try { return await f(); } finally { this.slots++; this.waiting.shift()?.go(); }
  }
  /** a player wants this piece now: start it even if all three slots are busy (it finishes one fetch early, never more) */
  private jump(sn: number): void {
    const i = this.waiting.findIndex((w) => w.sn === sn);
    if (i < 0) return;
    const [w] = this.waiting.splice(i, 1);
    this.slots++;
    w!.go();
  }

  /** pieces kept in memory: the newest few, the ones players near live ask for */
  private static readonly HOT = 8;

  private download(seg: Kept): Promise<boolean> {
    const gen = this.gen;
    const file = this.fileOf(seg);
    const p = this.slot(seg.sn, async () => {
      for (let attempt = 0; attempt < 3 && !this.stopped && gen === this.gen; attempt++) {
        const buf = await this.deps.fetchBytes(seg.uri).catch(() => null);
        if (buf && buf.length) {
          if (this.stopped || gen !== this.gen) return false;
          seg.buf = buf;
          seg.bytes = buf.length;
          this.bytes += buf.length;
          seg.ok = true;
          await mkdir(this.dir, { recursive: true });
          await writeFile(file, buf);
          this.cool();
          return true;
        }
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
      seg.ok = false;
      if (!this.stopped && gen === this.gen) this.deps.log?.(`rewind ${this.key}: segment ${seg.sn} could not be fetched (listed as a gap)`);
      return false;
    });
    this.dl.add(p);
    void p.finally(() => this.dl.delete(p));
    return p;
  }
  /** drop the in-memory copy of everything but the newest HOT pieces (the disk copy stays) */
  private cool(): void {
    for (let i = 0; i < this.segs.length - RewindTrack.HOT; i++) if (this.segs[i]!.buf) this.segs[i]!.buf = undefined;
  }

  private fileOf(seg: { sn: number; ext: string }): string { return join(this.dir, `${seg.sn}.${seg.ext}`); }

  private trim(): void {
    const keepMs = this.cfg.hours * 3_600_000;
    const now = this.now();
    while (this.segs.length > 3 && ((now - this.segs[0]!.at > keepMs && !this.isHeld(this.segs[0]!, now)) || this.overCap(this))) {
      const s = this.segs.shift()!;
      this.bytes -= s.bytes;
      void s.ready.then(() => rm(this.fileOf(s), { force: true })).catch(() => undefined);
    }
  }

  private dropAll(): void {
    for (const s of this.segs) void s.ready.then(() => rm(this.fileOf(s), { force: true })).catch(() => undefined);
    this.segs = [];
    this.bytes = 0;
    this.lastSn = -1;
    this.dseqShift = 0;
    this.gen++;
  }

  /** stop polling and delete every file */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.saveTimer);
    this.segs = [];
    this.gen++;
    await Promise.allSettled([...this.dl]);
    await rm(this.dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /**
   * The playlist a player gets: everything kept, in the channel's own numbering. `link(name)` makes the URL of a file of this track
   * (`<sn>.<ext>`, `k<i>.key`, `m<i>.mp4`). A segment whose download failed is listed as EXT-X-GAP (every player skips it cleanly).
   */
  playlist(link: (name: string) => string): string {
    return emitPlaylist(this.segs.map((s) => ({ s, link, dseq: s.dseq })), this.version, this.targetDuration, this.independent);
  }

  /** the newest sequence number listed, and the segments (for stitching a saved copy in front of a watched one) */
  get newestSn(): number { return this.lastSn; }
  /** @internal */ get kept(): readonly Kept[] { return this.segs; }
  /** @internal */ get meta() { return { version: this.version, targetDuration: this.targetDuration, independent: this.independent }; }
  /** @internal discontinuity offset of this track's pieces after a saved copy stitched in front (fixed once, so it never goes back) */
  stitchK?: StitchPlan;

  /** a file of this track for a player: waits on a download in flight; null = not kept (expired, never listed, or failed) */
  async file(name: string): Promise<{ buf: Buffer; type: string } | null> {
    this.touch();
    const seg = /^(\d+)\.([a-z0-9]+)$/.exec(name);
    if (seg) {
      const s = this.segs.find((x) => x.sn === Number(seg[1]));
      if (!s) return null;
      this.jump(s.sn);
      if (!(await s.ready)) return null;
      const buf = s.buf ?? (await readFile(this.fileOf(s)).catch(() => null));
      return buf ? { buf, type: segmentType(s.ext) } : null;
    }
    const km = /^([km])(\d+)\.(key|mp4)$/.exec(name);
    if (km) {
      const e = (km[1] === 'k' ? this.keys : this.maps)[Number(km[2])];
      if (!e || !(await e.ready)) return null;
      const buf = await readFile(e.file).catch(() => null);
      return buf ? { buf, type: km[1] === 'k' ? 'application/octet-stream' : 'video/mp4' } : null;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// the store: one track per (channel, role)

export class RewindStore {
  private tracks = new Map<string, RewindTrack>();
  private sweeper: ReturnType<typeof setInterval>;

  /** starred games kept before a restart or deploy, waiting for the game keeper to ask for them again (by track key) */
  private restored = new Map<string, SavedTrack>();
  /** the leftovers of a previous run have been sorted (restored or deleted) */
  readonly loaded: Promise<void>;

  constructor(private readonly cfg: RewindConfig, private readonly deps: RewindDeps) {
    this.loaded = this.load();
    this.sweeper = setInterval(() => this.sweep(), 30_000);
    this.sweeper.unref?.();
  }

  /** leftovers of a previous run: a starred game still on (index.json, hold not over) is kept for the keeper; everything else is deleted */
  private async load(): Promise<void> {
    const names = await readdir(this.cfg.dir).catch(() => [] as string[]);
    const now = this.now();
    for (const n of names) {
      const dir = join(this.cfg.dir, n);
      if ([...this.tracks.values()].some((t) => t.id === n)) continue; // already kept again by a play that started during the load
      const saved = await readFile(join(dir, 'index.json'), 'utf8').then((t) => JSON.parse(t) as SavedTrack).catch(() => null);
      if (saved && saved.key && trackId(saved.key) === n && saved.holdUntil > now && Array.isArray(saved.segs) && saved.segs.length) {
        if (!this.tracks.has(saved.key)) this.restored.set(saved.key, saved);
        this.deps.log?.(`rewind ${saved.key}: kept game found after a restart (${saved.segs.length} pieces)`);
      } else await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    // not asked for again within 10 min (unstarred, guide changed): deleted
    setTimeout(() => {
      for (const [k] of this.restored) void rm(join(this.cfg.dir, trackId(k)), { recursive: true, force: true }).catch(() => undefined);
      this.restored.clear();
    }, 10 * 60_000).unref?.();
  }

  private now(): number { return (this.deps.now ?? Date.now)(); }

  /**
   * The track keeping `src` for this channel and role, started if needed. A running track of the same channel and role is shared even
   * when this play resolved another URL for it (two screens, one keeping); an idle one pointing elsewhere is replaced.
   */
  track(channel: string, role: string, src: string, seed?: { text: string; url: string }): RewindTrack {
    const key = `${channel.toLowerCase()}|${role}`;
    let t = this.tracks.get(key);
    if (t && (t.unusable || (t.src !== src && this.now() - t.lastAccess > 20_000))) {
      void t.stop();
      this.tracks.delete(key);
      t = undefined;
    }
    if (!t) {
      const restored = this.restored.get(key);
      this.restored.delete(key);
      t = new RewindTrack(key, src, join(this.cfg.dir, trackId(key)), this.cfg, this.deps, seed, (x) => this.overCap(x), restored);
      this.tracks.set(key, t);
    }
    t.touch();
    return t;
  }

  /** the running track of this channel and role, if any (not started, not touched) */
  peek(channel: string, role: string): RewindTrack | undefined {
    return this.tracks.get(`${channel.toLowerCase()}|${role}`);
  }

  byId(id: string): RewindTrack | undefined {
    for (const t of this.tracks.values()) if (t.id === id) return t;
    return undefined;
  }

  private sweep(): void {
    const now = this.now();
    let total = 0;
    for (const [k, t] of this.tracks) {
      if (now - t.lastAccess > this.cfg.idleMs || t.unusable) {
        this.deps.log?.(`rewind ${k}: ${t.unusable ? `not kept (${t.unusable})` : 'nobody watching'}, deleted ${Math.round(t.span)} s / ${Math.round(t.size / 1e6)} MB`);
        void t.stop();
        this.tracks.delete(k);
      } else total += t.size;
    }
    this.totalBytes = total;
  }

  totalBytes = 0;
  private bytesNow(): number { let n = 0; for (const t of this.tracks.values()) n += t.size; return n; }
  /** over the size cap: a watched-only copy gives way first; a starred game sheds only when nothing else is left to shed */
  private overCap(t: RewindTrack): boolean {
    if (this.bytesNow() <= this.cfg.maxBytes) return false;
    if (!t.held) return true;
    for (const o of this.tracks.values()) if (o !== t && !o.held && o.count > 3) return false;
    return true;
  }

  stats(): { tracks: number; bytes: number; spans: Record<string, number> } {
    const spans: Record<string, number> = {};
    for (const [k, t] of this.tracks) spans[k] = Math.round(t.span);
    return { tracks: this.tracks.size, bytes: [...this.tracks.values()].reduce((a, t) => a + t.size, 0), spans };
  }

  async close(): Promise<void> {
    clearInterval(this.sweeper);
    await Promise.allSettled([...this.tracks.values()].map((t) => t.stop()));
    this.tracks.clear();
  }
}
