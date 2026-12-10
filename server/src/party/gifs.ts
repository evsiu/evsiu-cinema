// Watch-party GIFs (shared/partyMedia.ts): search KLIPY with this server's key, and show a chosen GIF through this server.
// Members' devices never reach KLIPY themselves (their addresses stay private, the CSP stays tight); the files are kept
// in a small RAM cache only (nothing on the NAS disk).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API } from '../../../shared/api';
import { GIF_MAX_BYTES, gifUrlOk, type PartyGif } from '../../../shared/partyMedia';
import { HttpError } from '../errors';

interface KlipyFormat {
  url?: string;
  width?: number;
  height?: number;
}
type KlipySize = Partial<Record<'gif' | 'webp' | 'jpg' | 'mp4' | 'webm', KlipyFormat>>;
interface KlipyItem {
  id?: number | string;
  slug?: string;
  title?: string;
  file?: Partial<Record<'hd' | 'md' | 'sm' | 'xs', KlipySize>>;
}

export interface GifResult extends PartyGif {
  id: string;
  /** a smaller file for the picker grid */
  thumb: string;
  title: string;
}

const pick = (f: KlipySize | undefined): KlipyFormat | undefined => (f?.webp?.url ? f.webp : f?.gif?.url ? f.gif : undefined);

/** KLIPY's answer → the picker's list (only files on KLIPY hosts) */
export function parseKlipy(body: unknown): { gifs: GifResult[]; more: boolean } {
  const d = (body as { data?: { data?: KlipyItem[]; has_next?: boolean } } | null)?.data;
  const gifs: GifResult[] = [];
  for (const it of d?.data ?? []) {
    const big = pick(it.file?.md) ?? pick(it.file?.sm) ?? pick(it.file?.hd);
    const small = pick(it.file?.sm) ?? pick(it.file?.xs) ?? big;
    if (!big?.url || !small?.url || !gifUrlOk(big.url) || !gifUrlOk(small.url)) continue;
    gifs.push({ id: String(it.id ?? it.slug ?? big.url), url: big.url, w: big.width || 320, h: big.height || 240, thumb: small.url, title: String(it.title ?? '').slice(0, 80) });
  }
  return { gifs, more: !!d?.has_next };
}

const TYPES = /^image\/(webp|gif)$/;

export class PartyGifs {
  /** RAM only, a short while: nothing of a party is kept after it (Edison, 10 Dec) */
  private cache = new Map<string, { type: string; body: Buffer; at: number }>();
  private bytes = 0;
  constructor(
    private o: { key: string; fetch: typeof fetch; base?: string; customerId: string; cacheBytes?: number; ttlMs?: number; now?: () => number },
  ) {}

  async search(q: string, page: number): Promise<{ gifs: GifResult[]; more: boolean }> {
    const term = q.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
    const u = new URL(`${this.o.base ?? 'https://api.klipy.com'}/api/v1/${encodeURIComponent(this.o.key)}/gifs/${term ? 'search' : 'trending'}`);
    if (term) u.searchParams.set('q', term);
    u.searchParams.set('per_page', '24');
    u.searchParams.set('page', String(Math.max(1, Math.min(20, Math.floor(page) || 1))));
    u.searchParams.set('customer_id', this.o.customerId);
    u.searchParams.set('rating', 'pg-13');
    const r = await this.o.fetch(u, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!r?.ok) throw new HttpError(502, 'GIF search isn’t answering right now');
    return parseKlipy(await r.json().catch(() => null));
  }

  /** one GIF file, from the RAM cache or KLIPY */
  async file(url: string): Promise<{ type: string; body: Buffer }> {
    if (!gifUrlOk(url)) throw new HttpError(400, 'Not a GIF link');
    this.sweep();
    const hit = this.cache.get(url);
    if (hit) {
      this.cache.delete(url);
      this.cache.set(url, hit);
      return hit;
    }
    const r = await this.o.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const type = (r?.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!r?.ok || !TYPES.test(type)) throw new HttpError(502, 'That GIF couldn’t be loaded');
    if (Number(r.headers.get('content-length') ?? 0) > GIF_MAX_BYTES) throw new HttpError(413, 'That GIF is too big');
    const body = Buffer.from(await r.arrayBuffer());
    if (body.length > GIF_MAX_BYTES) throw new HttpError(413, 'That GIF is too big');
    const out = { type, body, at: this.now() };
    this.cache.set(url, out);
    this.bytes += body.length;
    const cap = this.o.cacheBytes ?? 24 * 1024 * 1024;
    for (const [k, v] of this.cache) {
      if (this.bytes <= cap) break;
      this.cache.delete(k);
      this.bytes -= v.body.length;
    }
    return out;
  }

  private now() {
    return (this.o.now ?? Date.now)();
  }
  /** GIFs older than the TTL (30 min) leave RAM; a timer also empties it when nobody asks for a while */
  private sweep() {
    const old = this.now() - (this.o.ttlMs ?? 30 * 60_000);
    for (const [k, v] of this.cache) {
      if (v.at >= old) continue;
      this.cache.delete(k);
      this.bytes -= v.body.length;
    }
    clearTimeout(this.idle);
    if (this.cache.size) this.idle = setTimeout(() => this.clear(), this.o.ttlMs ?? 30 * 60_000).unref?.();
  }
  private idle: ReturnType<typeof setTimeout> | undefined;
  clear() {
    this.cache.clear();
    this.bytes = 0;
  }
  get cached(): number {
    return this.cache.size;
  }
}

/** routes: search needs a session (the household or a guest; `who` throws for anyone else) since it spends this server's
 *  key. The file route is what an <img> loads (no session header): it only ever fetches KLIPY files (gifUrlOk), into RAM. */
export function registerGifs(app: FastifyInstance, gifs: PartyGifs, who: (req: FastifyRequest) => unknown): void {
  app.get<{ Querystring: { q?: string; page?: string } }>(API.partyGifs, async (req, reply) => {
    who(req);
    reply.header('cache-control', 'private, max-age=300');
    return gifs.search(String(req.query.q ?? ''), Number(req.query.page ?? 1));
  });
  app.get<{ Querystring: { u?: string } }>(API.partyGif, async (req, reply) => {
    const f = await gifs.file(String(req.query.u ?? ''));
    reply.header('content-type', f.type).header('cache-control', 'private, max-age=86400').header('x-content-type-options', 'nosniff');
    return reply.send(f.body);
  });
}
