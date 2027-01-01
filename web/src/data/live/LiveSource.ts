// LiveSource: the same CinemaSource interface backed by the BFF (server/), which talks to Jellyfin + Seerr.
import type { SearchState } from '../../../../shared/search-state';
import { isSlow, Lane } from './slowLane';
import { notePlay } from '../../app/feelFacts';
import type { TestCommand } from '../../../../shared/testmode';
import type { AutoRecRules, AutoRecStatus } from '../../../../shared/sports-autorec';
import type { ReplayRequest, ReplayState } from '../../../../shared/replay';
import { takeEarly } from '../../app/early';
import { watched } from '../../app/reach';
import { clearPersistedPages } from '../pages';
import type { DownloadView } from '../../../../shared/downloads';
import { API, GUEST_HEADER, SESSION_HEADER, VIEWER_LANG_HEADER, type LoginResponse, type PositionInfo, type PrepareCancelResult, type StatusResponse } from '../../../../shared/api';
import {
  DEFAULT_SETTINGS, type AppNotification, type BrandArt, type BrowseFilters, type CinemaSource, type Genre, type HomeData, type LiveChannel,
  type PlaybackSession, type Person, type PersonCollaborator, type PrepareEvent, type Profile, type Rating, type Row, type SearchResults, type SearchPage, type SearchQuery, type ThemeList, type CatalogCoverage, type AppStats, type CantGet, type Settings, type SportsEvent,
  type TitleDetail, type TitleKind, type TitleSpecials, type TitleSummary, type TitleVideo,
} from '../../../../shared/types';
import { load, remove, save } from '../store';

/** this browser's guest device key (set when an invite is redeemed); sent with every call, used only at the guest entrance */
const GUEST_KEY = 'live.guestKey';
const guestKey = (): string | null => load<string | null>(GUEST_KEY, null);
import { HOLD_DEFAULT_MS, normalizeHoldMs } from '../../../../shared/hold';
import { statusSig } from '../../../../shared/prepare-stage';
import { reauth } from '../../app/reauth';
import { Prewarmer, type PrewarmReason, type PrewarmResult } from '../../../../shared/prewarm';
import type { IndexEntry } from '../../../../shared/search/local-index';
import type { MediaCaps } from '../../../../shared/quality/caps';
import type { AdInfo, AudioRequestState, LanguagesFound, OtherCopyState } from '../../../../shared/types';
import type { GameDetail, TeamPage, PlayerPage, F1Season, Scoreboard, SportNewsItem, SportClip, Standings, LeagueLeaders } from '../../../../shared/sports';
import type { ExtraQuery, SportsExtra } from '../../../../shared/sports-data';
import type {
  AdminProfile, TrailerRef, PreviewStatus, YouTubeVideoStatus, AuditEntry, CreatedInvite, Invite, InvitePublic, LedgerExportFile, NewProfileInput, ProfileLimits, ProfilePatch, ProtectedTitleView, JanitorStatus, JanitorRunView, ClearMediaView, ManageView, ManageDeleteView, BreakSpanView, BreakSummaryView, RecordingsData, RedeemInput, RemoteCommand,
  RemoteDevice, SeriesTimer, ServicePage, Timer, TwoFactorSetup, TwoFactorStatus, WarmInfo, WatchTogether,
} from '../../../../shared/types';
import { linkSampler } from '../link';
import { countedAway } from '../../app/boot';
import { PARTIAL } from '../pages';
import { currentCaps, webEngineCaps } from '../../quality/detect';
import { hasNativePlayer, nativeFeatures, shareNativeSession } from '../../native/bridge';
import { CAST_CAPS } from '../../player/castCaps';
import { lostAfterMs, nextLookMs, pollBackoffMs, transientPollError, DEFAULT_BUDGET } from '../../../../shared/prepare-budget';
import { continuePrewarmTargets } from '../../../../shared/prewarm';
import { applyStreamingQuality } from '../../../../shared/quality/caps';
import { dropSubtitlePicks, effectivePrefs, rememberOriginal, requestAudioLang, yourLanguage } from '../../../../shared/title-prefs';
import { LiveTogether } from './together';
import { ackReport, noteReport, pending, queueReport, type QueuedReport } from '../progress-queue';
import { adminScoped } from '../../../../shared/links';
import { creditsStart } from '../../../../shared/up-next-rules';

/** round 8 BFF routes (server/src/routes/status-notify.ts) */
const API8 = {
  notify: '/api/notify',
  notifications: '/api/notifications',
  notificationsRead: '/api/notifications/read',
  pushKey: '/api/push/key',
  pushSubscribe: '/api/push/subscribe',
} as const;

/** back-off for GETs while the BFF restarts (≈ 10 s in all) */
const RESTART_RETRY_MS = [250, 500, 750, 1000, 1500, 2000, 2000, 2000];
/** how many big GET answers call({ memo }) keeps for 304s (guide variants, Home, Movies, Shows, a few service pages) */
const MEMO_MAX = 12;

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public play?: string) {
    super(message);
  }
}

/** a line that could not be measured is not tried again before every play */
const LINE_RETRY_MS = 3 * 60_000;

type CallInit = RequestInit & { query?: Record<string, unknown>; noResume?: boolean; background?: boolean; interactive?: boolean; retried?: boolean; memo?: boolean };
/** how long an answer read ahead of its page is still worth showing */
const KEPT_MS = 20_000;
/** calls that change nothing a page shows */
const KEEPS = /\/(feel|client-log|diag|warm|hint|probe|prewarm)/;

export class LiveSource implements CinemaSource {
  readonly mode = 'live' as const;
  private session: string | null = load<string | null>('live.session', null);
  private profile: Profile | null = load<Profile | null>('live.profile', null);
  private memo = new Map<string, { etag: string; data: unknown }>();

  constructor(private base = '') {
    if (this.session) queueMicrotask(() => this.startNotificationSync());
    // an app updated from a build without the home screen: it learns the session that was already signed in
    if (this.session) queueMicrotask(() => shareNativeSession(this.session));
  }

  get streamOrigin(): string | undefined {
    try {
      const o = new URL(this.base, location.href).origin;
      return o !== location.origin && o !== 'null' ? o : undefined;
    } catch {
      return undefined;
    }
  }

  /** a sign-in in progress after a "session ended" answer: every request waits for it, then carries the new session */
  private resuming: Promise<boolean> | null = null;
  /** called when the person gave up re-signing in (the app goes to the profile picker) */
  onSignedOut: (() => void) | null = null;
  /** round 11: the signed-in profile changed elsewhere (another device picked a new picture): the app re-renders it */
  onProfileChanged: ((p: Profile) => void) | null = null;
  /** settings adopted from the BFF (another browser/device saved newer ones) */
  onSettingsChanged: ((s: Settings) => void) | null = null;
  private settingsPush: ReturnType<typeof setTimeout> | null = null;

  /**
   * Sign the same profile in again after a 401 `session_ended`: silently for a profile without a PIN / password,
   * else through the inline sheet (app/reauth.ts). Background requests only try the silent path.
   */
  private async resume(background: boolean): Promise<boolean> {
    if (this.resuming) {
      const ok = await this.resuming;
      // a quiet attempt (background request) could not ask: a foreground request asks now
      if (ok || background || !this.resumingWasQuiet) return ok;
    }
    return this.startResume(background);
  }
  private resumingWasQuiet = false;
  private startResume(background: boolean): Promise<boolean> {
    this.resumingWasQuiet = background;
    const p = this.profile;
    if (!p) return Promise.resolve(false);
    const run = (async () => {
      // the stale session stays until a new one replaces it: a background request that can't ask leaves it, so the
      // next foreground request finds it ended again and asks then
      let kind = p.pinKind ?? (p.hasPin ? 'password' : 'none');
      try {
        const list = await this.call<Profile[]>(API.profiles, { noResume: true });
        const now = list.find((x) => x.id === p.id);
        if (!now) return false; // the profile was deleted
        kind = now.pinKind ?? (now.hasPin ? 'password' : 'none');
      } catch {
        /* offline: try with what we knew */
      }
      if (kind === 'none') {
        try {
          await this.signIn(p.id);
          return true;
        } catch {
          return false;
        }
      }
      if (background) return false;
      let error: string | undefined;
      for (;;) {
        const secret = await reauth.ask(p, kind === 'pin' ? 'pin' : 'password', error);
        if (secret === null) return false;
        try {
          await this.signIn(p.id, secret);
          return true;
        } catch (e) {
          error = (e as Error).message || 'That didn’t work. Try again.';
        }
      }
    })();
    this.resuming = run.finally(() => (this.resuming = null));
    return this.resuming;
  }

  /** answers asked for ahead of the page that needs them (data/pages.ts aheadOf): each is handed over once, to the first identical read */
  private kept = new Map<string, { at: number; p: Promise<unknown> }>();
  private keeping = false;
  ahead(reads: () => void): void {
    this.keeping = true;
    try {
      reads();
    } finally {
      this.keeping = false;
    }
  }
  private call<T>(path: string, init: CallInit = {}): Promise<T> {
    if (init.method && init.method.toUpperCase() !== 'GET') {
      // something was changed: what was read before it may be out of date
      if (!KEEPS.test(path)) this.kept.clear();
      return this.send<T>(path, init);
    }
    if (init.signal || (!this.keeping && !this.kept.size)) return this.send<T>(path, init);
    const key = `${path}|${JSON.stringify(init.query ?? {})}|${this.session ?? ''}`;
    const had = this.kept.get(key);
    const fresh = had && Date.now() - had.at < KEPT_MS ? (had.p as Promise<T>) : undefined;
    if (this.keeping) {
      if (fresh) return fresh;
      const p = this.send<T>(path, init);
      p.catch(() => undefined);
      this.kept.set(key, { at: Date.now(), p });
      if (this.kept.size > 40) this.kept.delete(this.kept.keys().next().value as string);
      return p;
    }
    this.kept.delete(key);
    return fresh ? fresh.catch(() => this.send<T>(path, init)) : this.send<T>(path, init);
  }

  private async send<T>(path: string, init: CallInit = {}): Promise<T> {
    // a re-sign-in is running: wait for it (this request then carries the new session)
    if (this.resuming && !init.noResume) await this.resuming.catch(() => false);
    let url = this.base + path;
    if (init.query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(init.query)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      const s = qs.toString();
      if (s) url += `?${s}`;
    }
    const headers: Record<string, string> = { accept: 'application/json' };
    if (init.body) headers['content-type'] = 'application/json';
    // a scoped admin elevation (Manage / Add profile from Who's watching) carries its own session for admin calls only
    const admin = this.elevated && adminScoped(path) ? this.elevated : null;
    if (admin) headers[SESSION_HEADER] = admin.session;
    else if (this.session) headers[SESSION_HEADER] = this.session;
    // the guest entrance lists only the invited profiles this device redeemed (server/src/security/guest.ts)
    const gk = guestKey();
    if (gk) headers[GUEST_HEADER] = gk;
    // round 10: a GET while the BFF restarts (an update: the container is down for a few seconds) waits for it to come
    // back instead of showing "Can't reach your cinema": connection refused / 503, retried for up to ~10 s
    const get = !init.method || init.method.toUpperCase() === 'GET';
    if (!get && !admin && this.session) headers[VIEWER_LANG_HEADER] = yourLanguage(this.getSettings());
    // big pages asked for again (the 24 h guide is 2.5 MB of JSON, Home ~0.6 MB): the last answer is kept with its ETag and an unchanged
    // page comes back as a 304 the app answers from memory - no download, no JSON.parse, and the SAME object, so the page cache's
    // sameData() is a reference check instead of two full JSON.stringify passes (speed pass, 8 Dec 2026)
    const memoKey = url + '\n' + (headers[SESSION_HEADER] ?? '');
    const memo = init.memo && get ? this.memo.get(memoKey) : undefined;
    if (memo) headers['if-none-match'] = memo.etag;
    const { memo: _m, query: _q, noResume: _n, background: _b, interactive: _i, retried: _r, ...req } = init;
    let res: Response;
    // the launch's early request for exactly this (public/boot-hints.js): same path, same session, no other headers
    let early = get && !memo && !admin && !gk && !url.includes('?') && !init.headers && !init.signal ? takeEarly(url, headers[SESSION_HEADER] ?? null) : undefined;
    for (let i = 0; ; i++) {
      try {
        const e = early;
        early = undefined;
        const ask = () => watched((signal) => fetch(url, { ...(signal ? { signal } : {}), ...req, ...(memo ? { cache: 'no-store' as RequestCache } : {}), headers: { ...headers, ...(init.headers as Record<string, string>) } }), this.base, get);
        res = e ? await watched(() => e, this.base, get) : get && isSlow(path) && !url.startsWith('https:') && location.protocol !== 'https:' ? await this.slow.run(ask) : await ask();
        if (res.status === 304 && memo) {
          this.memo.delete(memoKey);
          this.memo.set(memoKey, memo);
          return memo.data as T;
        }
        // (the reverse proxy answers 502/504 with its own HTML page while the container restarts. Our own answer about a sports source that is
        // down is not a restart: a team page waited 10 s to say so, 27 Dec 2026)
        // "slow down" (429) says for how long: a page waits that out instead of telling the person it didn't load
        const slow = get && res.status === 429 && i < 3 ? Number(res.headers.get('retry-after')) : 0;
        if (slow > 0 && slow <= 5) {
          await new Promise((r) => setTimeout(r, slow * 1000));
          continue;
        }
        if (!(get && (res.status === 503 || res.status === 502 || res.status === 504) && i < (path.startsWith('/api/sports') && /json/.test(res.headers.get('content-type') ?? '') ? 1 : RESTART_RETRY_MS.length))) break;
      } catch (e) {
        if (!get || i >= RESTART_RETRY_MS.length || (e as Error).name === 'AbortError') throw e;
      }
      await new Promise((r) => setTimeout(r, RESTART_RETRY_MS[i]));
    }
    // the admin session ended (expiry, restart): the manage screen says so; it never re-signs the viewer in for it
    if (res.status === 401 && admin) {
      let code: string | undefined;
      let msg = 'The admin sign-in ended. Open Manage profiles again.';
      try {
        const j = (await res.clone().json()) as { code?: string; error?: string };
        code = j.code;
        if (code && code !== 'session_ended') msg = j.error ?? msg;
      } catch {
        /* not JSON */
      }
      if (!code || code === 'session_ended') this.elevated = null;
      throw new HttpError(401, msg, code);
    }
    if (res.status === 401 && this.session && !init.noResume) {
      let code: string | undefined;
      let msg = 'Session expired';
      try {
        const j = (await res.clone().json()) as { code?: string; error?: string };
        code = j.code;
        msg = j.error ?? msg;
      } catch {
        /* not JSON */
      }
      // a 401 that isn't about the session (2FA step-up) is the page's to handle
      if (code && code !== 'session_ended') throw new HttpError(401, msg, code);
      const quiet = !!init.background || (reauth.playing && !init.interactive);
      if (!init.retried && (await this.resume(quiet))) return this.send<T>(path, { ...init, retried: true });
      if (!quiet) {
        // gave up (Switch profile) or couldn't sign in: back to Who's watching
        this.logout();
        this.onSignedOut?.();
      }
      throw new HttpError(401, 'Session expired', 'session_ended');
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = text || res.statusText;
      let code: string | undefined;
      let play: string | undefined;
      try {
        const j = JSON.parse(text) as { error?: string; code?: string; play?: string };
        msg = j.error ?? msg;
        code = j.code;
        play = j.play;
      } catch {
        /* plain text */
      }
      // never show a proxy's HTML error page (openresty "502 Bad Gateway") as the message
      if (/^\s*</.test(msg)) msg = res.status === 502 || res.status === 503 || res.status === 504 ? 'The server is restarting or busy. Try again in a moment.' : `The server answered ${res.status}.`;
      throw new HttpError(res.status, msg, code, play);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    // packaged clients (absolute base): the BFF's relative /api/ links are made absolute on the text, so the page is parsed once
    // (it used to be parsed, stringified and parsed again)
    const data = JSON.parse(this.base ? text.replace(/"\/api\//g, `"${this.base}/api/`) : text) as T;
    const etag = init.memo && get ? res.headers.get('etag') : null;
    if (etag && data && typeof data === 'object') {
      this.memo.delete(memoKey);
      this.memo.set(memoKey, { etag, data });
      while (this.memo.size > MEMO_MAX) this.memo.delete(this.memo.keys().next().value as string);
    }
    // round 9: the BFF built this page inside its time budget and it isn't complete yet — the page cache refetches it
    // ~2 s later and merges without a flash (data/pages.ts PARTIAL)
    if (res.headers.get('x-evsiu-partial') === '1' && data && typeof data === 'object') Object.defineProperty(data, PARTIAL, { value: true, enumerable: false });
    return data;
  }

  listProfiles(): Promise<Profile[]> {
    return this.call<Profile[]>(API.profiles);
  }

  async login(profileId: string, pin?: string): Promise<Profile> {
    reauth.close();
    return this.signIn(profileId, pin);
  }

  private async signIn(profileId: string, pin?: string): Promise<Profile> {
    const r = await this.call<LoginResponse>(API.login, { method: 'POST', body: JSON.stringify({ profileId, pin }), noResume: true });
    this.session = r.session;
    this.profile = r.profile;
    shareNativeSession(r.session);
    save('live.session', r.session);
    save('live.profile', r.profile);
    this.startNotificationSync();
    void this.syncSettings();
    return r.profile;
  }

  /**
   * Scoped admin elevation: the admin signs in on a second session kept in memory only and used only for admin
   * calls (/api/admin/*, /api/2fa*, profile pictures). The viewer's session, profile and settings stay as they were.
   */
  private elevated: { session: string; profile: Profile } | null = null;
  async elevateAdmin(profileId: string, secret?: string): Promise<Profile> {
    const r = await this.call<LoginResponse>(API.login, { method: 'POST', body: JSON.stringify({ profileId, pin: secret }), noResume: true });
    if (!r.profile.isAdmin) {
      void fetch(this.base + API.logout, { method: 'POST', headers: { [SESSION_HEADER]: r.session } }).catch(() => undefined);
      throw new Error('Only the admin profile can manage profiles');
    }
    // a viewer who IS this admin needs no second session
    if (this.profile?.id === r.profile.id && this.session) {
      void fetch(this.base + API.logout, { method: 'POST', headers: { [SESSION_HEADER]: r.session } }).catch(() => undefined);
      return r.profile;
    }
    this.endAdmin();
    this.elevated = { session: r.session, profile: r.profile };
    return r.profile;
  }
  endAdmin(): void {
    const e = this.elevated;
    this.elevated = null;
    if (e) void fetch(this.base + API.logout, { method: 'POST', keepalive: true, headers: { [SESSION_HEADER]: e.session } }).catch(() => undefined);
  }
  elevatedAdmin(): Profile | null {
    return this.elevated?.profile ?? null;
  }

  currentProfile(): Profile | null {
    return this.profile;
  }

  logout(): void {
    this.endAdmin();
    if (this.session) void fetch(this.base + API.logout, { method: 'POST', headers: { [SESSION_HEADER]: this.session } }).catch(() => {});
    this.session = null;
    this.profile = null;
    shareNativeSession(null);
    remove('live.session');
    remove('live.profile');
    clearPersistedPages(); // batch 9: the last-good page cache (data/pages.ts) is this person's, not the next one's
  }

  /** BFF returns same-origin paths (/api/img, /api/stream); packaged apps need them absolute. */

  async getHome(): Promise<HomeData> {
    const h = await this.call<HomeData>(API.home, { memo: true });
    // Settings → "Download titles in the background from Continue Watching" (explicit opt-in, default off): what is on
    // this profile's own Continue Watching / Up Next rows but not on the NAS is fetched ahead (deduped, rate-limited,
    // the BFF's daily budget). Never anything from browsing.
    // A brand-new episode of a show you are caught up on ("New · S2 · E5" in Up Next) is always loaded ahead, like other
    // streaming apps do: it is one episode, only after you finished the one before it.
    const optIn = this.getSettings().prewarm;
    const newIds = new Set(h.rows.flatMap((r) => r.items).filter((i) => i.caption?.startsWith('New ·') && i.episode).map((i) => i.episode!.id));
    for (const x of continuePrewarmTargets(h.rows)) {
      if (!optIn && !(x.episodeId && newIds.has(x.episodeId))) continue;
      const it = h.rows.flatMap((r) => r.items).find((i) => i.title.id === x.titleId);
      // a new episode goes through the "prepare next episode" switch (on by default), the rest through the opt-in
      if (it) this.prewarm(it.title, x.episodeId && newIds.has(x.episodeId) ? 'next-episode' : 'continue-watching', { episodeId: x.episodeId, season: x.season });
    }
    return h;
  }
  testModeArm(device: string, name: string, minutes: number): Promise<{ until: number | null }> {
    return this.call('/api/testmode/arm', { method: 'POST', body: JSON.stringify({ device, name, minutes }) });
  }
  testModeNext(device: string): Promise<{ cmd?: TestCommand; until: number | null }> {
    return this.call('/api/testmode/next', { query: { device }, background: true });
  }
  getBrandArt(): Promise<BrandArt> {
    return this.call<BrandArt>('/api/brands');
  }
  async getSeasonalFilled(o: { date?: string } = {}): Promise<{ ids: string[]; pending: string[] }> {
    const r = await this.call<{ ids: string[] | null; pending?: string[] }>('/api/seasonal-filled', { query: { date: o.date } });
    if (!Array.isArray(r.ids)) throw new Error('seasonal-filled: no answer');
    return { ids: r.ids, pending: Array.isArray(r.pending) ? r.pending : [] };
  }
  getTileSeries(id: string): Promise<{ rows: Row[] }> {
    return this.call(`/api/tiles/${encodeURIComponent(id)}/series`);
  }
  getCuratedCollection(id: string, o: { kind?: TitleKind; date?: string; limit?: number } = {}): Promise<{ id: string; row: Row | null; partial?: boolean; hasMore?: boolean }> {
    return this.call(`/api/collections/${encodeURIComponent(id)}`, { query: { ...(o.kind ? { kind: o.kind } : {}), ...(o.date ? { date: o.date } : {}), ...(o.limit ? { limit: o.limit } : {}) } });
  }
  getKindHome(kind: TitleKind): Promise<HomeData> {
    return this.call<HomeData>(API.kindHome(kind), { memo: true });
  }
  getService(id: string): Promise<ServicePage> {
    return this.call<ServicePage>(API.service(id), { memo: true });
  }
  browse(f: BrowseFilters): Promise<{ items: TitleSummary[]; total: number }> {
    return this.call(API.browse, { query: f as Record<string, unknown> });
  }
  getGenres(): Promise<Genre[]> {
    return this.call(API.genres);
  }
  getGenre(id: string): Promise<{ genre: Genre; rows: Row[] }> {
    return this.call(API.genre(id));
  }
  getTitle(kind: TitleKind, id: string, guess = false): Promise<TitleDetail> {
    // (`guess` tells the server that nobody is waiting: its trailer is looked up behind everyone else's)
    return this.call<TitleDetail>(API.title(kind, id), guess ? { priority: 'low', query: { guess: 1 } } : {}).then((t) => (rememberOriginal(t.id, t.facts?.originalLang ?? t.facts?.originalLanguage), t));
  }
  getMoreLikeThis(kind: TitleKind, id: string): Promise<TitleSummary[]> {
    return this.call(API.similar(kind, id));
  }
  titleVideos(id: string): Promise<TitleVideo[]> {
    return this.call(API.showVideos(id));
  }
  titleSpecials(id: string, find?: boolean): Promise<TitleSpecials> {
    return this.call(API.specials(id, find));
  }
  findCuts(id: string): Promise<Pick<TitleDetail, 'cuts' | 'cut'>> {
    return this.call(API.cuts(id));
  }
  requestAudio(itemId: string, lang: string): Promise<AudioRequestState> {
    return this.call<AudioRequestState>(`/api/audio-request/${encodeURIComponent(itemId)}`, { method: 'POST', body: JSON.stringify({ lang }) });
  }
  audioRequest(itemId: string, lang: string): Promise<AudioRequestState> {
    return this.call<AudioRequestState>(`/api/audio-request/${encodeURIComponent(itemId)}?lang=${encodeURIComponent(lang)}`);
  }
  requestOtherCopy(itemId: string): Promise<OtherCopyState> {
    return this.call<OtherCopyState>(`/api/other-copy/${encodeURIComponent(itemId)}`, { method: 'POST', body: '{}' });
  }
  otherCopy(itemId: string): Promise<OtherCopyState> {
    return this.call<OtherCopyState>(`/api/other-copy/${encodeURIComponent(itemId)}`);
  }
  requestSubtitle(itemId: string, lang: string): Promise<AudioRequestState> {
    return this.call<AudioRequestState>(`/api/subtitle-request/${encodeURIComponent(itemId)}`, { method: 'POST', body: JSON.stringify({ lang }) });
  }
  subtitleRequest(itemId: string, lang: string): Promise<AudioRequestState> {
    return this.call<AudioRequestState>(`/api/subtitle-request/${encodeURIComponent(itemId)}?lang=${encodeURIComponent(lang)}`);
  }
  languagesFound(q: { query: string; kind: 'movie' | 'tv'; year?: number; itemId?: string; part?: 'audio' | 'subtitles' }): Promise<LanguagesFound> {
    const qs = new URLSearchParams({ q: q.query, kind: q.kind, ...(q.year ? { year: String(q.year) } : {}), ...(q.itemId ? { item: q.itemId } : {}), ...(q.part ? { part: q.part } : {}) });
    return this.call<LanguagesFound>(`/api/languages-found?${qs}`);
  }
  /** round 9: trailer for a preview (cached 7 days by the BFF) */
  async getTrailer(kind: TitleKind, id: string): Promise<TrailerRef | null> {
    const r = await this.call<{ trailer: TrailerRef | null }>(`/api/trailer/${kind}/${encodeURIComponent(id)}`);
    return r?.trailer ?? null;
  }
  private previewAsks: AbortController[] = [];
  private slow = new Lane();
  /** round 11: the server-direct preview clip (ready → a plain <video> on its URL; asking kicks its resolution) */
  async getPreviewStatus(kind: TitleKind, id: string, opts: { prebuffer?: boolean; need?: number; vp9?: number; native?: boolean } = {}): Promise<PreviewStatus | null> {
    const query = { prebuffer: opts.prebuffer ? '1' : undefined, h: opts.need ? String(opts.need) : undefined, v: opts.need ? String(opts.vp9 ?? 0) : undefined, n: opts.native ? '1' : undefined };
    // the server may hold the answer for seconds while it looks for the clip, also after the tile was left: at most three open, the oldest
    // gives way (the server keeps looking, and the next ask finds it)
    const stop = new AbortController();
    if (this.previewAsks.push(stop) > 3) this.previewAsks.shift()!.abort();
    const r = await this.call<PreviewStatus>(`/api/preview/${kind}/${encodeURIComponent(id)}/status`, { query, background: true, signal: stop.signal }).finally(() => {
      this.previewAsks = this.previewAsks.filter((x) => x !== stop);
    });
    if (!r || typeof r.ready !== 'boolean') return null;
    return r.url ? { ...r, url: this.base + r.url } : r;
  }
  async getVideoStatus(ytKey: string, opts: { need?: number; vp9?: number } = {}): Promise<YouTubeVideoStatus | null> {
    const query = { h: opts.need ? String(opts.need) : undefined, v: opts.need ? String(opts.vp9 ?? 0) : undefined };
    const r = await this.call<YouTubeVideoStatus>(`/api/yt/${encodeURIComponent(ytKey)}/status`, { query, background: true }).catch(() => null);
    if (!r || typeof r.ready !== 'boolean') return null;
    return r.url ? { ...r, url: this.base + r.url } : r;
  }
  getPerson(id: string): Promise<Person> {
    return this.call(API.person(id));
  }
  getPersonCollaborators(id: string): Promise<PersonCollaborator[]> {
    return this.call(API.personCollaborators(id), { background: true });
  }
  search(q: string): Promise<SearchResults> {
    return this.call(API.search, { query: { q } });
  }
  searchPage(q: SearchQuery, signal?: AbortSignal): Promise<SearchPage> {
    return this.call(API.searchPage, { query: { ...q }, signal });
  }
  getThemes(): Promise<ThemeList> {
    return this.call(API.themes);
  }
  getTheme(q: SearchQuery, signal?: AbortSignal): Promise<SearchPage> {
    const { theme, ...rest } = q;
    return this.call(API.theme(theme ?? ''), { query: { ...rest }, signal });
  }
  getCoverage(): Promise<CatalogCoverage> {
    return this.call(API.coverage);
  }
  getStats(): Promise<AppStats> {
    return this.call(API.stats);
  }
  getTiles() {
    return this.call<import('../../../../shared/catalog/tile-scout').TileState>('/api/admin/tiles');
  }
  undoTile(id: string) {
    return this.call<import('../../../../shared/catalog/tile-scout').TileState>('/api/admin/tiles/undo', { method: 'POST', body: JSON.stringify({ id }) });
  }
  getCantGet(): Promise<CantGet | null> {
    return this.call(API.cantGet);
  }
  getSports(): Promise<SportsEvent[]> {
    return this.call(API.sports);
  }
  getScoreboard(league: string, date?: string): Promise<Scoreboard> {
    return this.call(API.sportsScoreboard, { query: { league, date } });
  }
  getStandings(league: string): Promise<Standings> {
    return this.call(API.sportsStandings, { query: { league } });
  }
  getGameDetail(league: string, id: string, market?: { odds?: boolean; prob?: boolean }): Promise<GameDetail> {
    return this.call(API.sportsGame, { query: { league, id, odds: market?.odds ? '1' : undefined, prob: market?.prob ? '1' : undefined } });
  }
  getReplay(league: string, id: string): Promise<ReplayState> {
    return this.call(API.sportsReplay, { query: { league, id } });
  }
  requestReplay(r: ReplayRequest): Promise<ReplayState> {
    return this.call(API.sportsReplay, { method: 'POST', body: JSON.stringify(r) });
  }
  getPlayerPage(league: string, id: string): Promise<PlayerPage> {
    return this.call(API.sportsPlayer, { query: { league, id } });
  }
  sx<K extends keyof SportsExtra>(kind: K, q: ExtraQuery): Promise<SportsExtra[K]> {
    return this.call(`/api/sports/${kind}`, { query: q }); // the routes of shared/api.ts (sportsPlayerCareer ...); call() leaves out what is undefined
  }
  getAds(): Promise<AdInfo[]> {
    return this.call(API.ads);
  }
  getF1Season(): Promise<F1Season> {
    return this.call(API.sportsF1);
  }
  getTeamPage(league: string, id: string): Promise<TeamPage> {
    return this.call(API.sportsTeam, { query: { league, id } });
  }
  getSportsLeaders(league: string): Promise<LeagueLeaders> {
    return this.call(API.sportsLeaders, { query: { league } });
  }
  getSportsClips(league: string, settled: boolean): Promise<SportClip[]> {
    return this.call(API.sportsClips, { query: { league, settled: settled ? 1 : undefined } });
  }
  getSportsNews(league: string): Promise<SportNewsItem[]> {
    return this.call(API.sportsNews, { query: { league } });
  }
  getLiveGuide(opts: { hours?: number; sports?: boolean } = {}): Promise<LiveChannel[]> {
    return this.call(API.live, { query: { hours: opts.hours, sports: opts.sports ? 1 : undefined }, memo: true });
  }
  getLiveStatus(): Promise<{ id: string; dead: boolean }[]> {
    return this.call(API.liveStatus, { background: true });
  }
  async getProgramOverview(programId: string): Promise<string> {
    return (await this.call<{ overview: string }>(API.liveProgram(programId))).overview;
  }
  async setChannelFavorite(channelId: string, on: boolean): Promise<void> {
    await this.call(API.liveFavorite, { method: 'POST', body: JSON.stringify({ channelId, on }) });
  }
  warmChannel(name: string, preview = false, ahead = false): void {
    void this.call(API.liveWarm, { method: 'POST', body: JSON.stringify({ name, ...(preview ? { preview: true } : {}), ...(ahead ? { ahead: true } : {}) }), background: true, noResume: true }).catch(() => undefined);
  }
  /** `fetch` with the session header (an <img> cannot send one): the thumbnail as an object URL, null on 204 / any failure */
  async liveThumb(name: string, kind: 'still' | 'anim' = 'still'): Promise<string | null> {
    try {
      const qs = new URLSearchParams({ name, kind });
      const res = await fetch(`${this.base}${API.liveThumb}?${qs}`, { headers: this.session ? { [SESSION_HEADER]: this.session } : {} });
      if (res.status !== 200) return null;
      return URL.createObjectURL(await res.blob());
    } catch {
      return null;
    }
  }
  record(programId: string, series = false): Promise<Timer | SeriesTimer> {
    return this.call(API.liveRecord, { method: 'POST', body: JSON.stringify({ programId, series }) });
  }
  async cancelRecording(timerId: string, series = false): Promise<void> {
    await this.call(API.liveTimer(timerId), { method: 'DELETE', query: { series: series ? 1 : undefined } });
  }
  async deleteRecording(recordingId: string): Promise<void> {
    await this.call(API.liveRecording(recordingId), { method: 'DELETE' });
  }
  getRecordings(): Promise<RecordingsData> {
    return this.call(API.liveRecordings);
  }
  getAutoRec(): Promise<AutoRecStatus> {
    return this.call(API.sportsAutoRec);
  }
  setAutoRec(rules: AutoRecRules): Promise<AutoRecStatus> {
    return this.call(API.sportsAutoRec, { method: 'PUT', body: JSON.stringify(rules) });
  }

  // ---------- round 5: profiles, invites, progress, security ----------
  adminProfiles(): Promise<AdminProfile[]> {
    return this.call(API.adminProfiles);
  }
  createProfile(p: NewProfileInput): Promise<AdminProfile> {
    return this.call(API.adminProfiles, { method: 'POST', body: JSON.stringify(p) });
  }
  async updateProfile(id: string, patch: ProfilePatch): Promise<AdminProfile> {
    const r = await this.call<AdminProfile>(API.adminProfile(id), { method: 'PATCH', body: JSON.stringify(patch) });
    // round 9: the signed-in profile changed — every avatar / name in the app follows at once, and after a reload
    this.adopt(r);
    return r;
  }
  /** round 11: name / picture of the signed-in profile (any profile, no admin needed) */
  async updateMyProfile(patch: Pick<ProfilePatch, 'name' | 'avatar'>): Promise<Profile & { warning?: string }> {
    const r = await this.call<Profile & { warning?: string }>(API.profile('me'), { method: 'PATCH', body: JSON.stringify(patch) });
    this.adopt(r);
    return r;
  }
  /** round 11: the signed-in profile as the BFF has it now; returns it when its name / picture moved, else null */
  async refreshProfile(): Promise<Profile | null> {
    if (!this.session || !this.profile) return null;
    const r = await this.call<Profile>(API.me, { background: true }).catch(() => null);
    if (!r || r.id !== this.profile.id) return null;
    const p = this.profile;
    if (r.avatarVersion === p.avatarVersion && r.avatar === p.avatar && r.name === p.name && JSON.stringify(r.image ?? null) === JSON.stringify(p.image ?? null)) return null;
    this.adopt(r);
    return this.profile;
  }
  /** a profile the BFF returned: when it's the signed-in one, its name / picture replace ours (and survive a reload) */
  private adopt(r: Profile) {
    if (this.profile?.id !== r.id) return;
    this.profile = { ...this.profile, name: r.name ?? this.profile.name, avatar: r.avatar ?? this.profile.avatar, image: r.image, avatarVersion: r.avatarVersion ?? this.profile.avatarVersion };
    save('live.profile', this.profile);
  }
  deleteProfile(id: string): Promise<LedgerExportFile> {
    return this.call(API.adminProfile(id), { method: 'DELETE' });
  }
  async setProfileImage(id: string, pngDataUrl: string | null): Promise<Profile> {
    const p = await this.call<Profile>(API.profileImage(id), { method: 'POST', body: JSON.stringify({ image: pngDataUrl }) });
    this.adopt(p);
    return p;
  }
  createInvite(o: { label?: string; hours: number; maxUses: number; kidsMax?: string | null; limits?: ProfileLimits }): Promise<CreatedInvite> {
    return this.call(API.adminInvites, { method: 'POST', body: JSON.stringify(o) });
  }
  listInvites(): Promise<Invite[]> {
    return this.call(API.adminInvites);
  }
  async revokeInvite(id: string): Promise<void> {
    await this.call(API.adminInvite(id), { method: 'DELETE' });
  }
  inviteInfo(code: string): Promise<InvitePublic> {
    return this.call(API.invite(code));
  }
  async redeemInvite(code: string, input: RedeemInput): Promise<Profile> {
    const r = await this.call<Profile & { deviceKey?: string }>(API.inviteRedeem(code), { method: 'POST', body: JSON.stringify(input) });
    const { deviceKey, ...p } = r;
    if (deviceKey) save(GUEST_KEY, deviceKey);
    return p;
  }
  exportProgress(): Promise<LedgerExportFile> {
    return this.call(API.ledgerExport);
  }
  importProgress(data: unknown): Promise<{ applied: number }> {
    return this.call(API.ledgerImport, { method: 'POST', body: JSON.stringify(data) });
  }
  protectedTitles(): Promise<ProtectedTitleView[]> {
    return this.call(API.adminProtected);
  }
  janitor(): Promise<JanitorStatus> {
    return this.call(API.adminJanitor);
  }
  removeFromNas(titleId: string): Promise<{ title: string; removed: number; freedBytes: number; errors: string[] }> {
    return this.call(API.adminJanitorRemove, { method: 'POST', body: JSON.stringify({ titleId }) });
  }
  runJanitor(): Promise<JanitorRunView> {
    return this.call(API.adminJanitorRun, { method: 'POST', body: '{}' });
  }
  breakSpans(o: { label?: 'unlabelled' | 'good' | 'fp'; limit?: number } = {}): Promise<BreakSpanView[]> {
    return this.call<{ spans: BreakSpanView[] }>(API.adminBreaks, { query: { label: o.label, limit: o.limit } }).then((r) => r.spans);
  }
  breakSummary(): Promise<BreakSummaryView> {
    return this.call(API.adminBreaksSummary);
  }
  breakLabel(id: string, label: 'good' | 'fp' | null): Promise<{ span: BreakSpanView; disabledNow: boolean; summary: BreakSummaryView }> {
    return this.call(API.adminBreakLabel(id), { method: 'POST', body: JSON.stringify({ label }) });
  }
  breakFeed(feed: string, enabled: boolean): Promise<BreakSummaryView> {
    return this.call(API.adminBreakFeed(feed), { method: 'POST', body: JSON.stringify({ enabled }) });
  }
  async breakShot(id: string, kind: 'start' | 'mid' | 'end'): Promise<string> {
    const admin = this.elevated ?? null;
    const sess = admin ? admin.session : this.session;
    const res = await fetch(this.base + API.adminBreakShot(id, kind), { headers: sess ? { [SESSION_HEADER]: sess } : {} });
    if (!res.ok) throw new Error('No picture');
    return URL.createObjectURL(await res.blob());
  }
  // Settings > Setup (admin): write-only keys, Test buttons, restart, automatic updates (server/src/routes/setup.ts)
  /** quiet: a poll while a bar is on screen (never asks to sign in again by itself) */
  setupView<T = unknown>(quiet = false): Promise<T> {
    return this.call('/api/admin/setup', quiet ? { background: true } : undefined);
  }
  setupSave<T = unknown>(values: Record<string, string | null>): Promise<T> {
    return this.call('/api/admin/setup', { method: 'PUT', body: JSON.stringify({ values }) });
  }
  setupTest(group: string, values: Record<string, string>): Promise<{ ok: boolean; detail: string }> {
    return this.call('/api/admin/setup/test', { method: 'POST', body: JSON.stringify({ group, values }) });
  }
  /** is search itself down (nothing new can be found or fetched)? */
  searchState(): Promise<SearchState> {
    return this.call(API.searchState, { background: true });
  }
  /** the real state of every service, and what needs the admin's attention (server/src/setup/health.ts) */
  setupHealth(): Promise<import('../../pages/useSetupHealth').SetupHealth> {
    return this.call('/api/admin/setup/health', { background: true });
  }
  setupRestart(): Promise<{ ok: boolean }> {
    return this.call('/api/admin/setup/restart', { method: 'POST', body: '{}' });
  }
  /** Settings › Software update: what runs, what is out, the bar, how the last one ended, the updater's log */
  setupUpdates<T = unknown>(): Promise<T> {
    return this.call('/api/admin/setup/updates', { background: true });
  }
  /** Software update: the switch ('updates'), "Update now" ('update-now', POST), the GitHub key ('github-key') */
  setupSend<T = unknown>(what: string, body: unknown, method = 'PUT'): Promise<T> {
    return this.call(`/api/admin/setup/${what}`, { method, body: JSON.stringify(body) });
  }
  /** Setup › Storage and speed (server/src/setup/storage.ts): the plan for this machine, Save, measure the line */
  setupStorage<T = unknown>(): Promise<T> {
    return this.call('/api/admin/setup/storage');
  }
  setupStorageSave<T = unknown>(plan: unknown): Promise<T> {
    return this.call('/api/admin/setup/storage', { method: 'PUT', body: JSON.stringify({ plan }) });
  }
  setupStorageMeasure<T = unknown>(): Promise<T> {
    return this.call('/api/admin/setup/storage/measure', { method: 'POST', body: '{}' });
  }
  stackHealth(): Promise<{ at: number; ok: boolean; services: Array<{ name: string; ok: boolean; warn?: boolean; ms: number; detail: string }> }> {
    return this.call('/api/admin/stack');
  }
  catalogAudit(run = false): Promise<{ running?: boolean; progress?: { phase: string; done: number; total: number; elapsedMs: number } | null; at: string; summary: string; thinCollections: string[]; thinSeasonal?: string[]; recallIssues?: string[]; pages: { page: string; rows: number; thinRows: string[]; problems: string[]; error?: string }[] }> {
    return this.call(`/api/admin/catalog-audit${run ? '?run=1' : ''}`);
  }
  pipelineStats(): Promise<{ count: number; medianSec: number | null; p90Sec: number | null; slowestSec: number | null }> {
    return this.call('/api/admin/pipeline');
  }
  auditLog(): Promise<AuditEntry[]> {
    return this.call(API.adminAudit);
  }
  twoFactorStatus(): Promise<TwoFactorStatus> {
    return this.call(API.twoFactor);
  }
  startTwoFactor(): Promise<TwoFactorSetup> {
    return this.call(API.twoFactorSetup, { method: 'POST' });
  }
  confirmTwoFactor(code: string): Promise<TwoFactorStatus> {
    return this.call(API.twoFactorConfirm, { method: 'POST', body: JSON.stringify({ code }) });
  }
  verifyTwoFactor(code: string): Promise<TwoFactorStatus> {
    return this.call(API.twoFactorVerify, { method: 'POST', body: JSON.stringify({ code }) });
  }
  disableTwoFactor(code: string): Promise<TwoFactorStatus> {
    return this.call(API.twoFactorDisable, { method: 'POST', body: JSON.stringify({ code }) });
  }
  /** 300 ms dwell on a title: the BFF puts its head + tail in RAM and pre-computes PlaybackInfo */
  hintPlay(titleId: string, episodeId?: string): void {
    if (!this.session) return;
    void this.call(API.hint, { method: 'POST', body: JSON.stringify({ titleId, episodeId }) }).catch(() => undefined);
  }
  getMyList(): Promise<TitleSummary[]> {
    return this.call(API.myList);
  }
  async setMyList(title: TitleSummary, on: boolean): Promise<void> {
    await this.call(API.myList, { method: 'POST', body: JSON.stringify({ titleId: title.id, on }) });
  }
  async rate(title: TitleSummary, rating: Rating | null): Promise<void> {
    await this.call(API.rate, { method: 'POST', body: JSON.stringify({ titleId: title.id, rating }) });
  }
  async removeFromContinue(titleId: string): Promise<void> {
    await this.call(API.continueItem(titleId), { method: 'DELETE' });
  }

  /** resolve-ahead: the server finds and verifies a release for what is about to be played; nothing is fetched. Fire and forget. */
  resolveAhead(titleId: string, reason: 'title-open' | 'play-focus' | 'next-episode' | 'continue-watching' | 'my-list', episodeId?: string): void {
    this.call(API.resolve, { method: 'POST', body: JSON.stringify({ titleId, reason, episodeId }), background: true }).catch(() => undefined);
  }

  /**
   * Request (if needed) and poll /api/status until ready. Transient poll errors (network, 408/429/5xx) are retried
   * with backoff and never end the wait on their own; `maxPollErrors` in a row (≈ 2 min) does, as does a real answer
   * (400/401/403/404). The page applies the time budget (shared/prepare-budget.ts) to what arrives here.
   */
  prepare(title: TitleSummary, onEvent: (e: PrepareEvent) => void, opts: { season?: number; episodeId?: string; background?: boolean } = {}): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interval = 2000;
    let errors = 0;
    let losses = 0;
    let last: PrepareEvent | null = null;
    /** the question under way: when it was asked, and how to give up on it */
    let asked: { at: number; drop: () => void } | null = null;
    const emit = (e: PrepareEvent) => {
      last = e;
      onEvent(e);
    };
    const poll = async () => {
      if (stopped) return;
      timer = undefined;
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      let lost = false;
      const mine = { at: Date.now(), drop: () => ((lost = true), ctl?.abort()) };
      asked = mine;
      const patience = setTimeout(() => (losses++, mine.drop()), lostAfterMs(losses));
      try {
        // round 9: an episode Get is polled per episode (searching → library → ready)
        // long-poll: the server holds the answer up to 3 s until an arr event / import wakes it (an old server just answers at once)
        const t0 = Date.now();
        const s = await this.call<StatusResponse>(API.status(title.id), { query: { heal: 1, episode: opts.episodeId?.startsWith('tmdbep-') ? opts.episodeId : undefined, wait: 3, sig: last ? statusSig(last) : undefined }, ...(ctl ? { signal: ctl.signal } : {}) });
        if (stopped) return;
        errors = losses = 0;
        const changed = !last || statusSig(last) !== statusSig(s.event);
        emit(s.event);
        if (s.event.step === 'ready' || s.event.step === 'failed') return unwake();
        const next = nextLookMs({ heldMs: Date.now() - t0, changed, interval: (interval = changed ? 2000 : Math.min(4000, interval * 1.15)) });
        timer = setTimeout(poll, next);
        return;
      } catch (e) {
        if (stopped) return;
        if (lost) {
          timer = setTimeout(poll, 0);
          return;
        }
        const status = (e as HttpError).status;
        if (!transientPollError(status) || ++errors >= DEFAULT_BUDGET.maxPollErrors) {
          emit({ step: 'failed', progress: 0, message: errors >= DEFAULT_BUDGET.maxPollErrors ? 'Lost contact with the server while preparing. It keeps going — try again in a minute.' : (e as Error).message });
          return;
        }
        // keep showing where it was, say that we're reconnecting (the NAS keeps working meanwhile)
        if (last) onEvent({ ...last, message: `${last.message} · reconnecting to the server…` });
        timer = setTimeout(poll, pollBackoffMs(errors, status));
        return;
      } finally {
        clearTimeout(patience);
        if (asked === mine) asked = null;
      }
    };
    // the phone is back on a network, or the app is on screen again: ask now, not when a wait from before runs out
    const wake = () => {
      if (stopped || document.visibilityState === 'hidden') return;
      if (asked) {
        if (Date.now() - asked.at > 4000) asked.drop();
      } else if (timer) {
        clearTimeout(timer);
        void poll();
      }
    };
    const unwake = () => {
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    (async () => {
      try {
        const epGet = !!opts.episodeId?.startsWith('tmdbep-');
        // a film already asked for (Seerr says requested / processing) is asked again on Play too: the server answers Seerr's 409 by running
        // the checked pick at once when nothing is downloading it. Polling alone waited on the 10-minute re-search (12 Dec 2026, Spider-Man:
        // Brand New Day sat "wanted" in Radarr for 2.5 h after a Continue Watching pre-warm asked for it and nobody searched)
        const askAgain = title.kind === 'movie' && (title.availability.state === 'requested' || title.availability.state === 'preparing');
        if (epGet || (!opts.background && (title.availability.state === 'ondemand' || title.availability.state === 'partial' || askAgain))) {
          emit({ step: 'requested', progress: 0.03, message: 'Sending request…' });
          // the audio language to fetch: only a title's own choice, or your language when "Play in original language" is off
          // (otherwise the arr's own order already wants the original-language audio)
          const fetchLang = requestAudioLang(this.getSettings(), title.id);
          await this.call(API.request, { method: 'POST', body: JSON.stringify(epGet ? { titleId: title.id, episodeId: opts.episodeId, audioLang: fetchLang } : { titleId: title.id, seasons: opts.season ? [opts.season] : undefined, audioLang: fetchLang }) });
        }
        await poll();
      } catch (e) {
        emit({ step: 'failed', progress: 0, message: (e as Error).message });
      }
    })();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      unwake();
      asked?.drop();
    };
  }

  /**
   * "Notify me when it's ready": the BFF keeps watching (every minute) and posts an in-app notification; on a secure
   * origin with notifications allowed it also sends a Web Push to this browser. Returns how the user will hear.
   */
  async notifyWhenReady(title: TitleSummary, opts: { season?: number; episodeId?: string } = {}): Promise<'push' | 'in-app'> {
    const r = await this.call<{ ok: boolean; push: boolean }>(API8.notify, { method: 'POST', body: JSON.stringify({ titleId: title.id, title: title.title, kind: title.kind, season: opts.season, episodeId: opts.episodeId }) });
    if (!r.push) return 'in-app';
    return (await this.subscribePush().catch(() => false)) ? 'push' : 'in-app';
  }

  /** "Cancel" on the Preparing screen: POST /api/prepare/cancel */
  async cancelPrepare(title: TitleSummary, opts: { episodeId?: string; season?: number } = {}): Promise<{ kept: boolean; fileDeleted: boolean; keptInLibrary?: number }> {
    const r = await this.call<PrepareCancelResult>(API.prepareCancel, { method: 'POST', body: JSON.stringify({ titleId: title.id, episodeId: opts.episodeId, season: opts.season }) });
    return { kept: !!r.kept, fileDeleted: r.fileDeleted, keptInLibrary: r.keptInLibrary };
  }

  /** "Clear all downloaded media" (admin): a dry run returns the counts and a confirm token, the confirmed run deletes */
  clearAllMedia(o: { dryRun?: boolean; confirm?: string; includeWatching?: boolean }): Promise<ClearMediaView> {
    return this.call(API.adminClearMedia, { method: 'POST', body: JSON.stringify(o) });
  }

  /** "Clear Recently played" for this profile (the row only) */
  async clearRecentlyPlayed(): Promise<{ prevClearedAt?: number }> {
    const r = await this.call<{ prevClearedAt?: number }>(API.recentClear, { method: 'POST', body: '{}' });
    return { prevClearedAt: r?.prevClearedAt };
  }

  /** zk-manage: per-profile list clean-up (server side, so every device of the profile agrees); nothing is deleted from the NAS */
  async removeFromRecent(titleId: string): Promise<void> {
    await this.call(API.recentRemove, { method: 'POST', body: JSON.stringify({ titleId }) });
  }
  async clearUpNext(): Promise<{ titleIds: string[] }> {
    const r = await this.call<{ titleIds?: string[] }>(API.continueClear, { method: 'POST', body: '{}' });
    return { titleIds: r?.titleIds ?? [] };
  }
  private offloads?: Promise<boolean>;
  removalDeletesFile(): Promise<boolean> {
    return (this.offloads ??= this.call<{ rowOffload?: boolean }>(API.config).then((c) => !!c?.rowOffload, () => ((this.offloads = undefined), false)));
  }
  async restoreUpNext(titleIds: string[]): Promise<void> {
    await this.call(API.continueRestore, { method: 'POST', body: JSON.stringify({ titleIds }) });
  }
  async restoreRecent(o: { titleIds?: string[]; clearedAt?: number }): Promise<void> {
    await this.call(API.recentRestore, { method: 'POST', body: JSON.stringify(o) });
  }

  /** zk-manage: admin "Manage storage" */
  manageList(): Promise<ManageView> {
    return this.call(API.adminManage);
  }
  manageDelete(o: { ids: string[]; dryRun?: boolean; confirm?: string; includeWatching?: boolean }): Promise<ManageDeleteView> {
    return this.call(API.adminManageDelete, { method: 'POST', body: JSON.stringify(o) });
  }

  /** "Cancel notify me" (title page): DELETE /api/notify/:id */
  async cancelNotify(titleId: string): Promise<void> {
    await this.call(`${API8.notify}/${encodeURIComponent(titleId)}`, { method: 'DELETE' });
  }

  /** Web Push subscription for this browser (needs a secure context, a service worker and the user's permission) */
  private async subscribePush(): Promise<boolean> {
    if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') return false;
    if (Notification.permission === 'default') {
      // Firefox keeps its question open until it is answered: the reminder is already set, so say so after a moment
      // instead of waiting in silence, and still sign this device up when "Allow" comes later
      const asked = Notification.requestPermission();
      const answer = await Promise.race([asked, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
      if (answer === null) void asked.then((p) => p === 'granted' && this.registerPush()).catch(() => undefined);
      if (answer !== 'granted') return false;
    }
    return Notification.permission === 'granted' && this.registerPush();
  }
  private async registerPush(): Promise<boolean> {
    // no service worker (http://IP, blocked, still installing): in-app only
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    if (!reg) return false;
    const { publicKey } = await this.call<{ publicKey: string }>(API8.pushKey);
    const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (publicKey.length % 4)) % 4)), (c) => c.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
    await this.call(API8.pushSubscribe, { method: 'POST', body: JSON.stringify(sub.toJSON()) });
    return true;
  }

  /** pull this profile's notifications from the BFF into the local list the tab bar watches (it toasts new ones) */
  private notifyTimer: ReturnType<typeof setInterval> | null = null;
  private async syncNotifications(): Promise<void> {
    if (!this.session) return;
    // round 11: a picture / name changed on another device of this profile shows here without signing in again
    void this.refreshProfile().then((p) => p && this.onProfileChanged?.(p));
    const remote = await this.call<AppNotification[]>(API8.notifications, { background: true }).catch(() => null);
    if (!remote) return;
    const local = this.notifications();
    const known = new Set(local.map((n) => n.id));
    const fresh = remote.filter((n) => !known.has(n.id));
    if (!fresh.length) return;
    save(this.key('notifications'), [...fresh, ...local].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50));
  }
  private startNotificationSync(): void {
    if (this.notifyTimer || typeof window === 'undefined') return;
    void this.syncNotifications();
    this.notifyTimer = setInterval(() => void this.syncNotifications(), 60_000);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void this.syncNotifications());
  }

  /** a script drives this browser (Playwright, WebDriver), or this device is set to test plays (localStorage evsiu-test-play): plays move no saved place */
  private automated(): boolean {
    try {
      return navigator.webdriver === true || !!localStorage.getItem('evsiu-test-play');
    } catch {
      return false;
    }
  }

  startPlayback(titleId: string, opts: { episodeId?: string; startSec?: number; audioIndex?: number; subtitleIndex?: number; burnInSubtitles?: boolean; extra?: string; maxBitrateMbps?: number; rClientMbps?: number; preview?: boolean; avc?: boolean; noDirect?: boolean; webEngine?: boolean } = {}): Promise<PlaybackSession> {
    // full capability profile (codecs, HDR, passthrough, network cap) → the BFF builds the Jellyfin DeviceProfile from it;
    // Settings → Streaming quality (4K ... 360p) caps its picture size and the max bitrate, live channels' renditions too; Original lifts the
    // remote bitrate cap (trailer previews keep theirs)
    // the profile's defaults, or what this title was set to on its page (shared/title-prefs.ts)
    const eff = effectivePrefs(this.getSettings(), titleId);
    // 'orig' goes as is: the BFF plays the title's original language (TMDB) and reports it back
    const audioLang = eff.audioLang;
    // `webEngine`: inside the TV app, a session the web player plays itself (trailers, previews, a fallback) is built for the web
    // view's own engine, not for the native player's abilities
    const webEngine = opts.webEngine || (hasNativePlayer() && (opts.preview || !!opts.extra));
    const capsP = webEngine ? webEngineCaps() : Promise.resolve(currentCaps());
    // a position the device still holds (app killed mid-play) reaches the server first, so the resume point below is the newest of the two
    const held = pending(localStorage, Date.now(), this.profileKey()).length ? Promise.race([this.flushPositions(), new Promise<void>((r) => setTimeout(r, 1500))]) : Promise.resolve();
    const line = opts.extra === 'trailer' || opts.preview || eff.quality === 'original' ? Promise.resolve(null) : this.awayLine();
    return Promise.all([capsP, line, held]).then(([base, lineMbps]) => {
      const q = applyStreamingQuality(base, opts.extra === 'trailer' ? 'auto' : eff.quality, opts.maxBitrateMbps);
      // `avc`: the last session ended in "format not supported" / a decode error, so the next one is H.264-only (always plays)
      const caps = opts.avc ? { ...q.caps, video: { ...q.caps.video, hevc: false, hevcMain10: false, av1: false, vp9: false } } : q.caps;
      const { webEngine: _w, ...rest } = opts;
      const askedAt = performance.now();
      return this.call<PlaybackSession>(API.play(titleId), { method: 'POST', body: JSON.stringify({ ...rest, ...(this.automated() ? { automated: true } : {}), audioLang, ...(eff.subtitleLang && eff.subtitleLang !== 'off' ? { subtitleLang: eff.subtitleLang } : {}), maxBitrateMbps: q.maxBitrateMbps, ...(q.cap ? { qualityCap: q.cap } : {}), ...(q.original ? { original: true } : {}), rClientMbps: opts.rClientMbps ?? linkSampler.mbps ?? undefined, ...(lineMbps ? { lineMbps: Math.round(lineMbps) } : {}), caps }), interactive: true }).then((s) => {
        // remembered under both ids, so the title sheet and the next Play know it without the title page
        for (const id of new Set([titleId, s.titleId])) rememberOriginal(id, s.originalLanguage);
        notePlay(s, askedAt);
        return s;
      });
    });
  }

  private lineTry: Promise<void> | null = null;
  private lineFailedAt = 0;
  /** Counted as away from home, a play is limited to a small bitrate: the line is measured once (≤ 1 s, ≤ 4 MB) so that a TV on
   *  another network of the same house is not (shared/quality/away.ts). At home it tells a play whether a converted film fits this
   *  device's Wi-Fi. The title page asks for it when it opens, so that Play finds it done. A line that gave no answer is left alone
   *  for a few minutes. */
  measureLine(): Promise<void> {
    if (!this.session || (countedAway() ? linkSampler.lineMbps !== null : linkSampler.lineIsRecent) || Date.now() - this.lineFailedAt < LINE_RETRY_MS) return Promise.resolve();
    return (this.lineTry ??= this.clientLinkMbps({ probe: true, force: true })
      .catch(() => null)
      .then(() => {
        if (linkSampler.lineMbps === null) this.lineFailedAt = Date.now();
        this.lineTry = null;
      }));
  }
  /** what a play sends: the measured line, waited for at most 1.5 s when the title page did not get to it */
  private async awayLine(): Promise<number | null> {
    if (!countedAway() || !this.session) return null;
    await Promise.race([this.measureLine(), new Promise<void>((r) => setTimeout(r, 1500))]);
    return linkSampler.lineMbps;
  }

  /** a session for a Google Cast receiver (H.264 + AAC, MP4/HLS): the BFF transcodes whatever it can't decode */
  startCastPlayback(titleId: string, opts: { episodeId?: string; startSec?: number } = {}): Promise<PlaybackSession> {
    return this.call(API.play(titleId), { method: 'POST', body: JSON.stringify({ ...opts, caps: CAST_CAPS }) });
  }

  warmStatus(warmId: string, rClientMbps?: number): Promise<WarmInfo> {
    return this.call<WarmInfo>(API.warm(warmId), { query: { rClient: rClientMbps } });
  }

  /** the signed-in profile, so reports held on this device are only ever delivered under the profile that watched */
  private profileKey(): string | undefined { return this.profile?.id || undefined; }

  async reportPlayback(s: PlaybackSession, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop'): Promise<void> {
    // ephemeral sessions write no resume point (the BFF keeps no ledger entry for them), but they still end: the stop
    // closes a live channel's Jellyfin live stream and frees the screen. Live channels also report start / progress (a
    // screen in use for the per-profile limit); trailers / previews only ever send the stop.
    if (s.ephemeral && s.preview && event !== 'stop') return;
    const at = Date.now();
    // where the credits start by the players' own rule (a trusted Outro marker, else a credits chapter): the server marks it watched from there
    const credits = s.durationSec ? creditsStart({ dur: s.durationSec, outroStartSec: s.segments?.find((x) => x.type === 'Outro')?.startSec, chapters: s.chapters ?? [] }) : undefined;
    const profile = this.profileKey();
    const q: QueuedReport = { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec, event, at, ...(profile ? { profile } : {}), ...(s.durationSec ? { durationSec: s.durationSec } : {}), ...(credits ? { creditsAtSec: credits } : {}) };
    const kv = typeof localStorage !== 'undefined' ? localStorage : undefined;
    const kept = !s.ephemeral && !s.untracked;
    // written first: if the app is killed before the answer, the next launch delivers it (with this time)
    if (kv && kept) queueReport(kv, q);
    if (kept) noteReport(kv, { itemId: s.itemId, title: s.title, positionSec, event, at }, profile);
    // sentAt: this device's clock as the report leaves, so the server can put `at` on its own clock (a TV with the wrong time cannot lose to an older report)
    const body = JSON.stringify({ itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec, event, at, sentAt: Date.now(), durationSec: q.durationSec, creditsAtSec: q.creditsAtSec, ...(s.untracked ? { untracked: true } : {}) });
    const done = () => { if (kv && kept) ackReport(kv, s.itemId, at, profile); };
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    // a pause is the moment an app is about to be put away (Fire TV Home, a call, the screen): keepalive, so it leaves even if the page is frozen right after
    if ((event === 'stop' || event === 'pause' || hidden) && this.session) {
      // the page may be unloading: keepalive fetch (unlike sendBeacon) can carry the session header, so no id in URLs
      // when the BFF has taken the stop (it rebuilds this profile's Up Next then), the app refetches its pages: a Home that was
      // asked for while the stop was still on its way would otherwise keep showing the old Up Next as if it were fresh
      void fetch(`${this.base}${API.report}`, { method: 'POST', keepalive: true, body, headers: { 'content-type': 'application/json', [SESSION_HEADER]: this.session } })
        .then((r) => { if (r.ok) done(); if (event === 'stop' && !s.ephemeral) window.dispatchEvent(new Event('evsiu:playback-stopped')); })
        .catch(() => {});
      return;
    }
    await this.call(API.report, { method: 'POST', body, background: true }).then(done);
  }

  /** the timings this device took of itself (app/feel.ts); keepalive: the last ones leave as the app is put away */
  async sendFeel(body: unknown): Promise<void> {
    if (this.session) await this.call(API.feel, { method: 'POST', body: JSON.stringify(body), keepalive: true, noResume: true, background: true });
  }

  /** deliver reports the device held (offline, app killed): at launch, when the network returns, when the app comes back to the front, and before a play */
  async flushPositions(): Promise<void> {
    if (typeof localStorage === 'undefined' || !this.session) return;
    const profile = this.profileKey();
    for (const r of pending(localStorage, Date.now(), profile)) {
      try {
        const { profile: _p, ...body } = r;
        await this.call(API.report, { method: 'POST', body: JSON.stringify({ ...body, queued: true, sentAt: Date.now() }), background: true });
        ackReport(localStorage, r.itemId, r.at, r.profile);
      } catch { return; /* still offline: they stay queued */ }
    }
  }

  /** what the server holds as the resume point of an item (Settings > About) */
  async savedPosition(itemId: string): Promise<PositionInfo | undefined> {
    if (!this.session) return undefined;
    return this.call<PositionInfo>(API.position(itemId), { background: true }).catch(() => undefined);
  }

  async reportFault(s: PlaybackSession, fault: { kind: string; status?: number; detail?: string }, positionSec?: number): Promise<void> {
    if (s.ephemeral) return;
    await this.call(API.fault, { method: 'POST', body: JSON.stringify({ playSessionId: s.playSessionId, ...fault, ...(positionSec !== undefined ? { positionSec } : {}) }), background: true });
  }

  // ---------- round 2 ----------
  caps(): MediaCaps {
    return currentCaps();
  }

  /** Throughput: the BFF's rolling estimate from real playback; otherwise a 2 s probe (cached 10 min). */
  /** Passive estimate from real traffic; a small (≤ 1 s, ≤ 4 MB) probe only when asked and nothing is known. */
  async clientLinkMbps(opts: { probe?: boolean; force?: boolean; measured?: boolean } = {}): Promise<number | null> {
    linkSampler.start();
    const known = opts.measured ? linkSampler.justMeasured : linkSampler.mbps;
    const cap = this.caps().networkCapMbps ?? Infinity;
    if ((known !== null && !opts.force) || !opts.probe || !this.session) return known === null ? null : Math.min(known, cap);
    const r = await linkSampler.probe(`${this.base}${API.probe}?ms=1000`, { [SESSION_HEADER]: this.session });
    return r === null ? null : Math.min(r, cap);
  }

  private prewarmer = new Prewarmer((titleId, o) => this.call(API.prewarm, { method: 'POST', body: JSON.stringify({ titleId, reason: o.reason, season: o.season, episodeId: o.episodeId }) }), {
    enabled: () => true,
  });
  prewarm(title: TitleSummary, reason: PrewarmReason, opts: { episodeId?: string; season?: number } = {}): PrewarmResult {
    // round 9: the next episode while watching follows "Prepare the next episode" (default on); anything else needs the
    // explicit background-download opt-in (default off). Browsing (title-open / play-focus) never calls this.
    const st = this.getSettings();
    if (reason === 'next-episode' ? st.prepareNext === false : !st.prewarm) return 'disabled';
    if (title.availability.state === 'ready' && opts.season === undefined) return 'duplicate';
    return this.prewarmer.request(title.id, reason, opts);
  }

  async typeaheadEntries(): Promise<IndexEntry[]> {
    return this.call<IndexEntry[]>(API.index, { background: true });
  }
  async markWatched(title: TitleSummary, watched: boolean, episodeId?: string): Promise<void> {
    await this.call(API.watched, { method: 'POST', body: JSON.stringify({ titleId: title.id, watched, episodeId }) });
  }
  getCollection(id: string) {
    return this.call<{ id: string; name: string; overview: string; backdrop: TitleSummary['backdrop']; items: TitleSummary[] }>(API.collection(id));
  }
  remoteDevices(): Promise<RemoteDevice[]> {
    return this.call(API.remoteDevices);
  }
  async remoteCommand(deviceId: string, command: RemoteCommand, seekSec?: number): Promise<void> {
    await this.call(API.remoteCommand(deviceId), { method: 'POST', body: JSON.stringify({ command, seekSec }) });
  }
  async handoff(deviceId: string, titleId: string, opts: { episodeId?: string; startSec?: number } = {}): Promise<void> {
    await this.call(API.handoff(deviceId), { method: 'POST', body: JSON.stringify({ titleId, ...opts }) });
  }
  /** one Watch Together session per source: the group, its playlist item and one SSE stream (data/live/together.ts) */
  private together: LiveTogether | null = null;
  watchTogether(): WatchTogether {
    return (this.together ??= new LiveTogether(
      (path, init) => this.call(path, init),
      (token) => new EventSource(`${this.base}${API.togetherEvents}?t=${encodeURIComponent(token)}`),
    ));
  }

  // client-side conveniences, per profile
  private key(k: string) {
    return `live.${this.profile?.id ?? 'anon'}.${k}`;
  }
  /** Downloads & offline (server licences; the files themselves are stored by web/src/downloads) */
  downloadApi(): import('../../downloads/engine').DownloadApi {
    const J = (m: string, body?: unknown) => ({ method: m, ...(body ? { body: JSON.stringify(body) } : {}) });
    // what this device plays, as for a normal play: a video it can decode is saved as it is instead of being re-encoded. In the TV app that is
    // what its own player and the TV / soundbar take; its saver may also store the file itself (`wholeFile`)
    const device = () => ({ caps: currentCaps(), ...(nativeFeatures().has('dlk:1') ? { wholeFile: true } : {}) });
    return {
      profileId: () => this.profile?.id,
      create: async (b) => {
        const audioLang = effectivePrefs(this.getSettings(), b.titleId).audioLang;
        return { ...(await this.call<Omit<Awaited<ReturnType<import('../../downloads/engine').DownloadApi['create']>>, 'audioLang'>>(API.downloads, { ...J('POST', { ...b, ...device(), audioLang }), interactive: true })), audioLang };
      },
      stop: async (id) => void (await this.call(`${API.download(id)}/stop`, J('POST', {}))),
      position: async (id, p) => (await this.call<{ download: DownloadView }>(`${API.download(id)}/position`, { ...J('POST', { ...p, sentAt: Date.now() }), background: true })).download,
      session: async (id, o) => (await this.call<{ session: import('../../../../shared/types').PlaybackSession }>(`${API.download(id)}/session`, { ...J('POST', { ...device(), audioLang: o?.audioLang }), interactive: true })).session,
      complete: async (id, bytes) => (await this.call<{ download: DownloadView }>(`${API.download(id)}/complete`, J('POST', { bytes }))).download,
      failed: async (id) => void (await this.call(`${API.download(id)}/failed`, J('POST', {}))),
      played: async (id) => (await this.call<{ download: DownloadView }>(`${API.download(id)}/played`, J('POST', {}))).download,
      renew: async (id) => (await this.call<{ download: DownloadView }>(`${API.download(id)}/renew`, J('POST', {}))).download,
      revoke: async (id) => void (await this.call(API.download(id), J('DELETE'))),
      list: async () => (await this.call<{ downloads: DownloadView[] }>(API.downloads)).downloads,
    };
  }

  recentSearches(): string[] {
    return load<string[]>(this.key('recent'), []);
  }
  addRecentSearch(q: string): void {
    const v = q.trim();
    if (!v) return;
    save(this.key('recent'), [v, ...this.recentSearches().filter((x) => x.toLowerCase() !== v.toLowerCase())].slice(0, 8));
  }
  clearRecentSearches(): void {
    save(this.key('recent'), []);
  }
  getSettings(): Settings {
    const saved = load<Partial<Settings>>(this.key('settings'), {});
    // round 9: settings saved before "prepareNext" existed carry the old prewarm default (On) — background downloads
    // become an explicit opt-in, so they start Off
    if (saved.prepareNext === undefined && saved.prewarm) saved.prewarm = false;
    // 9 Dec 2026, "Play in original language": subtitle picks saved per title before the rule (many were tests of the player's
    // subtitle menu, e.g. English kept on for Spider-Man) are dropped once, so subtitles show only by the rule or a new pick
    if (saved.originalLanguage === undefined && saved.titlePrefs) saved.titlePrefs = dropSubtitlePicks(saved.titlePrefs);
    // the hold speed was device-local before it became a profile setting: a profile without one adopts this device's
    return { ...DEFAULT_SETTINGS, ...saved, holdMs: normalizeHoldMs(saved.holdMs ?? load<number>('holdMs', HOLD_DEFAULT_MS)) };
  }
  saveSettings(s: Settings): void {
    const at = Date.now();
    // the keys this change touches, against what this device showed (defaults included): the PUT names them, so the BFF merges them into
    // the stored copy instead of replacing it. A device holding an older copy (a TV left open while a phone followed a team) then never
    // writes its stale favourite teams, odds switches or hidden stat groups back over the newer ones; it only writes what it changed.
    const prev = this.getSettings() as unknown as Record<string, unknown>;
    const dirtyKey = this.key('settings.dirty');
    const dirty = new Set(load<string[]>(dirtyKey, []));
    for (const k of new Set([...Object.keys(prev), ...Object.keys(s)])) if (JSON.stringify(prev[k]) !== JSON.stringify((s as unknown as Record<string, unknown>)[k])) dirty.add(k);
    save(dirtyKey, [...dirty]);
    save(this.key('settings'), s);
    save(this.key('settings.at'), at);
    if (!this.session) return;
    // write through, debounced: sliders and toggles save on every change
    if (this.settingsPush) clearTimeout(this.settingsPush);
    this.settingsPush = setTimeout(() => {
      this.settingsPush = null;
      void this.pushSettings(at);
    }, 600);
    // a change made just before the app is put away (Fire TV Home, a closed tab) still reaches the server: the pending write goes now,
    // as a keepalive request that outlives the page (it used to be dropped with the 600 ms timer, and other devices never saw it)
    if (!this.settingsFlushHooked && typeof window !== 'undefined' && typeof window.addEventListener === 'function' && typeof document !== 'undefined') {
      this.settingsFlushHooked = true;
      const flush = () => {
        if (!this.settingsPush) return;
        clearTimeout(this.settingsPush);
        this.settingsPush = null;
        void this.pushSettings(load<number>(this.key('settings.at'), Date.now()), true);
      };
      window.addEventListener('pagehide', flush);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
    }
  }
  private settingsFlushHooked = false;
  /** PUT the changed keys (with the whole copy, which an older BFF stores as is); adopt the merged copy the BFF answers with */
  private async pushSettings(at: number, keepalive = false): Promise<void> {
    const key = this.key('settings.at');
    const dirtyKey = this.key('settings.dirty');
    const sent = load<string[]>(dirtyKey, []);
    const mine = load<Partial<Settings> | null>(this.key('settings'), null);
    if (!mine) return;
    const r = await this.call<{ ok: boolean; at?: number; settings?: Partial<Settings> }>(API.settings, { method: 'PUT', body: JSON.stringify({ settings: mine, changed: sent }), background: true, keepalive }).catch(() => undefined);
    // the BFF stamps the write with ITS clock; keeping that stamp here (unless a newer change was made meanwhile) means syncSettings
    // compares server time with server time. With the device's own clock a TV running a few minutes fast never adopted a newer change
    // made on another device, and pushed its own older settings over it.
    if (!r || typeof r.at !== 'number' || r.at <= 0 || load<number>(key, 0) !== at) return;
    save(key, r.at);
    save(dirtyKey, []);
    if (r.settings && JSON.stringify(r.settings) !== JSON.stringify(mine)) {
      const merged = { ...this.getSettings(), ...r.settings } as Settings;
      save(this.key('settings'), merged);
      this.onSettingsChanged?.(merged);
    }
  }
  /** per-profile settings live on the BFF (durable across browsers and devices); localStorage is the cache. Newest write wins. */
  async syncSettings(): Promise<void> {
    if (!this.session) return;
    const r = await this.call<{ settings: Partial<Settings> | null; at: number }>(API.settings, { background: true }).catch(() => null);
    if (!r) return;
    const localAt = load<number>(this.key('settings.at'), 0);
    if (r.settings && r.at > localAt) {
      const merged = { ...this.getSettings(), ...r.settings } as Settings;
      save(this.key('settings'), merged);
      save(this.key('settings.at'), r.at);
      this.onSettingsChanged?.(merged);
    } else if (!r.settings || localAt > r.at) {
      const mine = load<Partial<Settings> | null>(this.key('settings'), null);
      if (mine && Object.keys(mine).length) {
        // nothing stored yet: the whole copy. Otherwise only the keys changed here since the last write (none: nothing to send)
        if (!r.settings) void this.call(API.settings, { method: 'PUT', body: JSON.stringify({ settings: mine }), background: true }).catch(() => undefined);
        else if (load<string[]>(this.key('settings.dirty'), []).length) void this.pushSettings(localAt);
      }
    }
  }
  /** Alexa / voice: commands queued for this profile (server/src/voice/alexa.ts), consumed once. Empty unless Alexa is enabled and linked. */
  async voicePending(): Promise<import('../../voice/voice').VoiceCommand[]> {
    const r = await this.call<{ commands: import('../../voice/voice').VoiceCommand[]; enabled?: boolean }>('/api/voice/pending', { background: true });
    this.voiceOn = r.enabled;
    return r.commands || [];
  }
  private voiceOn: boolean | undefined;
  /** what the last poll said about Alexa on the server (VoiceBridge slows down while it is off) */
  voiceEnabled(): boolean | undefined {
    return this.voiceOn;
  }

  /** Alexa set-up state for Settings (server/src/voice/alexa.ts AlexaStatus) */
  voiceStatus(): Promise<import('../../voice/voice').VoiceStatus> {
    return this.call('/api/alexa/status', { background: true });
  }

  /** forget this profile's Alexa link */
  async voiceUnlink(): Promise<void> {
    await this.call('/api/alexa/link', { method: 'DELETE' });
  }

  /** what a spoken phrase would play for this profile (the /voice route; deep links from the TV shell's search intents) */
  voiceResolve(q: string): Promise<import('../../voice/voice').VoiceResolution> {
    return this.call('/api/voice/resolve', { query: { q } });
  }

  notifications(): AppNotification[] {
    return load<AppNotification[]>(this.key('notifications'), []);
  }
  markNotificationsRead(): void {
    save(this.key('notifications'), this.notifications().map((n) => ({ ...n, read: true })));
    if (this.session) void this.call(API8.notificationsRead, { method: 'POST' }).catch(() => undefined);
  }
}
