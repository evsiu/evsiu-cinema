// Spotnet as a copy source, read straight from Usenet (no indexer, no API key, no budget).
//
// Why (15 Dec 2026, Clayface): every NZBgeek copy of Clayface was taken down, yet a working 2160p DV HDR10+ re-post (KyoGo, 13 Dec, 40/40
// articles present) was listed on Spotnet. Spotnet is a listing network that lives inside Usenet itself: each listing ("spot") is an article in
// the group free.pt on the provider we already pay for. Its subject is "<title> | <poster>", and its HEAD carries an X-XML header with the
// title, the category and the message-ids of the release's NZB, which is posted zlib-compressed in alt.binaries.ftd. Measured on Newshosting:
// ~550 spots a day, XOVER of 20,000 spots in 6.5 s, one HEAD ~0.15 s. Category 01 (picture) has sub z00 film, z01 series, z02 book, z03 erotica
// (65 % of a 300-spot sample).
//
// What this does: keeps the last SPOTNET_BACKFILL (150,000, about 9 months) spot subjects in memory (title + message-id, ~100 bytes each),
// saved to a file so a restart reads only the new ones, refreshed every SPOTNET_REFRESH_SEC (300). A search matches the titles with the same
// rules the hedged search uses for indexer answers, reads the HEAD of the newest matches (cached) to keep films / episodes of real size only,
// and answers with Prowlarr-shaped hits whose download link is this BFF (/api/hooks/nzb-spot/<id>.nzb): the NZB is decoded on request.
// Triage then checks every copy on the provider like any other, so a spot whose files are gone is never grabbed.
// SPOTNET=off disables it. Needs NNTP_HOST (the provider) and, for the arrs to fetch the NZB, the local NZB link (ARR_WEBHOOK_TOKEN + NAS_IP).
import { inflateRawSync } from 'node:zlib';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { envNumber } from '../envparse';
import { validMessageId, type FetchResult } from './nntp';
import { looksLikePack, looksLikeTv, movieTitleMatches, seriesNameMatches, titleMatchesEpisode, type HedgeQuery, type Hit } from '../pipeline/hedged-search';

export interface SpotnetConfig {
  enabled: boolean;
  group: string;
  backfill: number;
  keep: number;
  refreshMs: number;
  /** XOVER chunks read at once (SPOTNET_CONNS) */
  parallel: number;
  /** read the listings from this server of the same provider (SPOTNET_NNTP_HOST), else NNTP_HOST */
  host?: string;
  /** HEADs read per search (newest matches first) */
  headMax: number;
  minMovieBytes: number;
  minEpisodeBytes: number;
  file?: string;
  /** the BFF as the arrs reach it + the hook token (local-nzb.ts): no link, no hits */
  baseUrl: string;
  token: string;
}

export function spotnetConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SpotnetConfig {
  const token = (env.ARR_WEBHOOK_TOKEN ?? '').trim();
  const nasIp = (env.NAS_IP ?? '').trim();
  const baseUrl = ((env.LOCAL_NZB_URL ?? '').trim() || (nasIp ? `http://${nasIp}:${(env.LOCAL_NZB_PORT ?? '8473').trim()}` : '')).replace(/\/+$/, '');
  const dir = env.STATE_DIR ?? env.CACHE_DIR ?? '/tmp/evsiu-cinema-cache';
  const off = /^(off|0|false|no)$/i.test((env.SPOTNET ?? 'on').trim());
  return {
    enabled: !off && !!(env.NNTP_HOST ?? '').trim() && !!token && !!baseUrl,
    group: (env.SPOTNET_GROUP ?? 'free.pt').trim(),
    backfill: Math.max(1000, Math.floor(envNumber(env.SPOTNET_BACKFILL, 150_000))),
    keep: Math.max(1000, Math.floor(envNumber(env.SPOTNET_KEEP, 200_000))),
    refreshMs: Math.max(60, envNumber(env.SPOTNET_REFRESH_SEC, 300)) * 1000,
    parallel: Math.max(1, Math.min(4, Math.floor(envNumber(env.SPOTNET_CONNS, 2)))),
    host: (env.SPOTNET_NNTP_HOST ?? '').trim() || undefined,
    headMax: Math.max(1, Math.floor(envNumber(env.SPOTNET_HEAD_MAX, 12))),
    minMovieBytes: envNumber(env.SPOTNET_MIN_MOVIE_MB, 700) * 1024 * 1024,
    minEpisodeBytes: envNumber(env.SPOTNET_MIN_EPISODE_MB, 80) * 1024 * 1024,
    file: env.SPOTNET_FILE ?? `${dir.replace(/\/+$/, '')}/spotnet-index.tsv`,
    baseUrl,
    token,
  };
}

// ---------------------------------------------------------------- pure helpers

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/** a spot's subject "<title> | <poster>" -> the title (RFC 2047 words decoded, entities unescaped) */
export function spotTitle(subject: string): string {
  let s = subject.replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_m, enc: string, t: string) => {
    try {
      return enc.toLowerCase() === 'b' ? Buffer.from(t, 'base64').toString('utf8') : Buffer.from(t.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
    } catch {
      return t;
    }
  });
  s = unescapeEntities(s);
  const bar = s.lastIndexOf(' | ');
  if (bar > 0) s = s.slice(0, bar);
  return s.replace(/[\t\r\n]+/g, ' ').trim().slice(0, 300);
}

const own = (x: string): string => Buffer.from(x, 'utf8').toString('utf8');

export interface SpotRow {
  num: number;
  /** epoch seconds */
  at: number;
  /** message-id without <> */
  id: string;
  title: string;
}

/** one XOVER line of the listing group (num, subject, from, date, message-id, ...) */
export function parseOverview(line: string): SpotRow | null {
  const f = line.split('\t');
  if (f.length < 5) return null;
  const num = Number(f[0]);
  const id = (f[4] ?? '').trim().replace(/^<|>$/g, '');
  if (!Number.isInteger(num) || !validMessageId(id)) return null;
  const title = spotTitle(f[1] ?? '');
  if (!title) return null;
  const t = Date.parse(f[3] ?? '');
  // own copies: a substring of the XOVER answer can keep the whole ~12 MB answer alive in V8 (a sliced string); 150,000 spots held
  // +177 MB that way in the first live run (15 Dec 2026)
  return { num, at: Number.isFinite(t) ? Math.floor(t / 1000) : 0, id: own(id), title: own(title) };
}

export interface SpotInfo {
  title: string;
  /** '01' picture, '02' sound, '03' game, '04' application */
  category: string;
  /** the 'z' subcategory of a picture spot: 0 film, 1 series, 2 book, 3 erotica */
  kindZ?: number;
  size?: number;
  segments: string[];
  poster?: string;
}

/** the spot's X-XML header (folded over several header lines) -> what it lists; null when there is no usable XML */
export function parseSpotHead(head: string): SpotInfo | null {
  const parts: string[] = [];
  let on = false;
  for (const l of head.split(/\r?\n/)) {
    if (/^x-xml:/i.test(l)) { parts.push(l.slice(6).trim()); on = true; }
    else if (on && /^[ \t]/.test(l)) parts.push(l.trim());
    else on = false;
  }
  const xml = parts.join('');
  if (!xml) return null;
  const nzb = /<NZB>([\s\S]*?)<\/NZB>/i.exec(xml)?.[1] ?? '';
  const segments = [...nzb.matchAll(/<Segment>([^<]+)<\/Segment>/gi)].map((m) => m[1].trim().replace(/^<|>$/g, '')).filter(validMessageId);
  const category = /<Category>\s*(\d+)/i.exec(xml)?.[1] ?? '';
  const z = /<Sub>\d\dz(\d+)<\/Sub>/i.exec(xml)?.[1];
  const size = Number(/<Size>\s*(\d+)\s*<\/Size>/i.exec(xml)?.[1]);
  const title = unescapeEntities(/<Title>([^<]*)<\/Title>/i.exec(xml)?.[1] ?? '').trim();
  const poster = unescapeEntities(/<Poster>([^<]*)<\/Poster>/i.exec(xml)?.[1] ?? '').trim();
  return { title, category, ...(z !== undefined ? { kindZ: Number(z) } : {}), ...(Number.isFinite(size) && size > 0 ? { size } : {}), segments, ...(poster ? { poster } : {}) };
}

/** Spotnet's escape of the compressed NZB: =C \n, =B \r, =A \0, =D = (one pass: a literal '=' is always written as =D) */
export function unspecial(b: Buffer): Buffer {
  const out = Buffer.allocUnsafe(b.length);
  let o = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 0x3d && i + 1 < b.length) {
      const n = b[i + 1];
      const r = n === 0x43 ? 0x0a : n === 0x42 ? 0x0d : n === 0x41 ? 0x00 : n === 0x44 ? 0x3d : -1;
      if (r >= 0) { out[o++] = r; i++; continue; }
    }
    out[o++] = c;
  }
  return out.subarray(0, o);
}

/** the NZB document from the bodies of the spot's NZB segments (line breaks are transport only) */
export function decodeSpotNzb(bodies: Buffer[]): string {
  const joined = Buffer.concat(bodies.map((b) => Buffer.from(b.toString('latin1').replace(/[\r\n]/g, ''), 'latin1')));
  return inflateRawSync(unspecial(joined), { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');
}

/** the download link's id for a spot (base64url of its message-id) and back */
export const spotKey = (id: string): string => Buffer.from(id, 'utf8').toString('base64url');
export function spotIdOfKey(key: string): string | null {
  if (!/^[A-Za-z0-9_-]{4,600}$/.test(key)) return null;
  const id = Buffer.from(key, 'base64url').toString('utf8');
  return validMessageId(id) && id.includes('@') ? id : null;
}

// sequel numbers are posted either way (Part Two / Part.2, Gladiator II / 2): never the word a title must contain
const SEQUEL_WORDS = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'ii', 'iii', 'iv', 'vi', 'vii', 'viii', 'ix', 'xi', 'xii', 'part']);
const lowerAscii = (s: string): string => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** the words a title must contain to be worth the precise check: the longest word of each name (cheap substring prefilter) */
export function prefilterWords(names: string[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    const words = lowerAscii(n).replace(/&/g, ' ').replace(/['’`]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && w !== 'the' && !SEQUEL_WORDS.has(w));
    if (!words.length) continue;
    out.add(words.reduce((a, b) => (b.length > a.length ? b : a)));
  }
  return [...out];
}

// ---------------------------------------------------------------- the index

/**
 * a listing no profile here ever takes, dropped before its HEAD is read (so it never takes one of the SPOTNET_HEAD_MAX slots from a real copy):
 * cinema copies (CAM / TS / TC / screener), disc images (BD25-BD100, COMPLETE BLURAY, DVD5/9, WEB2DVD, ISO / BDMV), AI-enhanced, upscaled or
 * frame-interpolated copies (Rife, 60 fps), 3D / MVC and bonus discs. Live sample 15 Dec 2026, 32 films: The Odyssey had 45 title matches, 19 of
 * them like this; Dune: Part Two's list held a "2160p Rife 60fps AI-Enhanced" copy. Never fetched anyway (Edison: no upscales, no disc images).
 */
export function spotJunk(title: string): boolean {
  const t = ` ${title.replace(/[._\-()[\]+]/g, ' ').replace(/\s+/g, ' ')} `;
  return /\b(HD)?CAM(RIP)?\b|\b(HD)?TS\b|\bTELESYNC\b|\bTC\b|\bTELECINE\b|\b(DVD)?SCR(EENER)?\b|\bHQCAM\b|\bBD ?(25|50|66|100)\b|\bCOMPLETE (UHD )?BLU ?RAY\b|\bDVD ?[59]\b|\bWEB2DVD\b|\bTS2DVD\b|\bISO\b|\bBDMV\b|\bVIDEO TS\b|upscal|\bAI ?(enhanced|upscaled?)\b|\bRIFE\b|\b(48|50|60|120) ?FPS\b|\b3D\b|\bMVC\b|\bSPECIAL FEATURES\b|\bBONUS DIS[CK]\b/i.test(t);
}

/**
 * the releases among `rows` that are this film / this episode, newest (last) first: a cheap word prefilter, then the hedged search's own
 * title rules (films: name + year, never an episode or pack; episodes: SxxEyy of a matching series name, never a pack). Shared by the Spotnet
 * index and the indexer feed watch (repost-feed.ts).
 */
export function matchReleaseTitles<T extends { title: string }>(q: HedgeQuery, rows: readonly T[]): T[] {
  const tv = q.kind === 'tv';
  let names: string[];
  if (tv) names = q.names?.length ? q.names : q.title ? [q.title.replace(/\s*\bS\d{1,2}E\d{1,3}\b.*$/i, '').trim()] : [];
  else names = q.title ? [q.title, ...(q.alt ?? [])] : [];
  names = names.filter(Boolean);
  if (!names.length) return [];
  if (tv && (q.season === undefined || q.episode === undefined)) return [];
  const words = prefilterWords(names);
  if (!words.length) return [];
  const out: T[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const t = /[^\x00-\x7f]/.test(r.title) ? lowerAscii(r.title) : r.title.toLowerCase();
    if (!words.some((w) => t.includes(w))) continue;
    const ok = tv
      ? titleMatchesEpisode(r.title, q.season!, q.episode!) && !looksLikePack(r.title) && seriesNameMatches(r.title, names)
      : !looksLikeTv(r.title) && movieTitleMatches(r.title, names, q.year);
    if (ok) out.push(r);
  }
  return out;
}

export interface SpotSource {
  overview(group: string, from?: number, to?: number): Promise<{ low: number; high: number; lines: string[] }>;
  head(id: string): Promise<FetchResult>;
  body(id: string, maxBytes?: number): Promise<FetchResult>;
}

export const SPOTNET_INDEXER = 'Spotnet';
/** spot hits carry this indexer id (no Prowlarr indexer has it) */
export const SPOTNET_INDEXER_ID = -7;
const CHUNK = 20_000;

export class SpotnetIndex {
  private rows: SpotRow[] = [];
  private high = 0;
  private loading: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private heads = new Map<string, { at: number; info: SpotInfo | null }>();
  private savedAt = 0;
  private dirty = false;
  counters = { searches: 0, hits: 0, heads: 0, headCache: 0, nzbs: 0, nzbFail: 0, refreshes: 0, refreshFail: 0 };
  private now: () => number;

  constructor(readonly cfg: SpotnetConfig, private d: { src: SpotSource; log?: (msg: string, detail?: Record<string, unknown>) => void; now?: () => number }) {
    this.now = d.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.enabled;
  }
  /** the first full read is done (the Can't get list counts Spotnet as a source only then, so its re-check sees the whole index) */
  get ready(): boolean {
    return this.high > 0 && !this.firstLoad;
  }
  private firstLoad = true;
  get size(): number {
    return this.rows.length;
  }

  /** load the saved index, read what is new, then refresh on a timer */
  start(): void {
    if (!this.enabled || this.timer) return;
    void this.refresh(true);
    this.timer = setInterval(() => void this.refresh(), this.cfg.refreshMs);
    this.timer.unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async load(): Promise<void> {
    if (!this.cfg.file) return;
    try {
      const txt = await readFile(this.cfg.file, 'utf8');
      const rows: SpotRow[] = [];
      for (const l of txt.split('\n')) {
        const [n, at, id, ...t] = l.split('\t');
        const num = Number(n);
        if (!Number.isInteger(num) || !id || !validMessageId(id) || !t.length) continue;
        rows.push({ num, at: Number(at) || 0, id: own(id), title: own(t.join(' ')) });
      }
      rows.sort((a, b) => a.num - b.num);
      this.rows = rows;
      this.high = rows.length ? rows[rows.length - 1].num : 0;
      this.d.log?.('spotnet: index loaded', { spots: rows.length });
    } catch { /* first start: backfill */ }
  }

  private async save(): Promise<void> {
    if (!this.cfg.file || !this.dirty) return;
    this.dirty = false;
    this.savedAt = this.now();
    try {
      await mkdir(dirname(this.cfg.file), { recursive: true });
      const tmp = `${this.cfg.file}.tmp`;
      await writeFile(tmp, this.rows.map((r) => `${r.num}\t${r.at}\t${r.id}\t${r.title.replace(/\t/g, ' ')}`).join('\n'));
      await rename(tmp, this.cfg.file);
    } catch (e) {
      this.d.log?.('spotnet: index save failed', { err: String((e as Error).message).slice(0, 120) });
    }
  }

  /** read the spots posted since the last read (first time: the last `backfill`, newest chunk first so recent spots are searchable soonest) */
  refresh(first = false): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        if (first) await this.load();
        const g = await this.d.src.overview(this.cfg.group);
        const top = g.high;
        const from = Math.max(g.low, this.high ? this.high + 1 : top - this.cfg.backfill + 1);
        if (top < from) return;
        // chunks newest first, read SPOTNET_CONNS at a time (one XOVER answer streams at ~1-2 MB/s whatever the line, so a 150k backfill on
        // one connection took 192 s); the index only changes once every chunk is in, so a failed read leaves no hole or double to fix later
        const chunks: [number, number][] = [];
        for (let b = top; b >= from; b -= CHUNK) chunks.push([Math.max(from, b - CHUNK + 1), b]);
        const read: SpotRow[][] = new Array(chunks.length);
        let next = 0;
        let failed: unknown;
        const worker = async (): Promise<void> => {
          while (next < chunks.length && failed === undefined) {
            const i = next++;
            try {
              const r = await this.d.src.overview(this.cfg.group, chunks[i][0], chunks[i][1]);
              read[i] = r.lines.map(parseOverview).filter((x): x is SpotRow => !!x);
            } catch (e) {
              failed ??= e; // the other readers stop after their current chunk
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(this.cfg.parallel, chunks.length) }, worker));
        if (failed !== undefined) throw failed;
        const known = this.high;
        const fresh = read.flat().filter((x) => x.num > known);
        const got = fresh.length;
        // no push(...fresh): a 150,000-row spread overflows the call stack (live 15 Dec)
        for (const r of fresh) this.rows.push(r);
        const added = first || !known ? [] : fresh;
        this.rows.sort((x, y) => x.num - y.num);
        if (this.rows.length > this.cfg.keep) this.rows = this.rows.slice(this.rows.length - this.cfg.keep);
        this.high = top;
        this.counters.refreshes++;
        if (got) this.dirty = true;
        if (first || got > 1000) this.d.log?.('spotnet: index refreshed', { added: got, spots: this.rows.length });
        if (this.dirty && (first || this.now() - this.savedAt > 30 * 60_000)) await this.save();
        if (added.length) for (const f of this.listeners) { try { f(added); } catch { /* a listener never breaks the refresh */ } }
      } catch (e) {
        this.counters.refreshFail++;
        this.d.log?.('spotnet: refresh failed', { err: String((e as Error).message).slice(0, 120) });
      } finally {
        this.loading = null;
        if (this.high > 0) this.firstLoad = false;
      }
    })();
    return this.loading;
  }

  private listeners: ((rows: SpotRow[]) => void)[] = [];
  /** spots read by a refresh after the first full read (the re-post watch looks at these at once) */
  onNew(f: (rows: SpotRow[]) => void): void {
    this.listeners.push(f);
  }

  /** the spot rows whose title matches the query (newest first) */
  matches(q: HedgeQuery, among?: SpotRow[]): SpotRow[] {
    return matchReleaseTitles(q, among ?? this.rows);
  }

  /** the spot's listing (cached 6 h; null = gone or not a spot) */
  async info(id: string): Promise<SpotInfo | null> {
    const c = this.heads.get(id);
    if (c && this.now() - c.at < 6 * 3600_000) { this.counters.headCache++; return c.info; }
    this.counters.heads++;
    const h = await this.d.src.head(id);
    if (h.state === 'error') throw new Error(h.detail ?? 'HEAD failed');
    const info = h.state === 'present' && h.data ? parseSpotHead(h.data.toString('utf8')) : null;
    this.heads.set(id, { at: this.now(), info });
    if (this.heads.size > 4000) this.heads.delete(this.heads.keys().next().value as string);
    return info;
  }

  /** is this spot a film / an episode of real size (not a subtitle pack, sample, book or erotica)? */
  usable(info: SpotInfo, tv: boolean): boolean {
    if (info.category !== '01' || !info.segments.length) return false;
    if (info.kindZ !== undefined && info.kindZ >= 2) return false;
    const min = tv ? this.cfg.minEpisodeBytes : this.cfg.minMovieBytes;
    return info.size === undefined || info.size >= min;
  }

  urlFor(id: string): string {
    return `${this.cfg.baseUrl}/api/hooks/nzb-spot/${spotKey(id)}.nzb?token=${encodeURIComponent(this.cfg.token)}`;
  }

  /** a download link of this index (the NZB is decoded here: no indexer, no budget) */
  owns(url: string | undefined): boolean {
    return !!url && url.startsWith(`${this.cfg.baseUrl}/api/hooks/nzb-spot/`);
  }

  /** the message-id behind one of our links */
  idOfUrl(url: string): string | null {
    const m = /\/api\/hooks\/nzb-spot\/([A-Za-z0-9_-]+)\.nzb/.exec(url);
    return m ? spotIdOfKey(m[1]) : null;
  }

  /** hits for the hedged search (Prowlarr-shaped; the hedge's own shape() filters and ranks them again) */
  async search(q: HedgeQuery): Promise<Hit[]> {
    if (!this.enabled) return [];
    this.counters.searches++;
    if (!this.rows.length && this.loading) await Promise.race([this.loading, new Promise((r) => setTimeout(r, 1500).unref())]);
    const tv = q.kind === 'tv';
    const rows = this.matches(q).filter((r) => !spotJunk(r.title)).slice(0, this.cfg.headMax);
    const infos = await Promise.all(rows.map((r) => this.info(r.id).catch(() => null)));
    const hits: Hit[] = [];
    rows.forEach((r, i) => {
      const info = infos[i];
      if (!info || !this.usable(info, tv)) return;
      const title = info.title || r.title;
      if (spotJunk(title)) return;
      hits.push({ guid: `spotnet:${r.id}`, indexerId: SPOTNET_INDEXER_ID, indexer: SPOTNET_INDEXER, title, size: info.size, protocol: 'usenet', downloadUrl: this.urlFor(r.id), publishDate: r.at ? new Date(r.at * 1000).toISOString() : undefined, ageHours: r.at ? Math.max(0, (this.now() / 1000 - r.at) / 3600) : undefined, source: 'prowlarr' });
    });
    this.counters.hits += hits.length;
    return hits;
  }

  /** the NZB behind one of our download links */
  nzbOfUrl(url: string): Promise<string | null> {
    const id = this.owns(url) ? this.idOfUrl(url) : null;
    return id ? this.nzb(id) : Promise.resolve(null);
  }

  /** the NZB document of a spot (null = not a spot, its NZB articles are gone, or it does not decode) */
  async nzb(id: string): Promise<string | null> {
    const info = await this.info(id).catch(() => null);
    if (!info?.segments.length) return null;
    const bodies: Buffer[] = [];
    for (const s of info.segments) {
      const b = await this.d.src.body(s, 16 * 1024 * 1024);
      if (b.state !== 'present' || !b.data) { this.counters.nzbFail++; return null; }
      bodies.push(b.data);
    }
    try {
      const xml = decodeSpotNzb(bodies);
      if (!/<nzb[\s>]/i.test(xml)) throw new Error('not an NZB');
      this.counters.nzbs++;
      return xml;
    } catch {
      this.counters.nzbFail++;
      return null;
    }
  }

  summary(): Record<string, unknown> {
    return { enabled: this.enabled, spots: this.rows.length, high: this.high, counters: this.counters };
  }
}
