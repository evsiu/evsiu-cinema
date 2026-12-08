// Speed pass (8 Dec 2026): big GET pages (guide, Home, Movies/Shows, service pages) are revalidated with the last ETag; an unchanged page is a 304
// answered from memory with the SAME object (no download, no JSON.parse, and the page cache's sameData() is a reference check).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('LiveSource: 304 memo for big pages', () => {
  let body = [{ id: 'jf-1', name: 'One', logo: { kind: 'url', url: '/api/img?src=x' }, programs: [] }];
  let etag = 'W/"a"';
  const seen: { url: string; inm?: string; cache?: string }[] = [];
  beforeEach(() => {
    seen.length = 0;
    const g = globalThis as unknown as Record<string, unknown>;
    g.window ??= globalThis;
    g.document ??= { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined, hidden: false };
    g.localStorage = mem();
    g.location = { href: 'http://tv.local/', origin: 'http://tv.local' };
    localStorage.setItem('evsiu.cinema.live.session', JSON.stringify('sess'));
    localStorage.setItem('evsiu.cinema.live.profile', JSON.stringify({ id: 'p1', name: 'E' }));
    g.fetch = vi.fn(async (url: string, init?: { headers?: Record<string, string>; cache?: string }) => {
      const inm = init?.headers?.['if-none-match'];
      seen.push({ url, inm, cache: init?.cache });
      if (!url.includes('/api/live')) return new Response('[]', { status: 200 });
      if (inm === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', etag } });
    });
  });

  it('an unchanged guide comes back as the same object; a changed one is parsed again', async () => {
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    const s = new LiveSource('');
    const a = await s.getLiveGuide({ hours: 24 });
    const b = await s.getLiveGuide({ hours: 24 });
    expect(b).toBe(a);
    const guide = seen.filter((x) => x.url.includes('/api/live'));
    expect(guide[0].inm).toBeUndefined();
    expect(guide[1]).toMatchObject({ inm: 'W/"a"', cache: 'no-store' });
    // another window is another URL: no If-None-Match borrowed from it
    await s.getLiveGuide({ hours: 6 });
    expect(seen.filter((x) => x.url.includes('/api/live')).at(-1)!.inm).toBeUndefined();
    body = [{ ...body[0], name: 'Renamed' }];
    etag = 'W/"b"';
    const c = await s.getLiveGuide({ hours: 24 });
    expect(c).not.toBe(a);
    expect(c[0].name).toBe('Renamed');
  });

  it('a packaged client (absolute base) still gets absolute /api/ links, parsed once', async () => {
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    const s = new LiveSource('http://nas:8473');
    const g = await s.getLiveGuide({ hours: 3 });
    expect((g[0].logo as { url: string }).url).toBe('http://nas:8473/api/img?src=x');
  });
});
