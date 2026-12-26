// A service that was down for a moment must not leave its mark for a day or a week (Edison, 26 Dec 2026: "every feature needs to work").
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TmdbLogos } from '../../server/src/images/logos';
import { Companions, type CompanionConfig } from '../../server/src/pipeline/companions';
import { SubtitleRequests } from '../../server/src/pipeline/subrequests';
import { StateDb } from '../../server/src/state';
import { SwrCache } from '../../shared/swr';
import { audioRequestNote, subtitleRequestNote } from '../../web/src/components/titleMenuLogic';

const refused = () => Promise.reject(new TypeError('fetch failed'));

describe('extra audio while a service is down', () => {
  const target = { itemId: 'abcdef0123456789', query: 'Film 2012', kind: 'movie' as const, file: '/media/f.mkv', stream: 'a:1', durationSec: 5214, has: ['eng'] };
  function rig() {
    const mount = mkdtempSync(join(tmpdir(), 'comp-out-'));
    const cfg: CompanionConfig = { enabled: true, prowlarr: { url: 'http://prowlarr:9696', apiKey: 'pk' }, altmount: { url: 'http://altmount:8080', apiKey: 'ak' }, mount, maxTries: 3, perDay: 20 };
    const down = { prowlarr: false, add: false, history: false };
    const kv = new Map<string, string>();
    const added: string[] = [];
    const fetchImpl = (async (url: string) => {
      const u = new URL(url);
      if (u.host === 'prowlarr:9696' && down.prowlarr) return refused();
      if (u.pathname === '/api/v1/search') return Response.json([{ title: 'Film.2012.FRENCH.1080p.BluRay-A', size: 2e9, downloadUrl: 'http://prowlarr:9696/1/download?link=a', protocol: 'usenet' }]);
      if (u.pathname.endsWith('/download')) return new Response('<nzb><file><segments><segment bytes="768000" number="1">a@b</segment></segments></file></nzb>');
      if (u.searchParams.get('mode') === 'addfile') {
        if (down.add) return refused();
        const name = u.searchParams.get('nzbname')!;
        added.push(name);
        mkdirSync(join(mount, 'complete', name), { recursive: true });
        writeFileSync(join(mount, 'complete', name, 'movie.mkv'), 'x');
        return Response.json({ status: true });
      }
      if (down.history) return refused();
      return Response.json({ history: { slots: added.map((n) => ({ name: n, status: 'Completed' })) } });
    }) as unknown as typeof fetch;
    const c = new Companions(cfg, {
      fetchImpl,
      kvAll: () => [...kv].map(([key, value]) => ({ key, value })),
      kvPut: (k, v) => void kv.set(k, v),
      probeAudio: async () => [{ stream: 'a:0', lang: 'fre' }, { stream: 'a:1', lang: 'eng' }],
      sync: async () => ({ ok: true, k: 1, c: 0, maxResidualMs: 1, agree: 8, probes: [], ms: 1 }) as never,
      sleep: async () => {},
    });
    return { c, down };
  }

  it('the search being down ends the request instead of leaving it "on its way" for ever, and asking again works', async () => {
    const { c, down } = rig();
    down.prowlarr = true;
    c.want(target, ['fr'], true);
    await vi.waitFor(() => expect(c.status(target.itemId, 'fr')).toMatchObject({ status: 'failed', canRetry: true, down: true }));
    down.prowlarr = false;
    c.want(target, ['fr'], true);
    await vi.waitFor(() => expect(c.status(target.itemId, 'fr').status).toBe('ready'));
  });

  it.each(['add', 'history'] as const)('storage that does not answer (%s) does not use up the copies', async (part) => {
    const { c, down } = rig();
    down[part] = true;
    c.want(target, ['fr'], true);
    await vi.waitFor(() => expect(c.status(target.itemId, 'fr').status).toBe('failed'));
    down[part] = false;
    c.want(target, ['fr'], true);
    await vi.waitFor(() => expect(c.status(target.itemId, 'fr').status).toBe('ready'));
  });

  it('a request cut short by a restart says "try again", not "no copy was found"', () => {
    const cfg: CompanionConfig = { enabled: true, prowlarr: { url: 'http://p', apiKey: 'k' }, altmount: { url: 'http://a', apiKey: 'k' }, mount: '/none', maxTries: 3, perDay: 20 };
    const c = new Companions(cfg, { fetchImpl: fetch, kvAll: () => [{ key: 'x|fr', value: JSON.stringify({ itemId: 'x', lang: 'fr', status: 'working', tries: 0, at: 1 }) }], kvPut: () => {} });
    expect(audioRequestNote('fr', c.status('x', 'fr') as never)).toMatch(/Try again/);
  });

  it('lining up a copy whose read never comes back is given up (one job at a time: it held every later one)', async () => {
    const { ffmpegDecode } = await import('../../server/src/playback/audiosync');
    const bin = join(mkdtempSync(join(tmpdir(), 'ff-')), 'ffmpeg');
    writeFileSync(bin, '#!/bin/sh\nexec sleep 60\n');
    chmodSync(bin, 0o755);
    const r = await Promise.race([ffmpegDecode(bin, 200)('/f', 'a:0', 0, 10, 1).then(() => 'read', () => 'given up'), new Promise((x) => setTimeout(() => x('still waiting'), 3000))]);
    expect(r).toBe('given up');
  });

  it('the languages found are asked again after a failed search', async () => {
    const { c, down } = rig();
    down.prowlarr = true;
    expect(await c.languagesFound('Film 2012', 'movie', 2012)).toEqual([]);
    down.prowlarr = false;
    expect(await c.languagesFound('Film 2012', 'movie', 2012)).toEqual(['fr']);
  });
});

describe('subtitles while the subtitle downloader is down', () => {
  const cfg = { bazarr: { url: 'http://bz', apiKey: 'b' }, radarr: { url: 'http://rd', apiKey: 'r' } };
  const t = { itemId: 'jf1', kind: 'movie' as const, tmdbId: '1' };
  function rig() {
    const s = { down: true, offersDown: false, got: false };
    const fetchImpl = (async (u: string, init?: RequestInit) => {
      if (u.startsWith('http://rd/')) return Response.json([{ id: 7 }]);
      if (s.down) return refused();
      if (u.includes('/api/providers/movies')) {
        if (s.offersDown) return refused();
        if (init?.method === 'POST') { s.got = true; return new Response(null, { status: 204 }); }
        return Response.json({ data: [{ language: 'sw', provider: 'x', subtitle: 'one', score: 90, forced: 'False', hearing_impaired: 'False' }] });
      }
      if (u.startsWith('http://bz/api/movies?')) return Response.json({ data: [{ subtitles: s.got ? [{ code2: 'sw', path: '/m/a.sw.srt' }] : [] }] });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    return { s, sr: new SubtitleRequests(cfg, { fetchImpl, sleep: async () => undefined }) };
  }

  it('asking again after it came back searches again the same day', async () => {
    const { s, sr } = rig();
    sr.request(t, 'sw');
    await vi.waitFor(() => expect(sr.status('jf1', 'sw').status).toBe('failed'));
    s.down = false;
    sr.request(t, 'sw');
    await vi.waitFor(() => expect(sr.status('jf1', 'sw').status).toBe('ready'));
  });

  it('subtitle sites that did not answer are not "no subtitle site has it"', async () => {
    const { s, sr } = rig();
    s.down = false;
    s.offersDown = true;
    sr.request(t, 'sw');
    await vi.waitFor(() => expect(sr.status('jf1', 'sw').status).toBe('failed'));
    const st = sr.status('jf1', 'sw');
    expect(st.why).not.toBe('no subtitle site has it');
    expect(subtitleRequestNote('sw', st)).toContain('aren’t answering');
    expect(audioRequestNote('sw', { status: 'failed', down: true })).toContain('Try again');
    s.offersDown = false;
    sr.request(t, 'sw');
    await vi.waitFor(() => expect(sr.status('jf1', 'sw').status).toBe('ready'));
  });

  it('the languages found are asked again after a failed answer', async () => {
    const { s, sr } = rig();
    expect(await sr.languagesFound(t)).toEqual([]);
    s.down = false;
    expect(await sr.languagesFound(t)).toEqual(['sw']);
  });
});

describe('title logos', () => {
  it('a failed second look (a title with no English logo) is asked again, not remembered as "no logo" for a week', async () => {
    let n = 0;
    const f = (async (u: string) => {
      if (u.includes('include_image_language')) return Response.json({ logos: [], backdrops: [] });
      return ++n === 1 ? new Response('busy', { status: 503 }) : Response.json({ logos: [{ file_path: '/es.png', iso_639_1: 'es', vote_count: 3, width: 500, height: 200 }] });
    }) as unknown as typeof fetch;
    const logos = new TmdbLogos(new StateDb(':memory:'), 't', 'http://tmdb.test/3', f);
    await logos.warm(['tmdb-movie-5'], 3000);
    expect(JSON.stringify(logos.peek('tmdb-movie-5') ?? null)).toContain('es.png');
  });
});

describe('lists read while an upstream service hiccups', () => {
  it('half a collection list (its second page failed) is asked again, not kept for six hours', async () => {
    const { CollectionsService } = await import('../../server/src/catalog/collections');
    let bad = true;
    const page = (n: number) => ({ page: n, totalPages: 50, results: Array.from({ length: 20 }, (_, i) => ({ id: n * 100 + i, mediaType: 'movie', title: `M${n}-${i}`, releaseDate: '2015-01-01', genreIds: [18], posterPath: '/p.jpg' })) });
    const read = async (p: { page: number }) => {
      if (p.page === 2 && bad) throw new Error('seerr 503');
      return page(p.page);
    };
    const svc = new CollectionsService({ discoverMovies: read, discoverTv: read } as never, null);
    const q = { kind: 'movie', sortBy: 'popularity.desc', region: 'US', page: 1 } as const;
    expect(await svc.backend.discover(q)).toHaveLength(20);
    bad = false;
    expect(await svc.backend.discover(q)).toHaveLength(40);
  });

  it('an incomplete answer is served, and read again soon instead of at the end of its hour', async () => {
    let now = 1_000_000_000;
    const c = new SwrCache(() => now);
    let n = 0;
    const load = async () => ++n;
    expect(await c.get('k', 3_600_000, load)).toBe(1);
    c.renewSoon('k', 3_600_000, 60_000);
    now += 59_000;
    expect(await c.get('k', 3_600_000, load)).toBe(1);
    expect(n).toBe(1);
    now += 2_000;
    expect(await c.get('k', 3_600_000, load)).toBe(1); // the copy it has, at once…
    await new Promise((r) => setTimeout(r, 0));
    expect(await c.get('k', 3_600_000, load)).toBe(2); // …and the new one next
  });

  it('related titles built while the request service was busy are read again soon, not empty for an hour', async () => {
    const { LiveCatalog } = await import('../../server/src/catalog/catalog');
    let now = 1_000_000_000;
    let bad = true;
    const cs = new Proxy({}, { get: () => async () => { if (bad) throw new Error('busy'); return { id: 1, genres: [], keywords: [], results: [{ id: 9, title: 'Kin', releaseDate: '2015-01-01', genreIds: [18], voteCount: 900, posterPath: '/p.jpg' }], totalResults: 1 }; } });
    const self = { cs, cache: new SwrCache(() => now) };
    const ask = () => (LiveCatalog.prototype as unknown as { relatedHits: (k: string, id: number) => Promise<unknown[]> }).relatedHits.call(self, 'movie', 1);
    expect(await ask()).toEqual([]);
    bad = false;
    now += 61_000;
    await ask();
    await new Promise((r) => setTimeout(r, 5));
    expect((await ask()).length).toBeGreaterThan(0);
  });

  it('Skip Intro marks: a failed read is asked again at the next Play', async () => {
    const { JellyfinAdapter } = await import('../../server/src/upstream/jellyfin');
    let bad = true;
    const srv = createServer((_q, r) => {
      if (bad) return void r.writeHead(503).end();
      r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ Items: [{ Id: 'a', ItemId: 'ep', Type: 'Intro', StartTicks: 0, EndTicks: 9e8 }], TotalRecordCount: 1, StartIndex: 0 }));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const jf = new JellyfinAdapter({ jellyfinUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, deviceId: 'dev', version: '1' } as never);
      expect(await jf.segments('t', 'ep')).toEqual([]);
      bad = false;
      expect(await jf.segments('t', 'ep')).toHaveLength(1);
    } finally {
      srv.close();
    }
  });
});
