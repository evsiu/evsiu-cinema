// Spotnet listings read from Usenet (spotnet.ts). 15 Dec 2026, Clayface: every NZBgeek copy was taken down while a working 2160p re-post was
// listed on Spotnet; nothing in the app could see it. These cover the decode (escape + raw deflate), the listing parse, the title matching,
// the filters (subtitle-only / erotica / book spots), and that a Spotnet hit never costs indexer budget.
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { SPOTNET_INDEXER, SpotnetIndex, spotJunk, decodeSpotNzb, parseOverview, parseSpotHead, prefilterWords, spotIdOfKey, spotKey, spotTitle, spotnetConfigFromEnv, unspecial, type SpotSource } from '../../server/src/usenet/spotnet';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { ReleaseTriage, triageConfigFromEnv } from '../../server/src/pipeline/release-triage';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import type { ArticleSource } from '../../server/src/usenet/nntp';
import { buildNzb } from './nntp-fakes';

/** Spotnet's escape, the inverse of unspecial() */
const special = (b: Buffer): string => {
  let s = '';
  for (const c of b) s += c === 0x3d ? '=D' : c === 0x0a ? '=C' : c === 0x0d ? '=B' : c === 0x00 ? '=A' : String.fromCharCode(c);
  return s;
};
/** post a compressed NZB the way a spot does: escaped, then cut into lines (and, for the bigger ones, into several articles) */
const postNzb = (xml: string, parts = 1): Buffer[] => {
  const esc = special(deflateRawSync(Buffer.from(xml, 'utf8')));
  const out: Buffer[] = [];
  const n = Math.ceil(esc.length / parts);
  for (let i = 0; i < parts; i++) out.push(Buffer.from((esc.slice(i * n, (i + 1) * n).match(/.{1,128}/gs) ?? []).join('\r\n'), 'latin1'));
  return out;
};

const xmlHead = (o: { title: string; cat?: string; z?: number; size?: number; segs: string[] }): string => {
  const xml = `<Spotnet><Posting><Key>7</Key><Created>1797000000</Created><Poster>Bart</Poster><Tag>Bart</Tag><Title>${o.title.replace(/&/g, '&amp;')}</Title><Category>${o.cat ?? '01'}<Sub>01a09</Sub><Sub>01b04</Sub>${o.z !== undefined ? `<Sub>01z0${o.z}</Sub>` : ''}</Category>${o.size ? `<Size>${o.size}</Size>` : ''}<NZB>${o.segs.map((s) => `<Segment>${s}</Segment>`).join('')}</NZB></Posting></Spotnet>`;
  // folded over several X-XML lines, as posted (900 characters a line)
  const lines = xml.match(/.{1,900}/g)!.map((p) => `X-XML: ${p}`);
  return ['Path: news', 'From: Bart <key@spot.net>', `Subject: ${o.title} | Bart`, ...lines, 'Message-ID: <x@spot.net>'].join('\n');
};

describe('Spotnet decode', () => {
  it('undoes the escape in one pass (=C \\n, =B \\r, =A \\0, =D =) and leaves other bytes alone', () => {
    expect(unspecial(Buffer.from('a=Cb=Bc=Ad=De=Xf', 'latin1'))).toEqual(Buffer.from('a\nb\rc\0d=e=Xf', 'latin1'));
    expect(unspecial(Buffer.from('=DC', 'latin1')).toString('latin1')).toBe('=C');
  });
  it('turns the posted bodies back into the NZB (line breaks are transport only, several articles join)', () => {
    const nzb = buildNzb('clayface', [{ name: 'Clayface.2026.2160p.iT.WEB-DL.DV.HDR10+.H.265-KyoGo.mkv', segments: 400 }]).xml;
    expect(decodeSpotNzb(postNzb(nzb, 1))).toBe(nzb);
    expect(decodeSpotNzb(postNzb(nzb, 3))).toBe(nzb);
  });
  it('a download key round-trips to the message-id and refuses anything else', () => {
    const id = 'rh8DFK0FGvqxYxiuxzMFdKGn@spot.net';
    expect(spotIdOfKey(spotKey(id))).toBe(id);
    expect(spotIdOfKey('../../etc')).toBeNull();
    expect(spotIdOfKey(Buffer.from('a b@x\r\nQUIT').toString('base64url'))).toBeNull();
  });
});

describe('Spotnet listing parse', () => {
  it('reads an overview line: the poster suffix is dropped, entities and encoded words decoded', () => {
    const r = parseOverview(['4464951', 'Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-KyoGo | Bart', 'Bart <k@spot.net>', 'Sun, 13 Dec 2026 10:00:00 GMT', '<abc@spot.net>', '', '5685', '26'].join('\t'))!;
    expect(r).toMatchObject({ num: 4464951, id: 'abc@spot.net', title: 'Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-KyoGo' });
    expect(r.at).toBe(Date.parse('2026-12-13T10:00:00Z') / 1000);
    expect(spotTitle('Tom &amp; Jerry (2021) | x')).toBe('Tom & Jerry (2021)');
    expect(spotTitle('=?UTF-8?B?QW3DqWxpZQ==?= 2001 1080p | p')).toBe('Amélie 2001 1080p');
    expect(parseOverview('1\tno id\tx\tdate\tnot an id\t')).toBeNull();
  });
  it('reads the folded X-XML: title, category, kind, size and the NZB segments', () => {
    const h = parseSpotHead(xmlHead({ title: 'Clayface.2026.2160p-KyoGo', z: 0, size: 14_000_000_000, segs: ['a@spot.net', 'b@spot.net'] }))!;
    expect(h).toMatchObject({ title: 'Clayface.2026.2160p-KyoGo', category: '01', kindZ: 0, size: 14_000_000_000, segments: ['a@spot.net', 'b@spot.net'], poster: 'Bart' });
    expect(parseSpotHead('Subject: x\nFrom: y')).toBeNull();
  });
  it('drops listings no profile takes before reading their HEAD (live titles, 15 Dec 2026)', () => {
    const junk = [
      'Street.Fighter.2026.1080p.TS.x.264-GP-M-NLsubs', 'Avatar Fire and Ash (2025) 1080p TELESYNC H264-SyncUP NL SUBS', 'Avatar.Fire.and.Ash.2025.TS2DVD DVD 5 Nl SubS',
      'The Odyssey (2026) Complete Blu-Ray AVC DTS-HD 5.1 (BD50) - NL-RetailSub', 'Wicked.For.Good.2025.COMPLETE.UHD.BLURAY-DOUHD', 'Superman 2025 WEB2DVD DVD 5 Nl SubS Retail',
      'Dune: Part Two (2023) 2160p 4k UHD Rife 60fps AI-Enhanced Dolby True-HD Atmos', 'Zootopia.2.2025.3D.DSNP.ReEncoded.1080p.MVC.Dolby.Atmos.7.1.mjj',
      'Mission Impossible The Final Reckoning (2025) BONUS DISK Complete Blu-Ray AVC Dolby 2.0 BD25 - NL-RetailSub', 'The Odyssey (2026) Special Features Complete Blu-Ray AVC Dolby Digital Audio 2.0 (BD50) - NL-RetailSub',
      'Some.Film.2025.HDCAM.x264-GRP', 'Some.Film.2025.1080p.Upscaled.WEB-DL-GRP',
    ];
    const good = [
      'Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-KyoGo', 'Dune.Part.Two.2024.UHD.BluRay.2160p.TrueHD.Atmos.7.1.DV.HEVC.REMUX-FraMeSToR', 'Project.Hail.Mary.2026.2160p.UHD.BluRay.H265-GAZPROM',
      'Spider-Man.Brand.New.Day.2026.Hybrid.1080p.BluRay.x264-BRUTE', 'Toy.Story.5.2026.BluRay.1080p.ReMuX.AVC.DTS-HD.MA.7.1-RFX', 'Alien.1979.Directors.Cut.BluRay.Remux.1080p.AVC.DTS-HD.MA.5.1-ILHM',
      'Superman (2025) 2160p DV HDR WEB-DL DDP5.1 Atmos HEVC NL-RetailSub-KaPPa', 'Fallout.S02E01.2025.The.Innovator.2160p.AMZN.WEB-DL.DDP5.1.Atmos.DV.HDR-H.265-GP-TV-NLsubs', 'Wonka.2023.2160p.UHD.BluRay.REMUX.HEVC.HDR10.10bit.TrueHD.7.1.Multi.PT-BR-GuyZo',
    ];
    expect(junk.filter((t) => !spotJunk(t))).toEqual([]);
    expect(good.filter((t) => spotJunk(t))).toEqual([]);
  });

  it('prefilters on the longest word of each name', () => {
    expect(prefilterWords(['The Lord of the Rings', 'Clayface'])).toEqual(['rings', 'clayface']);
    expect(prefilterWords(['Dune: Part Two'])).toEqual(['dune']);
    expect(prefilterWords(['Amélie'])).toEqual(['amelie']);
  });
});

function world(spots: { id: string; subject: string; at?: string; head?: string | null; body?: Buffer[] }[]) {
  const ov = spots.map((s, i) => [String(1000 + i), s.subject, 'p <k@spot.net>', s.at ?? 'Sun, 13 Dec 2026 10:00:00 GMT', `<${s.id}>`, '', '5000', '26'].join('\t'));
  const bodies = new Map<string, Buffer>();
  const heads = new Map<string, string | null>();
  for (const s of spots) {
    heads.set(s.id, s.head ?? null);
    s.body?.forEach((b, k) => bodies.set(`${s.id}#${k}`, b));
  }
  const calls = { overview: 0, head: 0, body: 0 };
  const src: SpotSource = {
    overview: async (_g, from, to) => {
      calls.overview++;
      const lines = from === undefined ? [] : ov.filter((l) => { const n = Number(l.split('\t')[0]); return n >= from && n <= to!; });
      return { low: 1000, high: 1000 + spots.length - 1, lines };
    },
    head: async (id) => { calls.head++; const h = heads.get(id); return h ? { state: 'present', data: Buffer.from(h) } : { state: 'missing' }; },
    body: async (id) => { calls.body++; const b = bodies.get(id); return b ? { state: 'present', data: b } : { state: 'missing' }; },
  };
  const cfg = { ...spotnetConfigFromEnv({ NNTP_HOST: 'news', ARR_WEBHOOK_TOKEN: 'tok', NAS_IP: '10.0.0.2' }), file: undefined };
  const idx = new SpotnetIndex(cfg, { src });
  return { idx, calls };
}

const NZB = buildNzb('kyogo', [{ name: 'Clayface.2026.2160p.iT.WEB-DL.DV.HDR10+.H.265-KyoGo.mkv', segments: 300 }]).xml;
const segIds = ['n1@spot.net', 'n2@spot.net'];
const kyogo = { id: 'kyogo@spot.net', subject: 'Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-KyoGo | Bart', head: xmlHead({ title: 'Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-KyoGo', z: 0, size: 14e9, segs: segIds }), body: undefined as Buffer[] | undefined };
const posted = postNzb(NZB, 2);
const spotsWith = () => {
  const bodies = new Map<string, Buffer>([[segIds[0]!, posted[0]!], [segIds[1]!, posted[1]!]]);
  return bodies;
};

describe('Spotnet index', () => {
  const spots = [
    kyogo,
    { id: 'srt@spot.net', subject: 'Clayface (2026) | subs', head: xmlHead({ title: 'Clayface (2026)', z: 0, size: 90_000, segs: ['s@spot.net'] }) },
    { id: 'ero@spot.net', subject: 'Clayface 2026 1080p parody | x', head: xmlHead({ title: 'Clayface 2026 1080p parody', z: 3, size: 3e9, segs: ['e@spot.net'] }) },
    { id: 'music@spot.net', subject: 'Clayface 2026 1080p OST | x', head: xmlHead({ title: 'Clayface 2026 1080p OST', cat: '02', size: 3e9, segs: ['m@spot.net'] }) },
    { id: 'other@spot.net', subject: 'Wicked.2024.2160p.WEB-DL-X | y', head: xmlHead({ title: 'Wicked.2024.2160p.WEB-DL-X', z: 0, size: 2e10, segs: ['w@spot.net'] }) },
    { id: 'ep@spot.net', subject: 'Severance.S02E03.1080p.WEB.h264-ETHEL | z', head: xmlHead({ title: 'Severance.S02E03.1080p.WEB.h264-ETHEL', z: 1, size: 2e9, segs: ['v@spot.net'] }) },
  ];

  it('backfills, matches a film by name + year and keeps only real video spots', async () => {
    const { idx, calls } = world(spots);
    await idx.refresh(true);
    expect(idx.size).toBe(spots.length);
    const hits = await idx.search({ kind: 'movie', tmdbId: 1, title: 'Clayface', year: 2026 });
    expect(hits.map((h) => h.title)).toEqual(['Clayface.2026.2160p.iT.WEB-DL.DDP5.1.Atmos.DV.HDR10+.H.265-KyoGo']);
    expect(hits[0]).toMatchObject({ indexer: SPOTNET_INDEXER, guid: 'spotnet:kyogo@spot.net', size: 14e9, source: 'prowlarr' });
    expect(idx.owns(hits[0]!.downloadUrl)).toBe(true);
    expect(hits[0]!.downloadUrl).toMatch(/^http:\/\/10\.0\.0\.2:8473\/api\/hooks\/nzb-spot\/[A-Za-z0-9_-]+\.nzb\?token=tok$/);
    // the subtitle-only, erotica and soundtrack spots were looked at once and are cached
    const heads = calls.head;
    await idx.search({ kind: 'movie', tmdbId: 1, title: 'Clayface', year: 2026 });
    expect(calls.head).toBe(heads);
  });

  it('matches an episode by show name and SxxEyy, never another episode or show', async () => {
    const { idx } = world(spots);
    await idx.refresh(true);
    expect((await idx.search({ kind: 'tv', tvdbId: 3, season: 2, episode: 3, names: ['Severance'] })).map((h) => h.title)).toEqual(['Severance.S02E03.1080p.WEB.h264-ETHEL']);
    expect(await idx.search({ kind: 'tv', tvdbId: 3, season: 2, episode: 4, names: ['Severance'] })).toEqual([]);
    expect(await idx.search({ kind: 'tv', tvdbId: 3, season: 2, episode: 3, names: ['Silo'] })).toEqual([]);
  });

  it('reads only what is new on a refresh', async () => {
    const { idx, calls } = world(spots);
    await idx.refresh(true);
    const n = calls.overview;
    await idx.refresh();
    expect(calls.overview).toBe(n + 1); // the GROUP only: nothing new
  });

  it('tells the re-post watch about spots that arrive after the first read, and matches within just those', async () => {
    const w = world(spots);
    await w.idx.refresh(true);
    const seen: string[][] = [];
    w.idx.onNew((rows) => seen.push(rows.map((r) => r.title)));
    const src = (w.idx as unknown as { d: { src: SpotSource } }).d.src;
    const old = src.overview;
    src.overview = async (g, from, to) => {
      const r = await old(g, from, to);
      const line = ['2000', 'Street.Fighter.2026.2160p.WEB-DL.DV-REPOST | p', 'p <k@spot.net>', 'Mon, 14 Dec 2026 10:00:00 GMT', '<sf@spot.net>', '', '1', '1'].join('\t');
      return { low: r.low, high: 2000, lines: from === undefined ? [] : [...r.lines, line].filter((l) => { const n = Number(l.split('\t')[0]); return n >= from && n <= to!; }) };
    };
    await w.idx.refresh();
    expect(seen).toEqual([['Street.Fighter.2026.2160p.WEB-DL.DV-REPOST']]);
    const fresh = w.idx.matches({ kind: 'movie', title: 'Street Fighter', year: 2026 }).slice(0, 1);
    expect(w.idx.matches({ kind: 'movie', title: 'Street Fighter', year: 2026 }, fresh).map((r) => r.id)).toEqual(['sf@spot.net']);
    expect(w.idx.matches({ kind: 'movie', title: 'Clayface', year: 2026 }, fresh)).toEqual([]);
  });

  it('a big backfill is read in chunks two at a time, newest first; a failed read changes nothing and the next one has no doubles', async () => {
    const N = 205_000; // more than one spread call can take (150,000 overflowed live)
    const line = (n: number) => [String(n), `Film.${n}.2020.1080p.WEB.h264-GRP | p`, 'p <k@spot.net>', 'Mon, 14 Dec 2026 10:00:00 GMT', `<s${n}@spot.net>`, '', '1', '1'].join('\t');
    let inFlight = 0;
    let most = 0;
    const asked: [number, number][] = [];
    let failAt = 185_001;
    const src: SpotSource = {
      overview: async (_g, from, to) => {
        if (from === undefined) return { low: 1, high: N, lines: [] };
        asked.push([from, to!]);
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        if (from <= failAt && failAt <= to!) throw new Error('read timeout');
        return { low: 1, high: N, lines: Array.from({ length: to! - from + 1 }, (_, i) => line(from + i)) };
      },
      head: async () => ({ state: 'missing' }),
      body: async () => ({ state: 'missing' }),
    };
    const idx = new SpotnetIndex({ ...spotnetConfigFromEnv({ NNTP_HOST: 'news', ARR_WEBHOOK_TOKEN: 'tok', NAS_IP: '10.0.0.2', SPOTNET_BACKFILL: '205000', SPOTNET_KEEP: '300000' }), file: undefined }, { src });
    await idx.refresh(true);
    expect(idx.size).toBe(0);
    expect(idx.ready).toBe(false);
    failAt = -1;
    asked.length = 0;
    await idx.refresh(true);
    expect(idx.size).toBe(N);
    expect(idx.matches({ kind: 'movie', title: 'Film 204999', year: 2020 }).map((r) => r.id)).toEqual(['s204999@spot.net']);
    expect(asked.slice(0, 2)).toEqual([[185_001, 205_000], [165_001, 185_000]]);
    expect(asked).toHaveLength(11);
    expect(asked[10]).toEqual([1, 5_000]);
    expect(most).toBe(2);
    expect(idx.ready).toBe(true);
  });

  it('SPOTNET_NNTP_HOST picks another server of the same provider; SPOTNET_CONNS is 1-4', () => {
    const base = { NNTP_HOST: 'news.newshosting.com', ARR_WEBHOOK_TOKEN: 'tok', NAS_IP: '10.0.0.2' };
    expect(spotnetConfigFromEnv(base).host).toBeUndefined();
    expect(spotnetConfigFromEnv({ ...base, SPOTNET_NNTP_HOST: ' news.ams.newshosting.com ' }).host).toBe('news.ams.newshosting.com');
    expect(spotnetConfigFromEnv({ ...base, SPOTNET_CONNS: '9' }).parallel).toBe(4);
    expect(spotnetConfigFromEnv(base).parallel).toBe(2);
  });

  it('decodes a hit\'s NZB from its link; a gone NZB article is null, not an error', async () => {
    const s = [{ ...kyogo }];
    const { idx } = world(s);
    const bodies = spotsWith();
    (idx as unknown as { d: { src: SpotSource } }).d.src.body = async (id) => (bodies.has(id) ? { state: 'present', data: bodies.get(id) } : { state: 'missing' });
    await idx.refresh(true);
    const [hit] = await idx.search({ kind: 'movie', title: 'Clayface', year: 2026 });
    expect(await idx.nzbOfUrl(hit!.downloadUrl!)).toBe(NZB);
    bodies.delete(segIds[1]!);
    expect(await idx.nzb('kyogo@spot.net')).toBeNull();
    expect(await idx.nzbOfUrl('http://prowlarr:9696/24/download?x')).toBeNull();
  });
});

describe('Spotnet inside the search and the triage', () => {
  it('the hedged search asks it next to the indexers (no indexer budget), and extraSearch asks it alone', async () => {
    const { idx } = world([kyogo]);
    await idx.refresh(true);
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/api/v1/indexer')) return new Response(JSON.stringify([{ id: 24, name: 'NZBgeek', enable: true, protocol: 'usenet' }]), { status: 200 });
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;
    const h = new HedgedSearch({ ...hedgeConfigFromEnv({}), deadlineMs: 1500 }, { prowlarr: { url: 'http://prowlarr:9696', apiKey: 'k' }, fetchImpl, budget: new SharedIndexerBudget() });
    h.addSource({ name: 'Spotnet', id: -7, search: (q) => idx.search(q) });
    const r = await h.search({ kind: 'movie', imdbId: 'tt1', tmdbId: 1, title: 'Clayface', year: 2026 });
    expect(r.hits.map((x) => x.indexer)).toEqual(['Spotnet']);
    expect(r.perIndexer.find((p) => p.id === -7)).toMatchObject({ status: 'ok', count: 1 });
    expect((await h.extraSearch({ kind: 'movie', title: 'Clayface', year: 2026 })).length).toBe(1);
  });

  it('triage reads a Spotnet NZB itself: no indexer fetch, no budget, a dead copy is still dead', async () => {
    const { idx } = world([kyogo]);
    const bodies = spotsWith();
    (idx as unknown as { d: { src: SpotSource } }).d.src.body = async (id) => (bodies.has(id) ? { state: 'present', data: bodies.get(id) } : { state: 'missing' });
    await idx.refresh(true);
    const [hit] = await idx.search({ kind: 'movie', title: 'Clayface', year: 2026 });
    const fetched: string[] = [];
    const fetchImpl = (async (u: string | URL) => { fetched.push(String(u)); return new Response('nope', { status: 500 }); }) as unknown as typeof fetch;
    const budget = new SharedIndexerBudget();
    const before = budget.stats().used;
    const mk = (state: 'present' | 'missing'): ArticleSource => ({ statMany: async (ids) => ids.map((id) => ({ id, state })), body: async () => ({ state: 'present' as const }) });
    const live = new ReleaseTriage({ ...triageConfigFromEnv({}), slowMs: 0 }, { src: mk('present'), fetchImpl, budget, spot: idx });
    const c = { sig: 'k1', guid: hit!.guid, indexerId: -7, indexer: 'Spotnet', title: hit!.title!, size: hit!.size, downloadUrl: hit!.downloadUrl, rank: 0, source: 'prowlarr' as const };
    expect((await live.triageOne(c)).verdict).toBe('healthy');
    expect(live.freshNzb('k1')).toBeDefined();
    expect(fetched).toEqual([]);
    expect(budget.stats().used).toBe(before);
    expect(live.refuses(c)).toBe(false);
    const dead = new ReleaseTriage({ ...triageConfigFromEnv({}), slowMs: 0 }, { src: mk('missing'), fetchImpl, budget, spot: idx });
    expect((await dead.triageOne({ ...c, sig: 'k2' })).verdict).toBe('dead');
  });
});
