// MockSource: the whole product running in the browser with no server.
// Simulates latency, the request → index → NzbDav mount → library pipeline, playback reporting and persistence.
import { cutLabel } from '../../../../shared/cuts';
import type { SearchState } from '../../../../shared/search-state';
import { orderByNumber } from '../../../../shared/live/channelOrder';
import type { ReplayRequest, ReplayState } from '../../../../shared/replay';
import { mockSetup } from './setup';
import { artMode } from '../../components/artMode';
import { gateMarket } from '../../../../shared/odds';
import reelMp4 from '../../assets/media/reel.mp4?url';
import reelWebm from '../../assets/media/reel.webm?url';
import trickSprite from '../../assets/media/trickplay-0.jpg?url';
import vttEn from '../../assets/media/reel.en.vtt?url';
import vttEs from '../../assets/media/reel.es.vtt?url';
import supEn from '../../assets/media/reel.en.sup?url';
import assEn from '../../assets/media/reel.en.ass?url';
import { allowedForProfile, applyFilters, isOnNas } from '../../../../shared/filters';
import { classifyJob, personKicker } from '../../../../shared/people';
import { mockCricket, mockLeagueTeamStats, mockPlayerCareer, mockPlayerGameLog, mockPlayerSplits, mockRatings, mockTeamDepth, mockTeamInjuries } from './sportsB4';
import { mockF1Season, mockLeaders, mockPlayerPage, mockTeamPage, mockGameDetail, mockScoreboard, mockSportsNews, mockStandings, mockFollowedTeams, mockSportsDvr, withMockBroadcasts } from './sportsHub';
import type { AdInfo, AdItem, AdJob, AdLibraryApi, AudioRequestState, LanguagesFound, OtherCopyState } from '../../../../shared/types';
import type { ExtraQuery, SportsExtra } from '../../../../shared/sports-data';
import type { GameDetail, TeamPage, PlayerPage, F1Season, Scoreboard, SportNewsItem, SportClip, Standings, LeagueLeaders } from '../../../../shared/sports';
import { leagueById } from '../../../../shared/sports';
import { GENRES, genreById } from '../../../../shared/genres';
import { resumeDecision } from '../../../../shared/resume';
import { becauseYouWatchedRow, collectionRows, filterRowsForProfile, leavingSoonRow, myListRow, pickHero, preparingRow, recentRow, similarTitles, type ContinueEntry } from '../../../../shared/rows';
import { correctQuery } from '../../../../shared/search/fuzzy';
import { parseQuery } from '../../../../shared/search/parse';
import { rankAndGroup } from '../../../../shared/search/rank';
import {
  DEFAULT_SETTINGS, type AppNotification, type Availability, type BrowseFilters, type CinemaSource, type Episode, type Genre,
  type BrowseResult, type CatalogCoverage, type AppStats, type CantGet, type SearchPage, type SearchQuery, type ThemeList, type HomeData, type LiveChannel, type PlaybackSession, type Person, type PersonCollaborator, type PrepareEvent, type Profile, type Rating, type Row, type SearchResults,
  type ServicePage, type Settings, type SportsEvent, type Season, type TitleDetail, type TitleKind, type ImageRef, type TitleSummary, type RemoteCommand, type RemoteDevice, type WatchTogether, type WarmInfo,
  type AdminProfile, type AuditEntry, type CreatedInvite, type Invite, type InvitePublic, type LedgerExportFile, type NewProfileInput, type ProfileLimits, type ProfilePatch, type ProtectedTitleView,
  type ClearMediaView, type JanitorRunView, type JanitorStatus, type ManageDeleteView, type ManageView,
  type RecordingsData, type RedeemInput, type SeriesTimer, type Timer, type TwoFactorSetup, type TwoFactorStatus, type LiveInfo,
} from '../../../../shared/types';
import { MockAdmin, CodedError } from './admin';
import { mockFollow, mockQuiet, mockSportsRec } from './quiet';
import { AUTOREC_DEFAULT, autoRecUpcoming, cleanAutoRecRules, madeFrom, missingView, planAutoRec, pruneMade, type AutoRecMade, type AutoRecRules, type AutoRecStatus } from '../../../../shared/sports-autorec';
import { buildGuide, KIDS_CHANNELS, MockDvr } from './livetv';
import { linkSportsToGuide, programIndexAt } from '../../../../shared/live/guide';
import { protectedTitles } from '../../../../shared/protect';
import { janitorPlan, type JanitorMovieInput, type JanitorPlan, type JanitorSeriesInput } from '../../../../shared/janitor-policy';
import { episodeKey, exportRows, importEvents, movieKey, parseKey, type LedgerRow } from '../../../../shared/ledger';
import { delay, load, save } from '../store';
import { HOLD_DEFAULT_MS, normalizeHoldMs } from '../../../../shared/hold';
import { Prewarmer, type PrewarmReason, type PrewarmResult } from '../../../../shared/prewarm';
import type { IndexEntry } from '../../../../shared/search/local-index';
import { describeQualityPath, planPlayback, type SourceInfo } from '../../../../shared/quality/path';
import { LINE_PROFILES, planStart, syntheticTrace, type LineProfile } from '../../../../shared/quality/smartstart';
import { applyStreamingQuality, type MediaCaps } from '../../../../shared/quality/caps';
import { effectivePrefs, rememberOriginal } from '../../../../shared/title-prefs';
import { currentCaps } from '../../quality/detect';
import { MockTogether } from './together';
import { upNextRow } from '../../../../shared/upnext';
import { pickAudioTrack } from '../../../../shared/quality/audio';
import { buildCatalog, buildPeople, buildSports, NOW } from './catalog';
import { isRealTitleId, REAL, SnapshotBackend } from './realtitles';
import type { Merged } from '../../../../shared/catalog/merge';
import { planHome, planService, type PageRow } from '../../../../shared/catalog/plan';
import { planCollection } from '../../../../shared/catalog/collections-plan';
import { parseDateOverride } from '../../../../shared/catalog/collections';
import { ATTRIBUTION, serviceById, type ServiceId } from '../../../../shared/catalog/services';
import { TmdbClient } from '../tmdb/client';
import { getTmdbKey, parseTmdbId, setTmdbKey, summaryFromTmdb, TmdbCatalog, type TmdbMedia } from '../tmdb/catalog';
import { noteReport } from '../progress-queue';

const DEMO = import.meta.env.VITE_DEMO === '1';
/** browse page size (the live BFF returns three TMDB discover pages per media type: 60) */
const BROWSE_PAGE = 60;
/** marks rows of the demo's NAS library, whose titles are invented placeholders */
const LIBRARY_NOTE = 'Demo library · placeholder titles';
/** Pick the reel the browser can decode: H.264/AAC where available, else VP9/Opus (open-source Chromium, some TVs). */
function canH264(): boolean {
  try {
    if (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('video/mp4; codecs="avc1.4D401E"')) return true;
    return !!document.createElement('video').canPlayType('video/mp4; codecs="avc1.4D401E, mp4a.40.2"');
  } catch {
    return false;
  }
}
const H264 = canH264();
const REEL = H264 ? reelMp4 : reelWebm;
const HLS_URL = `${import.meta.env.BASE_URL}media/hls/${H264 ? 'h264' : 'vp9'}/reel.m3u8`;
/** the mock reel is 60 s; Jellyfin's 300 s minimum would never resume it, so the mock scales thresholds down */
const MOCK_RESUME = { minResumePct: 5, maxResumePct: 90, minResumeDurationSec: 10 };
const REEL_SEC = 60;

interface ResumeEntry {
  titleId: string;
  episodeId?: string;
  positionSec: number;
  durationSec: number;
  lastPlayed: string;
}

interface ProfileState {
  resume: Record<string, ResumeEntry>; // key = episodeId ?? titleId
  played: string[];
  myList: string[];
  ratings: Record<string, Rating>;
  hiddenContinue: string[];
  /** zk-manage: titles taken out of Up Next / Recently played (per profile; new watching puts a title back) */
  hiddenUp?: string[];
  recentHidden?: string[];
  recent: string[];
  notifications: AppNotification[];
  settings: Settings;
}

interface Job {
  titleId: string;
  events: PrepareEvent[];
  listeners: Set<(e: PrepareEvent) => void>;
  done: boolean;
  /** the stage timers (cancelPrepare clears them) and what the title was before it was requested */
  timers: ReturnType<typeof setTimeout>[];
  prev?: Availability;
}

/** mock-only: ?mockPrepare=failed makes every preparation fail after the search (to see the Could-not-finish screen and its Retry); anything else clears it */
function mockPrepareFails(): boolean {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('mockPrepare');
    if (q !== null) save('mockPrepare', q);
    return (q ?? load<string>('mockPrepare', '')) === 'failed';
  } catch {
    return false;
  }
}

function speedFactor(): number {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('mockSpeed');
    if (q) {
      save('mockSpeed', Number(q));
      return Number(q) || 1;
    }
  } catch {
    /* no location */
  }
  return load<number>('mockSpeed', 1) || 1;
}

/** `?library=5000` (remembered): pad the typeahead index with synthetic titles, to benchmark a realistic library size. */
function mockLibrarySize(): number {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('library');
    if (q) save('mockLibrary', Number(q) || 0);
  } catch {
    /* no location */
  }
  return load<number>('mockLibrary', 0) || 0;
}

const WORDS = ['silver', 'harbor', 'midnight', 'orchard', 'signal', 'paper', 'glass', 'river', 'winter', 'atlas', 'ember', 'quiet', 'north', 'velvet', 'hollow', 'echo', 'copper', 'lantern', 'garden', 'static', 'summit', 'cinder', 'meadow', 'tide'];
function syntheticLibrary(n: number): IndexEntry[] {
  const out: IndexEntry[] = [];
  let s = 7;
  const r = () => (s = (s * 1103515245 + 12345) >>> 0) % WORDS.length;
  for (let i = 0; i < n; i++) {
    const label = `${WORDS[r()][0].toUpperCase()}${WORDS[r()].slice(1)} ${WORDS[r()]} ${i}`;
    out.push({ id: `lib-${i}`, label, kind: i % 3 ? 'movie' : 'show', sub: `Library · ${1960 + (i % 64)}`, weight: 10, ready: true });
  }
  return out;
}

const withRemovable = (r: Row | null): Row | null => (r ? { ...r, removable: true } : r);
/** the demo's hero preview is the test reel (muted, after 3 s of focus); live mode uses local trailers only */
const withPreview = (ts: TitleSummary[]): TitleSummary[] => ts.map((t) => ({ ...t, preview: REEL }));

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const SYNTH_HASHES = ['LEHV6nWB2yk8pyo0adR*.7kCMdnj', 'L6PZfSi_.AyE_3t7t7R**0o#DgR4', 'LKN]Rv%2Tw=w]~RBVZRi};RPxuwH', 'L9AS}j^-0000~qIU4n%M00xu~qoe'].map((h) => h);

/** the query string the page was loaded with: `?synthSearch=N` and `?seasonDate=YYYY-MM-DD` (e2e) survive in-app navigation */
const LOAD_QS = typeof location === 'undefined' ? '' : location.search;

export class MockSource implements CinemaSource {
  readonly mode = 'mock' as const;
  // Settings > Setup in the demo (in memory only)
  setupView = mockSetup.view;
  setupSave = mockSetup.save;
  setupTest = mockSetup.test;
  setupRestart = mockSetup.restart;
  setupHealth = mockSetup.health;
  // ?mockProwlarr=paused: search is down too
  searchState = async (): Promise<SearchState> => (/[?&]mockProwlarr=paused/.test(LOAD_QS) ? { downSince: Date.now() } : {});
  setupStorage = mockSetup.storage;
  setupStorageSave = mockSetup.storageSave;
  setupStorageMeasure = mockSetup.storageMeasure;
  setupUpdates = mockSetup.softwareUpdate;
  setupSend = (what: string, body: { auto?: boolean; key?: string; name?: string; host?: string; user?: string; pass?: string; backup?: boolean }) => (what === 'updates' ? mockSetup.updates(!!body.auto) : what === 'update-now' ? mockSetup.updateNow() : what === 'indexer' ? mockSetup.addIndexer(body.name ?? '', body.key ?? '') : what === 'provider' ? mockSetup.addProvider(body) : mockSetup.githubKey(body.key ?? ''));
  /** the sports art switches to synthetic logos / portraits (components/artMode.ts): nothing may leave the machine in the demo */
  readonly artOn = (artMode.mock = true);
  private catalog = buildCatalog();
  private people: Person[] = buildPeople(this.catalog);
  private profile: Profile | null = null;
  private st!: ProfileState;
  private jobs = new Map<string, Job>();
  private speed = speedFactor();
  /** mock-only: how much faster than real time simulated waits run (?mockSpeed=) */
  get timeScale(): number {
    return this.speed;
  }
  private overrides = load<Record<string, Availability>>('availability', {});

  /** Settings → Connect TMDB: live TMDB data straight from the browser (key in guarded localStorage only) */
  private tmdb: TmdbCatalog | null = null;

  constructor() {
    mockQuiet(); // `?mockQuiet=1|0` is remembered here, before the first sports call (the query is gone after the first navigation)
    mockFollow(); // `?mockFollow=1|0` likewise
    // the demo's discovery rows are real titles (Netflix's official Top 10 snapshot); they live in the same catalog so
    // they can be opened, requested and "played" (the mock pipeline) like everything else
    for (const e of REAL.all.values()) if (!this.catalog.has(e.detail.id)) this.catalog.set(e.detail.id, { ...e.detail });
    const key = getTmdbKey();
    if (key) this.tmdb = new TmdbCatalog(new TmdbClient(key));
    for (const [id, av] of Object.entries(this.overrides)) this.applyAvailability(id, av, false);
    const last = load<string | null>('profile', null);
    const p = this.admin.list().find((x) => x.id === last);
    if (p) this.useProfile(p);
    // resume any simulated "preparing" titles (e.g. Lighthouse Protocol) so they finish on their own
    for (const t of this.catalog.values()) if (t.availability.state === 'preparing') this.startJob(t, t.availability.progress ?? 0.2);
  }

  private lat(min = 60, max = 220): Promise<void> {
    return delay((min + Math.random() * (max - min)) / Math.max(1, this.speed / 2));
  }

  // ---------- profiles ----------
  /** profiles, invites, audit trail, 2FA (browser storage) */
  readonly admin = new MockAdmin();
  private dvr = new MockDvr();

  async listProfiles(): Promise<Profile[]> {
    await this.lat();
    return this.admin.list();
  }

  async login(profileId: string, pin?: string): Promise<Profile> {
    await this.lat(150, 300);
    const stored = this.admin.find(profileId);
    if (!stored) throw new Error('Unknown profile');
    if (!this.admin.checkPin(stored, pin)) {
      this.admin.log(null, 'login', profileId, false, { reason: 'wrong PIN' });
      throw new Error('Wrong PIN');
    }
    const p = this.admin.list().find((x) => x.id === profileId)!;
    this.useProfile(p);
    save('profile', p.id);
    this.admin.log(p, 'login');
    return p;
  }

  currentProfile(): Profile | null {
    return this.profile;
  }

  logout(): void {
    this.profile = null;
    this.elevated = null;
    save('profile', null);
  }

  private useProfile(p: Profile) {
    this.profile = p;
    const fresh: ProfileState = {
      resume: {}, played: [], myList: [], ratings: {}, hiddenContinue: [], recent: [], notifications: [], settings: { ...DEFAULT_SETTINGS },
    };
    const st = load<ProfileState | null>(`state.${p.id}`, null);
    this.st = st ? { ...fresh, ...st, settings: { ...DEFAULT_SETTINGS, ...st.settings } } : this.seedState(p, fresh);
  }

  private seedState(p: Profile, st: ProfileState): ProfileState {
    // a lived-in starting point so Continue Watching / Next Up / My List have content
    const ago = (h: number) => new Date(NOW.getTime() - h * 3600_000).toISOString();
    // each seeded profile has its own history (a new profile starts empty, like a new Jellyfin user)
    if (p.id === 'u-edison') {
      st.resume['s-lowtide-s1e3'] = { titleId: 's-lowtide', episodeId: 's-lowtide-s1e3', positionSec: 24, durationSec: REEL_SEC, lastPlayed: ago(5) };
      st.played.push('s-lowtide-s1e1', 's-lowtide-s1e2', 's-lanterns-s1e1');
      st.resume['m-glasshouse'] = { titleId: 'm-glasshouse', positionSec: 37, durationSec: REEL_SEC, lastPlayed: ago(30) };
      st.myList = ['m-tessellate', 's-highcountry', 'm-ashfall', 'm-tangram'];
      st.resume['s-orbit-s2e6'] = { titleId: 's-orbit', episodeId: 's-orbit-s2e6', positionSec: 40, durationSec: REEL_SEC, lastPlayed: ago(48) };
      // evicted from the NAS by Maintainerr after a month away; the progress ledger still has the place
      st.resume['s-ceiling-s1e4'] = { titleId: 's-ceiling', episodeId: 's-ceiling-s1e4', positionSec: 19 * 60, durationSec: 50 * 60, lastPlayed: ago(9) };
      st.played.push('s-ceiling-s1e1', 's-ceiling-s1e2', 's-ceiling-s1e3');
      st.resume['m-tangram'] = { titleId: 'm-tangram', positionSec: Math.round(141 * 60 * 0.4), durationSec: 141 * 60, lastPlayed: ago(70) };
      st.recent = ['low tide', '90s sci-fi'];
    } else if (p.id === 'u-guest') {
      st.resume['m-lemon'] = { titleId: 'm-lemon', positionSec: 31, durationSec: REEL_SEC, lastPlayed: ago(3) };
      st.resume['s-lanterns-s1e2'] = { titleId: 's-lanterns', episodeId: 's-lanterns-s1e2', positionSec: 18, durationSec: REEL_SEC, lastPlayed: ago(26) };
      st.played.push('s-lanterns-s1e1', 's-neon-s1e1');
      st.myList = ['m-cedar', 'm-polaris', 's-saltwater', 'm-sundial'];
      st.recent = ['paper lanterns'];
    } else if (p.isKids) {
      st.resume['m-bolt'] = { titleId: 'm-bolt', positionSec: 20, durationSec: REEL_SEC, lastPlayed: ago(2) };
      st.myList = ['s-fernway', 'm-pinwheel'];
    }
    st.notifications.push({ id: 'n-seed', titleId: 'm-fennel', kind: 'movie', message: 'Fennel & Frost is ready to watch', at: ago(20), read: false });
    this.persist(st, p);
    return st;
  }

  private persist(st = this.st, p = this.profile) {
    if (p) save(`state.${p.id}`, st);
  }

  // ---------- catalog helpers ----------
  private allowed = (t: TitleSummary) => allowedForProfile(t, this.profile);

  private withUser<T extends TitleSummary>(t: T): T {
    if (!this.st) return t;
    const r = this.st.resume[t.id] ?? Object.values(this.st.resume).filter((x) => x.titleId === t.id).sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed))[0];
    return {
      ...t,
      user: {
        progress: r ? r.positionSec / r.durationSec : undefined,
        positionSec: r?.positionSec,
        played: this.st.played.includes(t.id),
        inMyList: this.st.myList.includes(t.id),
        rating: this.st.ratings[t.id],
      },
    };
  }

  private summaries(): TitleSummary[] {
    return [...this.catalog.values()].filter(this.allowed).map((t) => this.withUser(t));
  }

  /** Granite Hymn has three versions: its own (theatrical), an extended one that is here, and a director's cut Play has to load */
  private cuts = new Map([['directors', 163, 'ondemand'], ['extended', 151, 'ready']].map(([cut, runtimeMin, state]) => {
    const t = this.catalog.get('m-granite')!;
    return [`m-granite-${cut}`, { ...t, id: `m-granite-${cut}`, title: `${t.title} · ${cutLabel(String(cut))}`, runtimeMin: Number(runtimeMin), availability: { state } } as TitleDetail];
  }));
  private cutsOf(t: TitleDetail): Pick<TitleDetail, 'cuts' | 'cut'> {
    if (t.id !== 'm-granite' || this.profile?.isKids) return {};
    const own = this.st?.resume[t.id]?.lastPlayed ?? '';
    const last = [...this.cuts.keys()].filter((id) => (this.st?.resume[id]?.lastPlayed ?? '') > own).sort((a, b) => this.st.resume[b]!.lastPlayed.localeCompare(this.st.resume[a]!.lastPlayed))[0];
    return {
      cuts: [{ id: 'theatrical', label: 'Theatrical', titleId: t.id, runtimeMin: t.runtimeMin }, ...[...this.cuts.values()].map((c) => ({ id: c.id.slice(t.id.length + 1), label: cutLabel(c.id.slice(t.id.length + 1)), titleId: c.id, runtimeMin: c.runtimeMin, availability: c.availability, user: this.withUser(c).user }))],
      ...(last ? { cut: last.slice(t.id.length + 1) } : {}),
    };
  }

  private get(id: string): TitleDetail {
    const t = this.catalog.get(id) ?? this.cuts.get(id);
    if (!t) throw new Error(`Title ${id} not found`);
    return t;
  }

  private findEpisode(episodeId: string): { show: TitleDetail; ep: Episode } | undefined {
    for (const t of this.catalog.values()) for (const s of t.seasons ?? []) for (const ep of s.episodes) if (ep.id === episodeId) return { show: t, ep };
    return undefined;
  }

  private prevEpisode(show: TitleDetail, ep: Episode): Episode | undefined {
    const eps = (show.seasons ?? []).flatMap((s) => s.episodes);
    return eps[eps.findIndex((e) => e.id === ep.id) - 1];
  }

  private nextEpisode(show: TitleDetail, ep: Episode): Episode | undefined {
    const eps = (show.seasons ?? []).flatMap((s) => s.episodes);
    const i = eps.findIndex((e) => e.id === ep.id);
    return eps[i + 1];
  }

  private applyAvailability(id: string, av: Availability, persist = true) {
    const t = this.catalog.get(id) ?? this.cuts.get(id);
    if (!t) return;
    t.availability = av;
    if (av.state === 'ready') {
      t.addedOn = new Date().toISOString();
      t.source = { ...(t.source ?? { container: 'MKV', video: '', audio: '' }), path: `/mnt/nzbdav/${t.kind === 'movie' ? 'movies' : 'tv'}/${t.title} (${t.year})` };
      for (const s of t.seasons ?? []) {
        s.availability = av;
        for (const e of s.episodes) e.availability = av;
      }
    }
    if (persist) {
      this.overrides[id] = av;
      save('availability', this.overrides);
    }
  }

  // ---------- TMDB (optional) ----------
  get tmdbConnected(): boolean {
    return !!this.tmdb;
  }
  /** validate and store a TMDB v3 key / v4 read token; switches discovery rows, title pages, people and search to TMDB */
  async connectTmdb(key: string, fetchImpl?: typeof fetch): Promise<void> {
    const c = new TmdbClient(key, fetchImpl);
    await c.verify();
    setTmdbKey(key);
    this.tmdb = new TmdbCatalog(c);
  }
  disconnectTmdb(): void {
    setTmdbKey(null);
    this.tmdb = null;
  }

  /** Merged discovery rows: TMDB when connected, else the bundled Netflix snapshot (real titles, placeholder art). */
  private async discovery(page: { kind?: 'movie' | 'tv'; service?: ServiceId }): Promise<{ rows: Row[]; hero: TitleSummary[]; attribution: string[]; unavailable?: string }> {
    const kids = !!this.profile?.isKids;
    let pageRows: PageRow<unknown>[] = [];
    let unavailable: string | undefined;
    if (this.tmdb) {
      try {
        pageRows = page.service ? await this.tmdb.service(page.service, { kids }) : await this.tmdb.home({ kids, kind: page.kind });
        // TMDB list results carry no certification: a Kids profile only sees titles whose US rating is known (title page)
      } catch (e) {
        unavailable = `TMDB didn’t answer (${(e as Error).message}). Showing the bundled Netflix chart instead.`;
      }
    }
    if (!this.tmdb || unavailable) {
      const snap = new SnapshotBackend(page.service ? 'netflix' : 'all');
      if (page.service && page.service !== 'netflix') {
        const label = serviceById(page.service)?.label ?? page.service;
        return { rows: [], hero: [], attribution: [], unavailable: unavailable ?? `The demo has no ${label} data of its own. Connect TMDB in Settings to see what’s popular on ${label} right now (TMDB watch providers, US).` };
      }
      const kidsMaxCert = this.profile?.maxCert;
      pageRows = page.service ? await planService(snap, { netflix: [8] }, 'netflix', { now: new Date(), kids, kidsMaxCert }) : await planHome(snap, { netflix: [8] }, { now: new Date(), kind: page.kind, kids, kidsMaxCert });
    }
    const map = (m: Merged<unknown>): TitleSummary | null => {
      const base = this.registerMerged(m);
      if (!base || !this.allowed(base)) return null;
      return this.withUser({ ...base, providers: m.providers.length ? m.providers : base.providers, official: Object.keys(m.official).length ? m.official : undefined });
    };
    const rows: Row[] = [];
    for (const r of pageRows) {
      // an official chart keeps its published numbers
      const official = r.layout === 'top10' && !!r.service && /top10-(movie|tv)$/.test(r.id);
      const items = r.items
        .map((m) => {
          const title = map(m);
          const rank = official ? m.official[r.service!] : undefined;
          return title ? (rank ? { title, rank } : { title }) : null;
        })
        .filter((x): x is { title: TitleSummary; rank?: number } => !!x);
      if (items.length < 4) continue;
      rows.push({ id: r.id, title: r.title, layout: r.layout, items, note: r.note, service: r.service, seeAll: r.category && genreById(r.category) ? `/genre/${r.category}` : r.id.startsWith('svc-') ? `/service/${r.service}` : undefined });
    }
    const top = rows.filter((r) => r.layout === 'top10').flatMap((r) => r.items.slice(0, 3).map((i) => i.title));
    let hero = [...new Map(top.map((t) => [t.id, t])).values()].slice(0, 4);
    if (this.tmdb && !unavailable) hero = await Promise.all(hero.map((t) => this.tmdb!.withLogo(t).catch(() => t)));
    const attribution = this.tmdb && !unavailable
      ? [ATTRIBUTION.tmdb, ATTRIBUTION.justwatch, ATTRIBUTION.netflix]
      : [
          ATTRIBUTION.netflix + ' — week of Oct 4, 2026 (bundled snapshot).',
          'Category rows: a bundled snapshot of widely known real titles (title, year, genres, US rating); order is approximate popularity, not a live chart. Artwork is generated; connect TMDB in Settings for real artwork and every service.',
        ];
    return { rows, hero, attribution, unavailable };
  }

  /** put a merged row item in the catalog (TMDB titles are added on first sight) and return its summary */
  private registerMerged(m: Merged<unknown>): TitleSummary | null {
    const d = m.data as TitleDetail | TmdbMedia | undefined;
    if (!d) return null;
    if ('availability' in d) return this.catalog.get(d.id) ?? d;
    const s = summaryFromTmdb(m.kind === 'tv' ? ({ ...(d as object), media_type: 'tv' } as TmdbMedia) : (d as TmdbMedia));
    if (!this.catalog.has(s.id)) this.catalog.set(s.id, { ...s, cast: [], crew: [], audioLanguages: [], subtitleLanguages: [], extras: [] });
    const t = this.catalog.get(s.id)!;
    return { ...s, availability: t.availability };
  }

  // ---------- home & browse ----------
  /** Apple TV app order: Up Next · Top 10s · Trending · New · categories · Popular on <service> · your NAS · Because you watched · My List · Leaving soon. */
  async getHome(): Promise<HomeData> {
    await this.lat(120, 320);
    const library = this.library();
    const entries: ContinueEntry[] = Object.values(this.st.resume)
      .map((r): ContinueEntry | null => {
        const title = this.catalog.get(r.titleId);
        if (!title) return null;
        const ep = r.episodeId ? this.findEpisode(r.episodeId)?.ep : undefined;
        return { title: this.withUser(title), episode: ep, progress: r.positionSec / r.durationSec, positionSec: r.positionSec, lastPlayed: r.lastPlayed };
      })
      .filter((x): x is ContinueEntry => !!x && this.allowed(x.title) && !this.st.hiddenContinue.includes(x.title.id));
    // next up: for shows with a played episode and nothing in progress, the following episode
    const next: { title: TitleSummary; episode: Episode }[] = [];
    for (const t of this.catalog.values()) {
      if (t.kind !== 'show' || !this.allowed(t)) continue;
      const eps = (t.seasons ?? []).flatMap((s) => s.episodes);
      const lastPlayed = eps.map((e, i) => (this.st.played.includes(e.id) ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
      const inProgress = eps.some((e) => this.st.resume[e.id]);
      if (lastPlayed >= 0 && !inProgress && eps[lastPlayed + 1]) next.push({ title: this.withUser(t), episode: eps[lastPlayed + 1] });
    }
    const lastWatched = [...entries].sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed))[0]?.title;
    // round 9: no automatic pre-warm from Continue Watching unless the background-download opt-in is on
    if (this.getSettings().prewarm) this.prewarmContinue(entries);
    const myList = this.st.myList.map((id) => this.catalog.get(id)).filter((t): t is TitleDetail => !!t).map((t) => this.withUser(t));
    const disc = await this.discovery({});
    const nas = library.filter(isOnNas);
    const hiddenUp = new Set(this.st.hiddenUp ?? []);
    const upRow = withRemovable(upNextRow({ inProgress: entries, nextEpisodes: next, limit: 16 }));
    const upShown = upRow ? { ...upRow, items: upRow.items.filter((i) => !hiddenUp.has(i.title.id)) } : null;
    const seasonal = (await this.sm()).seasonalRows();
    const rows: (Row | null)[] = [
      upShown && upShown.items.length ? upShown : null,
      ...disc.rows,
      nas.length >= 4 ? { id: 'nas', title: 'In Your Library', layout: 'poster', items: nas.map((title) => ({ title })), seeAll: '/browse?where=nas', note: `Plays instantly · ${LIBRARY_NOTE}` } : null,
      ...seasonal,
      becauseYouWatchedRow(lastWatched, library),
      myListRow(myList),
      preparingRow(this.summaries()),
      leavingSoonRow(library, new Date()),
      ...collectionRows(library),
    ];
    const libHero = pickHero(library.filter(isOnNas), 2);
    return { hero: withPreview([...disc.hero, ...libHero].slice(0, 6)), rows: filterRowsForProfile(rows, this.profile), attribution: disc.attribution };
  }

  async getKindHome(kind: TitleKind): Promise<HomeData> {
    await this.lat(100, 260);
    const library = this.library().filter((t) => t.kind === kind);
    const disc = await this.discovery({ kind: kind === 'movie' ? 'movie' : 'tv' });
    const label = kind === 'movie' ? 'Movies' : 'Shows';
    const rows: (Row | null)[] = [
      ...disc.rows,
      { id: `${kind}-nas`, title: `${label} in Your Library`, layout: 'poster', items: library.filter(isOnNas).map((title) => ({ title })), seeAll: `/browse?kind=${kind}&where=nas`, note: LIBRARY_NOTE },
      { id: `${kind}-od`, title: 'On Demand', layout: 'poster', items: library.filter((t) => !isOnNas(t)).map((title) => ({ title })), seeAll: `/browse?kind=${kind}&where=ondemand`, note: LIBRARY_NOTE },
    ];
    return { hero: withPreview([...disc.hero, ...pickHero(library.filter(isOnNas), 2)].slice(0, 5)), rows: filterRowsForProfile(rows.filter((r) => !!r && r.items.length > 0), this.profile), attribution: disc.attribution };
  }

  async getService(id: string): Promise<ServicePage> {
    await this.lat(100, 260);
    const svc = serviceById(id);
    if (!svc) throw new Error('Unknown service');
    const disc = await this.discovery({ service: svc.id });
    return { service: { id: svc.id, label: svc.label }, hero: withPreview(disc.hero), rows: filterRowsForProfile(disc.rows, this.profile), attribution: disc.attribution, unavailable: disc.rows.length ? undefined : disc.unavailable };
  }

  /**
   * A curated collection's row (shared/catalog/collections.ts) from the bundled snapshot of real titles
   * (collections-snapshot.ts) — the same planner as the BFF (seasonal window, kids gating, ≥ 4 titles). `date` is the
   * ?date=YYYY-MM-DD override for trying seasons.
   */
  async getCuratedCollection(id: string, o: { kind?: TitleKind; date?: string; limit?: number } = {}): Promise<{ id: string; row: Row | null }> {
    await this.lat(40, 140);
    const snap = new SnapshotBackend('all');
    if (!(await snap.curated(id))) return { id, row: null };
    const kids = !!this.profile?.isKids;
    const planned = await planCollection(snap, id, { now: parseDateOverride(o.date, new Date()), kind: o.kind ? (o.kind === 'movie' ? 'movie' : 'tv') : undefined, kids, kidsMaxCert: this.profile?.maxCert, limit: o.limit ?? 20 });
    if (!planned) return { id, row: null };
    const items: { title: TitleSummary }[] = [];
    for (const m of planned.items) {
      const base = this.registerMerged(m);
      if (base && this.allowed(base)) items.push({ title: this.withUser(base) });
    }
    if (items.length < 4) return { id, row: null };
    return { id, row: { id: planned.id, title: planned.title, layout: 'poster', items, note: planned.note, seeAll: `/collections/${id}` } };
  }

  /** Browse pages through everything (40 per page, like the live BFF's discover pages); Kids only see rated titles. */
  async browse(f: BrowseFilters): Promise<BrowseResult> {
    await this.lat();
    let all = applyFilters(this.summaries(), f).filter(this.allowed);
    // e2e / perf harness: /browse?browseSynth=2000 pads the demo catalog to N distinct titles (a long Browse list on a slow CPU)
    const synth = typeof location === 'undefined' ? 0 : Math.min(5000, Number(new URLSearchParams(location.search).get('browseSynth')) || 0);
    if (synth > all.length && all.length) all = Array.from({ length: synth }, (_, i) => (i < all.length ? all[i]! : { ...all[i % all.length]!, id: `${all[i % all.length]!.id}~${i}` }));
    // perf harness: &synthRemote=1 gives every synthetic title a distinct proxied poster URL (+ BlurHash), so image loading is exercised like live (scripts/posterbench.mjs)
    if (synth && typeof location !== 'undefined' && new URLSearchParams(location.search).get('synthRemote'))
      all = all.map((t, i) => ({ ...t, poster: { kind: 'url' as const, url: `/api/img?src=${encodeURIComponent(`tmdb:w500:/synth${i}.jpg`)}&sig=x`, blurhash: SYNTH_HASHES[i % SYNTH_HASHES.length] } }));
    const page = Math.max(1, f.page ?? 1);
    const items = all.slice((page - 1) * BROWSE_PAGE, page * BROWSE_PAGE);
    return { items, total: all.length, page, hasMore: page * BROWSE_PAGE < all.length };
  }

  /** The demo's NAS library: the fictional placeholder titles (catalog.ts), never the real discovery titles. */
  private library(): TitleSummary[] {
    return this.summaries().filter((t) => !isRealTitleId(t.id) && !t.id.startsWith('tmdb-'));
  }

  async getGenres(): Promise<Genre[]> {
    await this.lat(20, 60);
    return GENRES.map(({ synonyms: _s, ...g }) => g);
  }

  async getGenre(id: string): Promise<{ genre: Genre; rows: Row[] }> {
    await this.lat();
    const g = genreById(id);
    if (!g) throw new Error('Unknown genre');
    const has = (t: TitleSummary) => t.genres.includes(g.name);
    // the NAS library (fictional placeholders) and the real titles are separate rows: popularity / category rows only
    // ever hold real titles
    const lib = this.library().filter(has);
    const real = this.summaries().filter((t) => isRealTitleId(t.id) && has(t) && t.year > 0);
    const rows: (Row | null)[] = [
      { id: 'g-nas', title: 'In your library', layout: 'poster', items: lib.filter(isOnNas).map((title) => ({ title })), note: LIBRARY_NOTE, seeAll: `/browse?genre=${id}&where=nas` },
      { id: 'g-movies', title: `${g.name} Movies`, layout: 'poster', items: real.filter((t) => t.kind === 'movie').map((title) => ({ title })), seeAll: `/browse?genre=${id}&kind=movie` },
      { id: 'g-shows', title: `${g.name} Shows`, layout: 'poster', items: real.filter((t) => t.kind === 'show').map((title) => ({ title })), seeAll: `/browse?genre=${id}&kind=show` },
      { id: 'g-od', title: 'On demand from your library', layout: 'poster', items: lib.filter((t) => !isOnNas(t)).map((title) => ({ title })), note: LIBRARY_NOTE },
    ];
    const { synonyms: _s, ...genre } = g;
    return { genre, rows: filterRowsForProfile(rows, this.profile) };
  }

  async getTitle(_kind: TitleKind, id: string): Promise<TitleDetail> {
    await this.lat();
    if (parseTmdbId(id)) {
      if (!this.tmdb) throw new Error('This title comes from TMDB — connect TMDB in Settings to open it.');
      const d = await this.tmdb.title(id);
      const prev = this.catalog.get(id);
      this.catalog.set(id, { ...d, availability: prev?.availability ?? d.availability, providers: prev?.providers ?? d.providers });
    }
    // a DVR recording (the live server's are Jellyfin items, which it serves as titles): the player reads it as a ready film, and
    // plays it from adHocSession
    if (id.startsWith('rec-') && !this.catalog.has(id)) {
      const now = Date.now();
      const r = (id.startsWith('rec-sx-') ? mockSportsDvr(now, buildGuide(now)) : this.dvr.recordings(buildGuide(now), now)).recordings.find((x) => x.id === id);
      if (!r) throw new Error('That recording is no longer on the DVR');
      const art = (variant: 'poster' | 'backdrop'): ImageRef => (r.image ?? { kind: 'proc', seed: `rec-${r.title}`, label: r.title, variant });
      return { id, kind: 'movie', title: r.episode ? `${r.title} · ${r.episode}` : r.title, year: new Date(r.start).getFullYear(), genres: [], overview: '', poster: art('poster'), backdrop: art('backdrop'), availability: { state: 'ready' }, cast: [], crew: [], audioLanguages: [], subtitleLanguages: [], extras: [] } as TitleDetail;
    }
    const t = this.get(id);
    if (!this.allowed(t)) throw new Error('This title is not available on this profile');
    const withUser = this.withUser(t);
    const seasons = t.seasons?.map((s) => ({
      ...s,
      episodes: s.episodes.map((e) => {
        const r = this.st.resume[e.id];
        return { ...e, user: { progress: r ? r.positionSec / r.durationSec : undefined, positionSec: r?.positionSec, played: this.st.played.includes(e.id) } };
      }),
    }));
    // Play/Resume target for shows: in-progress episode, else first unplayed
    let nextEpisodeId = t.nextEpisodeId;
    if (seasons) {
      const eps = seasons.flatMap((s) => s.episodes);
      nextEpisodeId = (eps.find((e) => e.user?.progress) ?? eps.find((e) => !e.user?.played && e.availability.state === 'ready') ?? eps[0])?.id;
    }
    const out: TitleDetail = { ...t, ...withUser, ...this.cutsOf(t), seasons, nextEpisodeId, ...mockFacts(t, seasons), ...(t.id === 'm-meridian' ? { audioLangCodes: ['en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'zh', 'ru', 'pl', 'sv'], subtitleLangCodes: ['en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'zh', 'ru', 'pl', 'sv', 'nl', 'da', 'fi', 'no', 'tr', 'ar'] } : {}), collectionId: t.collection ? `col-${t.collection}` : undefined };
    rememberOriginal(out.id, out.facts?.originalLang ?? out.facts?.originalLanguage);
    const nasLeaves = this.nasLeavesFor(out);
    // a copy on the server has an item id (the "..." menu's More languages asks for it)
    if (out.audioLangCodes && !out.jellyfinId) Object.assign(out, { jellyfinId: `jf-${t.id}`, canAddAudio: true });
    return nasLeaves ? { ...out, nasLeaves } : out;
  }

  /** "..." menu > More: a language request is queued, then ready on the next read (the real one lines up another copy's audio) */
  private audioReqs = new Map<string, number>();
  async requestAudio(itemId: string, lang: string): Promise<AudioRequestState> {
    await this.lat();
    this.audioReqs.set(`${itemId}|${lang}`, 0);
    return { status: 'queued' };
  }
  async audioRequest(itemId: string, lang: string): Promise<AudioRequestState> {
    const k = `${itemId}|${lang}`;
    const n = this.audioReqs.get(k);
    if (n === undefined) return { status: 'none' };
    this.audioReqs.set(k, n + 1);
    return { status: n >= 1 ? 'ready' : 'working' };
  }

  /** mock: another copy is found on the second look */
  async requestOtherCopy(itemId: string): Promise<OtherCopyState> {
    await this.lat();
    this.audioReqs.set(`copy|${itemId}`, 0);
    return { status: 'working' };
  }
  async otherCopy(itemId: string): Promise<OtherCopyState> {
    const n = this.audioReqs.get(`copy|${itemId}`);
    if (n === undefined) return { status: 'none' };
    this.audioReqs.set(`copy|${itemId}`, n + 1);
    return n >= 1 ? { status: 'ready', done: 1, total: 1 } : { status: 'working', done: 0, total: 1 };
  }

  async requestSubtitle(itemId: string, lang: string): Promise<AudioRequestState> {
    await this.lat();
    this.audioReqs.set(`sub|${itemId}|${lang}`, 0);
    return { status: 'working' };
  }
  async subtitleRequest(itemId: string, lang: string): Promise<AudioRequestState> {
    return this.audioRequest(`sub|${itemId}`, lang);
  }
  /** mock: what copies of a title carry (Spanish, French, Hindi, plus the original) */
  async languagesFound(): Promise<LanguagesFound> {
    await this.lat();
    return { audio: ['es', 'fr', 'hi', 'de'], subtitles: ['es', 'fr', 'ar', 'pl', 'tr'] };
  }

  async getMoreLikeThis(_kind: TitleKind, id: string): Promise<TitleSummary[]> {
    await this.lat();
    if (parseTmdbId(id) && this.tmdb) {
      const xs = await this.tmdb.similar(id).catch(() => []);
      return xs.map((x) => this.registerSummary(x)).filter(this.allowed).map((t) => this.withUser(t));
    }
    const t = this.get(id);
    // real chart titles: other titles from the same charts (no TMDB metadata to compare genres)
    const pool = isRealTitleId(t.id) ? this.summaries().filter((x) => isRealTitleId(x.id) && x.kind === t.kind && x.genres.some((g) => t.genres.includes(g))) : this.summaries().filter((x) => !isRealTitleId(x.id) && !x.id.startsWith('tmdb-'));
    return similarTitles(t, pool, 16);
  }

  private registerSummary(s: TitleSummary): TitleSummary {
    if (!this.catalog.has(s.id)) this.catalog.set(s.id, { ...s, cast: [], crew: [], audioLanguages: [], subtitleLanguages: [], extras: [] });
    return { ...s, availability: this.catalog.get(s.id)!.availability };
  }

  async getPerson(id: string): Promise<Person> {
    await this.lat();
    if (id.startsWith('tmdb-p-')) {
      if (!this.tmdb) throw new Error('Connect TMDB in Settings to open people from TMDB.');
      const p = await this.tmdb.person(id);
      return { ...p, credits: p.credits.map((c) => ({ ...c, title: this.withUser(this.registerSummary(c.title)) })).filter((c) => this.allowed(c.title)) };
    }
    const p = this.people.find((x) => x.id === id);
    if (!p) throw new Error('Person not found');
    return { ...p, bio: this.profile?.isKids ? '' : p.bio, credits: p.credits.filter((c) => this.allowed(c.title)).map((c) => ({ ...c, title: this.withUser(this.get(c.title.id)) })) };
  }

  async getPersonCollaborators(id: string): Promise<PersonCollaborator[]> {
    await this.lat();
    const me = this.people.find((x) => x.id === id);
    if (!me) return [];
    const mine = new Set(me.credits.filter((c) => this.allowed(c.title) && isOnNas(this.get(c.title.id))).map((c) => c.title.id));
    const found = new Map<string, { titles: Set<string>; roles: Map<string, number> }>();
    for (const tid of mine) {
      const d = this.catalog.get(tid);
      if (!d) continue;
      for (const c of [...d.cast, ...d.crew]) {
        if (c.personId === id) continue;
        const e = found.get(c.personId) ?? { titles: new Set<string>(), roles: new Map<string, number>() };
        e.titles.add(tid);
        const lab = c.department === 'Acting' ? 'Actor' : classifyJob(c.role, c.department).label;
        e.roles.set(lab, (e.roles.get(lab) ?? 0) + 1);
        found.set(c.personId, e);
      }
    }
    return [...found.entries()]
      .filter(([, e]) => e.titles.size >= 2)
      .sort((a, b) => b[1].titles.size - a[1].titles.size)
      .slice(0, 12)
      .flatMap(([pid, e]) => {
        const p = this.people.find((x) => x.id === pid);
        return p ? [{ personId: pid, name: p.name, photo: p.photo, role: [...e.roles.entries()].sort((x, y) => y[1] - x[1])[0]![0], together: e.titles.size, titles: [...e.titles] }] : [];
      });
  }

  async search(query: string): Promise<SearchResults> {
    await this.lat(80, 200);
    const titles = this.summaries();
    const people = this.people.map((p) => ({ ...p, credits: p.credits.filter((c) => this.allowed(c.title)) }));
    const parsed = parseQuery(query, { people: people.map((p) => p.name) });
    let res = rankAndGroup({ query, parsed, titles, people });
    if (!res.top && !res.movies.length && !res.shows.length && !res.people.length) {
      // typo tolerance: correct against the vocabulary of titles, people and genres
      const vocab = [...titles.map((t) => t.title), ...people.map((p) => p.name), ...GENRES.flatMap((g) => [g.name, ...g.synonyms])];
      const c = correctQuery(query, vocab);
      if (c.changed) {
        const p2 = parseQuery(c.text, { people: people.map((p) => p.name) });
        res = { ...rankAndGroup({ query, parsed: p2, titles, people, corrected: c.text }), corrected: c.text };
      }
    }
    if (this.tmdb && query.trim().length > 1) {
      const t = await this.tmdb.search(query).catch(() => null);
      if (t) {
        const seen = new Set([...res.movies, ...res.shows].map((x) => x.id));
        const add = (xs: TitleSummary[]) => xs.filter((x) => !seen.has(x.id)).map((x) => this.withUser(this.registerSummary(x))).filter(this.allowed);
        res = {
          ...res,
          movies: [...res.movies, ...add(t.movies)],
          shows: [...res.shows, ...add(t.shows)],
          people: [...res.people, ...t.people.filter((p) => !res.people.some((q) => q.name === p.name))],
          top: res.top ?? (t.movies[0] ? { type: 'title', title: this.withUser(this.registerSummary(t.movies[0])) } : t.people[0] ? { type: 'person', person: t.people[0] } : undefined),
        };
      }
    }
    return res;
  }

  private searchMockP: Promise<import('./searchMock').SearchMock> | null = null;
  /** the shared search engine over the demo catalog (lazy: it and the taxonomy are not in the first chunk) */
  private sm(): Promise<import('./searchMock').SearchMock> {
    this.searchMockP ??= import('./searchMock').then((m) => {
      const qs = new URLSearchParams(LOAD_QS);
      const season = qs.get('seasonDate');
      return new m.SearchMock({
        titles: () => this.summaries(), people: () => this.people, kids: () => !!this.profile?.isKids, synth: Math.min(600, Number(qs.get('synthSearch')) || 0),
        now: () => (season && !Number.isNaN(Date.parse(season)) ? new Date(season) : new Date()),
      });
    });
    return this.searchMockP;
  }
  async searchPage(q: SearchQuery, signal?: AbortSignal): Promise<SearchPage> {
    await this.lat(60, 140);
    // (throwIfAborted needs Chromium 100; Samsung TVs have 85)
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    // like the BFF (catalog.ts searchPage): a structured question ("90s sci-fi", a person, a runtime, 4K) is answered by the
    // structured search and paged like any other, with its interpretation ("1990s · Sci-Fi")
    const text = (q.q ?? '').trim();
    if (!q.theme && text) {
      const p = parseQuery(text);
      if (p.person || p.decade || p.year || p.yearFrom || p.yearTo || p.maxRuntime || p.minRuntime || p.is4k || p.sort) {
        const { pageFromLegacy } = await import('../../../../shared/search/page');
        return pageFromLegacy(await this.search(text), q);
      }
    }
    return (await this.sm()).search(q);
  }
  async getThemes(): Promise<ThemeList> {
    await this.lat(20, 60);
    return (await this.sm()).themes();
  }
  async getTheme(q: SearchQuery, signal?: AbortSignal): Promise<SearchPage> {
    return this.searchPage(q, signal);
  }
  /** the demo's library is its in-browser catalog; the on-demand figures are fixed illustrative numbers (no indexer to ask) */
  async getStats(): Promise<AppStats> {
    await this.lat(30, 80);
    const ts = this.summaries().filter((t) => t.availability.state === 'ready' || t.availability.state === 'partial');
    const movies = ts.filter((t) => t.kind === 'movie').length;
    const shows = ts.filter((t) => t.kind === 'show').length;
    const est = (n: number, e: number) => ({ estimate: Math.max(n, e), low: Math.max(n, Math.round(e * 0.9)), high: Math.round(e * 1.1), checked: 64, ready: true, precise: true });
    return { at: new Date().toISOString(), library: { movies, shows, episodes: shows * 8 }, reach: { movie: est(movies, 61_000), show: est(shows, 9_400) }, you: { movies: 4, episodes: 12, hours: 17 } };
  }
  /** the demo's Can't get list: a fixed illustration of each cause (no indexer to ask) */
  async getCantGet(): Promise<CantGet | null> {
    await this.lat(30, 80);
    if (this.profile?.isKids) return null;
    const at = new Date().toISOString();
    return {
      at,
      counts: { indexer: 3, provider: 2, lqOnly: 1, checking: 0, availableNow: 1 },
      postedElsewhere: 2,
      recommendation: { pick: 'indexer', text: 'Another indexer would fill the most: 2 titles are posted to Usenet but not listed by ours.' },
      sources: { indexers: ['NZBgeek', 'Usenet-Crawler'], providers: ['news.newshosting.com'] },
      entries: [
        { key: 'movie:1', kind: 'movie', title: 'The Quiet Harbour', year: 1998, origin: 'tried', status: 'available', since: at, availableAt: at },
        { key: 'movie:2', kind: 'movie', title: 'Paper Lanterns', year: 2024, origin: 'tried', status: 'provider', detail: '14 copies listed, all taken down', since: at },
        { key: 'movie:3', kind: 'movie', title: 'Glass Coast', year: 2026, origin: 'tried', status: 'lq-only', since: at },
        { key: 'ep:4:1:3', kind: 'episode', title: 'Northern Line S01E03', origin: 'tried', status: 'indexer', since: at, elsewhere: { posts: 2, complete: 2, source: 'binsearch' } },
        { key: 'movie:5', kind: 'movie', title: 'Les Petites Heures', year: 1971, origin: 'sampled', status: 'indexer', since: at, elsewhere: { posts: 1, complete: 1, source: 'binsearch' } },
        { key: 'show:6', kind: 'show', title: 'Morning Ferry', year: 2009, origin: 'sampled', status: 'indexer', since: at, elsewhere: { posts: 0, complete: 0, source: 'binsearch' } },
        { key: 'movie:7', kind: 'movie', title: 'Second Winter', year: 2015, origin: 'sampled', status: 'provider', since: at },
      ],
    };
  }
  async getCoverage(): Promise<CatalogCoverage> {
    await this.lat(40, 100);
    if (!this.profile?.isAdmin) throw new CodedError('Admin only', undefined, 403);
    return (await this.sm()).coverage();
  }

  async getScoreboard(league: string, date?: string): Promise<Scoreboard> {
    await this.lat();
    if (this.profile?.isKids) return { league, date: date ?? '', games: [] };
    const sb = mockScoreboard(league, date);
    // the sample networks behind the Games list's open row ride with the sample recordings (?mockSportsRec=1): v1 pages never see them
    return mockSportsRec() ? { ...sb, games: withMockBroadcasts(sb.games) } : sb;
  }
  async getStandings(league: string): Promise<Standings> {
    await this.lat();
    return this.profile?.isKids ? { league, columns: [], groups: [] } : mockStandings(league);
  }
  async getGameDetail(league: string, id: string, market?: { odds?: boolean; prob?: boolean }): Promise<GameDetail> {
    await this.lat();
    // the same rule the BFF applies: market data only when the profile asked for it, never on a kids profile
    const d = gateMarket(mockGameDetail(league, id), { odds: !!market?.odds && !this.profile?.isKids, prob: !!market?.prob && !this.profile?.isKids });
    // the BFF's own estimates ride along with the win-probability switch only (demo figures here, shaped and labelled like the server's)
    if (market?.prob && !this.profile?.isKids && d.game.sides) {
      const soccer = leagueById(league)?.sport === 'soccer';
      const h = 0.38 + (id.length % 5) * 0.06;
      d.models = { winProb: { est: true, informational: true, label: 'Win chances (est.)', method: 'Demo estimate from past results', n: 'Demo data', home: soccer ? h - 0.1 : h, away: soccer ? 0.9 - h : 1 - h, ...(soccer ? { draw: 0.2 } : {}), variant: 'elo' } };
    }
    return d;
  }
  // Watch replay: finding → fetching → ready (a demo replay) over a few seconds; a kids profile gets none (the BFF answers "unavailable")
  private replays = new Map<string, number>();
  async getReplay(league: string, id: string): Promise<ReplayState> {
    await this.lat();
    if (this.profile?.isKids) return { state: 'unavailable' };
    const at = this.replays.get(`${league}:${id}`);
    if (at === undefined) return { state: 'idle' };
    const age = Date.now() - at;
    return age < 1500 ? { state: 'finding' } : age < 3500 ? { state: 'fetching' } : { state: 'ready', titleId: 'e-cup' };
  }
  async requestReplay(r: ReplayRequest): Promise<ReplayState> {
    // an early search (the page opened) fetches nothing: the chip stays "Watch replay"
    if (!r.ahead && !this.replays.has(`${r.league}:${r.id}`)) this.replays.set(`${r.league}:${r.id}`, Date.now());
    return this.getReplay(r.league, r.id);
  }
  async getPlayerPage(league: string, id: string): Promise<PlayerPage> {
    await this.lat();
    return mockPlayerPage(league, id);
  }
  // batch 4: the extra ESPN-backed sports data; a kids profile gets nothing (the BFF answers 403)
  private noKidsSports(): void {
    if (this.profile?.isKids) throw new CodedError('Not available on this profile', undefined, 403);
  }
  async sx<K extends keyof SportsExtra>(kind: K, { league, id = '', season, kind: open, date }: ExtraQuery): Promise<SportsExtra[K]> {
    await this.lat(); this.noKidsSports();
    if (kind === 'open') { const { mockOpenKind } = await import('./sportsB17'); const o = mockOpenKind(open, { id: id || undefined, date }, mockQuiet()); if (o) return o as SportsExtra[K]; }
    const r = kind === 'player/career' ? mockPlayerCareer(league, id) : kind === 'player/splits' ? mockPlayerSplits(league, id) : kind === 'player/gamelog' ? mockPlayerGameLog(league, id, season)
      : kind === 'open' ? mockCricket() : kind === 'team/depth' ? mockTeamDepth(league, id) : kind === 'team/injuries' ? mockTeamInjuries(league, id) : kind === 'league/team-stats' ? mockLeagueTeamStats(league) : mockRatings(league);
    return r as SportsExtra[K];
  }
  async getAds(): Promise<AdInfo[]> {
    // (tests: `evsiu.mockAds` replaces the folder, e.g. with a broken file next to a good one)
    try { const o = JSON.parse(localStorage.getItem('evsiu.mockAds') ?? 'null') as AdInfo[] | null; if (Array.isArray(o)) return o; } catch { /* default */ }
    return this.mockAds.map(({ id, name, url, type, durSec }) => ({ id, name, url, type, ...(durSec ? { durSec } : {}) }));
  }
  /** the demo's ads folder: the demo ad plus what was imported in this tab (kept as object URLs, nothing leaves the browser) */
  private mockAds: AdItem[] = [{ id: 'demo', name: 'Demo ad', url: '/media/demo-ad.webm', type: 'video/webm', durSec: 12, bytes: 0, thumb: '', at: 0 }];
  private mockJobs: AdJob[] = [];
  async adLibrary(): Promise<AdLibraryApi> {
    const free = (n: string, except?: string) => {
      const taken = new Set(this.mockAds.filter((a) => a.id !== except).map((a) => a.name.toLowerCase()));
      if (!taken.has(n.toLowerCase())) return n;
      for (let k = 2; ; k++) if (!taken.has(`${n} ${k}`.toLowerCase())) return `${n} ${k}`;
    };
    const clean = (n: string) => n.replace(/\.(mp4|m4v|webm|mov)$/i, '').replace(/[\u0000-\u001f/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Ad';
    return {
      state: async () => { await this.lat(); return { ads: this.mockAds.slice(), jobs: this.mockJobs.slice(), canImport: true }; },
      importFile: async (file, name, onProgress, signal) => {
        const job: AdJob = { id: `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: clean(name), state: 'uploading', received: 0, total: file.size, at: Date.now() };
        this.mockJobs.push(job);
        for (let k = 1; k <= 4; k++) {
          await new Promise((r) => setTimeout(r, 120));
          if (signal?.aborted) { this.mockJobs = this.mockJobs.filter((j) => j !== job); throw new DOMException('Aborted', 'AbortError'); }
          job.received = Math.round((file.size * k) / 4);
          onProgress?.(k / 4);
        }
        job.state = 'preparing';
        setTimeout(() => {
          this.mockJobs = this.mockJobs.filter((j) => j !== job);
          if (!/^video\//.test(file.type)) { this.mockJobs.push({ ...job, state: 'failed', error: 'That file isn’t a video this server can read' }); return; }
          const url = URL.createObjectURL(file);
          this.mockAds.push({ id: job.id, name: free(job.name), url, type: file.type, bytes: file.size, thumb: '', at: Date.now() });
          this.mockAds.sort((a, b) => a.name.localeCompare(b.name));
        }, 900);
        return { ...job };
      },
      rename: async (id, name) => { const a = this.mockAds.find((x) => x.id === id); if (a) a.name = free(clean(name), id); },
      remove: async (id) => { const a = this.mockAds.find((x) => x.id === id); if (a?.url.startsWith('blob:')) URL.revokeObjectURL(a.url); this.mockAds = this.mockAds.filter((x) => x.id !== id); },
      dismiss: async (jobId) => { this.mockJobs = this.mockJobs.filter((j) => j.id !== jobId); },
    };
  }
  async getF1Season(): Promise<F1Season> {
    await this.lat();
    return mockF1Season();
  }
  async getTeamPage(league: string, id: string): Promise<TeamPage> {
    await this.lat();
    return mockTeamPage(league, id);
  }
  async getSportsLeaders(league: string): Promise<LeagueLeaders> {
    await this.lat();
    return this.profile?.isKids ? { league, boards: [] } : mockLeaders(league);
  }
  async getSportsClips(league: string, settled: boolean): Promise<SportClip[]> {
    await this.lat();
    // the demo reel stands in for ESPN footage (the same HLS reel and codec pick as the mock player: a codec-less test browser gets VP9); racing and rugby have none, like the real feed often
    if (this.profile?.isKids || /^(f1|nascar|irl|267979|180659|164205|3)$/.test(league) || /nascar/.test(league)) return [];
    const at = Date.now() - (settled ? 30 : 6) * 3600_000;
    return [{ id: `mock-${league}`, league, hls: `${HLS_URL}?l=${encodeURIComponent(league)}`, published: new Date(at).toISOString(), duration: 30 }];
  }
  async getSportsNews(league: string): Promise<SportNewsItem[]> {
    await this.lat();
    return this.profile?.isKids ? [] : mockSportsNews(league);
  }

  async getSports(): Promise<SportsEvent[]> {
    await this.lat();
    if (this.profile?.isKids) return [];
    const events = buildSports().map((e, i) => ({ ...e, score: e.status === 'upcoming' ? undefined : ['P1 Okafor-Lind · +4.2 s', '2 – 1', '6–4 3–6 7–5', 'Stage win: Halvorsen', 'Pole: Ferrante 1:31.204'][i % 5] }));
    // Sportarr events → the live channel airing them (the guide's sports programmes)
    return linkSportsToGuide(events, this.guide(), Date.now());
  }

  /** the demo lineup (antenna + free streaming), 26 h of guide, with this profile's favourites and DVR timers */
  private guide(): LiveChannel[] {
    const fav = this.profile ? this.dvr.favorites(this.profile.id) : new Set<string>();
    const g = this.dvr.annotate(buildGuide(Date.now())).map((c) => ({ ...c, favorite: fav.has(c.id), group: /kids|bolt|puzzle/i.test(c.name) ? 'Kids' : /news|weather|desert|valley|sonoran|canyon/i.test(c.name) ? 'News' : /sport|racing|football|league/i.test(c.name) ? 'Sports' : 'Entertainment' }));
    // like the live server: by channel number only (a favourite stays at its number), and a re-stream of a paid channel carries the VPN
    // mark (one sports channel each way: a VPN up, and none on)
    let sports = 0;
    const marked = g.map((c) => (c.group === 'Sports' && sports < 2 ? { ...c, vpn: (sports++ === 0 ? 'on' : 'off') as 'on' | 'off' } : c));
    const ordered = orderByNumber(marked);
    return this.profile?.isKids ? ordered.filter((c) => KIDS_CHANNELS.has(c.name)) : ordered;
  }

  async getLiveGuide(opts: { hours?: number; sports?: boolean } = {}): Promise<LiveChannel[]> {
    await this.lat();
    const now = Date.now();
    const from = Math.floor(now / 1800_000) * 1800_000 - 1800_000;
    const to = from + (opts.hours ?? 24) * 3600_000;
    return this.guide().map((c) => ({ ...c, programs: c.programs.filter((p) => Date.parse(p.end) > from && Date.parse(p.start) < to) }));
  }

  /** no channel is off air in the mock, except the ids in localStorage 'evsiu.mockOffAir' (tests) */
  async getLiveStatus(): Promise<{ id: string; dead: boolean }[]> {
    let off: string[] = [];
    try { off = (localStorage.getItem('evsiu.mockOffAir') ?? '').split(','); } catch { /* no storage */ }
    return this.guide().filter((c) => c.favorite).map((c) => ({ id: c.id, dead: off.includes(c.id) }));
  }

  async getProgramOverview(programId: string): Promise<string> {
    return this.guide().flatMap((c) => c.programs).find((p) => p.id === programId)?.overview ?? '';
  }

  async setChannelFavorite(channelId: string, on: boolean): Promise<void> {
    await this.lat(40, 100);
    if (this.profile) this.dvr.setFavorite(this.profile.id, channelId, on);
  }

  async record(programId: string, series = false): Promise<Timer | SeriesTimer> {
    await this.lat(80, 160);
    if (this.profile?.isKids) throw new Error('Kids profiles can’t schedule recordings');
    const r = this.dvr.record(this.profile?.id ?? 'anon', buildGuide(Date.now()), programId, series);
    this.admin.log(this.profile, series ? 'live.record.series' : 'live.record', programId);
    return r;
  }

  async cancelRecording(timerId: string, series = false): Promise<void> {
    await this.lat(40, 100);
    this.dvr.cancel(timerId, series);
  }

  private deletedRecs = new Set<string>();
  async deleteRecording(recordingId: string): Promise<void> {
    await this.lat(40, 100);
    this.deletedRecs.add(recordingId);
  }

  async getRecordings(): Promise<RecordingsData> {
    await this.lat();
    const d0 = this.dvr.recordings(buildGuide(Date.now()), Date.now());
    // the sample recordings of games (dev server / ?mockSportsRec=1): after the DVR's own, oldest first like a guide's
    const sx = mockSportsRec() ? mockSportsDvr(Date.now(), buildGuide(Date.now())) : { recordings: [], scheduled: [] };
    const d = { ...d0, recordings: [...d0.recordings, ...sx.recordings].filter((r) => !this.deletedRecs.has(r.id)), scheduled: [...d0.scheduled, ...sx.scheduled] };
    return this.profile?.isKids ? { recordings: d.recordings.filter((r) => KIDS_CHANNELS.has(r.channelName)), scheduled: [], series: [] } : d;
  }

  // ---------- Sports v2 › Recording: the server's runner (server/src/sports/autorec.ts), in the browser on the demo's boards and guide.
  // It schedules when the page is opened or the rules change (the server does it every 30 min); the demo's recordings are not deleted.
  private autoRecRead<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(key);
      return v ? (JSON.parse(v) as T) : fallback;
    } catch {
      return fallback;
    }
  }
  private async autoRecPass(): Promise<AutoRecStatus> {
    const now = Date.now();
    const rules = cleanAutoRecRules(this.autoRecRead<unknown>('evsiu.mockAutoRec', AUTOREC_DEFAULT), { inlineLogos: true });
    const made = this.autoRecRead<AutoRecMade[]>('evsiu.mockAutoRecMade', []);
    const guide = buildGuide(now);
    const dvr = await this.getRecordings();
    const leagues = [...new Set([...rules.teams.map((t) => t.league), ...rules.playoffs])];
    const d0 = Date.parse(new Date(now - 5 * 3600_000).toISOString().slice(0, 10));
    const dates = [-1, 0, 1, 2].map((k) => new Date(d0 + k * 86_400_000).toISOString().slice(0, 10));
    const boards = leagues.flatMap((league) => dates.map((date) => {
      const games = mockScoreboard(league, date, now).games;
      return { league, games: mockSportsRec() ? withMockBroadcasts(games) : games };
    }));
    const plan = planAutoRec(rules, boards, guide, dvr, made, now);
    for (const a of plan.add) {
      this.dvr.record(this.profile?.id ?? 'anon', guide, a.programId, false);
      made.push(madeFrom(a, now));
    }
    try { localStorage.setItem('evsiu.mockAutoRecMade', JSON.stringify(pruneMade(made, now))); } catch { /* no storage */ }
    const after = plan.add.length ? await this.getRecordings() : dvr;
    return { rules, available: true, upcoming: autoRecUpcoming(made, after, now), missing: missingView(plan.missing), lastRun: now };
  }
  async getAutoRec(): Promise<AutoRecStatus> {
    await this.lat(60, 140);
    if (this.profile?.isKids) throw new Error('Not available on this profile');
    return this.autoRecPass();
  }
  async setAutoRec(rules: AutoRecRules): Promise<AutoRecStatus> {
    if (this.profile?.isKids) throw new Error('Kids profiles can’t manage recordings');
    // stored at once, as the server does (it stores, then runs a pass before answering)
    const r = cleanAutoRecRules(rules, { inlineLogos: true });
    try { localStorage.setItem('evsiu.mockAutoRec', JSON.stringify(r)); } catch { /* no storage */ }
    await this.lat(80, 160);
    this.admin.log(this.profile, 'sports.autorec.rules', `${r.teams.length} teams`);
    return this.autoRecPass();
  }

  /** now / next and Start over for a channel */
  private liveInfo(channelId: string): LiveInfo | undefined {
    const ch = this.guide().find((c) => c.id === channelId);
    if (!ch) return undefined;
    const i = programIndexAt(ch.programs, Date.now());
    const now = i >= 0 ? ch.programs[i] : undefined;
    const rec = now ? this.dvr.recordings(buildGuide(Date.now()), Date.now()).recordings.find((r) => r.programId === now.id) : undefined;
    return { channelId: ch.id, number: ch.number, name: ch.name, ...(ch.favorite ? { favorite: true } : {}), now, next: i >= 0 ? ch.programs[i + 1] : undefined, startOverId: rec?.id };
  }

  // ---------- my list, ratings ----------
  async getMyList(): Promise<TitleSummary[]> {
    await this.lat();
    return this.st.myList.map((id) => this.catalog.get(id)).filter((t): t is TitleDetail => !!t && this.allowed(t)).map((t) => this.withUser(t));
  }

  async setMyList(title: TitleSummary, on: boolean): Promise<void> {
    await this.lat(40, 120);
    this.st.myList = this.st.myList.filter((x) => x !== title.id);
    if (on) this.st.myList.unshift(title.id);
    this.persist();
  }

  async rate(title: TitleSummary, rating: Rating | null): Promise<void> {
    await this.lat(40, 100);
    if (rating) this.st.ratings[title.id] = rating;
    else delete this.st.ratings[title.id];
    this.persist();
  }

  /** zk-manage: the demo's Recently played (resume points and watched episodes), minus what this profile removed */
  private recentPlayedRow(): Row | null {
    const hidden = new Set(this.st.recentHidden ?? []);
    const seen = new Set<string>();
    const entries: ContinueEntry[] = [];
    const add = (id: string, lastPlayed: string, progress: number, epId?: string) => {
      const t = this.catalog.get(id);
      if (!t || !this.allowed(t) || seen.has(t.id)) return;
      seen.add(t.id);
      entries.push({ title: this.withUser(t), episode: epId ? this.findEpisode(epId)?.ep : undefined, progress, lastPlayed });
    };
    for (const r of Object.values(this.st.resume).sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed))) add(r.titleId, r.lastPlayed, r.positionSec / r.durationSec, r.episodeId);
    this.st.played.forEach((id, i) => {
      const f = this.findEpisode(id);
      add(f ? f.show.id : id, new Date(NOW.getTime() - (96 + i) * 3600_000).toISOString(), 1);
    });
    const row = recentRow(entries.filter((e) => !hidden.has(e.title.id)), { now: NOW.getTime() });
    return row;
  }

  async removeFromRecent(titleId: string): Promise<void> {
    await this.lat(40, 100);
    this.st.recentHidden = [...new Set([...(this.st.recentHidden ?? []), titleId])];
    this.persist();
  }
  async clearUpNext(): Promise<{ titleIds: string[] }> {
    await this.lat(40, 100);
    const home = await this.getHome();
    const ids = (home.rows.find((r) => r.id === 'upnext')?.items ?? []).map((i) => i.title.id);
    this.st.hiddenUp = [...new Set([...(this.st.hiddenUp ?? []), ...ids])];
    this.persist();
    return { titleIds: ids };
  }
  async removalDeletesFile(): Promise<boolean> {
    return true;
  }
  async restoreUpNext(titleIds: string[]): Promise<void> {
    await this.lat(40, 100);
    this.st.hiddenUp = (this.st.hiddenUp ?? []).filter((x) => !titleIds.includes(x));
    this.st.hiddenContinue = this.st.hiddenContinue.filter((x) => !titleIds.includes(x));
    this.persist();
  }
  async restoreRecent(o: { titleIds?: string[]; clearedAt?: number }): Promise<void> {
    await this.lat(40, 100);
    this.st.recentHidden = o.titleIds ? (this.st.recentHidden ?? []).filter((x) => !o.titleIds!.includes(x)) : this.st.recentHidden;
    this.persist();
  }

  async removeFromContinue(titleId: string): Promise<void> {
    await this.lat(40, 100);
    this.st.hiddenUp = [...new Set([...(this.st.hiddenUp ?? []), titleId])];
    this.st.hiddenContinue.push(titleId);
    for (const [k, r] of Object.entries(this.st.resume)) if (r.titleId === titleId) delete this.st.resume[k];
    this.persist();
  }

  // ---------- the simulated acquisition pipeline ----------
  private bgSent = new Set<string>();
  prepare(title: TitleSummary, onEvent: (e: PrepareEvent) => void, opts: { episodeId?: string; background?: boolean } = {}): () => void {
    const t = this.get(title.id);
    if (opts.background && opts.episodeId) {
      // the player preparing the next episode: one episode, follows "Prepare the next episode"
      if (this.getSettings().prepareNext === false) return () => {};
      const ep = t.seasons?.flatMap((x) => x.episodes).find((e) => e.id === opts.episodeId);
      if (ep?.availability.state === 'ready') {
        onEvent({ step: 'ready', progress: 1, message: 'Ready' });
        return () => {};
      }
      const key = `${t.id}:${opts.episodeId}`;
      if (!this.bgSent.has(key)) {
        this.bgSent.add(key);
        (globalThis as { __evsiuPrewarm?: unknown[] }).__evsiuPrewarm?.push({ titleId: t.id, reason: 'next-episode', result: 'sent' });
      }
      const id = setTimeout(() => onEvent({ step: 'ready', progress: 1, message: 'Ready' }), 1500);
      return () => clearTimeout(id);
    }
    if (t.availability.state === 'ready' || (t.availability.state === 'partial' && t.kind === 'show' && !t.seasons?.some((s) => s.availability.state !== 'ready'))) {
      onEvent({ step: 'ready', progress: 1, message: 'Ready' });
      return () => {};
    }
    const job = this.jobs.get(t.id) ?? this.startJob(t, 0);
    job.events.forEach(onEvent);
    job.listeners.add(onEvent);
    return () => job.listeners.delete(onEvent);
  }

  private startJob(t: TitleDetail, from: number): Job {
    const job: Job = { titleId: t.id, events: [], listeners: new Set(), done: false, timers: [], prev: t.availability };
    const key = t.id;
    this.jobs.set(key, job);
    const quality = (t.badges ?? []).includes('4K') ? '2160p WEB-DL HDR' : '1080p WEB-DL';
    type Stage = [number, PrepareEvent];
    // what the BFF reports about the search and the chosen release (Usenet: no seeders or peers; the size is the bar's own "x of y GB")
    const src = { indexers: 6, source: { indexer: 'Usenet indexer', protocol: 'usenet' } };
    const stages: Stage[] = [
      [0, { step: 'requested', progress: 0.05, message: 'Requested', etaSec: 20 }],
      [2500, { step: 'searching', progress: 0.18, message: `Searching indexers for ${t.title}. 6 active indexers`, etaSec: 17, indexers: 6 }],
      [6500, { step: 'found', stage: 'downloading', progress: 0.38, ...src, message: `Loading · ${quality}`, etaSec: 12, sizeBytes: 2.4e9, leftBytes: 2.3e9 }],
      [8200, { step: 'found', stage: 'downloading', progress: 0.45, ...src, message: `Loading · ${quality}`, etaSec: 9, sizeBytes: 2.4e9, leftBytes: 1.7e9 }],
      [9800, { step: 'found', stage: 'downloading', progress: 0.55, ...src, message: `Loading · ${quality}`, etaSec: 6, sizeBytes: 2.4e9, leftBytes: 1.0e9 }],
      [11000, { step: 'found', stage: 'downloading', progress: 0.62, ...src, message: `Loading · ${quality}`, etaSec: 2, sizeBytes: 2.4e9, leftBytes: 0.3e9 }],
      [11500, { step: 'mounted', progress: 0.7, message: 'Connected · ready to stream', etaSec: 6 }],
      [15500, { step: 'library', progress: 0.9, message: 'Added to your library', etaSec: 2 }],
      [18500, { step: 'ready', progress: 1, message: 'Ready' }],
    ];
    // ?mockPrepare=failed: the request starts, searches, then the arr gives up
    if (mockPrepareFails()) stages.splice(2, stages.length, [3500, { step: 'failed', progress: 0.18, message: 'Could not finish' }]);
    const startAt = stages.findIndex(([, e]) => e.progress >= from);
    const base = stages[Math.max(0, startAt)][0];
    const emit = (e: PrepareEvent) => {
      job.events.push(e);
      // a failed request is over: Retry must start a fresh one, not replay this one's events
      if (e.step === 'failed') {
        job.done = true;
        if (this.jobs.get(key) === job) this.jobs.delete(key);
      }
      if (e.step !== 'ready') this.applyAvailability(t.id, { state: 'preparing', progress: e.progress, etaSec: e.etaSec }, false);
      for (const l of job.listeners) l(e);
    };
    for (const [ms, e] of stages.slice(Math.max(0, startAt))) {
      job.timers.push(setTimeout(() => {
        if (e.step === 'ready') {
          this.applyAvailability(t.id, { state: 'ready' });
          job.done = true;
          this.jobs.delete(key);
          if (this.st) {
            this.st.notifications.unshift({ id: `n-${Date.now()}`, titleId: t.id, kind: t.kind, message: `${t.title} is ready to watch`, at: new Date().toISOString(), read: false });
            this.persist();
          }
        }
        emit(e);
      }, (ms - base) / this.speed));
    }
    return job;
  }

  /** the titles being prepared right now (a test hook: after Cancel this is empty) */
  pendingPrepares(): string[] {
    return [...this.jobs.keys()];
  }

  /** Downloads (demo / e2e): a licence ledger in memory and a tiny data: file in place of the stream, so the whole flow (confirm, progress, saved, remove) runs without a server */
  private dlLedger = new Map<string, import('../../../../shared/downloads').DownloadView>();
  downloadApi(): import('../../downloads/engine').DownloadApi {
    const L = this.dlLedger;
    const mockSession = () => ({ protocol: 'direct', url: reelMp4, durationSec: 600, audioTracks: [], subtitleTracks: [], chapters: [] }) as unknown as import('../../../../shared/types').PlaybackSession;
    const view = (r: import('../../../../shared/downloads').DownloadView) => ({ ...r, remainingMs: r.expiresAt - Date.now() });
    return {
      create: async (b) => {
        await delay(1500);
        const now = Date.now();
        const id = `mock-dl-${now}-${L.size}`;
        const keep = (b.keepDays ?? 14) * 86_400_000;
        const rec = { id, profile: this.profile?.id ?? 'p', titleId: b.titleId, episodeId: b.episodeId, kind: b.kind ?? 'movie', title: this.get(b.titleId)?.title ?? 'Title', deviceId: b.deviceId, deviceName: b.deviceName, quality: b.quality, issuedAt: now, expiresAt: now + keep, state: 'issued', remainingMs: keep, keepDays: b.keepDays, afterPlayHours: b.afterPlayHours } as import('../../../../shared/downloads').DownloadView;
        L.set(id, rec);
        const session = mockSession();
        return { download: view(rec), session, estimateBytes: 1_000_000 };
      },
      session: async () => mockSession(),
      complete: async (id) => { const r = L.get(id)!; r.state = 'ready'; return view(r); },
      failed: async (id) => void (L.get(id) && (L.get(id)!.state = 'failed')),
      played: async (id) => view(L.get(id)!),
      renew: async (id) => view(L.get(id)!),
      revoke: async (id) => void L.delete(id),
      list: async () => [...L.values()].map(view),
    };
  }

  /**
   * "Cancel" on the Preparing screen, as the BFF does it (server/src/catalog/catalog.ts cancelPrepare): stop the fetch and keep nothing. A title (or
   * episode) the library already holds is kept; for a show, the episodes already in the library stay and are counted.
   */
  async cancelPrepare(title: TitleSummary, opts: { episodeId?: string; season?: number } = {}): Promise<{ kept: boolean; fileDeleted: boolean; keptInLibrary?: number }> {
    await this.lat(40, 100);
    const t = this.get(title.id);
    const ready = t.availability.state === 'ready';
    const epReady = opts.episodeId ? t.seasons?.flatMap((x) => x.episodes).find((e) => e.id === opts.episodeId)?.availability.state === 'ready' : false;
    const key = t.id;
    const job = this.jobs.get(key);
    if (job) {
      for (const id of job.timers) clearTimeout(id);
      job.listeners.clear();
      this.jobs.delete(key);
      if (job.prev) this.applyAvailability(t.id, job.prev, false);
    }
    if (t.kind === 'show' && !opts.episodeId) {
      const have = (t.seasons ?? []).flatMap((x) => x.episodes).filter((e) => e.availability.state === 'ready').length;
      return { kept: have > 0 && !job, fileDeleted: false, keptInLibrary: have };
    }
    return { kept: ready || epReady, fileDeleted: false };
  }

  // ---------- playback ----------
  async startPlayback(titleId: string, opts: { episodeId?: string; startSec?: number; extra?: string; maxBitrateMbps?: number; subtitleIndex?: number; burnInSubtitles?: boolean; rClientMbps?: number; avc?: boolean; noDirect?: boolean; webEngine?: boolean } = {}): Promise<PlaybackSession> {
    // BFF + Jellyfin PlaybackInfo; a RAM-warm title's PlaybackInfo is already cached in the BFF
    const cache = this.cacheState(titleId);
    // e2e hook (mock only): hold one title's start this many ms, to stand for a slow NAS (e2e/click-target.spec.ts)
    const hold = (globalThis as { __evsiuMockPlayDelay?: Record<string, number> }).__evsiuMockPlayDelay?.[titleId];
    if (hold) await new Promise((r) => setTimeout(r, hold));
    if (cache === 'ram' && !opts.extra) await this.lat(20, 60);
    else await this.lat(150, 350);
    if (opts.extra || !(this.catalog.has(titleId) || this.cuts.has(titleId))) return this.adHocSession(titleId, opts.extra, opts.startSec);
    const t = this.get(titleId);
    if (!this.allowed(t)) throw new Error('Not allowed on this profile');
    let label = t.title;
    let subtitle: string | undefined;
    let next: PlaybackSession['next'];
    let prev: PlaybackSession['prev'];
    let key = t.id;
    if (t.kind === 'show' && !t.seasons?.length) {
      // a chart show without episode data (Netflix publishes the season, not episodes): play it as one item
      if (t.availability.state !== 'ready') throw new Error('Title not ready');
      subtitle = t.tagline;
    } else if (t.kind === 'show') {
      const epId = opts.episodeId ?? (await this.getTitle('show', t.id)).nextEpisodeId!;
      const found = this.findEpisode(epId);
      if (!found) throw new Error('Episode not found');
      if (found.ep.availability.state !== 'ready') throw new Error('Episode not ready');
      key = found.ep.id;
      subtitle = `S${found.ep.season} · E${found.ep.number}  ${found.ep.title}`;
      const n = this.nextEpisode(t, found.ep);
      if (n) next = { titleId: t.id, episodeId: n.id, label: `S${n.season} · E${n.number}  ${n.title}`, still: n.still };
      const pv = this.prevEpisode(t, found.ep);
      if (pv) prev = { titleId: t.id, episodeId: pv.id, label: `S${pv.season} · E${pv.number}  ${pv.title}`, still: pv.still };
    } else if (t.availability.state !== 'ready') {
      throw new Error('Title not ready');
    }
    const r = this.st.resume[key];
    // ledger positions of real-length titles map proportionally onto the 60 s test reel (40 % stays 40 %)
    const scaled = r ? (r.durationSec === REEL_SEC ? r.positionSec : (r.positionSec / r.durationSec) * REEL_SEC) : 0;
    const startSec = opts.startSec ?? (r && resumeDecision(scaled, REEL_SEC, MOCK_RESUME) === 'resume' ? scaled : 0);
    const useHls = !DEMO && t.kind === 'movie';
    // an Atmos title carries a UHD Blu-ray-like set of tracks: TrueHD Atmos 7.1 (default), DD+ Atmos 5.1, a Spanish dub
    const atmosT = (t.badges ?? []).includes('Atmos');
    const mockAudio = atmosT
      ? [
          { index: 1, label: 'English · TrueHD Atmos 7.1', language: 'en', codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8, isDefault: true },
          { index: 8, label: 'English · Dolby Digital Plus Atmos 5.1', language: 'en', codec: 'eac3', profile: 'Dolby Digital Plus + Dolby Atmos', channels: 6, isDefault: false },
          { index: 2, label: 'Spanish · Stereo', language: 'es', codec: 'aac', profile: undefined, channels: 2, isDefault: false },
        ]
      : [
          { index: 1, label: 'English · 5.1', language: 'en', codec: 'eac3', profile: undefined, channels: 6, isDefault: true },
          { index: 2, label: 'Spanish · Stereo', language: 'es', codec: 'aac', profile: undefined, channels: 2, isDefault: false },
        ];
    const playSessionId = `mock-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    // the mock NAS keeps everything on the NzbDav/rclone mount (as in this homelab), so every play warms the cache
    const capMbps = applyStreamingQuality(currentCaps(), opts.extra === 'trailer' ? 'auto' : effectivePrefs(this.getSettings(), titleId).quality, opts.maxBitrateMbps).maxBitrateMbps;
    const q = this.qualityFor(t, capMbps, opts.burnInSubtitles);
    const runtime = (t.runtimeMin ?? 100) * 60;
    const avg = q.bitrateMbps ?? 8;
    this.warmJobs.set(playSessionId, { at: Date.now(), avg, durationSec: runtime, trace: syntheticTrace(avg, runtime, hashSeed(t.id), 1), sizeBytes: Math.round((avg * 1e6 * runtime) / 8), local: !!capMbps || !!opts.burnInSubtitles, headLocal: cache === 'ram' || (cache === 'nvme' && this.nvmeMetaKnown()), measureSec: cache === 'cold' ? 1.2 : 0.6, sent: q.convert?.mbps });
    if (this.warmJobs.size > 20) this.warmJobs.delete(this.warmJobs.keys().next().value as string);
    return {
      itemId: key,
      titleId: t.id,
      playSessionId,
      warm: { id: playSessionId, local: !!capMbps || !!opts.burnInSubtitles },
      headCached: cache === 'ram',
      mediaSourceId: `ms-${key}`,
      url: useHls ? HLS_URL : REEL,
      protocol: useHls ? 'hls' : 'direct',
      startSec,
      durationSec: REEL_SEC,
      title: label,
      subtitle,
      segments: [
        { type: 'Intro', startSec: 4, endSec: 16 },
        { type: 'Outro', startSec: 52, endSec: 60 },
      ],
      chapters: [
        { name: 'Opening', startSec: 0 },
        { name: 'Title sequence', startSec: 4 },
        { name: 'Act one', startSec: 16 },
        { name: 'Act two', startSec: 34 },
        { name: 'End credits', startSec: 52 },
      ],
      audioTracks: mockAudio.map(({ index, label, language, codec, isDefault }) => ({ index, label, language, codec, isDefault })),
      // the same choice the BFF makes (shared/quality/audio.ts): language first, then object > lossless > lossy among
      // what this device plays as is
      audioChoice: (() => {
        const pick = pickAudioTrack(mockAudio.map((a) => ({ index: a.index, codec: a.codec, profile: a.profile, channels: a.channels, language: a.language, isDefault: a.isDefault })), this.caps(), { languages: ['en'] });
        return pick ? { index: pick.index, reason: pick.reason, mode: pick.mode } : undefined;
      })(),
      subtitleTracks: [
        { index: 3, label: 'English', language: 'en', url: vttEn, format: 'vtt' },
        { index: 4, label: 'Spanish', language: 'es', url: vttEs, format: 'vtt' },
        { index: 5, label: 'English · Blu-ray (PGS)', language: 'en', url: supEn, format: 'pgs', codec: 'pgssub' },
        ...(DEMO ? [] : [{ index: 6, label: 'English · styled (ASS)', language: 'en', url: assEn, format: 'ass' as const, codec: 'ass' }]),
        { index: 7, label: 'Français · DVD (image)', language: 'fr', format: 'burn-in', codec: 'dvdsub' },
      ],
      burnedInSubtitles: !!opts.burnInSubtitles,
      trickplay: { urlTemplate: trickSprite, width: 160, height: 90, tileCols: 10, tileRows: 6, intervalSec: 1, count: 60 },
      next,
      prev,
      quality: `${useHls ? 'Mock HLS' : 'Direct Play'} · ${H264 ? 'H.264/AAC' : 'VP9/Opus'} 480×270 (test reel)`,
      ...q,
      cast: t.cast.slice(0, 12),
    };
  }

  /** trailers / extras / sports events / live channels: the reel, no resume tracking */
  private adHocSession(id: string, extra?: string, startSec = 0): PlaybackSession {
    const t = this.catalog.get(id);
    const ev = buildSports().find((e) => e.id === id);
    const live = id.startsWith('ch-') ? this.liveInfo(id) : undefined;
    const rec = id.startsWith('rec-sx-') ? mockSportsDvr(Date.now(), buildGuide(Date.now())).recordings.find((r) => r.id === id)
      : id.startsWith('rec-') ? this.dvr.recordings(buildGuide(Date.now()), Date.now()).recordings.find((r) => r.id === id) : undefined;
    if (!t && !ev && !live && !rec) throw new Error('Not found');
    if (live) {
      // a live channel joins "now": the reel loops, offset by how far into the programme we are
      const into = live.now ? (Date.now() - Date.parse(live.now.start)) / 1000 : 0;
      startSec = into % (REEL_SEC - 1);
    }
    // test hook (e2e): a live channel plays the HLS reel from its start, so a playlist the test marks with ad cues reaches the player's break engine
    let liveHls = false;
    try { liveHls = !!live && localStorage.getItem('evsiu.mockLiveHls') === '1'; } catch { /* no storage */ }
    const title = t ? t.title : ev ? ev.title : live ? `${live.number} · ${live.name}` : rec!.title;
    const subtitle = t ? (extra === 'trailer' ? 'Official Trailer' : extra ? `Extra · ${extra}` : undefined) : ev ? ev.league : live ? live.now?.title ?? 'Live' : `Recorded ${new Date(rec!.start).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })} · ${rec!.channelName}`;
    return {
      itemId: `${id}:${extra ?? 'live'}`, titleId: id, playSessionId: `mock-${Date.now()}`, mediaSourceId: 'ms-adhoc', url: liveHls ? HLS_URL : REEL, protocol: liveHls ? 'hls' : 'direct',
      startSec: liveHls ? 0 : startSec, durationSec: REEL_SEC, title, subtitle, segments: [], chapters: [], audioTracks: [{ index: 1, label: 'English · Stereo', language: 'en', isDefault: true }],
      subtitleTracks: [{ index: 3, label: 'English', language: 'en', url: vttEn }], trickplay: { urlTemplate: trickSprite, width: 160, height: 90, tileCols: 10, tileRows: 6, intervalSec: 1, count: 60 },
      quality: 'Direct Play · test reel', ephemeral: true, live, ...(extra === 'trailer' ? { preview: true } : {}),
    };
  }

  async reportPlayback(s: PlaybackSession, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop'): Promise<void> {
    if (!this.st || s.ephemeral) return;
    const ep = s.itemId !== s.titleId ? s.itemId : undefined;
    const decision = resumeDecision(positionSec, s.durationSec, MOCK_RESUME);
    if (decision === 'played' && (event === 'stop' || event === 'progress')) {
      delete this.st.resume[s.itemId];
      if (!this.st.played.includes(s.itemId)) this.st.played.push(s.itemId);
    } else if (positionSec > 1) {
      this.st.resume[s.itemId] = { titleId: s.titleId, episodeId: ep, positionSec, durationSec: s.durationSec, lastPlayed: new Date().toISOString() };
      this.st.hiddenContinue = this.st.hiddenContinue.filter((x) => x !== s.titleId);
      // new watching puts a title back in Up Next / Recently played
      this.st.hiddenUp = (this.st.hiddenUp ?? []).filter((x) => x !== s.titleId);
      this.st.recentHidden = (this.st.recentHidden ?? []).filter((x) => x !== s.titleId);
    }
    this.persist();
    (globalThis as { __evsiuReports?: unknown[] }).__evsiuReports?.push({ event, positionSec, itemId: s.itemId });
    try { noteReport(localStorage, { itemId: s.itemId, title: s.title, positionSec, event, at: Date.now() }, this.profile?.id); } catch { /* storage blocked */ }
  }

  async savedPosition(itemId: string): Promise<import('../../../../shared/api').PositionInfo | undefined> {
    const r = this.st?.resume[itemId];
    return { serverNow: Date.now(), ledger: r ? { positionSec: r.positionSec, durationSec: r.durationSec, played: false, updatedAt: Date.parse(r.lastPlayed) || Date.now(), source: 'mock' } : undefined };
  }


  // ---------- round 2: quality, smart start, pre-warming, parity features ----------
  /** Mock source file: an 8K remux for 8K titles (the quality path warns on smaller screens), 4K WEB-DL (E-AC-3 Atmos) for 4K titles, else 1080p. */
  sourceFor(t: TitleDetail): SourceInfo {
    const b = t.badges ?? [];
    const uhd = b.includes('4K');
    const range = b.includes('Dolby Vision') ? 'DOVIWithHDR10' : b.includes('HDR10+') ? 'HDR10Plus' : uhd ? 'HDR10' : 'SDR';
    const atmos = b.includes('Atmos');
    if (b.includes('8K')) return { container: 'mkv', video: { codec: 'hevc', width: 7680, height: 4320, range: range === 'SDR' ? 'HDR10' : range, bitDepth: 10 }, audio: { codec: 'truehd', channels: 8, atmos: true }, bitrateMbps: 130 };
    if (uhd) return { container: 'mkv', video: { codec: 'hevc', width: 3840, height: 2160, range, bitDepth: 10 }, audio: { codec: 'eac3', channels: 6, atmos }, bitrateMbps: 18 };
    return { container: 'mp4', video: { codec: 'h264', width: 1920, height: 1080, range: 'SDR', bitDepth: 8 }, audio: { codec: 'eac3', channels: 6 }, bitrateMbps: 8 };
  }

  private qualityFor(t: TitleDetail, maxBitrateMbps?: number, burnIn?: boolean): Partial<PlaybackSession> {
    const src = this.sourceFor(t);
    const caps = this.caps();
    const plan = planPlayback(src, caps, maxBitrateMbps ?? Infinity);
    if (burnIn) {
      // burned-in subtitles = the video is re-encoded (what Jellyfin reports as SubtitleCodecNotSupported)
      plan.decision = 'transcode';
      plan.reasons = [...plan.reasons, 'SubtitleCodecNotSupported'];
      plan.videoOut = { codec: caps.video.hevc ? 'hevc' : 'h264', width: Math.min(src.video.width, caps.video.maxWidth), range: 'SDR' };
    }
    // (away from home the server holds a conversion to 8 Mbps, server/src/catalog/catalog.ts remoteCap)
    const sent = Math.min(maxBitrateMbps ?? Infinity, src.bitrateMbps ?? 8, this.getSettings().mockLine === 'remote' ? 8 : Infinity);
    return { source: src, ...(plan.decision === 'transcode' ? { convert: { mbps: sent } } : {}), audioOut: plan.audioOut, bitrateMbps: maxBitrateMbps ? Math.min(maxBitrateMbps, src.bitrateMbps ?? Infinity) : src.bitrateMbps, qualityPath: describeQualityPath(src, plan, caps) };
  }

  caps(): MediaCaps {
    return currentCaps();
  }

  /**
   * Simulated network. Ingest = the home line that Usenet downloads arrive on (NzbDav → rclone on the NAS); client =
   * the player's own link to the NAS. "TV Ethernet" caps the client at 94 Mbps; "away from home" is a slow client.
   */
  private mockNet(): { ingest: number; client: number } {
    const k = (this.getSettings().mockLine ?? 'median') as LineProfile;
    if (k === 'evening') return { ingest: LINE_PROFILES.evening.mbps, client: 500 };
    if (k === 'tvEthernet') return { ingest: LINE_PROFILES.median.mbps, client: 94 };
    if (k === 'remote') return { ingest: LINE_PROFILES.median.mbps, client: LINE_PROFILES.remote.mbps };
    return { ingest: LINE_PROFILES.median.mbps, client: 500 };
  }

  async clientLinkMbps(): Promise<number | null> {
    return Math.min(this.mockNet().client, this.caps().networkCapMbps ?? Infinity);
  }

  /** mock warm jobs: bytes "read through the rclone cache" grow at the ingest rate (scaled by ?mockSpeed) */
  private warmJobs = new Map<string, { at: number; avg: number; durationSec: number; trace: number[]; sizeBytes: number; local: boolean; headLocal?: boolean; measureSec?: number; sent?: number }>();

  async warmStatus(id: string, rClientMbps?: number): Promise<WarmInfo> {
    await delay(20);
    const j = this.warmJobs.get(id);
    if (!j) throw new Error('Unknown play session');
    const net = this.mockNet();
    const elapsed = ((Date.now() - j.at) / 1000) * this.speed;
    // a head in the RAM store lets the planner use the model prior at once (server/src/playback/warm.ts); otherwise the first
    // ingest measurement takes ~0.6 s (NVMe-warm) or longer (cold: the first Usenet articles)
    const measuring = !j.local && !j.headLocal && elapsed < (j.measureSec ?? 0.6);
    const warmedBytes = j.local ? j.sizeBytes : Math.min(j.sizeBytes, Math.floor((net.ingest * 1e6 * elapsed) / 8));
    // what ffprobe would have binned so far: the seconds of film already in the cache
    const cachedSec = Math.floor(warmedBytes / ((j.avg * 1e6) / 8));
    const bins: number[] = [];
    for (let k = 0; k + 2 <= Math.min(cachedSec, j.trace.length); k += 2) bins.push((j.trace[k] + j.trace[k + 1]) / 2);
    const plan = measuring
      ? null
      : planStart({ rIngest: j.local || warmedBytes >= j.sizeBytes ? undefined : net.ingest, rClient: rClientMbps ?? net.client, capMbps: this.caps().networkCapMbps, sentMbps: j.sent, bins, binSec: 2, avgMbps: j.avg, durationSec: j.durationSec, serverCacheBytes: 160e9 });
    const ready = !!plan && (plan.mode === 'now' || (plan.bottleneck === 'ingest' && warmedBytes >= plan.headBytes));
    const etaSec = plan ? (plan.bottleneck === 'ingest' ? Math.max(0, Math.ceil(((plan.headBytes - warmedBytes) * 8) / (net.ingest * 1e6))) : plan.waitSec) : null;
    return { state: j.local ? 'local' : warmedBytes >= j.sizeBytes ? 'done' : 'warming', warmedBytes, ingestMbps: j.local || measuring ? null : net.ingest, plan, etaSec, ready };
  }

  private prewarmer = new Prewarmer(
    (titleId, o) => {
      const t = this.catalog.get(titleId);
      if (!t) return;
      if (t.kind === 'show' && o.season !== undefined) {
        const season = t.seasons?.find((x) => x.number === o.season);
        if (season && season.availability.state !== 'ready' && !this.jobs.has(t.id)) this.startJob(t, 0);
        return;
      }
      if (t.availability.state === 'ondemand' && !this.jobs.has(t.id)) this.startJob(t, 0);
    },
    { enabled: () => true },
  );

  prewarm(title: TitleSummary, reason: PrewarmReason, opts: { episodeId?: string; season?: number } = {}): PrewarmResult {
    // round 9: as LiveSource — next episode follows prepareNext, everything else the background-download opt-in
    const st = this.getSettings();
    if (reason === 'next-episode' ? st.prepareNext === false : !st.prewarm) {
      (globalThis as { __evsiuPrewarm?: unknown[] }).__evsiuPrewarm?.push({ titleId: title.id, reason, result: 'disabled' });
      return 'disabled';
    }
    const t = this.catalog.get(title.id);
    const needed = t && (t.availability.state === 'ondemand' || (t.kind === 'show' && opts.season !== undefined && t.seasons?.find((x) => x.number === opts.season)?.availability.state !== 'ready'));
    if (!needed) return 'duplicate';
    const r = this.prewarmer.request(title.id, reason, opts);
    (globalThis as { __evsiuPrewarm?: unknown[] }).__evsiuPrewarm?.push({ titleId: title.id, reason, result: r });
    return r;
  }

  async typeaheadEntries(): Promise<IndexEntry[]> {
    const titles = [...this.catalog.values()].filter(this.allowed);
    return [
      ...syntheticLibrary(mockLibrarySize()),
      ...titles.map((t) => ({ id: t.id, label: t.title, kind: t.kind, sub: `${t.kind === 'movie' ? 'Movie' : 'Series'}${t.year ? ` · ${t.year}` : ''}`, weight: t.popularity, ready: t.availability.state === 'ready' })),
      ...this.people.map((p) => ({ id: p.id, label: p.name, kind: 'person' as const, sub: personKicker(p), weight: 300 })),
    ];
  }

  async markWatched(title: TitleSummary, watched: boolean, episodeId?: string): Promise<void> {
    await this.lat(40, 100);
    const key = episodeId ?? title.id;
    // a whole show: every episode, as Jellyfin does it
    const keys = [key, ...(episodeId ? [] : (this.catalog.get(title.id)?.seasons ?? []).flatMap((s) => s.episodes.map((e) => e.id)))];
    this.st.played = this.st.played.filter((x) => !keys.includes(x));
    if (watched) {
      this.st.played.push(...keys);
      for (const [k, r] of Object.entries(this.st.resume)) if (k === key || (!episodeId && r.titleId === title.id)) delete this.st.resume[k];
    }
    this.persist();
  }

  async getCollection(id: string) {
    await this.lat();
    const name = id.replace(/^col-/, '');
    const items = [...this.catalog.values()].filter((t) => t.collection === name && this.allowed(t)).sort((a, b) => a.year - b.year).map((t) => this.withUser(t));
    if (!items.length) throw new Error('Collection not found');
    return { id, name, overview: `Every ${name} film, in release order.`, backdrop: items[0].backdrop, items };
  }

  private devices: RemoteDevice[] = [
    { id: 'dev-s95', name: 'Living Room S95', client: 'evsiu Media (Tizen)', supportsRemoteControl: true, nowPlaying: undefined },
    { id: 'dev-shield', name: 'SHIELD Android TV', client: 'Jellyfin Android TV', lossless: true, supportsRemoteControl: true },
    { id: 'dev-iphone', name: 'Edison’s iPhone', client: 'evsiu Media (Safari)', supportsRemoteControl: true },
  ];
  readonly remoteLog: { deviceId: string; action: string }[] = [];

  async remoteDevices(): Promise<RemoteDevice[]> {
    await this.lat(60, 140);
    const self = this.caps().cls === 'tizen' ? 'dev-s95' : 'dev-iphone';
    return this.devices.map((d) => ({ ...d, isSelf: d.id === self }));
  }

  async remoteCommand(deviceId: string, command: RemoteCommand, seekSec?: number): Promise<void> {
    await this.lat(40, 90);
    this.remoteLog.push({ deviceId, action: seekSec !== undefined ? `${command}:${seekSec}` : command });
    const d = this.devices.find((x) => x.id === deviceId);
    if (d && command === 'Stop') d.nowPlaying = undefined;
    (globalThis as { __evsiuRemote?: unknown }).__evsiuRemote = this.remoteLog;
  }

  async handoff(deviceId: string, titleId: string, opts: { episodeId?: string; startSec?: number } = {}): Promise<void> {
    await this.lat(80, 160);
    const d = this.devices.find((x) => x.id === deviceId);
    const t = this.catalog.get(titleId);
    if (d && t) d.nowPlaying = t.title;
    this.remoteLog.push({ deviceId, action: `handoff:${titleId}@${Math.round(opts.startSec ?? 0)}` });
    (globalThis as { __evsiuRemote?: unknown }).__evsiuRemote = this.remoteLog;
  }

  private together: MockTogether | null = null;
  watchTogether(): WatchTogether {
    return (this.together ??= new MockTogether(() => this.profile?.name ?? 'Guest'));
  }

  /** Continue Watching: pre-warm the next episode of every show in progress (e.g. a new season that isn't on the NAS yet). */
  private prewarmContinue(entries: ContinueEntry[]) {
    for (const e of entries) {
      if (!e.episode) continue;
      const show = this.catalog.get(e.title.id);
      const next = show && this.nextEpisode(show, e.episode);
      if (next && next.availability.state !== 'ready') this.prewarm(show!, 'continue-watching', { episodeId: next.id, season: next.season });
    }
  }

  // ---------- local-only conveniences ----------
  recentSearches(): string[] {
    return this.st?.recent ?? [];
  }
  addRecentSearch(q: string): void {
    const v = q.trim();
    if (!v || !this.st) return;
    this.st.recent = [v, ...this.st.recent.filter((x) => x.toLowerCase() !== v.toLowerCase())].slice(0, 8);
    this.persist();
  }
  clearRecentSearches(): void {
    if (!this.st) return;
    this.st.recent = [];
    this.persist();
  }
  getSettings(): Settings {
    const s = this.st?.settings ?? load<Settings>('settings.anon', DEFAULT_SETTINGS);
    // round 9: as LiveSource — pre-round-9 saved settings had background downloads on by default
    const out = s.prepareNext === undefined ? { ...DEFAULT_SETTINGS, ...s, prewarm: false, prepareNext: true } : { ...DEFAULT_SETTINGS, ...s };
    // the hold speed was device-local before it became a profile setting: a profile without one adopts this device's
    out.holdMs = normalizeHoldMs(s.holdMs ?? load<number>('holdMs', HOLD_DEFAULT_MS));
    // `?mockFollow=1`: a day with followed teams (until the profile follows one itself)
    return mockFollow() && !out.favoriteTeams?.length ? { ...out, favoriteTeams: mockFollowedTeams() } : out;
  }
  saveSettings(s: Settings): void {
    if (this.st) {
      this.st.settings = s;
      this.persist();
    } else save('settings.anon', s);
  }
  notifications(): AppNotification[] {
    return this.st?.notifications ?? [];
  }
  markNotificationsRead(): void {
    if (!this.st) return;
    this.st.notifications = this.st.notifications.map((n) => ({ ...n, read: true }));
    this.persist();
  }

  // ---------- round 5: profiles, invites, progress ledger, security ----------
  /** scoped admin elevation (as LiveSource): the admin acts on the manage screens, the viewer stays signed in */
  private elevated: Profile | null = null;
  private get adminActor(): Profile | null {
    return this.elevated ?? this.profile;
  }
  async elevateAdmin(profileId: string, secret?: string): Promise<Profile> {
    await this.lat(150, 300);
    const stored = this.admin.find(profileId);
    if (!stored) throw new Error('Unknown profile');
    if (!this.admin.checkPin(stored, secret)) {
      this.admin.log(null, 'login', profileId, false, { reason: 'wrong PIN', scope: 'admin' });
      throw new Error('Wrong PIN');
    }
    const p = this.admin.list().find((x) => x.id === profileId)!;
    if (!p.isAdmin) throw new Error('Only the admin profile can manage profiles');
    this.admin.log(p, 'login', undefined, true, { scope: 'admin' });
    this.elevated = this.profile?.id === p.id ? null : p;
    return p;
  }
  endAdmin(): void {
    this.elevated = null;
  }
  elevatedAdmin(): Profile | null {
    return this.elevated;
  }
  async adminProfiles(): Promise<AdminProfile[]> {
    await this.lat();
    this.admin.requireAdmin(this.adminActor);
    return this.admin.adminList();
  }
  async createProfile(p: NewProfileInput): Promise<AdminProfile> {
    await this.lat(200, 400);
    return this.admin.create(this.admin.requireAdmin(this.adminActor), p);
  }
  async updateProfile(id: string, patch: ProfilePatch): Promise<AdminProfile> {
    await this.lat(120, 250);
    const r = this.admin.update(this.admin.requireAdmin(this.adminActor), id, patch);
    if (this.profile?.id === id) this.profile = { ...this.profile, ...this.admin.list().find((x) => x.id === id)! };
    return r;
  }
  async updateMyProfile(patch: Pick<ProfilePatch, 'name' | 'avatar'>): Promise<Profile> {
    await this.lat(120, 250);
    const me = this.profile;
    if (!me) throw new Error('Not signed in');
    this.admin.update(me, me.id, { name: patch.name, avatar: patch.avatar });
    this.profile = { ...me, ...this.admin.list().find((x) => x.id === me.id)! };
    return this.profile;
  }
  async refreshProfile(): Promise<Profile | null> {
    return null;
  }
  async deleteProfile(id: string): Promise<LedgerExportFile> {
    await this.lat(200, 400);
    const me = this.admin.requireAdmin(this.adminActor);
    const st = load<ProfileState | null>(`state.${id}`, null);
    const victim = this.admin.find(id);
    const exp = exportRows(id, st ? this.ledgerRows(id, st) : [], victim?.name);
    this.admin.remove(me, id);
    save(`state.${id}`, null);
    return exp;
  }
  async setProfileImage(id: string, pngDataUrl: string | null): Promise<Profile> {
    await this.lat(150, 300);
    const me = this.adminActor;
    if (!me) throw new Error('Not signed in');
    if (me.id !== id) this.admin.requireAdmin(me);
    const p = this.admin.setImage(me, id, pngDataUrl);
    if (this.profile?.id === id) this.profile = { ...this.profile, image: p.image };
    return p;
  }
  private baseUrl(): string {
    try {
      const href = globalThis.location?.href ?? '';
      if (href.includes('#') || DEMO || location.protocol === 'file:') return `${href.split('#')[0]}#/`;
      return `${location.origin}${import.meta.env.BASE_URL}`;
    } catch {
      return '/';
    }
  }
  async createInvite(o: { label?: string; hours: number; maxUses: number; kidsMax?: string | null; limits?: ProfileLimits }): Promise<CreatedInvite> {
    await this.lat();
    return this.admin.createInvite(this.admin.requireAdmin(this.adminActor), o, this.baseUrl());
  }
  async listInvites(): Promise<Invite[]> {
    await this.lat();
    this.admin.requireAdmin(this.adminActor);
    return this.admin.listInvites();
  }
  async revokeInvite(id: string): Promise<void> {
    await this.lat();
    this.admin.revokeInvite(this.admin.requireAdmin(this.adminActor), id);
  }
  async inviteInfo(code: string): Promise<InvitePublic> {
    await this.lat();
    return this.admin.inviteInfo(code);
  }
  async redeemInvite(code: string, input: RedeemInput): Promise<Profile> {
    await this.lat(300, 600);
    const p = this.admin.redeem(code, input);
    return this.admin.list().find((x) => x.id === p.id)!;
  }

  /** the mock's resume / played state as progress-ledger rows (stable TMDB keys, like the BFF) */
  private ledgerRows(profile: string, st: ProfileState): LedgerRow[] {
    const rows = new Map<string, LedgerRow>();
    const keyFor = (titleId: string, episodeId?: string) => {
      const t = this.catalog.get(titleId);
      if (!t?.tmdbId) return null;
      if (!episodeId) return { key: movieKey(t.tmdbId), kind: 'movie' as const, t };
      const ep = this.findEpisode(episodeId)?.ep;
      const k = ep ? episodeKey({ tmdb: t.tmdbId }, ep.season, ep.number) : null;
      return k && ep ? { key: k, kind: 'episode' as const, t, ep } : null;
    };
    for (const r of Object.values(st.resume)) {
      const k = keyFor(r.titleId, r.episodeId);
      if (!k) continue;
      rows.set(k.key, { profile, key: k.key, kind: k.kind, tmdb: k.t.tmdbId, season: k.ep?.season, episode: k.ep?.number, title: k.t.title, episodeTitle: k.ep?.title, positionSec: r.positionSec, durationSec: r.durationSec, played: false, updatedAt: Date.parse(r.lastPlayed) || Date.now(), source: 'report', hidden: st.hiddenContinue.includes(r.titleId) });
    }
    for (const id of st.played) {
      const ep = this.findEpisode(id);
      const k = ep ? keyFor(ep.show.id, id) : keyFor(id);
      if (!k) continue;
      const prev = rows.get(k.key);
      const at = Date.now() - 86_400_000;
      rows.set(k.key, { ...(prev ?? { profile, key: k.key, kind: k.kind, tmdb: k.t.tmdbId, season: k.ep?.season, episode: k.ep?.number, title: k.t.title, episodeTitle: k.ep?.title, positionSec: 0, updatedAt: at, source: 'report', hidden: false }), played: true, playedAt: at });
    }
    return [...rows.values()];
  }

  async exportProgress(): Promise<LedgerExportFile> {
    await this.lat();
    if (!this.profile) throw new Error('Not signed in');
    this.admin.log(this.profile, 'ledger.export', this.profile.id);
    return exportRows(this.profile.id, this.ledgerRows(this.profile.id, this.st), this.profile.name);
  }

  async importProgress(data: unknown): Promise<{ applied: number }> {
    await this.lat();
    if (!this.profile) throw new Error('Not signed in');
    const evs = importEvents(data);
    let applied = 0;
    for (const ev of evs) {
      const pk = parseKey(ev.key);
      if (!pk || pk.db !== 'tmdb') continue;
      const t = [...this.catalog.values()].find((x) => x.tmdbId === pk.id);
      if (!t) continue;
      const ep = pk.kind === 'episode' ? t.seasons?.flatMap((q) => q.episodes).find((e) => e.season === pk.season && e.number === pk.episode) : undefined;
      if (pk.kind === 'episode' && !ep) continue;
      const k = ep?.id ?? t.id;
      if (ev.played) {
        if (!this.st.played.includes(k)) this.st.played.push(k);
        delete this.st.resume[k];
      } else if (ev.positionSec && ev.durationSec) {
        const cur = this.st.resume[k];
        if (!cur || Date.parse(cur.lastPlayed) < ev.at) this.st.resume[k] = { titleId: t.id, episodeId: ep?.id, positionSec: ev.positionSec, durationSec: ev.durationSec, lastPlayed: new Date(ev.at).toISOString() };
      }
      applied++;
    }
    this.persist();
    this.admin.log(this.profile, 'ledger.import', this.profile.id, true, { applied });
    return { applied };
  }

  async protectedTitles(): Promise<ProtectedTitleView[]> {
    await this.lat();
    this.admin.requireAdmin(this.adminActor);
    const profiles = this.admin.list();
    const rows: LedgerRow[] = [];
    for (const p of profiles) {
      const st = p.id === this.profile?.id ? this.st : load<ProfileState | null>(`state.${p.id}`, null);
      if (st) rows.push(...this.ledgerRows(p.id, st));
    }
    const counts: Record<string, Record<number, number>> = {};
    for (const t of this.catalog.values()) if (t.kind === 'show' && t.tmdbId && t.seasons) counts[`ep:tmdb:${t.tmdbId}`] = Object.fromEntries(t.seasons.map((q) => [q.number, q.episodes.length]));
    const names = new Map(profiles.map((p) => [p.id, p.name]));
    return protectedTitles(rows, { now: Date.now(), episodeCounts: counts }).map((x) => {
      const t = [...this.catalog.values()].find((c) => c.tmdbId === x.id);
      return { titleId: t?.id, title: t?.title ?? x.title ?? x.titleKey, kind: x.kind, reason: x.reason, keepEpisodes: x.keepEpisodes, protectedUntil: x.protectedUntil, viewers: x.viewers.map((v) => ({ ...v, name: names.get(v.profile) ?? 'Removed profile' })) };
    });
  }

  // ---------- ephemeral library (demo): the same policy as the BFF's janitor, over the mock library ----------
  /** the mock library as Radarr / Sonarr would report it: files, sizes and import dates (stable per title) */
  private janitorInputs(): { movies: JanitorMovieInput[]; series: JanitorSeriesInput[]; byTmdb: Map<string, TitleDetail> } {
    const movies: JanitorMovieInput[] = [];
    const series: JanitorSeriesInput[] = [];
    const byTmdb = new Map<string, TitleDetail>();
    const h = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
    const now = Date.now();
    let n = 0;
    for (const t of this.catalog.values()) {
      if (!t.tmdbId || !isOnNas(t) || n >= 40) continue;
      n++;
      const imported = Date.parse(t.addedOn ?? '') || now - ((h(t.id) % 12) + 1) * 86_400_000;
      const name = t.title.replace(/[/\\:]/g, ' ');
      if (t.kind === 'movie') {
        byTmdb.set(`movie:${t.tmdbId}`, t);
        movies.push({ app: 'radarr', arrId: n, tmdbId: t.tmdbId, title: t.title, path: `/media/movies/${name} (${t.year})`, filePath: `/media/movies/${name} (${t.year})/${name}.mkv`, sizeBytes: Math.round((t.runtimeMin || 110) * 60 * 1.2e6), importedAt: Math.min(imported, now - 3600_000), downloading: false });
      } else {
        byTmdb.set(`tv:${t.tmdbId}`, t);
        const eps = (t.seasons ?? []).flatMap((q) => q.episodes).filter((e) => e.availability.state === 'ready');
        const counts: Record<number, number> = {};
        for (const q of t.seasons ?? []) counts[q.number] = q.episodes.length;
        series.push({
          app: 'sonarr', arrId: n, tmdbId: t.tmdbId, title: t.title, path: `/media/tv/${name}`, downloading: false, wanted: false, episodeCounts: counts, addedAt: imported - 86_400_000,
          files: eps.map((e, i) => ({ fileId: n * 1000 + i, season: e.season, episodes: [e.number], episodeIds: [n * 1000 + i], path: `/media/tv/${name}/Season ${e.season}/${name} S${e.season}E${e.number}.mkv`, sizeBytes: Math.round((e.runtimeMin || 45) * 60 * 0.9e6), importedAt: Math.min(imported, now - 3600_000) })),
        });
      }
    }
    return { movies, series, byTmdb };
  }

  private janitorPlanNow(): { plan: JanitorPlan; byTmdb: Map<string, TitleDetail> } {
    const rows: LedgerRow[] = [];
    for (const p of this.admin.list()) {
      const st = p.id === this.profile?.id ? this.st : load<ProfileState | null>(`state.${p.id}`, null);
      if (st) rows.push(...this.ledgerRows(p.id, st));
    }
    const { movies, series, byTmdb } = this.janitorInputs();
    return { plan: janitorPlan(rows, movies, series, { now: Date.now(), roots: ['/media/movies', '/media/tv'] }), byTmdb };
  }

  private janitorLast: JanitorRunView | null = null;

  async janitor(): Promise<JanitorStatus> {
    await this.lat();
    this.admin.requireAdmin(this.adminActor);
    const { plan, byTmdb } = this.janitorPlanNow();
    const idOf = (kind: string, tmdbId?: number) => (tmdbId ? byTmdb.get(`${kind === 'movie' ? 'movie' : 'tv'}:${tmdbId}`)?.id : undefined);
    const iso = (t: number) => new Date(t).toISOString();
    return {
      mode: 'on', enabled: true, nextRunAt: iso(Date.now() + 30 * 60_000), lastRun: this.janitorLast,
      plan: plan.due.map((i) => ({ titleId: idOf(i.kind, i.tmdbId), kind: i.kind, title: i.title, sizeBytes: i.sizeBytes, action: i.action, reason: i.reason, why: i.why, at: iso(i.at) })),
      onNas: plan.onNas.map((x) => ({ titleId: idOf(x.kind, x.tmdbId), kind: x.kind, title: x.title, sizeBytes: x.sizeBytes, leavesAt: x.leavesAt === null ? null : iso(x.leavesAt), why: x.why, reason: x.reason })),
      totalBytes: plan.onNas.reduce((n, x) => n + x.sizeBytes, 0),
      rules: { finishedGraceH: 24, unstartedDays: 7, idleDays: 3, everyMin: 30, roots: ['/media/movies', '/media/tv'] },
      skipped: plan.skipped.length,
    };
  }

  /** "Clean up now" in the demo: due titles become "On demand" (a due episode goes back to "Get") */
  async runJanitor(): Promise<JanitorRunView> {
    await this.lat();
    const me = this.admin.requireAdmin(this.adminActor);
    const { plan, byTmdb } = this.janitorPlanNow();
    const out: JanitorRunView = { at: new Date().toISOString(), trigger: 'manual', mode: 'on', done: 0, freedBytes: 0, errors: [], actions: [] };
    const going = new Set(plan.due.filter((i) => i.action === 'delete-series').map((i) => i.tmdbId));
    for (const i of plan.due) {
      if (i.action === 'delete-episode' && going.has(i.tmdbId)) continue;
      const t = byTmdb.get(`${i.action === 'delete-movie' ? 'movie' : 'tv'}:${i.tmdbId}`);
      if (!t) continue;
      if (i.action === 'delete-episode') {
        const seasons = t.seasons?.map((q) => (q.number !== i.season ? q : { ...q, availability: { state: 'partial' as const }, episodes: q.episodes.map((e) => (i.episodes?.includes(e.number) ? { ...e, availability: { state: 'ondemand' as const } } : e)) }));
        this.catalog.set(t.id, { ...t, availability: { state: 'partial' }, seasons });
      } else {
        this.catalog.set(t.id, { ...t, availability: { state: 'ondemand' }, seasons: t.seasons?.map((q) => ({ ...q, availability: { state: 'ondemand' as const }, episodes: q.episodes.map((e) => ({ ...e, availability: { state: 'ondemand' as const } })) })) });
      }
      this.admin.log(me, `janitor.${i.action}`, t.id, true, { reason: i.reason, why: i.why, sizeBytes: i.sizeBytes });
      out.actions.push({ title: i.title, action: i.action, reason: i.why, ok: true, dry: false });
      out.done++;
      out.freedBytes += i.sizeBytes;
    }
    this.admin.log(me, 'janitor.run', undefined, true, { done: out.done, freedBytes: out.freedBytes });
    this.janitorLast = out;
    return out;
  }

  /** the mock library's two-step "Clear all downloaded media": a preview with counts and a token, then the confirmed clear (demo and tests) */
  private clearToken: string | null = null;
  async clearAllMedia(o: { dryRun?: boolean; confirm?: string; includeWatching?: boolean }): Promise<ClearMediaView> {
    await this.lat();
    const me = this.admin.requireAdmin(this.adminActor);
    const { plan, byTmdb } = this.janitorPlanNow();
    const items = plan.onNas.map((x) => ({ title: x.title, kind: x.kind === 'movie' ? ('movie' as const) : ('series' as const), sizeBytes: x.sizeBytes, files: 1, tmdbId: x.tmdbId }));
    const view = (extra: Partial<ClearMediaView> = {}): ClearMediaView => ({
      dryRun: true, movies: items.filter((i) => i.kind === 'movie').length, series: items.filter((i) => i.kind === 'series').length, episodeFiles: items.filter((i) => i.kind === 'series').length,
      totalBytes: items.reduce((n, i) => n + i.sizeBytes, 0), items: items.map(({ tmdbId: _t, ...i }) => i), skipped: [],
      gates: { janitor: 'on', fullClearDelete: true, canDelete: true, missing: [] },
      kept: ['Watched marks, resume points and Continue Watching (the progress ledger)', 'Recently played', 'Pictures and the art cache', 'Anything outside the media folders (personal files)'], ...extra,
    });
    if (o.dryRun || !o.confirm) {
      this.clearToken = `mock-${Date.now()}`;
      this.admin.log(me, 'janitor.fullclear.preview', undefined, true, { movies: view().movies, series: view().series });
      return view({ confirm: this.clearToken });
    }
    if (o.confirm !== this.clearToken) throw new Error('The confirmation expired. Preview the clear again.');
    this.clearToken = null;
    for (const i of items) {
      const t = i.tmdbId ? byTmdb.get(`${i.kind === 'movie' ? 'movie' : 'tv'}:${i.tmdbId}`) : undefined;
      if (!t) continue;
      this.catalog.set(t.id, { ...t, availability: { state: 'ondemand' }, seasons: t.seasons?.map((q) => ({ ...q, availability: { state: 'ondemand' as const }, episodes: q.episodes.map((e) => ({ ...e, availability: { state: 'ondemand' as const } })) })) });
    }
    this.admin.log(me, 'janitor.fullclear', undefined, true, { done: items.length });
    return view({ dryRun: false, done: items.length, freedBytes: items.reduce((n, i) => n + i.sizeBytes, 0), errors: [] });
  }

  /** "Clear Recently played": the demo hides every title now in the row (watched / resume state stays) */
  async clearRecentlyPlayed(): Promise<{ prevClearedAt?: number }> {
    await this.lat();
    this.st.recentHidden = [...new Set([...(this.st.recentHidden ?? []), ...(this.recentPlayedRow()?.items ?? []).map((i) => i.title.id)])];
    this.persist();
    return { prevClearedAt: 0 };
  }

  // ---------- zk-manage: Manage storage (demo): the mock library as the arrs would report it ----------
  private manageToken: string | null = null;
  async manageList(): Promise<ManageView> {
    await this.lat();
    this.admin.requireAdmin(this.adminActor);
    const { movies, series } = this.janitorInputs();
    const { plan } = this.janitorPlanNow();
    const leaves = new Map(plan.onNas.map((x) => [x.key, x.leavesAt]));
    const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
    const watchedAt = (tmdb: number | undefined): string | null => {
      const t = [...this.catalog.values()].find((x) => x.tmdbId === tmdb);
      const r = t ? Object.values(this.st.resume).filter((x) => x.titleId === t.id).map((x) => Date.parse(x.lastPlayed)) : [];
      return r.length ? iso(Math.max(...r)) : null;
    };
    const items = [
      ...movies.map((m) => ({ id: `${m.app}:movie:${m.arrId}`, titleId: `tmdb-movie-${m.tmdbId}`, kind: 'movie' as const, title: m.title, app: m.app, sizeBytes: m.sizeBytes, files: 1, addedAt: iso(m.importedAt), lastWatchedAt: watchedAt(m.tmdbId), watching: watchedAt(m.tmdbId) ? 1 : 0, leavesAt: iso(leaves.get(`movie:tmdb:${m.tmdbId}`)) })),
      ...series.filter((x) => x.files.length).map((x) => ({ id: `${x.app}:series:${x.arrId}`, titleId: `tmdb-tv-${x.tmdbId}`, kind: 'series' as const, title: x.title, app: x.app, sizeBytes: x.files.reduce((n, f) => n + f.sizeBytes, 0), files: x.files.length, addedAt: iso(x.addedAt), lastWatchedAt: watchedAt(x.tmdbId), watching: watchedAt(x.tmdbId) ? 1 : 0, leavesAt: iso(leaves.get(`ep:tmdb:${x.tmdbId}`)) })),
    ].map((i) => (i.watching ? { ...i, protectedWhy: 'someone is watching it' } : i)).sort((a, b) => b.sizeBytes - a.sizeBytes);
    return {
      enabled: true, mode: 'on', items, totalBytes: items.reduce((n, i) => n + i.sizeBytes, 0), outsideRoots: 2,
      recycle: { known: true, recoverable: false, where: [] },
      caches: [{ label: 'images', bytes: 412e6, note: 'cache: pictures and lookups; rebuilt when needed, not deleted here' }, { label: 'prepared', bytes: 1.8e9, note: 'cache: pictures and lookups; rebuilt when needed, not deleted here' }],
      gates: { janitor: 'on', fullClearDelete: false, canDelete: false, missing: ['FULL_CLEAR_DELETE=on'] },
      deleteMax: 25,
      retentionNote: 'No Recycle Bin is set in Radarr / Sonarr: a delete is permanent (the title can be requested again).',
    };
  }
  async manageDelete(o: { ids: string[]; dryRun?: boolean; confirm?: string; includeWatching?: boolean }): Promise<ManageDeleteView> {
    await this.lat();
    const me = this.admin.requireAdmin(this.adminActor);
    const list = await this.manageList();
    const picked = list.items.filter((i) => o.ids.includes(i.id));
    const go = picked.filter((i) => !i.protectedWhy || o.includeWatching);
    const skipped = picked.filter((i) => i.protectedWhy && !o.includeWatching).map((i) => ({ title: i.title, why: i.protectedWhy! }));
    const view = (extra: Partial<ManageDeleteView> = {}): ManageDeleteView => ({
      dryRun: true, items: go.map((i) => ({ id: i.id, title: i.title, kind: i.kind, sizeBytes: i.sizeBytes, files: i.files })), skipped, totalBytes: go.reduce((n, i) => n + i.sizeBytes, 0), recycle: list.recycle, ...extra,
    });
    if (o.dryRun || !o.confirm) {
      this.manageToken = `mock-manage-${Date.now()}`;
      this.admin.log(me, 'janitor.manage.preview', undefined, true, { titles: go.length });
      return view({ confirm: this.manageToken });
    }
    if (o.confirm !== this.manageToken) throw new Error('The confirmation expired. Look at the list again.');
    this.manageToken = null;
    const { byTmdb } = this.janitorPlanNow();
    for (const i of go) {
      const t = i.titleId ? byTmdb.get(`${i.kind === 'movie' ? 'movie' : 'tv'}:${i.titleId.split('-').pop()}`) : undefined;
      if (!t) continue;
      this.catalog.set(t.id, { ...t, availability: { state: 'ondemand' }, seasons: t.seasons?.map((q) => ({ ...q, availability: { state: 'ondemand' as const }, episodes: q.episodes.map((e) => ({ ...e, availability: { state: 'ondemand' as const } })) })) });
      this.admin.log(me, `janitor.manage.delete-${i.kind === 'movie' ? 'movie' : 'series'}`, t.id, true, { sizeBytes: i.sizeBytes });
    }
    this.admin.log(me, 'janitor.manage.delete', undefined, true, { titles: go.length, done: go.length });
    return view({ dryRun: false, done: go.length, freedBytes: go.reduce((n, i) => n + i.sizeBytes, 0), errors: [] });
  }

  async removeFromNas(titleId: string): Promise<{ title: string; removed: number; freedBytes: number; errors: string[] }> {
    await this.lat();
    const me = this.admin.requireAdmin(this.adminActor);
    const { plan, byTmdb } = this.janitorPlanNow();
    const m = titleId.match(/^tmdb-(movie|tv)-(\d+)$/);
    const t = (m ? byTmdb.get(`${m[1]}:${m[2]}`) : undefined) ?? this.catalog.get(titleId);
    if (!t || (t.availability.state !== 'ready' && t.availability.state !== 'partial')) throw new Error('That title isn’t in your library');
    const size = plan.onNas.filter((x) => x.tmdbId === t.tmdbId).reduce((n, x) => n + x.sizeBytes, 0);
    this.catalog.set(t.id, { ...t, availability: { state: 'ondemand' }, seasons: t.seasons?.map((q) => ({ ...q, availability: { state: 'ondemand' as const }, episodes: q.episodes.map((e) => ({ ...e, availability: { state: 'ondemand' as const } })) })) });
    this.admin.log(me, 'janitor.manual.remove', t.id, true, { sizeBytes: size });
    return { title: t.title, removed: 1, freedBytes: size, errors: [] };
  }

  /** the title page's "Leaves the NAS …" line */
  private nasLeavesFor(t: TitleDetail): TitleDetail['nasLeaves'] {
    if (!t.tmdbId || !isOnNas(t)) return undefined;
    const { plan } = this.janitorPlanNow();
    const key = t.kind === 'movie' ? `movie:tmdb:${t.tmdbId}` : `ep:tmdb:${t.tmdbId}`;
    const e = plan.onNas.find((x) => x.key === key);
    if (!e || e.leavesAt === null) return undefined;
    return { at: new Date(Math.max(e.leavesAt, Date.now())).toISOString(), why: e.why, ...(e.first ? { episode: e.first } : {}) };
  }

  async auditLog(): Promise<AuditEntry[]> {
    await this.lat();
    this.admin.requireAdmin(this.adminActor);
    return this.admin.auditLog();
  }

  async twoFactorStatus(): Promise<TwoFactorStatus> {
    return this.admin.twoFactor(this.adminActor);
  }
  async startTwoFactor(): Promise<TwoFactorSetup> {
    await this.lat();
    if (!this.adminActor?.isAdmin) throw new CodedError('Two-factor authentication is for the admin profile', undefined, 403);
    const secret = 'EVSIUDEMOEVSIUDEMOEVSIUDEMO2345';
    return { secret, uri: `otpauth://totp/evsiu%20Media:${encodeURIComponent(this.adminActor.name)}?secret=${secret}&issuer=evsiu%20Media&algorithm=SHA1&digits=6&period=30` };
  }
  async confirmTwoFactor(code: string): Promise<TwoFactorStatus> {
    await this.lat();
    if (!this.adminActor) throw new Error('Not signed in');
    return this.admin.enrolTotp(this.adminActor, code);
  }
  async verifyTwoFactor(code: string): Promise<TwoFactorStatus> {
    await this.lat();
    if (!this.adminActor) throw new Error('Not signed in');
    return this.admin.verifyTotp(this.adminActor, code);
  }
  async disableTwoFactor(code: string): Promise<TwoFactorStatus> {
    await this.lat();
    if (!this.adminActor) throw new Error('Not signed in');
    return this.admin.disableTotp(this.adminActor, code);
  }
  /** the demo has no head store; e2e tests read the hints */
  hintPlay(titleId: string, episodeId?: string): void {
    ((globalThis as { __evsiuHints?: unknown[] }).__evsiuHints ??= []).push({ titleId, episodeId });
    // the BFF would now copy the head + tail into its RAM store and cache PlaybackInfo (server/src/playback/headstore.ts)
    this.ramWarm.add(titleId);
  }

  /** the demo fetches nothing; e2e tests read what was resolved ahead */
  resolveAhead(titleId: string, reason: string, episodeId?: string): void {
    ((globalThis as { __evsiuResolves?: unknown[] }).__evsiuResolves ??= []).push({ titleId, reason, episodeId });
  }

  /** titles whose head is "in the NAS's RAM head store": hinted (dwell), or in Up Next / Continue Watching */
  private ramWarm = new Set<string>();
  /**
   * Round 6: the BFF reads rclone's VFS cache metadata, so a head already on the NVMe cache plans at once like a RAM
   * head (server/src/playback/vfscache.ts). Off only when scripts/ttff.mjs injects __evsiuFastLoad = false (the round-5 "before" arm).
   */
  private nvmeMetaKnown(): boolean {
    return (globalThis as { __evsiuFastLoad?: boolean }).__evsiuFastLoad !== false;
  }

  /** ?cache=cold|nvme|ram forces the simulated cache state of every play (TTFF measurements) */
  private cacheState(titleId: string): 'cold' | 'nvme' | 'ram' {
    const g = (globalThis as { __evsiuMockCache?: string }).__evsiuMockCache;
    const q = g ?? (typeof location !== 'undefined' ? new URLSearchParams(location.search).get('cache') : null);
    if (q === 'cold' || q === 'nvme' || q === 'ram') return q;
    if (this.ramWarm.has(titleId) || Object.values(this.st.resume).some((r) => r.titleId === titleId)) return 'ram';
    return 'nvme';
  }
}

/** demo facts for the mock catalog (TMDB titles bring their own): status, studio, keywords and — for a show with a future episode — a countdown */
function mockFacts(t: TitleSummary, seasons: Season[] | undefined): Pick<TitleDetail, 'facts' | 'videos'> {
  const anime = t.id === 'm-wren'; // the demo's one anime-style title (language rules)
  const future = seasons?.flatMap((s) => s.episodes).find((e) => e.airDate && e.airDate >= new Date().toISOString().slice(0, 10));
  return {
    facts: {
      status: t.kind === 'show' ? (future ? 'Returning Series' : 'Ended') : 'Released',
      originalLanguage: anime ? 'Japanese' : 'English',
      countries: [anime ? 'Japan' : 'United States of America'],
      spokenLanguages: [anime ? 'Japanese' : 'English'],
      companies: t.studio ? [{ id: 1, name: t.studio }] : [],
      networks: [],
      keywords: [...(anime ? ['anime'] : []), ...t.genres.map((g) => g.toLowerCase())],
      score: t.score ? Math.round(t.score * 10) / 10 : undefined,
      votes: t.score ? 1800 : undefined,
      nextEpisode: future && future.airDate ? { season: future.season, number: future.number, airDate: future.airDate.slice(0, 10), title: future.title } : undefined,
    },
    videos: t.kind === 'movie' ? [{ key: 'aqz-KE-bpKQ', name: 'Official teaser', type: 'Teaser' }, { key: 'eRsGyueVLvQ', name: 'The harbour at night', type: 'Deleted Scene' }] : undefined,
  };
}
