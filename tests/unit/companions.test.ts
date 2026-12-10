import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Companions, rankCandidates, releaseLanguages, wantedLanguages, type CompanionConfig } from '../../server/src/pipeline/companions';

describe('which releases can give a language', () => {
  it('languages from release names', () => {
    expect(releaseLanguages('Frankenweenie.2012.FRENCH.BDRip.XviD.AC3-TMB').langs).toEqual(['fr']);
    expect(releaseLanguages('Frankenweenie.2012.MULTi.1080p.BluRay.x264-LOST')).toEqual({ langs: [], multi: true });
    expect(releaseLanguages('Film.2012.German.DL.1080p.BluRay.x264-GRP').langs).toEqual(['de']);
    expect(releaseLanguages('Film.2012.1080p.WEB-DL.DD5.1.H.264-GRP').langs).toEqual([]);
    expect(releaseLanguages('Film 2012 TRUEFRENCH 720p').langs).toEqual(['fr']);
  });

  it('named language first, then MULTi; smaller first; no hardsubs or tiny files', () => {
    const r = rankCandidates(
      [
        { title: 'Film.2012.MULTi.1080p.BluRay-A', size: 8e9, downloadUrl: 'u1' },
        { title: 'Film.2012.FRENCH.1080p.BluRay-B', size: 9e9, downloadUrl: 'u2' },
        { title: 'Film.2012.FRENCH.720p-C', size: 2e9, downloadUrl: 'u3' },
        { title: 'Film.2012.FRENCH.HC.720p-D', size: 1e9, downloadUrl: 'u4' },
        { title: 'Film.2012.GERMAN.720p-E', size: 1e9, downloadUrl: 'u5' },
        { title: 'Film.2012.FRENCH.sample-F', size: 5e6, downloadUrl: 'u6' },
      ],
      'fr',
    );
    expect(r.map((x) => x.downloadUrl)).toEqual(['u3', 'u2', 'u1']);
  });

  it('the profiles\' extra audio languages', () => {
    expect(wantedLanguages(['{"extraAudioLangs":["fr","es-419"]}', '{"extraAudioLangs":["FR","x;rm"]}', 'not json', '{}'])).toEqual(['fr', 'es-419']);
  });
});

describe('fetching a companion', () => {
  const mount = mkdtempSync(join(tmpdir(), 'comp-'));
  const cfg: CompanionConfig = { enabled: true, prowlarr: { url: 'http://prowlarr:9696', apiKey: 'pk' }, altmount: { url: 'http://altmount:8080', apiKey: 'ak' }, mount, maxTries: 3, perDay: 20 };
  const target = { itemId: 'abcdef0123456789', query: 'Frankenweenie 2012', kind: 'movie' as const, file: '/media/f.mkv', stream: 'a:1', durationSec: 5214, has: ['eng'] };

  function deps(o: { broken?: string[]; syncOk?: (file: string) => boolean } = {}) {
    const kv = new Map<string, string>();
    const added: string[] = [];
    const fetchImpl = (async (url: string, init?: { body?: FormData }) => {
      const u = new URL(url);
      if (u.pathname === '/api/v1/search')
        return Response.json([
          { title: 'Frankenweenie.2012.FRENCH.BDRip-TMB', size: 1.5e9, downloadUrl: 'http://127.0.0.1:9696/1/download?apikey=x&link=a', protocol: 'usenet' },
          { title: 'Frankenweenie.2012.MULTi.1080p.BluRay-LOST', size: 8e9, downloadUrl: 'http://127.0.0.1:9696/1/download?apikey=x&link=b', protocol: 'usenet' },
          { title: 'Frankenweenie.2012.FRENCH.1080p-T', size: 2e9, downloadUrl: 'magnet:?x', protocol: 'torrent' },
        ]);
      if (u.pathname.endsWith('/download')) return new Response('<nzb/>');
      if (u.searchParams.get('mode') === 'addfile') {
        const name = u.searchParams.get('nzbname')!;
        added.push(name);
        expect(u.searchParams.get('cat')).toBe('Default');
        expect(init?.body).toBeInstanceOf(FormData);
        if (!o.broken?.some((b) => name.endsWith(b))) {
          mkdirSync(join(mount, 'complete', name), { recursive: true });
          writeFileSync(join(mount, 'complete', name, 'movie.mkv'), 'x');
        }
        return Response.json({ status: true });
      }
      if (u.searchParams.get('mode') === 'history')
        return Response.json({ history: { slots: added.map((n) => ({ name: n, status: o.broken?.some((b) => n.endsWith(b)) ? 'Failed' : 'Completed', fail_message: 'missing articles' })) } });
      return new Response('no', { status: 404 });
    }) as unknown as typeof fetch;
    return {
      added,
      kv,
      d: {
        fetchImpl,
        kvAll: () => [...kv].map(([key, value]) => ({ key, value })),
        kvPut: (k: string, v: string) => void kv.set(k, v),
        probeAudio: async () => [{ stream: 'a:0', lang: 'fre' }, { stream: 'a:1', lang: 'eng' }],
        sync: async (_a: unknown, b: { file: string }) => ({ ok: o.syncOk ? o.syncOk(b.file) : true, k: 1, c: 0.925, maxResidualMs: 1, agree: 7, probes: [], ms: 1 }),
        sleep: async () => {},
      },
    };
  }

  it('a broken upload is skipped; the next copy is added to Default, confirmed French, lined up and kept', async () => {
    const x = deps({ broken: ['-1'] });
    const c = new Companions(cfg, x.d);
    const r = await c.run(target, 'fr');
    expect(x.added).toEqual(['evsiu-companion-abcdef012345-fr-1', 'evsiu-companion-abcdef012345-fr-2']);
    expect(r).toMatchObject({ status: 'ready', stream: 'a:0', k: 1, c: 0.925, release: 'Frankenweenie.2012.MULTi.1080p.BluRay-LOST' });
    expect(r.path).toBe(join(mount, 'complete', 'evsiu-companion-abcdef012345-fr-2', 'movie.mkv'));
    // kept across restarts
    expect(new Companions(cfg, x.d).of('abcdef0123456789')).toHaveLength(1);
  });

  it('a copy that does not line up is refused', async () => {
    const x = deps({ syncOk: () => false });
    const r = await new Companions(cfg, x.d).run({ ...target, itemId: 'zzzz00000000aaaa' }, 'fr');
    expect(r.status).toBe('failed');
    expect(r.tries).toBe(2);
  });

  it('a language the file already has is never fetched', async () => {
    const x = deps();
    const c = new Companions(cfg, x.d);
    c.want({ ...target, itemId: 'yyyy', has: ['eng', 'fre'] }, ['fr']);
    await new Promise((r) => setTimeout(r, 10));
    expect(x.added).toEqual([]);
  });
});

describe('companion read on the sidecar', () => {
  it('maps library time onto the second copy (offset, PAL speed, lead-in)', async () => {
    const { companionRead, ffmpegArgs } = await import('../../server/src/playback/audiohls');
    expect(companionRead(600, { k: 1, c: 0.925 })).toEqual({ seek: 600.925, tempo: 1, delaySec: 0 });
    const pal = companionRead(100, { k: 25 / 23.976, c: 0 });
    expect(pal.seek).toBeCloseTo(104.27, 2);
    expect(companionRead(0, { k: 1, c: -2 })).toEqual({ seek: 0, tempo: 1, delaySec: 2 });
    const a = ffmpegArgs('/m/b.mkv', 1, 0, '/tmp/x', 0, 'aac', 2, 6, { k: 25 / 23.976, c: -1.5 });
    expect(a[a.indexOf('-ss') + 1]).toBe('0.000');
    const af = a[a.indexOf('-af') + 1];
    expect(af).toMatch(/^atempo=1\.0427\d+,adelay=1439:all=1,/);
    const plain = ffmpegArgs('/m/a.mkv', 1, 10, '/tmp/x', 0, 'aac', 2, 6);
    expect(plain[plain.indexOf('-af') + 1]).not.toMatch(/atempo|adelay/);
  });
  it('reads the one-language setting and the list', async () => {
    const { wantedLanguages } = await import('../../server/src/pipeline/companions');
    expect(wantedLanguages([JSON.stringify({ extraAudioLang: 'fr' }), JSON.stringify({ extraAudioLang: 'off' }), JSON.stringify({ extraAudioLangs: ['zh-yue', 'fr'] })]).sort()).toEqual(['fr', 'zh-yue']);
  });
});
