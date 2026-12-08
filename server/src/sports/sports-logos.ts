// League / team logos for the sports pages: GET /api/img/logo/:scope/:dir/:id?w=
// - Only the closed list of ESPN logo folders in shared/sports-art.ts is ever fetched (no open proxy); the id is a short slug / number.
// - The upstream must answer an image content type, over 300 bytes, with PNG / JPEG / WebP magic bytes (ESPN answers a miss with a 200 HTML page).
// - Output is WebP with alpha, fit inside a square of a whitelisted width, cached on disk; misses are remembered (a marker file) so a logo ESPN lacks
//   costs one request per TTL; one upstream request at a time per host with a minimum gap, and a real browser User-Agent.
// - Served behind the same login as every /api route, `immutable` + a strong ETag (304 on If-None-Match). Private personal display only.
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { logoUpstream, validLogoRef, LOGO_DIRS, type LogoRef, type LogoScope } from '../../../shared/sports-art';
import { Inflight } from '../speed';
import { IMAGE_WIDTHS, snapWidth } from '../images/images';
import { sniff } from './portraits';

export const LOGO_MIN_BYTES = 300;
const MAX_BYTES = 4 * 1024 * 1024;
export const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export function validLogo(contentType: string | null | undefined, body: Buffer): boolean {
  if (!/^image\/(png|jpe?g|webp)\b/i.test(contentType ?? '')) return false;
  return body.length > LOGO_MIN_BYTES && body.length <= MAX_BYTES && !!sniff(body);
}

export type LogoResult = { body: Buffer; contentType: 'image/webp'; etag: string } | { miss: true; reason: 'missing' | 'error' };
export interface LogoDeps {
  dir: string;
  fetchImpl: typeof fetch;
  sharp?: (input: Buffer) => import('sharp').Sharp;
  now?: () => number;
  missTtlMs?: number;
  errorTtlMs?: number;
  /** minimum gap between two upstream requests to one host */
  hostGapMs?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export class Logos {
  private missUntil = new Map<string, number>();
  private inflight = new Inflight();
  private hostTail = new Map<string, Promise<void>>();
  private hostLast = new Map<string, number>();
  stats = { fetched: 0, served: 0, diskHits: 0, misses: 0, negativeHits: 0, rejected: 0 };
  constructor(private d: LogoDeps) {}
  private now = () => (this.d.now ?? Date.now)();
  private key = (r: LogoRef) => createHash('sha1').update(`${r.scope}/${r.dir}/${r.id}`).digest('hex').slice(0, 24);
  private file = (n: string) => join(this.d.dir, n);

  /** one request per host at a time, at least hostGapMs apart */
  private async paced<T>(host: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.hostTail.get(host) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => { release = r; });
    this.hostTail.set(host, prev.then(() => mine));
    await prev;
    try {
      const wait = (this.hostLast.get(host) ?? 0) + (this.d.hostGapMs ?? 60) - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.hostLast.set(host, Date.now());
      return await fn();
    } finally { release(); }
  }

  private async original(r: LogoRef): Promise<{ body: Buffer } | { miss: 'missing' | 'error' }> {
    const k = this.key(r);
    const until = this.missUntil.get(k);
    if (until && this.now() < until) { this.stats.negativeHits++; return { miss: 'missing' }; }
    try { const b = await readFile(this.file(`o-${k}.bin`)); if (b.length > LOGO_MIN_BYTES) { this.stats.diskHits++; return { body: b }; } } catch { /* not cached */ }
    const ttl = this.d.missTtlMs ?? 12 * 3600_000;
    try {
      const m = await stat(this.file(`m-${k}.miss`));
      if (this.now() - m.mtimeMs < ttl) { this.missUntil.set(k, m.mtimeMs + ttl); this.stats.negativeHits++; return { miss: 'missing' }; }
    } catch { /* no marker */ }
    const url = logoUpstream(r);
    if (!url) return { miss: 'missing' };
    let worst: 'missing' | 'error' = 'missing';
    try {
      const res = await this.paced(new URL(url).host, () => this.d.fetchImpl(url, { signal: AbortSignal.timeout(this.d.timeoutMs ?? 6000), headers: { accept: 'image/png,image/webp,image/*;q=0.8', 'user-agent': BROWSER_UA } }));
      if (res.status >= 500) worst = 'error';
      else if (res.ok) {
        const body = Buffer.from(await res.arrayBuffer());
        if (validLogo(res.headers.get('content-type'), body)) {
          this.stats.fetched++;
          await mkdir(this.d.dir, { recursive: true }).catch(() => undefined);
          await writeFile(this.file(`o-${k}.bin`), body).catch(() => undefined);
          return { body };
        }
        this.stats.rejected++;
      }
    } catch { worst = 'error'; }
    this.missUntil.set(k, this.now() + (worst === 'missing' ? ttl : (this.d.errorTtlMs ?? 60_000)));
    if (this.missUntil.size > 20_000) for (const [x, t] of this.missUntil) if (t < this.now()) this.missUntil.delete(x);
    if (worst === 'missing') { await mkdir(this.d.dir, { recursive: true }).catch(() => undefined); await writeFile(this.file(`m-${k}.miss`), '').catch(() => undefined); }
    this.stats.misses++;
    return { miss: worst };
  }

  async get(r: LogoRef, w?: number): Promise<LogoResult> {
    if (!validLogoRef(r)) return { miss: true, reason: 'missing' };
    const width = snapWidth(w ?? 240) ?? 240;
    const k = this.key(r);
    const vf = this.file(`v-${k}-${width}.webp`);
    const tag = (b: Buffer) => `"${createHash('sha1').update(b).digest('hex').slice(0, 20)}"`;
    try { const b = await readFile(vf); if (b.length) { this.stats.served++; return { body: b, contentType: 'image/webp', etag: tag(b) }; } } catch { /* render */ }
    return this.inflight.run(`${k}:${width}`, async () => {
      const o = await this.original(r);
      if ('miss' in o) return { miss: true as const, reason: o.miss };
      try {
        const sharp = this.d.sharp ?? (await import('sharp')).default;
        // the whole mark, never cropped: fit inside the square, transparent padding stays transparent
        const out = await sharp(o.body).resize({ width, height: width, fit: 'inside', withoutEnlargement: true }).webp({ quality: 90, effort: 2, alphaQuality: 100 }).toBuffer();
        await mkdir(this.d.dir, { recursive: true }).catch(() => undefined);
        await writeFile(vf, out).catch(() => undefined);
        this.stats.served++;
        return { body: out, contentType: 'image/webp' as const, etag: tag(out) };
      } catch (e) {
        this.d.log?.(`logo ${r.scope}/${r.dir}/${r.id}: encode failed: ${(e as Error).message}`);
        return { miss: true as const, reason: 'error' as const };
      }
    });
  }
}

export function registerLogoRoute(app: FastifyInstance, l: Logos, allowed: () => boolean = () => true): void {
  app.get<{ Params: { scope: string; dir: string; id: string }; Querystring: { w?: string } }>('/api/img/logo/:scope/:dir/:id', async (req, reply) => {
    const { scope, dir, id } = req.params;
    if (!(scope in LOGO_DIRS)) return reply.code(400).send({ error: 'bad logo' });
    const ref: LogoRef = { scope: scope as LogoScope, dir, id };
    if (!validLogoRef(ref)) return reply.code(400).send({ error: 'bad logo' });
    if (!allowed()) return reply.code(404).header('Cache-Control', 'no-store').send({ error: 'logos are off', fallback: 'wordmark' });
    const w = req.query.w ? Number(req.query.w) : undefined;
    if (w !== undefined && !(Number.isFinite(w) && (IMAGE_WIDTHS as readonly number[]).some((x) => x >= w))) return reply.code(400).send({ error: 'bad width' });
    const r = await l.get(ref, w);
    if ('miss' in r) return reply.code(404).header('Cache-Control', r.reason === 'missing' ? 'public, max-age=3600' : 'no-store').header('x-evsiu-fallback', 'wordmark').send({ error: 'no logo', fallback: 'wordmark' });
    if (req.headers['if-none-match'] === r.etag) return reply.code(304).header('ETag', r.etag).header('Cache-Control', 'public, max-age=31536000, immutable').send();
    return reply.header('Cache-Control', 'public, max-age=31536000, immutable').header('ETag', r.etag).header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', "sandbox; default-src 'none'").type(r.contentType).send(r.body);
  });
}
