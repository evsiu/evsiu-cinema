// Copies only the app's own search finds, which Sonarr's quality profile refuses when they are pushed. Edison's server, 27 Dec 2026: Naruto
// Shippuden S04E03 (episode 74). Sonarr asked for S01E74 and listed only French copies it allowed; the English ones came from our own search.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { profileFor } from '../../server/src/pipeline/open-profile';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, type PrefilterRequest } from '../../server/src/pipeline/release-prefilter';
import { SearchLadder, ladderConfigFromEnv } from '../../server/src/pipeline/search-ladder';
import { PROWLARR, SONARR, World } from '../pipeline/world';

const Q = { sd: 2, hdtv720: 4, web1080: 3, hdtv1080: 9, bluray1080: 7 };
const item = (...ids: number[]) => ids.map((id) => ({ allowed: true, quality: { id } }));
// Sonarr's own profiles on the server, and the app's anime one (web copies only, x265 refused by its score)
const PROFILES = [
  { id: 1, name: 'Any', minFormatScore: 0, items: item(...Object.values(Q)), formatItems: [{ format: 1, score: 0 }] },
  { id: 3, name: 'HD-720p', minFormatScore: 0, items: item(Q.hdtv720), formatItems: [{ format: 1, score: 0 }] },
  { id: 4, name: 'HD-1080p', minFormatScore: 0, items: item(Q.web1080, Q.hdtv1080, Q.bluray1080), formatItems: [{ format: 1, score: 0 }] },
  { id: 10, name: 'Best available (anime)', minFormatScore: 0, items: [{ allowed: true, items: [{ quality: { id: Q.web1080 } }] }, { allowed: false, quality: { id: Q.hdtv1080 } }], formatItems: [{ format: 1, score: -10000 }] },
];
const FRENCH = 'Naruto.Shippuden.E074.CUSTOM.MULTi.1080p.WEB.H264-AMB3R-FTP';
const PLAIN = 'Naruto Shippuden - 74 - Under the Starry Sky [1080p]';
const DUBBED = 'Naruto.Shippuden.S04E03.Under.the.Starry.Sky.UNCUT.DUBBED.720p.HDTV.x264-W4F';
const DUAL = 'Naruto.Shippuden.S04E03.Under.the.Starry.Sky.Dual.Audio.1080p.HEVC.10bit.x265.ACC';
const GERMAN = 'Naruto Shippuden 2007 - S04E03 - 074 - Under the Starry Sky German Bluray-1080p 8bit x265 AC3 2.0 DE JA -FuN';
const DVD = 'Naruto.Shippuden.S04E03.Under.the.Starry.Sky.DVDRip.XviD-SPRiNTER';
const KIND: Record<string, [number, string, boolean]> = { [FRENCH]: [Q.web1080, 'WEBDL-1080p', false], [PLAIN]: [Q.hdtv1080, 'HDTV-1080p', false], [DUBBED]: [Q.hdtv720, 'HDTV-720p', false], [DUAL]: [Q.hdtv1080, 'HDTV-1080p', true], [GERMAN]: [Q.bluray1080, 'Bluray-1080p', true], [DVD]: [Q.sd, 'DVD', false] };

describe('a copy only our own search finds, refused by the profile', () => {
  let w: World;
  let profile: number;
  let moves: number[];
  let editorDown: number;
  let inFlight: number;
  let refuse: string | undefined;
  const audits: { action: string; detail?: Record<string, unknown> }[] = [];
  beforeEach(async () => { w = new World(); await w.start(); w.addIndexer(1, 'NZBgeek'); profile = 10; moves = []; editorDown = 0; inFlight = 0; refuse = undefined; audits.length = 0; w.searchDelayMs = 500; });
  afterEach(async () => { await w.stop(); });

  const fetchImpl = (async (u: string, i?: RequestInit) => {
    const url = new URL(String(u));
    if (url.pathname === '/api/v3/series/7') return Response.json({ id: 7, qualityProfileId: profile, seriesType: 'anime', originalLanguage: { id: 8, name: 'Japanese' } });
    if (url.pathname === '/api/v3/qualityprofile') return Response.json(PROFILES);
    if (url.pathname === '/api/v3/series/editor') {
      const b = JSON.parse(String(i!.body)) as { seriesIds: number[]; qualityProfileId: number };
      expect(b.seriesIds).toEqual([7]);
      if (b.qualityProfileId === 10 && editorDown-- > 0) return new Response('busy', { status: 503 });
      profile = b.qualityProfileId;
      moves.push(profile);
      return Response.json([]);
    }
    if (url.pathname === '/api/v3/release/push') {
      const { title } = JSON.parse(String(i!.body)) as { title: string };
      const [quality, name, x265] = KIND[title]!;
      const p = PROFILES.find((x) => x.id === profile)!;
      expect(++inFlight).toBe(1);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      const open = !!profileFor([p], { quality: { quality: { id: quality } } }, 0);
      const rejections = [...(open ? [] : [`${name} is not wanted in profile`]), ...(x265 && profile === 10 ? ['Custom Formats x265 (HD) have score -10000 below Series profile minimum 0'] : []), ...(refuse ? [refuse] : [])];
      if (rejections.length) return Response.json([{ title, approved: false, rejected: true, downloadAllowed: true, rejections, quality: { quality: { id: quality, name } }, customFormats: x265 ? [{ id: 1, name: 'x265 (HD)' }] : [] }]);
    }
    return w.fetchImpl(u as never, i as never);
  }) as typeof fetch;
  const REQ: PrefilterRequest = { kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 4466, label: 'Naruto Shippuden S04E03', season: 4, episode: 3, ids: { tvdbId: 79824, title: 'Naruto Shippuden', anime: true, absolute: 74 }, bothAudio: true, lang: { original: 'Japanese', yours: ['en'] } };
  const play = async (req = REQ) => {
    const t = w.triage();
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), afterMs: 50, deadlineMs: 300, perIndexerMs: 2000, topWaitMs: 3000 }, { prowlarr: PROWLARR, fetchImpl, budget: t.budget });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(cfg, { fetchImpl, memory: new DeadReleaseMemory(cfg), triage: t.triage, search: hedge.hook(), audit: { add: (e: never) => void audits.push(e) } as never, ladder: new SearchLadder({ ...ladderConfigFromEnv({}), deadlineMs: 8000 }, { hedge, budgetOk: () => true }) });
    await pf.searchAndGrab(req);
    return w.grabbed.map((g) => w.releases.get(g.guid)!.title);
  };
  /** in no list of Sonarr's: the ID search of ours finds it, or only a search by name */
  const outside = (title: string, byName = false): void => {
    w.add(4466, { title, ...(byName ? { nameOnly: 'Naruto Shippuden 74' } : {}) });
    if (!byName) w.lists.set(4466, w.lists.get(4466)!.filter((g) => w.releases.get(g)!.title !== title));
  };

  it('as it was on 27 Dec: the healthy 1080p copy, not the French one, and the show is back on its own profile', async () => {
    w.add(4466, { title: FRENCH, arrOnly: true });
    outside(PLAIN, true);
    for (const t of [DUBBED, DUAL, GERMAN, DVD]) outside(t);
    expect(await play()).toEqual([PLAIN]);
    expect([moves, profile]).toEqual([[4, 10], 10]);
    expect(audits.find((a) => a.action === 'release.prefilter.push-refused')?.detail?.rejections).toBeTruthy();
  }, 20_000);

  it('only the copies our ID search found, dropped when Sonarr\'s slower list came: an English one', async () => {
    w.add(4466, { title: FRENCH, arrOnly: true });
    for (const t of [DUBBED, DUAL, GERMAN, DVD]) outside(t);
    expect(await play()).toEqual([DUBBED]);
    expect(profile).toBe(10);
  }, 20_000);

  it('a French copy found by name in an early step does not end the search', async () => {
    outside(FRENCH, true);
    outside(DUBBED);
    expect(await play()).toEqual([DUBBED]);
  }, 20_000);

  it('a DVD copy never stands in for the French 1080p', async () => {
    w.add(4466, { title: FRENCH, arrOnly: true });
    outside(DVD);
    expect([await play(), moves]).toEqual([[FRENCH], []]);
  }, 20_000);

  it('the French one is gone from Usenet: the DVD copy is better than nothing', async () => {
    w.add(4466, { title: FRENCH, arrOnly: true, allDead: true });
    outside(DVD);
    expect([await play(), profile]).toEqual([[DVD], 10]);
  }, 20_000);

  it('refused for anything else (the wrong episode): not taken, and the profile is never touched', async () => {
    w.add(4466, { title: FRENCH, arrOnly: true, allDead: true });
    outside(PLAIN, true);
    refuse = 'Wrong episode';
    expect([await play(), moves]).toEqual([[], []]);
  }, 20_000);

  it('Sonarr is busy when the profile goes back: tried again until it is', async () => {
    outside(PLAIN, true);
    editorDown = 2;
    expect(await play()).toEqual([PLAIN]);
    expect(profile).toBe(10);
  }, 20_000);

  it('two episodes of one show at once never take the borrowed profile for the show\'s own', async () => {
    outside(PLAIN, true);
    const { withOpenProfile } = await import('../../server/src/pipeline/open-profile');
    const row = { quality: { quality: { id: Q.hdtv1080 } } };
    const seen = await Promise.all([1, 2, 3].map(() => withOpenProfile(fetchImpl, SONARR, 'sonarr', 7, row, async () => { await new Promise((r) => setTimeout(r, 20)); return profile; }, () => undefined)));
    expect([seen, moves, profile]).toEqual([[4, 4, 4], [4, 10, 4, 10, 4, 10], 10]);
  });

  it('the narrowest profile that takes the copy; none when only the show\'s own would', () => {
    const hd = { quality: { quality: { id: Q.hdtv720 } } };
    expect(profileFor(PROFILES, hd, 10)?.id).toBe(3);
    expect(profileFor(PROFILES, { quality: { quality: { id: Q.web1080 } }, customFormats: [{ id: 1 }] }, 10)?.id).toBe(4);
    expect(profileFor(PROFILES.slice(3), hd, 10)).toBeUndefined();
    expect(profileFor(PROFILES, {}, 10)).toBeUndefined();
  });
});
