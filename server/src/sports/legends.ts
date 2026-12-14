// Legendary sports photos for the Sports v2 league rows (web/src/pages/sportsStill.tsx): GET /api/img/legend/:id?w=
// - Only the closed list in shared/sports-legends.ts is ever fetched (no open proxy): the id must be one of its entries, and its source must be a
//   Wikimedia Commons file (free licence, checked when the list was made; the credit is shown with the photo).
// - The original is fetched once (descriptive User-Agent, as Wikimedia asks), checked (image content type, magic bytes, size), kept on disk; each
//   width is a WebP rendered from it and kept on disk too. A failed fetch is retried after a minute, so an offline hive just shows no photo.
// - Same login as every /api route; `immutable` + a strong ETag (the photo for an id never changes: a new photo gets a new id).
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { commonsThumb, legendById } from '../../../shared/sports-legends';
import { Inflight } from '../speed';
import { IMAGE_WIDTHS, snapWidth } from '../images/images';
import { sniff } from './portraits';
import { WIKI_IMG } from './wikiPhoto';

const UA = 'evsiu-media/1.0 (private home media app; sports photos)';
const MIN_BYTES = 2048;
const MAX_BYTES = 16 * 1024 * 1024;
/** the widest photo ever rendered: the panel is at most 60 % of a 4K screen */
const MAX_W = 1920; // (the original fetched is Commons' 1920 px thumbnail)

export type LegendResult = { body: Buffer; contentType: 'image/webp'; etag: string } | { miss: true; reason: 'missing' | 'error' };
export interface LegendDeps {
  dir: string;
  fetchImpl: typeof fetch;
  sharp?: (input: Buffer) => import('sharp').Sharp;
  now?: () => number;
  errorTtlMs?: number;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export function validPhoto(contentType: string | null | undefined, body: Buffer): boolean {
  if (!/^image\/(png|jpe?g|webp)\b/i.test(contentType ?? '')) return false;
  return body.length > MIN_BYTES && body.length <= MAX_BYTES && !!sniff(body);
}

export class Legends {
  private failedUntil = new Map<string, number>();
  private inflight = new Inflight();
  stats = { fetched: 0, served: 0, diskHits: 0, misses: 0 };
  constructor(private d: LegendDeps) {}
  private now = () => (this.d.now ?? Date.now)();
  private file = (n: string) => join(this.d.dir, n);

  private async original(id: string, src: string): Promise<Buffer | 'error'> {
    try { const b = await readFile(this.file(`o-${id}.bin`)); if (b.length > MIN_BYTES) { this.stats.diskHits++; return b; } } catch { /* not cached */ }
    if ((this.failedUntil.get(id) ?? 0) > this.now()) return 'error';
    try {
      const res = await this.d.fetchImpl(src, { signal: AbortSignal.timeout(this.d.timeoutMs ?? 15_000), headers: { accept: 'image/jpeg,image/png,image/webp', 'user-agent': UA } });
      if (res.ok) {
        const body = Buffer.from(await res.arrayBuffer());
        if (validPhoto(res.headers.get('content-type'), body)) {
          this.stats.fetched++;
          await mkdir(this.d.dir, { recursive: true }).catch(() => undefined);
          await writeFile(this.file(`o-${id}.bin`), body).catch(() => undefined);
          return body;
        }
        this.d.log?.(`legend ${id}: not a usable image (${res.headers.get('content-type')}, ${body.length} bytes)`);
      } else this.d.log?.(`legend ${id}: upstream ${res.status}`);
    } catch (e) {
      this.d.log?.(`legend ${id}: ${(e as Error).message}`);
    }
    this.failedUntil.set(id, this.now() + (this.d.errorTtlMs ?? 60_000));
    return 'error';
  }

  async get(id: string, w?: number): Promise<LegendResult> {
    const l = legendById(id);
    const src = l && commonsThumb(l);
    if (!src || !WIKI_IMG.test(src)) return { miss: true, reason: 'missing' };
    const width = Math.min(snapWidth(w ?? 1280) ?? 1280, MAX_W);
    const vf = this.file(`v-${id}-${width}.webp`);
    const tag = (b: Buffer) => `"${createHash('sha1').update(b).digest('hex').slice(0, 20)}"`;
    try { const b = await readFile(vf); if (b.length) { this.stats.served++; return { body: b, contentType: 'image/webp', etag: tag(b) }; } } catch { /* render */ }
    return this.inflight.run(`${id}:${width}`, async () => {
      const o = await this.original(id, src);
      if (o === 'error') { this.stats.misses++; return { miss: true as const, reason: 'error' as const }; }
      try {
        const sharp = this.d.sharp ?? (await import('sharp')).default;
        const out = await sharp(o).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 80, effort: 3 }).toBuffer();
        await mkdir(this.d.dir, { recursive: true }).catch(() => undefined);
        await writeFile(vf, out).catch(() => undefined);
        this.stats.served++;
        return { body: out, contentType: 'image/webp' as const, etag: tag(out) };
      } catch (e) {
        this.d.log?.(`legend ${id}: encode failed: ${(e as Error).message}`);
        this.stats.misses++;
        return { miss: true as const, reason: 'error' as const };
      }
    });
  }
}

export function registerLegendRoute(app: FastifyInstance, l: Legends): void {
  app.get<{ Params: { id: string }; Querystring: { w?: string } }>('/api/img/legend/:id', async (req, reply) => {
    const { id } = req.params;
    if (!legendById(id)) return reply.code(404).send({ error: 'no such photo' });
    const w = req.query.w ? Number(req.query.w) : undefined;
    if (w !== undefined && !(Number.isFinite(w) && (IMAGE_WIDTHS as readonly number[]).some((x) => x >= w))) return reply.code(400).send({ error: 'bad width' });
    const r = await l.get(id, w);
    if ('miss' in r) return reply.code(404).header('Cache-Control', 'no-store').send({ error: 'photo unavailable' });
    if (req.headers['if-none-match'] === r.etag) return reply.code(304).header('ETag', r.etag).header('Cache-Control', 'public, max-age=31536000, immutable').send();
    return reply.header('Cache-Control', 'public, max-age=31536000, immutable').header('ETag', r.etag).header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', "sandbox; default-src 'none'").type(r.contentType).send(r.body);
  });
}
