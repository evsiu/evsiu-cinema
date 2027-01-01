// Tiny fake Jellyfin + Seerr upstreams that record every request the BFF makes.
import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import * as J from '../fixtures/jellyfin';
import { checkArrRequest } from './arr-spec';
import { BRANDS } from '../../shared/catalog/brands';

export interface Call {
  server: 'jellyfin' | 'seerr' | 'tmdb' | 'netflix';
  method: string;
  path: string;
  query: Record<string, string>;
  rawQuery: string;
  headers: Record<string, string>;
  body: unknown;
}

export const seerrFixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/seerr/${name}.json`, import.meta.url), 'utf8'));

/** Photographic-ish artwork at a requested width (real TMDB/Jellyfin honour size params) for realistic byte counts. */
const artCache = new Map<string, Promise<Buffer>>();
export function fakeArt(width: number, aspect: number, seed = 1): Promise<Buffer> {
  const key = `${width}x${aspect}:${seed % 7}`;
  let p = artCache.get(key);
  if (!p) {
    p = (async () => {
      const { default: sharp } = await import('sharp');
      const w = Math.max(16, Math.min(3840, Math.round(width)));
      const h = Math.round(w * aspect);
      const hue = (seed * 47) % 360;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><radialGradient id="g" cx="0.3" cy="0.3" r="0.9"><stop offset="0" stop-color="hsl(${hue},45%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 120) % 360},40%,12%)"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.6}" cy="${h * 0.45}" r="${w * 0.25}" fill="hsl(${(hue + 200) % 360},50%,60%)" opacity="0.6"/></svg>`;
      const noise = await sharp({ create: { width: w, height: h, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 22 } } }).png().toBuffer();
      return sharp(Buffer.from(svg)).composite([{ input: noise, blend: 'overlay' }]).jpeg({ quality: 88 }).toBuffer();
    })();
    artCache.set(key, p);
  }
  return p;
}

const BRAND_LOGO_FILES = new Set(BRANDS.map((b) => b.logo));
let brandPng: Promise<Buffer> | undefined;
/** 400×120, fully transparent except an opaque dark bar in the middle */
const brandLogoPng = () =>
  (brandPng ??= import('sharp').then((m) =>
    m.default({ create: { width: 400, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 240, height: 40, channels: 4, background: { r: 20, g: 40, b: 200, alpha: 1 } } }, left: 80, top: 40 }])
      .png()
      .toBuffer(),
  ));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf00000301010018dd8db40000000049454e44ae426082', 'hex');

function record(calls: Call[], server: Call['server'], req: FastifyRequest) {
  const url = new URL(req.url, 'http://x');
  const query: Record<string, string> = {};
  // repeated keys (axios array serialisation) are joined with commas for easy assertions
  for (const [k, v] of url.searchParams) query[k] = k in query ? `${query[k]},${v}` : v;
  calls.push({ server, method: req.method, path: url.pathname, query, rawQuery: url.search, headers: req.headers as Record<string, string>, body: req.body });
}

/** Real Jellyfin/Seerr accept empty POST bodies (e.g. POST /UserFavoriteItems/{id}); Fastify's defaults would 400/415. */
function lenientBodies(app: FastifyInstance) {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => {
    try {
      done(null, body ? JSON.parse(body as string) : undefined);
    } catch {
      done(null, body);
    }
  });
}

export interface FakeState {
  ashfallInLibrary: boolean;
  ashfallPolls: string[]; // fixture names returned by successive GET /movie/900002
  requested: boolean;
  /** audit fixes: Jellyfin Live TV answers 500 (the guide must say "Live TV unavailable", not "no channels") */
  liveTvDown?: boolean;
  /** Netflix's TSV endpoint answers 503 */
  netflixDown?: boolean;
  // ---------- round 5 ----------
  /** Jellyfin user data per user → item (what POST /UserItems/{id}/UserData wrote) */
  userData: Map<string, Map<string, { PlaybackPositionTicks?: number | null; Played?: boolean | null; LastPlayedDate?: string | null; IsFavorite?: boolean }>>;
  /** Quiet Harbor: on the NAS → evicted by Maintainerr → requested → re-imported under a new item id */
  harbor: { state: 'present' | 'evicted' | 'requested'; generation: number; polls: number; seerrStale?: boolean };
  /** ephemeral library: what Seerr was asked to forget (DELETE /request/{id}, DELETE /media/{id}) */
  seerrDeleted: { requests: number[]; media: number[] };
  /** Seerr watchlist rows (starts with Ashfall; null = the fixture file as-is); POST 409s on a duplicate like real Seerr, DELETE 404s when absent */
  watchlist?: { tmdbId: number; mediaType: 'movie' | 'tv'; title: string }[] | null;
  /** Jellyfin items deleted (DELETE /Items/{id}) */
  jfDeleted?: string[];
  users: import('@jellyfin/sdk/lib/generated-client/models/index.js').UserDto[];
  userImages: Map<string, number>;
  /** Authorization headers the fake TMDB /images endpoint saw */
  tmdbAuth: string[];
  timers: { Id: string; ProgramId: string; ChannelId: string; Name: string; StartDate: string; EndDate: string; SeriesTimerId?: string }[];
  seriesTimers: { Id: string; Name: string; ChannelId: string; RecordNewOnly: boolean }[];
  closedLiveStreams: string[];
  seerrUsers: { id: number; jellyfinUserId: string; username: string; settings?: Record<string, unknown> }[];
  passwords: Map<string, string>;
  /** every Seerr request with its acting user (null = the API key's owner, i.e. the admin) */
  seerrRequests?: { user: number | null; mediaId: number; is4k: boolean }[];
}

export interface FakeOptions {
  /** serve this file for /Videos/{id}/stream (live-mode browser tests); default: 1000 bytes of 0x07 */
  media?: { body: Buffer; type: string };
  /** serve HLS from this directory for /videos/{id}/master.m3u8 and its segments */
  hlsDir?: string;
  /** what /videos/{id}/main.m3u8 answers (the piece list) */
  pieceList?: string;
  jfPort?: number;
  seerrPort?: number;
  /** serve real-sized JPEG artwork (benchmarks) instead of a 1×1 PNG */
  realisticImages?: boolean;
  /** report this local file as the Play-now copy's MediaSource.Path/Size (server-side warming tests) */
  warmFile?: { path: string; size: number };
  /** leave out the second (4K-server) item for The Long Meridian */
  no4kItem?: boolean;
  /** serve /Videos/{id}/stream at this rate (Mbps) instead of all at once */
  mediaRateMbps?: number;
  /** Quiet Harbor's file (path + size as Jellyfin reports it) — the live stack points it at the remote test reel */
  harborFile?: { path: string; size: number };
  /**
   * Jellyfin response latency (ms) for TTFF measurements (scripts/ttff.mjs): PlaybackInfo (real median ≈ 160 ms),
   * the first byte of a stream (rclone VFS / NzbDav), and every other API call
   */
  latency?: { playbackInfo?: number; stream?: number; api?: number };
  /**
   * Server-speed bench (scripts/serverbench.ts): uniform random latency ranges [min, max] ms per upstream class.
   * jellyfin: every Jellyfin API call (PlaybackInfo and streams keep `latency`); seerr: Seerr-local endpoints
   * (users, requests, watchlist); tmdb: Seerr endpoints that go through to TMDB (discover, trending, search, details,
   * people, providers) and the Netflix TSVs; images: TMDB CDN artwork. Seeded, so runs are reproducible.
   */
  latencyRange?: { jellyfin?: [number, number]; seerr?: [number, number]; tmdb?: [number, number]; images?: [number, number]; seed?: number };
  /** fixed Seerr answers by path (e.g. '/api/v1/movie/900404' → a detail with mediaInfo.status 7) — checked first */
  seerrOverrides?: Record<string, unknown>;
  /** image bench: this share of TMDB image requests answers 500 (seeded) */
  imageFailRate?: number;
  /** Jellyfin items that report a local trailer (LocalTrailerCount 1) */
  localTrailers?: string[];
  /** TMDB's /tv/{id}/season/{n}/videos, keyed "id:n" */
  seasonVideos?: Record<string, { key: string; name: string; type: string; site: string }[]>;
  /** extras beside an item's file (SpecialFeatureCount, /Items/:id/SpecialFeatures) */
  specialFeatures?: Record<string, import('@jellyfin/sdk/lib/generated-client/models/index.js').BaseItemDto[]>;
  /** test hook: Jellyfin's fMP4 HLS picture pieces (/Videos/{id}/hls1/main/{n}.mp4) wait on this before answering 404 (stuck-jump tests) */
  pieceGate?: (n: number) => Promise<unknown> | void;
  /** test hook: a picture piece request's connection closed; answered = Jellyfin had sent its reply */
  pieceClosed?: (n: number, answered: boolean) => void;
  /** test hook: a gate every Seerr request waits on (timeouts / slow-Seerr tests) */
  seerrGate?: (path: string) => Promise<unknown> | void;
  /** search coverage tests: extra library items (Movies / Series) next to the built-in fixtures */
  extraJellyfinItems?: import('@jellyfin/sdk/lib/generated-client/models/index.js').BaseItemDto[];
  /** search coverage tests: Jellyfin /Items behaves like the real one (startIndex / limit honoured, TotalRecordCount is the full count, searchTerm matches names only) */
  jellyfinPaging?: boolean;
  /** search coverage tests: GET /search (query, page) and /discover/{movies,tv} (with keywords) answered by the test */
  seerrSearch?: (query: string, page: number) => unknown;
  seerrKeywords?: Record<string, number>;
  /** more items in Jellyfin's resume / Next Up answers (sports replays, recordings, channels) */
  extraResume?: import('@jellyfin/sdk/lib/generated-client/models/index.js').BaseItemDto[];
  extraNextUp?: import('@jellyfin/sdk/lib/generated-client/models/index.js').BaseItemDto[];
  seerrDiscover?: (kind: 'movie' | 'tv', q: Record<string, string>) => unknown;
}

/** TMDB videos for The Long Meridian as Seerr maps them: a featurette, a teaser, an unofficial and an official trailer */
export const FAKE_VIDEOS = [
  { url: 'https://www.youtube.com/watch?v=Featurette1', key: 'Featurette1', name: 'Making of', size: 1080, type: 'Featurette', site: 'YouTube' },
  { url: 'https://www.youtube.com/watch?v=TeaserAAAA1', key: 'TeaserAAAA1', name: 'Teaser', size: 1080, type: 'Teaser', site: 'YouTube' },
  { url: 'https://www.youtube.com/watch?v=FanCut00001', key: 'FanCut00001', name: 'Trailer 2', size: 720, type: 'Trailer', site: 'YouTube' },
  { url: 'https://www.youtube.com/watch?v=Official001', key: 'Official001', name: 'Official Trailer', size: 2160, type: 'Trailer', site: 'YouTube' },
];

/** mulberry32: a small seeded PRNG for reproducible fake latencies */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- round 4: merged catalog ----------
const NF_DIR = new URL('../fixtures/netflix/', import.meta.url);
const NF_SNAPSHOT = JSON.parse(readFileSync(new URL('netflix-top10-2026-10-04.json', NF_DIR), 'utf8')) as { us: { films: string[]; tv: [string, string][] }; global: Record<string, string[]> };
/** provider list with made-up ids (the BFF must resolve them by name — real TMDB ids would hide hardcoding) */
export const FAKE_PROVIDERS = [
  { id: 1008, name: 'Netflix', logoPath: '/n.png', displayPriority: 1 },
  { id: 2899, name: 'Max', logoPath: '/m.png', displayPriority: 2 },
  { id: 1337, name: 'Disney Plus', logoPath: '/d.png', displayPriority: 3 },
  { id: 1009, name: 'Amazon Prime Video', logoPath: '/p.png', displayPriority: 4 },
  { id: 1350, name: 'Apple TV Plus', logoPath: '/a.png', displayPriority: 5 },
  { id: 2, name: 'Apple TV', logoPath: '/a2.png', displayPriority: 6 },
  { id: 1015, name: 'Hulu', logoPath: '/h.png', displayPriority: 7 },
  { id: 1531, name: 'Paramount Plus', logoPath: '/pp.png', displayPriority: 8 },
  { id: 1386, name: 'Peacock Premium', logoPath: '/pk.png', displayPriority: 9 },
  { id: 77, name: 'Some Rental Store', logoPath: '/r.png', displayPriority: 50 },
];
const h32 = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
// ---------- round 8: certification fixtures (kids) ----------
/**
 * Real-world shapes of the round-7 audit's kids leak: adult animation / anime that reaches discovery lists (trending,
 * Animation discover pages) WITHOUT a certification on the list result — only Seerr's movie / TV detail carries it.
 * Titles are placeholders named after the leak pattern; certifications are what the detail endpoints return.
 */
export const CERT_FIXTURES: { id: number; kind: 'movie' | 'tv'; title: string; genreIds: number[]; cert: string; lang?: string }[] = [
  { id: 990001, kind: 'tv', title: 'Adult Animated Sitcom (TV-MA)', genreIds: [16, 35], cert: 'TV-MA' },
  { id: 990002, kind: 'tv', title: 'Adult Animated Superhero (TV-MA)', genreIds: [16, 10759], cert: 'TV-MA' },
  { id: 990003, kind: 'tv', title: 'Animated Family Satire (TV-14)', genreIds: [16, 35, 10751], cert: 'TV-14' },
  { id: 990004, kind: 'movie', title: 'Anime Feature (R)', genreIds: [16, 28], cert: 'R', lang: 'ja' },
  { id: 990005, kind: 'tv', title: 'Preschool Cartoon (TV-Y)', genreIds: [16, 10762], cert: 'TV-Y' },
  { id: 990006, kind: 'movie', title: 'Family Animated Feature (PG)', genreIds: [16, 10751], cert: 'PG' },
  { id: 990007, kind: 'tv', title: 'Unrated Anime Series', genreIds: [16], cert: '', lang: 'ja' },
  { id: 990008, kind: 'movie', title: 'Family Feature Without US Rating', genreIds: [10751, 16], cert: '' },
  { id: 990009, kind: 'movie', title: 'Family Animated Feature 2 (G)', genreIds: [16, 10751], cert: 'G' },
  { id: 990010, kind: 'movie', title: 'Family Animated Feature 3 (PG)', genreIds: [16, 10751, 35], cert: 'PG' },
  { id: 990011, kind: 'movie', title: 'Family Animated Feature 4 (G)', genreIds: [16, 10751], cert: 'G' },
  { id: 990012, kind: 'tv', title: 'Preschool Cartoon 2 (TV-Y7)', genreIds: [16, 10762], cert: 'TV-Y7' },
  { id: 990013, kind: 'tv', title: 'Preschool Cartoon 3 (TV-G)', genreIds: [16, 10762, 10751], cert: 'TV-G' },
  { id: 990014, kind: 'tv', title: 'Preschool Cartoon 4 (TV-Y)', genreIds: [16, 10762], cert: 'TV-Y' },
];
const certFixture = (kind: 'movie' | 'tv', id: number) => CERT_FIXTURES.find((c) => c.kind === kind && c.id === id);
function certListItem(c: (typeof CERT_FIXTURES)[number]) {
  const common = { id: c.id, overview: 'Certification fixture.', posterPath: `/cf${c.id}.jpg`, backdropPath: `/cfb${c.id}.jpg`, genreIds: c.genreIds, popularity: 900, voteAverage: 7.5, voteCount: 2000, originalLanguage: c.lang ?? 'en', mediaInfo: undefined };
  return c.kind === 'movie'
    ? { ...common, mediaType: 'movie', title: c.title, originalTitle: c.title, releaseDate: '2025-06-01', adult: false, video: false }
    : { ...common, mediaType: 'tv', name: c.title, originalName: c.title, firstAirDate: '2021-03-01', originCountry: ['US'] };
}
function certDetail(c: (typeof CERT_FIXTURES)[number]) {
  const base = { id: c.id, overview: 'Certification fixture.', posterPath: `/cf${c.id}.jpg`, backdropPath: `/cfb${c.id}.jpg`, genres: c.genreIds.map((id) => ({ id, name: String(id) })), voteAverage: 7.5, popularity: 900, originalLanguage: c.lang ?? 'en' };
  return c.kind === 'movie'
    ? { ...base, title: c.title, releaseDate: '2025-06-01', runtime: 100, adult: false, video: false, status: 'Released', releases: { results: [{ iso_3166_1: 'GB', release_dates: [{ certification: '12A', type: 3 }] }, ...(c.cert ? [{ iso_3166_1: 'US', release_dates: [{ certification: '', type: 1 }, { certification: c.cert, type: 3 }] }] : [])] }, credits: { cast: [], crew: [] } }
    : { ...base, name: c.title, firstAirDate: '2021-03-01', episodeRunTime: [22], numberOfSeasons: 1, seasons: [], status: 'Returning Series', contentRatings: { results: [{ iso_3166_1: 'DE', rating: '12' }, ...(c.cert ? [{ iso_3166_1: 'US', rating: c.cert }] : [])] }, credits: { cast: [], crew: [] } };
}

/** a discover-pool series (not on the NAS): two seasons of four episodes */
function fixtureSeries(id: number) {
  const n = id - 970000;
  return {
    id, name: `Fixture Series ${n}`, originalName: `Fixture Series ${n}`, overview: 'Placeholder fixture title.', posterPath: `/fx${id}.jpg`, backdropPath: `/fxb${id}.jpg`, genres: [{ id: 18, name: 'Drama' }],
    voteAverage: 7.1, popularity: 300, originalLanguage: 'en', firstAirDate: '2023-09-01', episodeRunTime: [45], numberOfSeasons: 2, status: 'Returning Series',
    seasons: [1, 2].map((sn) => ({ id: 8000 + sn, airDate: '2024-01-01', episodeCount: 4, name: `Season ${sn}`, overview: '', posterPath: null, seasonNumber: sn })),
    contentRatings: { results: [{ iso_3166_1: 'US', rating: 'TV-14' }] }, credits: { cast: [], crew: [] }, relatedVideos: [], mediaInfo: undefined,
  };
}

/** Deterministic discover pages: a pool of 60 placeholder titles per media type, so services overlap (badges) */
export function fakeDiscover(kind: 'movie' | 'tv', q: Record<string, string>) {
  const page = Number(q.page ?? 1);
  // a service's plain popularity list draws from a wider pool (120) than the genre lists (60), like real catalogs where
  // a service's most popular titles aren't all in the category rows — so "Popular on" rows have fresh titles
  const size = q.genre || q.keywords || q.primaryReleaseDateGte || q.firstAirDateGte ? 60 : 120;
  // the window, not its date, picks the slice: a date in the key moved the slice every day, and one day (11 Dec 2026) Coming Soon's
  // not-yet-released copies landed on the Top 10's titles and hid the row (a test that passed or failed by the calendar)
  const gte = q.primaryReleaseDateGte ?? q.firstAirDateGte ?? '';
  const window = gte ? (gte > new Date().toISOString().slice(0, 10) ? 'upcoming' : 'since') : '';
  const offset = h32(`${q.watchProviders ?? ''}|${q.genre ?? ''}|${q.keywords ?? ''}|${window}`) % size;
  const results = Array.from({ length: 20 }, (_, i) => {
    const n = (offset + i * 7 + (page - 1) * 3) % size;
    const id = (kind === 'movie' ? 960000 : 970000) + n;
    const genre = Number((q.genre ?? '18').split('|')[0]);
    const common = { id, overview: 'Placeholder fixture title.', posterPath: `/fx${id}.jpg`, backdropPath: `/fxb${id}.jpg`, genreIds: [genre], popularity: 500 - i * 10 - n, voteAverage: 7.1, voteCount: 400 + n * 10, originalLanguage: n % 9 === 0 ? 'ko' : n % 11 === 0 ? 'ja' : 'en', mediaInfo: undefined };
    return kind === 'movie'
      ? { ...common, mediaType: 'movie', title: `Fixture Film ${n}`, originalTitle: `Fixture Film ${n}`, releaseDate: q.primaryReleaseDateGte ?? '2024-03-01', adult: false, video: false }
      : { ...common, mediaType: 'tv', name: `Fixture Series ${n}`, originalName: `Fixture Series ${n}`, firstAirDate: q.firstAirDateGte ?? '2023-09-01', originCountry: ['US'] };
  });
  // Animation / family / kids pages lead with the certification fixtures — even when a certification ceiling was asked
  // for (TMDB's filter doesn't reach every title), so the BFF's own detail check is what keeps kids safe
  const genres = (q.genre ?? '').split(/[|,]/).map(Number);
  if (page === 1 && genres.some((g) => g === 16 || g === 10751 || g === 10762)) {
    const extra = CERT_FIXTURES.filter((c) => c.kind === kind && c.genreIds.some((g) => genres.includes(g))).map(certListItem);
    results.splice(0, extra.length, ...(extra as typeof results));
  }
  return { page, totalPages: 5, totalResults: 100, results };
}
/** search results for the Netflix chart titles (exact title + a decoy with the same words, so matching must be exact) */
function fakeChartSearch(query: string) {
  const films = new Set([...NF_SNAPSHOT.us.films, ...NF_SNAPSHOT.global.films_non_en]);
  const tv = new Set([...NF_SNAPSHOT.us.tv.map(([t]) => t), ...NF_SNAPSHOT.global.tv_non_en]);
  const isFilm = films.has(query);
  const isTv = tv.has(query);
  if (!isFilm && !isTv) return null;
  const id = 980000 + (h32(query) % 9000);
  const base = { overview: 'Matched chart title (fixture).', posterPath: `/nf${id}.jpg`, backdropPath: `/nfb${id}.jpg`, genreIds: [isFilm ? 28 : 18], popularity: 300, voteAverage: 7, voteCount: 900, originalLanguage: 'en' };
  const hit = isFilm ? { ...base, id, mediaType: 'movie', title: query, releaseDate: '2026-09-20' } : { ...base, id, mediaType: 'tv', name: query, firstAirDate: '2026-09-20' };
  const decoy = isFilm ? { ...base, id: id + 1, mediaType: 'movie', title: `${query} 2`, popularity: 999, releaseDate: '2020-01-01' } : { ...base, id: id + 1, mediaType: 'tv', name: `${query} Returns`, popularity: 999, firstAirDate: '2020-01-01' };
  return { page: 1, totalPages: 1, totalResults: 2, results: [decoy, hit] };
}

export async function startFakes(opts: FakeOptions = {}): Promise<{ jellyfin: FastifyInstance; seerr: FastifyInstance; jfUrl: string; seerrUrl: string; calls: Call[]; state: FakeState; hls: { master?: string }; close: () => Promise<void> }> {
  const calls: Call[] = [];
  /** test hook: what Jellyfin's master.m3u8 says */
  const hls: { master?: string } = {};
  const state: FakeState = {
    ashfallInLibrary: false,
    ashfallPolls: ['movie-ashfall-pending', 'movie-ashfall-processing', 'movie-ashfall-downloading', 'movie-ashfall-mounted', 'movie-ashfall-available'],
    requested: false,
    userData: new Map(),
    harbor: { state: 'present', generation: 1, polls: 0 },
    seerrDeleted: { requests: [], media: [] },
    watchlist: [{ tmdbId: 900002, mediaType: 'movie', title: 'Ashfall' }],
    users: J.users.map((u) => ({ ...u, Policy: u.Policy ? { ...u.Policy } : undefined })),
    userImages: new Map(),
    tmdbAuth: [],
    timers: [],
    seriesTimers: [],
    closedLiveStreams: [],
    seerrUsers: [{ id: 1, jellyfinUserId: J.IDS.edison, username: 'Edison' }, { id: 3, jellyfinUserId: J.IDS.kids, username: 'Kids' }],
    passwords: new Map(),
  };

  // ---------------- Jellyfin ----------------
  const jf = Fastify({ forceCloseConnections: true });
  if (opts.latency) {
    const L = opts.latency;
    jf.addHook('onRequest', async (req) => {
      const path = req.url.split('?')[0];
      const ms = path.endsWith('/PlaybackInfo') ? L.playbackInfo : /^\/Videos\/[^/]+\/stream/.test(path) ? L.stream : L.api;
      if (ms) await new Promise((r) => setTimeout(r, ms));
    });
  }
  const LR = opts.latencyRange;
  const rnd = prng(LR?.seed ?? 42);
  const wait = (r?: [number, number]) => (r ? new Promise((res) => setTimeout(res, r[0] + rnd() * (r[1] - r[0]))) : undefined);
  if (LR?.jellyfin) {
    jf.addHook('onRequest', async (req) => {
      const path = req.url.split('?')[0];
      if (path.endsWith('/PlaybackInfo') || /^\/[Vv]ideos\//.test(path) || /\/Images\//.test(path)) return;
      await wait(LR.jellyfin);
    });
  }
  lenientBodies(jf);
  jf.addHook('onRequest', async (req) => record(calls, 'jellyfin', req));
  jf.addHook('preHandler', async (req) => {
    const c = calls.findLast((x) => x.server === 'jellyfin' && x.path === new URL(req.url, 'http://x').pathname);
    if (c) c.body = req.body;
  });
  const harbor = () => (stateRef.harbor.state === 'present' ? [J.harborItem(stateRef.harbor.generation, opts.harborFile?.path, opts.harborFile?.size)] : []);
  const all = () => [J.meridian, ...(opts.no4kItem ? [] : [J.meridian4k]), J.lowtide, ...(J.episodes), ...(stateRef.ashfallInLibrary ? [J.ashfallItem] : []), ...harbor(), ...J.channels, ...(opts.extraJellyfinItems ?? [])];
  const stateRef = state;
  /** an item with the requesting user's stored user data on top */
  const withUd = (it: import('@jellyfin/sdk/lib/generated-client/models/index.js').BaseItemDto, userId?: string | null) => {
    const ud = userId ? state.userData.get(userId)?.get(it.Id!) : undefined;
    return ud ? { ...it, UserData: { ...it.UserData, ...ud, ItemId: it.Id } } : it;
  };
  jf.get('/Users', async () => state.users);
  jf.get('/Users/Public', async () => state.users);
  jf.post<{ Body: { Username: string; Pw: string } }>('/Users/AuthenticateByName', async (req, reply) => {
    if (req.body.Username === 'Edison' && req.body.Pw === '1234') return J.authResult;
    if (req.body.Username === 'Kids' && !req.body.Pw) return { ...J.authResult, AccessToken: 'user-token-kids', User: J.users[1] };
    // profiles created through the admin API
    const u = state.users.find((x) => x.Name === req.body.Username && x.Id !== J.IDS.edison && x.Id !== J.IDS.kids);
    if (u && ((state.passwords.get(u.Id!) ?? '') === '' || state.passwords.get(u.Id!) === (req.body.Pw ?? ''))) return { ...J.authResult, AccessToken: `user-token-${u.Id}`, User: u };
    return reply.code(401).send('Invalid username or password');
  });
  jf.get('/UserItems/Resume', async () => (opts.extraResume ? { ...J.resume, Items: [...(J.resume.Items ?? []), ...opts.extraResume] } : J.resume));
  jf.get('/Shows/NextUp', async () => (opts.extraNextUp ? { ...J.nextUp, Items: [...(J.nextUp.Items ?? []), ...opts.extraNextUp] } : J.nextUp));
  jf.get('/Items/Latest', async () => J.latest);
  jf.get<{ Querystring: Record<string, string> }>('/Items', async (req) => {
    const q = new URL(req.url, 'http://x').searchParams;
    if (q.get('isFavorite') === 'true') return J.favorites;
    const ids = [...q.getAll('ids'), ...q.getAll('Ids')].flatMap((x) => x.split(','));
    if (ids.length) {
      const hit = all().filter((i) => ids.includes(i.Id!)).map((i) => withUd(i, q.get('userId')));
      return { Items: hit, TotalRecordCount: hit.length, StartIndex: 0 };
    }
    const filters = q.getAll('filters').flatMap((x) => x.split(','));
    if (filters.includes('IsResumable') || filters.includes('IsPlayed')) {
      const mine = state.userData.get(q.get('userId') ?? '') ?? new Map();
      const hit = all()
        .filter((i) => i.Type === 'Movie' || i.Type === 'Episode')
        .map((i) => withUd(i, q.get('userId')))
        .filter((i) => mine.has(i.Id!) && (filters.includes('IsPlayed') ? i.UserData?.Played : (i.UserData?.PlaybackPositionTicks ?? 0) > 0 && !i.UserData?.Played));
      return { Items: hit, TotalRecordCount: hit.length, StartIndex: 0 };
    }
    // the Sports library (Sportarr's imports): one recorded match; every other parentId behaves as before
    if (q.get('parentId') === 'lib-sports') {
      const ev = { Id: 'sp-ep-1', Name: 'Harbour City vs Lakeshore', Type: 'Episode', SeriesName: 'Coastal Football League', PremiereDate: new Date(Date.now() - 86_400_000).toISOString(), LocationType: 'FileSystem', Genres: ['Sports'], ImageTags: {} };
      return { Items: [ev], TotalRecordCount: 1, StartIndex: 0 };
    }
    let items = all().filter((i) => i.Type === 'Movie' || i.Type === 'Series');
    if (q.get('hasTmdbId') === 'true') items = items.filter((i) => i.ProviderIds?.Tmdb);
    const term = q.get('searchTerm');
    if (term) items = items.filter((i) => i.Name?.toLowerCase().includes(term.toLowerCase()));
    if (opts.jellyfinPaging) {
      const gen = q.getAll('genres').flatMap((x) => x.split('|'));
      if (gen.length) items = items.filter((i) => gen.some((g) => (i.Genres ?? []).includes(g)));
      const kinds = q.getAll('includeItemTypes').flatMap((x) => x.split(','));
      if (kinds.length) items = items.filter((i) => kinds.includes(i.Type ?? ''));
      const sort = q.get('sortBy') ?? '';
      if (sort.startsWith('DateCreated')) items = [...items].sort((a, b) => String(b.DateCreated ?? '').localeCompare(String(a.DateCreated ?? '')));
      else items = [...items].sort((a, b) => String(a.SortName ?? a.Name ?? '').localeCompare(String(b.SortName ?? b.Name ?? '')));
      const start = Number(q.get('startIndex') ?? 0);
      const limit = q.get('limit') ? Number(q.get('limit')) : items.length;
      return { Items: items.slice(start, start + limit), TotalRecordCount: items.length, StartIndex: start };
    }
    return { Items: items, TotalRecordCount: items.length, StartIndex: Number(q.get('startIndex') ?? 0) };
  });
  // round 11: an item's local trailers (the item's own file stands in for its trailer)
  jf.get<{ Params: { id: string } }>('/Items/:id/LocalTrailers', async (req) => {
    const it = all().find((i) => i.Id === req.params.id);
    return it && opts.localTrailers?.includes(it.Id!) ? [{ ...it, Name: `${it.Name} (Trailer)` }] : [];
  });
  jf.get<{ Params: { id: string } }>('/Items/:id/SpecialFeatures', async (req) => opts.specialFeatures?.[req.params.id] ?? []);
  jf.get<{ Params: { id: string }; Querystring: { userId?: string } }>('/Items/:id', async (req, reply) => {
    const it = all().find((i) => i.Id === req.params.id) ?? Object.values(opts.specialFeatures ?? {}).flat().find((i) => i.Id === req.params.id);
    if (it && opts.specialFeatures?.[it.Id!]) return { ...withUd(it, req.query.userId), SpecialFeatureCount: opts.specialFeatures[it.Id!]!.length };
    if (it && opts.localTrailers?.includes(it.Id!)) return { ...withUd(it, req.query.userId), LocalTrailerCount: 1 };
    return it ? withUd(it, req.query.userId) : reply.code(404).send();
  });
  jf.get('/Shows/:id/Seasons', async () => J.seasons);
  jf.get<{ Params: { id: string } }>('/Shows/:id/Episodes', async (req) => {
    const start = new URL(req.url, 'http://x').searchParams.get('startItemId');
    const list = [...J.episodes, ...(opts.extraJellyfinItems ?? []).filter((i) => i.Type === 'Episode' && i.SeriesId === req.params.id && i.ParentIndexNumber === 0)];
    const eps = start ? list.slice(list.findIndex((e) => e.Id === start)) : list;
    return { Items: eps, TotalRecordCount: eps.length, StartIndex: 0 };
  });
  jf.post<{ Params: { id: string } }>('/Items/:id/PlaybackInfo', async (req) => {
    if (req.params.id === J.IDS.ashfall) return J.playbackInfoTranscode;
    const h = harbor()[0];
    if (h && req.params.id === h.Id) return { PlaySessionId: `ps-h${state.harbor.generation}-${state.closedLiveStreams.length}-${Date.now()}`, MediaSources: h.MediaSources!.map((m) => ({ ...m, SupportsDirectPlay: true, SupportsDirectStream: true, SupportsTranscoding: true, MediaStreams: h.MediaStreams })) };
    const ch = J.channels.find((c) => c.Id === req.params.id);
    if (ch) return { PlaySessionId: `ps-live-${ch.ChannelNumber}`, MediaSources: [{ Id: `live-${ch.Id}`, Container: 'ts', IsInfiniteStream: true, LiveStreamId: `ls-${ch.ChannelNumber}`, SupportsDirectPlay: false, SupportsDirectStream: false, SupportsTranscoding: true, TranscodingUrl: `/videos/${ch.Id}/master.m3u8?LiveStreamId=ls-${ch.ChannelNumber}&PlaySessionId=ps-live`, MediaStreams: [{ Type: 'Video', Index: 0, Codec: 'mpeg2video', Width: 1920, Height: 1080 }, { Type: 'Audio', Index: 1, Codec: 'ac3', Channels: 6, IsDefault: true }] }] };
    if (req.params.id === J.IDS.meridian4k) return J.playbackInfoDirect4k;
    const base = J.playbackInfoDirect;
    return opts.warmFile ? { ...base, MediaSources: base.MediaSources!.map((m) => ({ ...m, Path: opts.warmFile!.path, Size: opts.warmFile!.size, Bitrate: 18_000_000 })) } : base;
  });
  // round 3: library roots + per-library refresh (scan after Radarr/Sonarr import)
  jf.get('/Library/VirtualFolders', async () => [
    { Name: 'Movies', CollectionType: 'movies', ItemId: 'lib-movies', Locations: ['/mnt/media/movies'] },
    { Name: 'Movies 4K', CollectionType: 'movies', ItemId: 'lib-movies-4k', Locations: ['/mnt/media/movies-4k'] },
    { Name: 'Shows', CollectionType: 'tvshows', ItemId: 'lib-shows', Locations: ['/mnt/media/tv'] },
    { Name: 'Sports', CollectionType: 'tvshows', ItemId: 'lib-sports', Locations: ['/mnt/media/sports'] },
    // Jellyfin's Live TV recordings (DVR): no collection type, its own folder (the NAS has one: /config/data/livetv/recordings)
    { Name: 'Recordings', CollectionType: null, ItemId: 'lib-recordings', Locations: ['/config/data/livetv/recordings'] },
  ]);
  jf.post('/Items/:id/Refresh', async (_req, reply) => reply.code(204).send());
  // ephemeral library: the janitor removes the items of deleted files (DELETE /Items/{itemId}, server key)
  jf.delete<{ Params: { id: string } }>('/Items/:id', async (req, reply) => {
    (state.jfDeleted ??= []).push(req.params.id);
    return reply.code(204).send();
  });
  jf.get<{ Params: { id: string } }>('/MediaSegments/:id', async (req) => (req.params.id === J.IDS.meridian ? J.segments : { Items: [], TotalRecordCount: 0, StartIndex: 0 }));
  for (const p of ['/Sessions/Playing', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped', '/Sessions/Playing/Ping']) jf.post(p, async (_req, reply) => reply.code(204).send());
  // the flag is kept per user (an ids= read shows it), like Jellyfin's user data
  const fav = (userId: string | undefined, id: string, on: boolean) => {
    if (!userId) return;
    const mine = state.userData.get(userId) ?? new Map();
    mine.set(id, { ...(mine.get(id) ?? {}), IsFavorite: on });
    state.userData.set(userId, mine);
  };
  jf.post<{ Params: { id: string }; Querystring: { userId?: string } }>('/UserFavoriteItems/:id', async (req) => (fav(req.query.userId, req.params.id, true), { IsFavorite: true, Played: false, Key: 'k', ItemId: req.params.id }));
  jf.delete<{ Params: { id: string }; Querystring: { userId?: string } }>('/UserFavoriteItems/:id', async (req) => (fav(req.query.userId, req.params.id, false), { IsFavorite: false, Played: false, Key: 'k', ItemId: req.params.id }));
  // round 2: played state, remote-control sessions, SyncPlay
  jf.post<{ Params: { id: string } }>('/UserPlayedItems/:id', async (req) => ({ Played: true, Key: 'k', ItemId: req.params.id }));
  jf.delete<{ Params: { id: string } }>('/UserPlayedItems/:id', async (req) => ({ Played: false, Key: 'k', ItemId: req.params.id }));
  jf.get('/Sessions', async () => [
    { Id: 'sess-tv', DeviceId: 'evsiu-cinema-bff-tv', DeviceName: 'Living Room S95', Client: 'evsiu Media', SupportsRemoteControl: true, NowPlayingItem: { Name: 'The Long Meridian' } },
    { Id: 'sess-shield', DeviceId: 'shield-1', DeviceName: 'SHIELD Android TV', Client: 'Jellyfin Android TV', SupportsRemoteControl: true },
    { Id: 'sess-web', DeviceId: 'web-1', DeviceName: 'Chrome', Client: 'Jellyfin Web', SupportsRemoteControl: false },
  ]);
  jf.post('/Sessions/:id/Playing/:command', async (_req, reply) => reply.code(204).send());
  jf.post('/Sessions/:id/Playing', async (_req, reply) => reply.code(204).send());
  // SyncPlay: Jellyfin before 10.9 answers POST /SyncPlay/New with 204 (no GroupInfoDto); the group then shows in the list
  const syncGroups: { GroupId: string; GroupName: string; State: string; Participants: string[]; LastUpdatedAt: string }[] = [{ GroupId: 'g1', GroupName: 'Movie night', State: 'Idle', Participants: ['Edison'], LastUpdatedAt: '2026-10-13T10:00:00Z' }];
  jf.get('/SyncPlay/List', async () => syncGroups);
  jf.post<{ Body: { GroupName?: string } }>('/SyncPlay/New', async (req, reply) => {
    syncGroups.push({ GroupId: `g${syncGroups.length + 1}`, GroupName: req.body?.GroupName ?? 'Group', State: 'Idle', Participants: ['Edison'], LastUpdatedAt: '2026-10-13T10:05:00Z' });
    return reply.code(204).send();
  });
  for (const p of ['/SyncPlay/Join', '/SyncPlay/Leave', '/SyncPlay/Pause', '/SyncPlay/Unpause', '/SyncPlay/Seek', '/SyncPlay/SetNewQueue', '/SyncPlay/Ready', '/SyncPlay/Buffering']) jf.post(p, async (_req, reply) => reply.code(204).send());
  // user data: GET/POST /UserItems/{itemId}/UserData?userId= (stored per user, overlaid on items)
  jf.get<{ Params: { id: string }; Querystring: { userId?: string } }>('/UserItems/:id/UserData', async (req) => {
    const it = all().find((i) => i.Id === req.params.id);
    return { ...(it ? withUd(it, req.query.userId).UserData : {}), Key: 'k', ItemId: req.params.id };
  });
  jf.post<{ Params: { id: string }; Querystring: { userId?: string }; Body: Record<string, unknown> }>('/UserItems/:id/UserData', async (req) => {
    const u = req.query.userId ?? 'anon';
    const m = state.userData.get(u) ?? new Map();
    m.set(req.params.id, { ...(m.get(req.params.id) ?? {}), ...(req.body as object) });
    state.userData.set(u, m);
    return { ...m.get(req.params.id), Key: 'k', ItemId: req.params.id };
  });
  // playback reports also move the user's position (like Jellyfin)
  jf.addHook('preHandler', async (req) => {
    if (!req.url.startsWith('/Sessions/Playing')) return;
    const b = req.body as { ItemId?: string; PositionTicks?: number } | undefined;
    const auth = String(req.headers.authorization ?? '');
    const tok = auth.match(/user-token-([0-9a-f]{32})/);
    const user = auth.includes('user-token-kids') ? J.IDS.kids : tok ? tok[1] : J.IDS.edison;
    if (!b?.ItemId) return;
    const m = state.userData.get(user) ?? new Map();
    m.set(b.ItemId, { ...(m.get(b.ItemId) ?? {}), PlaybackPositionTicks: b.PositionTicks ?? 0, LastPlayedDate: new Date().toISOString() });
    state.userData.set(user, m);
  });
  // ---------- users (admin API) ----------
  jf.post<{ Body: { Name: string; Password?: string } }>('/Users/New', async (req, reply) => {
    if (state.users.some((u) => u.Name?.toLowerCase() === req.body.Name.toLowerCase())) return reply.code(400).send('A user with the same name already exists.');
    const id = `dddd0000bbbbccccddddeeee${String(state.users.length).padStart(8, '0')}`;
    const u = { Id: id, Name: req.body.Name, HasPassword: !!req.body.Password, HasConfiguredPassword: !!req.body.Password, Policy: { IsAdministrator: false, AuthenticationProviderId: 'Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider', PasswordResetProviderId: 'Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider' } };
    state.users.push(u);
    state.passwords.set(id, req.body.Password ?? '');
    return u;
  });
  jf.get<{ Params: { id: string } }>('/Users/:id', async (req, reply) => state.users.find((u) => u.Id === req.params.id) ?? reply.code(404).send());
  // 10.11: POST /Users?userId= (the SDK's updateUser; the old /Users/{id} route is gone)
  jf.post<{ Querystring: { userId?: string }; Body: { Name?: string } }>('/Users', async (req, reply) => {
    const u = state.users.find((x) => x.Id === req.query.userId);
    if (!u) return reply.code(404).send();
    u.Name = req.body.Name ?? u.Name;
    return reply.code(204).send();
  });
  jf.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/Users/:id/Policy', async (req, reply) => {
    const u = state.users.find((x) => x.Id === req.params.id);
    if (!u) return reply.code(404).send();
    u.Policy = req.body as unknown as typeof u.Policy;
    return reply.code(204).send();
  });
  jf.post<{ Querystring: { userId?: string }; Body: { NewPw?: string; ResetPassword?: boolean } }>('/Users/Password', async (req, reply) => {
    const u = state.users.find((x) => x.Id === req.query.userId);
    if (!u) return reply.code(404).send();
    u.HasPassword = !req.body.ResetPassword && !!req.body.NewPw;
    state.passwords.set(u.Id!, req.body.ResetPassword ? '' : req.body.NewPw ?? '');
    return reply.code(204).send();
  });
  jf.delete<{ Params: { id: string } }>('/Users/:id', async (req, reply) => {
    state.users = state.users.filter((u) => u.Id !== req.params.id);
    return reply.code(204).send();
  });
  jf.post<{ Querystring: { userId?: string }; Body: string }>('/UserImage', async (req, reply) => {
    const body = typeof req.body === 'string' ? req.body : '';
    // Jellyfin reads the body as base64 image data
    const bytes = Buffer.from(body, 'base64');
    if (!req.query.userId || bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) return reply.code(400).send('expected base64 PNG');
    state.userImages.set(req.query.userId, bytes.length);
    const u = state.users.find((x) => x.Id === req.query.userId);
    if (u) u.PrimaryImageTag = `img${bytes.length}`;
    return reply.code(204).send();
  });
  jf.delete<{ Querystring: { userId?: string } }>('/UserImage', async (req, reply) => {
    if (req.query.userId) state.userImages.delete(req.query.userId);
    return reply.code(204).send();
  });
  // ---------- Live TV ----------
  jf.get<{ Querystring: { userId?: string } }>('/LiveTv/Channels', async (req, reply) => {
    if (state.liveTvDown) return reply.code(500).send({ error: 'Live TV is not configured' });
    const items = J.channels.map((c) => withUd(c, req.query.userId));
    return { Items: items, TotalRecordCount: items.length, StartIndex: 0 };
  });
  const programsNow = () =>
    J.programs(Date.now()).map((p) => {
      const t = state.timers.find((x) => x.ProgramId === p.Id);
      const st = state.seriesTimers.find((x) => x.Id === `st-${p.SeriesId}`);
      return { ...p, TimerId: t?.Id, SeriesTimerId: st?.Id };
    });
  jf.post<{ Body: { ChannelIds?: string[]; MinEndDate?: string; MaxStartDate?: string } }>('/LiveTv/Programs', async (req) => {
    const b = req.body ?? {};
    const items = programsNow().filter((p) => (!b.ChannelIds || b.ChannelIds.includes(p.ChannelId!)) && (!b.MinEndDate || p.EndDate! > b.MinEndDate) && (!b.MaxStartDate || p.StartDate! < b.MaxStartDate));
    return { Items: items, TotalRecordCount: items.length, StartIndex: 0 };
  });
  jf.get<{ Querystring: { programId: string } }>('/LiveTv/Timers/Defaults', async (req, reply) => {
    const p = programsNow().find((x) => x.Id === req.query.programId);
    if (!p) return reply.code(404).send();
    return { ProgramId: p.Id, ChannelId: p.ChannelId, ChannelName: J.channels.find((c) => c.Id === p.ChannelId)?.Name, Name: p.Name, StartDate: p.StartDate, EndDate: p.EndDate, PrePaddingSeconds: 60, PostPaddingSeconds: 300, RecordNewOnly: false, RecordAnyChannel: false, Days: [], KeepUpTo: 0 };
  });
  jf.post<{ Body: { ProgramId: string; ChannelId: string; Name: string; StartDate: string; EndDate: string } }>('/LiveTv/Timers', async (req, reply) => {
    state.timers.push({ Id: `tm${state.timers.length + 1}`, ProgramId: req.body.ProgramId, ChannelId: req.body.ChannelId, Name: req.body.Name, StartDate: req.body.StartDate, EndDate: req.body.EndDate });
    return reply.code(204).send();
  });
  jf.delete<{ Params: { id: string } }>('/LiveTv/Timers/:id', async (req, reply) => {
    if (!state.timers.some((t) => t.Id === req.params.id)) return reply.code(404).send();   // like Jellyfin: ResourceNotFoundException
    state.timers = state.timers.filter((t) => t.Id !== req.params.id);
    return reply.code(204).send();
  });
  jf.get('/LiveTv/Timers', async () => ({ Items: state.timers.map((t) => ({ ...t, Status: Date.parse(t.StartDate) <= Date.now() ? 'InProgress' : 'New', ChannelName: J.channels.find((c) => c.Id === t.ChannelId)?.Name })), TotalRecordCount: state.timers.length, StartIndex: 0 }));
  jf.post<{ Body: { ProgramId: string; ChannelId: string; Name: string; RecordNewOnly?: boolean } }>('/LiveTv/SeriesTimers', async (req, reply) => {
    const p = programsNow().find((x) => x.Id === req.body.ProgramId);
    state.seriesTimers.push({ Id: `st-${p?.SeriesId ?? req.body.ProgramId}`, Name: req.body.Name, ChannelId: req.body.ChannelId, RecordNewOnly: !!req.body.RecordNewOnly });
    return reply.code(204).send();
  });
  jf.get('/LiveTv/SeriesTimers', async () => ({ Items: state.seriesTimers, TotalRecordCount: state.seriesTimers.length, StartIndex: 0 }));
  jf.delete<{ Params: { id: string } }>('/LiveTv/SeriesTimers/:id', async (req, reply) => {
    state.seriesTimers = state.seriesTimers.filter((t) => t.Id !== req.params.id);
    return reply.code(204).send();
  });
  jf.get('/LiveTv/Recordings', async () => {
    const items = state.timers
      .filter((t) => Date.parse(t.StartDate) <= Date.now())
      .map((t) => ({ Id: `eeee0000bbbbccccddddeeee${t.Id.padStart(8, '0')}`, Name: t.Name, Type: 'Recording', ChannelId: t.ChannelId, ChannelName: J.channels.find((c) => c.Id === t.ChannelId)?.Name, StartDate: t.StartDate, EndDate: t.EndDate, Status: Date.parse(t.EndDate) > Date.now() ? 'InProgress' : 'Completed', ProgramId: t.ProgramId, ImageTags: {} }));
    return { Items: items, TotalRecordCount: items.length, StartIndex: 0 };
  });
  jf.post<{ Querystring: { liveStreamId?: string } }>('/LiveStreams/Close', async (req, reply) => {
    if (req.query.liveStreamId) state.closedLiveStreams.push(req.query.liveStreamId);
    return reply.code(204).send();
  });
  jf.post<{ Params: { id: string } }>('/UserItems/:id/Rating', async (req) => ({ Likes: true, Played: false, Key: 'k', ItemId: req.params.id }));
  jf.delete<{ Params: { id: string } }>('/UserItems/:id/Rating', async (req) => ({ Played: false, Key: 'k', ItemId: req.params.id }));
  // a text subtitle track (the whole track, as Jellyfin's SubtitleEncoder answers it)
  jf.get('/Videos/:id/:ms/Subtitles/:idx/:n/:file', async (_req, reply) =>
    reply.header('content-type', 'text/vtt').send('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nWhere are you going?\n\n00:00:31.000 --> 00:00:33.000\n<i>Come back!</i>\n'),
  );
  jf.get('/Videos/:id/stream', async (req, reply) => {
    const body = opts.media?.body ?? Buffer.alloc(1000, 7);
    const type = opts.media?.type ?? 'video/mp4';
    const total = body.length;
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    const paced = (buf: Buffer) => {
      if (!opts.mediaRateMbps) return buf;
      const chunk = 256 * 1024;
      let off = 0;
      return new Readable({
        read() {
          if (off >= buf.length) return void this.push(null);
          const part = buf.subarray(off, off + chunk);
          off += part.length;
          setTimeout(() => this.push(part), (part.length * 8) / (opts.mediaRateMbps! * 1e6) * 1000);
        },
      });
    };
    if (range) {
      const a = Number(range[1]);
      const b = range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
      return reply.code(206).header('content-type', type).header('accept-ranges', 'bytes').header('content-range', `bytes ${a}-${b}/${total}`).send(paced(body.subarray(a, b + 1)));
    }
    return reply.header('content-type', type).header('accept-ranges', 'bytes').send(body);
  });
  jf.get('/videos/:id/master.m3u8', async (_req, reply) => {
    if (opts.hlsDir) return reply.type('application/vnd.apple.mpegurl').send(readFileSync(`${opts.hlsDir}/reel.m3u8`));
    return reply.type('application/vnd.apple.mpegurl').send(hls.master ?? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000\nmain.m3u8?PlaySessionId=ps-2\n');
  });
  jf.get<{ Params: { id: string; n: string } }>('/Videos/:id/hls1/main/:n', async (req, reply) => {
    const n = Number(/^(-?\d+)\.mp4$/.exec(req.params.n)?.[1] ?? NaN);
    if (opts.pieceClosed && Number.isFinite(n)) reply.raw.once('close', () => opts.pieceClosed?.(n, reply.raw.writableFinished));
    if (opts.pieceGate && Number.isFinite(n)) await opts.pieceGate(n);
    return reply.code(404).send();
  });
  jf.get<{ Params: { id: string; file: string } }>('/videos/:id/:file', async (req, reply) => {
    if (opts.pieceList && req.params.file === 'main.m3u8') return reply.type('application/x-mpegURL').send(opts.pieceList);
    if (!opts.hlsDir || !/^[\w.-]+\.(m4s|mp4|ts)$/.test(req.params.file)) return reply.code(404).send();
    return reply.type(req.params.file.endsWith('ts') ? 'video/mp2t' : 'video/mp4').send(readFileSync(`${opts.hlsDir}/${req.params.file}`));
  });
  jf.get<{ Params: { id: string; type: string }; Querystring: { maxWidth?: string; fillWidth?: string } }>('/Items/:id/Images/:type', async (req, reply) => {
    if (!opts.realisticImages) return reply.type('image/png').send(PNG);
    const w = Number(req.query.fillWidth ?? req.query.maxWidth ?? 1000);
    return reply.type('image/jpeg').send(await fakeArt(w, req.params.type === 'Primary' ? 1.5 : 0.5625, req.params.id.length + w));
  });

  // ---------------- Seerr ----------------
  const se = Fastify({ forceCloseConnections: true });
  lenientBodies(se);
  se.addHook('onRequest', async (req, reply) => {
    record(calls, req.url.startsWith('/t/p/') || req.url.startsWith('/3/') ? 'tmdb' : req.url.startsWith('/tudum/') ? 'netflix' : 'seerr', req);
    if (!req.url.startsWith('/t/p/') && !req.url.startsWith('/3/') && !req.url.startsWith('/tudum/') && req.headers['x-api-key'] !== 'seerr-key') return reply.code(401).send({ message: 'bad key' });
  });
  se.addHook('preHandler', async (req) => {
    const c = calls.findLast((x) => x.path === new URL(req.url, 'http://x').pathname);
    if (c) c.body = req.body;
  });
  if (LR || opts.seerrGate) {
    se.addHook('onRequest', async (req) => {
      const path = req.url.split('?')[0];
      if (opts.seerrGate && !path.startsWith('/t/p/')) await opts.seerrGate(path);
      if (!LR) return;
      if (path.startsWith('/t/p/')) return void (await wait(LR.images));
      if (path.startsWith('/tudum/')) return void (await wait(LR.tmdb));
      await wait(/^\/api\/v1\/(user|request|watchlist|settings|status)/.test(path) ? LR.seerr : LR.tmdb);
    });
  }
  const f = seerrFixture;
  // like Seerr: every user, including the ones imported for new profiles (security review: request attribution)
  se.get('/api/v1/user', async () => {
    const base = f('users') as { pageInfo?: unknown; results: { id: number }[] };
    const extra = state.seerrUsers.filter((u) => !base.results.some((r) => r.id === u.id)).map((u) => ({ id: u.id, username: u.username, jellyfinUsername: u.username, jellyfinUserId: u.jellyfinUserId, email: `${u.username.toLowerCase()}@example.invalid`, userType: 3, permissions: 32, requestCount: 0 }));
    return { ...base, results: [...base.results, ...extra] };
  });
  // round 5: users for new profiles, quotas
  se.post<{ Body: { jellyfinUserIds?: string[] } }>('/api/v1/user/import-from-jellyfin', async (req, reply) => {
    const created = (req.body?.jellyfinUserIds ?? []).map((jid) => {
      const u = { id: 100 + state.seerrUsers.length, jellyfinUserId: jid, username: state.users.find((x) => x.Id === jid)?.Name ?? 'user' };
      state.seerrUsers.push(u);
      return { id: u.id, email: `${u.username.toLowerCase()}@example.invalid`, username: u.username, jellyfinUsername: u.username, jellyfinUserId: jid, userType: 3, permissions: 32, avatar: '/a.png', createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z', requestCount: 0 };
    });
    return reply.code(201).send(created);
  });
  se.get<{ Params: { jid: string } }>('/api/v1/user/jellyfin/:jid', async (req, reply) => {
    const u = state.seerrUsers.find((x) => x.jellyfinUserId === req.params.jid);
    return u ? { id: u.id, username: u.username, jellyfinUserId: u.jellyfinUserId, email: 'x@example.invalid', permissions: 32, avatar: '/a.png', createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z', requestCount: 0 } : reply.code(404).send({ message: 'User not found' });
  });
  se.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/v1/user/:id/settings/main', async (req) => {
    const u = state.seerrUsers.find((x) => String(x.id) === req.params.id);
    if (u) u.settings = { ...u.settings, ...req.body };
    return { ...(u?.settings ?? {}), username: u?.username };
  });
  se.delete<{ Params: { id: string } }>('/api/v1/user/:id', async (req) => {
    const u = state.seerrUsers.find((x) => String(x.id) === req.params.id);
    state.seerrUsers = state.seerrUsers.filter((x) => x !== u);
    return { id: Number(req.params.id), email: 'x@example.invalid', permissions: 32, avatar: '/a.png', createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z', requestCount: 0 };
  });
  // TMDB v3 /{movie|tv}/{id}/images (title logos): an English wordmark per id, auth header recorded
  se.get<{ Params: { kind: string; id: string } }>('/3/:kind/:id/images', async (req, reply) => {
    state.tmdbAuth.push(String(req.headers.authorization ?? ''));
    if (req.headers.authorization !== 'Bearer tmdb-test-token') return reply.code(401).send({ success: false });
    return {
      logos: [{ file_path: `/logo${req.params.id}.png`, iso_639_1: 'en', vote_count: 3, width: 800 }, { file_path: `/ja${req.params.id}.png`, iso_639_1: 'ja', vote_count: 9, width: 900 }],
      // one sharp textless widescreen frame per id: the page-background pick (pickBackdrop) for every title
      backdrops: [{ file_path: `/bd${req.params.id}.jpg`, iso_639_1: null, vote_count: 5, vote_average: 7, width: 3840, height: 2160 }],
    };
  });
  // TMDB v3 itself (TMDB_READ_TOKEN set): the same fixtures in TMDB's own names, so an install that reads its shared lists from TMDB sees
  // exactly the lists the Seerr fakes serve (shared-rows tests compare the two paths)
  const tmdbAuth = (req: { headers: Record<string, unknown> }) => req.headers.authorization === 'Bearer tmdb-test-token';
  const snake = (r: Record<string, unknown>) => ({
    id: r.id, media_type: r.mediaType, title: r.title, name: r.name, original_title: r.originalTitle, original_name: r.originalName, release_date: r.releaseDate, first_air_date: r.firstAirDate,
    poster_path: r.posterPath ?? null, backdrop_path: r.backdropPath ?? null, genre_ids: r.genreIds ?? [], popularity: r.popularity ?? 0, vote_average: r.voteAverage ?? 0, vote_count: r.voteCount ?? 0,
    original_language: r.originalLanguage, overview: r.overview ?? '', adult: false, origin_country: r.originCountry, profile_path: r.profilePath ?? null, known_for_department: r.knownForDepartment,
  });
  const tmdbPage = (p: { page?: number; totalPages?: number; totalResults?: number; results?: unknown[] }) => ({ page: p.page ?? 1, total_pages: p.totalPages ?? 1, total_results: p.totalResults ?? (p.results?.length ?? 0), results: (p.results ?? []).map((r) => snake(r as Record<string, unknown>)) });
  if (opts.seasonVideos) se.get<{ Params: { id: string; n: string } }>('/3/tv/:id/season/:n/videos', async (req) => ({ id: 1, results: opts.seasonVideos![`${req.params.id}:${req.params.n}`] ?? [] }));
  se.get<{ Querystring: Record<string, string> }>('/3/trending/all/day', async (req, reply) => {
    if (!tmdbAuth(req)) return reply.code(401).send({ success: false });
    if (Number(req.query.page ?? 1) > 1) return { page: Number(req.query.page), total_pages: 1, total_results: 0, results: [] };
    const t = f('trending') as { results: unknown[] };
    return tmdbPage({ ...t, results: [...t.results, ...CERT_FIXTURES.map(certListItem)] });
  });
  se.get<{ Params: { kind: string }; Querystring: Record<string, string> }>('/3/discover/:kind', async (req, reply) => {
    if (!tmdbAuth(req)) return reply.code(401).send({ success: false });
    const q = req.query;
    const kind = req.params.kind === 'tv' ? 'tv' : 'movie';
    // TMDB's names back to the Seerr fake's (one pool for both paths)
    const sq: Record<string, string> = {};
    const names: Record<string, string> = { with_watch_providers: 'watchProviders', with_genres: 'genre', with_keywords: 'keywords', 'primary_release_date.gte': 'primaryReleaseDateGte', 'first_air_date.gte': 'firstAirDateGte', page: 'page', sort_by: 'sortBy', 'vote_count.gte': 'voteCountGte' };
    for (const [k, v] of Object.entries(q)) if (names[k]) sq[names[k]] = v;
    if (opts.seerrDiscover && sq.keywords) return tmdbPage((await opts.seerrDiscover(kind, sq)) as never);
    return tmdbPage((pooled(sq) ? fakeDiscover(kind, sq) : f(kind === 'movie' ? 'discover-movies' : 'discover-tv')) as never);
  });
  se.get<{ Params: { kind: string } }>('/3/watch/providers/:kind', async (req, reply) => {
    if (!tmdbAuth(req)) return reply.code(401).send({ success: false });
    const list = req.params.kind === 'tv' ? FAKE_PROVIDERS.filter((p) => p.id !== 77) : FAKE_PROVIDERS;
    return { results: list.map((p) => ({ provider_id: p.id, provider_name: p.name, logo_path: p.logoPath, display_priority: p.displayPriority })) };
  });
  se.get<{ Params: { kind: string }; Querystring: { query: string; page?: string } }>('/3/search/:kind', async (req, reply) => {
    if (!tmdbAuth(req)) return reply.code(401).send({ success: false });
    if (req.params.kind === 'keyword' || req.params.kind === 'company') {
      const id = req.params.kind === 'keyword' ? opts.seerrKeywords?.[req.query.query.toLowerCase()] : undefined;
      return { page: 1, total_pages: 1, total_results: id ? 1 : 0, results: id ? [{ id, name: req.query.query.toLowerCase() }] : [] };
    }
    const r = (opts.seerrSearch ? await opts.seerrSearch(req.query.query, Number(req.query.page ?? 1)) : fakeChartSearch(req.query.query) ?? (/hana/i.test(req.query.query) ? f('search-person') : f('search'))) as never;
    return tmdbPage(r);
  });
  se.get('/api/v1/discover/trending', async () => {
    const t = f('trending') as { results: unknown[] };
    // trending carries no certification either: adult animation / anime trend next to family titles
    return { ...t, results: [...t.results, ...CERT_FIXTURES.map(certListItem)] };
  });
  // merged-catalog queries (watchProviders) and paged / genre Browse queries get the deterministic 5-page pool
  const pooled = (q: Record<string, string>) => !!(q.watchProviders || q.genre || q.page);
  se.get<{ Querystring: Record<string, string> }>('/api/v1/discover/movies', async (req) => (opts.seerrDiscover && req.query.keywords ? opts.seerrDiscover('movie', req.query) : pooled(req.query) ? fakeDiscover('movie', req.query) : f('discover-movies')));
  se.get<{ Querystring: Record<string, string> }>('/api/v1/discover/tv', async (req) => (opts.seerrDiscover && req.query.keywords ? opts.seerrDiscover('tv', req.query) : pooled(req.query) ? fakeDiscover('tv', req.query) : f('discover-tv')));
  se.get('/api/v1/watchproviders/movies', async () => FAKE_PROVIDERS);
  se.get('/api/v1/watchproviders/tv', async () => FAKE_PROVIDERS.filter((p) => p.id !== 77));
  // Netflix's Tudum TSVs (another host in reality; any URL works since the BFF takes them from config)
  se.get('/tudum/top10/data/all-weeks-countries.tsv', async (_req, reply) => (state.netflixDown ? reply.code(503).send('down') : reply.type('text/tab-separated-values').send(readFileSync(new URL('all-weeks-countries.tsv', NF_DIR)))));
  se.get('/tudum/top10/data/all-weeks-global.tsv', async (_req, reply) => (state.netflixDown ? reply.code(503).send('down') : reply.type('text/tab-separated-values').send(readFileSync(new URL('all-weeks-global.tsv', NF_DIR)))));
  se.get('/api/v1/discover/movies/upcoming', async () => f('upcoming'));
  se.get<{ Querystring: { query: string; page?: string } }>('/api/v1/search', async (req) => (opts.seerrSearch ? opts.seerrSearch(req.query.query, Number(req.query.page ?? 1)) : fakeChartSearch(req.query.query) ?? (/hana/i.test(req.query.query) ? f('search-person') : f('search'))));
  se.get<{ Querystring: { query: string } }>('/api/v1/search/keyword', async (req) => {
    const id = opts.seerrKeywords?.[req.query.query.toLowerCase()];
    return { page: 1, totalPages: 1, totalResults: id ? 1 : 0, results: id ? [{ id, name: req.query.query.toLowerCase() }] : [] };
  });
  if (opts.seerrOverrides) se.addHook('preHandler', async (req, reply) => {
    const o = opts.seerrOverrides![req.url.split('?')[0]];
    if (o !== undefined && req.method === 'GET') return reply.send(typeof o === 'function' ? (o as () => unknown)() : o);
  });
  // a season's episodes (Low Tide 900101: 6 per season, all aired) — the title page lists the ones not on the NAS
  se.get<{ Params: { id: string; n: string } }>('/api/v1/tv/:id/season/:n', async (req, reply) => {
    const sid = Number(req.params.id);
    if (sid >= 970000 && sid < 970120) {
      const sn = Number(req.params.n);
      return { id: 8000 + sn, seasonNumber: sn, name: `Season ${sn}`, airDate: '2024-01-01', episodes: Array.from({ length: 4 }, (_, i) => ({ id: sid * 10 + sn * 100 + i + 1, seasonNumber: sn, episodeNumber: i + 1, name: `Chapter ${sn}.${i + 1}`, overview: 'Fixture episode.', airDate: '2024-01-0' + (i + 1), stillPath: `/s${sid}e${sn}x${i + 1}.jpg` })) };
    }
    if (req.params.id !== '900101') return reply.code(404).send({ message: 'Unable to retrieve season.' });
    const n = Number(req.params.n);
    return { id: 7000 + n, seasonNumber: n, name: `Season ${n}`, airDate: '2025-01-01', episodes: Array.from({ length: 6 }, (_, i) => ({ id: 70000 + n * 100 + i + 1, seasonNumber: n, episodeNumber: i + 1, name: `Tide ${n}.${i + 1}`, overview: '', airDate: '2025-01-0' + (i + 1), stillPath: null })) };
  });
  se.get<{ Params: { id: string } }>('/api/v1/movie/:id', async (req) => {
    const cf = certFixture('movie', Number(req.params.id));
    if (cf) return certDetail(cf);
    if (req.params.id === String(J.HARBOR_TMDB)) {
      const h = state.harbor;
      // re-requested after eviction: two polls of "processing", then the import lands under a NEW item id
      if (h.state === 'requested' && ++h.polls >= 3) {
        h.generation++;
        h.state = 'present';
      }
      const base = { ...(f('movie-ashfall-unknown') as object), id: J.HARBOR_TMDB, title: 'Quiet Harbor', runtime: 1, releaseDate: '2025-02-01', posterPath: '/harbor.jpg', backdropPath: '/harborB.jpg' };
      const req = { id: 3300 + h.generation, status: 2, createdAt: '2026-10-13T00:00:00.000Z' };
      if (h.state === 'present') return { ...base, mediaInfo: { id: 33, tmdbId: J.HARBOR_TMDB, status: 5, jellyfinMediaId: J.harborId(h.generation), requests: [req] } };
      // the files were deleted behind Seerr's back (the janitor, before it resets Seerr): Seerr still says AVAILABLE
      if (h.state === 'evicted' && h.seerrStale) return { ...base, mediaInfo: { id: 33, tmdbId: J.HARBOR_TMDB, status: 5, jellyfinMediaId: J.harborId(h.generation), requests: [req] } };
      if (h.state === 'requested') return { ...base, mediaInfo: { id: 33, tmdbId: J.HARBOR_TMDB, status: 3, downloadStatus: [{ externalId: 1, estimatedCompletionTime: '2026-10-13T00:00:10Z', mediaType: 'movie', size: 1, sizeLeft: 0, status: 'downloading', timeLeft: '0', title: 'Quiet Harbor' }] } };
      return { ...base, mediaInfo: { id: 33, tmdbId: J.HARBOR_TMDB, status: 1 } };
    }
    if (req.params.id === '900002') {
      if (!state.requested) return f('movie-ashfall-unknown');
      const name = state.ashfallPolls.length > 1 ? state.ashfallPolls.shift()! : state.ashfallPolls[0];
      if (name === 'movie-ashfall-available') state.ashfallInLibrary = true;
      return f(name);
    }
    return { ...(f('movie-ashfall-unknown') as object), id: Number(req.params.id), title: 'The Long Meridian', relatedVideos: FAKE_VIDEOS, mediaInfo: { id: 11, tmdbId: 900001, status: 5, status4k: opts.no4kItem ? 1 : 5, jellyfinMediaId: J.IDS.meridian, ...(opts.no4kItem ? {} : { jellyfinMediaId4k: J.IDS.meridian4k }) } };
  });
  se.get<{ Params: { id: string } }>('/api/v1/tv/:id', async (req, reply) => {
    const cf = certFixture('tv', Number(req.params.id));
    if (cf) return certDetail(cf);
    if (req.params.id === '900101') return { ...(f('tv-lowtide') as object), relatedVideos: [{ url: 'https://www.youtube.com/watch?v=LowTide_T1', key: 'LowTide_T1', name: 'Season 1 Teaser', size: 1080, type: 'Teaser', site: 'YouTube' }] };
    // round 10: the discover pool's "Fixture Series N" (970000–970119) open as real, not-on-the-NAS shows (2 seasons)
    const id = Number(req.params.id);
    if (id >= 970000 && id < 970120) return fixtureSeries(id);
    return reply.code(404).send({ message: 'Unable to retrieve series.' });
  });
  se.get('/api/v1/movie/:id/recommendations', async () => f('recommendations'));
  // TMDB collection: parts carry mediaInfo like Seerr's route does (one on the NAS, one findable, one announced)
  se.get<{ Params: { id: string } }>('/api/v1/collection/:id', async (req, reply) => {
    if (req.params.id !== '531241') return reply.code(404).send({ message: 'Collection not found' });
    return { id: 531241, name: 'Test Saga Collection', overview: 'Three films.', backdropPath: '/saga.jpg', parts: [
      { id: 990003, mediaType: 'movie', title: 'Saga: Finale', releaseDate: '2099-07-01', overview: '', genreIds: [] },
      { id: 990001, mediaType: 'movie', title: 'Saga: Begins', releaseDate: '2019-07-01', overview: '', genreIds: [], posterPath: '/a.jpg' },
      { id: 990002, mediaType: 'movie', title: 'Saga: Returns', releaseDate: '2021-07-01', overview: '', genreIds: [], posterPath: '/b.jpg' },
    ] };
  });
  se.get('/api/v1/person/:id', async () => f('person'));
  se.get('/api/v1/person/:id/combined_credits', async () => f('combined-credits'));
  se.get('/api/v1/request', async () => f('requests'));
  se.post<{ Body: { mediaId?: number; is4k?: boolean } }>('/api/v1/request', async (req, reply) => {
    // Seerr's own checks for the acting user (X-Api-User): 4K permission and the movie quota (security review)
    const actor = state.seerrUsers.find((u) => String(u.id) === String(req.headers['x-api-user'] ?? ''));
    const quota = actor?.settings?.movieQuotaLimit;
    if (actor && actor.id >= 100 && req.body?.is4k) return reply.code(403).send({ message: 'You do not have permission to request 4K movies.' });
    if (actor && typeof quota === 'number') {
      const used = (state.seerrRequests ??= []).filter((r) => r.user === actor.id).length;
      if (used >= quota) return reply.code(403).send({ message: 'Quota exceeded.' });
    }
    (state.seerrRequests ??= []).push({ user: actor?.id ?? null, mediaId: req.body?.mediaId ?? 0, is4k: !!req.body?.is4k });
    if (req.body?.mediaId === J.HARBOR_TMDB && state.harbor.state === 'evicted') {
      state.harbor.state = 'requested';
      state.harbor.polls = 0;
      return reply.code(201).send(f('request-created'));
    }
    state.requested = true;
    return reply.code(201).send(f('request-created'));
  });
  // ephemeral library (server/src/pipeline/janitor.ts): Seerr forgets a title that left the NAS
  se.delete<{ Params: { id: string } }>('/api/v1/request/:id', async (req, reply) => {
    state.seerrDeleted.requests.push(Number(req.params.id));
    return reply.code(204).send();
  });
  se.delete<{ Params: { id: string } }>('/api/v1/media/:id', async (req, reply) => {
    state.seerrDeleted.media.push(Number(req.params.id));
    if (req.params.id === '33') {
      state.harbor.seerrStale = false;
      // like real Seerr: the media row's watchlist rows go with it (ON DELETE CASCADE)
      if (state.watchlist) state.watchlist = state.watchlist.filter((w) => !(w.mediaType === 'movie' && w.tmdbId === 900033));
    }
    return reply.code(204).send();
  });
  se.get('/api/v1/user/:id/watchlist', async () => (state.watchlist ? { page: 1, totalPages: 1, totalResults: state.watchlist.length, results: state.watchlist.map((w) => ({ ...w, ratingKey: '' })) } : f('watchlist')));
  se.post<{ Body: { tmdbId: number; mediaType: 'movie' | 'tv'; title?: string } }>('/api/v1/watchlist', async (req, reply) => {
    if (state.watchlist) {
      if (state.watchlist.some((w) => w.tmdbId === req.body.tmdbId && w.mediaType === req.body.mediaType)) return reply.code(409).send({ message: 'Request for this item already exists.' });
      state.watchlist.unshift({ tmdbId: req.body.tmdbId, mediaType: req.body.mediaType, title: req.body.title ?? '' });
    }
    return reply.code(201).send(f('watchlist-created'));
  });
  se.delete<{ Params: { id: string }; Querystring: { mediaType?: string } }>('/api/v1/watchlist/:id', async (req, reply) => {
    if (state.watchlist) {
      const i = state.watchlist.findIndex((w) => w.tmdbId === Number(req.params.id) && w.mediaType === req.query.mediaType);
      if (i < 0) return reply.code(404).send({ message: 'Watchlist item not found.' });
      state.watchlist.splice(i, 1);
    }
    return reply.code(204).send();
  });
  se.get<{ Params: { '*': string } }>('/t/p/*', async (req, reply) => {
    // a hostile SVG (script + external reference): the proxy must never pass SVG through
    if (req.params['*'].endsWith('.svg'))
      return reply.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>alert(1)</script><rect width="40" height="20" fill="#c33"/></svg>');
    if (opts.imageFailRate && rnd() < opts.imageFailRate) return reply.code(500).send('upstream hiccup');
    // a brand's studio / network mark: a transparent PNG with an opaque shape (like TMDB's), so the shelf's white-silhouette filter can be checked
    if (BRAND_LOGO_FILES.has('/' + req.params['*'].split('/').pop())) return reply.type('image/png').send(await brandLogoPng());
    if (!opts.realisticImages) return reply.type('image/png').send(PNG);
    const [size, file] = req.params['*'].split('/');
    const w = size === 'original' ? 2000 : Number(size.slice(1)) || 500;
    // (fx960023.jpg, nf987302.jpg are posters, bd960023.jpg the backdrop: drawn wide, a phone asked for each poster a second time, sharper)
    const poster = /poster|^[a-z]+\d*\.jpg$/i.test(file) && !/B\.jpg|Backdrop|^bd\d/i.test(file);
    return reply.type('image/jpeg').send(await fakeArt(size.startsWith('h') ? w / 1.5 : w, poster ? 1.5 : 0.5625, file.length));
  });

  await jf.listen({ port: opts.jfPort ?? 0, host: '127.0.0.1' });
  await se.listen({ port: opts.seerrPort ?? 0, host: '127.0.0.1' });
  const jfUrl = `http://127.0.0.1:${(jf.server.address() as AddressInfo).port}`;
  const seerrUrl = `http://127.0.0.1:${(se.server.address() as AddressInfo).port}`;
  return { jellyfin: jf, seerr: se, jfUrl, seerrUrl, calls, state, hls, close: async () => void (await Promise.all([jf.close(), se.close()])) };
}

// ---------------- Radarr + Sonarr (the ephemeral library janitor) ----------------
export interface FakeArrMovie {
  id: number;
  tmdbId: number;
  title: string;
  path: string;
  hasFile: boolean;
  monitored: boolean;
  added: string;
  sizeOnDisk?: number;
  movieFile?: { id: number; movieId: number; path: string; relativePath: string; size: number; dateAdded: string };
}
export interface FakeArrSeries {
  id: number;
  tmdbId: number;
  tvdbId: number;
  title: string;
  path: string;
  monitored: boolean;
  added: string;
}
export interface FakeArrEpisode {
  id: number;
  seriesId: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  monitored: boolean;
  hasFile: boolean;
  episodeFileId: number;
}
export interface FakeArrEpisodeFile {
  id: number;
  seriesId: number;
  seasonNumber: number;
  path: string;
  relativePath: string;
  size: number;
  dateAdded: string;
}
export interface FakeArrState {
  movies: FakeArrMovie[];
  series: FakeArrSeries[];
  episodes: FakeArrEpisode[];
  episodeFiles: FakeArrEpisodeFile[];
  radarrQueue: { id: number; movieId: number }[];
  sonarrQueue: { id: number; seriesId: number }[];
  radarrRoots: string[];
  /** zk-manage: the arrs' Recycle Bin folder ('' = none: a delete is permanent) and its clean-up days */
  recycleBin?: string;
  recycleDays?: number;
  sonarrRoots: string[];
}
export interface ArrCall {
  app: 'radarr' | 'sonarr';
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  key?: string;
}

/**
 * Fake Radarr (`<url>/radarr`) + Sonarr (`<url>/sonarr`): movies / series / episodes / episode files / queue / root
 * folders, and the janitor's DELETEs and PUT /episode/monitor. Every request is checked against the OpenAPI specs
 * (`problems`); `onMovieDeleted` / `onSeriesDeleted` let a test make Jellyfin lose the item too.
 */
export async function startFakeArrs(o: { onMovieDeleted?: (m: FakeArrMovie) => void; onSeriesDeleted?: (s: FakeArrSeries) => void; onEpisodeFileDeleted?: (f: FakeArrEpisodeFile) => void; port?: number } = {}): Promise<{ url: string; radarrUrl: string; sonarrUrl: string; state: FakeArrState; calls: ArrCall[]; problems: string[]; close: () => Promise<void> }> {
  const state: FakeArrState = { movies: [], series: [], episodes: [], episodeFiles: [], radarrQueue: [], sonarrQueue: [], radarrRoots: ['/media/movies'], sonarrRoots: ['/media/tv'] };
  const calls: ArrCall[] = [];
  const problems: string[] = [];
  const app = Fastify({ forceCloseConnections: true });
  lenientBodies(app);
  app.addHook('preHandler', async (req, reply) => {
    const u = new URL(req.url, 'http://x');
    const which = u.pathname.startsWith('/radarr/') ? 'radarr' : 'sonarr';
    const path = u.pathname.replace(/^\/(radarr|sonarr)/, '');
    const query: Record<string, string> = {};
    for (const [k, v] of u.searchParams) query[k] = k in query ? `${query[k]},${v}` : v;
    calls.push({ app: which, method: req.method, path, query, body: req.body, key: req.headers['x-api-key'] as string | undefined });
    problems.push(...checkArrRequest(which, req.method, path, u.searchParams, req.body));
    if (req.headers['x-api-key'] !== (which === 'radarr' ? 'rk' : 'sk')) return reply.code(401).send({ message: 'Unauthorized' });
  });
  const page = <T>(records: T[]) => ({ page: 1, pageSize: 1000, totalRecords: records.length, records });
  app.get('/radarr/api/v3/config/mediamanagement', async () => ({ recycleBin: state.recycleBin ?? '', recycleBinCleanupDays: state.recycleDays ?? 7 }));
  app.get('/sonarr/api/v3/config/mediamanagement', async () => ({ recycleBin: state.recycleBin ?? '', recycleBinCleanupDays: state.recycleDays ?? 7 }));
  // Radarr
  app.get('/radarr/api/v3/rootfolder', async () => state.radarrRoots.map((path, i) => ({ id: i + 1, path, accessible: true, freeSpace: 1e12 })));
  app.get('/radarr/api/v3/queue', async () => page(state.radarrQueue));
  app.delete<{ Params: { id: string } }>('/radarr/api/v3/queue/:id', async (req, reply) => {
    state.radarrQueue = state.radarrQueue.filter((r) => String((r as { id?: number }).id) !== req.params.id);
    return reply.code(200).send();
  });
  app.get<{ Querystring: { tmdbId?: string } }>('/radarr/api/v3/movie', async (req) => state.movies.filter((m) => !req.query.tmdbId || String(m.tmdbId) === req.query.tmdbId).map((m) => ({ ...m, sizeOnDisk: m.movieFile?.size ?? 0 })));
  app.delete<{ Params: { id: string } }>('/radarr/api/v3/movie/:id', async (req, reply) => {
    const m = state.movies.find((x) => String(x.id) === req.params.id);
    if (!m) return reply.code(404).send({ message: 'Movie not found' });
    state.movies = state.movies.filter((x) => x !== m);
    o.onMovieDeleted?.(m);
    return reply.code(200).send();
  });
  // Sonarr
  app.get('/sonarr/api/v3/rootfolder', async () => state.sonarrRoots.map((path, i) => ({ id: i + 1, path, accessible: true, freeSpace: 1e12 })));
  app.get('/sonarr/api/v3/queue', async () => page(state.sonarrQueue));
  app.get('/sonarr/api/v3/series', async () =>
    state.series.map((s) => {
      const files = state.episodeFiles.filter((f) => f.seriesId === s.id);
      const eps = state.episodes.filter((e) => e.seriesId === s.id);
      return { ...s, statistics: { episodeFileCount: files.length, episodeCount: eps.filter((e) => e.monitored).length, totalEpisodeCount: eps.length, sizeOnDisk: files.reduce((n, f) => n + f.size, 0) } };
    }),
  );
  app.get<{ Querystring: { seriesId?: string } }>('/sonarr/api/v3/episode', async (req) => state.episodes.filter((e) => String(e.seriesId) === req.query.seriesId));
  app.get<{ Querystring: { seriesId?: string } }>('/sonarr/api/v3/episodefile', async (req) => state.episodeFiles.filter((f) => String(f.seriesId) === req.query.seriesId));
  app.delete<{ Params: { id: string } }>('/sonarr/api/v3/episodefile/:id', async (req, reply) => {
    const f = state.episodeFiles.find((x) => String(x.id) === req.params.id);
    if (!f) return reply.code(404).send({ message: 'Episode file not found' });
    state.episodeFiles = state.episodeFiles.filter((x) => x !== f);
    for (const e of state.episodes) if (e.episodeFileId === f.id) Object.assign(e, { episodeFileId: 0, hasFile: false });
    o.onEpisodeFileDeleted?.(f);
    return reply.code(200).send();
  });
  app.put<{ Body: { episodeIds: number[]; monitored: boolean } }>('/sonarr/api/v3/episode/monitor', async (req, reply) => {
    for (const e of state.episodes) if (req.body.episodeIds.includes(e.id)) e.monitored = req.body.monitored;
    return reply.code(202).send();
  });
  app.delete<{ Params: { id: string } }>('/sonarr/api/v3/series/:id', async (req, reply) => {
    const s = state.series.find((x) => String(x.id) === req.params.id);
    if (!s) return reply.code(404).send({ message: 'Series not found' });
    state.series = state.series.filter((x) => x !== s);
    state.episodes = state.episodes.filter((e) => e.seriesId !== s.id);
    state.episodeFiles = state.episodeFiles.filter((f) => f.seriesId !== s.id);
    o.onSeriesDeleted?.(s);
    return reply.code(200).send();
  });
  await app.listen({ port: o.port ?? 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  return { url, radarrUrl: `${url}/radarr`, sonarrUrl: `${url}/sonarr`, state, calls, problems, close: async () => void (await app.close()) };
}

/** a movie Radarr has imported (file under /media/movies/<title> (2025)/) */
export function fakeArrMovie(id: number, tmdbId: number, title: string, importedAt: number, sizeBytes = 4e9): FakeArrMovie {
  const dir = `/media/movies/${title} (2025)`;
  return { id, tmdbId, title, path: dir, hasFile: true, monitored: true, added: new Date(importedAt - 3600_000).toISOString(), movieFile: { id: id * 10, movieId: id, path: `${dir}/${title}.mkv`, relativePath: `${title}.mkv`, size: sizeBytes, dateAdded: new Date(importedAt).toISOString() } };
}

/** a series with `n` episodes of season 1, each with its own file imported at `importedAt` */
export function fakeArrSeries(st: FakeArrState, id: number, tmdbId: number, tvdbId: number, title: string, n: number, importedAt: number, sizeBytes = 1e9): void {
  st.series.push({ id, tmdbId, tvdbId, title, path: `/media/tv/${title}`, monitored: true, added: new Date(importedAt - 86_400_000).toISOString() });
  for (let e = 1; e <= n; e++) {
    const fileId = id * 100 + e;
    st.episodeFiles.push({ id: fileId, seriesId: id, seasonNumber: 1, path: `/media/tv/${title}/Season 01/${title} - S01E0${e}.mkv`, relativePath: `Season 01/${title} - S01E0${e}.mkv`, size: sizeBytes, dateAdded: new Date(importedAt).toISOString() });
    st.episodes.push({ id: id * 1000 + e, seriesId: id, seasonNumber: 1, episodeNumber: e, title: `Episode ${e}`, monitored: true, hasFile: true, episodeFileId: fileId });
  }
}
