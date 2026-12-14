import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Companions, rankCandidates, releaseLanguages, wantedLanguages, type AudioStreamInfo, type CompanionConfig } from '../../server/src/pipeline/companions';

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
      if (u.pathname.endsWith('/download')) return new Response('<nzb><file><segments><segment bytes="768000" number="1">a@b</segment></segments></file></nzb>');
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
        probeAudio: async (_f: string): Promise<AudioStreamInfo[]> => [{ stream: 'a:0', lang: 'fre' }, { stream: 'a:1', lang: 'eng' }],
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
    expect(r).toMatchObject({ status: 'ready', stream: 'a:0', k: 1, c: 0.925, release: 'Frankenweenie.2012.MULTi.1080p.BluRay-LOST', tries: 1 }); // the taken-down copy used no try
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

  it('a copy whose dub is weaker than the library track is refused (no quality loss); the best track in that language is used', async () => {
    const x = deps();
    let synced = 0;
    x.d.sync = (async () => (synced++, { ok: true, k: 1, c: 0, maxResidualMs: 1, agree: 8, probes: [], ms: 1 })) as typeof x.d.sync;
    x.d.probeAudio = (async (f: string) =>
      f === target.file
        ? [{ stream: 'a:0', lang: 'eng', codec: 'truehd', channels: 8 }, { stream: 'a:1', lang: 'eng', codec: 'eac3', channels: 6 }]
        : f.includes('-fr-1')
          ? [{ stream: 'a:0', lang: 'fre', codec: 'aac', channels: 2 }]
          : [{ stream: 'a:0', lang: 'fre', codec: 'aac', channels: 2 }, { stream: 'a:1', lang: 'fre', codec: 'eac3', channels: 6 }]) as typeof x.d.probeAudio;
    const r = await new Companions(cfg, x.d).run({ ...target, itemId: 'qqqq00000000bbbb' }, 'fr');
    expect(r).toMatchObject({ status: 'ready', stream: 'a:1' });
    expect(synced).toBe(1); // the stereo-AAC-only copy never got to the line-up step
  });

  it('an indexer error page instead of an NZB is skipped without an import or a try', async () => {
    const x = deps();
    const f = x.d.fetchImpl;
    x.d.fetchImpl = (async (url: string, init?: RequestInit) => (String(url).includes('link=a') ? new Response('<error code="429" description="Request limit reached"/>') : f(url, init as never))) as typeof fetch;
    const r = await new Companions(cfg, x.d).run({ ...target, itemId: 'nnnn00000000cccc' }, 'fr');
    expect(x.added).toEqual(['evsiu-companion-nnnn00000000-fr-2']);
    expect(r).toMatchObject({ status: 'ready', tries: 1 });
  });

  it('cinema recordings, screeners and TRaSH low-quality groups are never candidates', async () => {
    expect(rankCandidates([
      { title: 'wildwood.2026.1080p.multi.cam.x264-dks', size: 2e9, downloadUrl: 'x' },
      { title: 'Film.2026.FRENCH.HDTS.x264-A', size: 2e9, downloadUrl: 'x' },
      { title: 'Film.2026.FRENCH.DVDSCR.x264-A', size: 2e9, downloadUrl: 'x' },
      { title: 'Film.2026.FRENCH.1080p.WEB.DDP5.1-OK', size: 3e9, downloadUrl: 'x' },
    ], 'fr').map((c) => c.title)).toEqual(['Film.2026.FRENCH.1080p.WEB.DDP5.1-OK']);
    const x = deps();
    const c = new Companions(cfg, x.d);
    c.setLowQuality(async (_k: string, title: string) => title.endsWith('-TMB'));
    const r = await c.run({ ...target, itemId: 'llll00000000dddd' }, 'fr');
    expect(x.added).toEqual(['evsiu-companion-llll00000000-fr-1']);
    expect(r).toMatchObject({ status: 'ready', release: 'Frankenweenie.2012.MULTi.1080p.BluRay-LOST' });
  });

  it('a copy named with another year is another title', () => {
    const l = [
      { title: 'The.Twilight.Zone.2019.S01E01.MULTi.720p.WEB.H264-CiELOS', size: 1e9, downloadUrl: 'x' },
      { title: 'The.Twilight.Zone.S01E01.SPANISH.DVDRip.x264-A', size: 1e9, downloadUrl: 'x' },
      { title: 'The.Twilight.Zone.1959.S01E01.SPANISH.1080p.BluRay-B', size: 3e9, downloadUrl: 'x' },
    ];
    expect(rankCandidates(l, 'es', 1959).map((c) => c.title)).toEqual(['The.Twilight.Zone.S01E01.SPANISH.DVDRip.x264-A', 'The.Twilight.Zone.1959.S01E01.SPANISH.1080p.BluRay-B']);
    expect(rankCandidates(l, 'es')).toHaveLength(3);
  });

  it('DUAL (two tracks, language unnamed) is tried after MULTi', () => {
    expect(rankCandidates([
      { title: 'Tokyo.Godfathers.2003.1080p.HMAX.WEB-DL.DD2.0.H.264.DUAL-alfaHD', size: 2e9, downloadUrl: 'x' },
      { title: 'Tokyo.Godfathers.2003.MULTi.1080p.BluRay.x264-AC3', size: 8e9, downloadUrl: 'x' },
    ], 'fr').map((c) => c.title)).toEqual(['Tokyo.Godfathers.2003.MULTi.1080p.BluRay.x264-AC3', 'Tokyo.Godfathers.2003.1080p.HMAX.WEB-DL.DD2.0.H.264.DUAL-alfaHD']);
  });

  it('lines up on the copy\'s track in our language when it has one (same mix), and keeps the wanted track', async () => {
    const x = deps();
    const asked: string[] = [];
    x.d.sync = (async (_a: unknown, b: { stream: string }) => (asked.push(b.stream), { ok: true, k: 1, c: 0.5, maxResidualMs: 1, agree: 8, probes: [], ms: 1 })) as unknown as typeof x.d.sync;
    x.d.probeAudio = (async (f: string) => (f === target.file ? [{ stream: 'a:0', lang: 'fre' }, { stream: 'a:1', lang: 'eng', codec: 'eac3', channels: 6 }] : [{ stream: 'a:0', lang: 'fre', codec: 'ac3', channels: 6 }, { stream: 'a:1', lang: 'eng', codec: 'ac3', channels: 6 }])) as typeof x.d.probeAudio;
    const r = await new Companions(cfg, x.d).run({ ...target, itemId: 'vvvv00000000eeee' }, 'fr');
    expect(asked).toEqual(['a:1']);
    expect(r).toMatchObject({ status: 'ready', stream: 'a:0', c: 0.5 });
  });

  it('names: the audio a release claims', async () => {
    const { nameAudioClass } = await import('../../server/src/pipeline/companions');
    expect(nameAudioClass('Dune.2021.SPANISH.2160p.UHD.BluRay.TrueHD.Atmos-X')).toBe(3);
    expect(nameAudioClass('Dune.2021.FRENCH.1080p.WEB-DL.DDP5.1-X')).toBe(2);
    expect(nameAudioClass('Dune.2021.FRENCH.720p.WEBRip.AAC2.0-X')).toBe(1);
    expect(nameAudioClass('Dune.2021.FRENCH.BDRip-X')).toBe(2);
  });

  it('a request from the "..." menu goes ahead of the sweep, and its state can be read', async () => {
    const x = deps();
    const c = new Companions({ ...cfg, perDay: 0 }, x.d); // nothing runs: only the queue order is checked
    expect(c.status('a1', 'fr')).toEqual({ status: 'none' });
    c.want({ ...target, itemId: 'a1' }, ['fr']);
    c.want({ ...target, itemId: 'a2' }, ['fr']);
    c.want({ ...target, itemId: 'a3' }, ['es'], true);
    c.want({ ...target, itemId: 'a2' }, ['fr'], true);
    await new Promise((r) => setTimeout(r, 10));
    expect((c as unknown as { queue: { t: { itemId: string } }[] }).queue.map((q) => q.t.itemId)).toEqual(['a3', 'a2', 'a1']);
    expect(c.status('a2', 'fr')).toEqual({ status: 'queued' });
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

describe('audio stream facts without ffprobe (the app image has ffmpeg only)', () => {
  it('reads language, codec and channels from ffmpeg -i', async () => {
    const { parseFfmpegAudio } = await import('../../server/src/pipeline/companions');
    const e = `Input #0, matroska,webm, from 'x.mkv':
  Stream #0:0: Video: hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160, SAR 1:1 DAR 16:9, 23.98 fps (default)
  Stream #0:1(eng): Audio: truehd, 48000 Hz, 7.1, s32 (24 bit) (default)
  Stream #0:2(spa): Audio: eac3, 48000 Hz, 5.1(side), fltp, 640 kb/s
  Stream #0:3[0x1100](fre): Audio: ac3 (AC-3 / 0x332D4341), 48000 Hz, stereo, fltp, 192 kb/s
  Stream #0:4(eng): Subtitle: subrip`;
    expect(parseFfmpegAudio(e)).toEqual([
      { stream: 'a:0', lang: 'eng', codec: 'truehd', channels: 8 },
      { stream: 'a:1', lang: 'spa', codec: 'eac3', channels: 6 },
      { stream: 'a:2', lang: 'fre', codec: 'ac3', channels: 2 },
    ]);
  });
  it('a companion track must be as good as the one it stands in for', async () => {
    const { goodEnough } = await import('../../server/src/pipeline/companions');
    expect(goodEnough({ codec: 'eac3', channels: 6 }, { codec: 'truehd', channels: 8 })).toBe(true);
    expect(goodEnough({ codec: 'aac', channels: 2 }, { codec: 'eac3', channels: 6 })).toBe(false);
    expect(goodEnough({ codec: 'aac', channels: 6 }, { codec: 'eac3', channels: 6 })).toBe(false);
    expect(goodEnough({ codec: 'ac3', channels: 6 }, { codec: 'eac3', channels: 6 })).toBe(true);
    expect(goodEnough({ codec: 'aac', channels: 2 }, { codec: 'aac', channels: 2 })).toBe(true);
    // Hard Boiled (live 14 Dec): the English dub exists only as a lossless mono mix; a 2.0 AAC copy is not enough against a DTS track
    expect(goodEnough({ codec: 'flac', channels: 1 }, { codec: 'dts', channels: 2 })).toBe(true);
    expect(goodEnough({ codec: 'aac', channels: 2 }, { codec: 'dts', channels: 2 })).toBe(false);
  });
});
