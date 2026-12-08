// Athlete portraits for the sports pages: GET /api/img/portrait/:sport/:id?kind=cutout|bio|crest&w=&alt=&sig=
// - The browser never talks to a photo CDN: this route fetches, validates, resizes to WebP and caches on disk.
// - Source order (first valid image wins): ESPN headshot CDN, then the league's own CDN when the caller passes that league's player id
//   as `alt` (NBA/WNBA cdn.*.com/headshots, NHL assets.nhle.com/mugs, MLB img.mlbstatic.com), then a 404 (the page draws its silhouette).
// - ESPN answers 200 with a tiny HTML page on a miss and the NHL 200 with 0 bytes, so a response only counts when the content-type is an image,
//   the body is over 2 KB and the magic bytes are PNG / JPEG / WebP.
// - Misses are remembered (memory + a marker file), so a player without a photo costs one lookup per TTL, not one per page view.
// - Only URLs signed by the BFF are served (the BFF signs them into sports responses for adult profiles only); kids profiles get no sports data
//   and so no portrait URL, and the route itself fetches nothing for an id that is not purely digits.
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { Inflight } from '../speed';
import { IMAGE_WIDTHS, snapWidth } from '../images/images';
import type { Signer } from '../security/security';
import { WIKI_IMG } from './wikiPhoto';

export type PortraitKind = 'cutout' | 'bio' | 'crest';
export const PORTRAIT_KINDS: PortraitKind[] = ['cutout', 'bio', 'crest'];
export const MIN_BYTES = 2048;
const MAX_BYTES = 6 * 1024 * 1024;

/** the league ids the sports pages use → the folder ESPN keeps its headshots under */
const ESPN_DIR: Record<string, string> = {
  nba: 'nba', wnba: 'wnba', nfl: 'nfl', mlb: 'mlb', nhl: 'nhl', 'college-football': 'college-football',
  'mens-college-basketball': 'mens-college-basketball', 'womens-college-basketball': 'womens-college-basketball',
  pga: 'golf', atp: 'tennis', wta: 'tennis', ufc: 'mma', f1: 'f1', 'nascar-premier': 'nascar', irl: 'indycar',
};
export const soccerLike = (s: string) => /^[a-z]{3}\.\d$|^uefa\./.test(s);
export const espnDir = (sport: string): string | undefined => ESPN_DIR[sport] ?? (soccerLike(sport) ? 'soccer' : undefined);

export interface Source { name: string; url: string }
/** the upstream URLs to try for one player, best first. `alt` is the id the league's own CDN uses (it differs from ESPN's) */
export function portraitSources(sport: string, id: string, alt?: string, native = false): Source[] {
  const out: Source[] = [];
  const dir = espnDir(sport);
  if (native) alt = id; // the id is already the league CDN's own
  else if (dir && /^\d{1,12}$/.test(id)) out.push({ name: 'espn', url: `https://a.espncdn.com/i/headshots/${dir}/players/full/${id}.png` });
  if (alt && /^\d{1,12}$/.test(alt)) {
    if (sport === 'nba') out.push({ name: 'nba', url: `https://cdn.nba.com/headshots/nba/latest/1040x760/${alt}.png` });
    else if (sport === 'wnba') out.push({ name: 'wnba', url: `https://cdn.wnba.com/headshots/wnba/latest/1040x760/${alt}.png` });
    else if (sport === 'nhl') out.push({ name: 'nhl', url: `https://assets.nhle.com/mugs/nhl/latest/${alt}.png` });
    else if (sport === 'mlb') out.push({ name: 'mlb', url: `https://img.mlbstatic.com/mlb-photos/image/upload/d_people:generic:headshot:67:current.png/w_640,q_auto:best/v1/people/${alt}/headshot/67/current` });
  }
  return out;
}

/** PNG, JPEG or WebP by its first bytes (never trust the declared type alone) */
export function sniff(b: Buffer): 'png' | 'jpeg' | 'webp' | undefined {
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return undefined;
}
/** is this upstream response a real picture? (type, size and magic bytes) */
export function validImage(contentType: string | null | undefined, body: Buffer): boolean {
  if (!/^image\/(png|jpe?g|webp)\b/i.test(contentType ?? '')) return false;
  if (body.length <= MIN_BYTES || body.length > MAX_BYTES) return false;
  return !!sniff(body);
}

export type PortraitResult = { body: Buffer; contentType: 'image/webp'; source: string } | { miss: true; reason: 'missing' | 'error' };
export interface PortraitDeps {
  dir: string;
  fetchImpl: typeof fetch;
  /** sharp, injectable so tests can run without it being hot */
  sharp?: (input: Buffer) => import('sharp').Sharp;
  now?: () => number;
  /** how long a miss is remembered (a photo that does not exist today may tomorrow) */
  missTtlMs?: number;
  errorTtlMs?: number;
  retries?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
  /** soccer fallback: the Wikimedia Commons thumbnail for a player (server/src/sports/wikiPhoto.ts), asked only for `src=wiki` URLs */
  wiki?: (sport: string, id: string) => Promise<string | undefined>;
}

export class Portraits {
  private missUntil = new Map<string, number>();
  private inflight = new Inflight();
  stats = { fetched: 0, served: 0, diskHits: 0, misses: 0, negativeHits: 0, retries: 0, rejected: 0 };
  constructor(private d: PortraitDeps) {}
  private now = () => (this.d.now ?? Date.now)();
  private key = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 24);
  private file = (n: string) => join(this.d.dir, n);

  /** one upstream attempt with retries on network errors and 5xx (a 404 or an HTML page is a definite miss, never retried) */
  private async fetchOne(url: string, ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'): Promise<{ ok: Buffer } | { miss: 'missing' | 'error' }> {
    const tries = (this.d.retries ?? 2) + 1;
    let last: 'missing' | 'error' = 'missing';
    for (let i = 0; i < tries; i++) {
      if (i) { this.stats.retries++; await new Promise((r) => setTimeout(r, 150 * i)); }
      try {
        const res = await this.d.fetchImpl(url, { signal: AbortSignal.timeout(this.d.timeoutMs ?? 5000), headers: { accept: 'image/png,image/jpeg,image/webp', 'user-agent': ua } });
        if (res.status >= 500) { last = 'error'; continue; }
        if (!res.ok) return { miss: 'missing' };
        const body = Buffer.from(await res.arrayBuffer());
        if (!validImage(res.headers.get('content-type'), body)) { this.stats.rejected++; return { miss: 'missing' }; }
        return { ok: body };
      } catch {
        last = 'error';
      }
    }
    return { miss: last };
  }

  /** the validated original of a player, from disk or the first source that has one */
  private async original(sport: string, id: string, alt?: string, native = false, wiki = false): Promise<{ body: Buffer; source: string } | { miss: 'missing' | 'error' }> {
    const k = this.key(`${sport}:${id}:${alt ?? ''}${native ? ':n' : ''}${wiki ? ':w' : ''}`);
    const mk = `m-${k}`;
    const until = this.missUntil.get(mk);
    if (until && this.now() < until) { this.stats.negativeHits++; return { miss: 'missing' }; }
    try {
      const st = await stat(this.file(`o-${k}.bin`));
      if (st.size > MIN_BYTES) { this.stats.diskHits++; return { body: await readFile(this.file(`o-${k}.bin`)), source: 'disk' }; }
    } catch { /* not cached */ }
    try {
      const m = await stat(this.file(`${mk}.miss`));
      if (this.now() - m.mtimeMs < (this.d.missTtlMs ?? 6 * 3600_000)) { this.missUntil.set(mk, m.mtimeMs + (this.d.missTtlMs ?? 6 * 3600_000)); this.stats.negativeHits++; return { miss: 'missing' }; }
    } catch { /* no marker */ }
    let worst: 'missing' | 'error' = 'missing';
    let sources = portraitSources(sport, id, alt, native);
    if (wiki) { const u = await this.d.wiki?.(sport, id).catch(() => undefined); sources = u && WIKI_IMG.test(u) ? [{ name: 'wikimedia', url: u }] : []; }
    for (const s of sources) {
      const r = await this.fetchOne(s.url, s.name === 'wikimedia' ? 'evsiu-media/1.0 (private home media app; sports player photos)' : undefined);
      if ('ok' in r) {
        this.stats.fetched++;
        await mkdir(this.d.dir, { recursive: true }).catch(() => undefined);
        await writeFile(this.file(`o-${k}.bin`), r.ok).catch(() => undefined);
        return { body: r.ok, source: s.name };
      }
      if (r.miss === 'error') worst = 'error';
    }
    // a definite miss is remembered for hours, a network failure for a minute
    this.missUntil.set(mk, this.now() + (worst === 'missing' ? (this.d.missTtlMs ?? 6 * 3600_000) : (this.d.errorTtlMs ?? 60_000)));
    if (this.missUntil.size > 20_000) for (const [x, t] of this.missUntil) if (t < this.now()) this.missUntil.delete(x);
    if (worst === 'missing') { await mkdir(this.d.dir, { recursive: true }).catch(() => undefined); await writeFile(this.file(`${mk}.miss`), '').catch(() => undefined); }
    this.stats.misses++;
    return { miss: worst };
  }

  /** does ESPN have a photo for this player? (the same cached lookup the route makes) */
  async has(sport: string, id: string): Promise<boolean> {
    return !('miss' in (await this.original(sport, id)));
  }

  async get(sport: string, id: string, kind: PortraitKind, w: number | undefined, alt?: string, native = false, wiki = false): Promise<PortraitResult> {
    const width = snapWidth(w ?? (kind === 'cutout' ? 640 : kind === 'bio' ? 480 : 160)) ?? 640;
    const k = this.key(`${sport}:${id}:${alt ?? ''}${native ? ':n' : ''}${wiki ? ':w' : ''}`);
    const vf = this.file(`v-${k}-${kind}-${width}.webp`);
    try { const body = await readFile(vf); if (body.length) { this.stats.served++; return { body, contentType: 'image/webp', source: 'disk' }; } } catch { /* render */ }
    return this.inflight.run(`${k}:${kind}:${width}`, async () => {
      const o = await this.original(sport, id, alt, native, wiki);
      if ('miss' in o) return { miss: true as const, reason: o.miss };
      try {
        const sharp = this.d.sharp ?? (await import('sharp')).default;
        const h = kind === 'bio' ? Math.round(width * 1.25) : width;
        // cutout keeps the transparent PNG's alpha and its proportions; bio is a 4:5 crop of the upper body; crest a square, face-centred (top-weighted) crop
        const img = sharp(o.body);
        const out = await (kind === 'cutout'
          ? img.resize({ width, withoutEnlargement: true }).webp({ quality: 84, effort: 2 })
          : img.resize({ width, height: kind === 'crest' ? width : h, fit: 'cover', position: kind === 'crest' ? 'top' : 'north' }).webp({ quality: 84, effort: 2 })).toBuffer();
        await mkdir(this.d.dir, { recursive: true }).catch(() => undefined);
        await writeFile(vf, out).catch(() => undefined);
        this.stats.served++;
        return { body: out, contentType: 'image/webp' as const, source: o.source };
      } catch (e) {
        this.d.log?.(`portrait ${sport}/${id}: encode failed: ${(e as Error).message}`);
        return { miss: true as const, reason: 'error' as const };
      }
    });
  }
}

/** the value the BFF signs for a portrait URL: the player, not the size, so a page can ask for any whitelisted size */
export const portraitSigValue = (sport: string, id: string, wiki = false) => `portrait:${sport}:${id}${wiki ? ':wiki' : ''}`;
/** the signed URL of a player's Wikimedia photo (a square, face-weighted crop: it is a photo, not a cutout) */
export const wikiPortraitUrl = (sport: string, id: string, signer: Signer): string => `/api/img/portrait/${encodeURIComponent(sport)}/${id}?kind=crest&src=wiki&sig=${signer.sign(portraitSigValue(sport, id, true))}`;

/** the headshot URLs the BFF itself emits (ESPN full headshots, and the league CDNs' own for the MLB / NHL leader boards) → signed proxy URLs.
 *  Anything else, and any URL it does not recognise, is left exactly as it was. */
export function proxyHeadshots<T>(payload: T, sport: string, signer: Signer): T {
  const dir = espnDir(sport);
  const sign = (id: string, native: boolean) => `/api/img/portrait/${encodeURIComponent(sport)}/${id}?kind=cutout${native ? '&native=1' : ''}&sig=${signer.sign(portraitSigValue(sport, id))}`;
  const espn = /^https:\/\/a\.espncdn\.com\/i\/headshots\/[a-z-]+\/players\/full\/(\d{1,12})\.png$/;
  const mlb = /^https:\/\/img\.mlbstatic\.com\/mlb-photos\/image\/upload\/[^/]*\/[^/]*\/v1\/people\/(\d{1,12})\/headshot\//;
  const nhl = /^https:\/\/assets\.nhle\.com\/mugs\/nhl\/[^?]*?(\d{1,12})\.png$/;
  const fix = (x: string): string => {
    let m = espn.exec(x);
    if (m && dir) return sign(m[1]!, false);
    if (sport === 'mlb' && (m = mlb.exec(x))) return sign(m[1]!, true);
    if (sport === 'nhl' && (m = nhl.exec(x))) return sign(m[1]!, true);
    return x;
  };
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[k] = k === 'headshot' && typeof x === 'string' ? fix(x) : walk(x);
      return o;
    }
    return v;
  };
  return walk(payload) as T;
}

/** registers the route. `allowed` is checked per request (it is where a deployment can switch portraits off) */
export function registerPortraitRoute(app: FastifyInstance, p: Portraits, signer: Signer, allowed: () => boolean = () => true): void {
  app.get<{ Params: { sport: string; id: string }; Querystring: { kind?: string; w?: string; alt?: string; native?: string; src?: string; sig?: string } }>('/api/img/portrait/:sport/:id', async (req, reply) => {
    const { sport, id } = req.params;
    const q = req.query;
    if (!/^[a-z0-9.-]{2,40}$/.test(sport) || !/^\d{1,12}$/.test(id)) return reply.code(400).send({ error: 'bad portrait' });
    const wiki = q.src === 'wiki';
    if (!signer.verify(portraitSigValue(sport, id, wiki), q.sig)) return reply.code(403).send({ error: 'unsigned image URL' });
    if (!allowed()) return reply.code(404).header('Cache-Control', 'no-store').send({ error: 'portraits are off', fallback: 'silhouette' });
    const kind = (PORTRAIT_KINDS as string[]).includes(q.kind ?? '') ? (q.kind as PortraitKind) : 'cutout';
    const w = q.w ? Number(q.w) : undefined;
    if (w !== undefined && !(IMAGE_WIDTHS as readonly number[]).some((x) => x >= w)) return reply.code(400).send({ error: 'bad width' });
    const alt = q.alt && /^\d{1,12}$/.test(q.alt) ? q.alt : undefined;
    const r = await p.get(sport, id, kind, w, alt, q.native === '1', wiki);
    if ('miss' in r) return reply.code(404).header('Cache-Control', r.reason === 'missing' ? 'public, max-age=3600' : 'no-store').header('x-evsiu-fallback', 'silhouette').send({ error: 'no portrait', fallback: 'silhouette' });
    const etag = `"${createHash('sha1').update(r.body).digest('hex').slice(0, 20)}"`;
    if (req.headers['if-none-match'] === etag) return reply.code(304).header('ETag', etag).header('Cache-Control', 'public, max-age=604800, immutable').send();
    return reply.header('Cache-Control', 'public, max-age=604800, immutable').header('ETag', etag).header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', "sandbox; default-src 'none'").type(r.contentType).send(r.body);
  });
}
