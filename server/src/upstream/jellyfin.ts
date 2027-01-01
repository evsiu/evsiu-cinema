// Jellyfin 10.11 adapter built on the official @jellyfin/sdk generated clients, so every path and DTO
// comes from the SDK (no hand-written endpoint strings). tsc --strict checks our use of the SDK models.
import { Jellyfin, type Api } from '@jellyfin/sdk';
import { getAuthenticationApi } from '@jellyfin/sdk/lib/utils/api/authentication-api.js';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api.js';
import { getMediaInfoApi } from '@jellyfin/sdk/lib/utils/api/media-info-api.js';
import { getMediaSegmentApi } from '@jellyfin/sdk/lib/utils/api/media-segment-api.js';
import { getSessionApi } from '@jellyfin/sdk/lib/utils/api/session-api.js';
import { getShowApi } from '@jellyfin/sdk/lib/utils/api/show-api.js';
import { getUserApi } from '@jellyfin/sdk/lib/utils/api/user-api.js';
import { getUserDataApi } from '@jellyfin/sdk/lib/utils/api/user-data-api.js';
import { getSyncPlayApi } from '@jellyfin/sdk/lib/utils/api/sync-play-api.js';
import { getLibraryStructureApi } from '@jellyfin/sdk/lib/utils/api/library-structure-api.js';
import { getImageApi } from '@jellyfin/sdk/lib/utils/api/image-api.js';
import { getLiveTvApi } from '@jellyfin/sdk/lib/utils/api/live-tv-api.js';
import type {
  BaseItemDto, BaseItemDtoQueryResult, DeviceProfile, MediaSegmentDto, PlaybackInfoResponse, UpdateUserItemDataDto, UserDto, UserItemDataDto, UserPolicy,
} from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { BaseItemKind, ItemFields, ItemFilter, ItemSortBy, MediaType, MetadataRefreshMode, PlayCommand, SortOrder, type PlaystateCommand } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import axios, { type AxiosInstance } from 'axios';
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { envNum, Inflight } from '../speed';
import { capsFromProbe, type ClientClass, type MediaCaps, type ProbeResults } from '../../../shared/quality/caps';
import { buildDeviceProfile as buildSharedProfile, liveAudio } from '../../../shared/quality/profile';
import type { Config } from '../config';
import type { IndexedItem } from '../catalog/tmdbindex';

export type { BaseItemDto, UserDto, MediaSegmentDto, PlaybackInfoResponse, UserItemDataDto, UserPolicy };

const LIST_FIELDS: ItemFields[] = [ItemFields.Overview, ItemFields.Genres, ItemFields.ProviderIds, ItemFields.DateCreated, ItemFields.MediaStreams, ItemFields.Path];

/** the hidden library of one version of a film is called this and its folder ("Film version evsiu-cut-383498-extended-..."; the first build had one "Film versions") */
export const VERSION_LIBRARY = 'Film version';
export const isVersionLibrary = (name: string | null | undefined): boolean => name === `${VERSION_LIBRARY}s` || !!name?.startsWith(`${VERSION_LIBRARY} evsiu-cut-`);

/**
 * A library that is not part of the film / series catalogue: Jellyfin's Live TV recordings (DVR) and the Sports libraries. Their items
 * are Movie / Series to Jellyfin ("Live: SportsCenter", a recording with no year), but they have their own pages (Live TV → Recordings,
 * Sports); listed as films and shows they were wrong titles in Browse "On your NAS", Ready to play, genre rows and search.
 */
export function isNonCatalogFolder(f: { Name?: string | null; CollectionType?: string | null; Locations?: string[] | null }): boolean {
  if ((f.Locations ?? []).some((l) => /(^|[\\/])livetv[\\/]recordings([\\/]|$)/i.test(l))) return true;
  // the other versions of a film (pipeline/cuts.ts): played from the film's own page
  if (isVersionLibrary(f.Name)) return true;
  if (!f.CollectionType && /^recordings$/i.test((f.Name ?? '').trim())) return true;
  return isSportsFolder(f);
}

/**
 * A file in the folder of a fetched version. Known by its path too: Jellyfin 12.4 goes on answering with the item of a library that was taken
 * away until its next full scan, and then no library folder says any more that it is not a film of the catalogue.
 */
export const isVersionFile = (path: string | null | undefined): boolean => /[\\/]evsiu-cut-[^\\/]+[\\/]/.test(path ?? '');

/** a film or an episode (not a channel, a programme, a recording entry or a loose video) */
export const isCatalogKind = (i: Pick<BaseItemDto, 'Type'>): boolean => i.Type === BaseItemKind.Movie || i.Type === BaseItemKind.Episode;

export function isSportsFolder(f: { Name?: string | null; Locations?: string[] | null }): boolean {
  const names = (process.env.SPORTS_LIBRARIES ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return names.length ? names.includes((f.Name ?? '').toLowerCase()) : /\bsports?\b/i.test(f.Name ?? '') || (f.Locations ?? []).some((l) => /(^|\/)sports?(\/|$)/i.test(l));
}

/** an item whose file lives under one of `roots` (folder paths, either slash) */
export function underAny(path: string | null | undefined, roots: string[]): boolean {
  if (!path || !roots.length) return false;
  const p = path.replace(/\\/g, '/').toLowerCase();
  return roots.some((r) => {
    const root = r.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return !!root && (p === root || p.startsWith(`${root}/`));
  });
}

/** Capabilities from the client: full MediaCaps (current LiveSource) or flat probe results (older clients). */
export type ClientCaps = MediaCaps | (ProbeResults & { cls?: undefined; maxBitrate?: number });

export function resolveCaps(c: ClientCaps | undefined, cls: ClientClass = 'chromium'): MediaCaps {
  if (c && 'cls' in c && c.cls) return c as MediaCaps;
  return capsFromProbe(cls, (c as ProbeResults) ?? { h264: true, aac: true });
}

/** The shared per-class profile builder, typed as the SDK's DeviceProfile (tsc proves the shapes agree). */
export function deviceProfileFor(caps: MediaCaps, maxBitrate?: number, burnInSubtitles = false): DeviceProfile {
  const p: DeviceProfile = buildSharedProfile(caps, { maxBitrate, burnInSubtitles });
  return p;
}

/** the longest a new film's first look waits for Jellyfin to read the file; past it the film counts as listed and Play reads it */
const READ_NOW_MS = 6_000;

/** letters and digits only: Radarr's folder says "Spider-Man - Homecoming" where the film is called "Spider-Man: Homecoming" */
const plainName = (n: string): string => n.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The item that is this title: by TMDB id, else by name and year. Until Jellyfin has looked a new title up online it has no id and is called
 * after its folder, "The Girl on the Train (2016)" (27 Dec 2026: the plain name never matched that, so every new film waited for the lookup).
 * An item that carries another title's id is never it.
 */
export function pickByName(items: BaseItemDto[], name: string, year: number | undefined, tmdbId?: number): BaseItemDto | undefined {
  const id = (i: BaseItemDto): string => String(i.ProviderIds?.Tmdb ?? '');
  const byId = tmdbId ? items.find((i) => id(i) === String(tmdbId)) : undefined;
  if (byId) return byId;
  const near = (i: BaseItemDto): boolean => !year || Math.abs((i.ProductionYear ?? year) - year) <= 1;
  const rest = items.filter((i) => near(i) && !(tmdbId && id(i)));
  const want = plainName(name);
  return rest.find((i) => i.Name?.toLowerCase() === name.toLowerCase())
    ?? (want ? rest.find((i) => { const m = /^(.*\S)\s*\((\d{4})\)$/.exec(i.Name ?? ''); return !!m && plainName(m[1]!) === want && (!year || Math.abs(Number(m[2]) - year) <= 1); }) : undefined);
}

export class JellyfinAdapter {
  private jf: Jellyfin;
  private http: AxiosInstance;

  constructor(private cfg: Config, http?: AxiosInstance) {
    this.jf = new Jellyfin({
      clientInfo: { name: 'evsiu-cinema', version: cfg.version },
      deviceInfo: { name: 'evsiu Media', id: cfg.deviceId },
    });
    // LAN services: never route through an outbound HTTP proxy from the environment. Keep-alive pool with a bounded
    // socket count: repeated calls reuse warm connections, and a burst can't open hundreds of sockets to Jellyfin.
    const maxSockets = envNum(process.env, 'JELLYFIN_MAX_SOCKETS', 32);
    this.http =
      http ??
      axios.create({
        proxy: false,
        timeout: envNum(process.env, 'JELLYFIN_TIMEOUT_MS', 20000),
        httpAgent: new HttpAgent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets, maxFreeSockets: 16 }),
        httpsAgent: new HttpsAgent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets, maxFreeSockets: 16 }),
      });
  }

  /** identical concurrent reads share one request (a home build and a head-store refresh asking at the same moment) */
  readonly inflight = new Inflight();
  private short = new Map<string, { at: number; v: unknown }>();
  /** a read cached for `ms` (users list, media segments), shared while in flight */
  private cached<T>(key: string, ms: number, load: () => Promise<T>): Promise<T> {
    const e = this.short.get(key);
    if (e && Date.now() - e.at < ms) return Promise.resolve(e.v as T);
    return this.inflight.run(key, async () => {
      const v = await load();
      if (this.short.size > 2000) this.short.delete(this.short.keys().next().value as string);
      this.short.set(key, { at: Date.now(), v });
      return v;
    });
  }

  /** forget cached reads (users after a profile change; everything with no argument) */
  invalidate(prefix = ''): void {
    for (const k of [...this.short.keys()]) if (k.startsWith(prefix)) this.short.delete(k);
  }

  /** Api bound to a token (user access token or the server API key). */
  /** per-login device ids so each TV/phone is its own Jellyfin session (playback reporting, SyncPlay, remote control) */
  private devices = new Map<string, string>();
  bindDevice(token: string, deviceId: string): void {
    this.devices.set(token, deviceId);
  }

  api(token?: string, deviceId?: string): Api {
    const a = this.jf.createApi(this.cfg.jellyfinUrl, token, this.http);
    const dev = deviceId ?? (token ? this.devices.get(token) : undefined);
    if (dev) a.update({ deviceInfo: { name: 'evsiu Media', id: dev } });
    return a;
  }

  serverApi(): Api {
    return this.api(this.cfg.jellyfinApiKey);
  }

  authHeader(token?: string): string {
    return this.api(token).authorizationHeader;
  }

  /** users for the profile picker and sign-in (5 s: the picker → sign-in → home sequence asks once) */
  listUsers(): Promise<UserDto[]> {
    return this.cached('users', 5000, async () => this.markOpen(await this.listUsersNow()));
  }

  /** name → [open?, checked at]: whether a blank password signs in (an account whose password was removed behind Jellyfin's back still reports HasPassword) */
  private openProbe = new Map<string, [boolean, number]>();
  private async markOpen(users: UserDto[]): Promise<UserDto[]> {
    if (process.env.NODE_ENV === 'test' || process.env.KEEP_PASSWORDS === '1') return users;
    return Promise.all(
      users.map(async (u) => {
        if (!u.HasPassword || !u.Name) return u;
        if (knownPassword(u.Name) !== undefined) return { ...u, HasPassword: false };
        const hit = this.openProbe.get(u.Name);
        if (hit && Date.now() - hit[1] < (hit[0] ? 10 * 60_000 : 60_000)) return hit[0] ? { ...u, HasPassword: false } : u;
        let open = false;
        try {
          const r = await getAuthenticationApi(this.api(undefined, `${this.cfg.deviceId}-probe`)).authenticateUserByName({ authenticateUserByName: { Username: u.Name, Pw: '' } });
          open = !!r.data.AccessToken;
        } catch {
          open = false;
        }
        this.openProbe.set(u.Name, [open, Date.now()]);
        return open ? { ...u, HasPassword: false } : u;
      }),
    );
  }

  private async listUsersNow(): Promise<UserDto[]> {
    // Jellyfin's "hide this user from login screens" is about Jellyfin's own login page; evsiu Media has its own
    // profile picker (PIN-protected), so hidden users are listed unless PROFILES_SHOW_HIDDEN=false.
    if (this.cfg.jellyfinApiKey) {
      const showHidden = (process.env.PROFILES_SHOW_HIDDEN ?? 'true') !== 'false';
      return (await getUserApi(this.serverApi()).getUsers({ isDisabled: false, ...(showHidden ? {} : { isHidden: false }) })).data;
    }
    return (await getUserApi(this.api()).getPublicUsers()).data;
  }

  async login(username: string, password: string, deviceId?: string): Promise<{ token: string; user: UserDto }> {
    // one tap on a profile whose password the server holds (a home install's admin: Jellyfin 12 refuses an empty admin password)
    const pw = password === '' ? (knownPassword(username) ?? '') : password;
    const res = await getAuthenticationApi(this.api(undefined, deviceId)).authenticateUserByName({ authenticateUserByName: { Username: username, Pw: pw } });
    if (!res.data.AccessToken || !res.data.User) throw new Error('Jellyfin login failed');
    if (deviceId) this.bindDevice(res.data.AccessToken, deviceId);
    return { token: res.data.AccessToken, user: res.data.User };
  }

  resume(token: string, userId: string, limit = 20): Promise<BaseItemDto[]> {
    return this.inflight.run(`resume:${token}:${userId}:${limit}`, async () => {
      const r = await getLibraryApi(this.api(token)).getResumeItems({ userId, limit, mediaTypes: [MediaType.Video], fields: LIST_FIELDS, enableUserData: true, imageTypeLimit: 1 });
      // films and episodes of the catalogue only: a sports replay, a live TV recording or a channel keeps its place on its own page
      // (Edison, 12 Dec 2026: "continue watching ... should just be for movies and shows")
      return this.catalogOnly((r.data.Items ?? []).filter(isCatalogKind));
    });
  }

  /** `seriesId`: one show's own next episode, a part-way one included */
  nextUp(token: string, userId: string, limit = 20, seriesId?: string): Promise<BaseItemDto[]> {
    return this.inflight.run(`nextUp:${token}:${userId}:${limit}:${seriesId ?? ''}`, async () => {
      const r = await getShowApi(this.api(token)).getNextUp({ userId, limit, seriesId, fields: LIST_FIELDS, enableUserData: true, enableResumable: !!seriesId });
      return this.catalogOnly((r.data.Items ?? []).filter(isCatalogKind));
    });
  }

  favorites(token: string, userId: string): Promise<BaseItemDto[]> {
    return this.inflight.run(`favs:${token}:${userId}`, async () => {
      const r = await getLibraryApi(this.api(token)).getItems({ userId, isFavorite: true, recursive: true, includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Series], fields: LIST_FIELDS, enableUserData: true, sortBy: [ItemSortBy.DateCreated], sortOrder: [SortOrder.Descending] });
      return this.catalogOnly(r.data.Items ?? []);
    });
  }

  async items(token: string, userId: string, q: { parentId?: string; searchTerm?: string; genres?: string[]; years?: number[]; is4K?: boolean; kinds?: BaseItemKind[]; limit?: number; sortBy?: ItemSortBy[]; personIds?: string[]; ids?: string[] }): Promise<BaseItemDto[]> {
    const r = await getLibraryApi(this.api(token)).getItems({
      userId, recursive: true, parentId: q.parentId, searchTerm: q.searchTerm, genres: q.genres, years: q.years, is4K: q.is4K, personIds: q.personIds, ids: q.ids,
      includeItemTypes: q.kinds ?? [BaseItemKind.Movie, BaseItemKind.Series], limit: q.limit ?? 60, fields: LIST_FIELDS, enableUserData: true,
      sortBy: q.sortBy ?? [ItemSortBy.SortName], sortOrder: [SortOrder.Ascending],
    });
    // a library-wide list is the film / series catalogue; a read of one library (Sports) or of named ids is taken as asked
    return q.parentId || q.ids?.length ? r.data.Items ?? [] : this.catalogOnly(r.data.Items ?? []);
  }

  /**
   * The whole library a user can see (every movie and series, no cap): paged 500 at a time until the server's own TotalRecordCount is
   * reached, with the fields search needs (overview, genres, tags, studios, cast, tagline). Used to build the search index and by the coverage readout.
   */
  async libraryAll(token: string, userId: string, o: { pageSize?: number; maxItems?: number } = {}): Promise<{ items: BaseItemDto[]; total: number; pages: number; nonCatalog: number }> {
    const lib = getLibraryApi(this.api(token));
    const page = o.pageSize ?? 500;
    const items: BaseItemDto[] = [];
    let total = 0;
    let pages = 0;
    for (let start = 0; ; start += page) {
      const r = await lib.getItems({
        userId, recursive: true, includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Series], startIndex: start, limit: page, enableTotalRecordCount: true,
        fields: [ItemFields.Overview, ItemFields.Genres, ItemFields.ProviderIds, ItemFields.DateCreated, ItemFields.Tags, ItemFields.Studios, ItemFields.People, ItemFields.Taglines, ItemFields.OriginalTitle, ItemFields.Path, ItemFields.ProductionLocations],
        enableUserData: true, imageTypeLimit: 1, sortBy: [ItemSortBy.SortName], sortOrder: [SortOrder.Ascending],
      });
      pages++;
      const got = r.data.Items ?? [];
      total = r.data.TotalRecordCount ?? Math.max(total, start + got.length);
      items.push(...got);
      if (!got.length || start + got.length >= total || (o.maxItems && items.length >= o.maxItems)) break;
    }
    // the total is what Jellyfin counts; the items are the catalogue (recordings / sports left out, counted in nonCatalog)
    const kept = await this.catalogOnly(items);
    return { items: kept, total, pages, nonCatalog: items.length - kept.length };
  }

  /**
   * TMDB → Jellyfin index. 10.11's /Items has no AnyProviderIdEquals filter (it was removed), so we page through
   * everything with HasTmdbId=true + Fields=ProviderIds once and keep a map. Cheap: no images, no user data.
   */
  async tmdbIndex(): Promise<Map<string, IndexedItem[]>> {
    const map = new Map<string, IndexedItem[]>();
    const lib = getLibraryApi(this.serverApi());
    let start = 0;
    const page = 500;
    for (;;) {
      const r: { data: BaseItemDtoQueryResult } = await lib.getItems({
        recursive: true, hasTmdbId: true, includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Series], fields: [ItemFields.ProviderIds, ItemFields.Path],
        enableImages: false, enableUserData: false, startIndex: start, limit: page, enableTotalRecordCount: true,
      });
      for (const it of r.data.Items ?? []) {
        const tmdb = it.ProviderIds?.Tmdb ?? it.ProviderIds?.tmdb;
        // a fetched version of a film is not the film (Jellyfin may have looked it up, so it can carry the film's id)
        if (!tmdb || !it.Id || isVersionFile(it.Path)) continue;
        // one TMDB id can be several items (Seerr's 4K server imports into its own library)
        const key = `${it.Type === BaseItemKind.Series ? 'tv' : 'movie'}:${tmdb}`;
        map.set(key, [...(map.get(key) ?? []), { id: it.Id, path: it.Path ?? undefined }]);
      }
      start += page;
      if (!r.data.Items?.length || start >= (r.data.TotalRecordCount ?? 0)) break;
    }
    return map;
  }

  /** Fallback when the index misses: name + year search, then match provider ids. */
  async findByNameYear(token: string, userId: string, name: string, year: number | undefined, kind: 'movie' | 'tv', tmdbId?: number): Promise<BaseItemDto | undefined> {
    const items = await this.items(token, userId, { searchTerm: name, years: year ? [year - 1, year, year + 1] : undefined, kinds: [kind === 'tv' ? BaseItemKind.Series : BaseItemKind.Movie], limit: 10 });
    const it = pickByName(items, name, year, tmdbId);
    if (it?.Id && kind === 'movie' && !it.RunTimeTicks) await this.readNow(token, userId, it.Id);
    return it;
  }

  /**
   * A film Jellyfin has just listed has no length and no tracks yet: its scan reads the file, then looks the film up online, and only then
   * saves both. Asking for its playback info makes Jellyfin read the file at once, so it is playable (with its tracks) without that wait.
   */
  private readNow(token: string, userId: string, itemId: string): Promise<void> {
    return this.inflight.run(`read:${itemId}`, async () => {
      await getMediaInfoApi(this.api(token)).getPlaybackInfo({ itemId, userId }, { signal: AbortSignal.timeout(READ_NOW_MS) }).then(() => undefined, () => undefined);
    });
  }

  item(token: string, userId: string, itemId: string): Promise<BaseItemDto> {
    return this.inflight.run(`item:${token}:${userId}:${itemId}`, async () => {
      return (await getLibraryApi(this.api(token)).getItem({ itemId, userId })).data;
    });
  }

  /**
   * The detail item through a 30 s per-user cache: the title page, the dwell hint and Play ask for the same item within
   * seconds. Anything that changes the user's data for it (a progress report, mark watched) calls invalidateUser.
   */
  itemCached(token: string, userId: string, itemId: string, ms = 30_000): Promise<BaseItemDto> {
    return this.cached(`itemc:${userId}:${itemId}`, ms, () => this.item(token, userId, itemId));
  }

  /** any per-user read, cached 30 s and dropped with invalidateUser (seasons / episodes / search on the title page) */
  userCached<T>(userId: string, key: string, load: () => Promise<T>, ms = 30_000): Promise<T> {
    return this.cached(`itemc:${userId}:${key}`, ms, load);
  }

  /** the extras beside an item's file (deleted scenes, featurettes ...) */
  specialFeatures(token: string, userId: string, itemId: string): Promise<BaseItemDto[]> {
    return this.userCached(userId, `features:${itemId}`, async () => (await getLibraryApi(this.api(token)).getSpecialFeatures({ itemId, userId })).data);
  }

  invalidateUser(userId: string): void {
    this.invalidate(`itemc:${userId}:`);
  }

  async similar(token: string, userId: string, itemId: string): Promise<BaseItemDto[]> {
    return ((await getLibraryApi(this.api(token)).getSimilarItems({ itemId, userId, limit: 16, fields: LIST_FIELDS })).data.Items ?? []).filter((i) => !isVersionFile(i.Path));
  }

  async seasons(token: string, userId: string, seriesId: string): Promise<BaseItemDto[]> {
    return (await getShowApi(this.api(token)).getSeasons({ seriesId, userId, enableUserData: true })).data.Items ?? [];
  }

  async episodes(token: string, userId: string, seriesId: string, opts: { seasonId?: string; startItemId?: string; adjacentTo?: string; limit?: number } = {}): Promise<BaseItemDto[]> {
    return (await getShowApi(this.api(token)).getEpisodes({ seriesId, userId, seasonId: opts.seasonId, startItemId: opts.startItemId, adjacentTo: opts.adjacentTo, limit: opts.limit, fields: [ItemFields.Overview, ItemFields.MediaStreams], enableUserData: true })).data.Items ?? [];
  }

  async playbackInfo(token: string, userId: string, itemId: string, o: { live?: boolean; startSec?: number; audioIndex?: number; subtitleIndex?: number; caps: MediaCaps; maxBitrate?: number; mediaSourceId?: string; burnInSubtitles?: boolean; noDirectPlay?: boolean }): Promise<PlaybackInfoResponse> {
    const profile = deviceProfileFor(o.caps, o.maxBitrate, o.burnInSubtitles);
    // Live channels: Jellyfin only answers with HLS for a live source when a TS-segment HLS profile exists; with just the
    // fMP4 one (Apple, Chrome) it fell back to a progressive /stream URL that Safari/hls.js never play ("Reconnecting…").
    if (o.live) {
      profile.TranscodingProfiles = [
        { Container: 'ts', Type: 'Video', VideoCodec: 'h264', ...liveAudio(o.caps), Protocol: 'hls', Context: 'Streaming', MinSegments: 1, SegmentLength: 3, BreakOnNonKeyFrames: true, CopyTimestamps: false, EnableSubtitlesInManifest: false },
        ...(profile.TranscodingProfiles ?? []),
      ];
    }
    const r = await getMediaInfoApi(this.api(token)).getPostedPlaybackInfo({
      itemId,
      // Jellyfin only honours the audio/subtitle choice as QUERY parameters; the same fields in the body are ignored, so it
      // always picked the file's default track (Italian on a dual-audio episode)
      userId,
      audioStreamIndex: o.audioIndex,
      subtitleStreamIndex: o.subtitleIndex,
      mediaSourceId: o.mediaSourceId,
      startTimeTicks: o.startSec ? Math.round(o.startSec * 10_000_000) : undefined,
      playbackInfoDto: {
        UserId: userId,
        StartTimeTicks: o.startSec ? Math.round(o.startSec * 10_000_000) : undefined,
        AudioStreamIndex: o.audioIndex,
        SubtitleStreamIndex: o.subtitleIndex,
        MaxStreamingBitrate: profile.MaxStreamingBitrate,
        MediaSourceId: o.mediaSourceId,
        DeviceProfile: profile,
        // live TV is always served as HLS: a "direct stream" of a channel is one endless MPEG-TS the browser can't play
        // (the player sat on its spinner), while Jellyfin's HLS output starts in a few seconds
        EnableDirectPlay: !o.live && !o.noDirectPlay,
        EnableDirectStream: !o.live,
        EnableTranscoding: true,
        AllowVideoStreamCopy: true,
        AllowAudioStreamCopy: true,
        AutoOpenLiveStream: true,
      },
    });
    return r.data;
  }

  /** intro / credits segments (cached 10 min per item: they only change when the segment provider re-scans) */
  segments(token: string, itemId: string): Promise<MediaSegmentDto[]> {
    // no segment provider installed (intro-skipper plugin), or no answer: no skip buttons this time. Never remembered: one missed answer
    // took Skip Intro away for ten minutes
    return this.cached(`segments:${itemId}`, 10 * 60_000, async () => (await getMediaSegmentApi(this.api(token)).getItemSegments({ itemId })).data.Items ?? []).catch(() => []);
  }

  async report(token: string, event: 'start' | 'progress' | 'pause' | 'stop', p: { itemId: string; mediaSourceId: string; playSessionId: string; positionSec: number; audioIndex?: number; subtitleIndex?: number }): Promise<void> {
    const s = getSessionApi(this.api(token));
    // never undefined / null: Jellyfin treats a stop without a position as played to completion (and marks the title watched)
    if (!Number.isFinite(p.positionSec)) throw new Error(`playback ${event} without a position`);
    const PositionTicks = Math.max(0, Math.round(p.positionSec * 10_000_000));
    const base = { ItemId: p.itemId, MediaSourceId: p.mediaSourceId, PlaySessionId: p.playSessionId, PositionTicks };
    if (event === 'start') await s.reportPlaybackStart({ playbackStartInfo: { ...base, CanSeek: true, IsPaused: false, AudioStreamIndex: p.audioIndex, SubtitleStreamIndex: p.subtitleIndex } });
    else if (event === 'stop') await s.reportPlaybackStopped({ playbackStopInfo: base });
    else await s.reportPlaybackProgress({ playbackProgressInfo: { ...base, CanSeek: true, IsPaused: event === 'pause', AudioStreamIndex: p.audioIndex, SubtitleStreamIndex: p.subtitleIndex } });
  }

  /** ends a play's ffmpeg job (DELETE /Videos/ActiveEncodings) without a playback report, so the resume point is untouched */
  async stopEncoding(token: string, playSessionId: string): Promise<void> {
    const dev = this.devices.get(token) ?? this.cfg.deviceId;
    await this.http.delete(`${this.cfg.jellyfinUrl.replace(/\/$/, '')}/Videos/ActiveEncodings`, { params: { deviceId: dev, playSessionId }, headers: { Authorization: this.authHeader(token) }, timeout: 5000 });
  }

  /** keeps the play's transcode job alive (Jellyfin kills an HLS job after 60 s without a segment request or a ping) */
  async ping(token: string, playSessionId: string): Promise<void> {
    await getSessionApi(this.api(token)).pingPlaybackSession({ playSessionId });
  }

  async setFavorite(token: string, userId: string, itemId: string, on: boolean): Promise<void> {
    const ud = getUserDataApi(this.api(token));
    if (on) await ud.markFavoriteItem({ itemId, userId });
    else await ud.unmarkFavoriteItem({ itemId, userId });
  }

  async rate(token: string, userId: string, itemId: string, likes: boolean | null): Promise<void> {
    const ud = getUserDataApi(this.api(token));
    if (likes === null) await ud.deleteUserItemRating({ itemId, userId });
    else await ud.updateUserItemRating({ itemId, userId, likes });
  }

  async setPlayed(token: string, userId: string, itemId: string, played: boolean): Promise<void> {
    const ud = getUserDataApi(this.api(token));
    if (played) await ud.markPlayedItem({ itemId, userId });
    else await ud.markUnplayedItem({ itemId, userId });
  }

  async sessions(token: string, userId: string) {
    return (await getSessionApi(this.api(token)).getSessions({ controllableByUserId: userId, activeWithinSeconds: 960 })).data;
  }

  async remoteCommand(token: string, sessionId: string, command: PlaystateCommand, seekSec?: number): Promise<void> {
    await getSessionApi(this.api(token)).sendPlaystateCommand({ sessionId, command, seekPositionTicks: seekSec !== undefined ? Math.round(seekSec * 10_000_000) : undefined });
  }

  async remotePlay(token: string, sessionId: string, itemId: string, startSec?: number, mediaSourceId?: string): Promise<void> {
    await getSessionApi(this.api(token)).play({ sessionId, playCommand: PlayCommand.PlayNow, itemIds: [itemId], startPositionTicks: startSec ? Math.round(startSec * 10_000_000) : undefined, mediaSourceId });
  }

  syncPlay(token: string) {
    return getSyncPlayApi(this.api(token));
  }

  /**
   * Scan the movie or show libraries now (POST /Items/{libraryId}/Refresh on each matching library root). Real-time
   * monitoring does not see files appearing on an rclone FUSE mount, and the scheduled scan runs every 12 h, so after
   * Radarr/Sonarr import an on-demand title we ask for the scan instead of waiting.
   */
  /**
   * DELETE /Items/{itemId} with the server key (the ephemeral-library janitor, after the arr removed the files). A scan
   * alone doesn't drop items when a library folder ends up empty — Jellyfin's guard against an unmounted drive — so
   * deleted titles stayed "Ready" and failed to play (FFmpeg 254).
   */
  async deleteItem(itemId: string): Promise<void> {
    await getLibraryApi(this.serverApi()).deleteItem({ itemId });
  }

  async refreshLibraries(kind: 'movie' | 'tv'): Promise<number> {
    const folders = (await getLibraryStructureApi(this.serverApi()).getVirtualFolders()).data;
    const want = kind === 'movie' ? 'movies' : 'tvshows';
    const ids = folders.filter((f) => f.CollectionType === want && f.ItemId && !isVersionLibrary(f.Name)).map((f) => f.ItemId!);
    for (const itemId of ids) await getLibraryApi(this.serverApi()).refreshItem({ itemId, metadataRefreshMode: MetadataRefreshMode.Default, imageRefreshMode: MetadataRefreshMode.Default });
    return ids.length;
  }

  /**
   * List one version of a film (pipeline/cuts.ts): the video in `<root>/<folder>` gets a small library of its own, waited for until it is read.
   * One library for the whole folder failed on the first real server (26 Dec 2026): `root` holds every download no arr imports, Jellyfin read 34
   * old ones first and the version was not listed within the minute. Nor does Jellyfin pick up a path added to a library that exists.
   */
  async listVersion(root: string, folder: string, waitMs = 90_000): Promise<{ itemId: string; runtimeSec?: number } | undefined> {
    const api = getLibraryStructureApi(this.serverApi());
    const name = `${VERSION_LIBRARY} ${folder}`;
    const path = `${root}/${folder}`;
    await api.addVirtualFolder({
      name, collectionType: 'movies', paths: [path], refreshLibrary: false,
      addVirtualFolderDto: { LibraryOptions: { Enabled: true, EnableRealtimeMonitor: false, EnableInternetProviders: false, EnableChapterImageExtraction: false, ExtractChapterImagesDuringLibraryScan: false, EnableTrickplayImageExtraction: false, SaveLocalMetadata: false, PathInfos: [{ Path: path }],
        // read the file, look nothing up: EnableInternetProviders alone did not stop a real 12.4 from giving it the film's TMDB id
        TypeOptions: [BaseItemKind.Movie, BaseItemKind.Video].map((Type) => ({ Type, MetadataFetchers: [], MetadataFetcherOrder: [], ImageFetchers: [], ImageFetcherOrder: [] })) } },
    });
    // its item must be known as "not the catalogue" from the start
    this.nonCatalogCache = null;
    const end = Date.now() + waitMs;
    let parentId: string | undefined;
    let askedAt = 0;
    while (Date.now() < end) {
      parentId ??= (await api.getVirtualFolders()).data.find((f) => f.Name === name)?.ItemId ?? undefined;
      if (parentId) {
        // asked again now and then: a scan that was already running can swallow the first one
        if (Date.now() - askedAt > 20_000) {
          askedAt = Date.now();
          await getLibraryApi(this.serverApi()).refreshItem({ itemId: parentId, metadataRefreshMode: MetadataRefreshMode.Default, imageRefreshMode: MetadataRefreshMode.None });
        }
        const items = (await getLibraryApi(this.serverApi()).getItems({ parentId, recursive: true, includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Video], fields: [ItemFields.Path], limit: 20 })).data.Items ?? [];
        // listed before it was read: its length and tracks follow a moment later. Extras beside the film: the longest one is the film
        const it = items.filter((x) => x.Id && x.RunTimeTicks).sort((a, b) => b.RunTimeTicks! - a.RunTimeTicks!)[0];
        if (it) return { itemId: it.Id!, runtimeSec: it.RunTimeTicks! / 1e7 };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    return undefined;
  }

  /** take these versions' libraries away, or with `keep` every version's library but those (left by a restart in the middle of a fetch) */
  async unlistVersions(o: { folders: string[] } | { keep: string[] }): Promise<void> {
    const api = getLibraryStructureApi(this.serverApi());
    const has = (xs: string[], name: string) => xs.some((x) => name === `${VERSION_LIBRARY} ${x}`);
    const gone = (await api.getVirtualFolders()).data.map((f) => f.Name ?? '').filter((n) => isVersionLibrary(n) && ('keep' in o ? !has(o.keep, n) : has(o.folders, n)));
    for (const name of gone) await api.removeVirtualFolder({ name, refreshLibrary: false });
    if (gone.length) this.nonCatalogCache = null;
  }

  /** the last time anyone played an item, and whether someone has it open */
  async lastPlay(itemId: string): Promise<{ now: boolean; last: number | null }> {
    const [open, users] = await Promise.all([this.playingItemIds(), this.listUsers()]);
    const times = await Promise.all(users.filter((u) => u.Id).map((u) => this.userData(this.cfg.jellyfinApiKey ?? '', u.Id!, itemId).then((d) => Date.parse(d.LastPlayedDate ?? '') || 0)));
    return { now: open.has(itemId), last: Math.max(0, ...times) || null };
  }

  /**
   * The whole-server scan (POST /Library/Refresh). Jellyfin only makes an item for a library folder that had something in it at a full
   * scan, so on a fresh install the per-library refresh above cannot list the first film or show that lands in an empty library (seen on
   * a friend install, 10 Dec 2026: Radarr's own "Media/Updated" and refreshItem both did nothing until a full scan, which took 17 s).
   */
  async scanAllLibraries(): Promise<void> {
    await getLibraryApi(this.serverApi()).refreshLibrary();
  }

  /** one item's folder only (a new episode of a show already in the library shows up in seconds; a whole-library scan can take minutes) */
  async refreshSeries(itemId: string): Promise<void> {
    await getLibraryApi(this.serverApi()).refreshItem({ itemId, metadataRefreshMode: MetadataRefreshMode.Default, imageRefreshMode: MetadataRefreshMode.Default, replaceAllMetadata: false, replaceAllImages: false });
  }

  /** scan the Sports libraries now (a replay Sportarr just imported); real-time monitoring misses links onto the streamer's mount */
  async refreshSportsLibraries(): Promise<number> {
    const ids = await this.sportsLibraries();
    for (const itemId of ids) await getLibraryApi(this.serverApi()).refreshItem({ itemId, metadataRefreshMode: MetadataRefreshMode.Default, imageRefreshMode: MetadataRefreshMode.Default });
    return ids.length;
  }

  /**
   * list a file Sportarr just imported: refresh only its league's show (`<root>/<League>/Season N/file`), which lists a new
   * episode in seconds, where a whole Sports-library refresh walks every league. A league not in the library yet: the libraries.
   */
  async refreshSportsFolder(path: string): Promise<void> {
    const parts = path.split('/');
    const leagueDir = parts.length > 3 ? parts.slice(0, -2).join('/') : '';
    const leagueName = leagueDir.split('/').pop() ?? '';
    if (leagueDir) {
      for (const parentId of await this.sportsLibraries()) {
        const shows: BaseItemDto[] = (await getLibraryApi(this.serverApi()).getItems({ parentId, includeItemTypes: [BaseItemKind.Series], recursive: true, fields: [ItemFields.Path], limit: 500 }).catch(() => null))?.data.Items ?? [];
        const hit = shows.find((x) => x.Path === leagueDir) ?? shows.find((x) => x.Path?.split('/').pop() === leagueName);
        if (hit?.Id) return this.refreshSeries(hit.Id);
      }
    }
    await this.refreshSportsLibraries();
  }

  /** the item of a Sports library whose file is at `path` (Sportarr's path and Jellyfin's are the same mount), or null */
  async sportsItemByPath(token: string, userId: string, path: string): Promise<string | null> {
    const libs = await this.sportsLibraries();
    for (const parentId of libs) {
      const items = await this.items(token, userId, { parentId, kinds: [BaseItemKind.Episode, BaseItemKind.Movie, BaseItemKind.Video], limit: 5000, sortBy: [ItemSortBy.DateCreated] });
      // the same file name also counts: Sportarr and Jellyfin can see the media folder under different roots (/media vs /mnt/media)
      const name = path.split('/').pop();
      const hit = items.find((i) => i.Path === path) ?? items.find((i) => !!name && i.Path?.split('/').pop() === name);
      if (hit?.Id) return hit.Id;
    }
    return null;
  }

  /**
   * Every file in the Sports libraries (replays Sportarr imported, or files put there by hand), with the latest play by ANY Jellyfin user
   * (server key, read per user): what the janitor and Manage storage need. Sportarr's placeholders for future events (Virtual) are left out.
   */
  async sportsReplayFiles(): Promise<{ id: string; path: string; name: string; league: string; created: number | null; lastPlayed: number | null }[]> {
    const libs = await this.sportsLibraries();
    if (!libs.length) return [];
    const users = await this.listUsers();
    const by = new Map<string, { id: string; path: string; name: string; league: string; created: number | null; lastPlayed: number | null }>();
    const t = (s?: string | null) => {
      const v = s ? Date.parse(s) : NaN;
      return Number.isFinite(v) && v > 0 ? v : null;
    };
    for (const u of users) {
      if (!u.Id) continue;
      for (const parentId of libs) {
        const items = (await getLibraryApi(this.serverApi()).getItems({ userId: u.Id, parentId, recursive: true, includeItemTypes: [BaseItemKind.Episode, BaseItemKind.Movie, BaseItemKind.Video], fields: [ItemFields.Path, ItemFields.DateCreated], enableUserData: true, limit: 5000 })).data.Items ?? [];
        for (const it of items) {
          if (!it.Id || !it.Path || it.LocationType === 'Virtual') continue;
          const played = t(it.UserData?.LastPlayedDate);
          const prev = by.get(it.Id);
          if (prev) prev.lastPlayed = Math.max(prev.lastPlayed ?? 0, played ?? 0) || null;
          else by.set(it.Id, { id: it.Id, path: it.Path, name: it.Name ?? '', league: it.SeriesName ?? 'Sports', created: t(it.DateCreated), lastPlayed: played });
        }
      }
    }
    return [...by.values()];
  }

  /** item ids that any Jellyfin session is playing (or paused on) now, server key */
  async playingItemIds(): Promise<Set<string>> {
    const s = (await getSessionApi(this.serverApi()).getSessions({ activeWithinSeconds: 960 })).data;
    return new Set(s.map((x) => x.NowPlayingItem?.Id).filter((x): x is string => !!x));
  }

  private sportsLibCache: { at: number; ids: string[] } | null = null;
  /**
   * Libraries that hold real sports (Sportarr's imports): a library named like "Sports" or whose folder path contains
   * a "sports" segment (SPORTS_LIBRARIES=name1,name2 overrides). Genre tags are not used: scripted shows and
   * documentaries about sport (Ted Lasso, Drive to Survive…) carry the Sports genre too and are not events.
   */
  async sportsLibraries(): Promise<string[]> {
    if (this.sportsLibCache && Date.now() - this.sportsLibCache.at < 300_000) return this.sportsLibCache.ids;
    const folders = (await getLibraryStructureApi(this.serverApi()).getVirtualFolders()).data;
    const ids = folders
      .filter((f) => f.ItemId && isSportsFolder(f))
      .map((f) => f.ItemId!);
    this.sportsLibCache = { at: Date.now(), ids };
    return ids;
  }

  private nonCatalogCache: { at: number; roots: string[] } | null = null;
  /** the folders of the libraries that are not films / series (DVR recordings, sports), re-read every 5 min; [] when Jellyfin can't say */
  async nonCatalogRoots(): Promise<string[]> {
    if (this.nonCatalogCache && Date.now() - this.nonCatalogCache.at < 300_000) return this.nonCatalogCache.roots;
    const folders = await getLibraryStructureApi(this.serverApi()).getVirtualFolders().then((r) => r.data, () => null);
    if (!folders) return this.nonCatalogCache?.roots ?? [];
    const roots = folders.filter(isNonCatalogFolder).flatMap((f) => f.Locations ?? []).filter(Boolean);
    this.nonCatalogCache = { at: Date.now(), roots };
    return roots;
  }

  /** whether an item belongs to the film / series catalogue (not a recording, a sports item or a channel): only these are ledgered */
  async inCatalog(item: BaseItemDto): Promise<boolean> {
    if (!isCatalogKind(item)) return false;
    if (!item.Path) return true;
    if (isVersionFile(item.Path)) return false;
    const roots = await this.nonCatalogRoots().catch(() => [] as string[]);
    return !underAny(item.Path, roots);
  }

  /** the film / series catalogue only: drops recordings and sports items (see isNonCatalogFolder) */
  private async catalogOnly(items: BaseItemDto[]): Promise<BaseItemDto[]> {
    if (!items.some((i) => i.Path)) return items;
    const roots = await this.nonCatalogRoots().catch(() => [] as string[]);
    return items.filter((i) => !isVersionFile(i.Path) && !underAny(i.Path, roots));
  }

  /** "Remove from Continue Watching": reset the resume position. */
  async clearResume(token: string, userId: string, itemId: string): Promise<void> {
    await getUserDataApi(this.api(token)).updateItemUserData({ itemId, userId, updateUserItemDataDto: { PlaybackPositionTicks: 0 } });
  }

  // ---------- round 5: progress ledger ----------
  /** GET /UserItems/{itemId}/UserData */
  async userData(token: string, userId: string, itemId: string): Promise<UserItemDataDto> {
    return (await getUserDataApi(this.api(token)).getItemUserData({ itemId, userId })).data;
  }

  /** POST /UserItems/{itemId}/UserData — write the ledger's state into Jellyfin (every client then sees it) */
  async writeUserData(token: string, userId: string, itemId: string, d: UpdateUserItemDataDto): Promise<UserItemDataDto> {
    return (await getUserDataApi(this.api(token)).updateItemUserData({ itemId, userId, updateUserItemDataDto: d })).data;
  }

  /**
   * Who stopped each item since `sinceMs`, from Jellyfin's activity log ("<user> has finished playing <item> on <client>"): per item id,
   * how many stops came through this app ("evsiu Media") and how many through any other client. Server API key; undefined when the log
   * can't be read (the caller then keeps its old rule).
   */
  async playbackStops(sinceMs: number, limit = 2000): Promise<Map<string, { app: number; other: number }> | undefined> {
    if (!this.cfg.jellyfinApiKey) return undefined;
    try {
      const r = await this.http.get<{ Items?: { ItemId?: string | null; Type?: string; Name?: string }[] }>(`${this.cfg.jellyfinUrl.replace(/\/$/, '')}/System/ActivityLog/Entries`, {
        params: { minDate: new Date(sinceMs).toISOString(), hasUserId: true, limit }, headers: { Authorization: this.authHeader(this.cfg.jellyfinApiKey) }, timeout: 8000,
      });
      const out = new Map<string, { app: number; other: number }>();
      for (const e of r.data.Items ?? []) {
        if (!e.ItemId || !/PlaybackStopped$/.test(e.Type ?? '')) continue;
        const id = e.ItemId.replace(/-/g, '').toLowerCase();
        const c = out.get(id) ?? { app: 0, other: 0 };
        if (/ on evsiu Media$/.test(e.Name ?? '')) c.app++;
        else c.other++;
        out.set(id, c);
      }
      return out;
    } catch {
      return undefined;
    }
  }

  /** a user's resumable or played movies/episodes (ledger import on login) */
  async progressItems(token: string, userId: string, filter: 'resumable' | 'played', limit = 2000): Promise<BaseItemDto[]> {
    const r = await getLibraryApi(this.api(token)).getItems({
      userId, recursive: true, includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Episode], filters: [filter === 'resumable' ? ItemFilter.IsResumable : ItemFilter.IsPlayed],
      fields: [ItemFields.ProviderIds, ItemFields.Path], enableUserData: true, enableImages: false, limit, sortBy: [ItemSortBy.DatePlayed], sortOrder: [SortOrder.Descending],
    });
    // the ledger holds the catalogue only: sports replays and recordings keep Jellyfin's own marks
    return this.catalogOnly(r.data.Items ?? []);
  }

  /** provider ids for a set of items (series of the episodes above) */
  async providerIds(token: string, userId: string, ids: string[]): Promise<Map<string, { tmdb?: number; tvdb?: number; name?: string }>> {
    const out = new Map<string, { tmdb?: number; tvdb?: number; name?: string }>();
    for (let i = 0; i < ids.length; i += 100) {
      const r = await getLibraryApi(this.api(token)).getItems({ userId, ids: ids.slice(i, i + 100), fields: [ItemFields.ProviderIds], enableImages: false, enableUserData: false });
      for (const it of r.data.Items ?? []) if (it.Id) out.set(it.Id, { tmdb: Number(it.ProviderIds?.Tmdb ?? 0) || undefined, tvdb: Number(it.ProviderIds?.Tvdb ?? 0) || undefined, name: it.Name ?? undefined });
    }
    return out;
  }

  /** the episode S/E of a series (after a re-import every episode has a new id) */
  async episodeBySE(token: string, userId: string, seriesId: string, season: number, episode: number): Promise<BaseItemDto | undefined> {
    const eps = await this.episodes(token, userId, seriesId);
    return eps.find((e) => (e.ParentIndexNumber ?? 1) === season && e.IndexNumber === episode);
  }

  /** items with their media sources (path, size, bitrate, container) — head store candidates */
  async mediaSources(token: string, userId: string, ids: string[]): Promise<BaseItemDto[]> {
    if (!ids.length) return [];
    const r = await getLibraryApi(this.api(token)).getItems({ userId, ids, fields: [ItemFields.MediaSources], enableImages: false, enableUserData: false });
    return r.data.Items ?? [];
  }

  // ---------- round 5: profiles (server API key; Jellyfin admin API) ----------
  async getUser(userId: string): Promise<UserDto> {
    return (await getUserApi(this.serverApi()).getUserById({ userId })).data;
  }
  /** POST /Users/New */
  async createUser(name: string, password: string): Promise<UserDto> {
    this.invalidate('users');
    return (await getUserApi(this.serverApi()).createUserByName({ createUserByName: { Name: name, Password: password } })).data;
  }
  /** POST /Users?userId= (10.11; full DTO; used for renames) */
  async updateUser(userId: string, dto: UserDto): Promise<void> {
    this.invalidate('users');
    await getUserApi(this.serverApi()).updateUser({ userId, userDto: dto });
  }
  /** POST /Users/{userId}/Policy */
  async updatePolicy(userId: string, policy: UserPolicy): Promise<void> {
    this.invalidate('users');
    await getUserApi(this.serverApi()).updateUserPolicy({ userId, userPolicy: policy });
  }
  /** POST /Users/Password?userId= — an admin may set it without the current one; null resets it (no PIN) */
  /** `asToken`: an administrator's own access token (Jellyfin accepts the reset from a signed-in admin where the server API key gets a 400) */
  async setPassword(userId: string, password: string | null, asToken?: string): Promise<void> {
    this.invalidate('users');
    const api = getUserApi(asToken ? this.api(asToken) : this.serverApi());
    if (password !== null) return void (await api.updateUserPassword({ userId, updateUserPassword: { NewPw: password, ResetPassword: false } }));
    // clearing: Jellyfin versions disagree on what an API-key caller may send, so try the accepted shapes in turn
    const shapes = [{ ResetPassword: true }, { CurrentPw: '', NewPw: '', ResetPassword: true }, { NewPw: '', ResetPassword: false }, { CurrentPw: '', NewPw: '' }];
    const errs: string[] = [];
    for (const updateUserPassword of shapes) {
      try {
        await api.updateUserPassword({ userId, updateUserPassword });
        return;
      } catch (e) {
        const r = (e as { response?: { status?: number; data?: unknown } }).response;
        errs.push(`${r?.status ?? ''} ${typeof r?.data === 'string' ? r.data : JSON.stringify(r?.data ?? (e as Error).message)}`.slice(0, 70));
      }
    }
    throw new Error(errs.join(' / '));
  }

  /** The signed-in user removes their own password, proving it with the one they just typed (the BFF never keeps it). */
  async clearOwnPassword(userId: string, token: string, currentPw: string): Promise<void> {
    this.invalidate('users');
    await getUserApi(this.api(token)).updateUserPassword({ userId, updateUserPassword: { CurrentPw: currentPw, NewPw: '', ResetPassword: false } });
  }
  /** DELETE /Users/{userId} */
  async deleteUser(userId: string): Promise<void> {
    this.invalidate('users');
    await getUserApi(this.serverApi()).deleteUser({ userId });
  }
  /** POST /UserImage?userId= — Jellyfin reads the request body as base64 image data */
  async setUserImage(userId: string, png: Buffer): Promise<void> {
    this.invalidate('users');
    await getImageApi(this.serverApi()).postUserImage({ userId, body: png.toString('base64') as unknown as File }, { headers: { 'Content-Type': 'image/png' } });
  }

  // ---------- round 5: Live TV ----------
  liveTv(token: string) {
    return getLiveTvApi(this.api(token));
  }
  /** POST /LiveStreams/Close */
  async closeLiveStream(token: string, liveStreamId: string): Promise<void> {
    await getMediaInfoApi(this.api(token)).closeLiveStream({ liveStreamId });
  }
}

/**
 * The password of a profile the server signs in for, so it stays one tap: the home installer's Jellyfin admin
 * (JELLYFIN_ADMIN_USER / JELLYFIN_ADMIN_PASSWORD, generated by install.sh). Jellyfin 12 refuses an empty password for an
 * administrator, so that one can't be opened like the others. Unset (the main NAS stack): undefined for everyone.
 */
export function knownPassword(name: string): string | undefined {
  const user = process.env.JELLYFIN_ADMIN_USER;
  const pw = process.env.JELLYFIN_ADMIN_PASSWORD;
  return user && pw && user.toLowerCase() === name.toLowerCase() ? pw : undefined;
}
