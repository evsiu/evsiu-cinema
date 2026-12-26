// Label check: a fetched film's real details against what its release name promised (Edison, 26 Dec 2026). Radarr reads every file it
// imports (movieFile.mediaInfo: picture size, length, sound channels), so this costs no read of our own.
//
// Only a clear mismatch counts, and only downwards: a film that is better than its label is fine, and what the label does not promise is
// never judged. So an old film in mono, a 4:3 picture, a small file or a short silent film passes as long as its label is honest.
// Release dates play no part. Rules, one per promise:
//   picture  "2160p" / "1080p" / "720p", and BOTH sides of the picture fit the class below it (a 4:3 or a very wide film keeps one side)
//   rate     a REMUX (untouched disc copy) at a rate no disc has, or a picture class at a rate that can't hold it
//   length   less than 45 % of the film's listed length: a part or a sample. Longer cuts, and shorter ones down to that, pass
//   sound    "5.1" / "7.1" promised, the file's only track is mono or stereo
//
// Not judged at all: a file nobody fetched (put there by hand), one whose own grab can't be named, one Radarr could not read, one older
// than a day (so switching this on never clears out a library), and one that already played well.
//
// Never a loop: at most 3 copies of a film are refused. Length and sound are refused once, and only while another copy is known: when a
// second copy says the same, the listing or the original film is like that.
import type { ArrEndpoint } from '../arr/arrstatus';
import { arrCall } from '../arr/arrhttp';
import type { LibFile } from './healer';

export interface FileFacts {
  width: number;
  height: number;
  /** sound channels of the first track, 5.1 as 5.1 */
  channels?: number;
  audioTracks?: number;
  minutes?: number;
  sizeBytes?: number;
}
export type MismatchKind = 'picture' | 'rate' | 'length' | 'sound';
export interface Mismatch {
  kind: MismatchKind;
  reason: string;
}

/** the class below, with a little room for odd encodes: at or under both sides = not the promised class */
const BELOW: Record<number, [number, number]> = { 2160: [1960, 1100], 1080: [1300, 740], 720: [900, 580] };
/** kbit/s for the whole file, far under what honest small encodes use */
const FLOOR: Record<number, number> = { 2160: 1000, 1080: 300, 720: 150 };
/** an untouched disc copy: the leanest discs are well above this */
const REMUX_FLOOR: Record<number, number> = { 2160: 10_000, 1080: 4000 };

/** the part of a release name after the film's name: tags are only read there ("1080p" is no film, but "Area 5.1" could be) */
function tagsOf(release: string, year?: number): string {
  const t = release.replace(/[._]/g, ' ');
  const i = year ? t.lastIndexOf(String(year)) : -1;
  if (i > 0) return t.slice(i + 4);
  const res = /\b(2160|1080|720|576|480)[pi]\b/i.exec(t);
  return res ? t.slice(res.index) : '';
}

export function labelMismatch(release: string, f: FileFacts, film: { year?: number; runtimeMin?: number } = {}): Mismatch | null {
  const tags = tagsOf(release, film.year);
  const said = new Set([...tags.matchAll(/\b(2160|1080|720|576|480)[pi]\b/gi)].map((m) => Number(m[1])));
  const res = said.size === 1 ? [...said][0]! : 0;
  const below = BELOW[res];
  if (below && f.width > 0 && f.height > 0 && f.width <= below[0] && f.height <= below[1]) return { kind: 'picture', reason: `label says ${res}p, the picture is ${f.width}x${f.height}` };

  if (f.minutes && f.minutes >= 1 && f.sizeBytes) {
    const kbps = Math.round((f.sizeBytes * 8) / 1000 / (f.minutes * 60));
    if (/\bremux\b/i.test(tags) && REMUX_FLOOR[res] && kbps < REMUX_FLOOR[res]) return { kind: 'rate', reason: `label says ${res}p REMUX, the file runs at ${kbps} kbit/s` };
    if (FLOOR[res] && kbps < FLOOR[res]) return { kind: 'rate', reason: `label says ${res}p, the file runs at ${kbps} kbit/s` };
  }

  // under 40 listed minutes a short film's credits alone can explain the gap
  if (f.minutes && film.runtimeMin && film.runtimeMin >= 40 && f.minutes < film.runtimeMin * 0.45) return { kind: 'length', reason: `${Math.round(f.minutes)} min long, the film is ${Math.round(film.runtimeMin)} min` };

  const surround = /(?<!\d|\d )[57][ .]1(?![\d])/.exec(tags);
  // "DTS-HD MA 5.1 + FLAC 1.0": the label itself names a small track, so a small first track is honest
  const small = /(?<!\d|\d )[12][ .]0(?![\d])|\b(mono|stereo)\b/i.test(tags);
  if (surround && !small && f.audioTracks === 1 && f.channels && f.channels <= 2.1) return { kind: 'sound', reason: `label says ${surround[0].replace(' ', '.')}, the sound is ${f.channels <= 1 ? 'mono' : 'stereo'}` };
  return null;
}

interface RadarrMedia { resolution?: string; audioChannels?: number; audioStreamCount?: number; runTime?: string }
interface RadarrFilm { id: number; tmdbId?: number; year?: number; runtime?: number; movieFile?: { id: number; size?: number; mediaInfo?: RadarrMedia } }
interface RadarrEvent { id: number; eventType?: string; movieId?: number; sourceTitle?: string; downloadId?: string; date?: string; data?: { fileId?: string | number } }

/** "1:58:03" / "58:03" → minutes */
export function minutesOf(run?: string): number | undefined {
  const p = (run ?? '').split(':').map(Number);
  if (p.length < 2 || p.length > 3 || p.some((x) => !Number.isFinite(x))) return undefined;
  const [h, m, s] = p.length === 3 ? p : [0, ...p];
  return h! * 60 + m! + s! / 60 || undefined;
}

export function factsOf(file: { size?: number; mediaInfo?: RadarrMedia } | undefined): FileFacts | null {
  const mi = file?.mediaInfo;
  const r = /^(\d+)\s*x\s*(\d+)$/i.exec(mi?.resolution ?? '');
  if (!mi || !r) return null;
  return { width: Number(r[1]), height: Number(r[2]), ...(mi.audioChannels ? { channels: mi.audioChannels } : {}), ...(mi.audioStreamCount ? { audioTracks: mi.audioStreamCount } : {}), ...(minutesOf(mi.runTime) ? { minutes: minutesOf(mi.runTime) } : {}), ...(file?.size ? { sizeBytes: file.size } : {}) };
}

/**
 * The release this very file came from, or undefined. The newest grab is not good enough on its own: a replacement may be on its way, and
 * then the wrong name would be compared (and blocklisted, because the healer marks the newest grab).
 */
export function releaseOf(events: RadarrEvent[], movieId: number, fileId: number): string | undefined {
  const mine = events.filter((e) => e.movieId === movieId).sort((a, b) => b.id - a.id);
  const grab = mine.find((e) => e.eventType === 'grabbed');
  const landed = mine.find((e) => e.eventType === 'downloadFolderImported' && Number(e.data?.fileId) === fileId);
  return grab?.sourceTitle && grab.downloadId && grab.downloadId === landed?.downloadId ? grab.sourceTitle : undefined;
}

export type LabelCheckMode = 'on' | 'dry' | 'off';
export const labelCheckMode = (env: NodeJS.ProcessEnv = process.env): LabelCheckMode => {
  const m = (env.LABEL_CHECK ?? 'on').toLowerCase();
  return m === 'off' || m === 'dry' ? m : 'on';
};
const FRESH_MS = 24 * 3600_000;
const MAX_REFUSED = 3;

export interface LabelCheckDeps {
  instances: { name: string; kind: 'radarr' | 'sonarr'; e: ArrEndpoint }[];
  fetchImpl?: typeof fetch;
  /** another copy of this film is known and not tried yet (release-prefilter.ts hasSpare) */
  hasSpare?: (app: string, movieId: number) => boolean;
  /** it already played well (proven.ts) */
  isProven?: (f: LibFile) => boolean;
  /** refused copies per film, kept over restarts */
  store?: { get(key: string): string | undefined; put(key: string, value: string): void };
  audit?: { add(e: { actor: string; actorName: string; action: string; target: string; ok: boolean; detail: Record<string, unknown> }): unknown };
  now?: () => number;
}

export class LabelCheck {
  private judged = new Map<string, string | null>();

  constructor(readonly mode: LabelCheckMode, private d: LabelCheckDeps) {}

  /** why this file must go, or null. Never throws: whatever can't be read is no evidence. */
  async refuse(f: LibFile): Promise<string | null> {
    const now = (this.d.now ?? Date.now)();
    if (this.mode === 'off' || f.kind !== 'radarr' || !f.importedAt || now - f.importedAt > FRESH_MS || this.d.isProven?.(f)) return null;
    const key = `${f.app}:${f.fileId}`;
    const known = this.judged.get(key);
    if (known !== undefined) return known;
    const e = this.d.instances.find((i) => i.name === f.app)?.e;
    if (!e) return null;
    try {
      const fetchImpl = this.d.fetchImpl ?? fetch;
      const film = await arrCall<RadarrFilm>(fetchImpl, e, 'GET', `/api/v3/movie/${f.parentId}`);
      const facts = film?.movieFile?.id === f.fileId ? factsOf(film.movieFile) : null;
      if (!facts) return null; // not read yet: look again next time
      const events = await arrCall<RadarrEvent[]>(fetchImpl, e, 'GET', '/api/v3/history/movie', { movieId: f.parentId });
      const release = releaseOf(Array.isArray(events) ? events : [], f.parentId, f.fileId);
      if (!release) return null;
      const m = labelMismatch(release, facts, { year: film.year, runtimeMin: film.runtime });
      const reason = m ? this.decide(f, m, release) : null;
      this.judged.set(key, reason);
      if (this.judged.size > 500) this.judged.delete(this.judged.keys().next().value as string);
      return reason;
    } catch {
      return null;
    }
  }

  private decide(f: LibFile, m: Mismatch, release: string): string | null {
    const key = `${f.app}:${f.tmdbId ?? f.parentId}`;
    let before: Record<string, MismatchKind> = {};
    try { before = JSON.parse(this.d.store?.get(key) ?? '{}') as typeof before; } catch { /* a damaged row counts as none */ }
    const others = Object.entries(before).filter(([id]) => id !== String(f.fileId)).map(([, kind]) => kind);
    const soft = m.kind === 'length' || m.kind === 'sound';
    const kept = others.length >= MAX_REFUSED ? 'three copies were refused already'
      : soft && others.includes(m.kind) ? 'another copy says the same'
      : soft && !this.d.hasSpare?.(f.app, f.parentId) ? 'no other copy is known'
      : undefined;
    const act = !kept && this.mode === 'on';
    if (act) this.d.store?.put(key, JSON.stringify({ ...before, [f.fileId]: m.kind }));
    this.d.audit?.add({ actor: 'label-check', actorName: 'Label check', action: act ? 'label.refused' : kept ? 'label.kept' : 'label.refused.dry', target: f.label, ok: !act, detail: { app: f.app, release: release.slice(0, 160), reason: m.reason, ...(kept ? { kept } : {}) } });
    return act ? `label: ${m.reason}` : null;
  }
}
