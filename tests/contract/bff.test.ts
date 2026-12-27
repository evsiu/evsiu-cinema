// Contract (c): BFF integration against fake Jellyfin + Seerr upstreams. Asserts the exact paths, query params,
// headers and bodies the BFF sends upstream for each user-facing flow, and that every upstream call exists in
// @jellyfin/sdk (Jellyfin) or seerr-api.yml (Seerr).
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StatusResponse } from '../../shared/api';
import type { HomeData, PlaybackSession, Profile, SearchPage, SearchResults, TitleDetail, TitleSummary } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { loadSecret, Signer } from '../../server/src/security/security';
import * as JF from '../fixtures/jellyfin';
import { shieldCaps } from '../../shared/quality/caps';
import { startFakes, type Call } from './fakes';
const { IDS } = JF;
import { matchOperation, validateQuery, validateRequestBody } from './seerr-spec';
import { fileURLToPath } from 'node:url';
import { isUnreleased } from '../../shared/release-gate';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: Awaited<ReturnType<typeof buildApp>>['catalog'];
let sid = '';
const H = () => ({ 'x-evsiu-session': sid });
const since = (n: number) => fakes.calls.slice(n);
const find = (calls: Call[], server: Call['server'], method: string, path: string | RegExp) =>
  calls.filter((c) => c.server === server && c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path)));

let signer: Signer;
/** proxied image URL as the BFF hands it out (signed: the image proxy is not an open proxy) */
const img = (src: string, extra = '') => `/api/img?src=${encodeURIComponent(src)}&sig=${signer.sign(src)}${extra}`;

beforeAll(async () => {
  fakes = await startFakes();
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-img-')), WEB_DIR: '/nonexistent', APP_VERSION: '9.9.9',
  });
  signer = new Signer(loadSecret(cfg.cacheDir));
  ({ app, catalog } = await buildApp(cfg));
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('login', () => {
  it('lists Jellyfin users as profiles with the server API key', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'GET', url: '/api/profiles' });
    expect(r.statusCode).toBe(200);
    const profiles = r.json() as Profile[];
    expect(profiles.map((p) => [p.name, p.isAdmin, p.isKids, p.hasPin, p.maxCert])).toEqual([
      ['Edison', true, false, true, undefined],
      ['Kids', false, true, false, 'PG'],
    ]);
    const [c] = find(since(n), 'jellyfin', 'GET', '/Users');
    expect(c.query).toEqual({ isDisabled: 'false' }); // hidden-from-login-screen users are profiles too (PROFILES_SHOW_HIDDEN)
    expect(c.headers.authorization).toBe('MediaBrowser Client="evsiu-cinema", Device="evsiu%20Media", DeviceId="evsiu-cinema-bff", Version="9.9.9", Token="jf-api-key"');
  });

  it('wrong PIN → 401', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '0000' } });
    expect(r.statusCode).toBe(401);
  });

  it('AuthenticateByName with Username/Pw, no token; maps to Seerr user via /user?q=', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } });
    expect(r.statusCode).toBe(200);
    sid = r.json().session;
    expect(sid.length).toBeGreaterThan(20);
    const [auth] = find(since(n), 'jellyfin', 'POST', '/Users/AuthenticateByName');
    expect(auth.body).toEqual({ Username: 'Edison', Pw: '1234' });
    // each login gets its own Jellyfin device id, so every TV/phone is a separate session (reporting, SyncPlay, remote)
    expect(auth.headers.authorization).toMatch(/^MediaBrowser Client="evsiu-cinema", Device="evsiu%20Media", DeviceId="evsiu-cinema-bff-[0-9a-f]{10}", Version="9.9.9", Token=""$/);
    expect(auth.headers['content-type']).toMatch(/application\/json/);
    const [u] = find(since(n), 'seerr', 'GET', '/api/v1/user');
    expect(u.query).toEqual({ q: 'Edison', take: '50' });
    expect(u.headers['x-api-key']).toBe('seerr-key');
    expect(u.headers['x-api-user']).toBeUndefined();
  });

  it('API requires a session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/home' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/home', headers: { 'x-evsiu-session': 'nope' } })).statusCode).toBe(401);
  });
});

describe('home rows', () => {
  let home: HomeData;
  let calls: Call[];
  beforeAll(async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'GET', url: '/api/home', headers: H() });
    expect(r.statusCode).toBe(200);
    home = r.json();
    calls = since(n);
  });
  it('calls Jellyfin resume / next up / favourites as the user', () => {
    const token = 'Token="user-token-edison"';
    const [resume] = find(calls, 'jellyfin', 'GET', '/UserItems/Resume');
    expect(resume.query).toMatchObject({ userId: IDS.edison, limit: '20', mediaTypes: 'Video', enableUserData: 'true' });
    expect(resume.headers.authorization).toContain(token);
    const [next] = find(calls, 'jellyfin', 'GET', '/Shows/NextUp');
    expect(next.query).toMatchObject({ userId: IDS.edison, limit: '20', enableResumable: 'false' });
    const favs = find(calls, 'jellyfin', 'GET', '/Items').find((c) => c.query.isFavorite === 'true')!;
    expect(favs.query).toMatchObject({ userId: IDS.edison, recursive: 'true', includeItemTypes: 'Movie,Series' });
  });
  it('builds the TMDB→Jellyfin index with HasTmdbId + Fields=ProviderIds using the API key', () => {
    const idx = find(calls, 'jellyfin', 'GET', '/Items').find((c) => c.query.hasTmdbId === 'true')!;
    // Path tells the 4K-server library apart (LIBRARY_4K_PATHS) when Seerr has no 4K pointer
    expect(idx.query).toMatchObject({ recursive: 'true', hasTmdbId: 'true', fields: 'ProviderIds,Path', enableImages: 'false', includeItemTypes: 'Movie,Series', limit: '500', startIndex: '0' });
    expect(idx.headers.authorization).toContain('Token="jf-api-key"');
  });
  it('discovery (merged catalog) is shared across users — no X-Api-User, one cache; personal rows act as the user', () => {
    const disc = [...find(calls, 'seerr', 'GET', '/api/v1/discover/trending'), ...find(calls, 'seerr', 'GET', '/api/v1/discover/movies'), ...find(calls, 'seerr', 'GET', '/api/v1/discover/tv')];
    expect(disc.length).toBeGreaterThan(10);
    // a holiday row in season (Christmas from late November) is a theme Browse page read as the profile, so Kids certifications apply: keyword-scoped calls may act as the user
    for (const c of disc) if (!c.query.keywords) expect(c.headers['x-api-user']).toBeUndefined();
    expect(disc.filter((c) => !c.query.keywords).length).toBeGreaterThan(10);
    expect(find(calls, 'seerr', 'GET', '/api/v1/discover/trending')[0].query).toEqual({ page: '1' });
    // "Because you watched" reads TMDB's recommendations once for everyone (the related ranking is per title, not per user)
    expect(find(calls, 'seerr', 'GET', '/api/v1/movie/900001/recommendations')[0].headers['x-api-user']).toBeUndefined();
  });
  it('rows in Apple TV app order with correct availability mapping', () => {
    const ids = home.rows.map((r) => r.id);
    expect(ids.filter((i) => i !== 'recent').slice(0, 3)).toEqual(['upnext', 'top10-all', 'trending']); // "Recently played" is a personal row and may sit second
    expect(ids).toEqual(expect.arrayContaining(['new', 'cat-action', 'svc-netflix', 'byw-900001', 'mylist']));
    expect(home.rows.length).toBeGreaterThanOrEqual(8);
    const trending = home.rows.find((r) => r.id === 'trending')!.items.map((i) => [i.title.title, i.title.availability.state]);
    expect(trending).toEqual(expect.arrayContaining([['The Long Meridian', 'ready'], ['Ashfall', 'ondemand'], ['Low Tide', 'ready']]));
    const up = home.rows[0].items;
    expect(up.slice(0, 2).map((i) => i.title.id)).toEqual(['tmdb-tv-900101', 'tmdb-movie-900001']); // most recent first
    expect(up[0].episode).toMatchObject({ season: 1, number: 3, title: 'Low Water' });
    expect(up[1].title.backdrop).toEqual({ kind: 'url', url: img(`jf:${IDS.meridian}:Backdrop:b1:1920`) });
    expect(home.hero.length).toBeGreaterThan(0);
  });
});

describe('search', () => {
  it('plain query: Seerr /search + Jellyfin searchTerm, grouped with Top hit', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'GET', url: '/api/search?q=low%20tide', headers: H() })).json() as SearchResults;
    const calls = since(n);
    expect(find(calls, 'seerr', 'GET', '/api/v1/search')[0].query).toEqual({ query: 'low tide', page: '1' });
    // the library side is no longer a title-only Jellyfin searchTerm capped at 30: the whole library is read once (pages of 500, cached 5 min) into the search index
    expect(find(calls, 'jellyfin', 'GET', '/Items').some((c) => c.query.searchTerm)).toBe(false);
    expect(r.top).toMatchObject({ type: 'title', title: { id: 'tmdb-tv-900101', availability: { state: 'ready' } } });
  });
  it('“movies with Hana Morikawa” → person search → combined credits filmography', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent('movies with Hana Morikawa')}`, headers: H() })).json() as SearchResults;
    const calls = since(n);
    expect(find(calls, 'seerr', 'GET', '/api/v1/search').map((c) => c.query.query)).toContain('hana morikawa');
    expect(find(calls, 'seerr', 'GET', '/api/v1/person/800004')).toHaveLength(1);
    expect(find(calls, 'seerr', 'GET', '/api/v1/person/800004/combined_credits')).toHaveLength(1);
    expect(r.top).toMatchObject({ type: 'person', person: { name: 'Hana Morikawa' } });
    expect(r.movies.map((m) => [m.title, m.availability.state])).toEqual([['The Long Meridian', 'ready'], ['Ashfall', 'ondemand']]);
    expect(r.interpretation).toBe('Movies · With Hana Morikawa');
  });
  it('“90s sci-fi” → Seerr discover with genre + release-date window (every title TMDB lists, paged)', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent('90s sci-fi')}`, headers: H() });
    const qs = find(since(n), 'seerr', 'GET', /^\/api\/v1\/discover\/(movies|tv)$/).map((c) => c.query);
    // popular now and best known, side by side; only titles enough people rated
    for (const sortBy of ['popularity.desc', 'vote_count.desc']) {
      expect(qs).toContainEqual({ genre: '878', primaryReleaseDateGte: '1990-01-01', primaryReleaseDateLte: '1999-12-31', sortBy, voteCountGte: '40', page: '1' });
      expect(qs).toContainEqual({ genre: '10765', firstAirDateGte: '1990-01-01', firstAirDateLte: '1999-12-31', sortBy, voteCountGte: '15', page: '1' });
    }
  });
});

describe('search: facets', () => {
  it('"kdrama" → Korean (original language) dramas, series first; never a spelling fix to "drama"', async () => {
    const n = fakes.calls.length;
    const r = (await app.inject({ method: 'GET', url: `/api/search/page?q=kdrama`, headers: H() })).json() as SearchPage;
    const qs = find(since(n), 'seerr', 'GET', /^\/api\/v1\/discover\/(movies|tv)$/).map((c) => c.query);
    // any scripted genre (Reply 1988 is filed as a comedy only), never reality or talk
    expect(qs).toContainEqual(expect.objectContaining({ language: 'ko', page: '1' }));
    expect(qs.every((q) => q.language === 'ko' && String(q.genre).split('|').includes('18') && !String(q.genre).split('|').includes('10764'))).toBe(true);
    expect(r.corrected).toBeUndefined();
    expect(r.interpretation).toBe('K-drama');
  });
  it('"the dark knight" is a title search: a mood word inside a title never pulls in a whole genre', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent('the dark knight')}`, headers: H() });
    const calls = since(n);
    expect(find(calls, 'seerr', 'GET', /^\/api\/v1\/discover\/(movies|tv)$/).filter((c) => c.query.genre)).toHaveLength(0);
    expect(find(calls, 'seerr', 'GET', '/api/v1/search').map((c) => c.query.query)).toContain('the dark knight');
  });
  it('"horror comedy" asks for both genres at once (AND), not either word', async () => {
    const n = fakes.calls.length;
    await app.inject({ method: 'GET', url: `/api/search/page?q=${encodeURIComponent('horror comedy')}`, headers: H() });
    const qs = find(since(n), 'seerr', 'GET', '/api/v1/discover/movies').map((c) => c.query);
    expect(qs).toContainEqual(expect.objectContaining({ genre: '35,27' }));
  });
});

describe('visiting a page fetches nothing (Edison, 11 Dec 2026: only Play fetches, no clutter on the NAS)', () => {
  it('an older page\'s 5 s dwell call starts no request, for a film or a show', async () => {
    const n = fakes.calls.length;
    for (const titleId of ['tmdb-movie-900771', 'tmdb-tv-900304']) {
      const r = await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId, dwell: true } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ action: 'skipped', why: 'off' });
    }
    expect(find(since(n), 'seerr', 'POST', '/api/v1/request')).toEqual([]);
  });
});

describe('request → poll until available', () => {
  it('POST /request with exact body as the user', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900002' } });
    expect(r.statusCode).toBe(200);
    const [req] = find(since(n), 'seerr', 'POST', '/api/v1/request');
    expect(req.body).toEqual({ mediaType: 'movie', mediaId: 900002, is4k: false });
    expect(req.headers['x-api-user']).toBe('1');
    expect((r.json() as StatusResponse).event.step).toBe('requested');
  });
  it('steps advance: searching → found (Usenet) → mounted (NzbDav) → ready, then flips to Ready via name+year fallback', async () => {
    const steps: string[] = [];
    let last: StatusResponse | undefined;
    for (let i = 0; i < 6 && last?.event.step !== 'ready'; i++) {
      const n = fakes.calls.length;
      last = (await app.inject({ method: 'GET', url: '/api/status/tmdb-movie-900002', headers: H() })).json() as StatusResponse;
      steps.push(last.event.step);
      if (last.event.step === 'ready') {
        const byName = find(since(n), 'jellyfin', 'GET', '/Items').find((c) => c.query.searchTerm === 'Ashfall');
        expect(byName?.query).toMatchObject({ searchTerm: 'Ashfall', years: '2023,2024,2025', includeItemTypes: 'Movie' });
      }
    }
    expect(steps).toEqual(['searching', 'found', 'mounted', 'ready']);
    expect(last!.jellyfinId).toBe(IDS.ashfall);
    expect(last!.availability).toEqual({ state: 'ready' });
  });
});

describe('play', () => {
  let session: PlaybackSession;
  it('PlaybackInfo with device profile + resume ticks → direct play URL via the stream proxy', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: { h264: true, aac: true, vp9: true, opus: true } } });
    expect(r.statusCode).toBe(200);
    session = r.json();
    const calls = since(n);
    const [pi] = find(calls, 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`);
    const body = pi.body as Record<string, unknown> & { DeviceProfile: { DirectPlayProfiles: { Container: string; VideoCodec: string }[]; TranscodingProfiles: { Protocol: string }[] } };
    expect(body).toMatchObject({ UserId: IDS.edison, StartTimeTicks: 17_960_000_000, EnableDirectPlay: true, EnableDirectStream: true, EnableTranscoding: true, AutoOpenLiveStream: true });
    expect(body.DeviceProfile.DirectPlayProfiles[0]).toMatchObject({ Container: 'mp4', VideoCodec: 'h264,vp9', AudioCodec: 'aac,mp3,opus' });
    expect(body.DeviceProfile.TranscodingProfiles[0]).toMatchObject({ Container: 'mp4', AudioCodec: 'aac,opus', SegmentLength: 3 });
    expect(body.DeviceProfile.TranscodingProfiles[0].Protocol).toBe('hls');
    expect(pi.headers.authorization).toContain('Token="user-token-edison"');
    expect(find(calls, 'jellyfin', 'GET', `/MediaSegments/${IDS.meridian}`)).toHaveLength(1);
    expect(session.protocol).toBe('direct');
    expect(session.qualityPath?.line).toBe('Direct play · 2160p HEVC Dolby Vision (HDR10 base) · TrueHD Atmos');
    expect(session.source).toMatchObject({ container: 'mp4', video: { codec: 'hevc', width: 3840, range: 'DOVIWithHDR10' }, audio: { codec: 'truehd', atmos: true } });
    expect(session.cast?.[0]).toMatchObject({ name: 'Hana Morikawa', role: 'Ren' });
    // opaque play token in the URL — never the session id or a Jellyfin token
    const tok = session.url.split('/')[3];
    expect(tok).toMatch(/^[\w-]{20,}$/);
    expect(tok).not.toBe(sid);
    expect(session.url).toBe(`/api/stream/${tok}/Videos/${IDS.meridian}/stream?static=true&mediaSourceId=ms1&playSessionId=ps-1&container=mp4`);
    expect(JSON.stringify(session)).not.toContain(sid);
    expect(session.segments).toEqual([{ type: 'Intro', startSec: 30, endSec: 95 }, { type: 'Outro', startSec: 7800, endSec: 8040 }]);
    expect(session.startSec).toBe(1796);
    expect(session.trickplay).toMatchObject({ width: 320, height: 180, tileCols: 10, tileRows: 10, intervalSec: 10, count: 804 });
    expect(session.trickplay!.urlTemplate).toBe(`/api/stream/${tok}/Videos/${IDS.meridian}/Trickplay/320/{index}.jpg?mediaSourceId=ms1`);
    expect(session.audioTracks.map((a) => a.index)).toEqual([1, 2]);
    expect(session.subtitleTracks[0].url).toBe(`/api/stream/${tok}/Videos/${IDS.meridian}/ms1/Subtitles/3/0/Stream.vtt`); // ApiKey stripped
    // no subtitle unless the person picks one (-1): Jellyfin must never burn a default image track into a direct play
    expect(body.SubtitleStreamIndex).toBe(-1);
    expect(JSON.stringify(session)).not.toContain('SECRET');
    expect(JSON.stringify(session)).not.toContain('user-token');
  });
  it('noDirect (a damaged spot in a direct-played file): Jellyfin is asked without direct play, and the answer is not the cached direct one', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: { h264: true, aac: true, vp9: true, opus: true }, noDirect: true, startSec: 1319 } });
    expect(r.statusCode).toBe(200);
    const [pi] = find(since(n), 'jellyfin', 'POST', `/Items/${IDS.meridian}/PlaybackInfo`);
    expect(pi, 'PlaybackInfo asked again, not answered from the direct-play cache').toBeDefined();
    expect(pi.body).toMatchObject({ EnableDirectPlay: false });
  });
  it('the TV app plays the file itself when Jellyfin refuses it for no reason the app has: TrueHD stays whole (the Zidoo, 21 Dec 2026)', async () => {
    const src = JF.playbackInfoTranscode.MediaSources![0];
    const was = src.MediaStreams;
    src.MediaStreams = [
      { Type: 'Video', Index: 0, Codec: 'hevc', Profile: 'Main 10', BitDepth: 10, Width: 3840, Height: 2160, VideoRangeType: 'DOVIWithHDR10', RealFrameRate: 23.976 },
      { Type: 'Audio', Index: 1, Codec: 'eac3', Language: 'spa', IsDefault: true, Channels: 6 },
      { Type: 'Audio', Index: 2, Codec: 'truehd', Profile: 'Dolby TrueHD + Dolby Atmos', Language: 'eng', Channels: 8 },
    ] as never;
    const caps = { ...shieldCaps(), hdr: { ...shieldCaps().hdr, dv: false, dvRequiresFallback: true, baseLayer: true } };
    const play = (ua: string) => app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900002', headers: { ...H(), 'user-agent': ua }, payload: { caps, audioIndex: 2, startSec: 0 } }).then((r) => r.json() as PlaybackSession);
    try {
      const box = await play('Mozilla/5.0 (Android 11; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0 evsiuCinemaTV/0.1.0 evsiuModel/Z9X_8K');
      expect(box.protocol).toBe('direct');
      expect(box.audioIndex).toBe(2);
      expect(box.frameRate).toBe(23.976);
      expect((await play('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36')).protocol).toBe('hls');
    } finally {
      src.MediaStreams = was;
    }
  });
  it('stream proxy forwards Range with the user token in a header (never in the URL)', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'GET', url: session.url, headers: { range: 'bytes=0-99' } });
    expect(r.statusCode).toBe(206);
    expect(r.headers['content-range']).toBe('bytes 0-99/1000');
    expect(r.rawPayload.length).toBe(100);
    const [c] = find(since(n), 'jellyfin', 'GET', `/Videos/${IDS.meridian}/stream`);
    expect(c.headers.range).toBe('bytes=0-99');
    expect(c.headers.authorization).toContain('Token="user-token-edison"');
    expect(c.query).toEqual({ static: 'true', mediaSourceId: 'ms1', playSessionId: 'ps-1', container: 'mp4' });
  });
  it('stream proxy rejects unknown tokens, the session id, other items and non-media paths', async () => {
    const tok = session.url.split('/')[3];
    expect((await app.inject({ method: 'GET', url: `/api/stream/bogus/Videos/x/stream` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/stream/${sid}/Videos/${IDS.meridian}/stream` })).statusCode).toBe(401); // session ids don't work in URLs
    expect((await app.inject({ method: 'GET', url: `/api/stream/${tok}/Users` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/stream/${tok}/Videos/${IDS.ashfall}/stream` })).statusCode).toBe(400); // token is bound to one item
  });
  it('transcode path → HLS master playlist URL (ApiKey removed) that resolves through the proxy', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900002', headers: H(), payload: { caps: { h264: true, aac: true } } });
    const s = r.json() as PlaybackSession;
    expect(s.protocol).toBe('hls');
    expect(s.url).toBe(`/api/stream/${s.url.split('/')[3]}/videos/${IDS.ashfall}/master.m3u8?DeviceId=evsiu-cinema-bff&MediaSourceId=ms3&PlaySessionId=ps-2&VideoCodec=h264&AudioCodec=aac&AudioStreamIndex=1`);
    const m = await app.inject({ method: 'GET', url: s.url });
    expect(m.statusCode).toBe(200);
    expect(m.body).toContain('#EXTM3U');
  });
  it('series without an episode id plays Next Up and offers the next episode', async () => {
    const s = (await app.inject({ method: 'POST', url: '/api/play/tmdb-tv-900101', headers: H(), payload: {} })).json() as PlaybackSession;
    expect(s.itemId).toBe(IDS.ep3);
    expect(s.subtitle).toBe('S1 · E3  Low Water');
    expect(s.startSec).toBe(596);
  });
  it('progress reporting: start / progress / stop bodies in ticks', async () => {
    const n = fakes.calls.length;
    for (const [event, pos] of [['start', 1800], ['progress', 1810], ['pause', 1812.5], ['stop', 1820]] as const) {
      const r = await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: session.itemId, mediaSourceId: session.mediaSourceId, playSessionId: session.playSessionId, positionSec: pos, event } });
      expect(r.statusCode).toBe(200);
    }
    const calls = since(n);
    expect(find(calls, 'jellyfin', 'POST', '/Sessions/Playing')[0].body).toEqual({ ItemId: IDS.meridian, MediaSourceId: 'ms1', PlaySessionId: 'ps-1', PositionTicks: 18_000_000_000, CanSeek: true, IsPaused: false });
    const prog = find(calls, 'jellyfin', 'POST', '/Sessions/Playing/Progress').map((c) => c.body as { PositionTicks: number; IsPaused: boolean });
    expect(prog.map((p) => [p.PositionTicks, p.IsPaused])).toEqual([[18_100_000_000, false], [18_125_000_000, true]]);
    expect(find(calls, 'jellyfin', 'POST', '/Sessions/Playing/Stopped')[0].body).toEqual({ ItemId: IDS.meridian, MediaSourceId: 'ms1', PlaySessionId: 'ps-1', PositionTicks: 18_200_000_000 });
  });
  // Jellyfin marks a title played when a stop has no PositionTicks (8 Dec 2026: Spider-Man at 14 min was marked watched and removed)
  it('a report without a position never reaches Jellyfin without PositionTicks', async () => {
    const n = fakes.calls.length;
    for (const event of ['progress', 'stop'] as const) {
      const r = await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: session.itemId, mediaSourceId: session.mediaSourceId, playSessionId: 'ps-nopos', event } });
      expect(r.statusCode).toBe(200);
    }
    const calls = since(n);
    expect(find(calls, 'jellyfin', 'POST', '/Sessions/Playing/Progress')).toHaveLength(0);
    for (const c of find(calls, 'jellyfin', 'POST', '/Sessions/Playing/Stopped')) expect(typeof (c.body as { PositionTicks?: unknown }).PositionTicks).toBe('number');
  });
});

describe('My List', () => {
  it('owned title → Jellyfin favourite toggle', async () => {
    const n = fakes.calls.length;
    const on = await app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: 'tmdb-movie-900001', on: true } });
    expect(on.json()).toEqual({ ok: true, via: 'jellyfin' });
    expect((await app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: 'tmdb-movie-900001', on: false } })).json()).toEqual({ ok: true, via: 'jellyfin' });
    const calls = since(n);
    expect(find(calls, 'jellyfin', 'POST', `/UserFavoriteItems/${IDS.meridian}`)[0].query).toEqual({ userId: IDS.edison });
    expect(find(calls, 'jellyfin', 'DELETE', `/UserFavoriteItems/${IDS.meridian}`)[0].query).toEqual({ userId: IDS.edison });
  });
  it('not-owned title → Seerr watchlist add/remove as the user', async () => {
    const n = fakes.calls.length;
    expect((await app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: 'tmdb-movie-900003', on: true } })).json()).toEqual({ ok: true, via: 'seerr' });
    expect((await app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: 'tmdb-movie-900003', on: false } })).json()).toEqual({ ok: true, via: 'seerr' });
    const calls = since(n);
    const [add] = find(calls, 'seerr', 'POST', '/api/v1/watchlist');
    expect(add.body).toEqual({ tmdbId: 900003, mediaType: 'movie', title: 'The Long Meridian' });
    expect(add.headers['x-api-user']).toBe('1');
    const [del] = find(calls, 'seerr', 'DELETE', '/api/v1/watchlist/900003');
    expect(del.query).toEqual({ mediaType: 'movie' });
  });
  it('GET /api/mylist merges favourites + watchlist', async () => {
    const list = (await app.inject({ method: 'GET', url: '/api/mylist', headers: H() })).json() as { id: string }[];
    expect(list.map((t) => t.id)).toEqual(['tmdb-movie-900001', 'tmdb-movie-900002']);
  });
  it('My List keeps its titles while Seerr misses a beat (they used to vanish until it answered again)', async () => {
    const c = catalog!;
    const real = c.seerr!.watchlist;
    c.seerr!.watchlist = async () => { throw new Error('Seerr is restarting'); };
    try {
      c.jf.invalidateUser(c.sessions.get(sid)!.userId);
      const list = (await app.inject({ method: 'GET', url: '/api/mylist', headers: H() })).json() as { id: string }[];
      expect(list.map((t) => t.id)).toEqual(['tmdb-movie-900001', 'tmdb-movie-900002']);
    } finally {
      c.seerr!.watchlist = real;
      c.jf.invalidateUser(c.sessions.get(sid)!.userId);
    }
  });
  it('Picked for you: what your titles point at, nothing of yours, only playable titles; Home shows the built list without waiting', async () => {
    const c = catalog!;
    const s = c.sessions.get(sid)!;
    const picks = await c.buildPicksNow(s);
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.some((t) => ['tmdb-movie-900001', 'tmdb-movie-900002'].includes(t.id))).toBe(false);
    // a second ask is the cached list (no new upstream reads)
    const n = fakes.calls.length;
    expect(await c.buildPicksNow(s)).toEqual(picks);
    expect(since(n)).toEqual([]);
  });
  it('a watchlist row Seerr kept without a title is drawn from the title’s own detail (no blank tile)', async () => {
    const keep = fakes.state.watchlist;
    fakes.state.watchlist = [{ tmdbId: 900002, mediaType: 'movie', title: '' }];
    try {
      await app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: 'tmdb-movie-900099', on: false } }); // drops the 15 s cache
      const list = (await app.inject({ method: 'GET', url: '/api/mylist', headers: H() })).json() as TitleSummary[];
      const ash = list.find((t) => t.id === 'tmdb-movie-900002')!;
      expect(ash.title).toBe('Ashfall');
      expect(ash.poster.kind).toBe('url');
      expect(ash.user?.inMyList).toBe(true);
    } finally {
      fakes.state.watchlist = keep;
    }
  });
  it('the + is idempotent, carries the title, and the title page shows ✓ for a watchlisted title', async () => {
    const keep = fakes.state.watchlist;
    fakes.state.watchlist = [];
    try {
      const n = fakes.calls.length;
      const add = () => app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: 'tmdb-tv-970007', on: true } });
      expect((await add()).json()).toEqual({ ok: true, via: 'seerr' });
      // a second press (another device, a double tap): Seerr answers 409, which is what was asked for
      const again = await add();
      expect(again.statusCode, again.body).toBe(200);
      expect(find(since(n), 'seerr', 'POST', '/api/v1/watchlist')[0].body).toEqual({ tmdbId: 970007, mediaType: 'tv', title: 'Fixture Series 7' });
      const d = (await app.inject({ method: 'GET', url: '/api/title/show/tmdb-tv-970007', headers: H() })).json() as TitleDetail;
      expect(d.user?.inMyList).toBe(true);
      const home = (await app.inject({ method: 'GET', url: '/api/home', headers: H() })).json() as { rows: { id: string; items: { title: { id: string } }[] }[] };
      expect(home.rows.find((r) => r.id === 'mylist')?.items.map((i) => i.title.id)).toContain('tmdb-tv-970007');
      const off = () => app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: 'tmdb-tv-970007', on: false } });
      expect((await off()).statusCode).toBe(200);
      expect((await off()).statusCode).toBe(200); // already gone: 404 from Seerr is fine
      expect(fakes.state.watchlist).toEqual([]);
      const d2 = (await app.inject({ method: 'GET', url: '/api/title/show/tmdb-tv-970007', headers: H() })).json() as TitleDetail;
      expect(d2.user?.inMyList).toBeFalsy();
    } finally {
      fakes.state.watchlist = keep;
    }
  });
});

describe('details, people, images, kids', () => {
  it('title detail for an owned show includes Jellyfin seasons/episodes + Seerr credits', async () => {
    const n = fakes.calls.length;
    const r = await app.inject({ method: 'GET', url: '/api/title/show/tmdb-tv-900101', headers: H() });
    expect(r.statusCode).toBe(200);
    const t = r.json() as TitleDetail;
    expect(t).toMatchObject({ kind: 'show', title: 'Low Tide', cert: 'TV-MA', availability: { state: 'ready' }, jellyfinId: IDS.lowtide });
    expect(t.seasons?.[0].episodes.map((e) => [e.number, e.user?.played])).toEqual([[1, true], [2, true], [3, false]]);
    expect(t.nextEpisodeId).toBe(`jfep-${IDS.ep3}`);
    expect(t.cast[0]).toMatchObject({ name: 'Priya Venkataraman', role: 'DI Asha Rao', personId: 'tmdb-p-800003' });
    const calls = since(n);
    expect(find(calls, 'jellyfin', 'GET', `/Shows/${IDS.lowtide}/Seasons`)[0].query).toMatchObject({ userId: IDS.edison });
    expect(find(calls, 'jellyfin', 'GET', `/Shows/${IDS.lowtide}/Episodes`)[0].query).toMatchObject({ userId: IDS.edison, enableUserData: 'true' });
  });
  it('unknown upstream title surfaces the upstream status', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/title/show/tmdb-tv-424242', headers: H() })).statusCode).toBe(404);
  });
  it('movie detail merges Seerr metadata with Jellyfin media info', async () => {
    const t = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900001', headers: H() })).json() as TitleDetail;
    expect(t.availability.state).toBe('ready');
    expect(t.badges).toEqual(expect.arrayContaining(['4K', 'Dolby Vision', 'Atmos']));
    expect(t.source?.path).toContain('The Long Meridian');
    expect(t.cert).toBe('R'); // from Seerr releases (fixture)
  });
  it('person page (TMDB person) splits filmography by availability', async () => {
    const p = (await app.inject({ method: 'GET', url: '/api/person/tmdb-p-800004', headers: H() })).json();
    expect(p.name).toBe('Hana Morikawa');
    expect(p.credits.map((c: { title: { availability: { state: string } } }) => c.title.availability.state)).toEqual(['ready', 'ready']); // Ashfall landed earlier in this run
  });
  it('person page: every credit carries its role verdict, the person carries primary roles and known-for titles', async () => {
    const p = (await app.inject({ method: 'GET', url: '/api/person/tmdb-p-800004', headers: H() })).json();
    for (const c of p.credits) {
      expect(['cast', 'crew']).toContain(c.side);
      expect(c.cls.label).toEqual(expect.any(String));
      expect(c.cls.chip).toEqual(expect.any(String));
    }
    expect(p.roles.length).toBeGreaterThan(0);
    expect(p.knownForTitles.length).toBeGreaterThan(0);
  });
  it('person collaborators: 200 with a list (people who share 2+ NAS titles), 400 for a bad id', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/person/tmdb-p-800004/collaborators', headers: H() });
    expect(r.statusCode).toBe(200);
    expect(Array.isArray(r.json())).toBe(true);
    for (const c of r.json()) expect(c.together).toBeGreaterThanOrEqual(2);
    expect((await app.inject({ method: 'GET', url: '/api/person/not-an-id/collaborators', headers: H() })).statusCode).toBe(400);
  });
  it('TMDB collection page lists every part in release order, with the announced one marked, and 404s for unknown ids', async () => {
    const c = (await app.inject({ method: 'GET', url: '/api/collection/col-531241', headers: H() })).json() as { name: string; items: { title: string; year: number; availability: { state: string } }[] };
    expect(c.name).toBe('Test Saga Collection');
    expect(c.items.map((i) => i.title)).toEqual(['Saga: Begins', 'Saga: Returns', 'Saga: Finale']);
    expect((await app.inject({ method: 'GET', url: '/api/collection/col-1', headers: H() })).statusCode).toBe(404);
  });
  it('image proxy: TMDB and Jellyfin sources, cached; arbitrary URLs refused', async () => {
    const n = fakes.calls.length;
    const a = await app.inject({ method: 'GET', url: img('tmdb:w500:/ashfall.jpg') });
    expect(a.statusCode).toBe(200);
    expect(a.headers['content-type']).toBe('image/png');
    expect(a.headers['x-content-type-options']).toBe('nosniff');
    expect(a.headers['content-security-policy']).toMatch(/sandbox/);
    await app.inject({ method: 'GET', url: img('tmdb:w500:/ashfall.jpg') });
    expect(find(since(n), 'tmdb', 'GET', '/t/p/w500/ashfall.jpg')).toHaveLength(1); // second hit served from cache
    // not an open proxy: unsigned or wrongly signed URLs are refused before any upstream fetch
    expect((await app.inject({ method: 'GET', url: `/api/img?src=${encodeURIComponent('tmdb:w500:/ashfall.jpg')}` })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/img?src=${encodeURIComponent('tmdb:w500:/other.jpg')}&sig=${signer.sign('tmdb:w500:/ashfall.jpg')}` })).statusCode).toBe(403);
    const j = await app.inject({ method: 'GET', url: img(`jf:${IDS.meridian}:Primary:p1:500`) });
    expect(j.statusCode).toBe(200);
    const [jc] = find(since(n), 'jellyfin', 'GET', `/Items/${IDS.meridian}/Images/Primary`);
    expect(jc.query).toEqual({ tag: 'p1', maxWidth: '500', quality: '96' }); // round 9: higher source quality
    expect(jc.headers.authorization).toContain('Token="jf-api-key"');
    // even a correctly signed URL must parse as a TMDB/Jellyfin source
    expect((await app.inject({ method: 'GET', url: img('http://169.254.169.254/latest') })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: img('tmdb:w500:/../../etc/passwd') })).statusCode).toBe(404);
  });
  it('kids profile: passwordless login, R-rated title refused', async () => {
    const k = await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } });
    expect(k.statusCode).toBe(200);
    const ks = k.json().session as string;
    const r = await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900001', headers: { 'x-evsiu-session': ks } });
    expect(r.statusCode).toBe(403);
  });
  it('Picked for you on a kids profile: a pick over its ceiling is dropped (the adult gets it), every kept pick opens, none is unreleased', async () => {
    const c = catalog!;
    const open = async (sess: string, id: string) => (await app.inject({ method: 'GET', url: `/api/title/movie/${id}`, headers: { 'x-evsiu-session': sess } })).statusCode;
    const ks = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.kids } })).json().session as string;
    const s = c.sessions.get(ks)!;
    // the kids profile finished Ashfall, as the adult did: its related list points at 900003, a title over the kids ceiling
    c.state.ledger.record(s.userId, { key: 'movie:tmdb:900002', kind: 'movie', tmdb: 900002, title: 'Ashfall', durationSec: 6000, positionSec: 0, played: true, at: Date.now() - 86_400_000, source: 'report' });
    expect((await c.buildPicksNow(c.sessions.get(sid)!)).map((t) => t.id)).toContain('tmdb-movie-900003');
    expect(await open(ks, 'tmdb-movie-900003')).toBe(403);
    const picks = await c.buildPicksNow(s);
    expect(picks.map((t) => t.id)).not.toContain('tmdb-movie-900003');
    for (const t of picks) {
      expect(isUnreleased(t), t.id).toBe(false);
      expect(await open(ks, t.id), t.id).not.toBe(403);
    }
  });
});

describe('every upstream call matches the real API surface', () => {
  it('Jellyfin paths all exist in @jellyfin/sdk generated clients (except server-issued TranscodingUrl)', () => {
    const dir = fileURLToPath(new URL('../../node_modules/@jellyfin/sdk/lib/generated-client/api/', import.meta.url));
    const templates = new Set<string>();
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/localVarPath = `([^`]+)`/g)) templates.add(m[1]);
    const res = [...templates].map((t) => new RegExp('^' + t.replace(/\{[^}]+\}/g, '[^/]+').replace(/\./g, '\\.') + '$'));
    const jfCalls = fakes.calls.filter((c) => c.server === 'jellyfin');
    expect(jfCalls.length).toBeGreaterThan(30);
    const unknown = jfCalls.filter((c) => !res.some((r) => r.test(c.path))).map((c) => `${c.method} ${c.path}`);
    // server-issued URLs: the TranscodingUrl, and the variant playlist the transcode prestart follows from it
    expect([...new Set(unknown)].sort()).toEqual([`GET /videos/${IDS.ashfall}/main.m3u8`, `GET /videos/${IDS.ashfall}/master.m3u8`]);
  });
  it('Seerr calls all exist in seerr-api.yml with declared query params and valid bodies', () => {
    const seerrCalls = fakes.calls.filter((c) => c.server === 'seerr');
    expect(seerrCalls.length).toBeGreaterThan(15);
    for (const c of seerrCalls) {
      const m = matchOperation(c.method, c.path.replace(/^\/api\/v1/, ''));
      expect(m, `${c.method} ${c.path}`).not.toBeNull();
      expect(validateQuery(m!, c.query), `${c.method} ${c.path}`).toEqual([]);
      if (c.body && c.method !== 'GET') expect(validateRequestBody(c.method, m!.template, c.body)).toEqual([]);
    }
  });
});
