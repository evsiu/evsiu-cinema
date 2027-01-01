// LiveCatalog: the BFF's brain. Merges Jellyfin (what is on the NAS, users, playback) with Seerr (all of TMDB,
// discovery, requests) into the evsiu domain model, so the browser never talks to either directly.
import { readableSoon } from '../playback/mountio';
import { LandingScan } from '../pipeline/landing-scan';
import type { TrackEdit } from '../playback/fmp4';
import { rankRelatedScored, RELATED_VOTE_FLOOR, type RelatedHit } from '../../../shared/catalog/related';
import { candKey, ledgerSeeds, pickSeeds, rankPicks, type TasteSeed } from '../../../shared/catalog/picks';
import { BRANDS, seasonShelfCollections } from '../../../shared/catalog/brands';
import { rowCountVia, TileKeeper } from './tile-keeper';
import { dayKey, daysUntilWindowOpens, localDay, type CollectionDef } from '../../../shared/catalog/collections';
import { relayPath } from '../live/livehls';
import { createHash, randomBytes } from 'node:crypto';
import { extraVideos, withSeasonVideos, personFacts, titleFacts } from '../../../shared/facts';
import { langCode, ORIGINAL_AUDIO } from '../../../shared/title-prefs';
import { baseLang, resolveWant, trailerWant, type TrailerLangSettings } from '../../../shared/trailer-lang';
import { trackVariant } from '../../../shared/langdetect';
import { SwrCache, TTL } from '../../../shared/swr';
import { limiter } from '../../../shared/catalog/plan';
import { resolveNext } from '../../../shared/next-episode';
import { decideNext, epRef } from '../../../shared/up-next-rules';
import { resumeStart, ticksToSec } from '../../../shared/resume';
import { Prewarmer, type PrewarmReason, type PrewarmResult } from '../../../shared/prewarm';
import { convertedMbps, ThroughputEstimator } from '../../../shared/quality/smartstart';
import { audioTracksFromStreams, distinctAudioTracks, hlsCarryOf, lang2, pickAudioTrack } from '../../../shared/quality/audio';
import { vfsCacheConfigFromEnv, vfsCachedBytes } from '../playback/vfscache';
import type { IndexEntry } from '../../../shared/search/local-index';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { API, prepareEventFrom, type FaultBody, type PrepareCancelResult, type PositionInfo, type ReportBody, type StatusResponse } from '../../../shared/api';
import { availabilityFromSeerr } from '../../../shared/availability';
import { allowedForProfile, applyFilters, certLevel, isOnNas } from '../../../shared/filters';
import { GENRES, genreById, jellyfinGenreNames } from '../../../shared/genres';
import { dropDismissed, filterRowsForProfile, mergeDismissed, myListRow, organizeRows, pickHero, readyRow } from '../../../shared/rows';
import { upNextRow, withoutKnownShows } from '../../../shared/upnext';
import { correctQuery } from '../../../shared/search/fuzzy';
import { titleKey } from '../../../shared/search/text';
import { Spelling } from './spelling';
import { discoverParams, discoverParamsFromQuery } from '../../../shared/search/discover';
import { parseQuery } from '../../../shared/search/parse';
import { personScore, rankAndGroup } from '../../../shared/search/rank';
import { classifyCredit, dateCredit, isNonFiction, knownFor as knownForCredits, labelOfDepartment, mergeSameRole, pickTitleCrew, posthumousClass, sortCredits, summarizePerson, type CreditClass } from '../../../shared/people';
import { maybeShortSeriesLead, tmdbCombinedCredits } from '../upstream/tmdb-credits';
import type {
  Availability, BrowseFilters, BrowseResult, Credit, Episode, Genre, RemoteCommand, RemoteDevice, ServicePage, WatchGroup, HomeData, LiveChannel, LiveInfo, PlaybackSession, Person, PersonCollaborator, PersonCredit, Profile, Rating, Row, RowItem, SearchResults, Season,
  SportsEvent, TitleCut, TitleDetail, TitleFacts, TitleKind, TitleSummary, TitleExtra, TitleSpecials, TitleVideo, TrailerRef,
} from '../../../shared/types';
import type { Config } from '../config';
import { JellyfinAdapter, resolveCaps, type ClientCaps } from '../upstream/jellyfin';
import { TmdbIndex } from './tmdbindex';
import { Findable, textSearchable } from './findable';
import { Warmer, warmConfigFromEnv, type WarmStatus } from '../playback/warm';
import { loadSecret } from '../security/security';
import { PlayTokenStore, SessionStore } from '../security/sessions';
import { PrewarmLedger } from '../playback/prewarm-ledger';
import type { ClientClass } from '../../../shared/quality/caps';
import { planRenditions } from '../playback/renditionplan';
import { fileAudioSpec, type AudioCodec, type AudioRendition } from '../playback/audiohls';
import { fileSubSpec, SUP_CODECS, WINDOW_CODECS } from '../playback/subwindow';
import { plannedTranslations, translationSource } from '../../../shared/subs/translated';
import { hasOwnSubtitles, onlineLanguages, onlineTrack, soundTrack } from '../../../shared/subs/online';
import { speechLang } from '../../../shared/subs/speech';
import type { SpeechSubs } from '../playback/speechsubs';
import { translationOn } from '../playback/subtranslate';
import { baseTitleId, CUT_IDS, cutLabel, cutOfRelease, parseCutId, THEATRICAL, type CutId } from '../../../shared/cuts';
import type { HedgeQuery } from '../pipeline/hedged-search';
import type { CutFilm, Cuts } from '../pipeline/cuts';
import { matchSpecials, specialName, type LibrarySpecial, type Specials } from '../pipeline/specials';
import { isOut } from '../../../shared/release';
import { COMPANION_BASE, companionLabel, wantedLanguages, type CompanionTarget, type Companions } from '../pipeline/companions';
import { lacksLanguage } from '../../../shared/other-copy';
import type { SubReqState, SubTarget, SubtitleRequests } from '../pipeline/subrequests';
import { allowBaseLayerCopy, baseLayerRange, describeQualityPath, planFromJellyfin, planPlayback } from '../../../shared/quality/path';
import { allowedRanges, liveDolby, nativeDirectOk } from '../../../shared/quality/profile';
import {
  creditsFromJellyfin, episodeFrom, fromJellyfin, fromSeerr, jfImg, parsePersonId, parseTitleId, pickTrailer, type TrailerVideo, profileFrom, segmentsFrom, tmdbImg, tmdbPersonId,
  tmdbTitleId, tracksFrom, sourceInfoFrom, noQualityBadges,
} from './map';
import { candidateFromSeerr, CERT_BUDGET_MS, MergedCatalog, type PlanBounds, type SeerrMedia } from './merged';
import { classifySeasonal, CollectionsService, ROW_SNAPSHOT_NS, type RowStore } from './collections';
import { SearchService, tmdbDiscoverParams } from './search-service';
import { libraryView, pageFromLegacy } from '../../../shared/search/page';
import { Wikidata } from '../upstream/wikidata';
import { TmdbClient } from '../upstream/tmdb';
import { Awards } from './awards';
import { McuPhases, PHASE_NAMES } from './mcu-phases';
import { THEMES, themesInSeason } from '../../../shared/search/themes';
import type { AppStats, CatalogCoverage, SearchPage, SearchQuery, ThemeList } from '../../../shared/types';
import { Reach, STEADY_DAILY, type ReachKind, type ReachTitle } from './reach';
import type { GapBook } from './gaps';
import { TmdbLogos } from '../images/logos';
import { envNum, Snapshots, within, withTimeout, type SnapshotValue } from '../speed';
import { span } from '../trace';
import { EpisodeGetter, episodeGetConfigFromEnv, parseTmdbEpisode, resolveEpisode, startEpisodeIdFor, type EpisodeState, type SonarrEpisode } from '../pipeline/episodeget';
import { EpisodeOrder, mayRun, tmdbPlace, type EpPair, type TmdbPlace } from '../pipeline/episode-order';
import { ArrTruth, type TruthIndex } from '../arr/arrtruth';
import { episodeDateDoubtful, episodeGate, isUnreleased, tmdbFacts, tmdbUnreleased, unreleasedFrom, type FilmVerdict, type SonarrEpisodeDates } from '../../../shared/release-gate';
import { sharedReleaseBook } from '../arr/release-book';
import { Researcher, queueRowFailed, researchConfigFromEnv } from '../pipeline/research';
import { Coalescer } from '../pipeline/prepare-gate';
import { COPIES_BROKEN_RUNG, DeadReleaseMemory, ReleasePrefilter, TAKEN_DOWN_RUNG, prefilterConfigFromEnv, type PrefilterRequest } from '../pipeline/release-prefilter';
import { GrabFollower, followConfigFromEnv } from '../pipeline/grab-follow';
import { NotFoundBook, ladderConfigFromEnv } from '../pipeline/search-ladder';
import { AltMountQueue } from '../pipeline/altmount-queue';
import { ResumePinner, resumePinConfigFromEnv } from '../playback/resume-pin';
import { AltMountWatcher, StageMachine, prewarmHead, prewarmPlan, StatusWaiters, altMountWatchConfigFromEnv, arrEventsConfigFromEnv, restartGuard, type HookEvent } from '../arr/arr-events';
import { envNumber } from '../envparse';
import { ReleaseLedger, ledgerConfigFromEnv } from '../pipeline/release-ledger';
import { arrCall } from '../arr/arrhttp';
import { RESOLVE_REASONS, type ResolveOutcome, type ResolveAhead, type ResolveReason } from '../pipeline/resolve-ahead';
import { isJapaneseAnime } from '../pipeline/release-rank';
import { WantedList } from '../pipeline/wanted';
import { pathTail } from '../pipeline/verify';
import type { ProvenStore } from '../pipeline/proven';
import { lstat, mkdir, readFile, readlink, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withMeta } from './profiles';
import type { PageRow } from '../../../shared/catalog/plan';
import { ATTRIBUTION, CATEGORIES, serviceById, type ServiceId } from '../../../shared/catalog/services';
import { SeerrClient, type SeerrMediaInfo, type SeerrPage, type SeerrMovieDetails, type SeerrSeason, type SeerrTvDetails, type SeerrCredit, type SeerrMovieResult, type SeerrResult, type SeerrTvResult, type SeerrWatchlistItem, type SeerrError, type SeerrRequest } from '../upstream/seerr';
import { StateDb } from '../state';
import { HttpError } from '../errors';
import { lang3 } from '../../../shared/lang-codes';
import { createHeadStore, HeadStore, PlaybackInfoCache, type HeadCandidate, type HeadReason } from '../playback/headstore';
import { LiveTvService } from '../live/livetv';
import { guideDiskCopy } from '../live/guidedisk';
import type { PlaybackInfoResponse, UserDto } from '../upstream/jellyfin';
import { multiAudioGate, transcodeChannels, retargetInfo, retargetTranscodeUrl, TranscodePrestarter } from '../playback/play-latency';
import type { MediaCaps } from '../../../shared/quality/caps';
import { awayLimit } from '../../../shared/quality/away';
import { ProgressService, type PlayMeta, type ReportOutcome } from './progress';
import { episodeKeys, keepEntriesHold, cutKey, movieKey, parseCutKey, parseKey, resumable, rowActivity, rowProgress, titleKeyOf, type KeepEntry, type LedgerRow, type ShowPlace } from '../../../shared/ledger';
import { flagOffSwitch, flagOn } from '../flags';
import { CHANNEL_DOWN_MESSAGE, ChannelHealth, hideCheckedChannels, hideUnplayable, markDeadChannels, markVpnChannels, offAirMessage } from '../../../shared/channel-health';
import { keepJustListed, type IndexedItem } from './tmdbindex';
import { LadderPlays } from '../playback/ladder';
import { TranscodeKeepAlive } from '../playback/keepalive';
import { logDeviceCaps } from '../playback/devicecaps';

export interface Session {
  id: string;
  token: string;
  userId: string;
  profile: Profile;
  seerrUserId?: number;
  username: string;
  deviceId?: string;
  /** last client-link estimate through the stream proxy (Mbps) */
  throughput?: ThroughputEstimator;
  createdAt?: number;
  lastSeen?: number;
  /** the device's capabilities from its last play (PlaybackInfo pre-computation on dwell) */
  lastCaps?: MediaCaps;
  /** this session talks to us from outside the home network (remote bitrate cap) */
  remote?: boolean;
  /** last 2FA verification (admin actions need one within 12 h) */
  mfaAt?: number;
  ip?: string;
  /** Jellyfin user setting "Preferred audio language" (ISO 639-2), first in the audio-track choice */
  audioLanguage?: string;
}

export interface PlayToken {
  sid: string;
  itemId: string;
  playSessionId: string;
  /** client-link throughput through the stream proxy for this play only */
  est: ThroughputEstimator;
  /** head store entry for this file (RAM head/tail splice) */
  head?: string;
  /** live TV direct path: the channel's own HLS URL, relayed by /api/livehls (no Jellyfin transcode) */
  liveUrl?: string;
  liveName?: string;
  /** a muted live tile preview (the Live strip): not a screen, resolved at a tile-sized rendition (server/src/live/livestart.ts PREVIEW_MAX_BW) */
  livePreview?: boolean;
  /** Settings → Streaming quality at a fixed step: the live master playlist keeps only renditions within it (server/src/live/streamrank.ts capMaster) */
  liveCap?: { maxHeight: number; maxBw: number };
  /** live rewind (server/src/live/rewind.ts): the relay keeps this play's rendition on disk so it can be scrubbed far back. Full-quality home
   *  plays only: a remote play keeps the channel's own ladder (its quality steps down with the link) */
  liveRewind?: boolean;
  /** the device plays HEVC live (the Fire TV / Android TV app): the kept rendition may be the channel's 4K HEVC one */
  liveHevcOk?: boolean;
  /** the Dolby sound this device plays (live/rewind.ts masterForSound) */
  liveSound?: { ac3: boolean; eac3: boolean };
  /** gapless audio: every language as its own rendition next to Jellyfin's video (server/src/playback/audiohls.ts); memory only */
  multi?: MultiAudio;
  /** a converted picture whose player may be offered lower qualities beside it (server/src/playback/ladder.ts) */
  ladder?: boolean;
  /** A/V sync: the edit lists of Jellyfin's fMP4 init for this play (fmp4.ts trackEdits), baked into every piece; memory only */
  av?: { edits?: TrackEdit[]; initUrl?: string; kind?: 'fmp4' | 'ts'; /** a piece's layout changed half-way while streaming: send this play's pieces buffered */ noStream?: boolean; /** pieces waiting for the player's init to teach the layout */ onLearn?: (() => void)[]; /** the last picture piece asked for (a jump: see app.ts jumpStuckMs) */ lastPiece?: number };
  /** fast text subtitles (playback/subwindow.ts): the file as the BFF reads it, and each Jellyfin subtitle index's stream inside it ('s:N') */
  subs?: { file: string; map: Record<number, string> };
  /** translated subtitles (playback/subtranslate.ts): the real track they're made from (its window spec inside the file, its external
   *  file, or its full Jellyfin URL), its language, and each translated track's target language */
  trans?: { from: number; fromLang?: string; spec?: string; path?: string; url?: string; lang: Record<number, string> };
  /** subtitles made from the sound (playback/speechsubs.ts): the file, the sound track being heard, its language and the model's name for it */
  sound?: { file: string; spec: string; code: string; lang: string };
  /** this play was told once that its lines are made from the sound; the subtitle sites were waited for once; memory only */
  soundSaid?: boolean;
  soundWaited?: boolean;
}

export interface MultiAudio {
  /** the file as the BFF can read it (same path Jellyfin has) */
  file: string;
  durationSec: number;
  renditions: AudioRendition[];
  selected: number;
  /** Jellyfin's own master for this play: path + query */
  jfPath: string;
  jfQuery: string;
  /** track ids of the audio inside Jellyfin's video segments (learned from the init segment, then cut out of every segment) */
  audioIds?: Set<number>;
  /** channels of the BFF's renditions: what Jellyfin's transcode would have put out (2, or up to 6), never more than the track has */
  channels?: number;
  /** codec of the BFF's renditions (the device's transcode target: E-AC-3 / Dolby Digital where it passes through, else AAC) */
  codec?: AudioCodec;
}

/** the live fields of a play token: a restart (deploy, friend's auto-update) must not cut a live channel that is playing */
type LivePart = Pick<PlayToken, 'liveUrl' | 'liveName' | 'livePreview' | 'liveCap' | 'liveRewind' | 'liveHevcOk' | 'liveSound'>;

/** the parts of a play token a restart must keep: the live channel it plays (from issue), and what was learned after issue
 *  (audioIds / A/V edits are re-learned from the init segment) */
export function playExtraOf(t: Pick<PlayToken, 'multi' | 'subs' | 'ladder' | 'trans' | 'sound'> & LivePart): { multi?: Omit<MultiAudio, 'audioIds'>; subs?: PlayToken['subs']; ladder?: boolean; trans?: PlayToken['trans']; sound?: PlayToken['sound']; live?: LivePart } {
  const multi = t.multi ? (({ audioIds: _ids, ...rest }) => rest)(t.multi) : undefined;
  const live: LivePart | undefined = t.liveUrl
    ? { liveUrl: t.liveUrl, ...(t.liveName ? { liveName: t.liveName } : {}), ...(t.livePreview ? { livePreview: true } : {}), ...(t.liveCap ? { liveCap: t.liveCap } : {}), ...(t.liveRewind ? { liveRewind: true } : {}), ...(t.liveHevcOk ? { liveHevcOk: true } : {}), ...(t.liveSound ? { liveSound: t.liveSound } : {}) }
    : undefined;
  return { ...(multi ? { multi } : {}), ...(t.subs ? { subs: t.subs } : {}), ...(t.ladder ? { ladder: true } : {}), ...(t.trans ? { trans: t.trans } : {}), ...(t.sound ? { sound: t.sound } : {}), ...(live ? { live } : {}) };
}

/** a play request's Streaming quality step as the live relay's rendition cap; anything malformed is no cap (full quality) */
export function liveCapOf(c: PlayOptions['qualityCap'] | undefined): Pick<PlayToken, 'liveCap'> {
  const h = Number(c?.maxHeight);
  const m = Number(c?.maxMbps);
  return Number.isFinite(h) && h >= 144 && Number.isFinite(m) && m > 0 ? { liveCap: { maxHeight: Math.round(h), maxBw: Math.round(m * 1e6) } } : {};
}

export function playExtraFrom(extra: string | undefined): Pick<PlayToken, 'multi' | 'subs' | 'ladder' | 'trans' | 'sound'> & LivePart {
  if (!extra) return {};
  try {
    const x = JSON.parse(extra) as ReturnType<typeof playExtraOf>;
    const l = x.live;
    const cap = l?.liveCap;
    const live: LivePart = l && typeof l.liveUrl === 'string' && /^https?:\/\//.test(l.liveUrl)
      ? {
          liveUrl: l.liveUrl,
          ...(typeof l.liveName === 'string' ? { liveName: l.liveName } : {}),
          ...(l.livePreview === true ? { livePreview: true } : {}),
          ...(cap && Number.isFinite(cap.maxHeight) && Number.isFinite(cap.maxBw) ? { liveCap: { maxHeight: cap.maxHeight, maxBw: cap.maxBw } } : {}),
          ...(l.liveRewind === true ? { liveRewind: true } : {}),
          ...(l.liveHevcOk === true ? { liveHevcOk: true } : {}),
          ...(l.liveSound && typeof l.liveSound === 'object' ? { liveSound: { ac3: l.liveSound.ac3 === true, eac3: l.liveSound.eac3 === true } } : {}),
        }
      : {};
    return { ...(x.multi && Array.isArray(x.multi.renditions) ? { multi: x.multi } : {}), ...(x.subs && typeof x.subs.file === 'string' ? { subs: x.subs } : {}), ...(x.ladder === true ? { ladder: true } : {}), ...(x.trans && typeof x.trans.lang === 'object' ? { trans: x.trans } : {}), ...(x.sound && typeof x.sound.file === 'string' && /^a:\d+$/.test(x.sound.spec) ? { sound: x.sound } : {}), ...live };
  } catch {
    return {};
  }
}

export interface PlayOptions {
  /** with `download`: the TV app's saver stores the file itself (it writes to disk as it reads and carries on by byte range), when the device
   *  plays it as it is: every sound track and subtitle of the file stays in the copy and nothing is remuxed */
  wholeFile?: boolean;
  /** set by the server only (app.ts, from the user agent): the request comes from the Fire TV / Android TV app, whose native player (Media3)
   *  decodes HEVC in MPEG-TS HLS, so a live channel's 4K HEVC source may be played there */
  nativeTv?: boolean;
  episodeId?: string;
  startSec?: number;
  audioIndex?: number;
  /** the profile's / title's audio language (ISO 639-1); the best track in it is chosen when no audioIndex is given.
   *  'orig' = the title's original language (TMDB original_language; the file's default track when TMDB doesn't say) */
  audioLang?: string;
  /** the profile's / title's subtitle language: a language the title has no real track in gets a translated one (any language in the world) */
  subtitleLang?: string;
  subtitleIndex?: number;
  /** explicit choice: burn the selected subtitle into the picture (re-encodes video) */
  burnInSubtitles?: boolean;
  caps?: ClientCaps;
  clientClass?: ClientClass;
  extra?: string;
  maxBitrateMbps?: number;
  /** Settings → Streaming quality at a fixed step (shared/quality/caps.ts): a live channel's renditions are trimmed to it */
  qualityCap?: { maxHeight: number; maxMbps: number };
  /** Settings → Streaming quality = Original: the file as it is, so the remote bitrate cap is not applied (the person chose it) */
  original?: boolean;
  /** client link estimate (passive sampling / small probe) */
  rClientMbps?: number;
  /** the line to this server as the device measured it with a real transfer (never a guess): shared/quality/away.ts */
  lineMbps?: number;
  /** the last session failed to decode (or the device has no HEVC): live channels must not be an HEVC-only source */
  avc?: boolean;
  /** the client's player hit a damaged spot in the direct-played file: Jellyfin remuxes it to HLS (ffmpeg reads past what the
   *  device's demuxer stops at); video and audio are still copied where the device plays them */
  noDirect?: boolean;
  /** round 11: a muted trailer preview (with extra: 'trailer') — never counts as a screen against the stream limit */
  preview?: boolean;
  /** a download for offline use (server/src/catalog/downloads.ts): starts at 0, writes no progress, takes no screen, no pre-buffer */
  download?: boolean;
  /** a measurement script, not a person watching: the play gets its read-ahead but no whole-title fill and does not count as
   *  "watched" for the integrity check, so test plays don't pull whole films over the home internet line (T-Mobile, 10 Dec) */
  probe?: boolean;
  /** a browser driven by a script, or a device switched to test plays (web/src/data/live/LiveSource.ts): like `probe`, it never moves a
   *  saved place. TRACK_AUTOMATED=on (the test stack) records such plays like anyone's */
  automated?: boolean;
}

/** what a page shows of a saved place: the ledger's, or undefined when Jellyfin's copy is newer (another app) or there is none (ProgressService.beforePlay's rule) */
function ledgerUser(r: LedgerRow | undefined, ud: BaseItemDto['UserData'] | undefined): { progress?: number; positionSec?: number; played: boolean } | undefined {
  if (!r) return undefined;
  const jfHasPlace = (ud?.PlaybackPositionTicks ?? 0) > 0 || !!ud?.Played;
  if (jfHasPlace && (Date.parse(ud?.LastPlayedDate ?? '') || 0) > r.updatedAt + 5000) return undefined;
  const on = resumable({ ...r, hidden: false });
  return { progress: on ? rowProgress(r) : undefined, positionSec: on ? r.positionSec : undefined, played: r.played };
}

export { HttpError };

/** per-rail coverage numbers the last build of a page recorded (GET /api/diag/catalog-coverage) */
export interface RailStat { id: string; title: string; returned: number; planned: number; eligible: number; cap: number | null; dropped: { reason: string; count: number }[]; hidden: boolean; seeAll: string | null; sample: string[] }

/** every rail that can hold more than it shows links to the full list ("See all"): the Browse page pages through all of it */
export function seeAllFor(id: string, tag: string, service?: string): string | undefined {
  const kind = tag === 'kind:movie' ? '&kind=movie' : tag === 'kind:show' ? '&kind=show' : '';
  // on a service page every list is that service's: "See all" must not widen to every title
  const svc = service ? `&service=${encodeURIComponent(service)}` : '';
  if (id === 'trending') return `/browse?sort=popular${kind}`;
  if (id === 'new') return `/browse?sort=newest${kind}`;
  if (id === 'coming-soon') return `/browse?sort=newest${kind}&where=ondemand`;
  if (id.endsWith('-new')) return `/browse?sort=newest${kind}${svc}`;
  if (id.includes('-popular-')) return `/browse?sort=popular${id.endsWith('movie') ? '&kind=movie' : '&kind=show'}${svc}`;
  return undefined; // a Top 10 is ten places by definition
}

/**
 * "Now" for the season themes. The theme calendar (shared/search/themes.ts inWindow) reads the America/Phoenix day from the instant
 * itself, so this is simply the current instant. It used to be midnight of the Phoenix date in the SERVER's zone: right on a server
 * running in Phoenix, but a friend's install (TZ=UTC by default) read 17:00 the evening before, a day behind Edison's — Hanukkah
 * started and Christmas ended a day late there (11 Dec).
 */
export function phoenixNow(): Date {
  return new Date();
}

/** how many of Jellyfin's latest additions the Ready to play rail carries before "See all" (Browse > On your NAS, newest first) */
export const READY_ROW_MAX = 60;

/**
 * Shared rows (everything but the personal and library rows, shared/rows.ts isSharedRow) are the same for every profile and every install
 * at the same moment (Edison, 11 Dec 2026). Their lists are read in clock-aligned windows of this length (TMDB trending hourly, the
 * provider / discover lists in 6-hour windows that this divides) and a page built in an earlier window is rebuilt before it is served.
 */
export const SHARED_WINDOW_MS = 3600_000;
/** the legacy GET /api/search answers up to this many titles (it used to cut at 40); the paged /api/search/page has no ceiling */
export const LEGACY_SEARCH_MAX = 120;

/** a query with person / decade / year / runtime / 4K / sort parts: answered by discover filters (the structured path), not the text index */
// a bare year ("1917", "2012") is a film title, not a filter
/**
 * A title and its year ("casablanca 1942", "dune 2021", "the matrix 1999"): the title's own search with that year's titles first. Never an
 * exact-year filter: TMDB dates a film by its first wide release (Casablanca premiered 1942 and is listed 1943), so a year filter hid it.
 */
export const titleYear = (p: ReturnType<typeof parseQuery>, now = new Date()): { text: string; year?: number } | null => {
  if (!p.year || !p.text.trim() || p.decade || p.yearFrom || p.yearTo || p.person || p.genres.length || p.runtime || p.maxRuntime || p.minRuntime || p.is4k || p.sort) return null;
  // a number that leads the words or is years away is part of the title ("2001: A Space Odyssey", "Blade Runner 2049"), not its year
  if (new RegExp(`^\\s*${p.year}\\b`).test(p.raw) || p.year > now.getFullYear() + 2) return { text: p.raw.trim() };
  const text = p.raw.replace(new RegExp(`\\b(?:(?:in|from)\\s+)?${p.year}\\b`, 'i'), ' ').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? { text, year: p.year } : null;
};

// how a release is described rather than what it is called: "... extended edition", "director's cut", "remastered", "4k", "1080p"
const EDITION = /\b(?:(?:extended|special|anniversary|collector'?s|ultimate|definitive|criterion|theatrical|unrated|uncut|remastered|imax)(?:\s+(?:edition|cut|version))?|director'?s\s+cut|final\s+cut|(?:special\s+)?edition)\b/gi;
const QUALITY = /\b(?:4k|uhd|hdr10\+?|hdr|dolby\s+vision|dv|2160p|1080p|720p|blu-?ray|bluray|remux|web-?dl|x26[45]|hevc|atmos)\b/gi;
/**
 * A title typed with how the release is described ("the lord of the rings the fellowship of the ring extended edition 2001 4k"): those words
 * off. Edition words always go; quality words only when what is left reads as a title (no genre, person or sort): "4k action" stays a filter.
 */
export function cleanTitleQuery(raw: string): string | null {
  // letters spelt out with marks between them ("m*a*s*h", "m.a.s.h."): one word, the way TMDB and the title key read it
  const spelt = raw.trim();
  if (/^\p{L}(?:\s*[*.·]\s*\p{L}){3,}[*.]?$/u.test(spelt)) return spelt.replace(/[^\p{L}]/gu, '');
  let t = raw.replace(EDITION, ' ').replace(/\s+/g, ' ').trim().replace(/\s+(?:the|a|an)$/i, '');
  const noQ = t.replace(QUALITY, ' ').replace(/\s+/g, ' ').trim();
  if (noQ !== t && noQ) {
    const p = parseQuery(noQ);
    if (p.text.trim().split(' ').length >= 2 && !p.genres.length && !p.person && !p.sort && !p.kind) t = noQ;
  }
  return t && t !== raw.trim() ? t : null;
}
/** a page with the titles from (about) `year` first, and the top hit moved to the same title's film of that year */
export function yearFirst(pg: SearchPage, year: number, text = ''): SearchPage {
  const near = (t: TitleSummary): boolean => !!t.year && Math.abs(t.year - year) <= 1;
  const items = [...pg.items.filter(near), ...pg.items.filter((t) => !near(t))];
  let top = pg.top;
  if (top?.type === 'title' && !near(top.title)) {
    // the same-named film of that year: the top card's name, or the words typed ("dune 2021" when the card was Dune: Part Three)
    const names = new Set([titleKey(top.title.title), titleKey(text)].filter(Boolean));
    const twin = items.find((t) => near(t) && names.has(titleKey(t.title)));
    if (twin) top = { ...top, title: twin };
  }
  return { ...pg, items, top };
}

const isStructured = (p: ReturnType<typeof parseQuery>): boolean => !/^\s*(19|20)\d\d\s*$/.test(p.raw) && !titleYear(p) && (!!p.person || !!p.decade || !!p.year || !!p.yearFrom || !!p.yearTo || !!p.maxRuntime || !!p.minRuntime || !!p.is4k || !!p.sort);

/** Seerr's watchlist row says `mediaType` (code) or `type` (OpenAPI) */
const watchlistKind = (w: SeerrWatchlistItem): 'movie' | 'tv' => w.mediaType ?? (w.type === 'tv' || w.type === 'show' ? 'tv' : 'movie');
/** `fn` over `xs`, at most `n` at a time, results in order */
async function mapLimit<A, B>(xs: readonly A[], n: number, fn: (x: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (next < xs.length) { const i = next++; out[i] = await fn(xs[i]!); }
  }));
  return out;
}
const isMediaResult = (r: SeerrResult): r is SeerrMovieResult | SeerrTvResult => r.mediaType === 'movie' || r.mediaType === 'tv';

/** TMDB pages (20 titles each) behind one Browse page */
export const BROWSE_UPSTREAM_PAGES = 3;

/** MOVIE_SEARCH_OWNER=app: Seerr's automatic search for Radarr is off and this app starts every film search (its checked, language-aware pick first) */
export function appOwnsMovieSearch(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.MOVIE_SEARCH_OWNER ?? 'seerr').toLowerCase() === 'app';
}

/** how long a collection's own page may wait for a cold read (TMDB lists + availability) before it answers with what it has */
export const COLLECTION_PAGE_BUDGET_MS = 12_000;


/** the day a seasonal collection is read for: `at` (or the caller's own date) while it is open, else the day its window next opens */
function openingDay(d: CollectionDef, at: Date, date: Date | undefined): Date | undefined {
  const n = d.window ? daysUntilWindowOpens(d.window, at) : 0;
  return n > 0 && Number.isFinite(n) ? new Date(at.getTime() + n * 86_400_000) : date;
}

/** a trailer pick for a wanted language (shared/trailer-lang.ts) */
type TrailerLang = { want: string; original?: string };
const langKey = (kind: 'movie' | 'tv', id: number, l: TrailerLang): string => `${kind}:${id}|${l.want}|${l.original ?? ''}`;

const TILE_SERIES_TTL_MS = 12 * 3600_000;

type SeasonVideos = { season: number; videos: TrailerVideo[] };
/** Jellyfin's kinds of extra, in our words; samples and theme music are not listed */
const EXTRA_KIND: Partial<Record<string, TitleExtra['kind']>> = { DeletedScene: 'Deleted scene', BehindTheScenes: 'Behind the scenes', Featurette: 'Featurette', Interview: 'Interview', Clip: 'Clip', Scene: 'Clip', Short: 'Featurette', Unknown: 'Featurette' };

export class LiveCatalog {
  /** sign-in sessions, durable in the state DB (sessions.ts): a restart or an update signs nobody out */
  readonly sessions: SessionStore<Session>;
  private findable: Findable;
  /** Settings > Stats: the measured "how many can be watched" estimate (reach.ts); null without a TMDB token or Prowlarr */
  private reach: Reach | null = null;
  /** Settings > Can't get (gaps.ts): attached by the app once search + triage exist */
  gaps: GapBook | null = null;
  private reachLookup: ((kind: ReachKind, id: number) => Promise<ReachTitle | null>) | null = null;
  private statsCache: { at: number; v: Omit<AppStats, 'you'> } | null = null;
  private index: { at: number; idx: TmdbIndex } | null = null;
  private indexMap: Map<string, IndexedItem[]> | null = null;
  /** the write-back pass started by the last index refresh (tests await it) */
  indexSync: Promise<number> = Promise.resolve(0);
  private indexing: Promise<TmdbIndex> | null = null;
  private seerrUsers = new Map<string, number | undefined>();

  /** server-side pre-buffering through the rclone VFS cache */
  readonly warmer: Warmer;
  private warmOwners = new Map<string, string>();
  /** opaque stream tokens: /api/stream/<token>/… (8 h sliding), bound to a user, an item and a play session */
  readonly playTokens: PlayTokenStore<PlayToken>;

  /** stale-while-revalidate cache for upstream reads (TTL per source; see shared/swr.ts) */
  readonly cache = new SwrCache();
  /** Seerr reads through the cache; status polling and writes use `this.seerr` directly */
  private readonly cs: SeerrClient | null;

  /** the merged catalog (every service's popularity + Netflix's official Top 10), when Seerr is configured */
  readonly merged: MergedCatalog | null;
  /** last seen "popular on" data per title, for the title page's "Popular On" section */
  private providerHints = new Map<string, { providers: string[]; official: Record<string, number> }>();

  /** durable state: progress ledger, profile meta, invites, audit, 2FA */
  readonly state: StateDb;
  /** title logos (TMDB_READ_TOKEN); lookups run in the background, the page never waits on them */
  readonly logos: TmdbLogos;
  /** the progress ledger ↔ Jellyfin user data */
  readonly progress: ProgressService;

  /** search v2: the library index + obtainable titles + the theme layer (search-service.ts) */
  readonly searchSvc: SearchService;
  /** words of popular titles and people, for "did you mean" (spelling.ts) */
  readonly spelling: Spelling;
  /** the last build of each page's rails: what was returned / eligible / dropped (diagnostics) */
  private railStats = new Map<string, { at: number; rails: RailStat[] }>();

  private readonly fetchImpl: typeof fetch;
  /** TMDB for the shared rows (null without TMDB_READ_TOKEN: Seerr then) */
  private readonly sharedTmdb: TmdbClient | null;
  constructor(private cfg: Config, readonly jf: JellyfinAdapter, readonly seerr: SeerrClient | null, warmer?: Warmer, fetchImpl: typeof fetch = fetch, state?: StateDb) {
    this.fetchImpl = fetchImpl;
    this.cs = seerr ? cachedSeerr(seerr, this.cache) : null;
    // search spelling: TMDB's daily title / people lists (live only; tests and the fake stack learn from what they serve)
    const exportsOn = !!seerr && process.env.NODE_ENV !== 'test' && !process.env.VITEST && process.env.SEARCH_SPELL_EXPORTS !== 'off';
    this.spelling = new Spelling(join(cfg.cacheDir, 'spell-words-v1.json'), exportsOn ? (fetchImpl as unknown as ConstructorParameters<typeof Spelling>[1]) : null, Date.now, (m, d) => console.warn(m, JSON.stringify(d ?? {})));
    if (exportsOn) {
      const tick = () => void this.spelling.refresh().catch(() => undefined);
      setTimeout(tick, 90_000).unref();
      setInterval(tick, 6 * 3600_000).unref();
    }
    let tmdbClient: TmdbClient | undefined;
    let wikidata: Wikidata | undefined;
    this.searchSvc = new SearchService({
      spelling: this.spelling,
      tmdb: () => (cfg.tmdbReadToken ? (tmdbClient ??= new TmdbClient(cfg.tmdbReadToken, cfg.tmdbApiBase, fetchImpl === globalThis.fetch ? undefined : fetchImpl)) : null),
      // a studio's released films too (TMDB credits makers only): with TMDB reads to name them, never in tests (no network there)
      wikidata: () => (cfg.tmdbReadToken && fetchImpl === globalThis.fetch && !process.env.VITEST && process.env.SEARCH_WIKIDATA !== 'off' ? (wikidata ??= new Wikidata(fetch, Date.now, join(cfg.cacheDir, 'wikidata-studios-v1.json'))) : null),
      jf, cs: () => this.cs, tmdbIndex: () => this.tmdbIndex(), cacheDir: cfg.cacheDir,
      notAvailable: (ts) => (onlyAvailable() ? this.findable.knownMissing(ts) : new Set<string>()), warm: (ts) => { if (onlyAvailable()) this.findable.warm(ts); }, confirmed: (ts) => this.findable.confirmed(ts),
      providers: () => (this.merged ? (this.merged.providers() as Promise<Record<string, number[]>>) : Promise.resolve({})), region: cfg.catalog.region,
      mapSeerr: (r) => this.mapSeerr(r, undefined as unknown as Session), kidsSafe: (sess, ts) => this.kidsSafe(sess as unknown as Session, ts),
      // a studio / franchise named in a search: exactly the titles its brand page lists (same collections, same availability rules)
      collectionTitles: async (sess, ids, limit, o) => {
        const read = async (id: string) => {
          const r = await this.collectionRow(sess as unknown as Session, id, { limit, anySeason: o?.anySeason, budgetMs: 7000 }).catch(() => ({ row: null, partial: true }));
          if (r.partial) o?.failed?.();
          return r.row?.items ?? [];
        };
        const rows = await Promise.all(ids.map(read));
        const seen = new Set<string>();
        return rows.flat().map((it) => it.title).filter((t): t is TitleSummary => !!t && !seen.has(t.id) && !!seen.add(t.id));
      },
      // a person named in a search: what they acted in, voiced, directed, wrote or created (not appearances as themselves, cameos or archive footage), best known first
      personTitles: async (sess, tmdbId) => {
        const p = await this.person(sess as unknown as Session, tmdbPersonId(tmdbId));
        const keep = new Set(['Actor', 'Voice actor', 'Director', 'Writer', 'Creator']);
        const seen = new Set<string>();
        return p.credits.filter((c) => c.cls && keep.has(c.cls.label) && !seen.has(c.title.id) && !!seen.add(c.title.id)).map((c) => c.title).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
      },
    });
    this.merged = seerr ? new MergedCatalog(seerr, this.cache, cfg.catalog, fetchImpl) : null;
    // the shared rows' lists straight from TMDB (no cache of its own: the catalog's clock-aligned caches decide when a list is read again)
    this.sharedTmdb = cfg.tmdbReadToken ? new TmdbClient(cfg.tmdbReadToken, cfg.tmdbApiBase, fetchImpl === globalThis.fetch ? undefined : fetchImpl, 0) : null;
    this.merged?.useTmdb(this.sharedTmdb);
    this.warmer = warmer ?? new Warmer(warmConfigFromEnv());
    this.prestart = new TranscodePrestarter({ fetchImpl, baseUrl: cfg.jellyfinUrl, authHeader: (t) => this.jf.authHeader(t), log: (m, d) => console.warn(m, JSON.stringify(d ?? {})) });
    this.state = state ?? new StateDb(cfg.stateFile);
    this.logos = new TmdbLogos(this.state, cfg.tmdbReadToken, cfg.tmdbApiBase);
    const secret = loadSecret(cfg.cacheDir);
    this.sessions = new SessionStore<Session>(this.state.db, secret, () => cfg.sessionIdleDays * 86_400_000);
    this.playTokens = new PlayTokenStore<PlayToken>(this.state.db, secret, 8 * 3600_000);
    this.playTokens.hydrate = (t) => ({ ...t, est: new ThroughputEstimator(), ...playExtraFrom(t.extra) });
    this.playTokens.extraOf = (t) => playExtraOf(t);
    // a session read back after a restart whose Seerr user id wasn't known yet: look it up again (non-blocking)
    this.sessions.hydrate = (st) => {
      const s = st as Session;
      if (s.seerrUserId === undefined && this.seerr) void this.seerrUserFor(s.username).then((v) => {
        if (v !== undefined) {
          s.seerrUserId = v;
          this.sessions.save(s);
        }
      }).catch(() => undefined);
      return s;
    };
    this.progress = new ProgressService(jf, this.state.ledger, cfg.jellyfinApiKey);
    // round 8: page-cache-first head store + the elastic memory controller (the warmer follows its prefetch switch)
    const hs = cfg.headStore.enabled ? createHeadStore(cfg, (p) => this.warmer.localPath(p)) : null;
    this.heads = hs?.heads ?? null;
    if (hs) this.warmer.setMemory(hs.mem);
    // (stars go to this.state, never the constructor's optional `state`: the server passes none, so until 21 Dec 2026 no star was ever stored
    // here and one was lost whenever Jellyfin gave its channel a new id)
    // (the last guide is kept on disk so a restart answers the Live page at once: live/guidedisk.ts)
    this.liveTv = new LiveTvService(jf, this.cache, Date.now, { get: (u) => this.state.liveFavs(u), set: (u, k, n, on) => this.state.setLiveFav(u, k, n, on) }, process.env.VITEST ? undefined : guideDiskCopy(join(cfg.cacheDir, 'live-guide')));
    // round 9: certifications and Seerr user ids survive a restart (state DB kv_cache)
    if (this.merged) {
      // every movie / TV detail the catalog reads (kids certifications too) carries its videos: remember the trailer
      this.merged.onDetail = (kind, id, d) => {
        this.noteOriginal(kind, id, d.originalLanguage);
        this.noteTrailer(kind, id, d.relatedVideos, ('title' in d && d.title) || ('name' in d && d.name) || undefined);
      };
      const st = this.state;
      this.merged.useCertStore({ load: () => st.kvAll('cert'), save: (k, v, at) => st.kvPut('cert', k, v, at) });
    }
    // round 9: single-episode "Get" straight through Sonarr (the keep-tag Sonarr)
    this.episodes = new EpisodeGetter(episodeGetConfigFromEnv(process.env, cfg.keepTag.sonarr, cfg.prewarmTags.tv), fetchImpl);
    {
      const pcfg = prefilterConfigFromEnv();
      const st = this.state;
      this.releaseLedger = new ReleaseLedger(ledgerConfigFromEnv(), { load: () => st.kvAll('release-ledger'), save: (k, v, at) => st.kvPut('release-ledger', k, v, at), remove: (k) => void st.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run('release-ledger', k) }, Date.now, (action, target, detail) => st.audit.add({ actor: 'release-ledger', actorName: 'Release ledger', action, target, ok: true, detail }));
      this.prefilter = new ReleasePrefilter(pcfg, {
        fetchImpl,
        ledger: this.releaseLedger,
        memory: new DeadReleaseMemory(pcfg, { load: () => (st.kvPrune('dead-releases', Date.now() - pcfg.ttlMs), st.kvAll('dead-releases')), save: (k, v, at) => st.kvPut('dead-releases', k, v, at) }),
        audit: st.audit,
      });
      this.episodes.prefilter = this.prefilter;
      this.notFound = new NotFoundBook(ladderConfigFromEnv(), { load: () => (st.kvPrune('not-found', Date.now() - 86_400_000), st.kvAll('not-found')), save: (k, v, at) => st.kvPut('not-found', k, v, at), remove: (k) => void st.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run('not-found', k) });
      this.prefilter.attach({ notFound: this.notFound });
      // a copy that fails while someone waits: the next live copy is grabbed at once (grab-follow.ts), not after the 10 min re-search
      this.follower = new GrabFollower(followConfigFromEnv(), { fetchImpl, audit: st.audit, retry: (t) => this.prefilter.failover(t.key), onWaiting: () => this.warmer.hush(5_000),
        // the follow ran out with nothing on its way: say so instead of "Searching" for good, and let the not-found schedule (2 min, 10 min, 1 h,
        // then the takedown watch) keep looking. A record the retry's own search made (indexers down, taken down) is kept; every allowed copy
        // failing in a row is a takedown (11 Dec 2026, Clayface: four copies failed and the title sat in "Searching indexers")
        // A copy that failed after it was grabbed was found, not missing: when nothing else is left the answer says the copies are broken
        // (13 Dec 2026, The Terror), unless the retry's own search already proved a takedown or every indexer down
        onGiveUp: (t, why) => {
          const prev = this.notFound.get(t.key);
          if (why === 'exhausted') { if (!prev) this.notFound.note(t.key, [TAKEN_DOWN_RUNG]); return; }
          if (prev?.rungs.some((r) => r === TAKEN_DOWN_RUNG || r === 'indexers-down')) return;
          this.notFound.note(t.key, [...new Set([...(prev?.rungs ?? []), COPIES_BROKEN_RUNG])]);
        },
        log: (m, d) => console.warn(`[${m}]`, JSON.stringify(d ?? {})) });
    }
    {
      const wc = altMountWatchConfigFromEnv();
      // the big parallel head read (Jellyfin's probe reads hundreds of MB) yields to a play in progress: then only the first 48 MB
      if (wc) this.watcher = new AltMountWatcher(wc, { fetchImpl, arrs: () => ({ sonarr: cfg.keepTag.sonarr, radarr: cfg.keepTag.radarr }), log: (m, d) => console.warn(`[${m}]`, JSON.stringify(d ?? {})), prewarm: (dir, phase) => { const p = prewarmPlan(phase, this.anyStreaming(), process.env); return p ? prewarmHead(dir, p.mb, p.tailMb, p.par, phase === 'full' ? () => this.anyStreaming() : undefined).then(() => undefined) : Promise.resolve(); }, fullPrewarmAfterMs: envNumber(process.env.ALTMOUNT_PREWARM_FULL_AFTER_SEC, 20) * 1000, onImported: (i) => { this.state.audit.add({ actor: 'altmount-watch', actorName: 'AltMount watcher', action: 'altmount.imported', target: i.nzoId, ok: i.ms <= 20_000, detail: { arr: i.arr, ms: i.ms } }); }, onKicked: (i) => { this.state.audit.add({ actor: 'altmount-watch', actorName: 'AltMount watcher', action: 'altmount.complete-kick', target: i.nzoId, ok: i.kicked.length > 0, detail: { category: i.category, kicked: i.kicked, pathMs: i.pathMs, visible: i.visible } }); this.waiters.notify(); } });
    }
    this.altQueue = AltMountQueue.fromEnv(process.env, fetchImpl);
    {
      const rp = resumePinConfigFromEnv();
      this.resumePinner = rp ? new ResumePinner(rp, { fetchImpl, localPath: (p) => this.warmer.localPath(p) }) : null;
    }
    // round 9: Preparing / Requested checked against what Radarr / Sonarr really do (≤ 30 s old)
    this.truth = new ArrTruth({ radarr: cfg.keepTag.radarr, sonarr: cfg.keepTag.sonarr }, fetchImpl, envNum(process.env, 'ARR_TRUTH_SEC', 30) * 1000);
    this.truth.onChange = (keys) => this.onTruthChange(keys);
    this.order = new EpisodeOrder({ load: () => (this.state.kvPrune('episode-order', Date.now() - 180 * 86_400_000), this.state.kvAll('episode-order')), save: (k, v) => this.state.kvPut('episode-order', k, v) });
    this.releases.attach(
      { load: () => (this.state.kvPrune('home-release', Date.now() - 200 * 86_400_000), this.state.kvAll('home-release')), save: (k, v, at) => this.state.kvPut('home-release', k, v, at) },
      async (tmdbId) => (this.seerr ? this.factsOf((await this.seerrDetails('movie', tmdbId)) as SeerrMovieDetails) : undefined),
    );
    this.wanted = new WantedList({ load: () => (this.state.kvPrune('wanted', Date.now() - 200 * 86_400_000), this.state.kvAll('wanted')), save: (k, v, at) => this.state.kvPut('wanted', k, v, at) });
    this.researcher = new Researcher(researchConfigFromEnv(process.env, cfg.keepTag.radarr, cfg.keepTag.sonarr), fetchImpl, Date.now, { load: () => (this.state.kvPrune('research', Date.now() - 2 * 86_400_000), this.state.kvAll('research')), save: (k, v, at) => this.state.kvPut('research', k, v, at) }, undefined, this.wanted);
    // a re-search of a film goes through the app's checked pick + failover, not Radarr's unchecked MoviesSearch (when the app owns film search)
    if (appOwnsMovieSearch()) this.researcher.movieSearch = (tmdbId) => this.prefilterMovie(tmdbId, `tmdb-movie-${tmdbId}|now|`, false);
    // episodes the same way, one at a time: the checked pick for each (Sonarr's own search only where it did not handle it), then the
    // follower, so a copy that fails is replaced by the next live one with nobody watching the page
    this.researcher.episodeSearch = async (seriesId, episodeIds) => {
      const e = cfg.keepTag.sonarr;
      if (!e) return;
      // a few at a time: each checked pick costs indexer queries and a health check; the rest come on the next round
      for (const id of episodeIds.slice(0, 3)) {
        const r = await this.episodes.researchEpisode(seriesId, id, (tmdb, season, episode) => {
          if (!tmdb) return undefined;
          const at = this.order.toTmdb(tmdb, { season, episode });
          return `tmdb-tv-${tmdb}|now|tmdbep-${tmdb}-${at.season}-${at.episode}`;
        }).catch(() => undefined);
        if (!r?.searched) continue;
        this.state.audit.add({ actor: 'system', action: 'research.episode', target: r.noteKey ?? `sonarr:${seriesId}:${id}`, ok: !!r.prefilter?.handled, detail: { via: r.prefilter?.handled ? 'checked-pick' : 'sonarr-search', ...(r.prefilter ? { action: r.prefilter.action, reason: r.prefilter.reason } : {}) } });
        if (r.noteKey) void this.follower.follow({ key: r.noteKey, kind: 'sonarr', e, itemId: id, label: r.noteKey }, Date.now() - 60_000);
      }
    };
    this.researcher.start();
    this.findable = new Findable(process.env.PROWLARR_URL && process.env.PROWLARR_API_KEY ? { url: process.env.PROWLARR_URL.replace(/\/$/, ''), apiKey: process.env.PROWLARR_API_KEY } : undefined, fetchImpl, 8, Date.now, { load: () => (this.state.kvPrune('findable', Date.now() - 3 * 86_400_000), this.state.kvAll('findable')), save: (k, v, at) => this.state.kvPut('findable', k, v, at) });
    // a movie pressed Play on before it is out: the availability filter must not cache "unavailable" for it (findable.ts markUnreleased)
    const markWanted = (e: { kind: string; tmdbId?: number; date?: string }) => {
      if (e.kind === 'movie' && e.tmdbId) this.findable.markUnreleased('movie', e.tmdbId, e.date ? Date.parse(`${e.date}T00:00:00Z`) + 86_400_000 : undefined);
    };
    for (const e of this.wanted.all()) markWanted(e);
    if (cfg.tmdbReadToken && this.findable.enabled) {
      const tmdb = new TmdbClient(cfg.tmdbReadToken, cfg.tmdbApiBase, fetchImpl, 60_000);
      const yearOf = (d?: string) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : undefined);
      this.reach = new Reach({
        discover: async (kind, params, page) => {
          const r = await tmdb.discover(kind === 'movie' ? 'movie' : 'tv', params, page);
          return {
            totalResults: r.totalResults,
            results: r.results.map((x) => {
              const m = x as { id: number; title?: string; name?: string; originalTitle?: string; originalName?: string; releaseDate?: string; firstAirDate?: string };
              const title = m.title ?? m.name ?? '';
              const original = m.originalTitle ?? m.originalName;
              return { id: m.id, title, ...(original && original !== title ? { originalTitle: original } : {}), year: yearOf(m.releaseDate ?? m.firstAirDate) };
            }).filter((x) => x.title),
          };
        },
        // a foreign film is often released under its original title or another romanisation ("Tricky Old Dogs" only as "Les Vieux
        // Fourneaux", "Devil Lady" as "Devilman Lady", 11 Dec): asked by the English title, then up to 3 other names (only on a miss)
        check: async (kind, t, cap) => {
          const alts = await tmdb.alternativeTitles(kind === 'movie' ? 'movie' : 'tv', t.id).catch(() => [] as string[]);
          const others = [...(t.originalTitle ? [t.originalTitle] : []), ...alts].filter((n) => textSearchable(n));
          return this.findable.check({ kind, tmdbId: t.id, title: t.title, year: t.year ?? 0 }, 'stats', cap, [...new Set(others)].slice(0, 3));
        },
        lookup: (this.reachLookup = async (kind, id) => {
          const r = await tmdb.title(kind === 'movie' ? 'movie' : 'tv', id).catch(() => null);
          const m = r as { title?: string; name?: string; originalTitle?: string; originalName?: string; releaseDate?: string; firstAirDate?: string } | null;
          const title = m?.title ?? m?.name ?? '';
          if (!m || !title) return null;
          const original = m.originalTitle ?? m.originalName;
          return { id, title, ...(original && original !== title ? { originalTitle: original } : {}), year: yearOf(m.releaseDate ?? m.firstAirDate) };
        }),
        onNas: async (kind, id) => (await this.tmdbIndex()).has(`${kind === 'movie' ? 'movie' : 'tv'}:${id}`),
        onAnswer: (kind, t, ok) => this.noteSample(kind, t, ok),
        store: { load: () => this.state.kvAll('reach'), save: (k, v, at) => this.state.kvPut('reach', k, v, at) },
        dailySamples: envNum(process.env, 'INDEXER_CAP_STATS', STEADY_DAILY),
        log: (m, d) => console.info(`[${m}]`, JSON.stringify(d ?? {})),
      });
      if (process.env.NODE_ENV !== 'test' && !process.env.VITEST && process.env.STATS_REACH !== 'off') {
        // a check a minute until the first figure (about an hour), then the day's allowance spread evenly (100 a day: one every ~15 min)
        const tick = (): void => {
          void (this.reach?.step() ?? Promise.resolve())
            .catch(() => undefined)
            .finally(() => setTimeout(tick, this.reach?.nextDelayMs() ?? 20 * 60_000).unref());
        };
        setTimeout(tick, 60_000).unref();
      }
    }
    this.wanted.onNote = markWanted;
    for (const r of this.state.kvAll('seerrUser')) this.seerrUsers.set(r.key, r.value === '' ? undefined : Number(r.value));
    this.homeSnaps = new Snapshots<HomeData>((key) => this.buildHome(key), { freshMs: this.speed.homeFreshMs, maxStaleMs: this.speed.homeMaxStaleMs, retryMs: 1500, retries: 8, windowMs: SHARED_WINDOW_MS });
    this.pageSnaps = new Snapshots<HomeData | ServicePage>((key) => this.buildPage(key), { freshMs: this.speed.pageFreshMs, maxStaleMs: this.speed.homeMaxStaleMs, retryMs: 1500, retries: 8, windowMs: SHARED_WINDOW_MS });
  }

  // ---------- round 9: speed (snapshots, deadlines, warming) ----------
  /** HOME_BUDGET_MS etc.: how long a cold page waits for upstreams before answering with what it has */
  readonly speed = speedConfigFromEnv();
  /** per-profile Home, served at once and rebuilt in the background (see Snapshots) */
  private homeSnaps: Snapshots<HomeData>;
  /** Movies / Shows / service pages, per kids ceiling (they don't depend on anything else of the profile) */
  private pageSnaps: Snapshots<HomeData | ServicePage>;
  /** the latest session per profile / page key, for background rebuilds */
  private snapSessions = new Map<string, Session>();
  /** round 9: the arrs' word on what is really being fetched */
  readonly truth: ArrTruth;
  /** asks the arr to search again for a title that sits in "Searching" while its page polls (rate limited, Usenet only) */
  readonly researcher: Researcher;
  /** titles pressed Play / Get on while not released yet: the daily sweeper (wanted.ts) searches them once they can exist */
  readonly wanted: WantedList;
  /**
   * Availability truth (verify.ts): files the post-import gate flagged, or has not cleared within its grace period, are not
   * "available". Set by app.ts when VERIFY_MODE=on; unset = no effect.
   */
  /** proven sources (server/src/pipeline/proven.ts): confirmed-working files, rewatch priority, fault classification; set by app.ts */
  proven?: ProvenStore;
  availabilityGate?: { blockedTails(): Set<string>; blockedEpisodes(tmdbId: number): Set<string> };
  /** a title was found with no release in sight: the blocklist audit may give a transiently-failed release another chance */
  onNoRelease?: () => void;
  /** round 9: one episode at a time through Sonarr (never a whole season unless asked for) */
  readonly episodes: EpisodeGetter;
  /** dead release-group memory + interactive-search pre-filter (release-prefilter.ts); RELEASE_PREFILTER=off|dry|on */
  readonly prefilter: ReleasePrefilter;
  /** next-copy failover while a person waits (grab-follow.ts); GRAB_FOLLOW=off */
  readonly follower: GrabFollower;
  /** known-good / known-bad releases per item and series (release-ledger.ts); RELEASE_LEDGER=off */
  readonly releaseLedger: ReleaseLedger;
  /** phase 2 item 5: search + triage ahead of Play (resolve-ahead.ts), set by app.ts */
  resolver?: ResolveAhead;
  /** pipeline canary (canary.ts), set by app.ts; CANARY=off by default */
  canary?: import('../pipeline/canary').Canary;
  /** Settings > Can't get: the book, and the Stats sample's earlier misses added to it (titles from TMDB, a few a second, no indexer asked) */
  attachGaps(g: GapBook): void {
    this.gaps = g;
    const misses = this.reach?.misses() ?? [];
    const lookup = this.reachLookup;
    if (!misses.length || !lookup) return;
    void (async () => {
      for (const m of misses) {
        if (g.has(`${m.kind}:${m.id}`)) continue;
        const t = await lookup(m.kind, m.id).catch(() => null);
        if (t) this.noteSample(m.kind, t, false);
        await new Promise((r) => setTimeout(r, 300).unref?.());
      }
    })().catch(() => undefined);
  }

  /** a Stats sample answer: a miss joins Can't get (checked properly soon), a find takes a sampled entry off it */
  private noteSample(kind: ReachKind, t: ReachTitle, ok: boolean): void {
    const g = this.gaps;
    if (!g) return;
    const key = `${kind}:${t.id}`;
    if (ok) return g.found(key);
    const alt = t.originalTitle ? [t.originalTitle] : undefined;
    g.note({
      key,
      kind,
      title: t.title,
      year: t.year,
      tmdbId: t.id,
      origin: 'sampled',
      q: kind === 'movie' ? { kind: 'movie', tmdbId: t.id, title: t.title, ...(t.year ? { year: t.year } : {}), ...(alt ? { alt } : {}) } : { kind: 'tv', byName: true, title: `${t.title} S01E01`, season: 1, episode: 1, names: [t.title, ...(alt ?? [])] },
    });
  }

  attachResolver(r: ResolveAhead): void {
    this.resolver = r;
    this.prefilter.attach({ resolved: r });
  }
  /** phase 2 item 4: event-driven readiness (arr-events.ts). Every piece is an accelerator over the polling that stays as the fallback. */
  readonly arrEventsCfg = arrEventsConfigFromEnv();
  readonly stages = new StageMachine();
  readonly waiters = new StatusWaiters();
  watcher?: AltMountWatcher;
  /** extra audio languages from a second copy (server/src/pipeline/companions.ts); set by app.ts */
  companions?: Companions;
  /** a film's other versions (server/src/pipeline/cuts.ts); set by app.ts */
  cuts?: Cuts;
  /** subtitles in any language from the title menu (pipeline/subrequests.ts: Bazarr); undefined without BAZARR_URL / BAZARR_API_KEY */
  subRequests?: SubtitleRequests;
  /** subtitles made from the sound; null: this server can't, or it is switched off */
  speech: SpeechSubs | null = null;
  /** AltMount's own queue (position + percentage for the Preparing screen; direct clean-up on Cancel). Unset without ALTMOUNT_URL / ALTMOUNT_API_KEY or with ALTMOUNT_QUEUE=off */
  altQueue?: AltMountQueue;
  private resumePinner: ResumePinner | null = null;
  private readonly resumePinPlays = new Map<string, { path: string; sizeBytes: number; durationSec: number }>();
  readonly hookCounters = { received: 0, handled: 0, duplicates: 0, ignored: 0, health: 0, attention: 0 };
  private recentHooks = new Map<string, number>();
  /** the newest playback report (any profile): the restart guard keeps our own jobs away from Jellyfin / the mount for 15 min after it */
  private lastPlaybackReport = 0;
  /** duplicate Get / request for the same item inside 15 s share one result (a double click, a client retry) */
  private readonly requestOnce = new Coalescer<StatusResponse>(15_000);
  /** one Get of one episode per person per 3 s: a prewarm and a Play (or a double click) that arrive together make one Sonarr call, one budget unit, one audit line */
  /** which live channels are off air right now (shared/channel-health.ts): the relay and /api/play report into it, the guide reads it */
  readonly channelHealth = new ChannelHealth();
  /** a play just failed on this channel: check whether it is the channel (set by app.ts; a channel that plays loses its flag again) */
  liveDoubt?: (name: string) => void;
  /** per guide (each length is its own array: Live asks 6 h then 24 h, the keep-warm 36 h): one slot made them evict each other, so every ask rebuilt */
  private deadGuide = new WeakMap<LiveChannel[], { version: string; out: LiveChannel[] }>();
  private deadGuideHevc = new WeakMap<LiveChannel[], { version: string; out: LiveChannel[] }>();
  /** which channels this device can play (IptvOrg: HEVC-only ones only on the TV app); set by app.ts */
  livePlayable?: { hevcOnly(name: string): boolean; readonly version: number };
  /** the HEVC stream of a channel with no H.264 one, for the TV app (IptvOrg.hevcUrlFor) */
  liveHevc?: (name: string) => string | undefined;
  /** the channel check's verdicts (server/src/live/channelcheck.ts): channels hidden because they never show a picture */
  liveHidden?: { isHidden(name: string): boolean; count(): number; version: number; /** look at the channel now: does it play? (undefined: not looked at) */ look?(name: string): Promise<boolean | undefined> };
  private readonly episodeGetOnce = new Coalescer<StatusResponse>(3_000);
  /** the pipeline timings sink (routes8.ts): one note per release decision, keyed like the PrepareTracker */
  onPrepareNote?: (key: string, note: { action: string; reason: string; picked?: { title: string; group: string; indexer: string; sizeMb: number; rank: number }; droppedGroups?: string[]; droppedCount?: number; considered?: number; searchMs?: number; grabMs?: number }) => void;
  /** the last TMDB index rebuild: how long it took and how many Jellyfin items it covered */
  indexStats: { ms: number; items: number; statMs: number; at: number } | null = null;
  /** items the fallback ladder could not find (search-ladder.ts): the status says so honestly, a schedule searches again */
  readonly notFound: NotFoundBook;
  /** extra Home rows computed alongside (round 8: Leaving Soon from Maintainerr) */
  homeExtra: ((s: Session) => Promise<Row | null>) | null = null;

  // ---------- sessions ----------
  async profiles(): Promise<Profile[]> {
    return (await this.jf.listUsers()).map((u) => withMeta(profileFrom(u, this.cfg.kidsMaxCert), u, this.state.meta(u.Id!)));
  }

  /**
   * A session for the audits that is nobody's sign-in: the server's own Jellyfin API key acting as the first administrator. It is never
   * stored in `sessions` (no cookie, no stream link, not listed anywhere); it only lets the catalog audit read every page the way an
   * admin sees it, so the checks run after every start and every night without a person having to open the app first.
   */
  async auditSession(who: 'admin' | 'kids' = 'admin'): Promise<Session | undefined> {
    const key = this.cfg.jellyfinApiKey;
    if (!key) return undefined;
    const users = await this.jf.listUsers().catch(() => []);
    // 'kids': the first real children's profile (same ceiling and certification rules as that child), so its pages are audited as that child sees them
    const u = users.find((x) => x.Id && x.Name && !x.Policy?.IsDisabled && (who === 'admin' ? x.Policy?.IsAdministrator : !x.Policy?.IsAdministrator && profileFrom(x, this.cfg.kidsMaxCert).isKids));
    if (!u?.Id || !u.Name) return undefined;
    const seerrUserId = await this.seerrUserFor(u.Name).catch(() => undefined);
    return { id: who === 'kids' ? 'audit-kids' : 'audit', token: key, userId: u.Id, profile: withMeta(profileFrom(u, this.cfg.kidsMaxCert), u, this.state.meta(u.Id)), username: u.Name, deviceId: `${this.cfg.deviceId}-audit`, seerrUserId, createdAt: Date.now(), lastSeen: Date.now() };
  }

  async login(profileId: string, pin = ''): Promise<Session> {
    const users = await this.jf.listUsers();
    const u = users.find((x) => x.Id === profileId);
    if (!u?.Name) throw new HttpError(404, 'Unknown profile');
    // start the Seerr user lookup now, alongside Jellyfin's password check
    void this.seerrUserFor(u.Name).catch(() => undefined);
    let auth;
    const deviceId = `${this.cfg.deviceId}-${randomBytes(5).toString('hex')}`;
    try {
      auth = await this.jf.login(u.Name, pin, deviceId);
    } catch {
      throw new HttpError(401, u.HasPassword ? 'Wrong PIN or password' : 'Login failed');
    }
    const s: Session = { id: randomBytes(24).toString('base64url'), token: auth.token, userId: auth.user.Id!, profile: withMeta(profileFrom(auth.user, this.cfg.kidsMaxCert), auth.user, this.state.meta(auth.user.Id!)), username: u.Name, deviceId, audioLanguage: auth.user.Configuration?.AudioLanguagePreference || undefined };
    // the Seerr user id (known from before, else looked up while Jellyfin checked the password); a slow Seerr never
    // holds up sign-in: the session gets the id when the lookup finishes
    const seerrP = this.seerrUserFor(u.Name);
    const pending = Symbol('pending');
    const id = await withTimeout<number | undefined | typeof pending>(seerrP, this.speed.loginSeerrMs, pending);
    if (id === pending)
      void seerrP.then((v) => {
        s.seerrUserId = v;
        if (this.sessions.get(s.id) === s) this.sessions.save(s);
      }).catch(() => undefined);
    else s.seerrUserId = id;
    s.createdAt = s.lastSeen = Date.now();
    this.sessions.set(s.id, s);
    // open profiles: a Jellyfin password that was just typed correctly is used once to remove itself (never stored)
    if (pin && u.HasPassword && process.env.KEEP_PASSWORDS !== '1' && process.env.NODE_ENV !== 'test') {
      void this.jf.clearOwnPassword(s.userId, s.token, pin).then(
        () => this.state.audit.add({ action: 'password.cleared', target: s.userId, ok: true, detail: { via: 'sign-in' } }),
        (e: Error) => this.state.audit.add({ action: 'password.cleared', target: s.userId, ok: false, detail: { via: 'sign-in', error: e.message.slice(0, 120) } }),
      );
    }
    // ledger: pick up what other clients (Swiftfin, Jellyfin TV apps, Infuse) recorded since last time
    void this.progress.importFromJellyfin(s.userId, s.token).catch(() => 0);
    return s;
  }

  /** Jellyfin user → Seerr user id (explicit map, else match by username / jellyfinUsername). */
  async seerrUserFor(name: string): Promise<number | undefined> {
    const key = name.toLowerCase();
    if (key in this.cfg.seerrUserMap) return this.cfg.seerrUserMap[key];
    if (!this.seerr) return undefined;
    if (this.seerrUsers.has(key)) return this.seerrUsers.get(key);
    const running = this.seerrUserLookups.get(key);
    if (running) return running;
    const p = (async () => {
      let id: number | undefined;
      try {
        const r = await this.seerr!.users(name);
        id = r.results.find((x) => [x.jellyfinUsername, x.username, x.displayName].some((n) => n?.toLowerCase() === key))?.id;
      } catch {
        return undefined; // Seerr unreachable: not remembered, asked again next sign-in
      }
      this.seerrUsers.set(key, id);
      try {
        this.state.kvPut('seerrUser', key, id === undefined ? '' : String(id));
      } catch {
        /* best-effort */
      }
      return id;
    })().finally(() => this.seerrUserLookups.delete(key));
    this.seerrUserLookups.set(key, p);
    return p;
  }
  private seerrUserLookups = new Map<string, Promise<number | undefined>>();

  /**
   * Security review 2026-10: Seerr writes (requests, watchlist) act as the profile's own Seerr user, whose quotas and
   * 4K permission Seerr enforces. Without an id the API key would act as its owner — the admin — so a profile whose
   * Seerr link isn't known (lookup timed out at sign-in, import failed) could request without limits. The admin may
   * still act as the key's owner; everyone else waits for the link.
   */
  async seerrActor(s: Session): Promise<number | undefined> {
    if (s.seerrUserId !== undefined) return s.seerrUserId;
    const key = s.username.toLowerCase();
    if (this.seerrUsers.has(key) && this.seerrUsers.get(key) === undefined) this.seerrUsers.delete(key);
    const id = await this.seerrUserFor(s.username).catch(() => undefined);
    if (id !== undefined) {
      s.seerrUserId = id;
      if (this.sessions.get(s.id) === s) this.sessions.save(s);
      return id;
    }
    if (s.profile.isAdmin) return undefined;
    throw new HttpError(403, 'This profile isn’t linked to a Seerr user yet, so it can’t request titles. Ask the admin to import it in Seerr.', undefined, 'seerr_user_missing');
  }

  /** kids: requests / Gets only for titles whose US certification is known and within the ceiling */
  private async assertKidsRequestable(s: Session, kind: 'movie' | 'tv', tmdbId: number): Promise<void> {
    if (!s.profile.isKids) return;
    const cert = this.merged ? await this.merged.certification(kind, tmdbId).catch(() => '') : '';
    if (!allowedForProfile({ cert }, s.profile)) throw new HttpError(403, 'This title is not available on this profile', undefined, 'kids_blocked');
  }

  /** forget the TMDB → Jellyfin index (next read rebuilds it; Maintainerr / imports changed the library) */
  invalidateIndex(): void {
    this.index = null;
    this.searchSvc?.invalidateLibrary();
  }

  // ---------- TMDB ↔ Jellyfin ----------
  /** the library as it was last read; undefined = not once since the start, so nothing is known about what it holds */
  private lastIdx?: TmdbIndex;

  async tmdbIndex(force = false): Promise<TmdbIndex> {
    const fresh = this.index && Date.now() - this.index.at < (force ? 5_000 : 60_000);
    if (fresh) return this.index!.idx;
    // stale: page reads use the index they have and it is rebuilt in the background (only a forced read — a status
    // poll that expects a new import — waits for the rebuild)
    const stale = !force && this.index ? this.index.idx : null;
    if (!this.indexing) {
      const t0 = Date.now();
      this.indexing = this.jf
        .tmdbIndex()
        .then(async (map) => {
          const tJf = Date.now() - t0;
          keepJustListed(map, this.justListed);
          // ghosts: Jellyfin still lists a title (or episode file) Radarr / Sonarr no longer have on disk
          const truth = await this.truth.index().catch(() => null);
          if (truth) for (const k of [...map.keys()]) {
            const [kind, id] = k.split(':');
            if (this.truth.ghost(truth, kind === 'tv' ? 'tv' : 'movie', Number(id))) map.delete(k);
          }
          const tStat = Date.now();
          await this.dropMissingOnDisk(map);
          const statMs = Date.now() - tStat;
          this.dropGated(map);
          const idx = new TmdbIndex(map);
          const prev = this.indexMap;
          this.indexMap = map;
          // titles that left the NAS (Maintainerr): Seerr's cached details still say "available"
          if (prev) for (const k of prev.keys()) if (!map.has(k)) this.cache.invalidate(`seerr:${k.startsWith('tv:') ? 'tv' : 'movie'}:[${k.split(':')[1]},`);
          this.index = { at: Date.now(), idx };
          this.lastIdx = idx;
          this.indexStats = { ms: Date.now() - t0, items: [...map.values()].reduce((n, x) => n + x.length, 0), statMs, at: Date.now() };
          if (this.indexStats.ms >= 1500) console.info(`[library] TMDB index rebuilt in ${this.indexStats.ms} ms (jellyfin ${tJf} ms, disk check ${statMs} ms, ${this.indexStats.items} items)`);
          this.logos.backfill([...map.keys()]);
          // something arrived on (or left) the NAS: pages, rows and collections that showed it re-read
          if (prev) {
            const changed: string[] = [];
            for (const k of map.keys()) if (!prev.has(k)) changed.push(k);
            for (const k of prev.keys()) if (!map.has(k)) changed.push(k);
            if (changed.length) setTimeout(() => this.onTruthChange(changed.slice(0, 200)), 0);
          }
          // items that (re)appeared under new ids get the ledger's progress written back (eviction → re-request)
          this.indexSync = this.progress.onIndexChange(prev, map).catch(() => 0);
          return idx;
        })
        // Jellyfin can't be read: what the library held last time, never "it holds nothing" (triggerScan drops `index` on every import)
        .catch(() => this.index?.idx ?? this.lastIdx ?? new TmdbIndex(new Map()))
        .finally(() => (this.indexing = null));
    }
    if (stale) {
      void this.indexing.catch(() => undefined);
      return stale;
    }
    return this.indexing;
  }

  /** movies whose file the verification gate has flagged (or not cleared in time) are not in the library as far as the app can tell */
  private dropGated(map: Map<string, IndexedItem[]>): void {
    const tails = this.availabilityGate?.blockedTails();
    if (!tails?.size) return;
    for (const [key, items] of [...map]) {
      if (!key.startsWith('movie:')) continue; // a show stays; its flagged episodes are marked per episode (episodeStates)
      const keep = items.filter((x) => !x.path || !tails.has(pathTail(x.path)));
      if (!keep.length) map.delete(key);
      else if (keep.length !== items.length) map.set(key, keep);
    }
  }

  /**
   * A library entry is the symlink Radarr / Sonarr made in /media. When the link itself is gone (clean-slate, a hand delete,
   * the janitor) Jellyfin keeps listing the title until its next scan and the app would show a "Ready" title that 404s on Play.
   * Entries whose path no longer exists are dropped from the index here and removed from Jellyfin in the background.
   * Only a definite ENOENT counts (an unreachable mount or a permission error keeps the entry).
   */
  private diskSeen = new Map<string, number>();
  private async dropMissingOnDisk(map: Map<string, IndexedItem[]>): Promise<void> {
    const checks: Array<{ key: string; item: IndexedItem }> = [];
    // a file seen on disk in the last 2 minutes is not stat'ed again: a rebuild stats only paths that are new (or not looked at lately)
    const t = Date.now();
    for (const [key, items] of map) for (const item of items) if (item.path?.startsWith('/media/') && t - (this.diskSeen.get(item.path) ?? 0) > 120_000) checks.push({ key, item });
    const gone = new Set<IndexedItem>();
    for (let i = 0; i < checks.length; i += 24) {
      await Promise.all(
        checks.slice(i, i + 24).map(async (c) => {
          const missing = await lstat(c.item.path!).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT');
          if (missing) gone.add(c.item);
          else this.diskSeen.set(c.item.path!, Date.now());
        }),
      );
    }
    if (this.diskSeen.size > 20_000) this.diskSeen.clear();
    if (!gone.size) return;
    for (const [key, items] of [...map]) {
      const keep = items.filter((x) => !gone.has(x));
      if (!keep.length) map.delete(key);
      else if (keep.length !== items.length) map.set(key, keep);
    }
    console.warn(`[library] ${gone.size} Jellyfin entr${gone.size === 1 ? 'y' : 'ies'} had no file on disk — hidden and removed from Jellyfin`);
    for (const g of [...gone].slice(0, 50)) void this.jf.deleteItem(g.id).catch(() => undefined);
    this.cache.invalidate('seerr:');
  }

  /** The Jellyfin item for a title. TMDB titles use Seerr's own pointer (mediaInfo.jellyfinMediaId) when there is more than one item. */
  async itemFor(s: Session, titleId: string): Promise<{ itemId?: string; mediaInfo?: SeerrMediaInfo }> {
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    if (pid.src === 'jf') return { itemId: pid.itemId };
    const idx = await this.tmdbIndex();
    const key = TmdbIndex.key(pid.kind, pid.tmdbId);
    let mediaInfo: SeerrMediaInfo | undefined;
    if (this.cs && idx.all(key).length > 1) {
      const d = await (pid.kind === 'movie' ? this.cs.movie(pid.tmdbId, s.seerrUserId) : this.cs.tv(pid.tmdbId, s.seerrUserId)).catch(() => undefined);
      mediaInfo = d?.mediaInfo;
    }
    return { itemId: idx.pick(key, mediaInfo ?? {}), mediaInfo };
  }

  /**
   * Within one item that holds several versions, the source to play; undefined = let Jellyfin pick. With the device's
   * caps, a version the device decodes at its own resolution beats a bigger one: when both a 4K and an 8K file exist,
   * a 4K TV gets the 4K file instead of the NAS scaling 8K down.
   */
  private sourceFor(item: BaseItemDto, caps?: MediaCaps): string | undefined {
    const xs = item.MediaSources ?? [];
    if (xs.length < 2) return undefined;
    if (caps) {
      const width = (x: (typeof xs)[number]) => x.MediaStreams?.find((m) => m.Type === 'Video')?.Width ?? 0;
      const fits = xs.filter((x) => width(x) <= caps.video.maxWidth);
      // the largest version the device decodes natively; else (everything too big) the smallest one
      if (fits.length && fits.length < xs.length) return fits.sort((a, b) => width(b) - width(a))[0].Id ?? undefined;
      if (!fits.length) return [...xs].sort((a, b) => width(a) - width(b))[0].Id ?? undefined;
    }
    return undefined;
  }

  private async mapSeerr(results: (SeerrResult | SeerrCredit)[], _s: Session): Promise<TitleSummary[]> {
    const [idx, asked] = await Promise.all([this.tmdbIndex(), this.requestStates()]);
    return results
      .filter((r): r is SeerrMovieResult | SeerrTvResult | SeerrCredit => r.mediaType === 'movie' || r.mediaType === 'tv')
      .map((r) => {
        // a list read from TMDB itself carries no Seerr state: this server's requests add the badge
        const mi = r.mediaInfo ?? asked.get(`${r.mediaType}:${r.id}`);
        return this.truthify(fromSeerr(mi && !r.mediaInfo ? { ...r, mediaInfo: mi } : r, idx.lib(`${r.mediaType}:${r.id}`)));
      });
  }

  /**
   * Kids profiles: a title is shown only with a KNOWN US certification within the profile's ceiling. Seerr's list
   * results carry no certification, so it is looked up from Seerr's movie / TV detail (release_dates /
   * content_ratings, cached 30 days); a title whose certification isn't known within the page's time budget is
   * hidden (fail closed) while the lookup finishes in the background. No genre is "safe" by itself — adult animation
   * and anime are Animation too.
   */
  private async kidsSafe(s: Session, ts: TitleSummary[], deadline?: number, onPartial?: () => void): Promise<TitleSummary[]> {
    if (!s.profile.isKids) return ts;
    const need: { kind: 'movie' | 'tv'; tmdbId: number }[] = [];
    for (const t of ts) {
      if (t.cert) continue;
      const pid = parseTitleId(t.id);
      if (pid?.src === 'tmdb') need.push({ kind: pid.kind, tmdbId: pid.tmdbId });
    }
    const budget = deadline === undefined ? CERT_BUDGET_MS : Math.max(250, Math.min(CERT_BUDGET_MS, deadline - Date.now()));
    const certs = need.length && this.merged ? await this.merged.certifications(need, budget) : new Map<string, string>();
    if (this.merged && certs.size < new Set(need.map((n) => `${n.kind}:${n.tmdbId}`)).size) onPartial?.();
    const out: TitleSummary[] = [];
    for (const t of ts) {
      const pid = t.cert ? null : parseTitleId(t.id);
      const cert = t.cert || (pid?.src === 'tmdb' ? certs.get(`${pid.kind}:${pid.tmdbId}`) : undefined) || undefined;
      const withCert = cert ? { ...t, cert } : t;
      if (allowedForProfile(withCert, s.profile)) out.push(withCert);
    }
    return out;
  }

  /** Seerr discover params that make TMDB apply the kids ceiling upstream too (the detail check above still runs). */
  private kidsParams(s: Session, kind: TitleKind): Record<string, string> {
    if (!s.profile.isKids) return {};
    const max = s.profile.maxCert ?? 'PG';
    const lvl = certLevel(max);
    const cert = kind === 'movie' ? (['G', 'PG', 'PG-13', 'R'][lvl] ?? 'PG') : (['TV-G', 'TV-PG', 'TV-14', 'TV-MA'][lvl] ?? 'TV-PG');
    return { certificationLte: cert, certificationCountry: this.cfg.catalog.region, certificationMode: 'range' };
  }

  // ---------- home ----------
  /**
   * Home (Apple TV app order): Up Next · Top 10 across your services · Netflix's official Top 10 · Trending · New this
   * month · categories · Popular on <service> · Because you watched · My List · Requested by You. Discovery rows come
   * from the merged catalog (shared/catalog): every service's popularity fused with Netflix's official chart.
   */
  async home(s: Session): Promise<HomeData> {
    return (await this.homeWithMeta(s)).value;
  }

  /** Home from the per-profile snapshot: instant when one exists (rebuilt in the background when stale) */
  async homeWithMeta(s: Session): Promise<SnapshotValue<HomeData> & { from: 'fresh' | 'stale' | 'built' }> {
    this.snapSessions.set(`home:${s.userId}`, s);
    const r = await this.homeSnaps.get(`home:${s.userId}`);
    this.scheduleHeads();
    return { ...r, value: await this.withNextOut(s, this.localizeTrailers(s, r.value)) };
  }

  /** build this profile's Home now (after sign-in: the picker → Home transition finds it ready) */
  precomputeHome(s: Session): void {
    this.snapSessions.set(`home:${s.userId}`, s);
    if (!this.speed.precompute) return;
    if (!this.homeSnaps.peek(`home:${s.userId}`)) void this.homeSnaps.refresh(`home:${s.userId}`).catch(() => undefined);
  }

  /**
   * This profile's Up Next / My List / requests changed: its Home snapshot is dropped, so the next read can't show the
   * old state. `rebuild` starts the new build at once (a play that stopped: the person is about to go back to Home);
   * otherwise the next Home read builds it.
   */
  touchHome(userId: string, rebuild = false): void {
    this.jf.invalidateUser(userId);
    if (this.snapSessions.has(`home:${userId}`)) this.homeSnaps.invalidate(`home:${userId}`, rebuild);
  }

  private buildHome(key: string): Promise<SnapshotValue<HomeData>> {
    const s = this.snapSessions.get(key);
    if (!s) return Promise.reject(new HttpError(401, 'Not signed in'));
    // the newest session of this profile (another device may have signed in since)
    return this.computeHome(this.sessions.get(s.id) ?? s);
  }

  /**
   * Home (Apple TV app order): Up Next · Top 10 across your services · Netflix's official Top 10 · Trending · New this
   * month · categories · Popular on <service> · Because you watched · My List · Requested by You. Discovery rows come
   * from the merged catalog (shared/catalog): every service's popularity fused with Netflix's official chart.
   * Everything starts at once; whatever hasn't answered by HOME_BUDGET_MS is left out of this build (partial) and the
   * snapshot is rebuilt as soon as the late upstream calls have filled the caches.
   */
  private async computeHome(s: Session): Promise<SnapshotValue<HomeData>> {
    const deadline = Date.now() + this.speed.homeBudgetMs;
    let partial = false;
    const late = () => (partial = true);
    const bounded = <T>(p: Promise<T>, fallback: T) => withTimeout(p.catch(() => fallback), Math.max(1, deadline - Date.now()), fallback, late);
    const resumeP = bounded(this.jf.resume(s.token, s.userId), []);
    const nextP = bounded(this.jf.nextUp(s.token, s.userId), []);
    // My List: the same list as the My List page (favourites + watchlist), not only the Jellyfin half
    const favsP = bounded(this.myList(s), []);
    const readyP = bounded(this.readyToPlay(s), null);
    const resumeEntriesP = resumeP.then((resume) =>
      Promise.all(
        resume.map(async (it) => {
          const isEp = it.Type === BaseItemKind.Episode;
          const series = isEp && it.SeriesId ? fromJellyfin(await bounded(this.jf.item(s.token, s.userId, it.SeriesId), { ...it, Type: BaseItemKind.Series, Id: it.SeriesId ?? undefined })) : fromJellyfin(it);
          return {
            title: series,
            episode: isEp ? episodeFrom(it, series.id) : undefined,
            progress: (it.UserData?.PlayedPercentage ?? 0) / 100,
            positionSec: ticksToSec(it.UserData?.PlaybackPositionTicks),
            lastPlayed: it.UserData?.LastPlayedDate ?? '',
          };
        }),
      ),
    );
    // Home's shared rows and hero: ONE build per page and kids ceiling, the same snapshot for every profile (a per-profile build could miss
    // its deadline for one person and not another); only the personal rows around it are this profile's own
    const mergedP = this.pageWithMeta(s, 'home').then(
      (r) => ({ rows: r.value.rows, hero: r.value.hero, attribution: (r.value as HomeData).attribution ?? [], partial: !!r.partial }),
      () => ({ rows: [] as Row[], hero: [] as TitleSummary[], attribution: [] as string[], partial: true }),
    );
    // the season rows build alongside the rest (cached per profile and day); not ready by the deadline = a partial Home that fills in on the retry
    const seasonalP = this.seasonalRows(s).catch(() => [] as Row[]);
    const ledgerP = resumeEntriesP.then((re) => bounded(this.ledgerUpNext(s, re.map((e) => e.title.id), deadline, late), { inProgress: [], next: [] }));
    // the latest film or show in progress (a show through its series item, which carries the TMDB id)
    const bywP = resumeP.then(async (resume) => {
      const last = resume.find((x) => (x.Type === BaseItemKind.Movie && x.ProviderIds?.Tmdb) || (x.Type === BaseItemKind.Episode && x.SeriesId));
      const seed = last?.Type === BaseItemKind.Episode ? await bounded(this.jf.item(s.token, s.userId, last.SeriesId!), undefined) : last;
      return bounded(this.becauseYouWatched(s, seed?.ProviderIds?.Tmdb ? seed : undefined, deadline, late), null);
    });
    const reqP = bounded(this.requestedRow(s), null);
    const extraP = this.homeExtra ? bounded(this.homeExtra(s), null) : Promise.resolve(null);
    const [next, favs, resumeEntries, merged, fromLedger, byw, requested, extra, ready] = await Promise.all([nextP, favsP, resumeEntriesP, mergedP, ledgerP, bywP, reqP, extraP, readyP]);
    const nextItems = next.map((ep) => {
      const seriesTitle = fromJellyfin({ Id: ep.SeriesId ?? undefined, Name: ep.SeriesName, Type: BaseItemKind.Series, ImageTags: ep.SeriesPrimaryImageTag ? { Primary: ep.SeriesPrimaryImageTag } : {}, BackdropImageTags: ep.ParentBackdropImageTags ?? [], ProviderIds: {} });
      return { title: seriesTitle, episode: episodeFrom(ep, seriesTitle.id) };
    });
    const myList = favs;
    // in season (Christmas from mid-November, Halloween in October ...): a rail of the theme's library titles first, with a landing page behind "See all"
    const seasonal = await withTimeout(seasonalP, Math.max(150, deadline - Date.now() + 250), [] as Row[], late);
    // the ledger decides every show it knows (the most recently played episode: resumed if unfinished, else the one after it); Jellyfin's own
    // Next Up (it can pick another episode, e.g. after the highest one played) only fills in shows the ledger has never seen
    const known = new Set(fromLedger.knownShows ?? []);
    const jfNext = withoutKnownShows(nextItems, known);
    const upNext = upNextRow({ inProgress: [...resumeEntries, ...fromLedger.inProgress], nextEpisodes: [...jfNext, ...fromLedger.next], nextMovies: fromLedger.nextMovies ?? [], limit: 40 });
    // zk-manage: what this profile removed from Up Next / Recently played stays out until it is played again (nothing is deleted)
    const dUp = this.state.ledger.dismissed('upnext', s.userId);
    const dRecent = this.state.ledger.dismissed('recent', s.userId);
    const act = dUp.size || dRecent.size ? this.state.ledger.activityByTitle(s.userId) : new Map<string, number>();
    // Ready to play follows the same removal markers: one list for removal (a marker is written for both scopes at once)
    const readyShown = dropDismissed(ready, mergeDismissed(dUp, dRecent), act);
    const picked = this.pickedForYou(s);
    const rows: (Row | null)[] = [
      dropDismissed(upNext, dUp, act),
      // no "Recently played" row on Home (Edison, 7 Dec 2026): Up Next already holds what is in progress
      // Picked for you sits high, right after Trending and Ready to play (live, 11 Dec: 32nd of 33 rows, below every catalog row)
      ...merged.rows.flatMap((r) => (r.id === 'trending' ? [r, readyShown, picked, ...seasonal] : [r])),
      byw,
      myListRow(myList),
      requested,
    ];
    this.lastHero.set(s.userId, merged.hero.map((t) => t.jellyfinId).filter((x): x is string => !!x));
    // hero titles whose trailer isn't known yet: looked up in the background (the next snapshot carries them)
    const unknown = merged.hero.filter((t) => !t.trailer && t.tmdbId);
    if (unknown.length) void Promise.all(unknown.map((t) => this.trailer(s, t.kind, t.id).catch(() => null)));
    // the one Home order (shared/rows.ts organizeRows): every client gets it from here, the web app applies the same order again
    let value: HomeData = { hero: merged.hero, rows: organizeRows(filterRowsForProfile(rows, s.profile.isKids ? s.profile : null)), attribution: merged.attribution };
    // round 8: Leaving Soon (Maintainerr) goes last
    if (extra) value = { ...value, rows: [...value.rows.filter((r) => r.id !== extra.id), extra] };
    // trailers already known (title pages, detail reads) on every row, not only the catalog rows — no upstream call
    const withTrailer = (t: TitleSummary): TitleSummary => {
      if (t.trailer || !t.tmdbId) return t;
      const tr = this.knownTrailer(t.kind === 'show' ? 'tv' : 'movie', t.tmdbId, t.jellyfinId);
      return tr ? { ...t, trailer: tr } : t;
    };
    value = { ...value, hero: value.hero.map(withTrailer), rows: value.rows.map((r) => ({ ...r, items: r.items.map((i) => ({ ...i, title: withTrailer(i.title) })) })) };
    // the personal rows (Ready to play, Up Next, My List, Because you watched ...) show the same picture as each title's page, like the shared rows
    value = { ...value, rows: await this.matchBackdrops(value.rows, new Set(merged.rows.map((r) => r.id)), Math.min(1200, Math.max(150, deadline - Date.now()))) };
    return { value, partial: partial || merged.partial };
  }

  /**
   * Rows built outside the shared page (ids not in `done`): the first tiles wait up to `ms` for their backdrop verdict (a known one answers at
   * once), then every tile takes the title page's picture when it is known (lookups queued only for the first six of a row).
   */
  private async matchBackdrops(rows: Row[], done: Set<string>, ms: number): Promise<Row[]> {
    const own = rows.filter((r) => !done.has(r.id));
    const keys = [...new Set(own.flatMap((r) => r.items.slice(0, 6).map((i) => this.logoKey(i.title))).filter((x): x is string => !!x))];
    if (keys.length) await Promise.all(keys.map((k) => this.logos.warmBackdrop(k, ms)));
    return rows.map((r) => (done.has(r.id) ? r : { ...r, items: r.items.map((i, n) => ({ ...i, title: this.withBackdrop(i.title, n < 6) })) }));
  }

  private headTimer: ReturnType<typeof setTimeout> | null = null;
  /** refresh the head store's candidates soon (debounced: home loads come in bursts) */
  scheduleHeads(delayMs = 2000): void {
    if (!this.heads || this.headTimer) return;
    this.headTimer = setTimeout(() => {
      this.headTimer = null;
      void this.refreshHeads().catch(() => 0);
    }, delayMs);
    this.headTimer.unref?.();
  }

  /**
   * Ready to play = everything in the library (the same index Browse › In your library and search use), newest arrival first,
   * watched or not, however it got there (a request, a replay, a test fetch): nothing on the NAS is hidden. Jellyfin's own
   * "latest" list was used before; it leaves out titles marked played, so a watched or falsely-played title vanished from Home.
   */
  private async readyToPlay(s: Session, kind?: TitleKind): Promise<Row | null> {
    const lib = await this.searchSvc.library(s);
    const titles = applyFilters([...lib.titles.values()].filter((t) => !kind || t.kind === kind), { where: 'all', sort: 'added' });
    const row = readyRow(titles.slice(0, READY_ROW_MAX));
    return row ? { ...row, seeAll: `/browse?where=nas&sort=added${kind ? `&kind=${kind}` : ''}` } : null;
  }

  /** Movies / TV Shows pages: the merged catalog for one media type, with deeper category rows. */
  async kindHome(s: Session, kind: TitleKind): Promise<HomeData> {
    return (await this.pageWithMeta(s, `kind:${kind}`)).value as HomeData;
  }

  /** A service page: that service's Top 10 (Netflix: fused with its official chart), what's new on it, its categories. */
  servicePageWithMeta(s: Session, id: string) {
    const svc = serviceById(id);
    if (!svc) throw new HttpError(404, 'Unknown service');
    return this.pageWithMeta(s, `svc:${svc.id}`);
  }

  /** Movies / Shows / service pages from snapshots keyed by page and kids ceiling (profile-independent otherwise) */
  async pageWithMeta(s: Session, page: string): Promise<SnapshotValue<HomeData | ServicePage> & { from: 'fresh' | 'stale' | 'built' }> {
    const key = `${page}|${s.profile.isKids ? `kids:${s.profile.maxCert ?? 'PG'}` : 'all'}`;
    this.snapSessions.set(key, s);
    const r = await this.pageSnaps.get(key);
    return { ...r, value: await this.withNextOut(s, this.localizeTrailers(s, r.value)) };
  }

  private async buildPage(key: string): Promise<SnapshotValue<HomeData | ServicePage>> {
    const s0 = this.snapSessions.get(key);
    if (!s0) throw new HttpError(401, 'Not signed in');
    const s = this.sessions.get(s0.id) ?? s0;
    const page = key.split('|')[0];
    const deadline = Date.now() + this.speed.homeBudgetMs;
    const kids = { kids: s.profile.isKids, kidsMaxCert: s.profile.maxCert };
    if (page === 'home') {
      const merged = await this.mergedRows(s, (b) => this.merged!.home({ ...kids, ...b }), deadline, 'home');
      return { value: { hero: merged.hero, rows: filterRowsForProfile(merged.rows, s.profile.isKids ? s.profile : null), attribution: merged.attribution }, partial: merged.partial };
    }
    if (page.startsWith('kind:')) {
      const kind = page.slice(5) as TitleKind;
      const [merged, ready] = await Promise.all([
        this.mergedRows(s, (b) => this.merged!.home({ ...kids, kind: kind === 'movie' ? 'movie' : 'tv', ...b }), deadline, `kind:${kind}`),
        withTimeout(this.readyToPlay(s, kind).catch(() => null), Math.max(1, deadline - Date.now()), null),
      ]);
      // this page's titles in the library, right under Trending (as on Home)
      const at = merged.rows.findIndex((r) => r.id === 'trending');
      const [readyM] = ready ? await this.matchBackdrops([ready], new Set(), Math.min(1200, Math.max(150, deadline - Date.now()))) : [null];
      const rows = readyM ? [...merged.rows.slice(0, at + 1), readyM, ...merged.rows.slice(at + 1)] : merged.rows;
      return { value: { hero: merged.hero, rows: filterRowsForProfile(rows, s.profile.isKids ? s.profile : null), attribution: merged.attribution }, partial: merged.partial };
    }
    const svc = serviceById(page.slice(4))!;
    if (!this.merged) return { value: { service: { id: svc.id, label: svc.label }, hero: [], rows: [], unavailable: 'Seerr is not configured, so there is no streaming-service data.' } };
    const providers = await this.merged.providers().catch(() => ({}) as Record<string, number[]>);
    if (!(providers as Record<string, number[]>)[svc.id]?.length) return { value: { service: { id: svc.id, label: svc.label }, hero: [], rows: [], unavailable: `${svc.label} is not in TMDB's provider list for ${this.cfg.catalog.region}.` }, partial: !Object.keys(providers).length };
    const merged = await this.mergedRows(s, (b) => this.merged!.service(svc.id as ServiceId, { ...kids, ...b }), deadline);
    return { value: { service: { id: svc.id, label: svc.label }, hero: merged.hero, rows: filterRowsForProfile(merged.rows, s.profile.isKids ? s.profile : null), attribution: merged.attribution }, partial: merged.partial };
  }

  /** Plan rows with the merged engine and map them to the evsiu model (availability from the Jellyfin index). */
  private async mergedRows(s: Session, plan: (b: PlanBounds) => Promise<PageRow<SeerrMedia>[]>, deadline?: number, tag = 'page'): Promise<{ rows: Row[]; hero: TitleSummary[]; attribution: string[]; partial: boolean }> {
    if (!this.merged) return { rows: [], hero: [], attribution: [], partial: false };
    let partial = false;
    const late = () => (partial = true);
    const planned = plan({ deadline, onPartial: late, concurrency: this.speed.planConcurrency }).catch(() => {
      partial = true;
      return [] as PageRow<SeerrMedia>[];
    });
    const [pageRows, idx, asked] = await Promise.all([deadline === undefined ? planned : withTimeout(planned, Math.max(1, deadline - Date.now()) + 250, [] as PageRow<SeerrMedia>[], late), this.tmdbIndex(), this.requestStates()]);
    const map = (m: PageRow<SeerrMedia>['items'][number]): TitleSummary | null => {
      if (!m.data) return null;
      // lists read from TMDB carry no Seerr state: this server's requests add it ("Requested", "Preparing"): a badge, never what is listed
      const mi = m.data.mediaInfo ?? asked.get(`${m.data.mediaType}:${m.data.id}`);
      const t = fromSeerr(mi ? { ...m.data, mediaInfo: mi } : m.data, idx.lib(`${m.data.mediaType}:${m.data.id}`));
      const trailer = this.knownTrailer(m.data.mediaType === 'tv' ? 'tv' : 'movie', m.data.id, t.jellyfinId);
      return this.truthify({ ...t, providers: m.providers.length ? m.providers : undefined, official: Object.keys(m.official).length ? m.official : undefined, ...(trailer ? { trailer } : {}) });
    };
    const rows: Row[] = [];
    // (no indexer filter here: a shared row lists the same titles on every install, a title this server can't get shows as such, Edison 11 Dec)
    for (const r of pageRows) for (const m of r.items) if (m.data && (m.providers.length || Object.keys(m.official).length)) this.providerHints.set(tmdbTitleId(m.data.mediaType === 'tv' ? 'tv' : 'movie', m.data.id), { providers: m.providers, official: m.official });
    if (this.providerHints.size > 5000) this.providerHints.clear();
    // kids: certifications for every title on the page in one batch (shared cache, one time budget)
    const shown = new Map((await this.kidsSafe(s, pageRows.flatMap((r) => r.items.map(map).filter((t): t is TitleSummary => !!t)), deadline, late)).map((t) => [t.id, t]));
    const stats: RailStat[] = [];
    // titles a row leaves out because they are not out yet (in cinemas, a date ahead): they go to this page's Coming Soon instead of nowhere
    const notOutYet = new Map<string, TitleSummary>();
    for (const r of pageRows) {
      const official = r.layout === 'top10' && !!r.service && /top10-(movie|tv)$/.test(r.id);
      const items: RowItem[] = [];
      const why = new Map<string, number>();
      const drop = (reason: string) => why.set(reason, (why.get(reason) ?? 0) + 1);
      for (const m of r.items) {
        const t = map(m);
        if (!t) {
          drop('no TMDB data for the entry');
          continue;
        }
        const kept = shown.get(t.id);
        if (!kept) {
          drop('kids profile: certification unknown or above the ceiling');
          continue;
        }
        // `shown` is keyed by title, so a title that sits in several rows would carry the last row's chart position; each row keeps its own
        const title = { ...kept, providers: t.providers, official: t.official };
        // "show only titles that are actually available": a film or series that is not out yet belongs in Coming Soon (and on a studio's or
        // collection's own page, greyed with its date), never in Trending, a genre row or a service row
        // (decided from TMDB's own date, never from this server: a title one library already holds, or one this server's Radarr dates
        // differently, would otherwise sit in Trending on one install and in Coming Soon on another)
        // TMDB's first date can be a cinema run while the title itself says it is not out to watch yet (its digital date, e.g. The Hunger
        // Games: Sunrise on the Reaping in Trending on 15 Dec 2026, out Feb 2027): either one keeps it out of the row
        if (r.id !== 'coming-soon' && !r.id.startsWith('col-') && (isUnreleased(fromSeerr({ ...m.data!, mediaInfo: undefined }, null)) || isUnreleased(title))) {
          drop('not released yet (listed in Coming Soon)');
          if (!notOutYet.has(title.id)) notOutYet.set(title.id, title);
          continue;
        }
        // an official chart keeps its published numbers even when an entry couldn't be matched or shown
        const rank = official ? m.official[r.service!] : undefined;
        items.push(rank ? { title, rank } : { title });
      }
      // an official chart keeps the numbers it was published with (a title that couldn't be matched leaves a hole, never a wrong number);
      // a popularity ranking has no published numbers and runs 1..n
      if (r.layout === 'top10' && !official) items.forEach((it, n) => { if (it.rank) it.rank = n + 1; });
      // a rail that cannot fill a row is left out, not shown as a few stray posters: 8 titles for rails (the Top 10s and Coming soon keep the old floor, a kids profile's smaller pool 4)
      // a curated collection (col-…) is as long as its list (Laika has six films, Toy Story five): it only needs the 4 a brand page asks for
      // (the same floors on every install: never an install setting)
      const floor = r.id.startsWith('col-') ? 4 : r.layout === 'top10' || r.id === 'coming-soon' || s.profile.isKids ? 1 : 8;
      const hidden = items.length < floor;
      stats.push({ id: r.id, title: r.title, returned: hidden ? 0 : items.length, planned: r.items.length, eligible: r.eligible ?? r.items.length, cap: r.cap ?? null, dropped: [...why].map(([reason, count]) => ({ reason, count })), hidden, seeAll: null, sample: items.slice(0, 3).map((i) => i.title.title) });
      if (hidden) continue;
      // a category with no genre page of its own (Anime, International, Reality) opens the page that lists all of it; on a service page none does (it would widen past the service)
      const catSeeAll = r.category && !r.service ? CATEGORIES.find((c) => c.id === r.category)?.seeAll : undefined;
      const seeAll = r.category && genreById(r.category) ? (r.service ? `/browse?genre=${r.category}&sort=popular&service=${encodeURIComponent(r.service)}` : `/genre/${r.category}`) : catSeeAll ?? (r.id.startsWith('svc-') ? `/service/${r.service}` : seeAllFor(r.id, tag, r.service));
      stats[stats.length - 1]!.seeAll = seeAll ?? null;
      rows.push({ id: r.id, title: r.title, layout: r.layout, items, note: r.note, service: r.service, seeAll });
    }
    // Coming Soon leads with what is already in cinemas or nearest to out (Trending's "The Hunger Games" in its opening weeks was on no row at all)
    const soonRow = rows.find((r) => r.id === 'coming-soon');
    if (soonRow && notOutYet.size) {
      const have = new Set(soonRow.items.map((i) => i.title.id));
      const add = [...notOutYet.values()].filter((t) => !have.has(t.id)).sort((a, b) => (a.unreleased?.until ?? '9999').localeCompare(b.unreleased?.until ?? '9999'));
      soonRow.items = [...add.map((title) => ({ title })), ...soonRow.items];
      const st = stats.find((x) => x.id === 'coming-soon');
      if (st) st.returned = soonRow.items.length;
    }
    this.railStats.set(tag, { at: Date.now(), rails: stats });
    // the hero candidates: the chart rows first, then the first rows of the page (trending, new, popular), so the pick is scored over
    // a wide pool (popularity percentile, freshness, ready-to-play, rating, chart position) with variety, not just row one's order
    const chartRows = rows.filter((r) => r.layout === 'top10' || /^(trending|top|new|popular)/.test(r.id));
    const heroSrc = (chartRows.length ? chartRows : rows.slice(0, 1)).slice(0, 4).flatMap((r) => r.items.slice(0, 12).map((i) => i.title));
    // shared: what this server holds and which logos it has cached don't pick the hero
    const heroPick = pickHero(heroSrc.filter((t) => t.backdrop.kind === 'url'), 5, Date.now(), { shared: true });
    // the lettering of the title instead of its typed name: the hero waits a moment for a first answer, the 16:9 cards never do
    // the big title logo wherever a title is shown large: the hero, landscape / episode rows, and — because brand, service and
    // collection pages build their hero from the first titles of their poster rows — the first six titles of every row
    // hero slides first (every one of them, with room to answer), then the first titles of the first rows that brand / service /
    // collection pages draw their own hero from — both waits run together so the page is not held longer than the longer one
    const keyOf = (t: TitleSummary) => this.logoKey(t);
    const heroKeys = heroPick.map(keyOf).filter((x): x is string => !!x);
    const rowKeys = rows.slice(0, 8).flatMap((r) => r.items.slice(0, 5).map((i) => keyOf(i.title))).filter((x): x is string => !!x && !heroKeys.includes(x));
    // the hero's and the first row tiles' pictures must be the ones their title pages will show (the page waits for the same backdrop
    // verdict): read them in the same waits as the logos (a known verdict answers at once, so a warm Home waits for nothing)
    await Promise.all([this.logos.warm(heroKeys, 2500), this.logos.warm([...new Set(rowKeys)], 1200), ...heroKeys.map((k) => this.logos.warmBackdrop(k, 2500)), ...[...new Set(rowKeys)].map((k) => this.logos.warmBackdrop(k, 1200))]);
    const hero = heroPick.map((t) => this.withLogo(t));
    for (const r of rows) {
      const wide = r.layout === 'landscape' || r.layout === 'episode';
      // past the first six of a poster row: no logo lookup, but a backdrop verdict already known still applies (the peek / title page
      // shows that picture), without queueing new lookups for every tile
      r.items = r.items.map((i, n) => ({ ...i, title: wide || n < 6 ? this.withLogo(i.title) : this.withBackdrop(i.title, false) }));
    }
    const nf = rows.some((r) => r.id.includes('netflix'));
    return { rows, hero, attribution: [ATTRIBUTION.tmdb, ATTRIBUTION.justwatch, ...(nf ? [ATTRIBUTION.netflix] : [])], partial };
  }

  /**
   * A discover list behind a shared page (genre rows, Browse / See all): TMDB itself in a clock-aligned window when the token is set (the same
   * list on every install), Seerr otherwise or for a filter TMDB names differently.
   */
  private sharedDiscover(kind: 'movie' | 'tv', p: Record<string, string | number>): Promise<SeerrPage<SeerrResult>> {
    const tm = this.sharedTmdb;
    const tp = tm ? tmdbDiscoverParams(kind, p) : null;
    if (tm && tp) {
      const { page, ...rest } = tp;
      return this.cache.getAligned(`shared:discover:${kind}:${JSON.stringify(tp)}`, SHARED_WINDOW_MS, () => tm.discover(kind, rest, Number(page ?? 1)));
    }
    return (kind === 'movie' ? this.cs!.discoverMovies(p) : this.cs!.discoverTv(p)) as Promise<SeerrPage<SeerrResult>>;
  }

  /**
   * Seerr's own state for each title it tracks (requested, being fetched, blocklisted, a declined or failed request): the badge a title read
   * straight from TMDB would otherwise lack. Every search list reads TMDB itself, so this mirror is all of what Seerr's own search used to
   * add: its media records in the states a list shows (pending, processing; available / partial matter only before the library index is
   * read, which mapSeerr always waits for), its blocklist, and its latest requests (a declined or failed request's note). Read once a minute
   * in the background; a search never waits on a refresh, only on the very first read (at most 800 ms, no badges then).
   */
  private reqStates: { at: number; map: Map<string, SeerrMediaInfo> } | null = null;
  private reqLoading: Promise<Map<string, SeerrMediaInfo>> | null = null;
  private requestStates(): Promise<Map<string, SeerrMediaInfo>> {
    const empty = new Map<string, SeerrMediaInfo>();
    if (!this.seerr || !this.sharedTmdb) return Promise.resolve(empty);
    const cur = this.reqStates;
    if (cur && Date.now() - cur.at < 60_000) return Promise.resolve(cur.map);
    const load = (this.reqLoading ??= readSeerrStates(this.seerr)
      .then((map) => ((this.reqStates = { at: Date.now(), map }), map))
      .finally(() => (this.reqLoading = null)));
    // a stale mirror answers at once while the next read runs
    if (cur) return (void load.catch(() => undefined), Promise.resolve(cur.map));
    return withTimeout(load.catch(() => empty), 800, empty);
  }

  /** curated collections (shared/catalog/collections.ts): Home / Movies / Shows load their rows lazily, on scroll */
  private collectionsSvc: CollectionsService | null = null;
  get collections(): CollectionsService | null {
    if (!this.collectionsSvc && this.seerr) {
      this.collectionsSvc = new CollectionsService(this.seerr, this.merged, this.cfg.catalog.region, undefined, new Awards(this.cfg.cacheDir, this.wikidataFetch()));
      this.collectionsSvc.useTmdb(this.sharedTmdb);
    }
    return this.collectionsSvc;
  }

  /** one collection's row for this profile (kids: certifications checked like every catalog row); null = hidden */
  async collectionRow(s: Session, id: string, o: { kind?: 'movie' | 'tv'; date?: Date; limit?: number; anySeason?: boolean; budgetMs?: number; concurrency?: number } = {}): Promise<{ row: Row | null; partial: boolean }> {
    const svc = this.collections;
    if (!svc) return { row: null, partial: false };
    // a collection's own page (and the seasonal list built from them) waits for the real answer on a cold cache (right after a restart a
    // Home-sized budget answered "0 titles" and the Christmas page and seasonal list came back empty); Home lanes keep the short budget
    const deadline = Date.now() + Math.max(this.speed.homeBudgetMs, o.budgetMs ?? 0);
    const r = await this.mergedRows(s, (b) => svc.row(id, { kids: s.profile.isKids, kidsMaxCert: s.profile.maxCert, kind: o.kind, date: o.date, limit: o.limit, anySeason: o.anySeason, ...b, ...(o.concurrency ? { concurrency: o.concurrency } : {}) }).then((x) => (x ? [x] : [])), deadline);
    const row = r.rows[0] ? this.localizeTrailers(s, { hero: [], rows: [r.rows[0]] }).rows[0] : undefined;
    return { row: row ? { ...row, seeAll: `/collections/${id}` } : null, partial: r.partial };
  }

  private phases: McuPhases | null = null;
  private mcuPhases(): McuPhases {
    return (this.phases ??= new McuPhases(this.cfg.cacheDir, this.wikidataFetch()));
  }
  /** tests and the fake stack never call Wikidata: they use the copies saved with the app */
  private wikidataFetch(): typeof fetch {
    const offline = process.env.NODE_ENV === 'test' || !!process.env.VITEST;
    return offline ? () => Promise.reject(new Error('offline')) : this.fetchImpl;
  }

  /** a film's TMDB collection (film series), remembered for a week: a tile's series rows read hundreds of films and the answer rarely changes */
  private filmSeries = new Map<number, { at: number; col: number | null }>();
  /** the tiles' film series: a cache of their own, so the full page cache can't push them out before their 12 h are over */
  private readonly tileCache = new SwrCache(undefined, 500);
  private readonly tileLim = limiter(2);
  private async seriesOf(tmdbId: number): Promise<number | null> {
    const hit = this.filmSeries.get(tmdbId);
    if (hit && Date.now() - hit.at < 7 * 86_400_000) return hit.col;
    const col = await this.sharedTmdb!.collectionOf(tmdbId);
    if (this.filmSeries.size > 20_000) this.filmSeries.delete(this.filmSeries.keys().next().value!);
    this.filmSeries.set(tmdbId, { at: Date.now(), col });
    return col;
  }

  /**
   * A tile page's series rows (Edison 15 Dec 2026: "Marvel by sagas or etc"): the TMDB collections (film series) its own films belong
   * to (The Avengers, Iron Man, Toy Story …), each a row of every released part in release order, from TMDB's own records, so a new
   * film joins its row the day TMDB lists it and nothing is typed by hand. Only a series with at least two of the tile's films makes a
   * row; the biggest first. The tile's films are read from the same collections as its page (their 400 most popular), once per 12 h.
   *
   * This is thousands of TMDB reads for all the tiles, and an extra on the page, so it never runs wide: two tiles at a time in all
   * (whoever asks: a person going from tile to tile, the warm-up, 48 answers that expire together), one of them the warm-up at most, few
   * reads each. 25 Dec 2026: with no such limit, the server got no new picture for 8 minutes after a restart. `gentle` = the warm-up: it
   * waits for a new answer instead of taking the expired one, so its tiles really go one after the other, and it leaves gaps.
   */
  async tileSeries(s: Session, tileId: string, o: { gentle?: boolean } = {}): Promise<{ rows: Row[] }> {
    const brand = BRANDS.find((b) => b.id === tileId);
    if (!brand || !brand.collections?.length || !this.sharedTmdb || !this.seerr || (s.profile.isKids && !brand.kids)) return { rows: [] };
    const key = `tile-series:${tileId}:${s.profile.isKids ? `k${s.profile.maxCert ?? ''}` : 'a'}`;
    let whole = true;
    const answer = await this.tileCache.get(key, TILE_SERIES_TTL_MS, () => this.tileLim(async () => {
      const reads: ({ row: Row | null; partial: boolean } | null)[] = [];
      for (const id of brand.collections!) reads.push(await this.collectionRow(s, id, { limit: 400, budgetMs: 60_000, concurrency: o.gentle ? 2 : 4 }).catch(() => null));
      whole = reads.every((r) => r && !r.partial);
      const films = new Map<number, TitleSummary>();
      for (const r of reads) for (const it of r?.row?.items ?? []) if (it.title.kind === 'movie' && it.title.tmdbId) films.set(it.title.tmdbId, it.title);
      const pick = [...films.values()].sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, 400);
      const count = new Map<number, number>();
      const wide = o.gentle ? 2 : 4;
      for (let i = 0; i < pick.length; i += wide) {
        const some = pick.slice(i, i + wide);
        const known = some.every((t) => this.filmSeries.has(t.tmdbId!));
        const cols = await Promise.all(some.map((t) => this.seriesOf(t.tmdbId!).catch(() => null)));
        for (const c of cols) if (c) count.set(c, (count.get(c) ?? 0) + 1);
        if (o.gentle && !known) await new Promise((r) => setTimeout(r, 50));
      }
      const ids = [...count.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([c]) => c);
      const rows: Row[] = [];
      // Marvel: its phases (Wikidata's films by phase, catalog/mcu-phases.ts), each in release order, made only of the films the tile
      // itself lists: a film Wikidata names that the tile doesn't have, or that isn't out yet, is left out, never looked up or guessed
      if (tileId === 'marvel') {
        const byPhase = new Map<number, { saga: string; items: TitleSummary[] }>();
        for (const f of this.mcuPhases().films()) {
          const t = films.get(f.tmdb);
          if (!t || isUnreleased(t)) continue;
          const p = byPhase.get(f.phase) ?? byPhase.set(f.phase, { saga: f.saga, items: [] }).get(f.phase)!;
          p.items.push(t);
        }
        const day = (t: TitleSummary) => t.released ?? `${t.year}-07-01`;
        for (const [n, p] of [...byPhase.entries()].sort((a, b) => a[0] - b[0])) {
          if (p.items.length < 2) continue;
          rows.push({ id: `phase-${n}`, title: PHASE_NAMES[n] ?? `Phase ${n}`, layout: 'poster', items: p.items.sort((a, b) => day(a).localeCompare(day(b))).map((title) => ({ title })), ...(p.saga ? { note: p.saga } : {}) });
        }
      }
      for (const c of ids) {
        const col = await this.collection(s, `col-${c}`).catch(() => null);
        // released parts only (a part not out yet is on the page's Coming soon), in release order (tmdbCollection's own order)
        const items = (col?.items ?? []).filter((t) => !isUnreleased(t));
        if (!col || items.length < 2) continue;
        rows.push({ id: `series-${c}`, title: col.name.replace(/\s+collection$/i, ''), layout: 'poster', items: items.map((title) => ({ title })), seeAll: `/collection/col-${c}` });
      }
      return { rows };
    }), o.gentle ? TILE_SERIES_TTL_MS : Infinity);
    // worked out from lists that were still being built: right for now, but not the answer for the next 12 hours
    if (!whole) this.tileCache.invalidateWhere((k) => k === key);
    return answer;
  }

  /**
   * The collections in season for this profile that have at least a row's worth of titles (cached rows: cheap after the first call).
   * A row that could not be read in time or whose upstream failed is UNKNOWN, not empty: it stays in `ids` (a holiday tile is never
   * dropped because Seerr was slow on a cold install: a friend's fresh install showed Winter and Hanukkah but no Christmas, 11 Dec) and is
   * listed in `pending`, so the app asks again once the row has finished building in the background. Only a row that really came back
   * with fewer than four titles is left out.
   */
  async seasonalFilled(s: Session, date?: Date): Promise<{ ids: string[]; pending: string[] }> {
    // in season now AND behind the shelf's "Coming up" cards (New Year next to Christmas): the app keeps only cards listed here
    const at = date ?? new Date();
    const defs = seasonShelfCollections(at, { kids: s.profile.isKids });
    // a coming-up collection is read as on the day it opens (the planner builds a seasonal collection only inside its window)
    const res = await Promise.all(defs.map((d) => this.collectionRow(s, d.id, { limit: 20, date: openingDay(d, at, date), budgetMs: COLLECTION_PAGE_BUDGET_MS }).then((r) => ({ n: r.row?.items.length ?? 0, partial: r.partial }), () => ({ n: 0, partial: true }))));
    return classifySeasonal(defs.map((d) => d.id), res);
  }

  /** tiles change on their own, once a day, only on evidence that holds over several days (catalog/tile-keeper.ts) */
  private keeper: TileKeeper | null = null;
  tiles(): TileKeeper {
    if (!this.keeper) {
      this.keeper = new TileKeeper({
        store: this.state,
        audit: this.state.audit,
        tmdb: () => this.sharedTmdb,
        region: this.cfg.catalog.region,
        rowCount: rowCountVia((id) => this.collections ? this.collections.row(id, { limit: 20 }) : Promise.reject(new Error('no collections'))),
        services: async () => {
          if (!this.merged) return null;
          const m = await this.merged.providers();
          return new Map((Object.entries(m) as [ServiceId, number[] | undefined][]).flatMap(([k, v]) => (v?.length ? [[k, v] as const] : [])));
        },
      });
    }
    return this.keeper;
  }

  /**
   * build today's in-season collection rows (adults and each kids ceiling) ahead of the first visit: the season tiles and lanes (20 titles),
   * then the season pages behind those tiles (100, what web Brand.tsx asks for: a row is kept per day and length, so the short one didn't
   * help, and the first Christmas page after midnight on 25 Dec 2026 ran out of time and came up empty)
   */
  async warmSeasonal(ceilings: string[] = []): Promise<number> {
    const svc = this.collections;
    if (!svc) return 0;
    const now = new Date();
    const jobs = [20, 100].flatMap((limit) => [
      ...seasonShelfCollections(now).map((d) => () => svc.row(d.id, { limit, date: openingDay(d, now, undefined) })),
      ...ceilings.flatMap((c) => seasonShelfCollections(now, { kids: true }).map((d) => () => svc.row(d.id, { kids: true, kidsMaxCert: c, limit, date: openingDay(d, now, undefined) }))),
    ]);
    let n = 0;
    for (let i = 0; i < jobs.length; i += 3) n += (await Promise.all(jobs.slice(i, i + 3).map((j) => j().then((r) => (r ? 1 : 0), () => 0)))).reduce<number>((a, b) => a + b, 0);
    return n;
  }

  /** "Requested by You": the user's open requests (pending/processing), resolved to titles. */
  private async requestedRow(s: Session): Promise<Row | null> {
    if (!this.seerr || s.seerrUserId === undefined) return null;
    // stale-while-revalidate (60 s): a slow Seerr can't hold up a Home rebuild; request() clears it. Up to 50 (was 10): an open request
    // must never be hidden behind newer ones (12 Dec 2026: the 11th, from 30 Oct, was invisible); the janitor clears ones that can't arrive.
    const uid = s.seerrUserId;
    const r = await this.cache.get(`seerrreq:${uid}`, 60_000, () => this.seerr!.requests({ take: 50, requestedBy: uid, sort: 'added', filter: 'unavailable' }, uid)).catch(() => null);
    const idx = await this.tmdbIndex().catch(() => null);
    // a film the library holds is not "requested" any more, whatever Seerr still says (live, 12 Dec: Casablanca, Clayface and Shoplifters,
    // in Ready to play and partly watched, were still in this row); a show stays while a season of it is still on its way
    // a film you already played after asking for it arrived: it is in Continue Watching, not on its way (live, 12 Dec after PR 247: 9 of
    // 13 were films started and then cleared from the library, The Odyssey, Clayface, Casablanca ...); asked again later = requested again
    const arrived = (q: SeerrRequest): boolean => {
      const row = this.progress.ledger.get(s.userId, `movie:tmdb:${q.media!.tmdbId}`);
      return !!row && (row.played || row.positionSec > 0) && row.updatedAt >= (Date.parse(q.createdAt ?? '') || 0);
    };
    const open = (r?.results ?? []).filter((q) => q.media?.tmdbId && q.media.status !== 5 && !(q.media.mediaType !== 'tv' && (idx?.lib(`movie:${q.media.tmdbId}`) || arrived(q))));
    const titles = await Promise.all(
      open.map(async (q) => {
        const kind = q.media!.mediaType === 'tv' ? 'tv' : 'movie';
        const d = await (kind === 'movie' ? this.cs!.movie(q.media!.tmdbId!, s.seerrUserId) : this.cs!.tv(q.media!.tmdbId!, s.seerrUserId)).catch(() => null);
        if (!d) return null;
        return fromSeerr({ ...(d as object), id: q.media!.tmdbId!, mediaType: kind, genreIds: d.genres?.map((g) => g.id), mediaInfo: d.mediaInfo ?? q.media } as SeerrMovieResult | SeerrTvResult, idx ? idx.lib(`${kind}:${q.media!.tmdbId!}`) : undefined);
      }),
    );
    const items = titles.filter((t): t is TitleSummary => !!t).map((title) => ({ title }));
    return items.length ? { id: 'preparing', title: 'Requested by You', layout: 'poster', items } : null;
  }

  private async becauseYouWatched(s: Session, it: BaseItemDto | undefined, deadline?: number, onPartial?: () => void): Promise<Row | null> {
    if (!it || !this.seerr) return null;
    const tmdb = Number(it.ProviderIds?.Tmdb);
    // the same ranking as the title page's "You might also like" (TMDB's raw recommendations were often unrelated)
    const rel = await this.related(it.Type === BaseItemKind.Series ? 'tv' : 'movie', tmdb).catch(() => [] as SeerrMedia[]);
    if (!rel.length) return null;
    const titles = await this.playableOnly(await this.kidsSafe(s, await this.mapSeerr(rel, s), deadline, onPartial));
    if (!titles.length) return null;
    return { id: `byw-${tmdb}`, title: `Because you watched ${it.Name}`, layout: 'poster', items: titles.map((title) => ({ title })) };
  }

  /** recommendations list only what can be watched: nothing announced and not out yet, and (STREAM_AVAILABLE_ONLY) only what an indexer has */
  private async playableOnly(list: TitleSummary[]): Promise<TitleSummary[]> {
    const out = list.filter((t) => !isUnreleased(t));
    if (!onlyAvailable() || !out.length) return out;
    const ok = await this.findable.filter(out, 2500);
    return out.filter((t) => ok.has(t.id));
  }

  genres(): Genre[] {
    return GENRES.filter((g) => g.tmdbMovieId || g.tmdbTvId).map(({ synonyms: _s, ...g }) => g);
  }

  async genre(s: Session, id: string): Promise<{ genre: Genre; rows: Row[] }> {
    const g = genreById(id);
    if (!g) throw new HttpError(404, 'Unknown genre');
    const list = async (kind: TitleKind) => {
      if (!this.cs) return null;
      const keywords = await this.searchSvc.genreKeywords(s, id, kind);
      if (keywords === '') return null;
      const media = kind === 'movie' ? 'movie' : 'tv';
      return this.sharedDiscover(media, { ...discoverParams(kind, { genre: id }), ...(keywords ? { keywords } : {}), ...this.kidsParams(s, kind) }).catch(() => null);
    };
    const [movies, tv, local] = await Promise.all([
      list('movie'),
      list('show'),
      this.jf.items(s.token, s.userId, { genres: jellyfinGenreNames(g), limit: 40 }).catch(() => []),
    ]);
    const [nas, ms, ts] = await Promise.all([
      this.kidsSafe(s, this.nasTruth(local.map(fromJellyfin), 'drop')),
      movies ? this.kidsSafe(s, await this.mapSeerr(movies.results, s)) : [],
      tv ? this.kidsSafe(s, await this.mapSeerr(tv.results, s)) : [],
    ]);
    // (the genre's film and series rows are shared rows: no indexer filter, the same on every install; "In your library" is this server's own)
    // the genre rows are the first page of TMDB's discover; "See all" pages through the rest in Browse
    const rows: Row[] = [
      { id: 'g-nas', title: 'In your library', layout: 'poster', items: nas.map((title) => ({ title })), seeAll: `/browse?genre=${id}&where=nas` },
      { id: 'g-movies', title: `${g.name} Movies`, layout: 'poster', items: ms.map((title) => ({ title })), seeAll: `/browse?genre=${id}&kind=movie` },
      { id: 'g-shows', title: `${g.name} Shows`, layout: 'poster', items: ts.map((title) => ({ title })), seeAll: `/browse?genre=${id}&kind=show` },
    ];
    const { synonyms: _s, ...genre } = g;
    return { genre, rows: rows.filter((r) => r.items.length) };
  }

  /**
   * Browse: one page at a time through Seerr's discover (the whole TMDB catalog, filtered upstream by genre, decade,
   * rating, runtime, language and — for kids — certification), `hasMore` while TMDB has further pages. The NAS view
   * lists the library (≤ 200 per page) from Jellyfin.
   */
  /** how many titles the indexers have been asked about (found / not found), for the audit log */
  findableStats() {
    return { ...this.findable.stats(), seerrCalls: this.seerr?.callStats() };
  }

  /** TMDB's own result count per (kind, filters, scope): keeps a list's total the same on every page of it */
  private browseTotals = new Map<string, number>();

  async browse(s: Session, f0: BrowseFilters): Promise<BrowseResult> {
    // English by default; 'any' lifts the language filter, anything else is that original language
    let f: BrowseFilters = { ...f0, language: f0.language === 'any' ? undefined : f0.language || (f0.where === 'nas' || f0.service ? undefined : 'en') };
    const kinds: TitleKind[] = f.kind === 'movie' ? ['movie'] : f.kind === 'show' ? ['show'] : ['movie', 'show'];
    const page = Math.max(1, Math.min(Math.floor(500 / BROWSE_UPSTREAM_PAGES), Math.floor(f.page ?? 1)));
    let items: TitleSummary[] = [];
    let total = 0;
    let hasMore = false;
    // a service page's "See all": only what that service carries here. An unknown service or one without provider ids is an empty list, never everything.
    let scope: Record<string, string> = {};
    if (f.service) {
      const ids = (((await this.merged?.providers().catch(() => ({}))) ?? {}) as Record<string, number[]>)[f.service];
      if (!ids?.length) return { items: [], total: 0, page, hasMore: false };
      scope = { watchProviders: ids.join('|'), watchRegion: this.cfg.catalog.region };
      // a service's whole catalogue: every released title on it, however few people rated it (the vote floor is for the unscoped "popular" lists)
      if (!f.minScore) scope.voteCountGte = '0';
    }
    if (f.where === 'nas' || !this.seerr) {
      // the whole library, newest / A-Z / rated ... a page at a time (it used to stop at 200 titles with no second page)
      const lib = await this.searchSvc.library(s);
      const per = BROWSE_UPSTREAM_PAGES * 20;
      const all = applyFilters([...lib.titles.values()].filter((t) => kinds.includes(t.kind)), { ...f, language: undefined, where: 'all' });
      return { items: all.slice((page - 1) * per, page * per), total: all.length, page, hasMore: page * per < all.length };
    } else {
      // one Browse page = BROWSE_UPSTREAM_PAGES TMDB pages (3 × 20 = 60 per media type): a TV client fetches few, big pages instead of many small
      // ones. Pages past TMDB's last one are skipped; the answers of one kind are merged without repeats (discover can repeat a title across pages).
      const first = (page - 1) * BROWSE_UPSTREAM_PAGES + 1;
      const sizes = new Map<TitleKind, number>();
      let byKeyword = false;
      const perKind = await Promise.all(kinds.map(async (k) => {
        const keywords = await this.searchSvc.genreKeywords(s, f.genre, k);
        if (keywords === '') return [];
        if (keywords) byKeyword = true;
        const only = { ...scope, ...(keywords ? { keywords } : {}) };
        const one = (n: number) => (k === 'movie' ? this.sharedDiscover('movie', { ...discoverParams('movie', { ...f, page: n }), ...this.kidsParams(s, 'movie'), ...only, page: n }) : this.sharedDiscover('tv', { ...discoverParams('show', { ...f, page: n }), ...this.kidsParams(s, 'show'), ...only, page: n })).catch(() => null);
        const got = await Promise.all(Array.from({ length: BROWSE_UPSTREAM_PAGES }, (_, i) => one(first + i)));
        // the size of this list, remembered: a page past the end of ONE media type (a service has more films than shows) says nothing, and the total must not shrink as you scroll
        const tk = `${k}|${JSON.stringify({ ...f, page: 0 })}|${JSON.stringify(scope)}`;
        const sized = got.find((p) => p && p.totalResults);
        if (sized) this.browseTotals.set(tk, Math.min(10_000, sized.totalResults ?? 0)); // TMDB serves 500 pages at most
        else if (page > 1 && !this.browseTotals.has(tk)) {
          const p1 = await one(1);
          if (p1?.totalResults) this.browseTotals.set(tk, Math.min(10_000, p1.totalResults));
        }
        sizes.set(k, this.browseTotals.get(tk) ?? 0);
        if (this.browseTotals.size > 500) this.browseTotals.delete(this.browseTotals.keys().next().value as string);
        return got.map((p, i) => (p && first + i <= (p.totalPages ?? first + i) ? p : null));
      }));
      for (const pages of perKind) {
        const seen = new Set<number>();
        let last = 0;
        for (const p of pages) {
          if (!p) continue;
          const fresh = p.results.filter((r) => !seen.has(r.id) && !!seen.add(r.id));
          // belt and braces on top of the upstream filter: a title whose original language is known and differs stays out
          const rs = f.language ? fresh.filter((r) => !(r as { originalLanguage?: string }).originalLanguage || (r as { originalLanguage?: string }).originalLanguage === f.language) : fresh;
          items.push(...(await this.mapSeerr(rs, s)));
          last = Math.max(last, p.page ?? 0);
        }
        const any = pages.find((p) => p);
        total += sizes.get(kinds[perKind.indexOf(pages)]!) ?? 0;
        if (any) {
          if ((any.totalPages ?? 0) > Math.max(last, first + BROWSE_UPSTREAM_PAGES - 1)) hasMore = true;
        }
      }
      // (a title found by its keyword doesn't name the genre itself: Double Indemnity says Crime, never Noir)
      if (byKeyword) f = { ...f, genre: undefined };
      // both media types on one page: interleave by popularity so a page isn't all films then all shows
      if (kinds.length > 1 && (f.sort ?? 'popular') === 'popular') items.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
    }
    items = await this.kidsSafe(s, applyFilters(items, { ...f, sort: kinds.length > 1 ? f.sort : undefined }));
    // only what can be watched: a title that is not out yet is in Coming Soon, never in Browse (15 Dec 2026: The Hunger Games: Sunrise on the Reaping on page 1)
    items = items.filter((t) => !isUnreleased(t));
    // (no indexer filter: Browse and every "See all" behind a shared row list the same titles on every install, Edison 11 Dec 2026)
    return { items, total: Math.max(total, items.length), page, hasMore };
  }

  // ---------- title ----------
  async title(s: Session, _kind: TitleKind, id: string): Promise<TitleDetail> {
    const cid = parseCutId(id);
    if (cid) return this.cutTitle(s, cid, id);
    const pid = parseTitleId(id);
    if (!pid) throw new HttpError(400, 'Bad title id');
    let jfItem: BaseItemDto | undefined;
    let base: TitleSummary;
    let cast: Credit[] = [];
    let crew: Credit[] = [];
    let tagline: string | undefined;
    let collection: string | undefined;
    let seerrSeasons: Season[] | undefined;
    let collectionTmdb: number | undefined;
    let trailerFromDetail: TrailerRef | undefined;
    let facts: TitleFacts | undefined;
    let videos: TitleVideo[] | undefined;
    let videosPending = false;
    let specialsPending = false;
    // My List ✓ for a title on the watchlist (Jellyfin's favourite flag only knows titles on the NAS): read alongside the detail
    const wlKeysP = withTimeout(this.watchlistKeys(s).catch(() => null), 2000, null);
    if (pid.src === 'tmdb') {
      if (!this.seerr) throw this.notSetUp('titles', 'Seerr', 'SEERR_URL and SEERR_API_KEY');
      // the Seerr detail and the library index together (they were one after the other)
      const detailP: Promise<SeerrMovieDetails | SeerrTvDetails> = pid.kind === 'movie' ? this.cs!.movie(pid.tmdbId, s.seerrUserId) : this.cs!.tv(pid.tmdbId, s.seerrUserId);
      void detailP.catch(() => undefined);
      // the trailer list from TMDB itself, asked alongside the detail (not after it)
      const videosP = this.tmdbVideos(pid.kind, pid.tmdbId);
      // the logo and the background too: the page waits for them further down (one lookup brings both)
      void this.logos.warm([`tmdb-${pid.kind}-${pid.tmdbId}`], 0);
      const idx = await this.tmdbIndex();
      let jfId = idx.get(`${pid.kind}:${pid.tmdbId}`);
      if (pid.kind === 'movie') {
        const d = (await detailP) as SeerrMovieDetails;
        // Seerr asks TMDB in one language: when it found nothing to show, ask TMDB itself (every clip the title has)
        // TMDB's own list first (official flag, language, date: the main trailer), Seerr's when there is no token / no answer
        const tv = await videosP;
        const fromTmdb = !!tv?.length && !!pickTrailer(tv);
        let rv = fromTmdb ? tv : (d.relatedVideos ?? tv);
        trailerFromDetail = this.noteTrailer('movie', pid.tmdbId, rv, d.title, fromTmdb ? 'tmdb' : 'seerr') ?? undefined;
        // the trailer in this profile's language (original language by default: an anime's Japanese PV, not the English dub)
        this.noteOriginal('movie', pid.tmdbId, d.originalLanguage);
        const tl = this.trailerLang(s, 'movie', pid.tmdbId, [id]);
        if (tl) {
          const lv = await this.tmdbVideosIn('movie', pid.tmdbId, tl);
          if (lv?.length) {
            rv = lv;
            trailerFromDetail = this.noteTrailer('movie', pid.tmdbId, lv, d.title, 'tmdb', tl) ?? trailerFromDetail;
          }
        }
        facts = titleFacts('movie', d);
        videos = extraVideos({ ...d, relatedVideos: rv }, trailerFromDetail?.key);
        const cert = d.releases?.results?.find((r) => r.iso_3166_1 === 'US')?.release_dates?.find((x) => x.certification)?.certification;
        base = { ...fromSeerr({ ...d, mediaType: 'movie', genreIds: d.genres?.map((g) => g.id) }, jfId ?? null), cert: cert || undefined, runtimeMin: d.runtime };
        cast = (d.credits?.cast ?? []).slice(0, 20).map((c) => ({ personId: tmdbPersonId(c.id), name: c.name, role: c.character ?? '', department: 'Acting', photo: tmdbImg('w185', c.profilePath) ?? { kind: 'proc', seed: String(c.id), label: c.name, variant: 'person' } }));
        crew = pickTitleCrew(d.credits?.crew ?? []).map((c) => ({ personId: tmdbPersonId(c.id), name: c.name, role: c.job ?? '', department: c.job === 'Director' ? 'Directing' : c.department === 'Writing' ? 'Writing' : 'Production', photo: tmdbImg('w185', c.profilePath) ?? { kind: 'proc', seed: String(c.id), label: c.name, variant: 'person' } }));
        tagline = d.tagline || undefined;
        // every source's dates, so one wrong date does not decide alone (releaseGate reads them just below)
        this.releases.noteFilm(pid.tmdbId, this.factsOf(d));
        collection = d.collection?.name;
        collectionTmdb = d.collection?.id;
        // two items for one TMDB id: the title page is about the one Seerr points at
        if (idx.all(`movie:${pid.tmdbId}`).length > 1) jfId = idx.pick(`movie:${pid.tmdbId}`, d.mediaInfo ?? {});
        base = { ...base, jellyfinId: jfId ?? base.jellyfinId };
      } else {
        const d = (await detailP) as SeerrTvDetails;
        // Seerr asks TMDB in one language: when it found nothing to show, ask TMDB itself (every clip the title has)
        // TMDB's own list first (official flag, language, date: the main trailer), Seerr's when there is no token / no answer
        const tv = await videosP;
        const fromTmdb = !!tv?.length && !!pickTrailer(tv);
        let rv = fromTmdb ? tv : (d.relatedVideos ?? tv);
        trailerFromDetail = this.noteTrailer('tv', pid.tmdbId, rv, d.name, fromTmdb ? 'tmdb' : 'seerr') ?? undefined;
        // the trailer in this profile's language (original language by default: an anime's Japanese PV, not the English dub)
        this.noteOriginal('tv', pid.tmdbId, d.originalLanguage);
        const tl = this.trailerLang(s, 'tv', pid.tmdbId, [id]);
        if (tl) {
          const lv = await this.tmdbVideosIn('tv', pid.tmdbId, tl);
          if (lv?.length) {
            rv = lv;
            trailerFromDetail = this.noteTrailer('tv', pid.tmdbId, lv, d.name, 'tmdb', tl) ?? trailerFromDetail;
          }
        }
        facts = titleFacts('show', d);
        videos = extraVideos({ ...d, relatedVideos: rv }, trailerFromDetail?.key);
        // the seasons' own videos: with the page once they are known, else the page asks for them after it is drawn (showVideos)
        const more = this.seasonVideosKnown(pid.tmdbId, (d.seasons ?? []).map((x) => x.seasonNumber), tl);
        if (more) videos = withSeasonVideos(videos, more, trailerFromDetail?.key);
        else videosPending = true;
        specialsPending = hasSpecials(d.seasons);
        const cert = d.contentRatings?.results?.find((r) => r.iso_3166_1 === 'US')?.rating;
        base = { ...fromSeerr({ ...d, mediaType: 'tv', genreIds: d.genres?.map((g) => g.id) }, jfId ?? null), cert, runtimeMin: d.episodeRunTime?.[0] };
        cast = (d.credits?.cast ?? []).slice(0, 20).map((c) => ({ personId: tmdbPersonId(c.id), name: c.name, role: c.character ?? '', department: 'Acting', photo: tmdbImg('w185', c.profilePath) ?? { kind: 'proc', seed: String(c.id), label: c.name, variant: 'person' } }));
        crew = (d.createdBy ?? []).map((c) => ({ personId: tmdbPersonId(c.id), name: c.name, role: 'Creator', department: 'Directing', photo: tmdbImg('w185', c.profilePath) ?? { kind: 'proc', seed: String(c.id), label: c.name, variant: 'person' } }));
        tagline = d.tagline || undefined;
        if (!jfId) {
          // every season (The Simpsons has 38), fetched a few at a time
          const seasons = (d.seasons ?? []).filter((x) => x.seasonNumber > 0);
          const full = await mapLimit(seasons, 6, (x) => this.cs!.season(pid.tmdbId, x.seasonNumber, s.seerrUserId).catch(() => x));
          // a series-only match (Seerr says the show is available / partly there, but no Jellyfin item) is not an episode being Ready: Play on it would find nothing
          const epAvail = seriesOnlyEpisodeAvailability(base.availability);
          // an announced season TMDB lists with no episodes yet (Severance S3, Bluey S4) is not a season anyone can open: no empty tile.
          // A season whose episode list could not be read (the fallback above) still has its episode count and stays.
          seerrSeasons = full.filter((x) => (x.episodes?.length ?? 0) > 0 || ((x as { episodeCount?: number }).episodeCount ?? 0) > 0).map((x) => ({
            number: x.seasonNumber,
            name: x.name ?? `Season ${x.seasonNumber}`,
            availability: epAvail,
            episodes: (x.episodes ?? []).map((e) => ({
              id: `tmdbep-${pid.tmdbId}-${e.seasonNumber}-${e.episodeNumber}`, showId: id, season: e.seasonNumber, number: e.episodeNumber, title: e.name, overview: e.overview ?? '',
              runtimeMin: d.episodeRunTime?.[0] ?? 0, still: tmdbImg('w500', e.stillPath) ?? { kind: 'proc', seed: `${id}-${e.id}`, label: e.name, variant: 'still' }, availability: epAvail, airDate: e.airDate ?? undefined,
            })),
          }));
        }
      }
      if (base.jellyfinId) jfItem = await this.jf.itemCached(s.token, s.userId, base.jellyfinId).catch(() => undefined);
    } else {
      jfItem = await this.jf.itemCached(s.token, s.userId, pid.itemId);
      base = fromJellyfin(jfItem);
      ({ cast, crew } = creditsFromJellyfin(jfItem));
      tagline = jfItem.Taglines?.[0] ?? undefined;
      // opened by its library id: its videos are TMDB's all the same
      const tmdb = Number(jfItem.ProviderIds?.Tmdb) || 0;
      const on = jfItem.Type === BaseItemKind.Series ? 'tv' : jfItem.Type === BaseItemKind.Movie ? 'movie' : undefined;
      const list = on && tmdb ? await withTimeout(this.tmdbVideos(on, tmdb), 1500, undefined) : undefined;
      if (on && list) {
        trailerFromDetail = this.noteTrailer(on, tmdb, list, base.title, 'tmdb') ?? undefined;
        videos = extraVideos({ relatedVideos: list }, trailerFromDetail?.key);
      }
    }
    if (jfItem) {
      const local = fromJellyfin(jfItem);
      base = { ...base, unreleased: undefined, jellyfinId: jfItem.Id, availability: { state: 'ready' }, badges: local.badges, user: local.user, addedOn: local.addedOn, cert: base.cert ?? local.cert, runtimeMin: base.runtimeMin ?? local.runtimeMin };
      if (!cast.length) ({ cast, crew } = creditsFromJellyfin(jfItem));
    }
    if (!jfItem && pid.src === 'tmdb') {
      const truth = await this.truth.index().catch(() => null);
      base = this.truthify(base, truth);
      if (pid.kind === 'movie' && base.unreleased) this.releases.refused(`movie:${pid.tmdbId}`, 'page', this.releases.film(pid.tmdbId, this.truth.releaseDates(truth, pid.tmdbId)), base.title);
    }
    // a copy Jellyfin never probed (on-demand files on the streaming mount; every series item): Radarr / Sonarr's read of the
    // file(s) gives the 4K / Dolby Vision / Atmos labels. A real Jellyfin read wins; a page without a copy gets none.
    if (base.tmdbId && (base.availability.state === 'ready' || base.availability.state === 'partial') && noQualityBadges(base.badges)) {
      const arr = await this.truth.badges(base.kind === 'show' ? 'tv' : 'movie', base.tmdbId).catch(() => undefined);
      if (arr?.length) base = { ...base, badges: [...new Set([...(base.badges ?? []), ...arr])] };
    }
    {
      const k = this.logoKey(base);
      if (k) await this.logos.warm([k], 2500);
      base = this.withLogo(base);
      // the page background: the best textless widescreen art TMDB has for it (same rules for every title), full size
      if (k) {
        await this.logos.warmBackdrop(k, 1500);
        const cur = base.backdrop.kind === 'url' ? /tmdb:[^:]+:(\/[A-Za-z0-9_-]+\.(?:jpg|png|webp))/.exec(decodeURIComponent(base.backdrop.url))?.[1] : undefined;
        const bd = this.logos.peekBackdrop(k, cur);
        if (bd) base = { ...base, backdrop: bd };
      }
    }
    if (s.profile.isKids && !allowedForProfile(base, s.profile)) throw new HttpError(403, 'This title is not available on this profile');
    if (!base.user?.inMyList && base.tmdbId && (await wlKeysP)?.has(`${base.kind === 'show' ? 'tv' : 'movie'}:${base.tmdbId}`)) base = { ...base, user: { ...base.user, inMyList: true } };
    // on the NAS: the button says what Play will do, so it reads the place Play starts from (the ledger's, unless Jellyfin's is newer)
    if (jfItem && base.kind === 'movie') {
      const tmdb = Number(jfItem.ProviderIds?.Tmdb) || base.tmdbId;
      const u = tmdb ? ledgerUser(this.state.ledger.get(s.userId, movieKey(tmdb)), jfItem.UserData) : undefined;
      if (u) base = { ...base, user: { ...base.user, ...u } };
    }
    // not on the NAS (never was, or evicted): the ledger still knows this profile's place
    if (!jfItem && pid.src === 'tmdb') {
      if (pid.kind === 'movie') {
        const r = this.state.ledger.get(s.userId, movieKey(pid.tmdbId));
        if (r) base = { ...base, user: { ...base.user, progress: resumable(r) ? rowProgress(r) : undefined, positionSec: resumable(r) ? r.positionSec : undefined, played: r.played } };
      } else if (seerrSeasons) {
        const rows = new Map(this.state.ledger.byTitle(`ep:tmdb:${pid.tmdbId}`).filter((r) => r.profile === s.userId).map((r) => [`${r.season}:${r.episode}`, r]));
        seerrSeasons = seerrSeasons.map((q) => ({ ...q, episodes: q.episodes.map((e) => {
          const at = this.order.toLibrary(pid.tmdbId, { season: e.season, episode: e.number });
          const r = rows.get(`${at.season}:${at.episode}`);
          return r ? { ...e, user: { progress: resumable(r) ? rowProgress(r) : undefined, positionSec: resumable(r) ? r.positionSec : undefined, played: r.played } } : e;
        }) }));
      }
    }

    let seasons: Season[] | undefined = seerrSeasons;
    let nextEpisodeId: string | undefined;
    /** the next episode is not out yet: an episode that is here speaks for the show's languages */
    let langEpisodeId: string | undefined;
    // round 9: per-episode state from Sonarr (only that episode is ever fetched): Get / Searching / Adding to library
    const showTmdb = base.kind === 'show' ? (pid.src === 'tmdb' ? pid.tmdbId : Number(jfItem?.ProviderIds?.Tmdb) || undefined) : undefined;
    const epStatesP = base.kind === 'show' && showTmdb ? this.episodeStates(s, showTmdb) : Promise.resolve(null);
    if (base.kind === 'show' && jfItem?.Id) {
      const sid = jfItem.Id;
      // per-user 30 s cache (a progress report / mark watched drops it): back-and-forth between a show and Home
      const [jfSeasons, eps, nextUp] = await Promise.all([
        this.jf.userCached(s.userId, `seasons:${sid}`, () => this.jf.seasons(s.token, s.userId, sid)),
        this.jf.userCached(s.userId, `episodes:${sid}`, () => this.jf.episodes(s.token, s.userId, sid)),
        this.jfNextOf(s, sid),
      ]);
      // the library's own specials; those TMDB lists for a page opened by its library id, when its details are at hand
      specialsPending ||= jfSeasons.some((x) => x.IndexNumber === 0);
      seasons = jfSeasons
        .filter((x) => (x.IndexNumber ?? 0) > 0)
        .map((x) => ({ number: x.IndexNumber ?? 0, name: x.Name ?? `Season ${x.IndexNumber}`, availability: { state: 'ready' as const }, episodes: eps.filter((e) => e.SeasonId === x.Id).map((e) => episodeFrom(e, base.id)) }));
      seasons = this.withLedgerPlaces(s, this.showKeys(jfItem, showTmdb), seasons, eps);
      const n = nextUp;
      nextEpisodeId = n ? `jfep-${n.Id}` : seasons[0]?.episodes[0]?.id;
      // episodes TMDB lists that aren't on the NAS: listed too, each with its own "Get" (only with Sonarr: that's what gets one)
      // an episode Jellyfin lists but Sonarr says has no file any more (deleted) is a ghost: shown as "Get", not playable
      const gone = await epStatesP;
      if (gone) seasons = seasons.map((q) => ({ ...q, episodes: q.episodes.map((e) => (gone.get(`${e.season}:${e.number}`)?.state === 'get' ? { ...e, availability: { state: 'ondemand' as const } } : e)) }));
      if (showTmdb && this.episodes.enabled) seasons = await withTimeout(this.withMissingEpisodes(s, showTmdb, base.id, seasons, await epStatesP), this.speed.titleEpisodesBudgetMs, this.inTmdbOrder(showTmdb, seasons), () => console.warn(`[title] episode list for tmdb ${showTmdb} not ready in ${this.speed.titleEpisodesBudgetMs} ms: showing only the episodes on the NAS`));
      if (!specialsPending && showTmdb && pid.src === 'jf' && this.episodes.enabled) specialsPending = hasSpecials((await withTimeout(this.tvDetails(s, showTmdb), 50, null))?.seasons);
    } else if (seasons) {
      const st = await epStatesP;
      if (st) seasons = seasons.map((q) => ({ ...q, episodes: q.episodes.map((e) => {
        const at = showTmdb ? this.order.toLibrary(showTmdb, { season: e.season, episode: e.number }) : { season: e.season, episode: e.number };
        return { ...e, availability: episodeAvailability(st.get(`${at.season}:${at.episode}`)?.state, e.availability) };
      }) }));
      // on demand: resume the episode in progress, else the one after the last finished
      const eps = seasons.flatMap((q) => q.episodes);
      const lastPlayed = eps.map((e, i) => (e.user?.played ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
      nextEpisodeId = (eps.find((e) => e.user?.progress) ?? eps[lastPlayed + 1] ?? eps[0])?.id;
    }
    // Sonarr's rows are under the library's numbers, this list under TMDB's (pipeline/episode-order.ts)
    const libKey = (e: Episode): string => {
      const at = showTmdb ? this.order.toLibrary(showTmdb, { season: e.season, episode: e.number }) : { season: e.season, episode: e.number };
      return `${at.season}:${at.episode}`;
    };
    // out although TMDB's date is ahead: Sonarr's own air day has come, or a later episode of the season has aired
    const episodeOut = (e: Episode, states: Map<string, { state: EpisodeState; ep?: SonarrEpisodeDates }> | null): boolean => {
      if (showTmdb && e.season > 0 && episodeDateDoubtful(seasons?.find((q) => q.number === e.season)?.episodes ?? [], e.number, Date.now())) return true;
      const own = states?.get(libKey(e))?.ep;
      return !!own?.airDate && !episodeGate({ airDate: own.airDate, airDateUtc: own.airDateUtc }, Date.now()).unreleased;
    };
    // Play on the show starts where this profile is in it (the Continue Watching rule), whatever Jellyfin's own list says
    const place = base.kind === 'show' && seasons ? this.progress.placeIn(s.userId, this.showKeys(jfItem, showTmdb)) : null;
    if (place && seasons) {
      // the ledger holds the library's numbers, this list TMDB's: the one after a finished episode is counted in TMDB's
      const row = { season: place.row.season!, episode: place.row.episode! };
      const seen = showTmdb && this.episodes.enabled ? this.order.toTmdb(showTmdb, row) : row;
      const [sn, en] = [seen.season, place.kind === 'next' ? seen.episode + 1 : seen.episode];
      const all = seasons.flatMap((q) => q.episodes).filter((e) => e.season > 0 || e.season === sn);
      const want = all.find((e) => e.season === sn && e.number === en) ?? (place.kind === 'next' && sn > 0 ? all.filter((e) => e.season > sn || (e.season === sn && e.number > en)).sort((a, b) => a.season - b.season || a.number - b.number)[0] : undefined);
      // not out yet: still this one, and Play says its day. It used to fall back to the oldest episode in the library (30 Dec 2026)
      if (want) {
        if (tmdbUnreleased(want.airDate, want.availability.state === 'ready' || want.availability.state === 'partial' || episodeOut(want, await epStatesP), Date.now())) langEpisodeId = nextEpisodeId;
        nextEpisodeId = want.id;
      }
      // the show's list came without it (TMDB slow, no Sonarr): the one it waits for is added, so Play never names the oldest episode here
      const wait = want || !showTmdb ? undefined : await withTimeout(this.nextOutOf(s, showTmdb, place).catch(() => undefined), 800, undefined);
      if (wait) {
        const id = `tmdbep-${showTmdb}-${wait.season}-${wait.number}`;
        const e: Episode = { id, showId: base.id, season: wait.season, number: wait.number, title: `Episode ${wait.number}`, overview: '', runtimeMin: base.runtimeMin ?? 0, still: base.backdrop, availability: { state: 'ondemand' }, airDate: wait.unreleased.until };
        const q = seasons.find((x) => x.number === wait.season);
        seasons = q ? seasons.map((x) => (x === q ? { ...x, episodes: [...x.episodes, e].sort((x1, x2) => x1.number - x2.number) } : x)) : [...seasons, { number: wait.season, name: `Season ${wait.season}`, availability: { state: 'ondemand' as const }, episodes: [e] }].sort((x1, x2) => x1.number - x2.number);
        langEpisodeId = nextEpisodeId;
        nextEpisodeId = id;
      }
    }
    // episodes that have not aired and are not on the NAS: Play / Get are disabled with "Not released yet — <date>" (TMDB / Sonarr air date)
    if (seasons) {
      const nowMs = Date.now();
      const states = await epStatesP;
      seasons = seasons.map((q) => ({ ...q, episodes: q.episodes.map((e) => {
        const u = tmdbUnreleased(e.airDate, e.availability.state === 'ready' || e.availability.state === 'partial', nowMs);
        return !u ? e : episodeOut(e, states) ? { ...e, listed: u.until } : { ...e, unreleased: u };
      }) }));
    }
    const src = jfItem?.MediaSources?.[0];
    const streams = jfItem?.MediaStreams ?? src?.MediaStreams ?? [];
    const video = streams.find((x) => x.Type === 'Video');
    // the title menu's languages: a show has no tracks of its own, so the episode Play would start speaks for it (one cached item read)
    let langStreams = streams;
    const langFrom = langEpisodeId ?? nextEpisodeId;
    if (base.kind === 'show' && !streams.length && langFrom?.startsWith('jfep-')) {
      const ep = await withTimeout(this.jf.itemCached(s.token, s.userId, langFrom.slice(5)).catch(() => undefined), 1500, undefined);
      langStreams = ep?.MediaStreams ?? ep?.MediaSources?.[0]?.MediaStreams ?? [];
    }
    const audio = langStreams.filter((x) => x.Type === 'Audio');
    const trailer: TrailerRef | undefined = (jfItem?.LocalTrailerCount ?? 0) > 0 ? { kind: 'local', name: 'Trailer' } : trailerFromDetail;
    if (jfItem?.Id && (jfItem.LocalTrailerCount ?? 0) > 0) this.localTrailers.add(jfItem.Id);
    return {
      ...base,
      ...(trailer ? { trailer } : {}),
      ...(facts ? { facts } : {}),
      ...(videos?.length ? { videos } : {}),
      ...(videosPending ? { videosPending } : {}),
      ...(specialsPending ? { specialsPending } : {}),
      tagline,
      collection,
      cast,
      crew,
      seasons,
      nextEpisodeId,
      audioLanguages: audio.map((a) => a.DisplayTitle ?? a.Language ?? '').filter(Boolean),
      subtitleLanguages: langStreams.filter((x) => x.Type === 'Subtitle').map((a) => a.DisplayTitle ?? a.Language ?? '').filter(Boolean),
      // a dialect / variant the track names stays itself (Mandarin and Cantonese are two choices, never one "Chinese")
      // "..." menu > More audio languages: only while asking is switched on (AUDIO_REQUESTS=on: kept off until a lined-up language has been
      // played live on desktop and Fire TV, Edison's 13 Dec rule) and the server can fetch a second copy
      ...(langStreams.length && this.companions?.cfg.enabled && /^(on|1|true)$/i.test(process.env.AUDIO_REQUESTS ?? '') ? { canAddAudio: true } : {}),
      ...(langStreams.length ? { audioLangCodes: [...new Set(audio.map((a) => streamLang(a, 'audio')).filter((c) => c && c !== 'und'))], subtitleLangCodes: [...new Set(langStreams.filter((x) => x.Type === 'Subtitle').map((a) => streamLang(a, 'sub')).filter((c) => c && c !== 'und'))] } : {}),
      source: src ? { container: (src.Container ?? '').toUpperCase(), video: video?.DisplayTitle ?? '', audio: audio[0]?.DisplayTitle ?? '', sizeGb: src.Size ? Math.round(src.Size / 1e8) / 10 : undefined, bitrateMbps: src.Bitrate ? Math.round(src.Bitrate / 1e5) / 10 : undefined, path: src.Path ?? undefined } : undefined,
      extras: [
        ...((jfItem?.LocalTrailerCount ?? 0) > 0 ? [{ id: `${base.id}-trailer`, title: 'Trailer', kind: 'Trailer' as const, runtimeMin: 2 }] : []),
        ...(await this.libraryExtras(s, jfItem)),
      ],
      collectionId: collection ? `col-${collectionTmdb ?? collection}` : undefined,
      ...(this.providerHints.get(base.id) ?? {}),
      ...(await this.cutsOf(s, base, jfItem)),
    };
  }

  /** deleted scenes, featurettes ... that lie beside the library's copy */
  private async libraryExtras(s: Session, item?: BaseItemDto): Promise<TitleExtra[]> {
    if (!item?.Id || !((item.SpecialFeatureCount ?? 0) > 0)) return [];
    const list = await withTimeout(this.jf.specialFeatures(s.token, s.userId, item.Id).catch(() => []), 1500, []);
    return list.flatMap((x) => {
      const kind = EXTRA_KIND[x.ExtraType ?? 'Unknown'];
      if (!x.Id || !kind) return [];
      const still = jfImg(x.Id, 'Primary', x.ImageTags?.Primary, 640);
      return [{ id: x.Id, title: x.Name ?? kind, kind, runtimeMin: Math.round(ticksToSec(x.RunTimeTicks) / 60), play: `feature-${x.Id}`, ...(still ? { still } : {}) }];
    });
  }

  /** a show page's whole video list, its seasons' included; `title` has refused a profile that may not see the show */
  async showVideos(s: Session, id: string): Promise<TitleVideo[]> {
    const t = await this.title(s, 'show', id);
    const pid = parseTitleId(id);
    if (!t.videosPending || pid?.src !== 'tmdb' || !this.cs) return t.videos ?? [];
    const d = await this.cs.tv(pid.tmdbId, s.seerrUserId);
    const lists = await this.seasonVideos(pid.tmdbId, (d.seasons ?? []).map((x) => x.seasonNumber), this.trailerLang(s, 'tv', pid.tmdbId, [id]));
    return withSeasonVideos(t.videos ?? [], lists, t.trailer?.key);
  }

  // ---------- specials (pipeline/specials.ts) ----------

  specials?: Specials;

  /** Sonarr's numbers for an episode the app names in TMDB's. Only a special's are turned here: the others are found from their place (placeFor) */
  private sonarrPair(tmdbId: number, p: EpPair): EpPair {
    return p.season < 1 ? this.order.toLibrary(tmdbId, p) : { season: p.season, episode: p.episode };
  }

  /**
   * The show's specials that can be played: in the library, on their way, or found by a search. Never part of `seasons`, so they are not the next
   * episode, not counted as a season, and "mark the whole show" / "download all" leave them alone. `find`: look for copies too (one indexer search,
   * remembered); without it the answer says whether that is worth asking.
   */
  async showSpecials(s: Session, id: string, find = false): Promise<TitleSpecials> {
    // (the page itself refuses a profile that may not see the show)
    const t = await this.title(s, 'show', id);
    const pid = parseTitleId(id);
    const itemId = t.jellyfinId ?? (pid?.src === 'jf' ? pid.itemId : undefined);
    const tmdb = pid?.src === 'tmdb' ? pid.tmdbId : t.tmdbId;
    const [states, d] = await Promise.all([tmdb ? this.episodeStates(s, tmdb) : null, tmdb && this.cs ? this.tvDetails(s, tmdb) : null]);
    const eps = itemId ? (await this.jf.userCached(s.userId, `episodes:${itemId}`, () => this.jf.episodes(s.token, s.userId, itemId))).filter((e) => e.ParentIndexNumber === 0 && e.IndexNumber) : [];
    // one Sonarr says has no file any more is a ghost: it is not in the library
    const mine = eps.map((e) => episodeFrom(e, t.id)).filter((e) => e.availability.state === 'ready' && states?.get(`0:${e.number}`)?.state !== 'get');
    const keys = [...new Set([...(tmdb ? [`ep:tmdb:${tmdb}`] : []), ...(d?.externalIds?.tvdbId ? [`ep:tvdb:${d.externalIds.tvdbId}`] : [])])];
    const placed = (list: Episode[]) => this.withLedgerPlaces(s, keys, [{ number: 0, name: '', availability: { state: 'ready' }, episodes: list }], eps)[0]!.episodes;
    const season = (list: Episode[]): Season | undefined => list.length ? {
      number: 0, name: 'Specials', episodes: [...list].sort((a, b) => a.number - b.number),
      availability: { state: list.every((e) => e.availability.state === 'ready') ? 'ready' : list.some((e) => e.availability.state === 'ready') ? 'partial' : 'ondemand' },
    } : undefined;
    const listed = tmdb && this.episodes.enabled && hasSpecials(d?.seasons) ? (await this.seasonOf(s, tmdb, 0))?.episodes ?? [] : [];
    if (!tmdb || !d || !listed.length) return { season: season(placed(mine)) };

    const names = [d.name, d.originalName].filter((x): x is string => !!x);
    const tvdbId = d.externalIds?.tvdbId;
    let pending = !!tvdbId && !!this.specials?.pending(tmdb, listed.length);
    if (find && pending) {
      await withTimeout(this.specials!.look({ tmdbId: tmdb, tvdbId: tvdbId!, names, listed: listed.length }), 20_000, undefined);
      pending = false;
    }
    const found = this.specials?.found(tmdb) ?? [];
    const rows = [...new Set([...(states ?? [])].flatMap(([k, v]) => (v.ep && k.startsWith('0:') ? [v.ep] : [])))];
    const library: LibrarySpecial[] = [...rows.map((e) => ({ number: e.episodeNumber, name: e.title, airDate: e.airDate })), ...mine.map((e) => ({ number: e.number, name: e.title, airDate: e.airDate })), ...found];
    const pairs = matchSpecials(listed.map((e) => ({ number: e.episodeNumber, name: e.name, airDate: e.airDate })), library);
    this.order.learn(tmdb, [...pairs].map(([a, b]) => ({ tmdb: { season: 0, episode: a }, library: { season: 0, episode: b } })));

    const back = new Map([...pairs].map(([a, b]) => [b, a]));
    const inLibrary = new Set(mine.map((e) => e.number));
    const copies = new Set(found.map((f) => f.number));
    const numbers = new Set(listed.map((e) => e.episodeNumber));
    // ("wanted" in Sonarr is no proof of a copy)
    const canGet = (n: number) => !inLibrary.has(n) && (copies.has(n) || states?.get(`0:${n}`)?.state === 'importing');
    const more: Episode[] = [];
    for (const e of listed) {
      const n = pairs.get(e.episodeNumber);
      if (n === undefined || !canGet(n)) continue;
      more.push({
        id: `tmdbep-${tmdb}-0-${e.episodeNumber}`, showId: t.id, season: 0, number: n, title: e.name, overview: e.overview ?? '', runtimeMin: 0,
        still: tmdbImg('w500', e.stillPath) ?? { kind: 'proc', seed: `${t.id}-${e.id}`, label: e.name, variant: 'still' }, availability: episodeAvailability(states?.get(`0:${n}`)?.state, { state: 'ondemand' }), airDate: e.airDate ?? undefined,
      });
    }
    // one only the library's list has, under a number TMDB does not use for another
    for (const e of rows) {
      const n = e.episodeNumber;
      if (back.has(n) || numbers.has(n) || !canGet(n) || !specialName(e.title)) continue;
      more.push({ id: `tmdbep-${tmdb}-0-${n}`, showId: t.id, season: 0, number: n, title: e.title!, overview: '', runtimeMin: 0, still: { kind: 'proc', seed: `${t.id}-0-${n}`, label: e.title!, variant: 'still' }, availability: episodeAvailability(states?.get(`0:${n}`)?.state, { state: 'ondemand' }), airDate: e.airDate ?? undefined });
    }
    // places are kept under the library's numbers; the page shows TMDB's
    const all = placed([...mine, ...more.filter((e) => isOut(e.airDate))]).map((e) => ({ ...e, number: back.get(e.number) ?? e.number }));
    return { season: season(all), ...(pending ? { pending } : {}) };
  }

  // ---------- a film's versions (shared/cuts.ts, pipeline/cuts.ts) ----------

  private libCuts = new Map<string, string>();
  /** which version the library's file is, from its own name or the release behind its link; '' = unnamed and clearly longer than TMDB lists the film */
  private async libraryCut(item: BaseItemDto, listedMin?: number): Promise<string> {
    const path = item.MediaSources?.[0]?.Path ?? item.Path ?? '';
    let cut = this.libCuts.get(path);
    if (cut === undefined) {
      const link = path ? await withTimeout(readlink(path).catch(() => ''), 500, '') : '';
      cut = [...path.split(/[\\/]/).slice(-2), ...link.split('/').slice(-2)].map((x) => cutOfRelease(x)).find((x) => x && x !== 'fan') ?? '';
      this.libCuts.set(path, cut);
      if (this.libCuts.size > 2000) this.libCuts.delete(this.libCuts.keys().next().value as string);
    }
    if (cut) return cut;
    const min = ticksToSec(item.RunTimeTicks) / 60;
    return listedMin && min - listedMin > Math.max(6, listedMin * 0.06) ? '' : THEATRICAL;
  }

  /** the choice on the film's page; nothing for a kids profile: another version's rating is not known */
  private async cutsOf(s: Session, t: TitleSummary, jfItem?: BaseItemDto): Promise<Pick<TitleDetail, 'cuts' | 'cut' | 'cutsPending'>> {
    if (!this.cuts?.cfg.enabled || t.kind !== 'movie' || !t.tmdbId || s.profile.isKids || isUnreleased(t)) return {};
    const tmdb = t.tmdbId;
    const listed = await this.cs?.movie(tmdb, s.seerrUserId).then((d) => d.runtime ?? undefined, () => undefined);
    const list = this.cuts.list(tmdb, jfItem ? await this.libraryCut(jfItem, listed) : undefined);
    const pending = this.cuts.pending(tmdb) ? { cutsPending: true } : {};
    if (!list.length) return pending;
    let last = this.state.ledger.get(s.userId, movieKey(tmdb));
    let cut: string | undefined;
    const cuts: TitleCut[] = list.map((c) => {
      // (a film that is not here has only its listed length, which is the theatrical version's)
      if (parseTitleId(c.titleId)) return { id: c.id, label: c.label, titleId: t.id, ...(t.runtimeMin && (jfItem || c.id === THEATRICAL) ? { runtimeMin: t.runtimeMin } : {}) };
      const row = this.state.ledger.get(s.userId, cutKey(tmdb, c.id));
      if (row && resumable(row) && rowActivity(row) > (last ? rowActivity(last) : 0)) { last = row; cut = c.id; }
      const min = c.copy?.runtimeSec ?? row?.durationSec;
      return { id: c.id, label: c.label, titleId: c.titleId, ...(min ? { runtimeMin: Math.round(min / 60) } : {}), availability: this.cutAvailability(tmdb, c.id), ...(row ? { user: { progress: resumable(row) ? rowProgress(row) : undefined, positionSec: resumable(row) ? row.positionSec : undefined, played: row.played } } : {}) };
    });
    return { cuts, ...(cut ? { cut } : {}), ...pending };
  }

  private cutAvailability(tmdb: number, cut: string): Availability {
    const c = this.cuts?.copy(tmdb, cut);
    return c?.status === 'ready' ? { state: 'ready' } : c?.status === 'working' ? { state: 'preparing', progress: this.cuts!.event(tmdb, cut).progress } : { state: 'ondemand' };
  }

  /** the film's page asked for its versions before anyone had looked: one search, shared with the one that readies Play when that runs */
  async findCuts(s: Session, id: string): Promise<Pick<TitleDetail, 'cuts' | 'cut' | 'cutsPending'>> {
    const pid = parseTitleId(id);
    if (!pid || s.profile.isKids || !this.cuts?.cfg.enabled) return {};
    const tmdb = pid.src === 'jf' ? await this.tmdbOfMovie(s, pid.itemId) : pid.kind === 'movie' ? pid.tmdbId : undefined;
    if (!tmdb) return {};
    if (this.cuts.pending(tmdb)) {
      if (!(await this.tmdbIndex()).has(TmdbIndex.key('movie', tmdb))) await this.resolveAhead(s, id, 'title-open').catch(() => undefined);
      if (this.cuts.pending(tmdb)) {
        const f = await this.cutFilm(s, tmdb);
        if (f) await withTimeout(this.cuts.look(f), 20_000, undefined);
      }
    }
    const { cuts, cut } = await this.title(s, 'movie', id);
    return { ...(cuts ? { cuts } : {}), ...(cut ? { cut } : {}) };
  }

  private async cutFilm(s: Session, tmdbId: number): Promise<CutFilm | undefined> {
    const d = (await this.seerrDetails('movie', tmdbId, s.seerrUserId).catch(() => undefined)) as SeerrMovieDetails | undefined;
    return d && { tmdbId, query: movieQuery(tmdbId, d), ...(d.runtime ? { runtimeMin: d.runtime } : {}), market: { original: (d as { originalLanguage?: string }).originalLanguage, yours: this.viewerLangs(s.userId) } };
  }

  /** one version as a title of its own, for the player: the film's page with this version's name, state, length and place */
  private async cutTitle(s: Session, c: CutId, id: string): Promise<TitleDetail> {
    if (s.profile.isKids) throw new HttpError(403, 'This title is not available on this profile');
    const t = await this.title(s, 'movie', c.base);
    const e = t.cuts?.find((x) => x.titleId === id);
    const copy = this.cuts?.copy(c.tmdbId, c.cut);
    const { cuts: _c, cut: _k, cutsPending: _p, badges: _b, source: _s, audioLangCodes: _a, subtitleLangCodes: _u, ...film } = t;
    return {
      ...film, id, title: `${t.title} · ${cutLabel(c.cut)}`, jellyfinId: copy?.itemId, availability: this.cutAvailability(c.tmdbId, c.cut), runtimeMin: e?.runtimeMin,
      audioLanguages: [], subtitleLanguages: [], user: { ...t.user, progress: undefined, positionSec: undefined, played: undefined, ...e?.user },
    };
  }

  private finishCuts(s: Session, tmdb: number | undefined): void {
    for (const cut of tmdb ? CUT_IDS : []) {
      const r = this.state.ledger.get(s.userId, cutKey(tmdb!, cut));
      if (r && resumable(r)) this.progress.mark(s.userId, this.cutMeta(tmdb!, cut), true);
    }
  }
  private async tmdbOfMovie(s: Session, itemId: string): Promise<number | undefined> {
    const it = await this.jf.itemCached(s.token, s.userId, itemId).catch(() => undefined);
    return it?.Type === BaseItemKind.Movie ? Number(it.ProviderIds?.Tmdb) || undefined : undefined;
  }

  private async cutName(s: Session, c: CutId): Promise<string> {
    const d = (await this.seerrDetails('movie', c.tmdbId, s.seerrUserId).catch(() => undefined)) as SeerrMovieDetails | undefined;
    return [d?.title, cutLabel(c.cut)].filter(Boolean).join(' · ');
  }

  /** a version's own place in the ledger */
  private cutMeta(tmdb: number, cut: string, title?: string, durationSec?: number): PlayMeta {
    const key = cutKey(tmdb, cut);
    return { key, keys: [key], kind: 'movie', title, durationSec };
  }

  async similar(s: Session, _kind: TitleKind, id: string): Promise<TitleSummary[]> {
    const pid = parseTitleId(baseTitleId(id));
    if (!pid) throw new HttpError(400, 'Bad title id');
    if (pid.src === 'tmdb' && this.seerr) {
      const ranked = await this.related(pid.kind, pid.tmdbId, s.seerrUserId);
      return await this.playableOnly(await this.kidsSafe(s, await this.mapSeerr(ranked, s)));
    }
    if (pid.src === 'jf') return this.kidsSafe(s, this.nasTruth((await this.jf.similar(s.token, s.userId, pid.itemId)).map(fromJellyfin), 'mark'));
    return [];
  }

  /**
   * What is genuinely related to one TMDB title (shared/catalog/related.ts ranks it): the franchise, titles sharing its rarer
   * TMDB keywords, TMDB's recommendations, the same director / creator, the same original language. Every list read is a
   * cached Seerr call (keyword lists are shared by every title carrying the keyword); a list that is slow is left out after
   * 4 s rather than holding the row. The ranked list is cached an hour.
   */
  private async related(kind: 'movie' | 'tv', tmdbId: number, uid?: number): Promise<SeerrMedia[]> {
    return (await this.relatedHits(kind, tmdbId, uid)).map((h) => h.c.data!).filter(Boolean);
  }

  /** the related titles with their scores and reasons; cached an hour */
  private async relatedHits(kind: 'movie' | 'tv', tmdbId: number, uid?: number): Promise<RelatedHit<SeerrMedia>[]> {
    const key = `related:v3:${kind}:${tmdbId}`;
    let missing = false;
    const hits = await this.cache.get(key, 60 * 60_000, async (): Promise<RelatedHit<SeerrMedia>[]> => {
      const cs = this.cs!;
      const capped = <T>(p: Promise<T>): Promise<T | null> => {
        let t: ReturnType<typeof setTimeout> | undefined;
        return Promise.race([p.catch(() => ((missing = true), null)), new Promise<null>((res) => (t = setTimeout(() => ((missing = true), res(null)), 4000)))]).finally(() => clearTimeout(t));
      };
      const asMedia = (rs: readonly unknown[] | undefined): SeerrMedia[] => ((rs ?? []) as SeerrMedia[]).map((r) => ({ ...r, mediaType: kind }) as SeerrMedia);
      const cands = (rs: readonly unknown[] | undefined) => asMedia(rs).map(candidateFromSeerr);
      const floor = Math.round(RELATED_VOTE_FLOOR[kind] / 2);
      const discover = (params: Record<string, string | number>) => {
        const q = { sortBy: 'vote_count.desc', voteCountGte: floor, ...params };
        return capped<SeerrPage<SeerrMovieResult | SeerrTvResult>>(kind === 'movie' ? cs.discoverMovies(q) : cs.discoverTv(q));
      };
      const det = (await capped<SeerrMovieDetails | SeerrTvDetails>(kind === 'movie' ? cs.movie(tmdbId) : cs.tv(tmdbId))) as (SeerrMovieDetails & SeerrTvDetails) | null;
      if (!det) {
        const r = await capped(cs.recommendations(kind, tmdbId, uid));
        return asMedia(r?.results).map((m) => ({ c: candidateFromSeerr(m), s: 1 }));
      }
      const genreIds = (det.genres ?? []).map((g) => g.id);
      const language = det.originalLanguage;
      const year = Number((det.releaseDate ?? det.firstAirDate ?? '').slice(0, 4)) || undefined;
      const people = kind === 'movie' ? (det.credits?.crew ?? []).filter((c) => c.job === 'Director').map((c) => c.id) : (det.createdBy ?? []).map((c) => c.id);
      const [recs1, recs2, sim, col, size, kwLists, peopleLists, lang] = await Promise.all([
        capped(cs.recommendations(kind, tmdbId, undefined, 1)),
        capped(cs.recommendations(kind, tmdbId, undefined, 2)),
        capped(cs.similar(kind, tmdbId)),
        kind === 'movie' && det.collection?.id ? capped(cs.collection(det.collection.id)) : null,
        discover({}),
        Promise.all((det.keywords ?? []).slice(0, 12).map((k) => discover({ keywords: String(k.id) }))),
        Promise.all([...new Set(people)].slice(0, 2).map((p) => capped(cs.combinedCredits(p)))),
        // TMDB lists a title's genres most-defining first: the same language and its first two genres (AND)
        language && language !== 'en' && genreIds.length ? discover({ language, genre: genreIds.slice(0, 2).join(',') }) : null,
      ]);
      const own = new Set(['Director', 'Creator', 'Screenplay', 'Writer', 'Novel']);
      const peopleWork = peopleLists
        .flatMap((c) => (c?.crew ?? []).filter((x) => x.mediaType === kind && own.has(x.job ?? '')))
        .sort((a, b) => (b.voteCount ?? 0) - (a.voteCount ?? 0));
      return rankRelatedScored<SeerrMedia>({
        src: { tmdbId, kind, genreIds, language, year },
        recs: cands([...(recs1?.results ?? []), ...(recs2?.results ?? [])]),
        similar: cands(sim?.results),
        franchise: cands(col?.parts),
        keywords: kwLists.map((l) => ({ total: l?.totalResults ?? 0, items: cands(l?.results) })),
        catalogSize: size?.totalResults ?? 0,
        people: cands(peopleWork.slice(0, 20)),
        sameLanguage: cands(lang?.results),
      }).filter((h) => !!h.c.data);
    });
    // a list that failed or was slow leaves the row thin (or empty): shown now, read again in a minute instead of kept for the hour
    if (missing) this.cache.renewSoon(key, 60 * 60_000);
    return hits;
  }

  // ---------- Home > Picked for you ----------
  private pickKicks = new Map<string, number>();
  /**
   * Home's "Picked for you" (shared/catalog/picks.ts): the titles what the profile watched and kept point at, only what can be
   * played and what the profile may see. Built in the background and cached 30 min per profile (kept across restarts); Home never
   * waits for it: a profile with no built list gets the row on a later Home.
   */
  private pickedForYou(s: Session): Row | null {
    const hit = this.cache.peek<TitleSummary[]>(`picks:v1:${s.userId}`);
    if (!hit || Date.now() - hit.at > 30 * 60_000) {
      // build (or refresh) it a little later, never competing with the Home answer itself, at most once per 30 min per profile
      const last = this.pickKicks.get(s.userId) ?? 0;
      if (Date.now() - last > 30 * 60_000) {
        this.pickKicks.set(s.userId, Date.now());
        setTimeout(() => void this.buildPicksNow(this.sessions.get(s.id) ?? s).catch(() => undefined), 20_000).unref?.();
      }
      if (!hit) return null;
    }
    const picks = hit.value.slice(0, 20);
    return picks.length >= 4 ? { id: 'picked-for-you', title: 'Picked for you', layout: 'poster', items: picks.map((title) => ({ title })) } : null;
  }

  /** builds the profile's picks now (tests and the background kick) */
  buildPicksNow(s: Session): Promise<TitleSummary[]> {
    return this.cache.get(`picks:v1:${s.userId}`, 30 * 60_000, () => this.buildPicks(s));
  }

  /** what the profile has played (the ledger, two years) and kept (My List), as pick seeds; everything played or kept is never picked */
  private async tasteSeeds(s: Session, now: number): Promise<{ seeds: TasteSeed[]; exclude: Set<string> }> {
    const rows = this.progress.ledger.list(s.userId, { since: now - 730 * 86_400_000, limit: 5000 });
    const kept = await this.myList(s).catch(() => [] as TitleSummary[]);
    return ledgerSeeds(rows, kept.map((t) => ({ kind: t.kind === 'show' ? 'show' : 'movie', tmdbId: t.tmdbId, title: t.title })));
  }

  private async buildPicks(s: Session): Promise<TitleSummary[]> {
    if (!this.cs) return [];
    const now = Date.now();
    const { seeds: all, exclude } = await this.tasteSeeds(s, now);
    const seeds = pickSeeds(all, now);
    const related = new Map<string, RelatedHit<SeerrMedia>[]>();
    await mapLimit(seeds, 4, async (sd) => {
      related.set(sd.key, await this.relatedHits(sd.kind, sd.tmdbId, s.seerrUserId).catch(() => []));
    });
    // a generous first cut, then only what can be played and what the profile may see, in the same order
    const ranked = rankPicks({ seeds, related, exclude, now, max: 70 });
    const mapped = await this.mapSeerr(ranked.map((p) => p.c.data!).filter(Boolean), s);
    const ok = await this.playableOnly(await this.kidsSafe(s, mapped));
    const byKey = new Map(ok.map((t) => [`${t.kind === 'show' ? 'tv' : 'movie'}:${t.tmdbId}`, t]));
    return ranked.map((p) => byKey.get(candKey(p.c))).filter((t): t is TitleSummary => !!t).slice(0, 40);
  }

  // ---------- people ----------
  /** a person's filmography: TMDB itself when a read token is set (it carries each TV credit's own first-episode date), else Seerr */
  private async personCredits(tmdbId: number, seerrUserId?: number): Promise<{ cast: SeerrCredit[]; crew: SeerrCredit[] }> {
    const token = this.cfg.tmdbReadToken;
    if (token) {
      try {
        return await this.cache.get(`seerr:combinedCredits:tmdb:${tmdbId}`, TTL.seerrPerson, () => tmdbCombinedCredits(this.cfg.tmdbApiBase, token, tmdbId));
      } catch {
        // TMDB unreachable: Seerr's copy (no per-episode dates) beats no page
      }
    }
    return this.cs!.combinedCredits(tmdbId, seerrUserId);
  }

  /**
   * How many episodes the shows have in which this person's one to three episodes may be most of it (a two-part drama's lead). TMDB's credits
   * don't say, so the show is asked, and only when their first episode came with the show's own premiere. A show not answered in time stays
   * unknown on this visit and is known on the next.
   */
  private async shortSeriesLengths(cast: SeerrCredit[]): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    const tmdb = this.sharedTmdb;
    if (!tmdb) return out;
    const ids = [...new Set(cast.filter(maybeShortSeriesLead).map((c) => c.id))];
    const read = mapLimit(ids, 6, async (id) => {
      const n = await this.cache.get(`tvlen:${id}`, TTL.seerrPerson, async () => Number((await tmdb.raw(`/tv/${id}`, {}))?.number_of_episodes ?? 0)).catch(() => 0);
      if (n) out.set(id, n);
    });
    await withTimeout(read.then(() => undefined), 1500, undefined);
    return out;
  }

  async person(s: Session, id: string): Promise<Person> {
    const pid = parsePersonId(id);
    if (!pid) throw new HttpError(400, 'Bad person id');
    if (pid.src === 'tmdb') {
      if (!this.seerr) throw this.notSetUp('titles', 'Seerr', 'SEERR_URL and SEERR_API_KEY');
      const [p, credits, idx] = await Promise.all([this.cs!.person(pid.tmdbId, s.seerrUserId), this.personCredits(pid.tmdbId, s.seerrUserId), this.tmdbIndex()]);
      const lengths = await this.shortSeriesLengths(credits.cast);
      const life = { birthday: p.birthday, deathday: p.deathday };
      const today = new Date().toISOString().slice(0, 10);
      type Cls = PersonCredit & { cls: CreditClass };
      const raw: Cls[] = [];
      const seen = new Set<string>();
      for (const [side, list] of [['cast', credits.cast], ['crew', credits.crew]] as const) {
        for (const c of list) {
          if (c.mediaType !== 'movie' && c.mediaType !== 'tv') continue;
          const t = fromSeerr(c, idx.lib(`${c.mediaType}:${c.id}`));
          const key = `${t.id}|${side}|${c.job ?? ''}|${c.character ?? ''}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const { year, upcoming } = dateCredit(c, life, today);
          const nonFiction = isNonFiction(t.genres, c.genreIds);
          const cls = posthumousClass(classifyCredit({ mediaType: c.mediaType, side, character: c.character, job: c.job, department: c.department, episodeCount: c.episodeCount, seriesEpisodes: lengths.get(c.id), genres: t.genres, genreIds: c.genreIds }), year, side, c.character, nonFiction, life);
          raw.push({
            title: t, role: c.character || c.job || '', side, cls,
            department: cls.chip === 'directing' ? 'Directing' : cls.chip === 'writing' ? 'Writing' : side === 'crew' ? 'Production' : 'Acting',
            ...(c.episodeCount ? { episodeCount: c.episodeCount } : {}),
            ...(side === 'crew' && c.department ? { tmdbDepartment: c.department } : {}),
            year, ...(upcoming ? { upcoming } : {}),
          });
        }
      }
      const all: Cls[] = mergeSameRole(raw);
      if (s.profile.isKids) {
        const ok = new Map((await this.kidsSafe(s, all.map((c) => c.title))).map((t) => [t.id, t]));
        all.splice(0, all.length, ...all.filter((c) => ok.has(c.title.id)).map((c) => ({ ...c, title: ok.get(c.title.id)! })));
      }
      all.splice(0, all.length, ...sortCredits(all, 'newest', () => false));
      const prof = summarizePerson(all, p.knownForDepartment, life);
      return {
        id, tmdbId: pid.tmdbId, name: p.name, knownFor: p.knownForDepartment ?? 'Acting',
        // a limited profile gets no outside biography text (it is written for adults and is not rating-checked)
        bio: s.profile.isKids ? '' : (p.biography ?? ''),
        born: [p.birthday, p.placeOfBirth].filter(Boolean).join(', ') || undefined, ...personFacts(p),
        photo: tmdbImg('h632', p.profilePath) ?? { kind: 'proc', seed: id, label: p.name, variant: 'person' }, credits: all,
        roles: prof.primary, knownForTitles: knownForCredits(all, 3).map((c) => c.title.title),
      };
    }
    const item = await this.jf.item(s.token, s.userId, pid.itemId);
    const titles = await this.jf.items(s.token, s.userId, { personIds: [pid.itemId], limit: 1000 });
    return {
      id, name: item.Name ?? '', knownFor: 'Acting', bio: item.Overview ?? '', photo: jfImg(item.Id, 'Primary', item.ImageTags?.Primary, 600) ?? { kind: 'proc', seed: id, label: item.Name ?? '', variant: 'person' },
      credits: titles.map((t) => ({ title: this.nasTruth([fromJellyfin(t)], 'mark')[0]!, role: '', department: 'Acting' as const, side: 'cast' as const, cls: classifyCredit({ mediaType: t.Type === 'Series' ? 'tv' : 'movie', side: 'cast' }) })),
      roles: ['Actor'],
    };
  }

  /** who this person works with most among the titles on the NAS (the person page asks after it has painted) */
  async personCollaborators(s: Session, id: string): Promise<PersonCollaborator[]> {
    const me = await this.person(s, id);
    const mine = new Map<string, TitleSummary>();
    for (const c of me.credits) if (isOnNas(c.title) && !mine.has(c.title.id)) mine.set(c.title.id, c.title);
    const picks = [...mine.values()].sort((a, b) => b.year - a.year).slice(0, 10);
    const found = new Map<string, { name: string; photo: PersonCollaborator['photo']; titles: Set<string>; roles: Map<string, number> }>();
    const details = await Promise.allSettled(picks.map((t) => this.title(s, t.kind, t.id)));
    for (const d of details) {
      if (d.status !== 'fulfilled') continue;
      for (const c of [...d.value.cast.slice(0, 12), ...d.value.crew]) {
        if (c.personId === id) continue;
        const e = found.get(c.personId) ?? { name: c.name, photo: c.photo, titles: new Set<string>(), roles: new Map<string, number>() };
        e.titles.add(d.value.id);
        const lab = c.department === 'Acting' ? 'Actor' : classifyCredit({ mediaType: 'movie', side: 'crew', job: c.role, department: c.department }).label;
        e.roles.set(lab, (e.roles.get(lab) ?? 0) + 1);
        found.set(c.personId, e);
      }
    }
    return [...found.entries()]
      .filter(([, e]) => e.titles.size >= 2)
      .sort((a, b) => b[1].titles.size - a[1].titles.size || a[1].name.localeCompare(b[1].name))
      .slice(0, 12)
      .map(([personId, e]) => ({ personId, name: e.name, photo: e.photo, role: [...e.roles.entries()].sort((x, y) => y[1] - x[1])[0]![0], together: e.titles.size, titles: [...e.titles] }));
  }

  // ---------- search ----------
  async search(s: Session, q: string): Promise<SearchResults> {
    const parsed = parseQuery(q);
    const facets = q.trim().length >= 2 ? await span('facet', () => this.searchSvc.facetSpec(s, q.trim())).catch(() => null) : null;
    if (facets || (!isStructured(parsed) && q.trim().length >= 1)) {
      // plain words, themes, genres, "horror movies" ...: the v2 pipeline (whole library, every field, obtainable titles, themes), as many as one answer carries
      // the words as typed: facets were read above, and stripping a mood word off a title broke "the dark knight" into Crime · Thriller · "knight"
      const text = q;
      const pg = await span('page', () => this.searchPage(s, { q: text, kind: facets ? undefined : parsed.kind, where: parsed.where, pageSize: LEGACY_SEARCH_MAX }));
      const art = (xs: TitleSummary[]) => xs.map((t, i) => (i < 24 ? this.withLogo(t) : t));
      const top = pg.top?.type === 'title' ? { ...pg.top, title: this.withLogo(pg.top.title) } : pg.top;
      const topId = top?.type === 'title' ? top.title.id : '';
      return {
        query: q, interpretation: facets ? pg.interpretation : undefined, corrected: pg.corrected, top, people: pg.people ?? [],
        movies: art(pg.items.filter((t) => t.kind === 'movie' && t.id !== topId)), shows: art(pg.items.filter((t) => t.kind === 'show' && t.id !== topId)),
        genres: pg.genres ?? [], places: pg.places, totals: { movies: pg.counts.movies, shows: pg.counts.shows, library: pg.counts.library, available: pg.counts.available },
      };
    }
    return this.searchStructured(s, q);
  }

  // ---------- search v2 (paged, library + obtainable, themes) ----------
  /** every match for a word / theme, a page at a time (see search-service.ts); `where=nas` is the library alone */
  async searchPage(s: Session, q: SearchQuery): Promise<SearchPage> {
    // "In your library" is the same search with the other titles hidden: the words are read and judged exactly as for Everywhere (a page of
    // library titles alone looked empty to the spelling, facet and "fewer words" fallbacks, which then pulled in loose matches: "k-drama"
    // listed Casablanca for "drama", "bat man" Spider-Man)
    if (q.where === 'nas' && ((q.q ?? '').trim() || q.theme)) return libraryView(await this.searchPage(s, { ...q, where: 'all' }));
    try {
      const text = (q.q ?? '').trim();
      if (!q.theme && text) {
        // a release description ("extended edition", "4k") is not part of what to look for
        const clean = q.exact ? null : cleanTitleQuery(text);
        if (clean) return { ...(await this.searchPage(s, { ...q, q: clean })), query: text };
        // facets first ("kdrama", "90s action", "tom hanks comedies"): one TMDB list under all of them, paged like any search. Words that may
        // be either ("the dark knight", "heat 1995") start the title search beside the check, so a title costs one round of lookups, not two
        if (!q.exact) {
          const specP = span('facet', () => this.searchSvc.facetSpec(s, text)).catch(() => null);
          const titleP = SearchService.facetMaybe(text) ? this.titleSearch(s, q, text).then((v) => ({ v }), (e: unknown) => ({ e })) : null;
          const spec = await specP;
          if (spec) {
            const fs = await this.searchSvc.facetSearch(s, q, spec);
            // facets that list nothing ("the dark night" read as dark + night, "tom holland" as Dutch + tom, "fargo show") were a misreading:
            // the words are a title or a name
            if (fs.total || (q.page ?? 1) > 1) return fs;
            const r = titleP ? await titleP : await this.titleSearch(s, q, text).then((v) => ({ v }), () => null);
            if (r && 'v' in r && r.v.total) return r.v;
            // "fargo show" / "fargo movie": the title, of that kind
            const kind = parseQuery(text).kind;
            const rest = text.replace(/\b(tv show|tv series|shows?|series|tv|movies?|films?)\b/gi, ' ').replace(/\s+/g, ' ').trim();
            if (kind && rest && rest !== text) {
              const k = await this.titleSearch(s, { ...q, q: rest, kind }, rest).catch(() => null);
              if (k?.total) return { ...k, query: text };
            }
            return fs;
          }
          if (titleP) {
            const r = await titleP;
            if ('e' in r) throw r.e;
            return r.v;
          }
        }
        return await this.titleSearch(s, q, text);
      }
      return await this.searchSvc.search(s, q);
    } catch (e) {
      const sc = (e as { statusCode?: number }).statusCode;
      if (sc) throw new HttpError(sc, (e as Error).message);
      throw e;
    }
  }

  /** words that are not facets: a title and its year, a structured phrase ("movies with tom hanks"), or the word search with spelling */
  private async titleSearch(s: Session, q: SearchQuery, text: string): Promise<SearchPage> {
    const parsed = parseQuery(text);
    const ty = titleYear(parsed);
    if (ty) {
      const pg = await this.searchSvc.search(s, { ...q, q: ty.text }, { facets: false });
      return ty.year ? yearFirst(pg, ty.year, ty.text) : pg;
    }
    if (isStructured(parsed)) return pageFromLegacy(await this.searchStructured(s, text), q);
    return await this.searchSvc.search(s, q, { facets: false });
  }

  /** person / decade / year / runtime / 4K / sort phrases: the discover-filter path (people's filmographies, "90s sci-fi") */
  private async searchStructured(s: Session, q: string): Promise<SearchResults> {
    const parsed = parseQuery(q);
    let titles: TitleSummary[] = [];
    let people: Person[] = [];
    let personTitles: TitleSummary[] | undefined;
    const seerr = this.seerr;
    const kinds: TitleKind[] = parsed.kind ? [parsed.kind] : ['movie', 'show'];
    if (parsed.person && seerr) {
      const r = await seerr.search(parsed.person, s.seerrUserId);
      const pr = r.results.find((x) => x.mediaType === 'person');
      if (pr) {
        const p = await this.person(s, tmdbPersonId(pr.id));
        people = [p];
        personTitles = p.credits.map((c) => c.title);
      }
    } else if (parsed.isNatural && seerr && parsed.where !== 'nas') {
      const pages = await Promise.all(kinds.map((k) => (k === 'movie' ? this.cs!.discoverMovies(discoverParamsFromQuery('movie', parsed)) : this.cs!.discoverTv(discoverParamsFromQuery('show', parsed))).catch(() => null)));
      for (const p of pages) if (p) titles.push(...(await this.mapSeerr(p.results, s)));
      if (parsed.text) titles = titles.filter(() => true);
    } else if (parsed.isNatural) {
      const g = parsed.genres[0] ? genreById(parsed.genres[0]) : undefined;
      titles = (await this.jf.items(s.token, s.userId, { genres: g ? [g.name === 'Sci-Fi' ? 'Science Fiction' : g.name] : undefined, years: parsed.decade ? Array.from({ length: 10 }, (_, i) => parsed.decade! + i) : undefined, is4K: parsed.is4k, limit: 100 })).map(fromJellyfin);
      titles = this.nasTruth(titles, 'drop');
    } else {
      const [remote, local] = await Promise.all([this.cs ? this.cs.search(q, s.seerrUserId).catch(() => null) : null, this.jf.userCached(s.userId, `search:${q.toLowerCase()}`, () => this.jf.items(s.token, s.userId, { searchTerm: q, limit: 30 })).catch(() => [])]);
      const localTitles = this.nasTruth(local.map(fromJellyfin), 'mark');
      const remoteTitles = remote ? await this.mapSeerr(remote.results.filter(isMediaResult), s) : [];
      const pidx = remote?.results.some((x) => x.mediaType === 'person') ? await this.tmdbIndex().catch(() => null) : null;
      const byId = new Map<string, TitleSummary>();
      for (const t of [...remoteTitles, ...localTitles]) byId.set(t.id, byId.has(t.id) ? { ...byId.get(t.id)!, ...t, poster: byId.get(t.id)!.poster } : t);
      titles = [...byId.values()];
      people = (remote?.results ?? [])
        .filter((x): x is Extract<SeerrResult, { mediaType: 'person' }> => x.mediaType === 'person')
        .map((p) => ({
          id: tmdbPersonId(p.id), tmdbId: p.id, name: p.name, knownFor: p.knownForDepartment ?? 'Acting', roles: [labelOfDepartment(p.knownForDepartment)], knownForTitles: (p.knownFor ?? []).map((k) => ('title' in k && k.title) || ('name' in k && k.name) || '').filter(Boolean).slice(0, 3), bio: '', photo: tmdbImg('w185', p.profilePath) ?? { kind: 'proc', seed: String(p.id), label: p.name, variant: 'person' },
          credits: (p.knownFor ?? []).map((k) => ({ title: fromSeerr(k, pidx ? pidx.lib(`${k.mediaType}:${k.id}`) : undefined), role: '', department: 'Acting' as const })),
        }));
    }
    let extraTitles: TitleSummary[] | undefined;
    let extraFirst = false;
    if (!parsed.isNatural && !parsed.person && this.cs && q.trim().length >= 3) {
      // a strong person match gets the full filmography (search results only carry "known for")
      const best = people.map((p) => ({ p, sc: personScore(q, p) })).sort((a, b) => b.sc - a.sc)[0];
      const [full, kw, co] = await Promise.all([
        best && best.sc >= 0.85 ? this.person(s, best.p.id).catch(() => null) : null,
        this.cs.searchKeyword(q, s.seerrUserId).catch(() => null),
        this.cs.searchCompany(q, s.seerrUserId).catch(() => null),
      ]);
      if (full) people = people.map((p) => (p.id === full.id ? full : p));
      const kwId = pickNamed(kw?.results, q);
      // "ghibli" must find "Studio Ghibli": exact, then starts-with, then a whole word anywhere in the company's name
      const coId = pickNamed(co?.results, q, true);
      const found: TitleSummary[] = [];
      if (kwId || coId) {
        // a studio's films run past one page of 20 (Ghibli ~25, Marvel Studios ~40): up to 3 pages of films, 1 of shows
        const jobs = [...[1, 2, 3].map((pg) => ['movie', pg] as const), ['show', 1] as const];
        const pages = await Promise.all(
          jobs.map(([k, pg]) => {
            const p: Record<string, string | number> = { sortBy: 'popularity.desc', page: pg };
            if (kwId) p.keywords = kwId;
            if (coId) p[k === 'movie' ? 'studio' : 'network'] = coId;
            return (k === 'movie' ? this.cs!.discoverMovies(p) : this.cs!.discoverTv(p)).catch(() => null);
          }),
        );
        for (const pg of pages) if (pg) found.push(...(await this.mapSeerr(pg.results, s)));
      }
      extraTitles = found.length ? await this.kidsSafe(s, found) : undefined;
      // a studio / network (not a loose keyword) is what the person typed: its catalogue leads
      extraFirst = !!coId && !!extraTitles?.length;
    }
    titles = await this.kidsSafe(s, titles);
    let res = rankAndGroup({ query: q, parsed, titles, people, personTitles, extraTitles, extraFirst, kids: s.profile.isKids });
    if (!res.top && !res.movies.length && !res.shows.length && !res.people.length && !parsed.isNatural) {
      const idx = await this.jf.items(s.token, s.userId, { limit: 400 }).catch(() => []);
      const c = correctQuery(q, [...idx.map((i) => i.Name ?? ''), ...GENRES.flatMap((g) => [g.name, ...g.synonyms])]);
      if (c.changed) res = { ...(await this.search(s, c.text)), query: q, corrected: c.text };
    }
    // the same backdrop / logo rule as the carousel and the page, on every title a result card shows
    try {
      const r = res as unknown as { top?: { type: string; title?: TitleSummary }; movies?: TitleSummary[]; shows?: TitleSummary[] };
      if (r.top?.type === 'title' && r.top.title) r.top = { ...r.top, title: this.withLogo(r.top.title) };
      if (r.movies) r.movies = r.movies.map((t, i) => (i < 24 ? this.withLogo(t) : t));
      if (r.shows) r.shows = r.shows.map((t, i) => (i < 24 ? this.withLogo(t) : t));
    } catch { /* art is a nicety: never fail a search over it */ }
    return res;
  }


  themeList(s: Session): ThemeList {
    return this.searchSvc.themeList({ kids: s.profile.isKids, now: phoenixNow() });
  }

  /** Home's in-season shelves, per profile and Phoenix day: the last complete answer (see buildSeasonalRows) */
  private seasonRowsCache = new SwrCache(Date.now, 200);
  /**
   * Home's in-season shelves (up to two: the live themes with at least four titles, shortest window first), each with See all to the theme
   * page. The answer is the same whichever search happened to be quick: every live theme is searched at once and waited for (a slow one is
   * never replaced by a library-only search, which on a small or new library found nothing and let a later theme take its place — so two
   * households saw different holidays). An answer with a theme that could not be read is not kept, so the next Home asks again.
   */
  async seasonalRows(s: Session): Promise<Row[]> {
    // one answer per kids ceiling and window, never per profile or per server's library (shared rows, Edison 11 Dec)
    const key = `seasonrows:${s.profile.isKids ? `kids:${s.profile.maxCert ?? ''}` : 'all'}:${dayKey(localDay(new Date()))}`;
    return this.seasonRowsCache.getAligned(key, SHARED_WINDOW_MS, async () => {
      const r = await this.buildSeasonalRows(s);
      if (!r.complete) setTimeout(() => this.seasonRowsCache.invalidate(key), 0); // after the cache has stored it: served once, rebuilt next time
      return r.rows;
    });
  }

  private async buildSeasonalRows(s: Session): Promise<{ rows: Row[]; complete: boolean }> {
    // the viewer's calendar day can be the Phoenix day before or after (Auckland is a day ahead, Hawaii still on yesterday): the rows for
    // all three days are built (one search per theme, shared), each tagged with the days it belongs to, and the app keeps the ones for its
    // own day (Edison 13 Dec: right wherever you are), so Home's season rows always agree with the season cards
    const now = phoenixNow();
    const searched = new Map<string, Promise<SearchPage | undefined>>();
    const search = (id: string): Promise<SearchPage | undefined> => {
      let p = searched.get(id);
      if (!p) {
        // shared: the theme's TMDB lists alone, in their own order (no library-first order, no indexer filter, no library-only answer when
        // the catalogue fails: that would be this server's list, not the shared one)
        const q: SearchQuery = { q: '', theme: id, pageSize: 40, sort: 'relevance', shared: true };
        // a search that fails or is still not back after 6 s leaves the answer incomplete (not kept, asked again) rather than letting a
        // later theme take its place or showing a shorter row
        p = withTimeout(this.searchSvc.search(s, q).catch(() => undefined), 6000, undefined as SearchPage | undefined);
        searched.set(id, p);
      }
      return p;
    };
    const byId = new Map<string, Row>();
    for (const off of [0, -1, 1]) {
      const at = new Date(now.getTime() + off * 86_400_000);
      const day = dayKey(localDay(at));
      const live = themesInSeason(at, { kids: s.profile.isKids }).slice(0, 5);
      let found = 0;
      // one theme at a time, in order, until two rows are found: the same themes win on every install (a theme search reads many TMDB
      // lists; all five at once on a cold server slowed Home's own lists behind them)
      for (const th of live) {
        if (found >= 2) break;
        const res = await search(th.id);
        if (res === undefined || res.incomplete) return { rows: [...byId.values()], complete: false };
        if (res.items.length < 4) continue;
        found++;
        const id = `season-${th.id}`;
        const row: Row = byId.get(id) ?? { id, title: th.label, layout: 'poster' as const, items: res.items.map((title) => ({ title })), seeAll: `/theme/${th.id}`, note: 'In season', seasonDays: [] };
        row.seasonDays!.push(day);
        byId.set(id, row);
      }
    }
    return { rows: [...byId.values()], complete: true };
  }

  /**
   * Settings > Stats. Everything here is already in memory or the state DB (the library index, Radarr / Sonarr's last read, the reach
   * sample, the progress ledger): opening the page never asks an indexer or TMDB. The shared part is kept 60 s.
   */
  async stats(s: Session): Promise<AppStats> {
    if (!this.statsCache || Date.now() - this.statsCache.at > 60_000) {
      const [idx, truth] = await Promise.all([this.tmdbIndex(), this.truth.index().catch(() => null)]);
      let movies = 0;
      let shows = 0;
      let episodes = 0;
      for (const k of idx.map.keys()) {
        if (k.startsWith('movie:')) movies++;
        else if (k.startsWith('tv:')) {
          shows++;
          episodes += truth?.showFiles?.get(Number(k.slice(3))) ?? 0;
        }
      }
      const mv = this.reach?.estimate('movie', movies) ?? null;
      const sh = this.reach?.estimate('show', shows) ?? null;
      this.statsCache = { at: Date.now(), v: { at: new Date().toISOString(), library: { movies, shows, episodes }, reach: mv && sh ? { movie: mv, show: sh } : null } };
    }
    let mv = 0;
    let ep = 0;
    let sec = 0;
    for (const r of this.state.ledger.list(s.userId)) {
      if (r.played) r.kind === 'movie' ? mv++ : ep++;
      sec += r.played ? r.durationSec ?? r.positionSec : r.positionSec;
    }
    return { ...this.statsCache.v, you: { movies: mv, episodes: ep, hours: Math.round(sec / 3600) } };
  }

  /**
   * Catalog coverage (admin): what Jellyfin reports vs what the search index holds, and for every Home / Movies / Shows rail how many titles
   * it returned, how many qualified before the size cap, and why the rest were left out. Run it on the NAS to prove nothing is missing.
   */
  async coverage(s: Session): Promise<CatalogCoverage> {
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden');
    const lib = await this.searchSvc.library(s, { fresh: true });
    await Promise.allSettled([this.home(s), this.kindHome(s, 'movie'), this.kindHome(s, 'show')]);
    const rails: CatalogCoverage['rails'] = [];
    const add = (page: string, r: RailStat) => rails.push({ page, id: r.id, title: r.title, returned: r.returned, eligible: r.eligible, dropped: r.dropped, seeAll: r.seeAll, capped: r.cap !== null && r.eligible > r.returned && !r.seeAll, sample: r.sample });
    for (const page of ['home', 'kind:movie', 'kind:show']) for (const r of this.railStats.get(page)?.rails ?? []) add(page, r);
    // the rails Home builds from Jellyfin directly
    const home = await this.home(s).catch(() => null);
    for (const r of home?.rows ?? []) {
      if (rails.some((x) => x.page === 'home' && x.id === r.id)) continue;
      const eligible = r.id === 'ready' ? lib.fetched.total : r.items.length;
      rails.push({ page: 'home', id: r.id, title: r.title, returned: r.items.length, eligible, dropped: r.id === 'ready' ? [{ reason: `older additions (the rail carries the newest ${READY_ROW_MAX}; See all lists the rest)`, count: Math.max(0, eligible - r.items.length) }] : [], seeAll: r.seeAll ?? null, capped: r.id === 'ready' ? !r.seeAll : false, sample: r.items.slice(0, 3).map((i) => i.title.title) });
    }
    const st = this.searchSvc.keywords.stats();
    const dropped = [...lib.dropped].map(([reason, v]) => ({ reason, count: v.count, examples: v.examples }));
    const notes: string[] = [];
    if (lib.fetched.nonCatalog) notes.push(`${lib.fetched.nonCatalog} Live TV recordings / sports items are in Jellyfin but not listed as films or series (they have their own pages)`);
    if (lib.fetched.total + (lib.fetched.nonCatalog ?? 0) !== lib.fetched.jellyfinTotal) notes.push(`Jellyfin reported ${lib.fetched.jellyfinTotal} titles but ${lib.fetched.total} were read: a library scan may have been running`);
    const searchable = lib.searchable.movies + lib.searchable.series;
    if (searchable + dropped.reduce((n, d) => n + d.count, 0) !== lib.fetched.total) notes.push('searchable + dropped does not add up to what was read');
    const cap = rails.filter((r) => r.capped);
    if (cap.length) notes.push(`rails capped with no See all: ${cap.map((r) => r.id).join(', ')}`);
    const noOverview = lib.fieldCoverage.overview < lib.fetched.total * 0.8;
    if (noOverview) notes.push('fewer than 80% of library titles have an overview: theme words matched in descriptions will miss those (refresh metadata in Jellyfin)');
    return {
      at: new Date().toISOString(),
      library: {
        jellyfinReports: { movies: lib.fetched.movies, series: lib.fetched.series, total: lib.fetched.jellyfinTotal },
        searchable: { movies: lib.searchable.movies, series: lib.searchable.series, total: searchable },
        dropped, indexedAt: new Date(lib.at).toISOString(), indexMs: lib.ms, fieldCoverage: lib.fieldCoverage,
      },
      rails,
      themes: { total: THEMES.length, inSeason: themesInSeason(phoenixNow(), { kids: false }).map((t) => t.id), keywordsResolved: st.resolved, keywordsUnresolved: st.unresolved },
      notes,
    };
  }

  // ---------- sports & live ----------
  sports(s: Session): Promise<SportsEvent[]> {
    if (s.profile.isKids) return Promise.resolve([]);
    return this.jf.userCached(s.userId, 'sports-events', () => this.loadSports(s), 30_000);
  }

  private async loadSports(s: Session): Promise<SportsEvent[]> {
    // only items in a sports library (Sportarr's): genre tags would pull in scripted shows about sport
    const libs = await this.jf.sportsLibraries().catch(() => [] as string[]);
    const items = (
      await Promise.all(libs.map((parentId) => this.jf.items(s.token, s.userId, { parentId, kinds: [BaseItemKind.Movie, BaseItemKind.Episode, BaseItemKind.Video], limit: 200 }).catch(() => [])))
    )
      .flat()
      .sort((a, b) => (Date.parse(b.PremiereDate ?? b.DateCreated ?? '') || 0) - (Date.parse(a.PremiereDate ?? a.DateCreated ?? '') || 0))
      // every replay stored on the NAS is listed (nothing downloaded is hidden); Sportarr's placeholders for future events fill up to 40
      .filter(((virtual = 0) => (it: BaseItemDto) => it.LocationType !== 'Virtual' || ++virtual <= 40)());
    const events: SportsEvent[] = items.map((it) => {
      const at = Date.parse(it.PremiereDate ?? it.DateCreated ?? '') || Date.now();
      // Sportarr adds upcoming events as items dated in the future (no file yet); they may air on a live channel
      const status: SportsEvent['status'] = at > Date.now() ? 'upcoming' : Date.now() - at < 3 * 3600_000 && it.LocationType === 'Virtual' ? 'live' : 'replay';
      return {
        id: `jf-${it.Id}`, league: it.SeriesName ?? it.Studios?.[0]?.Name ?? 'Sports', title: it.Name ?? '', startsAt: new Date(at).toISOString(), status,
        art: jfImg(it.Id, 'Primary', it.ImageTags?.Primary, 1280) ?? { kind: 'proc' as const, seed: it.Id ?? 'e', label: it.Name ?? '', variant: 'backdrop' as const }, availability: { state: it.LocationType === 'Virtual' ? 'ondemand' : 'ready' }, titleId: `jf-${it.Id}`,
      };
    });
    return this.liveTv.linkSports({ token: s.token, userId: s.userId, isKids: s.profile.isKids }, events).catch(() => events);
  }

  /** the starred channels and whether each can play now, from the same guide the Live page shows */
  async liveStatus(s: Session, playsHevc = false): Promise<{ id: string; dead: boolean }[]> {
    return (await this.live(s, 6, playsHevc)).filter((c) => c.favorite).map((c) => ({ id: c.id, dead: !!c.dead }));
  }

  /** one guide programme's synopsis (the guide payload leaves them out; the focused / opened cell asks) */
  liveOverview(s: Session, programId: string): Promise<string> {
    return this.liveTv.overview({ token: s.token, userId: s.userId, isKids: s.profile.isKids }, programId);
  }

  /** the guide; Jellyfin's Live TV failing is a 502 "Live TV unavailable", not an empty list ("no channels") */
  async live(s: Session, hours = 24, playsHevc = false): Promise<LiveChannel[]> {
    try {
      const g = await this.liveTv.guide({ token: s.token, userId: s.userId, isKids: s.profile.isKids }, hours);
      // channels that are off air carry `dead` (the guide greys them); the channel check's hidden ones (blank or dead on every recent check) are
      // left out, except a favourite, which stays greyed where the person put it. The same array is handed back while nothing changed.
      const hid = this.liveHidden;
      const dead = this.channelHealth.dead();
      const vpn = this.liveVpn;
      const pl = this.livePlayable;
      if (!dead.size && !hid?.count() && !vpn && !pl) return g;
      const version = `${this.channelHealth.version}:${hid?.version ?? 0}:${vpn?.version ?? 0}:${vpn?.up() ? 1 : 0}:${pl?.version ?? 0}`;
      const memos = playsHevc ? this.deadGuideHevc : this.deadGuide;
      const memo = memos.get(g);
      if (memo && memo.version === version) return memo.out;
      const out = hideUnplayable(markVpnChannels(hideCheckedChannels(markDeadChannels(g, this.channelHealth), hid), vpn), pl, playsHevc);
      memos.set(g, { version, out });
      return out;
    } catch (e) {
      const status = (e as { response?: { status?: number } }).response?.status;
      throw new HttpError(502, `Live TV unavailable${status ? ` (Jellyfin answered ${status})` : ''}`, undefined, 'live_unavailable');
    }
  }

  // ---------- my list / ratings / continue ----------
  // One list per profile, two stores: a title on the NAS is a Jellyfin favourite, anything else sits on the profile's Seerr
  // watchlist. A title can be in both (watchlisted before it reached the NAS): it is listed once, shows ✓ everywhere,
  // and removing it clears both.
  myList(s: Session): Promise<TitleSummary[]> {
    // 15 s per user; setMyList / touchHome / invalidateUser drop it, so a toggle is never stale
    return this.jf.userCached(s.userId, 'mylist', () => this.loadMyList(s), 15_000);
  }

  /** the profile's Seerr watchlist, every page (Seerr pages it by 20) */
  private watchlist(s: Session): Promise<SeerrWatchlistItem[]> {
    const seerr = this.seerr;
    const uid = s.seerrUserId;
    if (!seerr || uid === undefined) return Promise.resolve([]);
    return this.jf.userCached(s.userId, 'watchlist', async () => {
      const first = await seerr.watchlist(uid, 1);
      const out = [...(first.results ?? [])];
      for (let p = 2; p <= Math.min(first.totalPages ?? 1, 10); p++) out.push(...((await seerr.watchlist(uid, p)).results ?? []));
      return out;
    }, 15_000);
  }

  /** a title's (cached) Seerr detail, or undefined when Seerr is slow or has none */
  private seerrDetail(kind: 'movie' | 'tv', tmdbId: number, s: Session, ms: number): Promise<SeerrMovieDetails | SeerrTvDetails | undefined> {
    if (!this.cs) return Promise.resolve(undefined);
    const p: Promise<SeerrMovieDetails | SeerrTvDetails> = kind === 'tv' ? this.cs.tv(tmdbId, s.seerrUserId) : this.cs.movie(tmdbId, s.seerrUserId);
    return withTimeout(p.catch(() => undefined), ms, undefined);
  }

  /** `movie:<tmdb>` / `tv:<tmdb>` of everything on the profile's watchlist (the title page's ✓) */
  private async watchlistKeys(s: Session): Promise<Set<string>> {
    return new Set((await this.watchlist(s)).map((w) => `${watchlistKind(w)}:${w.tmdbId}`));
  }

  /** each profile's last good watchlist: Seerr missing a beat must not make titles vanish from My List */
  private lastWatchlist = new Map<string, SeerrWatchlistItem[]>();

  private async loadMyList(s: Session): Promise<TitleSummary[]> {
    const [favItems, wlRaw] = await Promise.all([this.jf.favorites(s.token, s.userId), this.watchlist(s).then((l) => (this.lastWatchlist.set(s.userId, l), l), () => this.lastWatchlist.get(s.userId) ?? [])]);
    const favs = this.nasTruth(favItems.map(fromJellyfin), 'mark');
    const seen = new Set(favs.map((f) => f.id));
    const todo = wlRaw.filter((w) => !seen.has(tmdbTitleId(watchlistKind(w), w.tmdbId)));
    const idx = todo.length ? await this.tmdbIndex() : null;
    // Seerr keeps only the id and whatever title the add carried (often none): the tile is drawn from the title's own
    // (cached) detail, the same one its page uses, so it has its real name, poster and availability
    const wl = await mapLimit(todo, 6, async (w): Promise<TitleSummary> => {
      const mt = watchlistKind(w);
      const id = tmdbTitleId(mt, w.tmdbId);
      const jfId = idx ? idx.lib(`${mt}:${w.tmdbId}`) : undefined;
      const kind = mt === 'tv' ? 'show' : 'movie';
      const d = await this.seerrDetail(mt, w.tmdbId, s, 4000);
      if (d) {
        const t = fromSeerr({ ...d, mediaType: mt, genreIds: d.genres?.map((g) => g.id) } as SeerrMovieResult | SeerrTvResult, jfId);
        return { ...t, user: { ...t.user, inMyList: true } };
      }
      const name = w.title || 'Untitled';
      return {
        id, kind, tmdbId: w.tmdbId, jellyfinId: jfId ?? undefined, title: name, year: 0, genres: [], overview: '',
        poster: { kind: 'proc', seed: id, label: name, variant: 'poster' }, backdrop: { kind: 'proc', seed: id, label: name, variant: 'backdrop' },
        availability: availabilityFromSeerr(undefined, !!jfId, kind), user: { inMyList: true },
      } satisfies TitleSummary;
    });
    return [...favs, ...wl];
  }

  /**
   * Janitor: the profiles (as Seerr users) that have this title on My List — a favourite on any of its Jellyfin copies, or
   * a Seerr watchlist row. Asked before the title leaves the NAS: the favourite goes with the Jellyfin item, and Seerr's
   * media reset drops its watchlist rows. Throws when Jellyfin can't be read (the caller says so and carries on).
   */
  async myListHolders(kind: 'movie' | 'tv', tmdbId: number): Promise<number[]> {
    const key = this.cfg.jellyfinApiKey;
    if (!this.seerr || !key) return [];
    const ids = (await this.tmdbIndex()).all(`${kind}:${tmdbId}`).map((x) => x.id);
    const out = new Set<number>();
    for (const u of await this.jf.listUsers()) {
      if (!u.Id || !u.Name) continue;
      const sid = await this.seerrUserFor(u.Name).catch(() => undefined);
      if (sid === undefined) continue;
      const fav = ids.length ? (await this.jf.items(key, u.Id, { ids, kinds: [BaseItemKind.Movie, BaseItemKind.Series], limit: ids.length })).some((it) => it.UserData?.IsFavorite) : false;
      if (fav) {
        out.add(sid);
        continue;
      }
      for (let p = 1; p <= 10; p++) {
        const page = await this.seerr.watchlist(sid, p).catch(() => null);
        if (page?.results?.some((w) => w.tmdbId === tmdbId && watchlistKind(w) === kind)) {
          out.add(sid);
          break;
        }
        if (!page || p >= (page.totalPages ?? 1)) break;
      }
    }
    return [...out];
  }

  /** Janitor: put a title that left the NAS back on these Seerr users' watchlists (My List keeps it, shown "On demand") */
  async restoreMyList(kind: 'movie' | 'tv', tmdbId: number, title: string, seerrUserIds: number[]): Promise<void> {
    if (!this.seerr) return;
    for (const sid of seerrUserIds) {
      await this.seerr.addToWatchlist({ tmdbId, mediaType: kind, ...(title ? { title } : {}) }, sid).catch((e: unknown) => {
        if ((e as SeerrError).status !== 409) throw e;
      });
    }
    for (const u of await this.jf.listUsers().catch(() => [])) if (u.Id) this.touchHome(u.Id);
  }

  /** Owned → Jellyfin favourite; not owned → Seerr watchlist. Idempotent: adding what is there, or removing what isn't, is fine. */
  async setMyList(s: Session, titleId: string, on: boolean): Promise<'jellyfin' | 'seerr'> {
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    const jfId = pid.src === 'jf' ? pid.itemId : (await this.tmdbIndex()).get(`${pid.kind}:${pid.tmdbId}`);
    try {
      if (jfId) {
        await this.jf.setFavorite(s.token, s.userId, jfId, on);
        // removing: a watchlist entry from before the title reached the NAS would keep it on the list
        if (!on && pid.src === 'tmdb' && this.seerr && (await this.watchlistKeys(s).catch(() => new Set<string>())).has(`${pid.kind}:${pid.tmdbId}`)) {
          await this.seerr.removeFromWatchlist(pid.tmdbId, pid.kind, await this.seerrActor(s)).catch((e: unknown) => { if ((e as SeerrError).status !== 404) throw e; });
        }
        return 'jellyfin';
      }
      if (pid.src !== 'tmdb' || !this.seerr) throw this.notSetUp('titles', 'Seerr', 'SEERR_URL and SEERR_API_KEY');
      const actor = await this.seerrActor(s);
      if (on) {
        // the title goes with it: Seerr shows (and hands back) only what the add carried
        const d = await this.seerrDetail(pid.kind, pid.tmdbId, s, 2500);
        const name = d ? ('title' in d ? d.title : d.name) || undefined : undefined;
        await this.seerr.addToWatchlist({ tmdbId: pid.tmdbId, mediaType: pid.kind, ...(name ? { title: name } : {}) }, actor).catch((e: unknown) => {
          // 409: already on the watchlist (another device, a double press) — that is what was asked for
          if ((e as SeerrError).status !== 409) throw e;
        });
      } else {
        await this.seerr.removeFromWatchlist(pid.tmdbId, pid.kind, actor).catch((e: unknown) => { if ((e as SeerrError).status !== 404) throw e; });
      }
      return 'seerr';
    } finally {
      this.touchHome(s.userId);
    }
  }

  private localRatings = new Map<string, Rating>();
  async rate(s: Session, titleId: string, rating: Rating | null): Promise<void> {
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    const jfId = pid.src === 'jf' ? pid.itemId : (await this.tmdbIndex()).get(`${pid.kind}:${pid.tmdbId}`);
    if (jfId) {
      await this.jf.rate(s.token, s.userId, jfId, rating === null ? null : rating !== 'down');
      this.jf.invalidateUser(s.userId);
    }
    else if (rating) this.localRatings.set(`${s.userId}:${titleId}`, rating);
    else this.localRatings.delete(`${s.userId}:${titleId}`);
  }

  /** the dismissal key of a title id (shared/rows dismissKey): TMDB identity, found through the Jellyfin index for a Jellyfin id */
  async dismissKeyOf(titleId: string): Promise<string> {
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    const kindOf = (k: string) => (k === 'movie' ? 'movie' : 'show');
    if (pid.src === 'tmdb') return `tmdb:${kindOf(pid.kind)}:${pid.tmdbId}`;
    try {
      for (const [k, v] of (await this.tmdbIndex()).map) if (v.some((x) => x.id === pid.itemId)) { const [kind, id] = k.split(':'); return `tmdb:${kindOf(kind!)}:${id}`; }
    } catch { /* no index: fall back to the id */ }
    return `id:${titleId}`;
  }

  /** take titles out of this profile's Up Next / Recently played (a marker; media, watched marks and resume points are untouched) */
  async dismissFrom(s: Session, _scope: 'upnext' | 'recent', titleIds: string[]): Promise<number> {
    let n = 0;
    for (const id of titleIds.slice(0, 200)) {
      const key = await this.dismissKeyOf(id);
      // removing from either list removes it from both, and reaps the app-fetched download
      this.state.ledger.dismiss('upnext', s.userId, key);
      this.state.ledger.dismiss('recent', s.userId, key);
      void this.reapWarmed(s, id).catch(() => undefined);
      this.scheduleOffload(s, key);
      n++;
    }
    this.touchHome(s.userId, true);
    return n;
  }

  /**
   * Removing a title from Up Next also removes what the app fetched ahead FOR it (the next episode "Prepare the next episode" grabbed, a
   * pre-warmed film): the pre-warm ledger is the record of what the app itself asked for, so nothing the person added by hand is ever touched.
   * Kept when: anyone has started or finished that very episode / film, or another profile's keep list (in progress, or the episode queued
   * after a finished one) holds it. In-flight searches and queue rows are stopped, the file is deleted from Sonarr / Radarr and the Jellyfin
   * item removed. Never touches downloads on a device (the person chose those) or the watched / resume state. UPNEXT_REMOVE_DELETES_WARM=off
   * turns it off. Best effort, audited as `upnext.reap`.
   */
  async reapWarmed(s: Session, titleId: string): Promise<{ episodes: number; movie: boolean; kept: number }> {
    const out = { episodes: 0, movie: false, kept: 0 };
    if (s.profile.isKids) return out; // a child tidies their own row; no file leaves the server for it
    if (flagOffSwitch('UPNEXT_REMOVE_DELETES_WARM')) return out;
    const m = /^tmdb:(movie|show):(\d+)$/.exec(await this.dismissKeyOf(titleId));
    if (!m) return out;
    const kind = m[1] === 'movie' ? 'movie' : 'tv';
    const tmdbId = Number(m[2]);
    const tid = tmdbTitleId(kind, tmdbId);
    const ledger = (this.ledger ??= new PrewarmLedger(this.cfg.cacheDir, this.cfg.prewarmDailyBudget));
    const claims = ledger.keysFor(tid);
    if (!claims.length) return out;
    const rows = this.progress.ledger.all();
    const profiles = [...new Set(rows.map((r) => r.profile))];
    // the person removing it has chosen to; only OTHER profiles' progress protects the file
    const startedBy = (keys: string[]): boolean => profiles.filter((p) => p !== s.userId).some((p) => { const r = this.progress.positionOf(p, keys); return !!r && (r.played || r.positionSec > 0); });
    const othersKeep = this.progress.keepSet().filter((e) => e.profile !== s.userId);
    const audit = (action: string, ok: boolean, detail: Record<string, unknown>): void => this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action, target: tid, ok, detail });
    if (kind === 'movie') {
      if (startedBy([movieKey(tmdbId)]) || keepEntriesHold(othersKeep, { kind: 'movie', tmdbId })) { out.kept++; return out; }
      const r = await this.researcher.cancelMovie(tmdbId, true).then((x) => this.purgeClient(x));
      this.sweepCancel(`movie:${tmdbId}`, () => this.researcher.cancelMovie(tmdbId, true).then((x) => this.purgeClient(x)));
      for (const k of claims) ledger.drop(k);
      const jfId = (await this.tmdbIndex(true)).get(`movie:${tmdbId}`);
      if (jfId && (r.fileDeleted || r.queueRemoved)) await this.jf.deleteItem(jfId).catch(() => undefined);
      this.cache.invalidate('seerr:movie:');
      out.movie = r.fileDeleted || r.queueRemoved > 0 || r.unmonitored;
      audit('upnext.reap', true, { movie: true, fileDeleted: r.fileDeleted, queueRemoved: r.queueRemoved });
      this.jf.invalidateUser(s.userId);
      return out;
    }
    const tvdb = await this.tvdbFor(s, tmdbId);
    if (!tvdb || !this.episodes.enabled) return out;
    const jfId = (await this.tmdbIndex(true)).get(`tv:${tmdbId}`);
    for (const k of claims) {
      const ep = parseTmdbEpisode(k.slice(tid.length + 1));
      if (!ep || ep.tmdb !== tmdbId) { ledger.drop(k); continue; }
      const at = await this.libraryPair(s, tmdbId, ep);
      if (startedBy(episodeKeys({ tmdb: tmdbId, tvdb }, at.season, at.episode)) || keepEntriesHold(othersKeep, { kind: 'episode', tmdbId, tvdbId: tvdb, season: at.season, episodes: [at.episode] })) { out.kept++; continue; }
      const place = await this.placeFor(s, tmdbId, ep.season, ep.episode);
      const own = this.sonarrPair(tmdbId, ep);
      const run = () => this.episodes.cancelEpisode(tvdb, own.season, own.episode, { place, deleteFile: true }).then((x) => this.purgeClient(x));
      const r = await run();
      this.sweepCancel(`ep:${tmdbId}:${ep.season}:${ep.episode}`, run);
      ledger.drop(k);
      if (jfId) {
        const it = await this.jf.episodeBySE(s.token, s.userId, jfId, at.season, at.episode).catch(() => undefined);
        if (it?.Id && (r.fileDeleted || r.queueRemoved || r.unmonitored)) await this.jf.deleteItem(it.Id).catch(() => undefined);
      }
      if (r.found) out.episodes++;
      audit('upnext.reap', true, { season: ep.season, episode: ep.episode, fileDeleted: r.fileDeleted, queueRemoved: r.queueRemoved, unmonitored: r.unmonitored });
    }
    this.cache.invalidate(`sonarr:eps:${tvdb}`);
    this.jf.invalidateUser(s.userId);
    return out;
  }

  /**
   * Edison (10 Dec): taking a title off Continue Watching / Recently played / Ready to play also takes it off the NAS (load / offload: Play
   * loads it again). Wired to Janitor.removeTitle by app.ts. It waits OFFLOAD_GRACE_SEC (22 s) so the Undo on the toast (20 s) can stop it; a Kids profile never deletes a file, and
   * the janitor keeps the title when another profile is part-way through it or watching it now. ROW_REMOVE_OFFLOAD=off: rows only hide.
   */
  offloader?: (kind: 'movie' | 'tv', tmdbId: number, actor: { id: string; name: string }, forProfile: string) => Promise<{ title: string; removed: number; freedBytes: number; errors: string[]; kept?: string }>;
  private offloadTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** a removal from these rows takes the file off the server too (the web app says so in its message) */
  get offloads(): boolean {
    return !!this.offloader && !flagOffSwitch('ROW_REMOVE_OFFLOAD');
  }
  scheduleOffload(s: Session, dismissKey: string): void {
    if (!this.offloads || s.profile.isKids) return;
    const m = /^tmdb:(movie|show):(\d+)$/.exec(dismissKey);
    if (!m) return;
    const k = `${s.userId}|${dismissKey}`;
    clearTimeout(this.offloadTimers.get(k));
    const run = async (): Promise<void> => {
      // taken back (Undo, or the person pressed Play after all) while it waited its turn
      if (!this.offloadQueued.delete(k)) return;
      const kind = m[1] === 'movie' ? 'movie' : 'tv';
      const target = tmdbTitleId(kind, Number(m[2]));
      try {
        const r = await this.offloader!(kind, Number(m[2]), { id: s.userId, name: s.profile.name }, s.userId);
        this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'row.offload', target, ok: !r.errors.length, detail: { removed: r.removed, freedBytes: r.freedBytes, ...(r.kept ? { kept: r.kept } : {}), ...(r.errors.length ? { errors: r.errors.slice(0, 3) } : {}) } });
      } catch (e) {
        this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'row.offload', target, ok: false, detail: { error: (e as Error).message.slice(0, 200) } });
      }
      this.touchHome(s.userId, true);
    };
    const t = setTimeout(() => {
      this.offloadTimers.delete(k);
      this.offloadQueued.add(k);
      // one title after another: "Clear all" ends every wait at the same moment, and the arrs are asked several things per title
      this.offloadChain = this.offloadChain.then(run);
    }, Math.max(0, Number(process.env.OFFLOAD_GRACE_SEC ?? 22)) * 1000);
    t.unref?.();
    this.offloadTimers.set(k, t);
  }
  cancelOffload(userId: string, dismissKey: string): void {
    const k = `${userId}|${dismissKey}`;
    clearTimeout(this.offloadTimers.get(k));
    this.offloadTimers.delete(k);
    this.offloadQueued.delete(k);
  }
  private offloadQueued = new Set<string>();
  private offloadChain: Promise<void> = Promise.resolve();
  /** Play / Get / Download on a title this profile just took off a row: the person wants it after all, so it is not taken off the NAS */
  private async wantAfterAll(s: Session, titleId: string): Promise<void> {
    if (!this.offloadTimers.size && !this.offloadQueued.size) return;
    this.cancelOffload(s.userId, await this.dismissKeyOf(titleId).catch(() => ''));
  }
  /** the removal of a title that is running right now (Janitor.removalOf, wired by app.ts): a new request waits for its end */
  removalOf?: (kind: 'movie' | 'tv', tmdbId: number) => Promise<void> | undefined;

  async restoreTo(s: Session, _scope: 'upnext' | 'recent', titleIds: string[]): Promise<void> {
    for (const id of titleIds.slice(0, 200)) {
      const key = await this.dismissKeyOf(id);
      this.cancelOffload(s.userId, key);
      this.state.ledger.undismiss('upnext', s.userId, key);
      this.state.ledger.undismiss('recent', s.userId, key);
      const pid = parseTitleId(id);
      if (pid?.src === 'tmdb') this.state.ledger.unhide(s.userId, pid.kind === 'movie' ? movieKey(pid.tmdbId) : `ep:tmdb:${pid.tmdbId}`);
    }
    this.touchHome(s.userId, true);
  }

  async clearContinue(s: Session, titleId: string): Promise<void> {
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    // one list for removal: Up Next, Recently played and Ready to play drop it together
    const dkey = await this.dismissKeyOf(titleId);
    this.state.ledger.dismiss('upnext', s.userId, dkey);
    this.state.ledger.dismiss('recent', s.userId, dkey);
    void this.reapWarmed(s, titleId).catch(() => undefined);
    this.scheduleOffload(s, dkey);
    if (pid.src === 'tmdb') this.state.ledger.hide(s.userId, pid.kind === 'movie' ? movieKey(pid.tmdbId) : `ep:tmdb:${pid.tmdbId}`);
    this.touchHome(s.userId);
    const jfId = pid.src === 'jf' ? pid.itemId : (await this.tmdbIndex()).get(`${pid.kind}:${pid.tmdbId}`);
    if (!jfId) return;
    const resume = await this.jf.resume(s.token, s.userId, 50);
    for (const it of resume.filter((r) => r.Id === jfId || r.SeriesId === jfId)) await this.jf.clearResume(s.token, s.userId, it.Id!);
    this.touchHome(s.userId);
  }

  // ---------- requests & polling ----------
  async request(s: Session, titleId: string, seasons?: number[], episodeId?: string, audioLang?: string): Promise<StatusResponse> {
    // the same person asking for the same thing again inside 15 s (double click, client retry): one request, one search
    const once = this.requestOnce.run(`req|${s.userId}|${titleId}|${(seasons ?? []).join(',')}|${episodeId ?? ''}`, () => this.requestNow(s, titleId, seasons, episodeId, audioLang));
    if (!once.shared) return once.p;
    const first = await once.p;
    // the shared answer is a few seconds old: report the state as it is now
    return episodeId ? this.episodeStatus(s, titleId, episodeId).catch(() => first) : first;
  }

  /** the item reached Ready / failed: a later request for it is a new one, not a duplicate of the earlier click */
  forgetRequest(userId: string, titleId: string, episodeId?: string): void {
    this.requestOnce.forget(`req|${userId}|${titleId}||${episodeId ?? ''}`);
  }

  private async requestNow(s: Session, titleId: string, seasons?: number[], episodeId?: string, audioLang?: string): Promise<StatusResponse> {
    this.findable.hold();
    const cid = parseCutId(titleId);
    if (cid) {
      if (s.profile.isKids) throw new HttpError(403, 'This title is not available on this profile', undefined, 'kids_blocked');
      const film = this.cuts?.cfg.enabled ? await this.cutFilm(s, cid.tmdbId) : undefined;
      if (!film) throw new HttpError(409, 'This version can’t be loaded right now.');
      this.cuts!.want(film, cid.cut);
      return this.status(s, titleId);
    }
    const pid = parseTitleId(titleId);
    if (!pid || pid.src !== 'tmdb') throw new HttpError(400, 'Only TMDB titles can be requested');
    await this.wantAfterAll(s, titleId);
    const leaving = this.removalOf?.(pid.kind, pid.tmdbId);
    if (leaving) await withTimeout(leaving, 20_000, undefined);
    // round 9: one episode → Sonarr, that episode only
    if (episodeId) {
      const pe = parseTmdbEpisode(episodeId);
      if (pe) { this.endCancelSweep(`ep:${pe.tmdb}:${pe.season}:${pe.episode}`); this.endCancelSweep(`series:${pe.tmdb}`); }
      return this.getEpisode(s, titleId, episodeId, 'get', audioLang);
    }
    // Edison (8 Dec): a show is never fetched whole, nor a season. A show (or season) request without an episode becomes a Get of the ONE
    // episode this profile will watch next (the progress ledger decides: resume, or the one after the last finished, else S1E1 / the
    // season's first); the player prepares the episode after it while this one plays. The status poll without an episode follows it.
    if (pid.kind === 'tv') {
      if (!this.episodes.enabled) throw this.notSetUp('shows', 'Sonarr', 'SONARR_URL and SONARR_API_KEY');
      const start = await this.showStartEpisode(s, pid.tmdbId, seasons);
      this.endCancelSweep(`ep:${pid.tmdbId}:${parseTmdbEpisode(start)?.season}:${parseTmdbEpisode(start)?.episode}`);
      this.endCancelSweep(`series:${pid.tmdbId}`);
      this.showStarts.set(`${s.userId}|${titleId}`, { episodeId: start, at: Date.now() });
      if (this.showStarts.size > 500) this.showStarts.delete(this.showStarts.keys().next().value as string);
      this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'request.show-as-episode', target: start, ok: true, detail: { seasons: seasons ?? 'all' } });
      return this.getEpisode(s, titleId, start, 'get', audioLang);
    }
    this.endCancelSweep(`movie:${pid.tmdbId}`);
    this.warmer.hush(20_000); // until the follower takes over (GrabFollower.onWaiting)
    if (!this.seerr) throw this.notSetUp('titles', 'Seerr', 'SEERR_URL and SEERR_API_KEY');
    await this.assertKidsRequestable(s, pid.kind, pid.tmdbId);
    // its date can't be trusted: the press is remembered, so the searches after this one do not wait for that date
    if (pid.kind === 'movie' && this.releases.film(pid.tmdbId, this.truth.releaseDates(await this.truth.index().catch(() => null), pid.tmdbId)).uncertain) {
      this.releases.mark(`movie:${pid.tmdbId}`);
      this.researcher.forgetUnreleased();
    }
    const actor = await this.seerrActor(s);
    // the source search starts now, while Seerr adds the film to Radarr (2-5 s, 10 Dec 2026): the pre-filter then waits for this verified
    // pick instead of searching after the add. Not when another audio language was asked for (the full search ranks by language)
    if (pid.kind === 'movie' && !audioLang && (process.env.RESOLVE_ON_REQUEST ?? 'on').toLowerCase() !== 'off') void this.resolveAhead(s, titleId, 'play-focus', undefined, 'user').catch(() => undefined);
    try {
      await this.seerr.createRequest({ mediaType: pid.kind, mediaId: pid.tmdbId, is4k: false }, actor);
      this.cache.invalidate(`seerr:${pid.kind === 'movie' ? 'movie' : 'tv'}:`);
      this.cache.invalidate(`seerrreq:${s.seerrUserId}`);
      this.recentAsks.set(`${pid.kind}:${pid.tmdbId}`, Date.now());
      this.noteSearchedAsk(`${pid.kind}:${pid.tmdbId}`);
      this.noteAsker(`${pid.kind}:${pid.tmdbId}`, s);
      this.watcher?.activate(`${pid.kind}:${pid.tmdbId}`);
      this.seerrMemo.clear();
      this.notFound.forget(`${titleId}|now|`);
      if (pid.kind === 'movie' && ((process.env.RELEASE_PREFILTER_MOVIES ?? 'on').toLowerCase() !== 'off' || appOwnsMovieSearch())) void this.prefilterMovie(pid.tmdbId, `${titleId}|now|`, false, audioLang, s.userId).catch(() => undefined);
      this.touchHome(s.userId);
    } catch (e) {
      const st = e instanceof Error && 'status' in e ? (e as { status: number }).status : 0;
      // Seerr's own per-user checks (quota, 4K permission): a clear answer, not Seerr's raw error text
      if (st === 403) throw new HttpError(403, 'This profile’s request limit is used up for now.', undefined, 'request_budget');
      // 409: already requested — fine, we just poll
      if (st !== 409) throw e;
      // Seerr already holds a request, so Seerr itself does nothing more. Radarr may have drifted under it: the film un-monitored by an
      // earlier cancel (Radarr ignores it for good), or removed (nothing will ever pick it up). Neither may wait out the 3 min "just asked" window.
      if (pid.kind === 'movie') {
        const arr = await this.radarrMovieState(pid.tmdbId).catch(() => 'unknown' as const);
        // the person pressed Play again: a fresh search runs below, so an old "not found" / "taken down" answer must not end the wait at once
        // (12 Dec 2026, Shoplifters: the new search grabbed a copy while the screen already said "taken down")
        if (arr === 'unmonitored' || (arr === 'wanted' && appOwnsMovieSearch())) this.notFound.forget(`${titleId}|now|`);
        // not in Radarr at all: the Preparing poll's heal resets Seerr's stale record and asks again right away
        if (arr === 'missing') return this.status(s, titleId, true);
        // un-monitored: monitored again and fetched (known-good release first) by the pre-filter
        if (arr === 'unmonitored') void this.prefilterMovie(pid.tmdbId, `${titleId}|now|`, true, audioLang, s.userId).catch(() => undefined);
        // monitored, no file: since the app owns movie search (MOVIE_SEARCH_OWNER=app) and Radarr re-grabs nothing after a failure, nobody is
        // searching it. Run the checked pick again (it returns at once if a download is already queued); its follower fails over to the next
        // live copy (11 Dec 2026, Clayface: Play on a film asked for the day before started nothing after its copy failed)
        else if (arr === 'wanted' && appOwnsMovieSearch()) void this.prefilterMovie(pid.tmdbId, `${titleId}|now|`, false, audioLang, s.userId).catch(() => undefined);
      }
      this.recentAsks.set(`${pid.kind}:${pid.tmdbId}`, Date.now());
    }
    return this.status(s, titleId);
  }

  /** is this film out? The usual gate, then Radarr's dates, TMDB's release list and the streaming services read together (filmVerdict) */
  private async filmGate(tmdbId: number, seerrUserId?: number, details?: SeerrMovieDetails): Promise<FilmVerdict> {
    const radarr = this.truth.releaseDates(await this.truth.index().catch(() => null), tmdbId);
    const d = details ?? ((this.seerr ? await this.seerrDetails('movie', tmdbId, seerrUserId).catch(() => undefined) : undefined) as SeerrMovieDetails | undefined);
    if (d) this.releases.noteFilm(tmdbId, this.factsOf(d));
    return this.releases.film(tmdbId, radarr);
  }
  private readonly releases = sharedReleaseBook();
  private factsOf(d: SeerrMovieDetails) {
    return tmdbFacts(d.releaseDate, d.releases, d.watchProviders, d.status);
  }

  /** a show request without an episode: the episode it became (per profile and title), so a status poll without an episode follows it */
  private showStarts = new Map<string, { episodeId: string; at: number }>();
  /** the episode this profile will watch next, as the request path and the stale-record heal pick it */
  private async showStartEpisode(s: Session, tmdbId: number, seasons?: number[]): Promise<string> {
    // where this profile is in the show (the progress ledger, never wiped) decides; Seerr's season sizes place a season's end
    const watched = (() => { try { return this.state.ledger.byTitle(`ep:tmdb:${tmdbId}`).filter((r) => r.profile === s.userId); } catch { return []; } })();
    const sizes = watched.length && this.seerr ? await this.seerrDetails('tv', tmdbId, s.seerrUserId).then((d) => new Map(((d as SeerrTvDetails).seasons ?? []).map((x) => [x.seasonNumber, x.episodeCount ?? 0] as [number, number])), () => undefined) : undefined;
    const start = parseTmdbEpisode(startEpisodeIdFor(tmdbId, seasons, watched, sizes))!;
    const at = this.order.toTmdb(tmdbId, start);
    return `tmdbep-${tmdbId}-${at.season}-${at.episode}`;
  }

  /** the episode a show-level request (no episode) became for this profile in the last 12 h, if any */
  showStartFor(userId: string, titleId: string): string | undefined {
    const hit = this.showStarts.get(`${userId}|${titleId}`);
    return hit && Date.now() - hit.at < 12 * 3600_000 ? hit.episodeId : undefined;
  }

  /** `heal`: the person pressed Play / Get on it (the Preparing screen polls with it) — a stale Seerr record may be reset and asked for again */
  async status(s: Session, titleId: string, heal = false): Promise<StatusResponse> {
    const cid = parseCutId(titleId);
    if (cid && this.cuts) return { titleId, availability: this.cutAvailability(cid.tmdbId, cid.cut), event: this.cuts.event(cid.tmdbId, cid.cut), jellyfinId: this.cuts.copy(cid.tmdbId, cid.cut)?.itemId };
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    if (pid.src === 'jf') return { titleId, availability: { state: 'ready' }, event: { step: 'ready', progress: 1, message: 'Ready' }, jellyfinId: pid.itemId };
    let jfId = (await this.tmdbIndex()).get(`${pid.kind}:${pid.tmdbId}`);
    if (pid.kind === 'movie' && this.proven) {
      const pk = `movie:${pid.tmdbId}`;
      // a source that was confirmed working and then really broke: the replacement is being found, say so (Preparing, not Play)
      if (this.proven.replacing(pk)) return { titleId, availability: { state: 'preparing', progress: 0.1, note: 'Searching' }, event: { step: 'searching', progress: 0.18, message: 'Finding a replacement source' }, jellyfinId: undefined };
      // a confirmed-working source is on the NAS (and is still the file the library lists now): Ready, without asking Seerr or the arrs anything
      if (jfId && (await this.proven.isProvenKeyCurrent(pk))) return { titleId, availability: { state: 'ready' }, event: { step: 'ready', progress: 1, message: 'Ready' }, jellyfinId: jfId };
    }
    const d = this.seerr ? await this.seerrDetails(pid.kind, pid.tmdbId, s.seerrUserId) : undefined;
    if (!jfId && d?.mediaInfo && (d.mediaInfo.status === 4 || d.mediaInfo.status === 5)) {
      // Seerr thinks it's there: refresh the index, then fall back to name+year search
      jfId = (await this.tmdbIndex(true)).get(`${pid.kind}:${pid.tmdbId}`);
      // Seerr's own pointer is only trusted when that Jellyfin item still exists (after a clean-slate / janitor run it keeps pointing
      // at an item that is gone and the title would show "Ready" with nothing to play)
      const pointer = d.mediaInfo.jellyfinMediaId ?? undefined;
      if (!jfId && pointer) jfId = (await this.jf.item(s.token, s.userId, pointer).then((it) => (it?.Id ? pointer : undefined), () => undefined));
      if (!jfId) {
        const name = 'title' in d ? d.title : d.name;
        const y = Number(('releaseDate' in d ? d.releaseDate : (d as SeerrTvDetails).firstAirDate)?.slice(0, 4)) || undefined;
        jfId = (await this.jf.findByNameYear(s.token, s.userId, name, y, pid.kind, pid.tmdbId).catch(() => undefined))?.Id;
      }
    }
    // a film the arr has imported but Jellyfin has not listed yet: look for exactly that film now instead of waiting for the 60 s index
    // (Seerr stays at PROCESSING and AltMount imports in seconds, so no poll ever sees "downloading" or 4/5)
    if (!jfId && pid.kind === 'movie' && d) jfId = (await this.fastMovieLookup(s, pid.tmdbId, d)) ?? jfId;
    if (!jfId && pid.kind === 'movie' && this.libraryGap.has(`movie:${pid.tmdbId}`)) {
      const gap = this.libraryGap.get(`movie:${pid.tmdbId}`)!;
      if (Date.now() - gap.since > 10 * 60_000) this.libraryGap.delete(`movie:${pid.tmdbId}`);
      // the library was told to rescan several times and still cannot see the file: say what is wrong instead of looping (the mount, not a slow scan)
      // the mount is only blamed after LIBRARY_GAP_MOUNT_SEC (90 s): Jellyfin sometimes takes ~50 s to list a fresh film although the file reads
      // fine (Frankenweenie, 10 Dec 2026, 6 scans in ~20 s said "the mount may be reconnecting" while it was not)
      else if (gap.tries >= this.libraryGapTries && Date.now() - gap.since >= this.libraryGapMountMs) return { titleId, availability: { state: 'preparing', progress: 0.95, note: 'The library cannot see the media mount' }, event: { step: 'library', progress: 0.95, message: 'It has arrived, but the library cannot see it yet (the mount may be reconnecting)' }, jellyfinId: undefined };
      else return { titleId, availability: { state: 'preparing', progress: 0.95, note: 'Adding it to your library' }, event: { step: 'library', progress: 0.95, message: 'Adding it to your library' }, jellyfinId: undefined };
    }
    // remember fallback matches so play/detail/person pages see the title as Ready immediately
    const wasIndexed = !!this.index?.idx.has(`${pid.kind}:${pid.tmdbId}`);
    if (jfId) this.index?.idx.add(`${pid.kind}:${pid.tmdbId}`, jfId);
    // it just (re)appeared: write every profile's ledger progress into the new item before anyone presses Play
    if (jfId && !wasIndexed) this.indexSync = this.progress.reconcileTitle(pid.kind === 'movie' ? movieKey(pid.tmdbId) : `ep:tmdb:${pid.tmdbId}`, jfId).catch(() => 0);
    // Radarr/Sonarr finished (the download entry disappeared, or Seerr already says available) but Jellyfin hasn't
    // scanned it yet: trigger the library scan now instead of waiting for the next scheduled one
    const key = `${pid.kind}:${pid.tmdbId}`;
    const downloading = !!d?.mediaInfo?.downloadStatus?.length;
    const landing = this.landing.check(key, { downloading, onNas: !!jfId });
    if (!downloading && !jfId && (landing || d?.mediaInfo?.status === 4 || d?.mediaInfo?.status === 5)) void this.triggerScan(pid.kind);
    const seerrSays = availabilityFromSeerr(d?.mediaInfo, !!jfId, pid.kind === 'tv' ? 'show' : 'movie');
    const arrName = pid.kind === 'tv' ? 'Sonarr' : 'Radarr';
    const askKey = `${pid.kind}:${pid.tmdbId}`;
    // the arr wins: Seerr still "processing" / "available" for a title Radarr / Sonarr dropped (removed, unmonitored, queue item deleted)
    let availability = this.truth.correct(await this.truth.index().catch(() => null), pid.kind === 'tv' ? 'tv' : 'movie', pid.tmdbId, seerrSays);
    if (availability !== seerrSays && !jfId) {
      // just asked for: Seerr hands the request to the arr within a minute or two; until then "not in the arr" is expected, not a failure
      if (Date.now() - (this.recentAsks.get(askKey) ?? 0) < 3 * 60_000) {
        return { titleId, availability: seerrSays, event: { step: 'searching', progress: 0.18, message: `Waiting for ${arrName} to pick it up` }, jellyfinId: jfId };
      }
      // look again with a fresh read before believing a cached "stopped"
      const fresh = await this.truth.index(true).catch(() => null);
      if (this.truth.correct(fresh, pid.kind === 'tv' ? 'tv' : 'movie', pid.tmdbId, seerrSays) === seerrSays) availability = seerrSays;
      else if (heal && this.lastIdx && (await this.healStale(s, pid, d?.mediaInfo as SeerrMediaInfo | undefined))) {
        // Seerr kept a stale "available / processing" record for something that is not on the NAS and not in the arr: it was reset and asked for again
        return { titleId, availability: { state: 'preparing', progress: 0.1 }, event: { step: 'searching', progress: 0.18, message: `Asking ${arrName} again` }, jellyfinId: undefined };
      }
    }
    if (availability !== seerrSays) return { titleId, availability, event: { step: 'failed', progress: 0, message: `${arrName} isn’t fetching this one right now · it’s back to Get` }, jellyfinId: jfId };
    if (availability.state === 'preparing' && !jfId) this.stillWaiting(key, s);
    // stuck in Searching while the page polls: ask the arr's indexers again (at most every 10 min, a few tries a day)
    // not in the first minutes after a request that went out: Seerr's search-on-add and the pre-filter are still working on it, and a third
    // search from here grabbed the same release again (8 Dec, Spider-Man: Into the Spider-Verse). A repeat press on a title already asked
    // for (Seerr 409) starts no search of its own, so it does not hold the re-search back.
    const justAsked = Date.now() - (this.searchedAsks.get(askKey) ?? 0) < 3 * 60_000;
    if (availability.state === 'preparing' && !jfId && !downloading && !justAsked) this.onNoRelease?.();
    if (availability.state === 'preparing' && !jfId && !downloading && !justAsked) void (pid.kind === 'movie' ? this.researcher.movie(pid.tmdbId) : this.researcher.show(pid.tmdbId)).catch(() => undefined);
    return { titleId, availability, event: prepareEventFrom(availability, !!d?.mediaInfo?.downloadStatus?.length), jellyfinId: jfId };
  }

  /** titles asked for in the last minutes (key `movie:123`): the arr may not have them yet */
  private recentAsks = new Map<string, number>();
  /** requests that really went out (Seerr accepted them, so the arr searches on add): no extra search from the status poll for 3 min */
  private searchedAsks = new Map<string, number>();
  private noteSearchedAsk(key: string): void {
    this.searchedAsks.set(key, Date.now());
    if (this.searchedAsks.size > 500) this.searchedAsks.delete(this.searchedAsks.keys().next().value as string);
  }
  private healedAt = new Map<string, number>();
  /**
   * Seerr remembers a title as available / processing, but Jellyfin doesn't have it and Radarr / Sonarr aren't holding it (a file
   * deleted by hand, an import that never happened). Waiting never fixes that: forget Seerr's record and ask again — once per
   * 10 minutes per title, and never for a profile that may not request it.
   */
  private async healStale(s: Session, pid: { kind: 'movie' | 'tv'; tmdbId: number }, mi: SeerrMediaInfo | undefined): Promise<boolean> {
    const key = `${pid.kind}:${pid.tmdbId}`;
    if (!this.seerr || !mi?.id || Date.now() - (this.healedAt.get(key) ?? 0) < 10 * 60_000) return false;
    this.healedAt.set(key, Date.now());
    try {
      await this.assertKidsRequestable(s, pid.kind, pid.tmdbId);
      const gone = (e: { status?: number }) => (e.status === 404 ? undefined : Promise.reject(e));
      for (const r of (mi.requests ?? []) as { id?: number }[]) if (typeof r.id === 'number') await this.seerr.deleteRequest(r.id).catch(gone);
      await this.seerr.deleteMedia(mi.id).catch(gone);
      this.cache.invalidate(`seerr:${pid.kind === 'movie' ? 'movie' : 'tv'}:`);
      this.cache.invalidate(`seerrreq:${s.seerrUserId}`);
      if (pid.kind === 'tv') {
        // never the whole show again: the one episode this profile watches next (the poll follows it)
        if (!this.episodes.enabled) return false;
        const titleId = `tmdb-tv-${pid.tmdbId}`;
        const start = await this.showStartEpisode(s, pid.tmdbId);
        this.showStarts.set(`${s.userId}|${titleId}|now`, { episodeId: start, at: Date.now() });
        await this.getEpisode(s, titleId, start, 'heal');
      } else {
        await this.seerr.createRequest({ mediaType: pid.kind, mediaId: pid.tmdbId, is4k: false }, await this.seerrActor(s));
        // nobody else searches a film the app asked for (MOVIE_SEARCH_OWNER=app), and the "just asked" mark below holds the re-search back
        this.searchAfterAsk(pid.tmdbId, `tmdb-movie-${pid.tmdbId}|now|`);
      }
      this.recentAsks.set(key, Date.now());
      this.noteSearchedAsk(key);
      console.warn(`[heal] ${key}: Seerr's record was stale (not on the NAS, not in the arr) — reset and requested again`);
      return true;
    } catch (e) {
      console.warn(`[heal] ${key} failed: ${(e as Error).message}`);
      return false;
    }
  }

  /** a download that just finished: scan until the title lands, for a short while only (landing-scan.ts) */
  private landing = new LandingScan();
  private lastScan = new Map<string, number>();
  /** at most one library scan per kind every 10 s (a fresh import shows up in seconds, not minutes) */
  async triggerScan(kind: 'movie' | 'tv', gapMs = 10_000, dropIndex = true): Promise<boolean> {
    const t = Date.now();
    if (within(this.lastScan.get(kind), gapMs, t)) return false;
    this.lastScan.set(kind, t);
    await this.jf.refreshLibraries(kind).catch(() => 0);
    if (dropIndex) this.index = null; // re-read the TMDB index on the next poll
    return true;
  }

  /**
   * Opt-in (RELEASE_PREFILTER_MOVIES=on): Seerr hands a film to Radarr, which searches by itself within seconds. When dead release groups
   * are known and Radarr has not queued anything yet, pick the best live release from the interactive search instead. Off by default: it
   * races Seerr's own search, so it only acts when the queue is still empty.
   */
  /** where Radarr has the film: 'missing' (not added), 'unmonitored', 'has' (file on disk), 'wanted'; 'unknown' without Radarr */
  private async radarrMovieState(tmdbId: number): Promise<'missing' | 'unmonitored' | 'has' | 'wanted' | 'unknown'> {
    const e = this.cfg.keepTag.radarr;
    if (!e) return 'unknown';
    const m = (await arrCall<{ tmdbId?: number; monitored?: boolean; hasFile?: boolean }[]>(this.fetchImpl, e, 'GET', '/api/v3/movie', { tmdbId })).find((x) => x.tmdbId === tmdbId);
    return !m ? 'missing' : m.hasFile ? 'has' : m.monitored === false ? 'unmonitored' : 'wanted';
  }

  /** after the app asked Seerr for a film outside a Play (a pre-warm, a stale-record heal): run the checked pick, as a Play's request does */
  private searchAfterAsk(tmdbId: number, noteKey: string): void {
    if ((process.env.RELEASE_PREFILTER_MOVIES ?? 'on').toLowerCase() !== 'off' || appOwnsMovieSearch()) void this.prefilterMovie(tmdbId, noteKey, false).catch(() => undefined);
  }

  /**
   * `repeat`: a press on a film Seerr already holds a request for (409). Only an un-monitored film is acted on then (monitored again,
   * then fetched); a monitored one is already being searched by Radarr and must not get a second search from here.
   */
  private langsByViewer?: Map<string, string>;
  private viewerLangMap(): Map<string, string> {
    return (this.langsByViewer ??= new Map(this.state.kvAll('viewer-lang').map((x) => [x.key, x.value])));
  }
  /** the language a profile watches in ("Your language" in Settings lives on the device, so each request that may fetch something says it) */
  noteViewerLang(userId: string, raw: unknown): void {
    const code = typeof raw === 'string' && raw.length <= 12 ? langCode(raw) : undefined;
    if (!code || this.viewerLangMap().get(userId) === code) return;
    this.viewerLangMap().set(userId, code);
    this.state.kvPut('viewer-lang', userId, code);
  }
  /** what a fetched copy should suit: this profile's language, or everyone's here when nobody in particular asks; English until somebody says */
  viewerLangs(userId?: string): string[] {
    const m = this.viewerLangMap();
    const own = userId ? m.get(userId) : undefined;
    if (own) return [own];
    const all = [...new Set(m.values())];
    return all.length && !userId ? all : ['en'];
  }

  private async prefilterMovie(tmdbId: number, noteKey: string, repeat = false, audioLang?: string, userId?: string): Promise<void> {
    const e = this.cfg.keepTag.radarr;
    const owns = appOwnsMovieSearch();
    if (!e || (!this.prefilter.enabled && !owns)) return;
    // Seerr adds the film to Radarr within a second or two: look early (600 ms), then every 1.2 s, so the choice is made before Radarr's own search grabs.
    // A film that played here before (its release stored, release-ledger + local-nzb) looks sooner and more often: the known-good release must
    // reach Radarr before Radarr's own search-on-add grabs some other one (each look is one cheap GET /movie)
    // a cancel (or a newer request, which runs its own pre-filter) after this one started ends it: never monitor a cancelled film again
    const gen = this.cancelGen.get(`movie:${tmdbId}`);
    const known = await this.prefilter.knownLocal('radarr', `tmdb:${tmdbId}`).catch(() => null);
    // every request looks quickly now: Seerr adds the film to Radarr in ~1-2 s and the search can only start once it is there (10 Dec: the
    // 1.2 s gap cost Wonka ~2.5 s before its search began); a look is one cheap local GET
    const [first, gap, tries] = known ? [250, 400, 30] : [300, 400, 36];
    for (let i = 0; i < tries; i++) {
      await new Promise((r) => setTimeout(r, i === 0 ? first : gap));
      const m = (await arrCall<{ id: number; tmdbId?: number; imdbId?: string; year?: number; title?: string; alternateTitles?: { title?: string }[]; monitored?: boolean; hasFile?: boolean; originalLanguage?: { name?: string }; genres?: string[] }[]>(this.fetchImpl, e, 'GET', '/api/v3/movie', { tmdbId })).find((x) => x.tmdbId === tmdbId);
      if (!m) continue;
      if (m.hasFile || this.cancelGen.get(`movie:${tmdbId}`) !== gen) return;
      if (repeat && m.monitored !== false) return;
      if (m.monitored === false) {
        // asked for now, so wanted: an un-monitored film (an earlier cancel, Seerr's own add racing) is refused by Radarr's decision engine
        // ("Movie is not monitored") and never searched, which stalls the request. Monitor it again before pushing or searching.
        await arrCall(this.fetchImpl, e, 'PUT', '/api/v3/movie/editor', {}, { movieIds: [m.id], monitored: true });
        this.state.audit.add({ actor: 'system', action: 'request.movie-remonitor', target: `movie:${tmdbId}`, ok: true, detail: { radarrId: m.id, repeat } });
        void this.truth.index(true).catch(() => null);
      }
      const searchFrom = Date.now();
      const req: PrefilterRequest = {
        kind: 'radarr', app: 'radarr', e, itemId: m.id, label: m.title ?? `movie ${tmdbId}`, ledgerScope: `tmdb:${tmdbId}`, noteKey, background: true, resolveKey: `movie:${tmdbId}`, ids: { tmdbId, imdbId: m.imdbId, title: m.title, year: m.year, alt: (m.alternateTitles ?? []).map((a) => a.title ?? '').filter(Boolean) },
        bothAudio: isJapaneseAnime(m),
        lang: { ...(audioLang ? { want: audioLang } : {}), original: m.originalLanguage?.name, yours: this.viewerLangs(userId) },
        stillWanted: async () => !(await arrCall<{ records?: unknown[] }>(this.fetchImpl, e, 'GET', '/api/v3/queue', { page: 1, pageSize: 10, movieIds: m.id })).records?.length,
      };
      const q = await arrCall<{ records?: Parameters<typeof queueRowFailed>[0][] }>(this.fetchImpl, e, 'GET', '/api/v3/queue', { page: 1, pageSize: 10, movieIds: m.id });
      // a row AltMount already failed is not "on its way": it would otherwise stop this search and leave the title in "Searching" for good
      if (q.records?.some((r) => !queueRowFailed(r))) {
        // a copy is already on its way (an earlier press, a re-search): nothing new is searched, but if that copy fails the next live one is
        // grabbed at once instead of the title sitting in "Searching" until someone opens it again (11 Dec 2026, Clayface)
        if (this.cancelGen.get(`movie:${tmdbId}`) === gen) {
          this.prefilter.remember(req);
          void this.follower.follow({ key: noteKey, kind: 'radarr', e, itemId: m.id, label: m.title ?? `movie ${tmdbId}` }, searchFrom - 15_000);
        }
        return;
      }
      const out = this.prefilter.enabled ? await this.prefilter.searchAndGrab(req) : { handled: false, action: 'skipped' as const, reason: 'RELEASE_PREFILTER=off' };
      // Seerr no longer makes Radarr search on add (MOVIE_SEARCH_OWNER=app): when our pick did not grab or hand off, Radarr's own search runs now,
      // so a film is never left unsearched (10 Dec 2026: Radarr's search-on-add kept beating the language-aware, checked pick: Frankenweenie in Spanish)
      if (owns && !out.handled && this.cancelGen.get(`movie:${tmdbId}`) === gen) void this.prefilter.autoSearch(req).catch(() => undefined);
      if (out.action !== 'skipped') this.onPrepareNote?.(noteKey, { action: out.action, reason: out.reason, picked: out.picked, droppedGroups: out.dropped?.groups, droppedCount: out.dropped?.count, considered: out.considered, searchMs: out.searchMs, grabMs: out.grabMs });
      // whoever grabbed (we, or Radarr's own search racing us), a copy that fails is replaced by the next live one at once; our own grab is
      // also checked to have reached Radarr at all (expectGrabAt: an NZB the indexer refused leaves no failed-download event)
      if (this.cancelGen.get(`movie:${tmdbId}`) === gen) void this.follower.follow({ key: noteKey, kind: 'radarr', e, itemId: m.id, label: m.title ?? `movie ${tmdbId}`, ...(out.action === 'grabbed' ? { expectGrabAt: Date.now() } : {}) }, searchFrom - 15_000);
      return;
    }
  }

  /**
   * Event-driven readiness: Radarr / Sonarr tell us the moment an import finished (their "On Import" webhook, routes8.ts
   * POST /api/hooks/arr). The throttle for that film is lifted, the library is scanned now and the arr truth is re-read, so the very next
   * status poll finds the file instead of waiting for the next throttle slot. Polling stays as the fallback.
   */
  /** an import just finished: the file's own check can start now, beside the library's listing (status-notify.ts) */
  onArrived?: (kind: 'movie' | 'tv', tmdbId: number, eps: { season?: number; episode?: number }[]) => void;
  async onArrImported(kind: 'movie' | 'tv', tmdbId?: number, eps: { season?: number; episode?: number }[] = []): Promise<void> {
    if (kind === 'movie' && tmdbId) this.movieProbeAt.delete(tmdbId);
    if (tmdbId) this.recentAsks.set(`${kind}:${tmdbId}`, Math.max(this.recentAsks.get(`${kind}:${tmdbId}`) ?? 0, Date.now() - 60_000));
    this.seerrMemo.clear();
    void this.truth.index(true).catch(() => null);
    // the waiting status polls hear "imported" now, not after the library scan request has been answered (Jellyfin can take a while to
    // accept it); the targeted look for the item starts at the same time (its first look is ~300 ms later, the scan is asked for by then)
    const key = tmdbId ? `${kind}:${tmdbId}` : undefined;
    const scan = kind === 'movie'
      ? this.triggerScan('movie', 1_000, false).catch(() => false)
      : (async () => {
          const seriesId = tmdbId ? (await this.tmdbIndex()).get(`tv:${tmdbId}`) : undefined;
          // an import EVENT is the news that the throttle (8 s per show) exists to protect against: refresh now
          if (seriesId) this.lastSeriesScan.delete(seriesId);
          await this.scanImportedEpisode(seriesId);
        })().catch(() => undefined);
    this.waiters.notify(key);
    if (tmdbId) this.onArrived?.(kind, tmdbId, eps);
    this.targetedReady(kind, tmdbId, eps);
    await scan;
    this.waiters.notify(key);
  }

  /** a short-lived memo of Seerr's detail read, so a poll every 2 s does not mean a Seerr call every 2 s (SEERR_STATUS_TTL_MS, default 2500) */
  private seerrMemo = new Map<string, { at: number; p: Promise<SeerrMovieDetails | SeerrTvDetails> }>();
  private seerrDetails(kind: 'movie' | 'tv', id: number, userId?: number): Promise<SeerrMovieDetails | SeerrTvDetails> {
    // (the contract fakes advance their state per Seerr call, so tests default to no memo unless SEERR_STATUS_TTL_MS is set)
    const ttl = Number(process.env.SEERR_STATUS_TTL_MS ?? (process.env.NODE_ENV === 'test' ? 0 : 2500));
    const key = `${kind}:${id}:${userId ?? ''}`;
    const hit = this.seerrMemo.get(key);
    if (ttl > 0 && hit && Date.now() - hit.at < ttl) return hit.p;
    const p = (kind === 'movie' ? this.seerr!.movie(id, userId) : this.seerr!.tv(id, userId)) as Promise<SeerrMovieDetails | SeerrTvDetails>;
    if (ttl > 0) {
      if (this.seerrMemo.size > 300) this.seerrMemo.delete(this.seerrMemo.keys().next().value as string);
      this.seerrMemo.set(key, { at: Date.now(), p });
      p.catch(() => this.seerrMemo.delete(key));
    }
    return p;
  }

  /** who asked for an item (their session finds it in Jellyfin for the targeted poll); memory only */
  private askers = new Map<string, Session>();
  private noteAsker(key: string, s: Session): void {
    if (this.askers.size > 200) this.askers.delete(this.askers.keys().next().value as string);
    this.askers.set(key, s);
  }
  /**
   * Somebody is looking at a title that is still on its way. Who asked and which downloads to watch live in memory only, so after a restart in
   * the middle of a fetch nobody told Sonarr / Radarr that the copy was in: their own look runs once a minute (26 Dec 2026). Every status read
   * of an unfinished title puts both back.
   */
  private stillWaiting(key: string, s: Session): void {
    this.noteAsker(key, s);
    this.watcher?.activate(key, 30_000);
  }
  /** titles found by name before Jellyfin had given them their TMDB id (the index is read by that id) */
  private justListed = new Map<string, { id: string; at: number }>();
  private noteListed(key: string, id: string): void {
    this.index?.idx.add(key, id);
    this.justListed.set(key, { id, at: Date.now() });
  }
  private targeting = new Set<string>();
  /**
   * After an import event: look for exactly this item in Jellyfin every ~300 ms (a single search, not an index rebuild) until it is
   * there or 15 s have passed, then wake the long-polling status requests. Needs a session that asked for it; without one the
   * ordinary status polls (fastMovieLookup / episodeBySE) do the same job a little later.
   */
  private targetedReady(kind: 'movie' | 'tv', tmdbId: number | undefined, eps: { season?: number; episode?: number }[]): void {
    const c = this.arrEventsCfg;
    if (!c.directRefresh || !tmdbId) return;
    const key = `${kind}:${tmdbId}`;
    const s = this.askers.get(key);
    if (!s || this.targeting.has(key)) return;
    this.targeting.add(key);
    const t0 = Date.now();
    void (async () => {
      try {
        while (Date.now() - t0 < c.targetedPollMaxMs) {
          await new Promise((r) => setTimeout(r, c.targetedPollMs));
          let found = false;
          if (kind === 'movie') {
            const d = (await this.seerrDetails('movie', tmdbId, s.seerrUserId).catch(() => undefined)) as SeerrMovieDetails | undefined;
            if (d) {
              const y = Number(d.releaseDate?.slice(0, 4)) || undefined;
              const it = await this.jf.findByNameYear(s.token, s.userId, d.title, y, 'movie', tmdbId).catch(() => undefined);
              if (it?.Id) { this.noteListed(key, it.Id); void this.tmdbIndex(true).catch(() => undefined); found = true; }
            }
          } else {
            const want = eps.filter((e) => e.season !== undefined && e.episode);
            if (!want.length) break;
            // a brand-new show is not in the index yet: find the series itself (it appears seconds after the scan)
            const seriesId = (await this.tmdbIndex()).get(`tv:${tmdbId}`) ?? (await this.fastSeriesLookup(s, tmdbId));
            if (seriesId) {
              const got = await Promise.all(want.slice(0, 3).map((e) => this.jf.episodeBySE(s.token, s.userId, seriesId, e.season!, e.episode!).catch(() => undefined)));
              found = got.every((g) => !!g?.Id);
            }
          }
          if (found) {
            this.stages.advance(key, 'ready');
            this.waiters.notify(key);
            this.state.audit.add({ actor: 'arr-events', actorName: 'Arr events', action: 'ready.targeted', target: key, ok: true, detail: { ms: Date.now() - t0 } });
            break;
          }
        }
      } finally {
        this.targeting.delete(key);
      }
    })();
  }

  /** TheTVDB id → TMDB id through Sonarr's own series list (older Sonarr webhooks carry only the tvdbId) */
  private async tmdbFromTvdb(tvdbId: number): Promise<number | undefined> {
    const e = this.cfg.keepTag.sonarr;
    if (!e) return undefined;
    const r = await arrCall<{ tmdbId?: number }[]>(this.fetchImpl, e, 'GET', '/api/v3/series', { tvdbId }, undefined, 5_000).catch(() => []);
    const id = r?.[0]?.tmdbId;
    return id && id > 0 ? id : undefined;
  }

  /**
   * Extra audio languages (server/src/pipeline/companions.ts): the newest films and episodes on the NAS whose file lacks one of the profiles'
   * extra audio languages are queued for a second copy. Runs after every import and every 15 min (app.ts); cheap when nothing is wanted.
   */
  async companionSweep(limit = 40): Promise<number> {
    const c = this.companions;
    if (!c?.cfg.enabled) return 0;
    const langs = wantedLanguages(this.state.allSettingsJson());
    const key = this.cfg.jellyfinApiKey;
    if (!langs.length || !key) return 0;
    const qs = new URLSearchParams({ Recursive: 'true', IncludeItemTypes: 'Movie,Episode', Fields: 'Path,MediaStreams,ProductionYear,RunTimeTicks', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: String(limit), IsMissing: 'false' });
    const r = await this.fetchImpl(`${this.cfg.jellyfinUrl}/Items?${qs}`, { headers: { Authorization: `MediaBrowser Token="${key}"` }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!r?.ok) return 0;
    const items = ((await r.json()) as { Items?: BaseItemDto[] }).Items ?? [];
    let n = 0;
    for (const it of items) {
      const t = companionTarget(it);
      if (!t) continue;
      c.want(t, langs);
      n++;
    }
    return n;
  }

  /**
   * "..." menu > a language the file doesn't have: get that audio from another copy and line it up with ours (Edison, 14 Dec: "add the
   * audio to our copy"). Goes ahead of the background sweep; for an episode the next two episodes of its season follow, so the language
   * keeps going when Next plays. Same indexer budget and tries as the sweep.
   */
  async requestAudio(itemId: string, lang: string): Promise<ReturnType<Companions['status']> & { has?: boolean }> {
    const c = this.companions;
    if (!c?.cfg.enabled || !/^(on|1|true)$/i.test(process.env.AUDIO_REQUESTS ?? '')) throw new HttpError(503, 'Adding audio languages is off on this server');
    const key = this.cfg.jellyfinApiKey;
    const get = async (qs: Record<string, string>) => {
      const q = new URLSearchParams({ Recursive: 'true', Fields: 'Path,MediaStreams,ProductionYear,RunTimeTicks', IsMissing: 'false', ...qs });
      const r = await this.fetchImpl(`${this.cfg.jellyfinUrl}/Items?${q}`, { headers: { Authorization: `MediaBrowser Token="${key}"` }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new HttpError(502, `jellyfin ${r.status}`);
      return ((await r.json()) as { Items?: BaseItemDto[] }).Items ?? [];
    };
    const it = (await get({ Ids: itemId }))[0];
    const t = it && companionTarget(it);
    if (!t) throw new HttpError(404, 'Not on this server yet');
    if (t.has.some((h) => lang3(h) === lang3(lang))) return { status: 'ready', has: true };
    c.want(t, [lang], true);
    if (it.Type === BaseItemKind.Episode && it.ParentId && typeof it.IndexNumber === 'number') {
      const next = (await get({ ParentId: it.ParentId, IncludeItemTypes: 'Episode', SortBy: 'IndexNumber', Recursive: 'false' }).catch(() => []))
        .filter((e) => (e.IndexNumber ?? 0) > it.IndexNumber!)
        .slice(0, 2);
      for (const e of next) {
        const te = companionTarget(e);
        if (te) c.want(te, [lang]);
      }
    }
    return c.status(itemId, lang);
  }

  /**
   * "Get another copy" (copy-swap.ts): the paths of the copies here with no sound and no subtitles in these languages: this film or episode
   * first, then the other episodes of its show in order.
   */
  async copiesLacking(itemId: string, yours: string[]): Promise<string[]> {
    const it = await this.langItem(itemId);
    if (!it) return [];
    let all = [it];
    if (it.Type === BaseItemKind.Episode && it.SeriesId) {
      const q = new URLSearchParams({ ParentId: it.SeriesId, IncludeItemTypes: 'Episode', Recursive: 'true', Fields: 'Path,MediaStreams', IsMissing: 'false', SortBy: 'ParentIndexNumber,IndexNumber' });
      const r = await this.fetchImpl(`${this.cfg.jellyfinUrl}/Items?${q}`, { headers: { Authorization: `MediaBrowser Token="${this.cfg.jellyfinApiKey}"` }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      const eps = r?.ok ? (((await r.json()) as { Items?: BaseItemDto[] }).Items ?? []) : [];
      all = [it, ...eps.filter((e) => e.Id !== it.Id)];
    }
    const langs = (x: BaseItemDto, type: 'Audio' | 'Subtitle') => (x.MediaStreams ?? []).filter((s) => s.Type === type).map((s) => streamLang(s, type === 'Audio' ? 'audio' : 'sub'));
    return all.filter((x) => x.Path && lacksLanguage(langs(x, 'Audio'), langs(x, 'Subtitle'), yours)).map((x) => x.Path!);
  }

  /** one Jellyfin item with what the language requests need (the subtitle downloader's ids, the companion's file) */
  private async langItem(itemId: string): Promise<BaseItemDto | undefined> {
    const q = new URLSearchParams({ Ids: itemId, Recursive: 'true', Fields: 'Path,MediaStreams,ProductionYear,RunTimeTicks,ProviderIds', IsMissing: 'false' });
    const r = await this.fetchImpl(`${this.cfg.jellyfinUrl}/Items?${q}`, { headers: { Authorization: `MediaBrowser Token="${this.cfg.jellyfinApiKey}"` }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new HttpError(502, `jellyfin ${r.status}`);
    return ((await r.json()) as { Items?: BaseItemDto[] }).Items?.[0];
  }

  private async subTarget(it: BaseItemDto): Promise<SubTarget | undefined> {
    if (it.Type === BaseItemKind.Movie) return { itemId: it.Id!, kind: 'movie', ...(it.ProviderIds?.Tmdb ? { tmdbId: it.ProviderIds.Tmdb } : {}) };
    if (it.Type !== BaseItemKind.Episode || !it.SeriesId) return undefined;
    const show = await this.langItem(it.SeriesId).catch(() => undefined);
    return { itemId: it.Id!, kind: 'tv', ...(show?.ProviderIds?.Tvdb ? { tvdbId: show.ProviderIds.Tvdb } : {}), ...(typeof it.ParentIndexNumber === 'number' ? { season: it.ParentIndexNumber } : {}), ...(typeof it.IndexNumber === 'number' ? { episode: it.IndexNumber } : {}) };
  }

  /** the title menu's subtitle pick in a language the file lacks: a real track from the subtitle sites (Bazarr); a translated one plays meanwhile */
  async requestSubtitle(itemId: string, lang: string): Promise<SubReqState & { has?: boolean }> {
    const sr = this.subRequests;
    if (!sr?.enabled) return { status: 'failed', why: 'no subtitle downloader' };
    const cur = sr.status(itemId, lang);
    if (cur.status === 'working' || cur.status === 'ready') return cur;
    const it = await this.langItem(itemId);
    if (!it) throw new HttpError(404, 'Not on this server yet');
    if ((it.MediaStreams ?? []).some((x) => x.Type === 'Subtitle' && !x.IsForced && lang3(x.Language ?? '') === lang3(lang))) return { status: 'ready', has: true };
    const t = await this.subTarget(it);
    if (!t) throw new HttpError(404, 'Not a film or an episode');
    return sr.request(t, lang);
  }

  /** the subtitle file beside the video in this language, as the library lists it (found by an earlier search) */
  async subtitleFileOf(itemId: string, lang: string): Promise<string | undefined> {
    const it = await this.langItem(itemId);
    return (it?.MediaStreams ?? []).find((x) => x.Type === 'Subtitle' && x.IsExternal && !x.IsForced && x.Path && lang3(x.Language ?? '') === lang3(lang))?.Path ?? undefined;
  }

  /** the newest files here without subtitles in a language somebody here watches in: looked for ahead of the first Play */
  async subtitleSweep(limit: number): Promise<number> {
    const langs = [...new Set(this.viewerLangs().map((l) => lang2(l.toLowerCase()).split('-')[0]!))].filter((l) => /^[a-z]{2}$/.test(l) && l !== 'en');
    if (!this.subRequests?.enabled || !langs.length) return 0;
    const qs = new URLSearchParams({ Recursive: 'true', IncludeItemTypes: 'Movie,Episode', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: String(limit), IsMissing: 'false' });
    const r = await this.fetchImpl(`${this.cfg.jellyfinUrl}/Items?${qs}`, { headers: { Authorization: `MediaBrowser Token="${this.cfg.jellyfinApiKey}"` }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    const items = r?.ok ? (((await r.json()) as { Items?: BaseItemDto[] }).Items ?? []) : [];
    let n = 0;
    for (const it of items) for (const l of langs) if (it.Id && (await this.requestSubtitle(it.Id, l).catch(() => null))?.status === 'working') n++;
    return n;
  }

  subtitleRequestState(itemId: string, lang: string): SubReqState {
    return this.subRequests?.status(itemId, lang) ?? { status: 'none' };
  }

  /**
   * "Found for this title" (title menu > More languages): audio languages copies of the title are named with (an indexer search) and, for a
   * file on the server, subtitle languages the subtitle sites hold (Bazarr). Each is cached a day; each answers [] when it can't tell.
   */
  async languagesFound(o: { query: string; kind: 'movie' | 'tv'; year?: number; itemId?: string; part?: 'audio' | 'subtitles' }): Promise<{ audio: string[]; subtitles: string[] }> {
    // one part at a time when asked: the audio search answers in seconds, the subtitle sites take ~40 s (live 14 Dec)
    const audioP = o.part === 'subtitles' ? Promise.resolve([]) : (this.companions?.languagesFound(o.query, o.kind, o.year) ?? Promise.resolve([]));
    const subsP = (async () => {
      if (o.part === 'audio' || !o.itemId || !this.subRequests?.enabled) return [] as string[];
      const it = await this.langItem(o.itemId).catch(() => undefined);
      const t = it && (await this.subTarget(it));
      return t ? this.subRequests.languagesFound(t) : [];
    })();
    const [audio, subtitles] = await Promise.all([audioP, subsP]);
    return { audio, subtitles };
  }

  /**
   * One Radarr / Sonarr webhook, already parsed and authenticated (routes8.ts). Only ids are used; whatever the arr knows about the item is
   * re-read from its API (truth.index) — never taken from the payload. Idempotent: the same event inside 2 s is a no-op.
   */
  async handleArrHook(ev: HookEvent): Promise<{ handled: boolean; duplicate?: boolean }> {
    this.hookCounters.received++;
    const sig = `${ev.type}|${ev.app}|${ev.tmdbId ?? ev.tvdbId ?? ''}|${ev.downloadId ?? ''}|${ev.episodes.map((e) => e.id ?? `${e.season}x${e.episode}`).join(',')}`;
    const t = Date.now();
    if (t - (this.recentHooks.get(sig) ?? 0) < 2_000) { this.hookCounters.duplicates++; return { handled: false, duplicate: true }; }
    this.recentHooks.set(sig, t);
    if (this.recentHooks.size > 500) for (const k of [...this.recentHooks.keys()].slice(0, 250)) this.recentHooks.delete(k);
    const kind: 'movie' | 'tv' | undefined = ev.app === 'radarr' ? 'movie' : ev.app === 'sonarr' ? 'tv' : undefined;
    const imported = ev.type === 'Download' || ev.type === 'Upgrade';
    if (!imported && !this.arrEventsCfg.extra) { this.hookCounters.ignored++; return { handled: false }; }
    let tmdb = ev.tmdbId;
    if (!tmdb && kind === 'tv' && ev.tvdbId) tmdb = await this.tmdbFromTvdb(ev.tvdbId);
    const key = kind && tmdb ? `${kind}:${tmdb}` : undefined;
    const audit = (action: string, detail?: Record<string, unknown>) => this.state.audit.add({ actor: 'arr-events', actorName: 'Arr events', action, target: key ?? ev.type, ok: true, detail: { app: ev.app, ...detail } });
    switch (ev.type) {
      case 'Download':
      case 'Upgrade':
        if (key) { this.stages.advance(key, 'importing'); this.watcher?.release(key); }
        if (kind) await this.onArrImported(kind, tmdb, ev.episodes);
        // extra audio languages: the new file is near the top of the library's newest
        setTimeout(() => void this.companionSweep(10).catch(() => 0), 60_000).unref?.();
        // subtitles in the languages people here watch in (Bazarr itself only looks for English)
        setTimeout(() => void this.subtitleSweep(5).catch(() => 0), 60_000).unref?.();
        break;
      case 'Grab':
        if (key) { this.stages.advance(key, 'grabbed'); this.watcher?.activate(key); this.waiters.notify(key); }
        break;
      case 'SeriesAdd':
      case 'MovieAdded':
        if (key) this.stages.advance(key, 'searching');
        void this.truth.index(true).catch(() => null);
        this.waiters.notify(key);
        break;
      case 'EpisodeFileDelete':
      case 'MovieFileDelete':
        if (key) this.stages.reset(key);
        void this.truth.index(true).catch(() => null);
        this.waiters.notify(key);
        break;
      case 'ManualInteractionRequired':
      case 'DownloadFailure':
        this.hookCounters.attention++;
        if (key) this.stages.flag(key, ev.type);
        void this.truth.index(true).catch(() => null);
        audit('arr.attention', { event: ev.type });
        this.waiters.notify(key);
        break;
      case 'Health':
      case 'HealthRestored':
        this.hookCounters.health++;
        audit('arr.health', { level: ev.health?.level, type: ev.health?.type, event: ev.type });
        break;
      default:
        this.hookCounters.ignored++;
        return { handled: false };
    }
    this.hookCounters.handled++;
    return { handled: true };
  }

  /** an episode's air date from Seerr's season page: the date, null = listed without one (not announced), undefined = unknown (fail open) */
  private async episodeDoubtful(s: Session, tmdb: number, season: number, episode: number): Promise<boolean> {
    if (season < 1) return false;
    const sd = await this.cs?.season(tmdb, season, s.seerrUserId).catch(() => undefined);
    return episodeDateDoubtful((sd?.episodes ?? []).map((x) => ({ number: x.episodeNumber, airDate: x.airDate })), episode, Date.now());
  }
  private async episodeAirDate(s: Session, tmdb: number, season: number, episode: number): Promise<string | null | undefined> {
    const sd = await this.cs?.season(tmdb, season, s.seerrUserId).catch(() => undefined);
    const e = sd?.episodes?.find((x) => x.episodeNumber === episode);
    if (!e) return undefined;
    return e.airDate ? String(e.airDate) : null;
  }

  /**
   * Resolve-ahead for what a person is about to play (title opened / Play focused / next episode / continue watching / My list): search and
   * verify a release on the provider, remember it in memory, grab NOTHING and write nothing to Seerr / Sonarr / Radarr. Play then grabs the
   * verified release at once. A title already on the NAS, an unreleased one, or one a kids profile may not request is skipped.
   */
  async resolveAhead(s: Session, titleId: string, reason: ResolveReason, episodeId?: string, consumer?: 'user'): Promise<ResolveOutcome> {
    const skip = (why: string): ResolveOutcome => ({ action: 'skipped', why });
    if (!this.resolver?.enabled) return skip('resolve-ahead is off');
    if (!RESOLVE_REASONS.includes(reason)) throw new HttpError(400, 'Unknown resolve reason');
    const pid = parseTitleId(titleId);
    if (!pid || pid.src !== 'tmdb') return skip('not a TMDB title');
    if (s.profile.isKids && (await this.assertKidsRequestable(s, pid.kind, pid.tmdbId).then(() => false, () => true))) return skip('not for this profile');
    const idx = await this.tmdbIndex();
    if (pid.kind === 'movie') {
      if (idx.has(TmdbIndex.key('movie', pid.tmdbId))) return skip('already in the library');
      const d = (await this.seerrDetails('movie', pid.tmdbId, s.seerrUserId).catch(() => undefined)) as SeerrMovieDetails | undefined;
      if (!d) return skip('no details');
      if (d.releaseDate && Date.parse(d.releaseDate) > Date.now()) {
        // looked for anyway only when a source shows it is out (or a person said so); Radarr's own "available" can mean "announced"
        const g = await this.filmGate(pid.tmdbId, s.seerrUserId, d);
        if (g.unreleased || g.rule === 'as-listed') return skip('not released yet');
      }
      // played here before and its NZB is still stored: Play hands that exact release back without any search (no indexer query spent now)
      if (await this.prefilter.knownLocal('radarr', `tmdb:${pid.tmdbId}`)) return skip('the release that played before is stored here');
      return this.resolver.resolve({ key: `movie:${pid.tmdbId}`, profile: s.userId, reason, label: `${d.title} (${String(d.releaseDate ?? '').slice(0, 4)})`, query: movieQuery(pid.tmdbId, d), bothAudio: isJapaneseAnime(d), lang: { original: (d as { originalLanguage?: string }).originalLanguage, yours: this.viewerLangs(s.userId) }, ...(consumer ? { consumer } : {}) });
    }
    const ep = parseTmdbEpisode(episodeId);
    if (!ep || ep.tmdb !== pid.tmdbId) return skip('a show is resolved one episode at a time');
    const seriesId = idx.get(`tv:${ep.tmdb}`);
    const at = await this.libraryPair(s, ep.tmdb, ep);
    if (seriesId && (await this.jf.episodeBySE(s.token, s.userId, seriesId, at.season, at.episode).catch(() => undefined))?.Id) return skip('already in the library');
    if (await this.prefilter.knownLocal('sonarr', `tmdb:${ep.tmdb}`, at.season, at.episode)) return skip('the release that played before is stored here');
    // an episode that has not aired has no copy anywhere: 11 Dec 2026 the next-episode resolve asked for Percy Jackson S03E07 every 10 min
    // from 00:09 to 08:07 UTC (it aired 17:00), each time spending indexer queries the resolve share then lacked for real plays
    const air = await this.episodeAirDate(s, ep.tmdb, ep.season, ep.episode);
    if (air === null) return skip('no air date yet');
    if (air !== undefined && Date.parse(air) > Date.now() && !(await this.episodeDoubtful(s, ep.tmdb, ep.season, ep.episode))) return skip('not aired yet');
    const tvdb = await this.tvdbFor(s, ep.tmdb);
    if (!tvdb) return skip('no TheTVDB id');
    // the show's names: an ID search must come back as this show's episode, not another show's SxxEyy
    const td = (await this.seerrDetails('tv', ep.tmdb, s.seerrUserId).catch(() => undefined)) as { name?: string; originalName?: string; genres?: { name: string }[]; originalLanguage?: string } | undefined;
    const japanese = !!td && isJapaneseAnime(td);
    const names = [td?.name, td?.originalName].filter((x): x is string => !!x);
    return this.resolver.resolve({ key: `tv:${ep.tmdb}:${ep.season}:${ep.episode}`, profile: s.userId, reason, label: `${titleId} S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')}`, query: { kind: 'tv', tvdbId: tvdb, season: at.season, episode: at.episode, ...(names.length ? { names } : {}) }, anime: japanese, bothAudio: japanese, lang: { original: td?.originalLanguage, yours: this.viewerLangs(s.userId) } });
  }

  /** may our own jobs restart Jellyfin / the mount right now? (never while someone watches or a playback report came in the last 15 min) */
  restartAllowed(): { allowed: boolean; reason?: string } {
    let streams = 0;
    const t = Date.now();
    for (const m of this.activeStreams.values()) for (const at of m.values()) if (t - at < 90_000) streams++;
    return restartGuard({ streams, lastReportAt: this.lastPlaybackReport });
  }

  private movieProbeAt = new Map<number, number>();
  /** items the arr holds a file for that Jellyfin does not list (key -> since): the status says "reconnecting", not Preparing */
  private libraryGap = new Map<string, { since: number; tries: number }>();
  /** library scans tried for one item the arr holds and Jellyfin cannot list; after this many the mount is the suspect, not a slow scan (LIBRARY_GAP_TRIES, 6) */
  private readonly libraryGapTries = Number(process.env.LIBRARY_GAP_TRIES ?? 6);
  private readonly libraryGapMountMs = Number(process.env.LIBRARY_GAP_MOUNT_SEC ?? 90) * 1000;
  /** episodes Sonarr already held a file for when they were asked for (`tmdb:s:e` -> when) */
  private alreadyHad = new Map<string, number>();
  /** ms between targeted Jellyfin lookups / library scans for one film that is imported but not listed yet (MOVIE_READY_GAP_MS, default 3000) */
  private readonly movieReadyGapMs = Number(process.env.MOVIE_READY_GAP_MS ?? 3000);
  /**
   * The film-Ready fast path. A film Radarr already holds (hasFile) that Jellyfin has not listed: scan the movie library now (not only
   * when Seerr says 4/5 or a download was seen) and look for exactly this film by name + year, at most once per MOVIE_READY_GAP_MS per
   * film. One Jellyfin search per 3 s per waiting film is the whole cost: no index rebuild, no request storm. Nothing happens for a
   * title nobody asked for in the last 30 minutes or that Radarr has no file for.
   */
  async fastMovieLookup(s: Session, tmdbId: number, d: SeerrMovieDetails | SeerrTvDetails): Promise<string | undefined> {
    const key = `movie:${tmdbId}`;
    const asked = Date.now() - (this.recentAsks.get(key) ?? 0) < 30 * 60_000;
    const t = Date.now();
    if (within(this.movieProbeAt.get(tmdbId), this.movieReadyGapMs, t)) return undefined;
    // the arr's truth, fresh while a request is active (the 30 s index would add up to half a minute)
    const truth = await (asked ? this.truth.index(true) : this.truth.index()).catch(() => null);
    const hasFile = truth?.movieFiles?.get(tmdbId);
    if (!asked && this.truth.verdict(truth, 'movie', tmdbId) !== 'active') return undefined;
    if (hasFile !== true) return undefined;
    this.movieProbeAt.set(tmdbId, t);
    if (this.movieProbeAt.size > 200) this.movieProbeAt.delete(this.movieProbeAt.keys().next().value as string & number);
    // the arr HAS the file and Jellyfin does not list it (a restart / remount made it drop the item, or the import is fresh): scan at once
    // (1.5 s gap, not the usual 6 s) — the first look is immediate, the status says "reconnecting" instead of Preparing
    const gap = this.libraryGap.get(key);
    if (!gap || gap.tries < this.libraryGapTries) {
      void this.triggerScan('movie', Math.min(this.movieReadyGapMs * 2, 1_500), false).catch(() => undefined);
      if (gap) gap.tries++;
    } else this.fullScanFallback();
    const name = 'title' in d ? d.title : d.name;
    const y = Number(('releaseDate' in d ? d.releaseDate : (d as SeerrTvDetails).firstAirDate)?.slice(0, 4)) || undefined;
    const it = await this.jf.findByNameYear(s.token, s.userId, name, y, 'movie', tmdbId).catch(() => undefined);
    if (!it?.Id) { if (!this.libraryGap.has(key)) this.libraryGap.set(key, { since: t, tries: 1 }); return undefined; }
    this.libraryGap.delete(key);
    this.noteListed(key, it.Id);
    // the next full index read picks it up properly (ghost / disk checks); this lookup is only the shortcut
    void this.tmdbIndex(true).catch(() => undefined);
    this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'movie.ready-fast', target: key, ok: true });
    return it.Id;
  }

  private lastFullScan = 0;
  /**
   * Targeted library scans did not list a title the arr already imported: scan the whole server once (at most every 5 minutes). Jellyfin
   * never makes an item for a library folder that was empty at its last full scan, so a fresh install's first film or show in a library
   * stays invisible to per-library scans and Radarr/Sonarr's own refresh (scanAllLibraries). An established library never gets here.
   */
  private fullScanFallback(): void {
    const t = Date.now();
    if (t - this.lastFullScan < 5 * 60_000) return;
    this.lastFullScan = t;
    void this.jf.scanAllLibraries?.().catch(() => undefined);
  }

  private seriesProbeAt = new Map<number, number>();
  /** shows the arr imported that the Jellyfin lookup could not find yet (tmdbId -> first miss) */
  private seriesMissSince = new Map<number, number>();
  /**
   * A brand-new show: Sonarr imported its first episode and Jellyfin creates the series a few seconds after the scan, but the TMDB index
   * (rebuilt at most once a minute for page reads) still lacks it, so the episode status and the targeted import look could not see the
   * episode for up to a minute (measured 9 Dec: Severance 51 s, Shogun 34 s from import to Ready; known shows 3 s). Look the series up by
   * name directly instead (one Jellyfin search per MOVIE_READY_GAP_MS per show, the same throttle as films) and put it in the index.
   */
  async fastSeriesLookup(s: Session, tmdbId: number): Promise<string | undefined> {
    const t = Date.now();
    if (within(this.seriesProbeAt.get(tmdbId), Math.min(this.movieReadyGapMs, 1_500), t)) return undefined;
    this.seriesProbeAt.set(tmdbId, t);
    if (this.seriesProbeAt.size > 200) this.seriesProbeAt.delete(this.seriesProbeAt.keys().next().value as number);
    const d = (await this.seerrDetails('tv', tmdbId, s.seerrUserId).catch(() => undefined)) as SeerrTvDetails | undefined;
    if (!d) return undefined;
    const y = Number(d.firstAirDate?.slice(0, 4)) || undefined;
    const names = [...new Set([d.name, (d as { originalName?: string }).originalName].filter((n): n is string => !!n))];
    for (const name of names) {
      const it = await this.jf.findByNameYear(s.token, s.userId, name, y, 'tv', tmdbId).catch(() => undefined);
      if (!it?.Id) continue;
      const key = `tv:${tmdbId}`;
      this.noteListed(key, it.Id);
      void this.tmdbIndex(true).catch(() => undefined);
      this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'series.ready-fast', target: key, ok: true });
      this.seriesMissSince.delete(tmdbId);
      return it.Id;
    }
    // still not listed 45 s after the first look: the show's library may never have been scanned with something in it
    const since = this.seriesMissSince.get(tmdbId);
    if (since === undefined) {
      this.seriesMissSince.set(tmdbId, t);
      if (this.seriesMissSince.size > 200) this.seriesMissSince.delete(this.seriesMissSince.keys().next().value as number);
    } else if (t - since > 45_000 && t - since < 10 * 60_000) this.fullScanFallback();
    return undefined;
  }

  /**
   * "Cancel" on the Preparing screen. It works for ANY preparation: a film, one episode (an on-demand Get, the next episode that autoplay
   * fetched), a whole show or a season (what Play / Get on a show asked Seerr for, several queued episodes, season packs). Everything the
   * request created is stopped: its running searches, its queue rows (removed from the downloader, not blocklisted), the monitoring
   * (so nothing fetches it again), the files the arr already imported for it, and this profile's open Seerr request. What the library
   * already held (a Jellyfin item) is never touched: "kept". The watched / resume state is never touched (it is the ledger's).
   */
  async cancelPrepare(s: Session, titleId: string, episodeId: string | undefined, opts: { season?: number } = {}): Promise<PrepareCancelResult> {
    const cid = parseCutId(titleId);
    const pid = parseTitleId(baseTitleId(titleId));
    if (!pid || pid.src !== 'tmdb') throw new HttpError(400, 'Only requested titles can be cancelled');
    const none: PrepareCancelResult = { ok: true, queueRemoved: 0, fileDeleted: false, unmonitored: false };
    this.requestOnce.forget(`req|${s.userId}|${titleId}||${episodeId ?? ''}`);
    if (cid) return this.cuts?.cancel(cid.tmdbId, cid.cut) ? { ...none, queueRemoved: 1 } : { ...none, kept: this.cuts?.copy(cid.tmdbId, cid.cut)?.status === 'ready' };
    const jfId = (await this.tmdbIndex(true)).get(`${pid.kind}:${pid.tmdbId}`);
    // a cancel deletes what it takes for this request's own files: never on a guess about what the library already had
    const had = pid.kind === 'tv' && jfId ? await this.libraryEpisodes(s, jfId) : [];
    if (!this.lastIdx || !had) throw new HttpError(503, 'Your library isn’t answering right now, so nothing was cancelled. Try again in a moment.');
    if (pid.kind === 'tv' && !episodeId) return this.cancelShow(s, pid.tmdbId, had, opts.season);
    if (episodeId) {
      // an episode the library lists is the library's, not a request's
      if (episodeId.startsWith('jfep-')) return { ...none, kept: true };
      const ep = parseTmdbEpisode(episodeId);
      if (!ep) throw new HttpError(400, 'Bad episode id');
      if (jfId && (await this.libraryEpisode(s, pid.tmdbId, jfId, ep).catch(() => undefined))?.Id) return { ...none, kept: true };
      const tvdb = await this.tvdbFor(s, pid.tmdbId);
      if (!tvdb || !this.episodes.enabled) return none;
      const place = await this.placeFor(s, pid.tmdbId, ep.season, ep.episode);
      const own = this.sonarrPair(pid.tmdbId, ep);
      const run = () => this.episodes.cancelEpisode(tvdb, own.season, own.episode, { place, deleteFile: true }).then((x) => this.purgeClient(x));
      const r = await run();
      this.sweepCancel(`ep:${pid.tmdbId}:${ep.season}:${ep.episode}`, run);
      this.cache.invalidate(`sonarr:eps:${tvdb}`);
      return { ok: true, queueRemoved: r.queueRemoved, fileDeleted: r.fileDeleted, unmonitored: r.unmonitored, searchesStopped: r.commandsCancelled, ...(r.clientRemoved ? { clientRemoved: r.clientRemoved } : {}) };
    }
    if (jfId) return { ...none, kept: true };
    const run = () => this.researcher.cancelMovie(pid.tmdbId, true).then((x) => this.purgeClient(x));
    const r = await run();
    this.sweepCancel(`movie:${pid.tmdbId}`, run);
    this.recentAsks.delete(`movie:${pid.tmdbId}`);
    this.searchedAsks.delete(`movie:${pid.tmdbId}`);
    const requestsWithdrawn = await this.withdrawRequests(s, 'movie', pid.tmdbId);
    this.cache.invalidate('seerr:movie:');
    return { ok: true, queueRemoved: r.queueRemoved, fileDeleted: r.fileDeleted, unmonitored: r.unmonitored, searchesStopped: r.commandsCancelled, requestsWithdrawn, ...(r.clientRemoved ? { clientRemoved: r.clientRemoved } : {}) };
  }

  /**
   * Cancel, belt and braces: the arr asked its download client to drop the queue rows (removeFromClient), but a grab the arr had not queued
   * yet, or a client that ignored the delete, would leave the import running in AltMount. The ids the arr gave us (queue rows and the
   * just-grabbed history of THIS item only) are deleted from AltMount's own queue. Best effort; no AltMount configured = nothing.
   */
  private async purgeClient<T extends { downloadIds?: string[] }>(r: T): Promise<T & { clientRemoved: number }> {
    const clientRemoved = this.altQueue && r.downloadIds?.length ? await this.altQueue.remove(r.downloadIds).catch(() => 0) : 0;
    return { ...r, clientRemoved };
  }

  /** the episodes the library has of a show, or null when it can't say (asked twice) */
  private async libraryEpisodes(s: Session, jfId: string): Promise<BaseItemDto[] | null> {
    const ask = () => this.jf.episodes(s.token, s.userId, jfId);
    return ask().catch(ask).catch(() => null);
  }

  /**
   * Cancel for a show (no single episode): every episode of the request that the library does not have, or only one `season`. The library's
   * own episodes (what the person had before) are listed from Jellyfin and left exactly as they are; sweeps repeat the cancel for ~48 s
   * because Sonarr re-searches by itself.
   */
  private async cancelShow(s: Session, tmdbId: number, had: BaseItemDto[], season?: number): Promise<PrepareCancelResult> {
    const have = new Set<string>();
    for (const e of had) if (e.IndexNumber !== undefined && e.IndexNumber !== null) have.add(`${e.ParentIndexNumber ?? 1}:${e.IndexNumber}`);
    const keep = (sn: number, ep: number): boolean => have.has(`${sn}:${ep}`);
    const tvdb = await this.tvdbFor(s, tmdbId);
    const r = tvdb && this.episodes.enabled ? await this.episodes.cancelSeries(tvdb, { season, keep, deleteFiles: true }).then((x) => this.purgeClient(x)) : undefined;
    if (r && tvdb) {
      const run = () => this.episodes.cancelSeries(tvdb, { season, keep, deleteFiles: true }).then((x) => this.purgeClient(x));
      this.sweepCancel(`series:${tmdbId}`, run);
      this.cache.invalidate(`sonarr:eps:${tvdb}`);
    }
    this.recentAsks.delete(`tv:${tmdbId}`);
    this.searchedAsks.delete(`tv:${tmdbId}`);
    // nothing of the show is in the library: the open Seerr request goes too (else Seerr keeps handing it to Sonarr)
    let requestsWithdrawn = have.size === 0 && season === undefined ? await this.withdrawRequests(s, 'tv', tmdbId) : 0;
    // SEERR_WITHDRAW_ON_CANCEL=on (default OFF, docs/notes/backlog-zk-2026-11-06.md): cancelling ONE season also withdraws this profile's open Seerr request
    // when that request is for exactly that season and the library holds none of it. A request that also covers other seasons is left alone.
    if (season !== undefined && flagOn('SEERR_WITHDRAW_ON_CANCEL') && ![...have].some((k) => k.startsWith(`${season}:`))) {
      requestsWithdrawn = await this.withdrawRequests(s, 'tv', tmdbId, (r) => !!r.seasons?.length && r.seasons.every((x) => x.seasonNumber === season));
    }
    this.cache.invalidate('seerr:tv:');
    const stopped = (r?.episodes ?? 0) + (r?.queueRemoved ?? 0) + (r?.commandsCancelled ?? 0);
    return {
      ok: true,
      kept: have.size > 0 && stopped === 0,
      queueRemoved: r?.queueRemoved ?? 0,
      fileDeleted: (r?.filesDeleted ?? 0) > 0,
      unmonitored: !!r?.unmonitored,
      episodes: r?.episodes ?? 0,
      filesDeleted: r?.filesDeleted ?? 0,
      keptInLibrary: have.size,
      searchesStopped: r?.commandsCancelled ?? 0,
      requestsWithdrawn,
      ...(r?.clientRemoved ? { clientRemoved: r.clientRemoved } : {}),
    };
  }

  /** this profile's open (pending / approved) Seerr request(s) for a title that is not in the library: withdrawn, so nothing re-queues it; best effort */
  private async withdrawRequests(s: Session, kind: 'movie' | 'tv', tmdbId: number, only?: (r: { seasons?: { seasonNumber: number }[] }) => boolean): Promise<number> {
    if (!this.seerr || !s.seerrUserId) return 0;
    let n = 0;
    try {
      const d = await this.seerr.call<SeerrMovieDetails | SeerrTvDetails>({ method: 'GET', path: `/${kind}/${tmdbId}`, userId: s.seerrUserId });
      const reqs = ((d.mediaInfo?.requests ?? []) as { id?: number; status: number; is4k?: boolean; requestedBy?: { id?: number }; seasons?: { seasonNumber: number }[] }[]).filter((r) => typeof r.id === 'number' && (r.status === 1 || r.status === 2) && !r.is4k && r.requestedBy?.id === s.seerrUserId && (!only || only(r)));
      for (const r of reqs) await this.seerr.deleteRequest(r.id!).then(() => n++, () => undefined);
      if (n) {
        this.seerrMemo.clear();
        this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'prepare.cancel.seerr', target: `${kind}:${tmdbId}`, ok: true, detail: { requests: reqs.map((r) => r.id) } });
      }
    } catch { /* Seerr unreachable: the arr side is already cancelled */ }
    return n;
  }

  /** key -> generation: a newer request (or cancel) for the same item stops an older cancel sweep */
  private cancelGen = new Map<string, number>();
  /**
   * Sonarr/Radarr re-search a failed grab by themselves (a few seconds later, even for an item just un-monitored), so one
   * cancel is not enough: repeat it every 4 s for about 48 s, until the item is requested again.
   */
  private sweepCancel(key: string, run: () => Promise<unknown>): void {
    // a cancelled item is not failed over to another copy (movie:603 / ep:1396:1:2 / series:1396)
    const [kind, tmdb] = key.split(':');
    if (tmdb) this.follower.stopMatching((k) => k.startsWith(kind === 'movie' ? `tmdb-movie-${tmdb}|` : `tmdb-tv-${tmdb}|`));
    const gen = (this.cancelGen.get(key) ?? 0) + 1;
    this.cancelGen.set(key, gen);
    let n = 0;
    const tick = (): void => {
      if (this.cancelGen.get(key) !== gen) return;
      void run().catch(() => undefined).finally(() => {
        if (this.cancelGen.get(key) !== gen) return;
        if (++n < 12) setTimeout(tick, 4_000).unref();
        else this.cancelGen.delete(key);
      });
    };
    setTimeout(tick, 4_000).unref();
  }
  /** a fresh request for an item ends any cancel sweep still running for it */
  private endCancelSweep(key: string): void {
    if (this.cancelGen.has(key)) this.cancelGen.set(key, (this.cancelGen.get(key) ?? 0) + 1);
  }

  private lastSeriesScan = new Map<string, number>();
  /**
   * A file Sonarr imported that Jellyfin has not seen: refresh just that show's folder (seconds) when the show is already
   * in the library, every 8 s at most; a brand-new show still needs the library scan.
   */
  private async scanImportedEpisode(seriesId: string | undefined): Promise<void> {
    if (!seriesId) { await this.triggerScan('tv'); return; }
    const t = Date.now();
    if (within(this.lastSeriesScan.get(seriesId), 8_000, t)) return;
    this.lastSeriesScan.set(seriesId, t);
    await this.jf.refreshSeries(seriesId).catch(() => this.triggerScan('tv'));
  }

  // ---------- playback ----------
  /**
   * Play. A live channel gets one retry when Jellyfin / the tuner answers 5xx (a tuner busy for a moment is common), and a second failure is
   * recorded in the channel's health (shared/channel-health.ts) so the guide can grey it. Everything else plays as it always did.
   */
  /** a library title's original language (TMDB original_language via the cached Seerr detail), ISO 639-1 */
  private async originalLanguageOf(s: Session, top: BaseItemDto): Promise<string | undefined> {
    const tmdb = Number(top.ProviderIds?.Tmdb ?? 0);
    if (!this.cs || !tmdb) return undefined;
    const d = top.Type === BaseItemKind.Series ? await this.cs.tv(tmdb, s.seerrUserId) : top.Type === BaseItemKind.Movie ? await this.cs.movie(tmdb, s.seerrUserId) : undefined;
    return langCode((d as { originalLanguage?: string } | undefined)?.originalLanguage);
  }

  async play(s: Session, titleId: string, o: PlayOptions): Promise<PlaybackSession> {
    // a starred channel that is not in the lineup right now keeps its tile (live/livetv.ts missingStarred): a press says so
    const gone = this.liveTv.goneName(s.userId, titleId);
    if (gone !== undefined) throw new HttpError(503, offAirMessage(gone), undefined, 'channel_unavailable');
    const pid = parseTitleId(titleId);
    if (!o.extra && !o.preview) await this.wantAfterAll(s, titleId);
    const ch = pid?.src === 'jf' ? await this.jf.itemCached(s.token, s.userId, pid.itemId).then((it) => (it?.Type === BaseItemKind.TvChannel ? it : undefined), () => undefined) : undefined;
    // a channel the picture check hid (no picture: a dead feed, or the source's own "not available" card, 14 Dec 2026 ESPN) still sits in
    // the guide when it is a favourite, greyed: a press looks at it right then (LIVE_LOOK_MS at most) and plays it when it is back,
    // so nobody is told "not on air" from an hours-old check; otherwise the press says it is off air instead of playing that card
    const chName = ch ? this.liveTv.realName?.(ch.Name ?? '', ch.ChannelNumber) ?? ch.Name ?? '' : '';
    if (ch && this.liveHidden?.isHidden(chName)) {
      const back = o.preview ? undefined : await Promise.race([this.liveHidden.look?.(chName), new Promise<undefined>((r) => { setTimeout(() => r(undefined), Number(process.env.LIVE_LOOK_MS ?? 9_000)).unref?.(); })]).catch(() => undefined);
      if (!back) throw new HttpError(503, offAirMessage(chName), undefined, 'channel_unavailable');
    }
    if (!ch || o.preview) return this.playOnce(s, titleId, o);
    const name = chName;
    const status = (e: unknown): number => (e as { status?: number; response?: { status?: number } }).status ?? (e as { response?: { status?: number } }).response?.status ?? 500;
    // a channel that already failed its retry a moment ago is down for a few minutes: say so at once instead of another spinner
    if (this.channelHealth.isDown(name)) throw new HttpError(503, CHANNEL_DOWN_MESSAGE, undefined, 'channel_unavailable');
    try {
      return await this.playOnce(s, titleId, o);
    } catch (e1) {
      if (status(e1) < 500) throw e1;
      await new Promise((r) => setTimeout(r, Number(process.env.LIVE_PLAY_RETRY_MS ?? 300)));
      try {
        return await this.playOnce(s, titleId, o);
      } catch (e2) {
        if (status(e2) >= 500) {
          // retried once, failed again: down for a short while (shared/channel-health.ts), and a clear answer for the player
          this.channelHealth.down(name, 'play-500');
          this.liveDoubt?.(name);
          throw new HttpError(503, CHANNEL_DOWN_MESSAGE, undefined, 'channel_unavailable');
        }
        throw e2;
      }
    }
  }

  /** a show's episodes with this profile's own places (the ledger's, unless Jellyfin's copy is newer) */
  private withLedgerPlaces(s: Session, keys: string[], seasons: Season[], items: BaseItemDto[]): Season[] {
    const rows = new Map(keys.flatMap((k) => this.state.ledger.byTitle(k)).filter((r) => r.profile === s.userId).map((r) => [`${r.season}:${r.episode}`, r]));
    if (!rows.size) return seasons;
    const ud = new Map(items.map((e) => [`jfep-${e.Id}`, e.UserData]));
    return seasons.map((q) => ({ ...q, episodes: q.episodes.map((e) => {
      const u = ledgerUser(rows.get(`${e.season}:${e.number}`), ud.get(e.id));
      return u ? { ...e, user: { ...e.user, ...u } } : e;
    }) }));
  }

  /** the ledger's keys for a series */
  private showKeys(series: BaseItemDto | undefined, tmdb?: number): string[] {
    const t = Number(series?.ProviderIds?.Tmdb) || tmdb;
    const v = Number(series?.ProviderIds?.Tvdb) || undefined;
    return [...(t ? [`ep:tmdb:${t}`] : []), ...(v ? [`ep:tvdb:${v}`] : [])];
  }

  /** Jellyfin's own next episode of one series (part-way ones too), for a show the ledger has never seen */
  private jfNextOf(s: Session, seriesId: string): Promise<BaseItemDto | undefined> {
    return this.jf.userCached(s.userId, `nextup:${seriesId}`, () => this.jf.nextUp(s.token, s.userId, 1, seriesId)).then((r) => r.find((e) => e.SeriesId === seriesId)).catch(() => undefined);
  }

  /**
   * The episode a Play on the show itself starts: the part-way one, else the one after the last finished (the Continue Watching rule).
   * It used to be Jellyfin's single most recent Next Up of ANY show, without part-way episodes: every other show began at S1 E1.
   */
  private async episodeToPlay(s: Session, series: BaseItemDto): Promise<string | undefined> {
    const place = this.progress.placeIn(s.userId, this.showKeys(series));
    if (place) {
      const eps = await this.jf.episodes(s.token, s.userId, series.Id!);
      const [season, episode] = place.kind === 'next' ? [place.season, place.episode] : [place.row.season!, place.row.episode!];
      const at = (e: BaseItemDto) => (e.ParentIndexNumber ?? 1) * 10_000 + (e.IndexNumber ?? 0);
      const want = season * 10_000 + episode;
      const hit = eps.find((e) => at(e) === want) ?? (place.kind === 'next' && season > 0 ? eps.filter((e) => at(e) > want).sort((a, b) => at(a) - at(b))[0] : undefined);
      if (hit?.Id) return hit.Id;
      // caught up: never an old episode instead of the one that is not out yet
      const wait = await withTimeout(this.nextOutOf(s, Number(series.ProviderIds?.Tmdb) || undefined, place).catch(() => undefined), 1500, undefined);
      if (wait) throw new HttpError(409, `S${wait.season} E${wait.number}: ${wait.unreleased.label}`, undefined, 'not_released');
    }
    return (await this.jfNextOf(s, series.Id!))?.Id ?? undefined;
  }

  /**
   * The episode a caught-up profile waits for, when it is not out yet: the title page's rule (TMDB's day, unless Sonarr's own day has come,
   * a copy is here already, or a later episode of the season has aired). Undefined: there is one to play, the show is over, or no day is known.
   */
  private async nextOutOf(s: Session, tmdb: number | undefined, place: ShowPlace | null): Promise<TitleSummary['nextOut']> {
    if (!this.cs || !tmdb || place?.kind !== 'next') return undefined;
    const sizes = (await this.tvDetails(s, tmdb))?.seasons;
    if (!sizes?.length) return undefined;
    const r = await resolveNext(
      this.order.toTmdb(tmdb, { season: place.row.season!, episode: place.row.episode! }),
      sizes.map((q) => ({ seasonNumber: q.seasonNumber, episodeCount: (q as { episodeCount?: number }).episodeCount })),
      async (n) => (await this.seasonOf(s, tmdb, n))?.episodes?.map((e) => ({ episodeNumber: e.episodeNumber, airDate: e.airDate })) ?? null,
      Date.now(),
    );
    if (r?.kind !== 'unaired' || !r.airDate) return undefined;
    if (await this.episodeDoubtful(s, tmdb, r.season, r.episode)) return undefined;
    const at = this.order.toLibrary(tmdb, { season: r.season, episode: r.episode });
    const own = (await this.episodeStates(s, tmdb))?.get(`${at.season}:${at.episode}`)?.ep;
    if (own && (own.hasFile || (own.airDate && !episodeGate(own, Date.now()).unreleased))) return undefined;
    const unreleased = tmdbUnreleased(r.airDate, false, Date.now());
    return unreleased ? { season: r.season, number: r.episode, unreleased } : undefined;
  }

  /**
   * The banner is shared by every profile; what its Play would start is not. A show this profile is caught up on carries the episode it
   * waits for. The ledger answers at once for the rest; a day not known in time is left out (the player then opens the show page itself).
   */
  private async withNextOut<T extends { hero: TitleSummary[] }>(s: Session, v: T): Promise<T> {
    const hero = await Promise.all(v.hero.map(async (t) => {
      const { nextOut: _old, ...rest } = t;
      if (t.kind !== 'show' || !t.tmdbId) return rest;
      const place = this.progress.placeIn(s.userId, this.showKeys(undefined, t.tmdbId));
      const nextOut = place?.kind === 'next' ? await withTimeout(this.nextOutOf(s, t.tmdbId, place).catch(() => undefined), 400, undefined) : undefined;
      return nextOut ? { ...rest, nextOut } : rest;
    }));
    return { ...v, hero };
  }

  private async playOnce(s: Session, titleId: string, o: PlayOptions): Promise<PlaybackSession> {
    const cid = o.extra ? null : parseCutId(titleId);
    const pid = parseTitleId(baseTitleId(titleId));
    if (!pid) throw new HttpError(400, 'Bad title id');
    // another version's rating is not known, so a kids profile never plays one
    if (cid && s.profile.isKids) throw new HttpError(403, 'This title is not available on this profile', undefined, 'kids_blocked');
    let { itemId } = cid ? { itemId: this.cuts?.copy(cid.tmdbId, cid.cut)?.itemId } : await this.itemFor(s, baseTitleId(titleId));
    if (!itemId) throw new HttpError(409, 'Not in your library yet');
    if (cid && (await withTimeout(this.cuts!.gone(this.cuts!.copy(cid.tmdbId, cid.cut)!), 1500, false))) {
      this.cuts!.forget(cid.tmdbId, cid.cut);
      this.jf.invalidateUser(s.userId);
      throw new HttpError(410, 'This version was removed from your library. Press Play to load it again.', undefined, 'file_missing');
    }
    // the title page / dwell hint usually fetched this item seconds ago (30 s per-user cache; reports invalidate it)
    let top = await this.jf.itemCached(s.token, s.userId, itemId);
    // a version's Jellyfin item knows only its file: the film gives it its name and original language
    if (cid) top = { ...top, Name: await this.cutName(s, cid), ProviderIds: { Tmdb: String(cid.tmdbId) } };
    // (kids: before anything else — the trailer of a title a kid may not see is not played either)
    if (s.profile.isKids) await this.assertKidsPlayable(s, top);
    let label = top.Name ?? '';
    let subtitle: string | undefined;
    let next: PlaybackSession['next'];
    let prev: PlaybackSession['prev'];
    let nextCtx: { topId: string; tmdb: number; cur: { season: number; episode: number } | null; jfNext?: { id: string; season: number; episode: number } } | undefined;
    // a video beside the library's copy (libraryExtras): like the trailer it keeps no place and is no screen
    const feature = /^feature-([0-9a-f-]{32,36})$/i.exec(o.extra ?? '')?.[1];
    const isExtra = o.extra === 'trailer' || !!feature;
    if (o.extra === 'trailer') {
      const trailers = await import('@jellyfin/sdk/lib/utils/api/library-api.js').then(({ getLibraryApi }) => getLibraryApi(this.jf.api(s.token)).getLocalTrailers({ itemId: itemId!, userId: s.userId })).then((r) => r.data).catch(() => []);
      if (!trailers[0]?.Id) throw new HttpError(404, 'No local trailer for this title');
      itemId = trailers[0].Id;
      subtitle = 'Trailer';
    } else if (feature) {
      const f = (await this.jf.specialFeatures(s.token, s.userId, itemId)).find((x) => x.Id === feature);
      if (!f?.Id) throw new HttpError(404, 'This video is no longer in your library');
      itemId = f.Id;
      subtitle = f.Name ?? undefined;
    } else if (top.Type === BaseItemKind.Series) {
      const tmdbEp = o.episodeId?.match(/^tmdbep-(\d+)-(\d+)-(\d+)$/);
      const epJf = o.episodeId?.startsWith('jfep-')
        ? o.episodeId.slice(5)
        : tmdbEp
          ? (await this.libraryEpisode(s, Number(top.ProviderIds?.Tmdb) || Number(tmdbEp[1]), top.Id!, { season: Number(tmdbEp[2]), episode: Number(tmdbEp[3]) }))?.Id
          : (await this.episodeToPlay(s, top)) ?? (await this.jf.episodes(s.token, s.userId, top.Id!, { limit: 1 }))[0]?.Id;
      if (!epJf) throw new HttpError(404, 'No episodes in your library');
      itemId = epJf;
      const [ep, after, around] = await Promise.all([
        this.jf.itemCached(s.token, s.userId, epJf),
        this.jf.episodes(s.token, s.userId, top.Id!, { startItemId: epJf, limit: 2 }),
        this.jf.episodes(s.token, s.userId, top.Id!, { adjacentTo: epJf }).catch(() => []),
      ]);
      subtitle = `S${ep.ParentIndexNumber ?? 1} · E${ep.IndexNumber ?? 0}  ${ep.Name ?? ''}`;
      const n = after.find((x) => x.Id !== epJf);
      // reconciled below with TMDB: Jellyfin only lists what is on the NAS, so its "next" can skip a missing episode or not exist at all
      // an episode without season / episode numbers cannot be placed: it used to become "season 1, episode 0", whose TMDB "next" was episode 1 of that season (a replay)
      nextCtx = { topId: top.Id!, tmdb: Number(top.ProviderIds?.Tmdb ?? 0) || (pid?.src === 'tmdb' ? pid.tmdbId : 0), cur: epRef(ep.ParentIndexNumber, ep.IndexNumber), jfNext: n ? { id: n.Id!, ...(epRef(n.ParentIndexNumber, n.IndexNumber) ?? { season: n.ParentIndexNumber ?? 1, episode: n.IndexNumber ?? 0 }) } : undefined };
      const here = around.findIndex((x) => x.Id === epJf);
      const pv = here > 0 ? around[here - 1] : undefined;
      if (pv) prev = { titleId, episodeId: `jfep-${pv.Id}`, label: `S${pv.ParentIndexNumber ?? 1} · E${pv.IndexNumber ?? 0}  ${pv.Name ?? ''}`, still: jfImg(pv.Id, 'Primary', pv.ImageTags?.Primary, 640) ?? { kind: 'proc', seed: pv.Id ?? '', label: pv.Name ?? '', variant: 'still' } };
      if (n) next = { titleId, episodeId: `jfep-${n.Id}`, label: `S${n.ParentIndexNumber ?? 1} · E${n.IndexNumber ?? 0}  ${n.Name ?? ''}`, still: jfImg(n.Id, 'Primary', n.ImageTags?.Primary, 640) ?? { kind: 'proc', seed: n.Id ?? '', label: n.Name ?? '', variant: 'still' } };
    }
    // TMDB decides which episode is next (season rollover, finale, unaired); runs alongside the rest of Play and is only waited for at the end
    const nextP = nextCtx ? this.reconcileNext(s, titleId, nextCtx, next).catch(() => next) : undefined;
    const item = itemId === top.Id ? top : await this.jf.itemCached(s.token, s.userId, itemId);
    const originalP = o.audioLang === ORIGINAL_AUDIO && !o.extra && item.Type !== BaseItemKind.TvChannel ? withTimeout(this.originalLanguageOf(s, top).catch(() => undefined), 1500, undefined) : Promise.resolve(undefined);
    // security review 2026-10: kids playback is checked here too, not only by Jellyfin's parental rating (which lets
    // unrated items through): the title's certification must be known and within the ceiling; a channel must be one
    // of the profile's (kids) channels
    if (s.profile.isKids && item !== top) await this.assertKidsPlayable(s, top, item);
    // the ledger knows where this profile was even if the item is new (evicted, re-requested, re-imported)
    // the ledger (Continue Watching, Picked for you, Because you watched) holds films and shows only: a sports replay or a recording keeps
    // Jellyfin's own resume point on its own page (Edison, 12 Dec 2026)
    const known = cid ? this.cutMeta(cid.tmdbId, cid.cut, item.Name ?? undefined, ticksToSec(item.RunTimeTicks) || undefined) : isExtra || !(await this.jf.inCatalog(item)) ? null : this.progress.metaFor(item, top.Type === BaseItemKind.Series ? top : undefined);
    // a device download writes no progress and is no screen, but the file must stay until it is whole on the device (inUseKeepEntries)
    // a test or a measurement is nobody watching: it must not move the profile's places (they moved Edison's several times, Dec 2026)
    const untracked = !o.download && item.Type !== BaseItemKind.TvChannel && (!!o.probe || (!!o.automated && process.env.TRACK_AUTOMATED !== 'on'));
    const meta = o.download || untracked ? null : known;
    // the ledger check (and its write-back) runs in parallel with PlaybackInfo; Jellyfin only uses the start position
    // for transcodes, so a direct play never waits for it (a transcode whose start moved is re-asked below)
    const ledgerP = meta ? this.progress.beforePlay(s.userId, s.token, meta, item).catch(() => undefined) : Promise.resolve(undefined);
    const jfStart = item.UserData?.PlaybackPositionTicks ? resumeStart(item.UserData.PlaybackPositionTicks / 10_000_000) : 0;
    let startSec = o.download ? 0 : o.startSec ?? jfStart;
    const caps = resolveCaps(o.caps, o.clientClass);
    // a TV app's measured device (once per distinct report): how a new box (Zidoo Z9X 8K) is read without a debugging connection
    if (!o.preview) logDeviceCaps(o.caps);
    // an item that merges several versions: never an 8K version for a device that can't decode 8K when a 4K one exists
    const chosenSourceId = this.sourceFor(item, caps);
    // the audio track: chosen here and sent explicitly (Jellyfin would take the file's default track) — language first,
    // then object audio > lossless > lossy among what this device can play as is (shared/quality/audio.ts)
    const chosenSource = (chosenSourceId ? item.MediaSources?.find((m) => m.Id === chosenSourceId) : item.MediaSources?.[0]) ?? undefined;
    // "Play in original language": the title's TMDB original_language (cached Seerr detail, usually warm from the title page);
    // when TMDB doesn't answer in time, the file's own default track (releases flag the original language as default)
    const original = await originalP;
    const fileDefault = (chosenSource?.MediaStreams ?? item.MediaStreams ?? []).find((x) => x.Type === 'Audio' && x.IsDefault)?.Language ?? undefined;
    const wantLang = o.audioLang === ORIGINAL_AUDIO ? original ?? langCode(fileDefault) : o.audioLang;
    const audioLangs = wantLang && /^[a-z]{2,3}$/i.test(wantLang) ? [wantLang] : o.audioLang === ORIGINAL_AUDIO ? [] : s.audioLanguage ? [s.audioLanguage] : [];
    // extra audio languages from a second copy (server/src/pipeline/companions.ts): listed after the file's own; picking one plays the
    // file's video as HLS with that language as an audio rendition read from the other copy (audiohls), never a direct play
    const comps = item.Type === BaseItemKind.TvChannel || o.extra ? [] : (this.companions?.of(itemId) ?? []).filter((c) => c.path && c.stream && c.k !== undefined && c.c !== undefined);
    const compAsk = o.audioIndex !== undefined && o.audioIndex >= COMPANION_BASE ? comps[o.audioIndex - COMPANION_BASE] : undefined;
    const askIndex = o.audioIndex !== undefined && o.audioIndex >= COMPANION_BASE ? undefined : o.audioIndex;
    let audioChoice = askIndex === undefined && item.Type !== BaseItemKind.TvChannel ? pickAudioTrack(audioTracksFromStreams(chosenSource?.MediaStreams ?? item.MediaStreams ?? []), caps, { languages: audioLangs }) : undefined;
    let audioIndex = askIndex ?? audioChoice?.index;
    // a language the file lacks, chosen for this title ahead (title menu > More, before the copy came in): start adding it from another copy
    // now, so the next play has it (pipeline/companions.ts; the gate AUDIO_REQUESTS=on is the menu's own)
    if (wantLang && o.audioLang !== ORIGINAL_AUDIO && /^[a-z]{2}(-[a-z0-9]{2,4})?$/i.test(wantLang) && item.Type !== BaseItemKind.TvChannel && !o.extra && this.companions?.cfg.enabled && /^(on|1|true)$/i.test(process.env.AUDIO_REQUESTS ?? '')) {
      const auds = (chosenSource?.MediaStreams ?? item.MediaStreams ?? []).filter((x) => x.Type === 'Audio');
      if (!auds.some((x) => lang3(x.Language ?? '') === lang3(wantLang)) && !comps.some((c) => lang3(c.lang) === lang3(wantLang))) {
        const t = companionTarget({ ...item, MediaStreams: chosenSource?.MediaStreams ?? item.MediaStreams, Path: chosenSource?.Path ?? item.Path });
        if (t) this.companions.want(t, [wantLang.toLowerCase()], true);
      }
    }
    // subtitles: none unless the person picked a track (-1), so Jellyfin never burns in a default image track and
    // turns a direct play into a full 4K video transcode; burning in is only ever an explicit choice
    const isLive = item.Type === BaseItemKind.TvChannel;
    s.lastCaps = caps;
    // remote clients (Tailscale / tunnel) get the profile's remote bitrate cap (the home upload is 18 Mbps in total)
    // (Streaming quality = Original lifts it: never lowered unless the person picks it)
    // (the default is lifted for a device whose measured line to this server is faster than a home upload: shared/quality/away.ts)
    const remoteLimit = s.remote ? this.state.meta(s.userId)?.remoteMbps ?? awayLimit(this.cfg.profileDefaults.remoteMbps, o.lineMbps) : undefined;
    const remoteCap = o.original ? undefined : remoteLimit;
    const maxBitrateMbps = remoteCap ? Math.min(o.maxBitrateMbps ?? Infinity, remoteCap) : o.maxBitrateMbps;
    // a trailer / preview isn't a screen: it never counts against (or is refused by) the profile's stream limit
    // (a muted live tile preview is no screen either: with four tiles, or one tile beside a channel that is playing, the stream limit refused it and the tile stayed on its logo)
    const preview = isExtra || !!o.download || (isLive && !!o.preview);
    if (!preview) this.checkStreams(s);
    // PlaybackInfo: the BFF's RAM cache answers repeat direct plays (Jellyfin is the slowest upstream call on this path)
    const pbKey = `${s.userId}:${itemId}:${chosenSourceId ?? ''}:${capsKey(caps)}:${audioIndex ?? ''}:${o.subtitleIndex ?? -1}:${maxBitrateMbps ?? ''}:${o.burnInSubtitles ? 1 : 0}${o.noDirect || (o.download && !o.wholeFile) || compAsk ? ':nd' : ''}`;
    // PBINFO_CACHE=off: every Play asks Jellyfin (TTFF measurements of a first play)
    // a track other than the file's default can't be direct played: ask for the transcode at once instead of asking twice
    // (the TV app's own player reads the file itself and selects the track there, so any track direct plays: a remux would lose TrueHD / DTS-HD)
    const nativePlayer = !!o.nativeTv && !!caps.hdr.baseLayer;
    const needNoDirect = (() => {
      // a download is always cut into segments (the video itself is copied where the device plays it): one multi-GB file can't be held in a
      // phone's memory, nor carried on from where it stopped. The TV app's saver can (wholeFile), and picks the sound track when it plays
      if ((o.noDirect || (o.download && !o.wholeFile) || compAsk) && !isLive) return true;
      if (o.download) return false;
      if (isLive || nativePlayer) return false;
      const auds = (chosenSource?.MediaStreams ?? item.MediaStreams ?? []).filter((x) => x.Type === 'Audio');
      if (audioIndex === undefined) return !!auds.length && playedOf(auds, caps) === undefined;
      return !!auds.length && playedOf(auds, caps) !== audioIndex;
    })();
    const cacheOff = isLive || process.env.PBINFO_CACHE === 'off';
    const hlsHit = cacheOff ? undefined : this.pbHlsCache.get(pbKey);
    const directHit = cacheOff || hlsHit || needNoDirect ? undefined : this.pbCache.get(pbKey);
    const cached = hlsHit ?? directHit;
    // independent upstream calls start together: media segments (skip intro) and, for live TV, the channel's now/next
    const serial = process.env.EVSIU_PLAY_SERIAL === '1';
    const segsP: ReturnType<JellyfinAdapter['segments']> | null = serial ? null : this.jf.segments(s.token, itemId);
    const liveP = isLive ? this.liveTv.liveInfo({ token: s.token, userId: s.userId, isKids: s.profile.isKids }, item.Id!).then((info) => this.withLiveGame(info, s.profile.isKids)).catch(() => undefined) : undefined;
    // live TV: a device without HEVC (or one that just failed to show a picture) never gets an HEVC-only source: the next
    // source is used, or Jellyfin transcodes the channel to H.264 when every source is HEVC
    // the lineup's own name for the channel (Jellyfin drops a leading number: "48 Hours" is listed as "Hours", and "5 Cops" as "Cops",
    // the same as another channel): every lookup below is by name
    const chName = isLive ? this.liveTv.realName?.(item.Name ?? '', item.ChannelNumber) ?? item.Name ?? '' : '';
    let liveUp = isLive ? this.liveDirect?.(chName) : undefined;
    // a re-stream of a paid channel plays only through a VPN, checked right now (Edison, 12 Dec 2026). It never falls back to Jellyfin either:
    // Jellyfin would fetch it from the home address
    if (isLive && this.liveVpn?.only(chName)) {
      if (!(await this.liveVpn.ensure(60_000).catch(() => false))) throw new HttpError(403, 'This channel plays only through a VPN, and none is on right now. Set one up in Settings › Setup to watch it.', undefined, 'vpn_required');
      if (!liveUp) throw new HttpError(503, 'This channel is unavailable right now.', undefined, 'live_unavailable');
    }
    // (HEVC in MPEG-TS HLS gives sound and a black picture even on devices that decode HEVC in MP4, e.g. desktop Safari — so live always prefers H.264 sources)
    // ...except the Fire TV / Android TV app on a 4K screen with HEVC: Media3 plays HEVC in MPEG-TS, so a channel's 4K HEVC source
    // (Bloomberg TV, Love Nature) is played there (Edison, 13 Dec 2026)
    const uhd = liveUp && o.nativeTv && caps.video.hevc && caps.video.maxWidth >= 3840 && !o.preview
      ? await this.liveUhd?.(chName, 900).catch(() => undefined)
      : undefined;
    if (uhd) liveUp = uhd;
    else if (liveUp) {
      const avc = (await this.liveAvc?.(chName, 900).catch(() => undefined)) ?? undefined;
      // no H.264 stream at all: the TV app (Media3 decodes HEVC in MPEG-TS) plays the HEVC one directly; elsewhere Jellyfin transcodes
      liveUp = avc ?? (o.nativeTv && caps.video.hevc && !o.preview ? this.liveHevc?.(chName) : undefined);
    }
    const askInfo = (start: number, noDirectPlay = false) =>
      this.jf.playbackInfo(s.token, s.userId, itemId!, {
        noDirectPlay, live: isLive, startSec: start, audioIndex, subtitleIndex: o.subtitleIndex ?? -1, caps, maxBitrate: maxBitrateMbps && Number.isFinite(maxBitrateMbps) ? Math.round(maxBitrateMbps * 1e6) : undefined,
        // Jellyfin reads the subtitle choice only when the request names the file version (MediaInfoHelper.SetDeviceSpecificData): without
        // it another language was painted into the picture (Persian for English, Spider-Man, 22 Dec)
        mediaSourceId: chosenSourceId ?? (o.burnInSubtitles ? chosenSource?.Id ?? undefined : undefined),
        burnInSubtitles: !!o.burnInSubtitles,
      });
    // EVSIU_PLAY_SERIAL=1: the round-5 order (ledger, then PlaybackInfo, then segments) — only for A/B measurements
    if (process.env.EVSIU_PLAY_SERIAL === '1') await ledgerP;
    // The file's path is known from the library item already: the server-side pre-read starts now, in parallel with PlaybackInfo
    // (under a provisional id, renamed to the real PlaySessionId below), and the tail (Cues) is kicked at the same time.
    const earlySrc = chosenSource;
    const earlyWarm = earlySrc?.Path && earlySrc.Size && !isExtra && !o.download && !isLive ? this.startWarm(`pre-${randomBytes(8).toString('hex')}`, earlySrc, item, startSec, caps, o.rClientMbps, !!directHit, !!o.probe) : undefined;
    const dropEarly = () => {
      if (earlyWarm) void earlyWarm.p.then(() => this.warmer.stop(earlyWarm.id), () => undefined);
    };
    if (earlyWarm && this.heads && !directHit) void this.heads.ensure({ path: earlySrc!.Path!, sizeBytes: earlySrc!.Size!, durationSec: ((earlySrc!.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 1e7), avgMbps: earlySrc!.Bitrate ? earlySrc!.Bitrate / 1e6 : 20, container: earlySrc!.Container ?? undefined, reason: 'focus', itemId, title: item.Name ?? undefined }).catch(() => undefined);
    let info: PlaybackInfoResponse;
    let fromLedger: number | undefined;
    try {
      [info, fromLedger] = await Promise.all([hlsHit ? Promise.resolve(retargetInfo(hlsHit, { playSessionId: randomBytes(16).toString('hex'), startSec })) : directHit ? Promise.resolve({ ...directHit, PlaySessionId: randomBytes(16).toString('hex') }) : liveUp ? Promise.resolve({ PlaySessionId: randomBytes(16).toString('hex'), MediaSources: [{ Id: itemId!, Protocol: 'Http', Container: 'hls', SupportsDirectPlay: false, SupportsDirectStream: false, MediaStreams: [] }] } as unknown as PlaybackInfoResponse) : askInfo(startSec, needNoDirect), ledgerP]);
    } catch (e) {
      dropEarly();
      throw e;
    }
    if (o.startSec === undefined && fromLedger !== undefined && Math.abs(fromLedger - startSec) > 1) {
      startSec = fromLedger;
      // only a transcode bakes the start position into its URL: it is re-aimed here, Jellyfin is not asked again
      const m0 = info.MediaSources?.[0];
      if (m0?.TranscodingUrl) m0.TranscodingUrl = retargetTranscodeUrl(m0.TranscodingUrl, { startSec });
    }
    // A direct play (static file) always plays the file's own default audio track — whatever AudioStreamIndex was asked for.
    // When another track is wanted (English over an Italian-first file, a switch in the player) the file is served through
    // Jellyfin's remux / transcode instead, which honours the index (video is still copied).
    if (!isLive && !liveUp && audioIndex !== undefined && !nativePlayer && !o.download) {
      const m0 = info.MediaSources?.[0];
      if (m0 && (m0.SupportsDirectPlay || (m0.SupportsDirectStream && !m0.TranscodingUrl))) {
        const auds = (m0.MediaStreams ?? item.MediaStreams ?? []).filter((x) => x.Type === 'Audio');
        if (auds.length && playedOf(auds, caps) !== audioIndex) info = await askInfo(startSec, true);
      }
    }
    const src = info.MediaSources?.[0];
    if (!src?.Id || !info.PlaySessionId) dropEarly();
    if (!src?.Id || !info.PlaySessionId) throw new HttpError(502, 'Jellyfin returned no playable media source');
    // Jellyfin refused a direct play the TV app can do (nativeDirectOk: every fact measured on the device): the file is served as it is.
    // Never against a person's lower quality, a remote cap, burned-in subtitles or a session asked for as a remux.
    const refused = src.TranscodingUrl && !src.SupportsDirectPlay ? /[?&]TranscodeReasons=([^&]*)/i.exec(src.TranscodingUrl)?.[1] : undefined;
    let forcedDirect = false;
    if (nativePlayer && src.TranscodingUrl && !src.SupportsDirectPlay && !needNoDirect && !isLive && !liveUp && !o.burnInSubtitles && !(maxBitrateMbps && Number.isFinite(maxBitrateMbps))) {
      const ms = src.MediaStreams ?? chosenSource?.MediaStreams ?? [];
      const v = ms.find((x) => x.Type === 'Video');
      const auds = audioTracksFromStreams(ms);
      const audio = auds.find((x) => x.index === audioIndex) ?? auds.find((x) => x.isDefault) ?? auds[0];
      if (nativeDirectOk(caps, { container: src.Container, video: v ? { codec: v.Codec, width: v.Width, profile: v.Profile, bitDepth: v.BitDepth, range: v.VideoRangeType ? String(v.VideoRangeType) : undefined } : null, audio })) {
        src.SupportsDirectPlay = true;
        src.TranscodingUrl = undefined;
        forcedDirect = true;
      }
    }
    // Dolby Vision 8.1 on an HDR10 TV: copy the HDR10 base layer instead of a full tone-map (see allowBaseLayerCopy)
    if (src.TranscodingUrl) {
      const v = (src.MediaStreams ?? []).find((x) => x.Type === 'Video');
      const fixed = allowBaseLayerCopy(src.TranscodingUrl, v?.VideoRangeType ? String(v.VideoRangeType) : undefined, caps);
      if (fixed !== src.TranscodingUrl) {
        console.warn('[play-range-copy]', JSON.stringify({ item: itemId, range: v?.VideoRangeType ?? null }));
        src.TranscodingUrl = fixed;
      }
    }
    // The library entry outlived its file (deleted by hand, a clean-slate, Radarr/Sonarr removing it): Jellyfin would start a
    // transcode that can never open the input and the player would wait for a segment forever. The library entry is the
    // symlink itself, so when even that is gone the stale item is dropped and the person is told straight away; a symlink
    // whose Usenet target is unreachable is a different failure (the mount / the NZB) and is not touched here.
    if (!isLive && src.Path?.startsWith('/media/') && (await lstat(src.Path).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT'))) {
      dropEarly();
      this.pbHlsCache.invalidate(`${s.userId}:${itemId}:`);
      this.pbCache.invalidate(`${s.userId}:${itemId}:`);
      void this.jf.deleteItem(itemId!).catch(() => undefined);
      this.cache.invalidate('seerr:');
      void this.tmdbIndex(true).catch(() => undefined);
      this.touchHome(s.userId);
      throw new HttpError(410, 'This one was removed from your library. Press Play to load it again.', undefined, 'file_missing');
    }
    // A remux / transcode (HLS) carries only the codecs in its URL: a track picked for bitstreaming from the file (TrueHD, DTS)
    // would be converted there (7.1 folded to 5.1, re-encoded). When a track in the same language is carried as is, it plays
    // instead: Spider-Man's own Dolby Digital 5.1 rather than its TrueHD 7.1 converted on a Fire TV. A person's own pick stays.
    if (!isLive && audioChoice && askIndex === undefined && src.TranscodingUrl && !(src.SupportsDirectPlay || (src.SupportsDirectStream && !src.TranscodingUrl))) {
      const carry = hlsCarryOf(src.TranscodingUrl);
      const again = carry ? pickAudioTrack(audioTracksFromStreams(src.MediaStreams ?? chosenSource?.MediaStreams ?? item.MediaStreams ?? []), caps, { languages: audioLangs, carry }) : undefined;
      if (again && again.mode !== 'convert' && again.index !== audioIndex) {
        audioChoice = again;
        audioIndex = again.index;
      }
    }
    // Jellyfin has been seen putting the file's default track in the transcode URL whatever was asked for: the URL is the
    // contract (its AudioStreamIndex decides which track ffmpeg maps), so the chosen track is set there
    if (!isLive && audioIndex !== undefined && src.TranscodingUrl) src.TranscodingUrl = withParam(src.TranscodingUrl, 'AudioStreamIndex', audioIndex);
    // the same for subtitles painted into the picture
    if (!isLive && o.burnInSubtitles && o.subtitleIndex !== undefined && o.subtitleIndex >= 0 && src.TranscodingUrl?.includes('SubtitleMethod=Encode')) src.TranscodingUrl = withParam(src.TranscodingUrl, 'SubtitleStreamIndex', o.subtitleIndex);
    if (!cached && !isLive && src.SupportsDirectPlay && !src.TranscodingUrl) this.pbCache.set(pbKey, info);
    // a transcode decision is kept for a few minutes too (a repeat Play / resume / episode restart skips Jellyfin's slowest call); a hit is re-aimed at the new session + start
    else if (!cached && !isLive && !liveUp && !preview && !src.SupportsDirectPlay && src.TranscodingUrl && process.env.PBINFO_HLS_CACHE !== 'off') this.pbHlsCache.set(pbKey, structuredClone(info));
    // stream URLs carry an opaque play token (bound to this user, item and play session), never the session id
    const direct = src.SupportsDirectPlay || (src.SupportsDirectStream && !src.TranscodingUrl);
    // the RAM head store: a direct play from its head/tail is spliced by the stream proxy
    const head = direct && src.Path && src.Size && !isLive ? this.heads?.lookup(src.Path, src.Size) : undefined;
    const token = this.playTokens.issue({ sid: s.id, itemId, playSessionId: info.PlaySessionId, est: new ThroughputEstimator(), head: head?.id, liveUrl: liveUp, liveName: liveUp ? chName || undefined : undefined, ...(liveUp && isLive && o.preview ? { livePreview: true } : {}), ...(liveUp && isLive && !o.preview && !remoteLimit ? { liveRewind: true, liveSound: liveDolby(caps), ...(o.nativeTv && caps.video.hevc ? { liveHevcOk: true } : {}) } : {}), ...(liveUp && isLive && !o.preview ? liveCapOf(o.qualityCap) : {}) });
    if (o.download) this.downloadStarted(s, info.PlaySessionId, known);
    if (meta) this.progress.begin(info.PlaySessionId, s.userId, itemId, meta, { startSec, resumed: o.startSec === undefined && startSec > 0 });
    if (untracked) this.noteUntracked(info.PlaySessionId);
    if (!preview) this.streamStarted(s, info.PlaySessionId);
    else this.notePreviewPlay(info.PlaySessionId);
    if (isLive && src.LiveStreamId) this.liveStreams.set(info.PlaySessionId, src.LiveStreamId);
    const streamBase = `${API.stream}/${token}`;
    const stream = (p: string) => `${streamBase}${p.startsWith('/') ? '' : '/'}${p.replace(/([?&])(api_key|ApiKey)=[^&]*&?/gi, '$1').replace(/[?&]$/, '')}`;
    let url: string;
    let protocol: 'hls' | 'direct';
    if (liveUp) {
      this.liveBegin?.(token, chName, liveUp, !!(isLive && o.preview), liveCapOf(o.qualityCap).liveCap?.maxBw);
      url = relayPath(API.liveHls, token, liveUp, 'm3u8');
      protocol = 'hls';
    } else if (src.SupportsDirectPlay || (src.SupportsDirectStream && !src.TranscodingUrl)) {
      url = stream(`/Videos/${itemId}/stream?static=true&mediaSourceId=${encodeURIComponent(src.Id)}&playSessionId=${encodeURIComponent(info.PlaySessionId)}${src.Container ? `&container=${src.Container}` : ''}`);
      protocol = 'direct';
    } else if (src.TranscodingUrl) {
      url = stream(src.TranscodingUrl);
      protocol = 'hls';
    } else {
      dropEarly();
      throw new HttpError(502, 'No direct play and no transcoding URL');
    }
    let prestartState: string | null = null;
    if (protocol === 'hls' && !liveUp && !preview && !o.download && src.TranscodingUrl && process.env.TRANSCODE_KEEPALIVE !== 'off') this.keepAlive.track(info.PlaySessionId, s.token);
    // one transcode per device: a retry, a new Play or a lower-quality restart used to leave the previous ffmpeg running (and
    // pinged for 10 min) while it read the same slow Usenet file, so each attempt made the next one slower
    if (protocol === 'hls' && !liveUp && !preview && !o.download && src.TranscodingUrl) this.endPreviousTranscode(s, info.PlaySessionId);
    // a transcode: ffmpeg starts now (init segment + segment 0, same PlaySessionId) while the client loads the playlists
    if (protocol === 'hls' && !liveUp && !isLive && !direct && !o.download && src.TranscodingUrl && process.env.PRESTART !== 'off') prestartState = this.prestart.start(info.PlaySessionId, src.TranscodingUrl, s.token, startSec ?? 0, (initUrl) => {
        const pt = this.playTokens.get(token);
        if (pt) (pt.av ??= {}).initUrl ??= initUrl;
      }).outcome;
    let segs: Awaited<ReturnType<JellyfinAdapter['segments']>>;
    try {
      segs = await (segsP ?? this.jf.segments(s.token, itemId));
    } catch (e) {
      dropEarly();
      // the play never reaches the client: stop pinging its transcode (it used to be pinged until the idle limit)
      this.keepAlive.drop(info.PlaySessionId);
      throw e;
    }
    const streams = src.MediaStreams ?? item.MediaStreams ?? [];
    // HLS: one audio track per language (the one that sounds best here, or the one playing): no "English 1" / "English 2", and no
    // rendition made for a copy nobody needs. Direct play and Samsung AVPlay keep the file's full list (their in-place switch maps by
    // position in it); duplicates there read "English · Dolby Atmos" / "English · Dolby Digital 5.1".
    const keepAudio = item.Type === BaseItemKind.TvChannel || protocol !== 'hls' || o.clientClass === 'tizen' ? undefined : distinctAudioTracks(audioTracksFromStreams(streams), caps, { keep: audioIndex ?? audioChoice?.index, carry: protocol === 'hls' && src.TranscodingUrl ? hlsCarryOf(src.TranscodingUrl) : undefined });
    const tracks = tracksFrom(item, streams, stream, src.Id, keepAudio);
    tracks.audio.push(...comps.map((c, i) => ({ index: COMPANION_BASE + i, label: companionLabel(c.lang), language: c.lang })));
    // Fast text subtitles (server/src/playback/subwindow.ts): an embedded text track is served window by window from the file at the
    // playback position, so a pick shows at once instead of after Jellyfin's whole-file extraction. Not for live TV or previews, nor a
    // file this server cannot read itself (the player then keeps Jellyfin's full-file URL).
    if (!isLive && !preview && src.Path && tracks.subs.some((t) => t.format && t.format !== 'burn-in') && (await readableSoon(src.Path))) {
      const ptok = this.playTokens.get(token);
      const map: Record<number, string> = {};
      for (const t of tracks.subs) {
        const codec = (t.codec ?? '').toLowerCase();
        const spec = t.format !== 'burn-in' && (WINDOW_CODECS.has(codec) || SUP_CODECS.has(codec)) ? fileSubSpec(streams, t.index) : undefined;
        if (!spec) continue;
        map[t.index] = spec;
        t.cues = `${streamBase}/evsiu/s/${t.index}`;
      }
      if (ptok && Object.keys(map).length) {
        ptok.subs = { file: src.Path, map };
        this.playTokens.persist(token, playExtraOf(ptok));
      }
      else for (const t of tracks.subs) delete t.cues;
    }
    // Nothing here to read (no text subtitles; pictures at most): what is heard, as subtitles (playback/speechsubs.ts). The subtitle sites
    // are asked first; the other languages below are translated from it.
    if (!isLive && !preview && !o.extra && !o.download && this.speech?.usable && src.Path && !translationSource(tracks.subs)) {
      const own = streams.filter((x) => x.Type === 'Audio' && !x.IsExternal);
      const st = own.find((x) => x.Index === (audioIndex ?? audioChoice?.index)) ?? own.find((x) => x.IsDefault) ?? own[0];
      const tag = st?.Language && lang3(st.Language) !== 'und' ? st.Language : undefined;
      const code = lang2((tag ?? original ?? '').toLowerCase()).split('-')[0]!;
      const spec = typeof st?.Index === 'number' ? fileAudioSpec(streams, st.Index) : undefined;
      // (a track that doesn't say its language: the model listens for itself)
      const model = speechLang(tag);
      const ptok = this.playTokens.get(token);
      if (ptok && spec && model && /^[a-z]{2}$/.test(code) && (await readableSoon(src.Path))) {
        ptok.sound = { file: src.Path, spec, code, lang: model };
        this.playTokens.persist(token, playExtraOf(ptok));
        tracks.subs.push(soundTrack(code, `${streamBase}/evsiu/f/${code}`));
      }
    }
    // Subtitles in any language (server/src/playback/subtranslate.ts): every app language the title has no real track in gets a
    // "Translated" track, made window by window from its best real text track (English first). SUB_TRANSLATE=off: none.
    if (!isLive && !preview && !o.extra && translationOn(process.env)) {
      const plan = plannedTranslations(tracks.subs, { original: original ?? undefined, ...(typeof o.subtitleLang === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,4})?$/i.test(o.subtitleLang) ? { yours: o.subtitleLang.toLowerCase() } : {}) });
      const ptok = this.playTokens.get(token);
      if (plan && ptok) {
        const st = streams.find((x) => x.Type === 'Subtitle' && x.Index === plan.source.index);
        const extPath = st?.IsExternal && st.Path ? st.Path : undefined;
        const readable = extPath ? await readableSoon(extPath) : false;
        ptok.trans = {
          from: plan.source.index,
          fromLang: plan.source.variant ?? plan.source.language,
          ...(ptok.subs?.map[plan.source.index] ? { spec: ptok.subs.map[plan.source.index] } : readable ? { path: extPath } : {}),
          ...(plan.source.url ? { url: plan.source.url } : {}),
          lang: Object.fromEntries(plan.tracks.map((t) => [t.index, t.language])),
        };
        for (const t of plan.tracks) {
          t.cues = `${streamBase}/evsiu/t/${t.index}`;
          if (!plan.source.sound) t.url = `${streamBase}/evsiu/t/${t.index}.vtt`;
        }
        tracks.subs.push(...plan.tracks);
        this.playTokens.persist(token, playExtraOf(ptok));
      }
    }
    // Nothing in the viewer's language (server/src/pipeline/subrequests.ts): the subtitle sites are asked now, and the list offers the
    // answer as a track of its own. With a translation to show meanwhile, the search is for the next play.
    if (!isLive && !preview && !o.extra && !o.download && !untracked && this.subRequests?.enabled) {
      const yours = typeof o.subtitleLang === 'string' && langCode(o.subtitleLang) ? o.subtitleLang : this.viewerLangs(s.userId)[0]!;
      const mine = lang2(yours.toLowerCase()).split('-')[0]!;
      const offer = onlineLanguages(tracks.subs, [mine]).filter((l) => !tracks.subs.some((t) => t.sound && t.language === l)).filter((l) => !this.subRequests!.gaveUp(itemId, l));
      offer.forEach((l, i) => tracks.subs.push(onlineTrack(l, i, `${streamBase}/evsiu/f/${l}`)));
      const heardLang = streams.find((x) => x.Type === 'Audio' && x.Index === (audioIndex ?? audioChoice?.index))?.Language ?? original ?? undefined;
      // (a language the viewer hears and reads anyway is only looked for when nothing at all is there for it)
      if (offer.length || (!hasOwnSubtitles(tracks.subs, mine) && heardLang && lang3(heardLang) !== lang3(mine))) void this.requestSubtitle(itemId, mine).catch(() => undefined);
    }
    // Gapless audio languages: a transcoded (HLS) play of a file with 2+ audio tracks is served as ONE master playlist with
    // every language as its own rendition (server/src/playback/audiohls.ts), so switching language never reloads the stream.
    // Skipped for live TV, direct play, previews/trailers, Samsung's AVPlay (its own audio picker), a file this server cannot read itself, and MULTI_AUDIO=off.
    const heard = streams.find((x) => x.Type === 'Audio' && x.Index === (audioIndex ?? audioChoice?.index ?? tracks.audio.find((t) => t.isDefault)?.index ?? tracks.audio[0]?.index));
    let multiGate: string | null = multiAudioGate({ protocol, isLive, preview, transcodingUrl: src.TranscodingUrl, path: src.Path, audioTracks: tracks.audio.length, clientClass: o.clientClass, env: process.env.MULTI_AUDIO, audioCodec: heard?.Codec ?? undefined, audioChannels: heard?.Channels ?? undefined });
    if (!multiGate) {
      multiGate = 'unreadable-or-unparsed';
      const mUrl = src.TranscodingUrl!;
      const mPath = src.Path!;
      const ptok = this.playTokens.get(token);
      const m = /^([^?]*master\.m3u8)\?(.*)$/i.exec(mUrl.replace(/^\/?/, '/'));
      const dur = (src.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 10_000_000;
      const chosen = tracks.audio.find((a) => a.index === (audioIndex ?? audioChoice?.index))?.index ?? tracks.audio.find((a) => a.isDefault)?.index ?? tracks.audio[0].index;
      if (ptok && m && dur > 0 && (await readableSoon(mPath))) {
        const inFile = tracks.audio.filter((a) => fileAudioSpec(streams, a.index));
        const streamOf = (index: number) => streams.find((x) => x.Type === 'Audio' && x.Index === index);
        // which languages are copied out of the file as they are, and what the others are made into (playback/renditionplan.ts)
        const plan = process.env.AUDIO_SIDECAR_CODEC === 'aac' ? undefined : planRenditions(
          inFile.map((a) => { const x = streamOf(a.index); return { index: a.index, codec: x?.Codec ?? '', profile: x?.Profile, channels: x?.Channels, sampleRate: x?.SampleRate, bitDepth: x?.BitDepth }; }),
          compAsk ? -1 : chosen, caps, { maxChannels: transcodeChannels(src.TranscodingUrl) ?? 2, carry: hlsCarryOf(src.TranscodingUrl)?.codecs ?? [], container: src.Container },
        );
        ptok.multi = {
          file: mPath,
          durationSec: dur,
          // only tracks inside the file (an external audio file can't be read by the sidecar's -map): fileAudioSpec is undefined for those
          renditions: [
            ...inFile.map((a) => { const how = plan?.tracks.get(a.index); return { index: a.index, name: a.label, lang: a.language, isDefault: !compAsk && a.index === chosen, channels: streamOf(a.index)?.Channels ?? undefined, map: fileAudioSpec(streams, a.index), ...(how ? { out: how.channels, ...(how.copy ? { copy: true } : {}), ...(plan?.bits ? { bits: plan.bits } : {}) } : {}) }; }),
            ...comps.map((c, i) => ({ index: COMPANION_BASE + i, name: companionLabel(c.lang), lang: c.lang, isDefault: compAsk === c, map: c.stream, file: c.path, timeMap: { k: c.k!, c: c.c! } })),
          ],
          selected: compAsk ? COMPANION_BASE + comps.indexOf(compAsk) : chosen,
          jfPath: m[1],
          jfQuery: m[2].replace(/(^|&)(api_key|ApiKey)=[^&]*/gi, ''),
          channels: Math.min(transcodeChannels(src.TranscodingUrl) ?? 2, streams.find((x) => x.Type === 'Audio' && x.Index === chosen)?.Channels ?? 2, 6),
          // AUDIO_SIDECAR_CODEC=aac: every rendition AAC, as before E-AC-3 / Dolby Digital renditions
          codec: plan?.codec ?? 'aac',
        };
        url = `${streamBase}/evsiu/master.m3u8`;
        multiGate = 'ok';
        // a BFF restart (an update) mid-film used to drop these: the sound answered 410 and the player had to start over (10 Dec)
        this.playTokens.persist(token, playExtraOf(ptok));
        // the picked language starts with the Play, beside Jellyfin's picture (prestart above), not when the player asks for it
        const sel = ptok.multi.renditions.find((r) => r.index === ptok.multi!.selected);
        if (sel?.map && !o.download && process.env.AUDIO_PRESTART !== 'off') this.audioPrestart?.(token, sel, ptok.multi, startSec ?? 0);
      } else multiGate = !ptok ? 'no-play-token' : !m ? 'master-url-unparsed' : dur <= 0 ? 'no-duration' : 'file-unreadable';
    }
    if (!isLive && item.Type !== BaseItemKind.TvChannel) {
      // which audio track was asked for and which one Jellyfin put in the stream URL (one line per Play), and whether the BFF AAC sidecar
      // (audiohls: every language as its own rendition) carries the audio, or why not — enough to diagnose a silent stream from the logs
      console.warn('[play-audio]', JSON.stringify({ item: itemId, askIndex: o.audioIndex ?? null, askLang: o.audioLang ?? null, ...(o.audioLang === ORIGINAL_AUDIO ? { original: original ?? null } : {}), sessionLang: s.audioLanguage ?? null, picked: audioChoice?.index ?? null, sent: audioIndex ?? null, urlIndex: /[?&]AudioStreamIndex=(\d+)/i.exec(src.TranscodingUrl ?? '')?.[1] ?? null, direct: !!(src.SupportsDirectPlay || (src.SupportsDirectStream && !src.TranscodingUrl)), cached: !!cached, cacheKind: hlsHit ? 'hls' : directHit ? 'direct' : null, audiohls: multiGate === 'ok', multiAudio: multiGate, audioTracks: tracks.audio.length, clientClass: o.clientClass ?? null, native: nativePlayer, forcedDirect, refused: refused ?? null, remote: !!s.remote, capMbps: maxBitrateMbps && Number.isFinite(maxBitrateMbps) ? maxBitrateMbps : null, prestart: prestartState }));
    }
    const tpInfo = item.Trickplay?.[src.Id] ?? Object.values(item.Trickplay ?? {})[0];
    const tpWidth = tpInfo ? Object.keys(tpInfo).map(Number).sort((a, b) => a - b).find((w) => w >= 240) ?? Number(Object.keys(tpInfo)[0]) : undefined;
    const tp = tpInfo && tpWidth ? tpInfo[String(tpWidth)] : undefined;
    const video = streams.find((x) => x.Type === 'Video');
    const srcInfo = sourceInfoFrom(streams, src.Container, src.Bitrate);
    const jPlan = planFromJellyfin(src, srcInfo ?? undefined, caps);
    let qualityPath: PlaybackSession['qualityPath'];
    let audioOut: PlaybackSession['audioOut'];
    if (srcInfo) {
      const q = src.TranscodingUrl ? new URLSearchParams(src.TranscodingUrl.split('?')[1] ?? '') : null;
      const local = planPlayback(srcInfo, caps);
      const convertAudio = jPlan.decision === 'audio-transcode' || jPlan.decision === 'transcode';
      const outCodec = convertAudio ? (q?.get('AudioCodec') ?? local.audioOut.codec).split(',')[0].toLowerCase() : srcInfo.audio.codec;
      const outCh = convertAudio ? Math.min(Number(q?.get('MaxAudioChannels') ?? q?.get('TranscodingMaxAudioChannels') ?? local.audioOut.channels) || 6, srcInfo.audio.channels) : srcInfo.audio.channels;
      audioOut = { codec: outCodec, channels: outCh, passthrough: caps.passthrough && ['eac3', 'ac3', 'truehd', 'dts'].includes(outCodec) };
      // what Jellyfin will actually encode to (first codec of the HLS VideoCodec list, size capped by maxWidth)
      const vCodec = (q?.get('VideoCodec') ?? '').split(',')[0] || local.videoOut.codec;
      const vWidth = Math.min(srcInfo.video.width, Number(q?.get('maxWidth') ?? q?.get('MaxWidth')) || srcInfo.video.width);
      const keepsRange = allowedRanges(caps).includes(srcInfo.video.range) && vCodec !== 'h264';
      const videoOut = jPlan.decision === 'transcode' ? { codec: vCodec, width: vWidth, range: keepsRange ? srcInfo.video.range : 'SDR' } : { codec: srcInfo.video.codec, width: srcInfo.video.width, range: allowedRanges(caps).includes(srcInfo.video.range) ? srcInfo.video.range : baseLayerRange(srcInfo.video.range) ?? srcInfo.video.range };
      qualityPath = describeQualityPath(srcInfo, { decision: jPlan.decision, reasons: jPlan.reasons.length ? jPlan.reasons : local.reasons, audioOut, videoOut }, caps);
    }
    const bitrateMbps = srcInfo?.bitrateMbps;
    // the picture is converted: what goes out is the converted stream, often a fraction of the file (a 4K film on a phone)
    const sentMbps = jPlan.decision === 'transcode' && !isLive && !direct ? convertedMbps(src.TranscodingUrl, { mbps: bitrateMbps, codec: srcInfo?.video.codec }) : undefined;
    // the player may be offered lower qualities beside this one (not when Original was picked: that one is never lowered unasked)
    if (sentMbps && protocol === 'hls' && !o.original && !preview && !o.download && process.env.QUALITY_LADDER !== 'off') {
      const ptok = this.playTokens.get(token);
      if (ptok) {
        ptok.ladder = true;
        this.playTokens.persist(token, playExtraOf(ptok));
      }
    }
    // server-side pre-buffer: read the file ahead of playback through the rclone cache (only files on remote roots).
    // It was started before PlaybackInfo (earlyWarm); it is kept when it is for the same file and start, else restarted here.
    let warm: PlaybackSession['warm'];
    const warmEligible = !!(src.Path && src.Size && !isExtra && !o.download && !isLive);
    let ew = earlyWarm;
    if (ew && (!warmEligible || src.Path !== earlySrc?.Path || Math.abs(startSec - ew.startSec) > 1)) {
      await ew.p.catch(() => undefined);
      this.warmer.stop(ew.id);
      ew = undefined;
    }
    if (warmEligible) {
      if (ew) {
        await ew.p.catch(() => undefined);
        this.warmer.rename(ew.id, info.PlaySessionId);
      } else ew = this.startWarm(info.PlaySessionId, src, item, startSec, caps, o.rClientMbps, !!direct, !!o.probe);
      const st = await ew.p.catch(() => undefined);
      this.warmer.sends(info.PlaySessionId, sentMbps);
      // keep this file's head/tail for the next time (resume, rewatch, another profile)
      if (this.heads && direct) {
        const durationSec = (src.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 10_000_000;
        const avgMbps = bitrateMbps ?? (src.Size! * 8) / 1e6 / Math.max(1, (src.RunTimeTicks ?? 1) / 1e7);
        void this.heads.consider([...this.headCandidates.values(), { path: src.Path!, sizeBytes: src.Size!, durationSec, avgMbps, container: src.Container ?? undefined, reason: 'playing', itemId, title: item.Name ?? undefined, ...(this.proven?.isProvenPath(src.Path!) ? { proven: true } : {}) }]).catch(() => undefined);
      }
      this.warmOwners.set(info.PlaySessionId, s.id);
      // where this play stops is pinned in AltMount's segment cache (resume-pin.ts), so a return after the clear-out starts warm
      if (this.resumePinner && !preview) {
        this.resumePinPlays.set(info.PlaySessionId, { path: src.Path!, sizeBytes: src.Size!, durationSec: (src.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 10_000_000 });
        if (this.resumePinPlays.size > 500) this.resumePinPlays.delete(this.resumePinPlays.keys().next().value as string);
      }
      warm = { id: info.PlaySessionId, local: (this.warmer.status(info.PlaySessionId)?.state ?? st?.state) === 'local' };
    }
    if (this.proven && src.Path && !isExtra && !o.download && !isLive && !preview) this.proven.beginPlay({ playSessionId: info.PlaySessionId, userId: s.userId, itemId, jfPath: src.Path });
    return {
      itemId,
      titleId,
      playSessionId: info.PlaySessionId,
      mediaSourceId: src.Id,
      url,
      protocol,
      startSec,
      durationSec: (src.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 10_000_000,
      title: top.Type === BaseItemKind.Series ? label : item.Name ?? label,
      subtitle,
      segments: segmentsFrom(segs),
      chapters: (item.Chapters ?? []).map((c) => ({ name: c.Name ?? '', startSec: (c.StartPositionTicks ?? 0) / 10_000_000 })),
      frameRate: isLive ? undefined : video?.RealFrameRate || video?.AverageFrameRate || undefined,
      audioTracks: tracks.audio,
      subtitleTracks: tracks.subs,
      trickplay: tp
        ? { urlTemplate: stream(`/Videos/${itemId}/Trickplay/${tpWidth}/{index}.jpg?mediaSourceId=${encodeURIComponent(src.Id)}`), width: tp.Width ?? 320, height: tp.Height ?? 180, tileCols: tp.TileWidth ?? 10, tileRows: tp.TileHeight ?? 10, intervalSec: (tp.Interval ?? 10000) / 1000, count: tp.ThumbnailCount ?? 0 }
        : undefined,
      next: nextP ? await Promise.race([nextP, new Promise<typeof next>((r) => setTimeout(() => r(next), 1500).unref())]) : next,
      prev,
      quality: `${protocol === 'direct' ? 'Direct Play' : 'Transcode (HLS)'} · ${video?.DisplayTitle ?? ''}`.trim(),
      ephemeral: preview,
      ...(untracked ? { untracked: true } : {}),
      ...(preview ? { preview: true } : {}),
      qualityPath,
      source: srcInfo,
      audioOut,
      bitrateMbps,
      ...(sentMbps ? { convert: { mbps: sentMbps, ...(o.original ? { fixed: true } : {}) } } : {}),
      cast: creditsFromJellyfin(top.Type === BaseItemKind.Series ? item : top).cast.slice(0, 12),
      warm,
      burnedInSubtitles: !!o.burnInSubtitles && (src.TranscodingUrl ?? '').includes('SubtitleMethod=Encode'),
      headCached: !!head,
      ...(o.download && src.Size ? { fileBytes: src.Size } : {}),
      // an asked-for track has no `audioChoice`: without this the player would guess, and show (then ask for) another language
      audioIndex: compAsk ? COMPANION_BASE + comps.indexOf(compAsk) : isLive ? undefined : audioIndex ?? audioChoice?.index,
      audioChoice: compAsk ? { index: COMPANION_BASE + comps.indexOf(compAsk), reason: 'picked (second copy)', mode: 'decode' } : audioChoice ? { index: audioChoice.index, reason: audioChoice.reason, mode: audioChoice.mode } : undefined,
      ...(original ? { originalLanguage: original } : {}),
      ...(isLive ? { ephemeral: true, live: await liveInfoSoon(liveP, { channelId: `jf-${item.Id}`, number: item.ChannelNumber ?? '', name: chName || item.Name || '' }), ...(liveUp && this.liveStartSafe?.(chName) ? { liveSafeStart: true } : {}), ...(liveUp && remoteCap && Number.isFinite(remoteCap) ? { liveLinkCapMbps: remoteCap } : {}) } : {}),
    };
  }

  // ---------- round 5: stream limits, head store, PlaybackInfo cache ----------
  /** head store (NVMe files warmed into the page cache + pinned tier), null when HEADSTORE=off */
  readonly heads: HeadStore | null;
  readonly pbCache = new PlaybackInfoCache<PlaybackInfoResponse>();
  /** PlaybackInfo answers that are a transcode (HLS): a few minutes, re-aimed at the new PlaySessionId / start position on a hit; the key carries caps, audio track, subtitles, bitrate, so a change of any misses */
  readonly pbHlsCache = new PlaybackInfoCache<PlaybackInfoResponse>(Number(process.env.PBINFO_HLS_TTL_SEC ?? 240) * 1000, 300);
  /** init segment + segment 0 of a new transcode, fetched while the client still loads the playlists */
  readonly prestart: TranscodePrestarter;
  /** rclone's VFS cache metadata (NVMe tier), for "how much of this file is local already" */
  private vfsCfg = vfsCacheConfigFromEnv();
  /** current candidate set (refreshed every 5 min and after home loads) */
  private headCandidates = new Map<string, HeadCandidate>();
  readonly liveTv: LiveTvService;
  /** channel name → its own HLS URL (set by app.ts when the iptv-org playlist is on) */
  liveDirect?: (name: string) => string | undefined;
  /** re-streams that play only through a VPN (server/src/live/egress.ts VpnCheck + iptvorg.ts vpnOnly) */
  liveVpn?: { only(name: string): boolean; up(): boolean; ensure(maxAgeMs?: number): Promise<boolean>; version: number; /** only when a VPN is set up */ check?: () => Promise<{ up: boolean; why: string }> };
  liveBad?: (name: string) => void;
  liveAvc?: (name: string, budgetMs?: number) => Promise<string | undefined>;
  /** the channel's 4K HEVC source, when it has one (iptvorg.ts uhdUrlFor) */
  liveUhd?: (name: string, budgetMs?: number) => Promise<string | undefined>;
  liveAlts?: (name: string) => string[];
  /** the channel's best rendition was slow to its first segment last time (history): the player should start low and step up */
  liveStartSafe?: (name: string) => boolean;
  /** a live play was just issued: start resolving the channel now (server/src/app.ts), the player's first playlist request joins it */
  liveBegin?: (token: string, name: string, firstUrl: string, preview: boolean, capBw?: number) => void;
  /** the audio sidecar's start for a Play's picked language (app.ts wires it to AudioSidecar.prestart) */
  audioPrestart?: (token: string, rendition: MultiAudio['renditions'][number], multi: MultiAudio, startSec: number) => void;
  liveHeaders?: (url: string) => Record<string, string> | undefined;
  /** the live game a channel airs right now (app.ts wires it to the sports feed); absent in tests that do not need it */
  liveGameLink?: (info: LiveInfo) => Promise<LiveInfo['game']>;
  /** adds `game` to a live channel's info when one game is confidently on it; never slows or fails the play (1.5 s cap) */
  private async withLiveGame(info: LiveInfo, kids?: boolean): Promise<LiveInfo> {
    if (!this.liveGameLink || kids) return info;
    const game = await Promise.race([this.liveGameLink(info).catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500).unref())]);
    return game ? { ...info, game } : info;
  }
  /** play token → the live URL that actually answered (after a failover) */
  readonly liveChosen = new Map<string, string>();
  private liveStreams = new Map<string, string>();
  /** active plays per profile (play session → last report) for the per-profile stream limit */
  private activeStreams = new Map<string, Map<string, number>>();

  /** trailer / preview play sessions: their reports never make them count as a screen */
  private previewPlays = new Set<string>();
  private notePreviewPlay(playSessionId: string) {
    if (this.previewPlays.size > 2000) this.previewPlays.clear();
    this.previewPlays.add(playSessionId);
  }

  /** plays that must not move a saved place (tests, measurements) */
  private untrackedPlays = new Set<string>();
  private noteUntracked(playSessionId: string) {
    this.untrackedPlays.add(playSessionId);
    if (this.untrackedPlays.size > 2000) this.untrackedPlays.delete(this.untrackedPlays.values().next().value as string);
  }
  /** plays whose stop has been handled: the TV app's backup of that stop is then old news */
  private endedPlays = new Set<string>();

  private streamStarted(s: Session, playSessionId: string) {
    const m = this.activeStreams.get(s.userId) ?? new Map<string, number>();
    m.set(playSessionId, Date.now());
    this.activeStreams.set(s.userId, m);
  }

  /** play sessions that reported `stop` (a trailing range request right after doesn't count as a screen again) */
  private stoppedAt = new Map<string, number>();
  /** Jellyfin transcode plays pinged every 30 s so their ffmpeg job is not killed while the player is quiet (full buffer, pause) */
  /** the transcode each signed-in device last started (BFF session id → Jellyfin PlaySessionId + token) */
  private readonly deviceTranscode = new Map<string, { playSessionId: string; token: string }>();
  private endPreviousTranscode(s: Session, playSessionId: string): void {
    const prev = this.deviceTranscode.get(s.id);
    this.deviceTranscode.set(s.id, { playSessionId, token: s.token });
    if (this.deviceTranscode.size > 500) this.deviceTranscode.delete(this.deviceTranscode.keys().next().value as string);
    if (!prev || prev.playSessionId === playSessionId) return;
    this.keepAlive.drop(prev.playSessionId);
    this.endConversion(prev.token, prev.playSessionId);
  }
  /** the qualities of a converted film: which one each play is on (playback/ladder.ts) */
  readonly ladder = new LadderPlays((token, session) => this.jf.stopEncoding(token, session));
  /** ends a play's conversion, whichever quality it is on */
  private endConversion(token: string, playSessionId: string): void {
    for (const id of this.ladder.end(playSessionId)) void this.jf.stopEncoding(token, id).catch(() => undefined);
  }
  readonly keepAlive = new TranscodeKeepAlive((token, id) => this.jf.ping(token, this.ladder.current(id)), { idleMs: Number(process.env.TRANSCODE_KEEPALIVE_IDLE_MIN || 10) * 60_000 });

  /** titles being played or downloaded right now (bytes or a report within IN_USE_MIN, 30 min): retention never removes them */
  inUseKeepEntries(windowMs = Number(process.env.IN_USE_MIN || 30) * 60_000): KeepEntry[] {
    const t = Date.now();
    const last = new Map<string, number>();
    for (const m of this.activeStreams.values()) for (const [id, at] of m) last.set(id, Math.max(at, last.get(id) ?? 0));
    const saving = [...this.downloadPlays.values()].filter((d) => d.meta && t - d.at < windowMs).map(({ profile, meta: m }): KeepEntry => ({ profile, key: m!.key, titleKey: titleKeyOf(m!.key), kind: m!.kind, tmdb: m!.tmdb, tvdb: m!.tvdb, season: m!.season, episode: m!.episode, reason: 'playing' }));
    return [...this.progress.openPlays((id) => t - (last.get(id) ?? 0) < windowMs), ...saving];
  }

  /** streams being saved to a device now (playSessionId -> whose, what, the last bytes) */
  private readonly downloadPlays = new Map<string, { profile: string; token: string; meta: PlayMeta | null; at: number }>();
  private downloadStarted(s: Session, playSessionId: string, meta: PlayMeta | null): void {
    this.downloadPlays.set(playSessionId, { profile: s.userId, token: s.token, meta, at: Date.now() });
    if (this.downloadPlays.size > 500) this.downloadPlays.delete(this.downloadPlays.keys().next().value as string);
  }
  /** what a download's stream shows, for its licence row (the resume point it shares with normal watching) */
  downloadKey(playSessionId: string): string | undefined {
    return this.downloadPlays.get(playSessionId)?.meta?.key;
  }
  /** where this profile is in a title, by its ledger key; nothing when it never started or already finished it */
  resumeOfKey(userId: string, key: string): { positionSec: number; at: number } | undefined {
    const r = this.progress.positionOf(userId, [key]);
    return r ? { positionSec: r.played ? 0 : r.positionSec, at: r.updatedAt } : undefined;
  }
  /** watched on a device's own copy, often days ago with no network: the ledger takes it as any late report (the newer spot wins) */
  reportOffline(s: Session, key: string, itemId: string, b: { positionSec: number; durationSec?: number; at?: number; sentAt?: number; creditsAtSec?: number }): boolean {
    const k = parseKey(key);
    if (!k) return false;
    const meta: PlayMeta = { key, keys: [key], kind: k.kind, [k.db]: k.id, season: k.season, episode: k.episode };
    const r = this.progress.reportLateChecked(s.userId, meta, itemId, b.positionSec, b.at, { durationSec: b.durationSec, sentAt: b.sentAt, creditsAtSec: b.creditsAtSec });
    if (r.accepted) this.touchHome(s.userId, true);
    return r.accepted;
  }
  /** a download ended (saved, paused, cancelled, failed): its transcode stops now instead of running on unread, and the title is free to go again */
  endDownloadStream(playSessionId: string): void {
    const d = this.downloadPlays.get(playSessionId);
    if (!d) return;
    this.downloadPlays.delete(playSessionId);
    this.previewPlays.delete(playSessionId);
    void this.jf.stopEncoding(d.token, playSessionId).catch(() => undefined);
  }

  streamActive(s: Session, playSessionId: string): void {
    const dl = this.downloadPlays.get(playSessionId);
    if (dl) dl.at = Date.now();
    if (this.previewPlays.has(playSessionId)) return;
    const stop = this.stoppedAt.get(playSessionId);
    if (stop !== undefined && Date.now() - stop < 20_000) return;
    this.stoppedAt.delete(playSessionId);
    this.keepAlive.touch(playSessionId);
    const m = this.activeStreams.get(s.userId) ?? new Map<string, number>();
    m.set(playSessionId, Date.now());
    this.activeStreams.set(s.userId, m);
  }

  /** kids: a title's certification must be known and within the ceiling; channels must be in the kids line-up */
  private async assertKidsPlayable(s: Session, top: BaseItemDto, item?: BaseItemDto): Promise<void> {
    const deny = () => new HttpError(403, 'This title is not available on this profile', undefined, 'kids_blocked');
    if (top.Type === BaseItemKind.TvChannel) {
      const guide = await this.liveTv.guide({ token: s.token, userId: s.userId, isKids: true }, 1).catch(() => []);
      if (!guide.some((c) => c.id === `jf-${top.Id}`)) throw deny();
      return;
    }
    let cert = top.OfficialRating ?? undefined;
    const tmdb = Number(top.ProviderIds?.Tmdb);
    if (!cert && tmdb && this.merged) cert = (await this.merged.certification(top.Type === BaseItemKind.Series ? 'tv' : 'movie', tmdb).catch(() => '')) || undefined;
    if (!allowedForProfile({ cert }, s.profile)) throw deny();
    if (item && item !== top && item.OfficialRating && !allowedForProfile({ cert: item.OfficialRating }, s.profile)) throw deny();
  }

  /** at most `maxStreams` plays at once per profile (a play counts while it reported in the last 90 s) */
  private checkStreams(s: Session) {
    const max = this.state.meta(s.userId)?.maxStreams ?? (s.profile.isAdmin ? 0 : this.cfg.profileDefaults.maxStreams);
    if (!max) return;
    const m = this.activeStreams.get(s.userId);
    if (!m) return;
    const now = Date.now();
    for (const [k, at] of m) if (now - at > 90_000) m.delete(k);
    if (m.size >= max) throw new HttpError(429, `${s.profile.name} is already watching on ${m.size} screen${m.size > 1 ? 's' : ''} (limit ${max}). Stop one to start another.`, 30, 'stream_limit');
  }

  /**
   * Start the server-side pre-read of a file (Warmer). Returns at once with the promise of the job's status; the job's id can be
   * renamed to the real PlaySessionId once PlaybackInfo has answered (Warmer.rename), after `p` has settled.
   */
  private startWarm(id: string, ms: { Path?: string | null; Size?: number | null; RunTimeTicks?: number | null; Bitrate?: number | null; Container?: string | null; MediaStreams?: BaseItemDto['MediaStreams'] }, item: BaseItemDto, startSec: number, caps: MediaCaps, rClientMbps: number | undefined, useHead: boolean, probe = false): { id: string; startSec: number; p: Promise<ReturnType<Warmer['status']>> } {
    const path = ms.Path!;
    const size = ms.Size!;
    const durationSec = (ms.RunTimeTicks ?? item.RunTimeTicks ?? 0) / 10_000_000;
    const bitrateMbps = sourceInfoFrom((ms.MediaStreams ?? item.MediaStreams ?? []) as never, ms.Container, ms.Bitrate)?.bitrateMbps;
    const avgMbps = bitrateMbps ?? (size * 8) / 1e6 / Math.max(1, (ms.RunTimeTicks ?? 1) / 1e7);
    const startByte = Math.max(0, Math.floor(size * (startSec / Math.max(1, durationSec)) - size * 0.005));
    const head = useHead ? this.heads?.lookup(path, size) : undefined;
    if (!probe) this.onWatched?.(path);
    const p = (async () =>
      this.warmer.start(id, {
        path, sizeBytes: size, durationSec, startSec, avgMbps,
        // what is already local: the RAM head, else what rclone's VFS cache (NVMe) holds from the start position
        rClient: rClientMbps, capMbps: caps.networkCapMbps, localBytes: head ? Math.max(0, head.headBytes - startByte) : await vfsCachedBytes(this.vfsCfg, path, startByte),
        // round 8: a cold play's Cues (end of the file) are read at once, in parallel with the header — unless the head store has the tail
        tailLocal: !!head && head.tailBytes > 0,
        noFill: probe,
      }))();
    return { id, startSec, p };
  }

  /**
   * Dwell hint (300 ms on a card / title page): put this title's head + tail in the RAM store and pre-compute its
   * PlaybackInfo for this device, so Play starts from RAM.
   */
  async hint(s: Session, titleId: string, episodeId?: string): Promise<{ state: string }> {
    if (!this.heads) return { state: 'off' };
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    const { itemId } = await this.itemFor(s, titleId).catch(() => ({ itemId: undefined }));
    if (!itemId) return { state: 'not-on-nas' };
    let it = await this.jf.itemCached(s.token, s.userId, itemId);
    if (it.Type === BaseItemKind.Series) {
      const epId = episodeId?.startsWith('jfep-') ? episodeId.slice(5) : await this.episodeToPlay(s, it).catch(() => undefined);
      if (!epId) return { state: 'no-episode' };
      it = await this.jf.itemCached(s.token, s.userId, epId);
    }
    // the Play that usually follows: its media segments come from cache too
    if (it.Id) void this.jf.segments(s.token, it.Id).catch(() => undefined);
    const ms = it.MediaSources?.[0];
    if (!ms?.Path || !ms.Size) return { state: 'no-source' };
    const e = await this.heads.ensure({ path: ms.Path, sizeBytes: ms.Size, durationSec: (ms.RunTimeTicks ?? it.RunTimeTicks ?? 0) / 1e7, avgMbps: ms.Bitrate ? ms.Bitrate / 1e6 : 20, container: ms.Container ?? undefined, reason: 'focus', itemId: it.Id ?? undefined, title: it.Name ?? undefined });
    // resuming: the head store has the START of the file; read the window around the resume point now (cold Usenet reads at a
    // random spot cost 1.3-3 s to the first byte). Fire and forget; the warmer bounds and dedupes it.
    {
      const resumeSec = (it.UserData?.PlaybackPositionTicks ?? 0) / 10_000_000;
      const durationSec = (ms.RunTimeTicks ?? it.RunTimeTicks ?? 0) / 1e7;
      if (resumeSec >= 60 && durationSec > 0) void this.warmer.prefetchWindow(ms.Path, { sizeBytes: ms.Size, durationSec, resumeSec, avgMbps: ms.Bitrate ? ms.Bitrate / 1e6 : 20 });
    }
    // PlaybackInfo for this device, cached for the Play that usually follows
    if (s.lastCaps && it.Id) {
      const caps = s.lastCaps;
      const sid = this.sourceFor(it, caps);
      const srcMs = (sid ? it.MediaSources?.find((m) => m.Id === sid) : it.MediaSources?.[0]) ?? undefined;
      // the same audio choice play() will make, so the cached answer matches the real Play
      const audioIndex = pickAudioTrack(audioTracksFromStreams(srcMs?.MediaStreams ?? it.MediaStreams ?? []), caps, { languages: s.audioLanguage ? [s.audioLanguage] : [] })?.index;
      const key = `${s.userId}:${it.Id}:${sid ?? ''}:${capsKey(caps)}:${audioIndex ?? ''}:-1::0`;
      if (!this.pbCache.get(key))
        void this.jf.playbackInfo(s.token, s.userId, it.Id, { caps, subtitleIndex: -1, audioIndex, mediaSourceId: sid }).then((info) => {
          const src = info.MediaSources?.[0];
          if (src?.SupportsDirectPlay && !src.TranscodingUrl) this.pbCache.set(key, info);
        }).catch(() => undefined);
    }
    return { state: e?.state ?? 'not-remote' };
  }

  /**
   * The next episode for the player's "Next" button, autoplay and the 90-second pre-warm. Jellyfin's own answer is right only when it is the
   * episode TMDB says comes next; otherwise TMDB's wins: an episode that is on the NAS but wasn't offered, or one that isn't on the NAS yet
   * (a tmdbep id, fetched through Sonarr by the pre-warm). The finale, an unaired episode and specials offer nothing new
   * (shared/next-episode.ts has the rules); TMDB unreachable keeps Jellyfin's answer.
   */
  private async reconcileNext(s: Session, titleId: string, c: { topId: string; tmdb: number; cur: { season: number; episode: number } | null; jfNext?: { id: string; season: number; episode: number } }, jfNext: PlaybackSession['next']): Promise<PlaybackSession['next']> {
    // no TMDB id, or the playing episode has no numbers: only the library's own order is left (decideNext keeps it)
    if (!this.cs || !c.tmdb || !c.cur) return jfNext;
    const cs = this.cs;
    // the player's episodes come from the library: both are placed in TMDB's order before they are compared with it
    const cur = this.order.toTmdb(c.tmdb, c.cur);
    const lib = c.jfNext ? { ...c.jfNext, ...this.order.toTmdb(c.tmdb, c.jfNext) } : undefined;
    const d = await cs.tv(c.tmdb, s.seerrUserId).catch(() => null);
    const r = d
      ? await resolveNext(
          cur,
          (d.seasons ?? []).map((x) => ({ seasonNumber: x.seasonNumber, episodeCount: (x as { episodeCount?: number }).episodeCount })),
          (n) => cs.season(c.tmdb, n, s.seerrUserId).then((sd) => (sd.episodes ?? []).map((e) => ({ episodeNumber: e.episodeNumber, airDate: e.airDate, name: e.name, stillPath: e.stillPath }))).catch(() => null),
          Date.now(),
        )
      : null;
    // shared/up-next-rules.ts decides: TMDB's aired episode; the library's pick only when it is the same episode or a real later one;
    // never a special after a regular episode, never an earlier episode
    const pick = decideNext(cur, lib, r);
    if (pick.use === 'none') return undefined;
    if (pick.use === 'library' || !r || r.kind !== 'episode') return jfNext;
    const label = `S${r.season} · E${r.episode}  ${r.name}`;
    const onNas = await this.libraryEpisode(s, c.tmdb, c.topId, r).catch(() => undefined);
    if (onNas?.Id) return { titleId, episodeId: `jfep-${onNas.Id}`, label, still: jfImg(onNas.Id, 'Primary', onNas.ImageTags?.Primary, 640) ?? tmdbImg('w500', r.stillPath) ?? { kind: 'proc', seed: onNas.Id, label, variant: 'still' } };
    return { titleId, episodeId: `tmdbep-${c.tmdb}-${r.season}-${r.episode}`, label, still: tmdbImg('w500', r.stillPath) ?? { kind: 'proc', seed: `${c.tmdb}-${r.season}-${r.episode}`, label, variant: 'still' } };
  }

  /** Up Next / Continue / next episodes / My List of every recently active profile → head store candidates */
  async refreshHeads(): Promise<number> {
    if (!this.heads) return 0;
    const users = new Map<string, Session>();
    for (const s of this.sessions.values()) if (Date.now() - (s.lastSeen ?? 0) < 7 * 86_400_000) users.set(s.userId, s);
    const cands: HeadCandidate[] = [];
    for (const s of users.values()) {
      const [resume, next, favs] = await Promise.all([
        this.jf.resume(s.token, s.userId, 12).catch(() => []),
        this.jf.nextUp(s.token, s.userId, 12).catch(() => []),
        this.jf.favorites(s.token, s.userId).catch(() => []),
      ]);
      const want: [string, HeadReason][] = [
        ...resume.map((x) => [x.Id!, 'continue'] as [string, HeadReason]),
        ...next.map((x) => [x.Id!, 'next-episode'] as [string, HeadReason]),
        ...favs.filter((x) => x.Type === BaseItemKind.Movie).slice(0, 5).map((x) => [x.Id!, 'mylist'] as [string, HeadReason]),
        ...(this.lastHero.get(s.userId) ?? []).map((id) => [id, 'hero'] as [string, HeadReason]),
        // proven sources this profile watched before: a rewatch should start from RAM
        ...(this.proven?.rewatchItems(s.userId) ?? []).map((id) => [id, 'rewatch'] as [string, HeadReason]),
      ].filter(([id]) => !!id);
      if (!want.length) continue;
      const items = await this.jf.mediaSources(s.token, s.userId, [...new Set(want.map(([id]) => id))]).catch(() => []);
      for (const [id, reason] of want) {
        const it = items.find((x) => x.Id === id);
        const ms = it?.MediaSources?.[0];
        if (!it || !ms?.Path || !ms.Size) continue;
        cands.push({ path: ms.Path, sizeBytes: ms.Size, durationSec: (ms.RunTimeTicks ?? it.RunTimeTicks ?? 0) / 1e7, avgMbps: ms.Bitrate ? ms.Bitrate / 1e6 : 20, container: ms.Container ?? undefined, reason, itemId: id, title: it.Name ?? undefined, ...(this.proven?.isProvenPath(ms.Path) ? { proven: true } : {}) });
      }
    }
    this.headCandidates = new Map(cands.map((c) => [`${c.path}:${c.reason}`, c]));
    await this.heads.consider(cands);
    return cands.length;
  }
  private lastHero = new Map<string, string[]>();

  /** Warm-up status for a play session (only its owner may ask). */
  warmStatus(s: Session, playSessionId: string, rClient?: number): WarmStatus {
    if (this.warmOwners.get(playSessionId) !== s.id) throw new HttpError(404, 'Unknown play session');
    this.warmer.client(playSessionId, rClient);
    const st = this.warmer.status(playSessionId);
    if (!st) throw new HttpError(404, 'Unknown play session');
    return st;
  }

  // ---------- pre-warming ----------
  private prewarmers = new Map<string, Prewarmer>();
  private ledger: PrewarmLedger | null = null;
  /**
   * Background Play-now request. Scope is one thing: a film, or one season of a show (the season of the episode
   * that is about to be watched — never "all seasons"). Deduped server-wide for 48 h (persisted), rate-limited per
   * user, capped by a global daily budget, and tagged (Radarr/Sonarr tag) so Maintainerr can evict unplayed ones.
   */
  async prewarm(s: Session, titleId: string, reason: PrewarmReason, season?: number, episodeId?: string): Promise<PrewarmResult> {
    this.findable.hold();
    // round 9 (Edison: no automatic downloads): opening a title or focusing Play never fetches anything
    if (reason === 'title-open' || reason === 'play-focus') throw new HttpError(400, `Pre-warm reason "${reason}" is no longer accepted: nothing is fetched until you choose Get.`);
    const pid = parseTitleId(titleId);
    if (!pid || pid.src !== 'tmdb' || !this.seerr) return 'skipped';
    if (s.profile.isKids && (await this.assertKidsRequestable(s, pid.kind, pid.tmdbId).then(() => false, () => true))) return 'skipped';
    const idx = await this.tmdbIndex();
    const onNas = idx.has(TmdbIndex.key(pid.kind, pid.tmdbId));
    let target: number | undefined;
    if (pid.kind === 'tv') {
      // a show is only ever pre-warmed one episode at a time (the next one, 90 s into the current), never a season
      const ep = parseTmdbEpisode(episodeId);
      if (!ep || ep.tmdb !== pid.tmdbId || !this.episodes.enabled) return 'skipped';
      target = ep.season;
      void season;
    } else if (onNas) return 'skipped';
    let p = this.prewarmers.get(s.userId);
    if (!p) {
      p = new Prewarmer(async (id, o) => {
        const q = parseTitleId(id);
        if (!q || q.src !== 'tmdb' || !this.seerr) return;
        const key = `${id}${o.episodeId ? `:${o.episodeId}` : o.season !== undefined ? `:s${o.season}` : ''}`;
        if (q.kind === 'tv') {
          // the one episode, through Sonarr (budget / dedupe as for films)
          const claim = (this.ledger ??= new PrewarmLedger(this.cfg.cacheDir, this.cfg.prewarmDailyBudget)).claim(key);
          if (claim !== 'ok') throw Object.assign(new Error(claim), { prewarm: claim });
          try {
            await this.getEpisode(s, id, o.episodeId!, 'now', `prewarm:${o.reason}`);
          } catch (e) {
            this.ledger.release(key);
            throw e;
          }
          return;
        }
        const claim = (this.ledger ??= new PrewarmLedger(this.cfg.cacheDir, this.cfg.prewarmDailyBudget)).claim(key);
        if (claim !== 'ok') throw Object.assign(new Error(claim), { prewarm: claim });
        // films only from here (shows returned above: never a season request from a pre-warm)
        const tags = this.cfg.prewarmTags.movie;
        let asked = true;
        try {
          await this.seerr.createRequest({ mediaType: q.kind, mediaId: q.tmdbId, is4k: false, ...(tags.length ? { tags } : {}) }, await this.seerrActor(s));
        } catch (e) {
          if (!(e instanceof Error && 'status' in e && (e as { status: number }).status === 409)) {
            this.ledger.release(key);
            throw e;
          }
          // Seerr already holds it: only a film Radarr wants and nobody is fetching gets the checked pick (never one a cancel un-monitored)
          asked = (await this.radarrMovieState(q.tmdbId).catch(() => 'unknown' as const)) === 'wanted';
        }
        // Seerr no longer makes Radarr search on add (MOVIE_SEARCH_OWNER=app): without the checked pick a pre-warmed film sat in Radarr as
        // "wanted" and nothing fetched it (12 Dec 2026, Spider-Man: Brand New Day, asked for 21:14, still nothing when Play was pressed 23:42)
        if (asked) this.searchAfterAsk(q.tmdbId, `${id}|now|`);
        this.cache.invalidate('seerr:movie:');
        this.cache.invalidate('seerr:tv:');
        this.cache.invalidate('seerrreq:');
      });
      this.prewarmers.set(s.userId, p);
    }
    const pre = (this.ledger ??= new PrewarmLedger(this.cfg.cacheDir, this.cfg.prewarmDailyBudget));
    if (pre.has(`${titleId}${pid.kind === 'tv' ? `:${episodeId}` : target !== undefined ? `:s${target}` : ''}`)) return 'duplicate';
    if (pre.usedToday >= this.cfg.prewarmDailyBudget) return 'over-budget';
    return p.request(titleId, reason, pid.kind === 'tv' ? { season: target, episodeId } : { season: target });
  }

  /** a service this needs has no address or key: said plainly to whoever pressed the button; the setting names go to the log (and Settings > Setup lists them) */
  private notSetUp(what: 'shows' | 'titles', service: string, settings: string): HttpError {
    console.warn(`${service} is not set up (${settings}): this server can't get ${what} (Settings > Setup)`);
    return new HttpError(503, `This server can’t get ${what} yet. Ask the person who runs it.`, undefined, 'not_set_up');
  }

  // ---------- watched, collections, typeahead index ----------
  async markWatched(s: Session, titleId: string, watched: boolean, episodeId?: string): Promise<void> {
    titleId = baseTitleId(titleId);
    const pid = parseTitleId(titleId);
    if (!pid) throw new HttpError(400, 'Bad title id');
    // a film marked watched is watched: a place left in another version of it no longer waits in Continue Watching
    if (watched && !episodeId) this.finishCuts(s, pid.src === 'tmdb' ? (pid.kind === 'movie' ? pid.tmdbId : undefined) : await this.tmdbOfMovie(s, pid.itemId));
    const tmdbEp = episodeId?.match(/^tmdbep-(\d+)-(\d+)-(\d+)$/);
    if (tmdbEp) {
      // an episode that is not on the NAS: the ledger alone remembers it
      const at = await this.libraryPair(s, Number(tmdbEp[1]), { season: Number(tmdbEp[2]), episode: Number(tmdbEp[3]) });
      const key = `ep:tmdb:${tmdbEp[1]}:s${at.season}e${at.episode}`;
      this.progress.mark(s.userId, { key, keys: [key], kind: 'episode', tmdb: Number(tmdbEp[1]), ...at }, watched);
      this.touchHome(s.userId);
      return;
    }
    const jfId = episodeId?.startsWith('jfep-') ? episodeId.slice(5) : pid.src === 'jf' ? pid.itemId : (await this.tmdbIndex()).get(`${pid.kind}:${pid.tmdbId}`);
    if (!jfId) {
      if (pid.src === 'tmdb' && pid.kind === 'movie') {
        this.progress.mark(s.userId, { key: movieKey(pid.tmdbId), keys: [movieKey(pid.tmdbId)], kind: 'movie', tmdb: pid.tmdbId }, watched);
        return void this.touchHome(s.userId);
      }
      throw new HttpError(409, 'Only titles in your library can be marked watched');
    }
    await this.jf.setPlayed(s.token, s.userId, jfId, watched);
    this.touchHome(s.userId);
    const it = await this.jf.item(s.token, s.userId, jfId).catch(() => undefined);
    const meta = it && (await this.metaForItem(s, it));
    if (meta) this.progress.mark(s.userId, meta, watched, jfId);
  }

  async collection(s: Session, id: string): Promise<{ id: string; name: string; overview: string; backdrop: TitleSummary['backdrop']; items: TitleSummary[] }> {
    const tm = id.match(/^col-(\d+)$/);
    if (tm) return this.tmdbCollection(s, id, Number(tm[1]));
    const m = id.match(/^col-jf-([0-9a-f]{32})$/i);
    if (!m) throw new HttpError(404, 'Unknown collection');
    const box = await this.jf.item(s.token, s.userId, m[1]);
    const items = await this.jf.items(s.token, s.userId, { kinds: [BaseItemKind.Movie, BaseItemKind.Series], limit: 100, parentId: m[1] });
    return { id, name: box.Name ?? 'Collection', overview: box.Overview ?? '', backdrop: jfImg(box.Id, 'Backdrop', box.BackdropImageTags?.[0], 1920) ?? { kind: 'proc', seed: id, label: box.Name ?? '', variant: 'backdrop' }, items: await this.kidsSafe(s, this.nasTruth(items.map(fromJellyfin), 'mark')) };
  }

  /**
   * A TMDB collection ("Part of the Spider-Man (MCU) Collection"): every part TMDB lists, oldest first, each with its
   * real availability (on the NAS / findable / coming soon). Seerr's collection read carries mediaInfo for each part.
   */
  private async tmdbCollection(s: Session, id: string, tmdbId: number) {
    if (!this.seerr) throw this.notSetUp('titles', 'Seerr', 'SEERR_URL and SEERR_API_KEY');
    const c = await this.cs!.collection(tmdbId, s.seerrUserId).catch(() => { throw new HttpError(404, 'Unknown collection'); });
    const [idx, truth] = await Promise.all([this.tmdbIndex(), this.truth.index().catch(() => null)]);
    // release order; undated (announced) parts last
    const parts = (c.parts ?? []).filter((p) => !p.adult).sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999')).map((p) => this.truthify(fromSeerr({ ...p, mediaType: 'movie' }, idx.lib(`movie:${p.id}`)), truth));
    const items = await this.kidsSafe(s, parts);
    return { id, name: c.name, overview: c.overview ?? '', backdrop: tmdbImg('w1280', c.backdropPath) ?? items[0]?.backdrop ?? { kind: 'proc' as const, seed: id, label: c.name, variant: 'backdrop' as const }, items };
  }

  /** Library titles for the instant typeahead (cached 10 min). */
  async typeaheadIndex(s: Session): Promise<IndexEntry[]> {
    return this.cache.get(`index:${s.userId}`, 10 * 60_000, async () => {
      const items = await this.jf.items(s.token, s.userId, { limit: 5000, sortBy: [] });
      // kids: only titles with a known certification within the ceiling (Jellyfin lets unrated items through)
      const ok = new Set(this.nasTruth(items.map(fromJellyfin), 'drop').map((t) => t.id));
      return items.filter((i) => ok.has(fromJellyfin(i).id) && (!s.profile.isKids || allowedForProfile(fromJellyfin(i), s.profile))).map((i) => {
        const t = fromJellyfin(i);
        return { id: t.id, label: t.title, kind: t.kind, sub: String(t.year || ''), ready: true, weight: Math.round((t.score ?? 5) * 50) };
      });
    });
  }

  // ---------- remote control & handoff (Jellyfin sessions) ----------
  async remoteDevices(s: Session): Promise<RemoteDevice[]> {
    const list = await this.jf.sessions(s.token, s.userId);
    return list
      .filter((x) => x.Id && x.SupportsRemoteControl !== false)
      .map((x) => ({
        id: x.Id!, name: x.DeviceName ?? 'Device', client: x.Client ?? '', isSelf: x.DeviceId === s.deviceId,
        lossless: /android ?tv|shield|kodi/i.test(`${x.Client} ${x.DeviceName}`), nowPlaying: x.NowPlayingItem?.Name ?? undefined, supportsRemoteControl: x.SupportsRemoteControl ?? true,
      }));
  }

  /** security review 2026-10: only a session Jellyfin lists as controllable by this profile (not any session id) */
  private async assertControllable(s: Session, deviceId: string): Promise<void> {
    const list = await this.jf.sessions(s.token, s.userId);
    if (!list.some((x) => x.Id === deviceId)) throw new HttpError(404, 'That device isn’t available to this profile');
  }

  async remoteCommand(s: Session, deviceId: string, command: RemoteCommand, seekSec?: number): Promise<void> {
    await this.assertControllable(s, deviceId);
    await this.jf.remoteCommand(s.token, deviceId, command, seekSec);
  }

  async handoff(s: Session, deviceId: string, titleId: string, o: { episodeId?: string; startSec?: number } = {}): Promise<void> {
    const itemId = o.episodeId?.startsWith('jfep-') ? o.episodeId.slice(5) : (await this.itemFor(s, titleId)).itemId;
    if (!itemId) throw new HttpError(409, 'Not in your library yet');
    await this.assertControllable(s, deviceId);
    const it = await this.jf.item(s.token, s.userId, itemId);
    if (s.profile.isKids) await this.assertKidsPlayable(s, it);
    await this.jf.remotePlay(s.token, deviceId, itemId, o.startSec, this.sourceFor(it));
  }

  // ---------- Watch Together (Jellyfin SyncPlay) ----------
  /**
   * Security review 2026-10: Jellyfin's SyncPlay groups are server-wide — every user sees and may join every group.
   * Here a profile sees (and joins) the groups of its own circle: the household (profiles the admin made) or, for a
   * profile created from an invite, the people who came in on that same invite. The admin sees every group.
   * WATCH_TOGETHER_SCOPE=all restores Jellyfin's behaviour.
   */
  private async visibleGroups(s: Session): Promise<WatchGroup[]> {
    const groups = (await this.jf.syncPlay(s.token).syncPlayGetGroups()).data.map(groupFrom);
    if (s.profile.isAdmin || process.env.WATCH_TOGETHER_SCOPE === 'all') return groups;
    const users = await this.jf.listUsers().catch(() => []);
    const circleOf = (id: string | undefined) => {
      const inv = id ? this.state.meta(id)?.inviteId : undefined;
      return inv ? `invite:${inv}` : 'home';
    };
    const byName = new Map(users.map((u) => [(u.Name ?? '').toLowerCase(), u.Id ?? undefined]));
    const mine = circleOf(s.userId);
    return groups.filter((g) => g.participants.some((n) => n.toLowerCase() === s.profile.name.toLowerCase() || (byName.has(n.toLowerCase()) && circleOf(byName.get(n.toLowerCase())) === mine)));
  }
  /** this profile is in that group (only a member hands out links to it) */
  async syncMember(s: Session, groupId: string): Promise<boolean> {
    const g = (await this.jf.syncPlay(s.token).syncPlayGetGroups()).data.map(groupFrom).find((x) => x.id === groupId);
    const me = [s.username, s.profile.name].filter(Boolean).map((n) => n.toLowerCase());
    return !!g && g.participants.some((p) => me.includes(p.toLowerCase()));
  }
  async syncGroupExists(s: Session, groupId: string): Promise<boolean> {
    return (await this.jf.syncPlay(s.token).syncPlayGetGroups()).data.some((g) => g.GroupId === groupId);
  }
  async syncList(s: Session): Promise<WatchGroup[]> {
    return this.visibleGroups(s);
  }
  async syncCreate(s: Session, name: string): Promise<WatchGroup> {
    const api = this.jf.syncPlay(s.token);
    const g = (await api.syncPlayCreateGroup({ newGroupRequestDto: { GroupName: name } })).data as unknown;
    if (g && typeof g === 'object' && (g as { GroupId?: string }).GroupId) return groupFrom(g as Parameters<typeof groupFrom>[0]);
    // Jellyfin before 10.9 answers 204 No Content: the new group is the one with this name that we are in
    const named = (await api.syncPlayGetGroups()).data.map(groupFrom).filter((x) => x.id && x.name === name);
    const me = [s.username, s.profile.name].filter(Boolean);
    const mine = named.find((x) => x.participants.some((p) => me.includes(p))) ?? named[named.length - 1];
    if (!mine) throw new HttpError(502, 'Jellyfin created the watch party but doesn’t list it — try again');
    return mine;
  }
  /** `viaLink`: the session opened a signed watch-party link to this group (security/guest.ts), so its circle doesn't matter */
  async syncJoin(s: Session, groupId: string, viaLink = false): Promise<void> {
    if (!viaLink && !s.profile.isAdmin && process.env.WATCH_TOGETHER_SCOPE !== 'all' && !(await this.visibleGroups(s)).some((g) => g.id === groupId)) throw new HttpError(404, 'That Watch Together group isn’t available to this profile');
    await this.jf.syncPlay(s.token).syncPlayJoinGroup({ joinGroupRequestDto: { GroupId: groupId } });
  }
  async syncCommand(s: Session, cmd: 'pause' | 'unpause' | 'seek' | 'leave' | 'queue' | 'ready' | 'buffering', o: { positionSec?: number; itemId?: string; isPlaying?: boolean; playlistItemId?: string } = {}): Promise<void> {
    const api = this.jf.syncPlay(s.token);
    const ticks = Math.round((o.positionSec ?? 0) * 10_000_000);
    // SyncPlay readiness: the group waits (after a seek, a join, a stall) until every member says Ready
    if (cmd === 'ready' || cmd === 'buffering') {
      const dto = { When: new Date().toISOString(), PositionTicks: ticks, IsPlaying: !!o.isPlaying, ...(o.playlistItemId ? { PlaylistItemId: o.playlistItemId } : {}) };
      if (cmd === 'ready') await api.syncPlayReady({ readyRequestDto: dto });
      else await api.syncPlayBuffering({ bufferRequestDto: dto });
      return;
    }
    if (cmd === 'pause') await api.syncPlayPause();
    else if (cmd === 'unpause') await api.syncPlayUnpause();
    else if (cmd === 'leave') await api.syncPlayLeaveGroup();
    else if (cmd === 'seek') await api.syncPlaySeek({ seekRequestDto: { PositionTicks: ticks } });
    else await api.syncPlaySetNewQueue({ playRequestDto: { PlayingQueue: [o.itemId!], PlayingItemPosition: 0, StartPositionTicks: ticks } });
  }

  /** ledger meta for a Jellyfin item (episodes need their series' provider ids) */
  async metaForItem(s: Session, it: BaseItemDto): Promise<PlayMeta | null> {
    const c = it.Id ? this.cuts?.byItem(it.Id) : undefined;
    if (c) return this.cutMeta(c.tmdbId, c.cut, await this.cutName(s, { base: '', tmdbId: c.tmdbId, cut: c.cut }), ticksToSec(it.RunTimeTicks) || undefined);
    if (!(await this.jf.inCatalog(it))) return null;
    if (it.Type === BaseItemKind.Episode && it.SeriesId) {
      const series = await this.jf.item(s.token, s.userId, it.SeriesId).catch(() => undefined);
      return this.progress.metaFor(it, series);
    }
    return this.progress.metaFor(it);
  }

  /**
   * Continue Watching / Up Next entries that only the ledger knows: titles evicted from the NAS (or not re-imported
   * yet) that this profile was in the middle of, and the next episode of series whose last episode they finished.
   */
  async ledgerUpNext(s: Session, alreadyShown: string[], _deadline?: number, _onPartial?: () => void): Promise<{ inProgress: { title: TitleSummary; episode?: Episode; progress: number; positionSec?: number; lastPlayed: string }[]; next: { title: TitleSummary; episode: Episode; fresh?: boolean; lastPlayed?: string }[]; nextMovies?: { title: TitleSummary; collection: string }[]; knownShows?: string[] }> {
    const empty = { inProgress: [], next: [], nextMovies: [], knownShows: [] };
    if (!this.cs) return empty;
    const idx = await this.tmdbIndex();
    // the ledger is authoritative for what it knows: a show Jellyfin's resume list also carries is still built here (the row dedupes by title and the newer play wins)
    void alreadyShown;
    const inProgress: { title: TitleSummary; episode?: Episode; progress: number; positionSec?: number; lastPlayed: string }[] = [];
    const next: { title: TitleSummary; episode: Episode; fresh?: boolean; lastPlayed?: string }[] = [];
    const titleOf = async (r: LedgerRow): Promise<{ t: TitleSummary; seasons?: SeerrTvDetails['seasons'] } | null> => {
      // another version of a film, part-way: the film's own tile, which carries on in that version
      const cut = parseCutKey(r.key);
      const tmdb = r.tmdb ?? cut?.tmdb;
      if (!tmdb || (cut && s.profile.isKids)) return null;
      const kind = r.kind === 'movie' ? 'movie' : 'tv';
      const d = await (kind === 'movie' ? this.cs!.movie(tmdb, s.seerrUserId) : this.cs!.tv(tmdb, s.seerrUserId)).catch(() => null);
      if (!d) return null;
      const t = fromSeerr({ ...(d as object), id: tmdb, mediaType: kind, genreIds: d.genres?.map((g) => g.id) } as SeerrMovieResult | SeerrTvResult, idx.lib(`${kind}:${tmdb}`));
      return { t: { ...t, ...(cut ? { cut: cut.cut } : {}), runtimeMin: cut && r.durationSec ? Math.round(r.durationSec / 60) : 'runtime' in d ? d.runtime : (d as SeerrTvDetails).episodeRunTime?.[0] }, seasons: 'seasons' in d ? (d as SeerrTvDetails).seasons : undefined };
    };
    const epStub = (t: TitleSummary, tmdb: number, season: number, episode: number, r?: LedgerRow): Episode => ({
      id: `tmdbep-${tmdb}-${season}-${episode}`, showId: t.id, season, number: episode, title: r?.episodeTitle ?? `Episode ${episode}`, overview: '', runtimeMin: Math.round((r?.durationSec ?? (t.runtimeMin ?? 0) * 60) / 60),
      still: t.backdrop, availability: idx.has(`tv:${tmdb}`) ? { state: 'ready' } : { state: 'ondemand' },
      user: r ? { progress: rowProgress(r), positionSec: r.positionSec, played: r.played } : undefined,
    });
    // what each show offers comes from its MOST RECENTLY played episode (progress.showPlaces): part-way = resume it; finished = the one after it
    // (resolveNext below); never "the highest episode played or downloaded". Films in progress join the resume list.
    const places = this.progress.showPlaces(s.userId);
    // the ledger holds the library's numbers, the tiles and their ids TMDB's
    const at = (r: LedgerRow): EpPair => this.order.toTmdb(r.tmdb!, { season: r.season!, episode: r.episode! });
    const rows = [...this.progress.continueRows(s.userId).filter((r) => r.kind === 'movie'), ...places.filter((p) => p.kind === 'resume').map((p) => p.row)].sort((a, b) => rowActivity(b) - rowActivity(a)).slice(0, 60);
    const firsts = rows;
    const nextRows = places.flatMap((p) => (p.kind === 'next' ? [{ last: p.row, season: p.season, episode: p.episode, at: p.at, again: false }] : p.kind === 'again' ? [{ last: p.row, season: p.row.season!, episode: p.row.episode!, at: p.at, again: true }] : [])).slice(0, 60);
    const [details, nextDetails] = await Promise.all([Promise.all(firsts.map((r) => titleOf(r))), Promise.all(nextRows.map((n) => titleOf(n.last)))]);
    for (const [i, r] of firsts.entries()) {
      const x = details[i];
      if (!x) continue;
      const t = { ...x.t, user: { ...x.t.user, progress: rowProgress(r), positionSec: r.positionSec } };
      inProgress.push({ title: t, episode: r.kind === 'episode' ? epStub(t, r.tmdb!, at(r).season, at(r).episode, r) : undefined, progress: rowProgress(r), positionSec: r.positionSec, lastPlayed: new Date(rowActivity(r)).toISOString() });
    }
    for (const [i, n] of nextRows.entries()) {
      const x = nextDetails[i];
      // on the NAS too: Jellyfin's own Next Up only knows what Jellyfin saw played, a show watched through the stream was missing from Up Next (the title dedupe keeps Jellyfin's entry when both have it)
      if (!x) continue;
      // the same rule the player uses for "Next" (shared/next-episode.ts): season rollover, a finished series, an episode that has not aired,
      // a special (season 0) which never rolls into season 1. This used to be a second copy of the rule that disagreed with it
      // (it rolled a finished special into S1E1 and showed an unprobed episode when TMDB's season call failed).
      // just started (< 5 %, nothing to resume): the same episode again, no "next" to work out
      if (n.again) {
        next.push({ title: x.t, episode: epStub(x.t, n.last.tmdb!, at(n.last).season, at(n.last).episode, n.last), lastPlayed: new Date(n.at).toISOString() });
        continue;
      }
      const cur = this.order.toTmdb(n.last.tmdb!, { season: n.last.season ?? n.season, episode: n.last.episode ?? n.episode - 1 });
      const r = await resolveNext(
        cur,
        (x.seasons ?? []).map((q) => ({ seasonNumber: q.seasonNumber, episodeCount: (q as { episodeCount?: number }).episodeCount })),
        (sn) => this.cs!.season(n.last.tmdb!, sn, s.seerrUserId).then((sd) => (sd.episodes ?? []).map((e) => ({ episodeNumber: e.episodeNumber, airDate: e.airDate, name: e.name, stillPath: e.stillPath }))).catch(() => null),
        Date.now(),
      );
      // finale / not aired / special: nothing is Up Next. TMDB unreachable: nothing either (an unverified episode could be unaired)
      if (!r || r.kind !== 'episode') continue;
      const season = r.season;
      const episode = r.episode;
      const airDate: string | undefined = r.airDate;
      const fresh = !!airDate && Date.now() - Date.parse(airDate) < 21 * 86_400_000;
      next.push({ title: x.t, episode: { ...epStub(x.t, n.last.tmdb!, season, episode), ...(airDate ? { airDate } : {}) }, lastPlayed: new Date(n.at).toISOString(), ...(fresh ? { fresh: true } : {}) });
    }
    // films: when a film of a series has been finished, the next part (by release date) is Up Next too
    const nextMovies: { title: TitleSummary; collection: string }[] = [];
    const doneMovies = this.progress.recentRows(s.userId, { limit: 20, sinceDays: 90, honorClear: false }).filter((r) => r.kind === 'movie' && r.played && r.tmdb).slice(0, 8);
    const startedTmdb = this.progress.startedMovies(s.userId);
    const seenCol = new Set<number>();
    await Promise.all(doneMovies.map(async (r) => {
      try {
        const d = await this.cs!.movie(r.tmdb!, s.seerrUserId);
        const col = (d as { collection?: { id: number; name: string } | null }).collection;
        if (!col || seenCol.has(col.id)) return;
        seenCol.add(col.id);
        const c = await this.cs!.collection(col.id, s.seerrUserId);
        const parts = (c.parts ?? []).filter((x) => x.releaseDate).sort((a, b) => (a.releaseDate ?? '').localeCompare(b.releaseDate ?? ''));
        const at = parts.findIndex((x) => x.id === r.tmdb);
        const nxt = parts.slice(at + 1).find((x) => x.releaseDate! <= new Date().toISOString().slice(0, 10) && !startedTmdb.has(x.id));
        if (at < 0 || !nxt) return;
        nextMovies.push({ title: fromSeerr({ ...(nxt as object), mediaType: 'movie' } as SeerrMovieResult, idx.lib(`movie:${nxt.id}`)), collection: col.name.replace(/\s*(Collection|Saga)$/i, '') });
      } catch { /* no sequel info: nothing added */ }
    }));
    // Up Next tiles show the EPISODE's own frame (TMDB still), never the series art: epStub starts from the backdrop, and each episode is patched
    // with its still when the season is known (a season is read once per call; failure keeps the backdrop, the landscape fallback, never the poster)
    const seasonStills = new Map<string, Promise<Map<number, string | null>>>();
    const stillsOf = (tmdb: number, season: number): Promise<Map<number, string | null>> => {
      const k = `${tmdb}:${season}`;
      if (!seasonStills.has(k)) seasonStills.set(k, this.cs!.season(tmdb, season, s.seerrUserId).then((sd) => new Map((sd.episodes ?? []).map((e) => [e.episodeNumber, e.stillPath ?? null] as [number, string | null]))).catch(() => new Map<number, string | null>()));
      return seasonStills.get(k)!;
    };
    const withStill = async <T extends { episode?: Episode }>(x: T): Promise<T> => {
      const ep = x.episode;
      const m = ep && /^tmdbep-(\d+)-(\d+)-(\d+)$/.exec(ep.id);
      if (!ep || !m) return x;
      const path = (await stillsOf(Number(m[1]), Number(m[2]))).get(Number(m[3]));
      const img = path ? tmdbImg('w500', path) : undefined;
      if (img) x.episode = { ...ep, still: img };
      return x;
    };
    await Promise.all([...inProgress, ...next].map(withStill));
    return { inProgress, next, nextMovies, knownShows: this.progress.knownShows(s.userId) };
  }

  private logoKey(t: TitleSummary): string | undefined {
    return t.tmdbId ? `tmdb-${t.kind === 'show' ? 'tv' : 'movie'}-${t.tmdbId}` : undefined;
  }
  /** attach the title's logo art when we know it (and queue the lookup when we don't) */
  withLogo<T extends TitleSummary>(t: T): T {
    const k = this.logoKey(t);
    if (!k) return t;
    let out = t;
    if (!t.logo) {
      const logo = this.logos.peek(k);
      if (logo) out = { ...out, logo };
    }
    return this.withBackdrop(out, true);
  }
  /**
   * The same backdrop rule on the carousel, the rows and the page (see pickBackdrop), known once the title's art list has been read.
   * Whatever the summary came with (TMDB's default, the library's own Jellyfin backdrop, a drawn placeholder): the title page
   * replaces any of them with the pick, so the rows must too, or Home and the page show two different pictures of one film.
   */
  private withBackdrop<T extends TitleSummary>(t: T, queue: boolean): T {
    const k = this.logoKey(t);
    if (!k) return t;
    const raw = t.backdrop.kind === 'url' ? decodeURIComponent(t.backdrop.url) : '';
    const cur = /tmdb:[^:]+:(\/[A-Za-z0-9_-]+\.(?:jpg|png|webp))/.exec(raw)?.[1];
    // only a title-level picture is swapped: an episode still or a thumb (Continue Watching's episode tiles) stays what it is
    const titleArt = t.backdrop.kind === 'proc' || !!cur || /(^|[?&]src=)jf:[^:]+:Backdrop:/.test(raw);
    if (!titleArt) return t;
    const bd = this.logos.peekBackdrop(k, cur, 'w1280', queue);
    return bd ? { ...t, backdrop: bd } : t;
  }

  // ---------- round 9: availability from the truth ----------
  /** a title's Preparing that Radarr / Sonarr no longer back becomes "Get" (uses the last index; never waits) */
  private truthify<T extends TitleSummary>(t: T, idx = this.truth.peek()): T {
    if (!t.tmdbId) return t;
    let out = t;
    if (t.availability.state === 'preparing' || t.availability.state === 'requested') {
      const av = this.truth.correct(idx, t.kind === 'show' ? 'tv' : 'movie', t.tmdbId, t.availability);
      if (av !== t.availability) out = { ...t, availability: av };
    }
    return this.releaseGate(out, idx);
  }

  /**
   * "In your library" = in the library index (Jellyfin minus ghosts Radarr / Sonarr no longer have a file for, minus files
   * missing on disk). A title read straight from Jellyfin (Ready to play, genre pages, My List favourites, similar, typeahead)
   * that the index does not hold is a ghost: `drop` removes it from library-only lists, `mark` shows it as on demand (its tmdb
   * page then reads the index too). Before the first index build nothing is known and everything passes.
   */
  private nasTruth<T extends TitleSummary>(items: T[], mode: 'drop' | 'mark'): T[] {
    const map = this.indexMap;
    if (!map) return items;
    const ghost = (t: T) => !!t.tmdbId && (t.availability.state === 'ready' || t.availability.state === 'partial') && !map.has(`${t.kind === 'show' ? 'tv' : 'movie'}:${t.tmdbId}`);
    if (!items.some(ghost)) return items;
    if (mode === 'drop') return items.filter((t) => !ghost(t));
    return items.map((t) => (ghost(t) ? { ...t, availability: { state: 'ondemand' as const }, jellyfinId: undefined, badges: undefined } : t));
  }

  /**
   * "Not released yet": the full verdict wins over TMDB's bare date where Radarr knows the movie or its page was opened before (dates
   * already held: no extra call); on the NAS never gated. Identity-preserving when nothing changes.
   */
  private releaseGate<T extends TitleSummary>(t: T, idx: TruthIndex | null): T {
    const onNas = t.availability.state === 'ready' || t.availability.state === 'partial';
    if (onNas) return t.unreleased ? ((({ unreleased: _u, ...rest }) => rest)(t) as T) : t;
    if (t.kind !== 'movie' || !t.tmdbId) return t;
    const dates = this.truth.releaseDates(idx, t.tmdbId);
    if (!dates && !this.releases.knows(t.tmdbId)) return t;
    const g = this.releases.film(t.tmdbId, dates);
    if (g.uncertain || g.rule === 'asked') {
      const { unreleased: u, ...rest } = t;
      const listed = g.listed ?? u?.until;
      return { ...rest, ...(listed ? { listed } : {}) } as T;
    }
    const u = unreleasedFrom(g);
    if (!u) return t.unreleased ? ((({ unreleased: _u, ...rest }) => rest)(t) as T) : t;
    return t.unreleased && t.unreleased.until === u.until && t.unreleased.label === u.label ? t : { ...t, unreleased: u };
  }

  /** a title's arr state changed (removed, unmonitored, queue item deleted, or fetching again): drop what showed it */
  private onTruthChange(keys: string[]): void {
    // titles arrived on / left the NAS: the search index of the library is rebuilt on the next search
    this.searchSvc?.invalidateLibrary();
    for (const k of keys) {
      const [kind, id] = k.split(':');
      this.cache.invalidate(`seerr:${kind}:[${id},`);
    }
    this.cache.invalidate('seerrreq:');
    for (const key of this.pageSnapKeys()) this.pageSnaps.invalidate(key, false);
    for (const [key, sess] of this.snapSessions) if (key.startsWith('home:')) this.touchHome(sess.userId);
  }

  /**
   * The janitor removed these titles' files ("movie:123", "tv:456"): forget the TMDB index, the cached Seerr details
   * and the pages that showed them, so the next read sees them "On demand".
   */
  afterLibraryRemoval(keys: string[]): void {
    this.index = null;
    // the head store's bytes of what left go now (a few seconds later: the arr's delete reaches the library folder first)
    setTimeout(() => void this.heads?.dropGone().catch(() => 0), 5000).unref?.();
    this.onTruthChange(keys);
    void this.truth.index(true).catch(() => null);
  }

  private pageSnapKeys(): string[] {
    return this.pageSnaps.keys();
  }

  /** rebuild the truth index every ARR_TRUTH_SEC while anyone used the app in the last 10 min */
  private truthTimer: ReturnType<typeof setInterval> | null = null;
  startTruth(): void {
    if (!this.truth.enabled || this.truthTimer) return;
    this.truthTimer = setInterval(() => {
      const active = [...this.sessions.values()].some((x) => Date.now() - (x.lastSeen ?? 0) < 10 * 60_000);
      if (active) void this.truth.index().catch(() => null);
    }, envNum(process.env, 'ARR_TRUTH_SEC', 30) * 1000);
    this.truthTimer.unref?.();
    void this.truth.index().catch(() => null);
  }

  // ---------- round 9: one episode at a time ----------
  /** TVDB id of a TMDB show (Seerr's TV detail, cached) */
  private async tvdbFor(s: Session, tmdbId: number): Promise<number | undefined> {
    if (!this.cs) return undefined;
    const d = await this.cs.tv(tmdbId, s.seerrUserId).catch(() => null);
    return d?.externalIds?.tvdbId ?? undefined;
  }

  /** the episodes whose TMDB numbers are not the library's (pipeline/episode-order.ts) */
  readonly order: EpisodeOrder;

  private tvDetails(s: Session, tmdbId: number): Promise<SeerrTvDetails | null> {
    return this.cache.get(`tmdb:tv:${tmdbId}`, 30 * 60_000, () => this.cs!.tv(tmdbId, s.seerrUserId)).catch(() => null);
  }
  private seasonOf(s: Session, tmdbId: number, season: number): Promise<SeerrSeason | null> {
    return this.cache.get(`tmdb:tv:${tmdbId}:s${season}`, 30 * 60_000, () => this.cs!.season(tmdbId, season, s.seerrUserId)).catch(() => null);
  }

  /** where an episode stands in TMDB's order (specials have no place); the season's own list is read only when its numbers may run on */
  private async placeFor(s: Session, tmdbId: number, season: number, episode: number): Promise<TmdbPlace | undefined> {
    if (!this.cs || season < 1) return undefined;
    const sizes = (await this.tvDetails(s, tmdbId))?.seasons;
    if (!sizes?.length) return undefined;
    const list = mayRun(sizes, season, episode) ? (await this.seasonOf(s, tmdbId, season))?.episodes : undefined;
    return tmdbPlace(sizes, season, episode, list?.length ? Math.min(...list.map((e) => e.episodeNumber)) : undefined);
  }

  /** the library's numbers for an episode the app names in TMDB's; the same numbers when nothing says otherwise */
  private async libraryPair(s: Session, tmdbId: number, p: EpPair): Promise<EpPair> {
    if (p.season < 1 || this.order.knows(tmdbId, p) || !this.episodes.enabled) return this.order.toLibrary(tmdbId, p);
    const place = await this.placeFor(s, tmdbId, p.season, p.episode);
    if (!place) return p;
    const tvdb = await this.tvdbFor(s, tmdbId);
    const states = tvdb ? await this.cache.get(`sonarr:eps:${tvdb}`, 5000, () => this.episodes.episodeStates(tvdb)).catch(() => null) : null;
    const hit = states && resolveEpisode([...new Set([...states.values()].map((x) => x.ep))], p.season, p.episode, [...states.keys()].some((k) => k.startsWith('abs:')), place);
    if (!hit) return p;
    const library = { season: hit.seasonNumber, episode: hit.episodeNumber };
    this.order.learn(tmdbId, [{ tmdb: p, library }]);
    return library;
  }

  /** the library's copy of an episode the app names in TMDB's numbers */
  private async libraryEpisode(s: Session, tmdbId: number, seriesId: string, p: EpPair): Promise<BaseItemDto | undefined> {
    const at = await this.libraryPair(s, tmdbId, p);
    return this.jf.episodeBySE(s.token, s.userId, seriesId, at.season, at.episode);
  }

  /** Sonarr's per-episode state for a show ("s:e" → get / searching / importing); null without Sonarr or in time */
  private async episodeStates(s: Session, tmdbId: number): Promise<Map<string, { state: EpisodeState; ep?: SonarrEpisode }> | null> {
    // episodes the verification gate holds back read as "Get" (like a ghost: the file is not shown until it is cleared or replaced)
    const held = this.availabilityGate?.blockedEpisodes(tmdbId);
    const withHeld = (st: Map<string, { state: EpisodeState; ep?: SonarrEpisode }> | null) => {
      if (!held?.size) return st;
      const m = new Map(st ?? []);
      for (const k of held) m.set(k, { state: 'get' });
      return m;
    };
    if (!this.episodes.enabled) return withHeld(null);
    const run = async () => {
      const tvdb = await this.tvdbFor(s, tmdbId);
      return tvdb ? await this.cache.get(`sonarr:eps:${tvdb}`, 5000, () => this.episodes.episodeStates(tvdb)) : null;
    };
    return withHeld(await withTimeout(run().catch(() => null), 1500, null));
  }

  /** a NAS show's seasons plus TMDB's episodes that aren't on the NAS — aired ones are on demand, the rest show when they come out (tmdbep ids) */
  private async withMissingEpisodes(s: Session, tmdbId: number, showId: string, seasons: Season[], states: Map<string, { state: EpisodeState; ep?: SonarrEpisode }> | null): Promise<Season[]> {
    if (!this.cs) return seasons;
    // TMDB (through Seerr) is slow cold and the answer barely changes: cached, so a title page is complete the second time even if the first one timed out
    const d = await this.cache.get(`tmdb:tv:${tmdbId}`, 30 * 60_000, () => this.cs!.tv(tmdbId, s.seerrUserId)).catch(() => null);
    if (!d?.seasons?.length) return seasons;
    const wanted = d.seasons.filter((x) => x.seasonNumber > 0).slice(0, 30);
    const full = await Promise.all(wanted.map((x) => this.cache.get(`tmdb:tv:${tmdbId}:s${x.seasonNumber}`, 30 * 60_000, () => this.cs!.season(tmdbId, x.seasonNumber, s.seerrUserId)).catch(() => x)));
    // shows TMDB numbers its own way (long anime): learn which of its episodes is which in the library, then list the library's under TMDB's numbers
    this.learnOrder(tmdbId, d.seasons, full, states);
    const listed = this.inTmdbOrder(tmdbId, seasons);
    const have = new Set(listed.flatMap((q) => q.episodes.map((e) => `${e.season}:${e.number}`)));
    const out = new Map(listed.map((q) => [q.number, { ...q, episodes: [...q.episodes] }]));
    const libraryKey = (e: { seasonNumber: number; episodeNumber: number }): string => {
      const at = this.order.toLibrary(tmdbId, { season: e.seasonNumber, episode: e.episodeNumber });
      return `${at.season}:${at.episode}`;
    };
    for (const x of full) {
      const missing = (x.episodes ?? []).filter((e) => !have.has(`${e.seasonNumber}:${e.episodeNumber}`) && !!e.airDate);
      if (!missing.length) continue;
      const q = out.get(x.seasonNumber) ?? { number: x.seasonNumber, name: x.name ?? `Season ${x.seasonNumber}`, availability: { state: 'ondemand' as const }, episodes: [] };
      for (const e of missing)
        q.episodes.push({
          id: `tmdbep-${tmdbId}-${e.seasonNumber}-${e.episodeNumber}`, showId, season: e.seasonNumber, number: e.episodeNumber, title: e.name, overview: e.overview ?? '',
          runtimeMin: d.episodeRunTime?.[0] ?? 0, still: tmdbImg('w500', e.stillPath) ?? { kind: 'proc', seed: `${showId}-${e.id}`, label: e.name, variant: 'still' },
          availability: episodeAvailability(states?.get(libraryKey(e))?.state, { state: 'ondemand' }), airDate: e.airDate ?? undefined,
        });
      q.episodes.sort((a, b) => a.number - b.number);
      if (q.availability.state === 'ready' && q.episodes.some((e) => e.availability.state !== 'ready')) q.availability = { state: 'partial' };
      out.set(x.seasonNumber, q);
    }
    return [...out.values()].sort((a, b) => a.number - b.number);
  }

  /** which episode of TMDB's list is which in Sonarr's, for the whole show */
  private learnOrder(tmdbId: number, sizes: SeerrSeason[], lists: SeerrSeason[], states: Map<string, { state: EpisodeState; ep?: SonarrEpisode }> | null): void {
    const rows = [...new Set([...(states?.values() ?? [])].flatMap((v) => (v.ep ? [v.ep] : [])))];
    if (!rows.length) return;
    const anime = [...states!.keys()].some((k) => k.startsWith('abs:'));
    this.order.learn(tmdbId, lists.flatMap((x) => {
      const eps = x.episodes ?? [];
      const first = eps.length ? Math.min(...eps.map((e) => e.episodeNumber)) : undefined;
      return eps.flatMap((e) => {
        const hit = resolveEpisode(rows, e.seasonNumber, e.episodeNumber, anime, tmdbPlace(sizes, e.seasonNumber, e.episodeNumber, first));
        return hit ? [{ tmdb: { season: e.seasonNumber, episode: e.episodeNumber }, library: { season: hit.seasonNumber, episode: hit.episodeNumber } }] : [];
      });
    }));
  }
  /** an episode turned out to have two numbers: read the rest of the show too, so the next one and Continue Watching know theirs */
  private async learnShow(s: Session, tmdbId: number, tvdb: number): Promise<void> {
    const sizes = (await this.tvDetails(s, tmdbId))?.seasons;
    if (!sizes?.length) return;
    const lists = await Promise.all(sizes.filter((x) => x.seasonNumber > 0).slice(0, 30).map(async (x) => (await this.seasonOf(s, tmdbId, x.seasonNumber)) ?? x));
    this.learnOrder(tmdbId, sizes, lists, await this.episodes.episodeStates(tvdb));
  }

  /** the library's episodes under the numbers (and in the seasons) TMDB gives them; a show both number alike comes back as it is */
  private inTmdbOrder(tmdbId: number, seasons: Season[]): Season[] {
    const moved = seasons.flatMap((q) => q.episodes).map((e) => ({ e, at: this.order.toTmdb(tmdbId, { season: e.season, episode: e.number }) }));
    if (moved.every(({ e, at }) => e.season === at.season && e.number === at.episode)) return seasons;
    const out = new Map(seasons.map((q) => [q.number, { ...q, episodes: [] as Episode[] }]));
    for (const { e, at } of moved) {
      const q = out.get(at.season) ?? { number: at.season, name: `Season ${at.season}`, availability: { state: 'ready' as const }, episodes: [] };
      q.episodes.push({ ...e, season: at.season, number: at.episode });
      out.set(at.season, q);
    }
    return [...out.values()].filter((q) => q.episodes.length).map((q) => ({ ...q, episodes: q.episodes.sort((a, b) => a.number - b.number) })).sort((a, b) => a.number - b.number);
  }

  /**
   * Get exactly one episode (an explicit "Get", Play on an episode that isn't on the NAS, or the next-episode
   * pre-warm): Sonarr monitors and searches that episode only. No Seerr request (Seerr always asks for whole
   * seasons); attribution goes to the audit log.
   */
  async getEpisode(s: Session, titleId: string, episodeId: string, reason = 'get', audioLang?: string): Promise<StatusResponse> {
    const once = this.episodeGetOnce.run(`ep|${s.userId}|${titleId}|${episodeId}`, () => this.getEpisodeNow(s, titleId, episodeId, reason, audioLang));
    if (!once.shared) return once.p;
    const first = await once.p;
    // the shared answer is a moment old: report the state as it is now
    return this.episodeStatus(s, titleId, episodeId).catch(() => first);
  }

  private async getEpisodeNow(s: Session, titleId: string, episodeId: string, reason = 'get', audioLang?: string): Promise<StatusResponse> {
    this.findable.hold();
    // a person asking again ("try again" after a not-found) starts a fresh search; the schedule's own retries do not come through here
    if (reason === 'get') {
      this.notFound.forget(`${titleId}|now|${episodeId}`);
      this.warmer.hush(20_000);
    }
    const ep = parseTmdbEpisode(episodeId);
    const pid = parseTitleId(titleId);
    if (!ep || !pid || pid.src !== 'tmdb' || pid.kind !== 'tv' || ep.tmdb !== pid.tmdbId) throw new HttpError(400, 'Not an episode of this show');
    if (!this.episodes.enabled) throw this.notSetUp('shows', 'Sonarr', 'SONARR_URL and SONARR_API_KEY');
    // security review 2026-10: Sonarr is driven with the server's key here (Seerr's quotas don't apply), so the BFF
    // enforces them: kids only within their ceiling,
    // and EPISODE_GET_DAILY episodes per profile per day (default 20; the admin is not limited)
    await this.assertKidsRequestable(s, 'tv', pid.tmdbId);
    this.noteAsker(`tv:${pid.tmdbId}`, s);
    this.watcher?.activate(`tv:${pid.tmdbId}`);
    this.stages.reset(`tv:${pid.tmdbId}`);
    const day = new Date().toISOString().slice(0, 10);
    const budget = Number(process.env.EPISODE_GET_DAILY ?? 20);
    const usedKey = `${s.userId}:${day}`;
    const limited = !s.profile.isAdmin && budget > 0;
    const usedNow = () => Number(this.state.kvAll('epget').find((x) => x.key === usedKey)?.value ?? 0);
    // reserved synchronously (parallel Gets can't all pass the check), given back if Sonarr doesn't take it
    if (limited) {
      const used = usedNow();
      if (used >= budget) throw new HttpError(429, `${s.profile.name} has used today’s ${budget} episode Gets. Try again tomorrow.`, undefined, 'request_budget');
      this.state.kvPut('epget', usedKey, String(used + 1));
      this.state.kvPrune('epget', Date.now() - 3 * 86_400_000);
    }
    const giveBack = () => limited && this.state.kvPut('epget', usedKey, String(Math.max(0, usedNow() - 1)));
    const tvdb = await this.tvdbFor(s, pid.tmdbId).catch((e) => {
      giveBack();
      throw e;
    });
    if (!tvdb) {
      giveBack();
      throw new HttpError(404, 'This show has no TVDB id, so Sonarr can’t find it');
    }
    // out by another source than Sonarr: TMDB's air day has come, or its date can't be trusted (a later episode has aired)
    const air = await withTimeout(this.episodeAirDate(s, ep.tmdb, ep.season, ep.episode), 1500, undefined);
    const own = this.sonarrPair(pid.tmdbId, ep);
    const out = !!air && (Date.parse(air) <= Date.now() || (await this.episodeDoubtful(s, ep.tmdb, ep.season, ep.episode)));
    let r;
    try {
      r = await this.episodes.getEpisode(tvdb, own.season, own.episode, await this.placeFor(s, pid.tmdbId, ep.season, ep.episode), { noteKey: `${titleId}|now|${episodeId}`, asked: { season: ep.season, episode: ep.episode }, audioLang, yours: this.viewerLangs(s.userId), out });
    } catch (e) {
      giveBack();
      const st = (e as { status?: number }).status;
      throw new HttpError(st === 404 || st === 503 ? st : 502, st === 404 || st === 503 ? (e as Error).message : 'Sonarr didn’t take the request. Try again in a moment.');
    }
    // a retry of an episode that is already monitored (the "Not available right now · try again" button) searches again and
    // asks Sonarr for nothing new: it doesn't use up the daily budget
    // not aired yet: no search went out. Remember it (the daily wanted sweeper searches it once it has aired) and don't count it as a Get
    if (r.unreleased) {
      giveBack();
      this.wanted.note({ key: `ep:${r.episodeId}`, kind: 'episode', seriesId: r.seriesId, arrId: r.episodeId, date: r.unreleased.date });
    }
    else if (r.wasMonitored && !r.alreadyHad) giveBack();
    // its day has come but maybe not its hour: searched now, and kept on the wanted list so a copy that lands later today is fetched by itself
    if (r.airsLater) this.wanted.note({ key: `ep:${r.episodeId}`, kind: 'episode', seriesId: r.seriesId, arrId: r.episodeId, searchedAt: Date.now() });
    this.cache.invalidate(`sonarr:eps:${tvdb}`);
    this.order.learn(pid.tmdbId, [{ tmdb: { season: ep.season, episode: ep.episode }, library: { season: r.season, episode: r.episode } }]);
    if (r.season !== ep.season || r.episode !== ep.episode) void this.learnShow(s, pid.tmdbId, tvdb).catch(() => undefined);
    // the search is under way: the status polls that follow must not start a second one (research.ts noteSearched)
    if (r.alreadyHad) { if (this.alreadyHad.size > 500) this.alreadyHad.delete(this.alreadyHad.keys().next().value as string); this.alreadyHad.set(`${ep.tmdb}:${ep.season}:${ep.episode}`, Date.now()); }
    if (!r.alreadyHad && !r.unreleased) this.researcher.noteSearched('episodes', { seriesId: r.seriesId, episodeIds: [r.episodeId] });
    // a copy that fails while this person waits: the next live one is grabbed at once (grab-follow.ts)
    if (!r.alreadyHad && !r.unreleased && this.cfg.keepTag.sonarr) void this.follower.follow({ key: `${titleId}|now|${episodeId}`, kind: 'sonarr', e: this.cfg.keepTag.sonarr, itemId: r.episodeId, label: `${titleId} ${episodeId}` }, Date.now() - 60_000);
    if (r.prefilter && r.prefilter.action !== 'skipped') this.onPrepareNote?.(`${titleId}|now|${episodeId}`, { action: r.prefilter.action, reason: r.prefilter.reason, picked: r.prefilter.picked, droppedGroups: r.prefilter.dropped?.groups, droppedCount: r.prefilter.dropped?.count, considered: r.prefilter.considered, searchMs: r.prefilter.searchMs, grabMs: r.prefilter.grabMs });
    this.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'get.episode', target: episodeId, ok: true, detail: { reason, tvdb, seriesId: r.seriesId, episodeId: r.episodeId, addedSeries: r.added, ...(r.prefilter ? { prefilter: r.prefilter.action } : {}), ...(r.inFlight ? { inFlight: true } : {}) } });
    this.touchHome(s.userId);
    return this.episodeStatus(s, titleId, episodeId);
  }

  /** Prepare / status for one episode: on the NAS → ready; else Sonarr's state for that episode */
  async episodeStatus(s: Session, titleId: string, episodeId: string): Promise<StatusResponse> {
    const ep = parseTmdbEpisode(episodeId);
    if (!ep) throw new HttpError(400, 'Bad episode id');
    const seriesId = (await this.tmdbIndex()).get(`tv:${ep.tmdb}`);
    const at = await this.libraryPair(s, ep.tmdb, ep);
    if (this.proven?.replacing(`tv:${ep.tmdb}:${at.season}:${at.episode}`)) return { titleId, availability: { state: 'preparing', progress: 0.1, note: 'Searching' }, event: { step: 'searching', progress: 0.18, message: 'Finding a replacement source' } };
    if (seriesId) {
      const it = await this.jf.episodeBySE(s.token, s.userId, seriesId, at.season, at.episode).catch(() => undefined);
      if (it?.Id) return { titleId, availability: { state: 'ready' }, event: { step: 'ready', progress: 1, message: 'Ready' }, jellyfinId: seriesId };
    }
    const tvdb = await this.tvdbFor(s, ep.tmdb);
    const states = tvdb && this.episodes.enabled ? await this.episodes.episodeStates(tvdb).catch(() => null) : null;
    const got = states?.get(`${at.season}:${at.episode}`);
    const st = got?.state;
    if (st === 'searching' || st === 'importing') this.stillWaiting(`tv:${ep.tmdb}`, s);
    // sitting in Searching while the page polls: search this one episode again (rate limited, Usenet only)
    if (st === 'searching' && got) this.onNoRelease?.();
    if (st === 'searching' && got) void this.researcher.episodes(got.ep.seriesId, [got.ep.id]).catch(() => undefined);
    // a file Sonarr imported that Jellyfin hasn't scanned yet: scan now
    // a brand-new show: Sonarr has the file and Jellyfin may already list the new series, which the index learns only on its next rebuild
    if (st === 'importing' && !seriesId) {
      const sid = await this.fastSeriesLookup(s, ep.tmdb);
      const it = sid ? await this.jf.episodeBySE(s.token, s.userId, sid, at.season, at.episode).catch(() => undefined) : undefined;
      if (sid && it?.Id) return { titleId, availability: { state: 'ready' }, event: { step: 'ready', progress: 1, message: 'Ready' }, jellyfinId: sid };
    }
    if (st === 'importing') {
      // Sonarr has the file, Jellyfin does not list it: refresh the library now (not behind the 8 s per-show throttle) and say so
      // (reconnecting = Sonarr already held the file when it was asked for, i.e. it was NOT just downloaded)
      const reconnecting = Date.now() - (this.alreadyHad.get(`${ep.tmdb}:${ep.season}:${ep.episode}`) ?? 0) < 10 * 60_000;
      if (seriesId) this.lastSeriesScan.delete(seriesId);
      void this.scanImportedEpisode(seriesId);
      if (reconnecting) {
        void this.triggerScan('tv', 1_500, false).catch(() => undefined);
        const availability = { state: 'preparing' as const, progress: 0.95, note: 'Reconnecting the library' };
        return { titleId, availability, event: { step: 'library', progress: 0.95, message: 'Re-adding it to your library' } };
      }
    }
    const availability = episodeAvailability(st, { state: 'ondemand' });
    return { titleId, availability, event: prepareEventFrom(availability, false) };
  }

  // ---------- round 9: trailers ----------
  /** TMDB trailer per title (null = it has none), from every detail read; 7 days. `src`: whose list it was picked from */
  private trailers = new Map<string, { ref: TrailerRef | null; at: number; src?: 'tmdb' | 'seerr' }>();
  /** Jellyfin items known to have a local trailer */
  private localTrailers = new Set<string>();

  /**
   * Picks and remembers the title's trailer. TMDB's own /videos list (official flag, language, upload date) is the better source; a pick
   * from it is not replaced by one from Seerr's thinner list (Seerr drops those fields), so the trailer a title shows doesn't change with
   * whichever page read the title last.
   */
  private noteTrailer(kind: 'movie' | 'tv', tmdbId: number, videos: TrailerVideo[] | undefined, title?: string, src: 'tmdb' | 'seerr' = 'seerr', lang?: TrailerLang): TrailerRef | null {
    const k = lang ? langKey(kind, tmdbId, lang) : `${kind}:${tmdbId}`;
    const had = this.trailers.get(k);
    if (videos === undefined) return had?.ref ?? null;
    if (src === 'seerr' && had?.src === 'tmdb' && Date.now() - had.at < (had.ref ? 7 * 86_400_000 : 3_600_000)) return had.ref;
    const ref = pickTrailer(videos, title, lang) ?? null;
    if (this.trailers.size >= 20_000) this.trailers.delete(this.trailers.keys().next().value as string);
    this.trailers.set(k, { ref, at: Date.now(), src });
    return ref;
  }

  /** TMDB's own /videos list (every language that matters); undefined without a read token or when TMDB doesn't answer */
  private videoLists = new Map<string, { at: number; ttl: number; p: Promise<TrailerVideo[] | undefined> }>();
  private tmdbVideos(kind: 'movie' | 'tv', id: number): Promise<TrailerVideo[] | undefined> {
    if (!this.cfg.tmdbReadToken) return Promise.resolve(undefined);
    // one ask per title a day (a title page opened again, the trailer route after it); no answer is asked again after 10 minutes
    const k = `${kind}:${id}`;
    const hit = this.videoLists.get(k);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.p;
    const p = this.tmdbVideosFetch(kind, id);
    if (this.videoLists.size >= 5000) this.videoLists.delete(this.videoLists.keys().next().value as string);
    const e = { at: Date.now(), ttl: 86_400_000, p };
    this.videoLists.set(k, e);
    void p.then((r) => { if (!r) e.ttl = 600_000; });
    return p;
  }
  private async tmdbVideosFetch(kind: 'movie' | 'tv', id: number, langs: string[] = ['en', 'null'], season?: number): Promise<TrailerVideo[] | undefined> {
    const token = this.cfg.tmdbReadToken;
    if (!token) return undefined;
    try {
      const r = await fetch(`${this.cfg.tmdbApiBase}/${kind}/${id}${season === undefined ? '' : `/season/${season}`}/videos?include_video_language=${langs.map(encodeURIComponent).join(',')}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return undefined;
      const j = (await r.json()) as { results?: TrailerVideo[] };
      return (j.results ?? []).map((v) => ({ key: v.key, name: v.name, type: v.type, site: v.site, size: v.size, official: v.official, iso_639_1: v.iso_639_1, published_at: v.published_at }));
    } catch {
      return undefined;
    }
  }

  /** the videos TMDB files under each season (0 = specials), one short ask per season a day */
  private seasonLists = new Map<string, { at: number; ttl: number; got?: SeasonVideos[]; p: Promise<SeasonVideos[]> }>();
  private seasonVideosAsk(id: number, numbers: number[], lang?: TrailerLang) {
    const langs = [...new Set(['en', 'null', lang?.want, lang?.original].filter((x): x is string => !!x))];
    const key = `${id}|${langs.join(',')}|${numbers.join(',')}`;
    const hit = this.seasonLists.get(key);
    return { langs, key, hit: hit && Date.now() - hit.at < hit.ttl ? hit : undefined };
  }
  /** what is known without asking: the page's own answer never waits for these, nor competes with them for TMDB (showVideos asks) */
  private seasonVideosKnown(id: number, numbers: number[], lang?: TrailerLang): SeasonVideos[] | undefined {
    return !this.cfg.tmdbReadToken || !numbers.length ? [] : this.seasonVideosAsk(id, numbers, lang).hit?.got;
  }
  private seasonVideos(id: number, numbers: number[], lang?: TrailerLang): Promise<SeasonVideos[]> {
    if (!this.cfg.tmdbReadToken || !numbers.length) return Promise.resolve([]);
    const { langs, key, hit } = this.seasonVideosAsk(id, numbers, lang);
    if (hit) return hit.p;
    let failed = false;
    const p = mapLimit(numbers, 6, async (season) => {
      const videos = await this.tmdbVideosFetch('tv', id, langs, season);
      if (!videos) failed = true;
      return { season, videos: videos ?? [] };
    });
    if (this.seasonLists.size >= 2000) this.seasonLists.delete(this.seasonLists.keys().next().value as string);
    const e: { at: number; ttl: number; got?: SeasonVideos[]; p: Promise<SeasonVideos[]> } = { at: Date.now(), ttl: 86_400_000, p };
    this.seasonLists.set(key, e);
    void p.then((r) => { e.got = r; if (failed) e.ttl = 600_000; });
    return p;
  }

  // ---------- trailer language (Edison, 14 Dec 2026: previews follow the language rule; shared/trailer-lang.ts) ----------
  /** TMDB original_language per title, from every detail read (the language rule needs it before any video list is read) */
  private originals = new Map<string, string>();
  private noteOriginal(kind: 'movie' | 'tv', tmdbId: number, lang: string | undefined | null): void {
    const b = baseLang(lang ?? undefined);
    if (!b) return;
    const k = `${kind}:${tmdbId}`;
    if (this.originals.get(k) === b) return;
    if (this.originals.size >= 50_000) this.originals.delete(this.originals.keys().next().value as string);
    this.originals.set(k, b);
  }
  /** each profile's synced settings, parsed once per change */
  private settingsMemo = new Map<string, { at: number; v: TrailerLangSettings | null }>();
  private langSettings(s: Session): TrailerLangSettings | null {
    const r = this.state.getSettings(s.userId);
    if (!r) return null;
    const m = this.settingsMemo.get(s.userId);
    if (m && m.at === r.at) return m.v;
    let v: TrailerLangSettings | null = null;
    try { v = JSON.parse(r.json) as TrailerLangSettings; } catch { v = null; }
    if (this.settingsMemo.size > 500) this.settingsMemo.clear();
    this.settingsMemo.set(s.userId, { at: r.at, v });
    return v;
  }
  /**
   * The language this profile's preview of a title is picked for, or undefined when the plain pick (English-market main trailer)
   * already is it: an English title watched in English, or a title whose original language isn't known yet.
   */
  private trailerLang(s: Session, kind: 'movie' | 'tv', tmdbId: number, ids: (string | undefined)[], original?: string): TrailerLang | undefined {
    const orig = baseLang(original) ?? this.originals.get(`${kind}:${tmdbId}`);
    const want = resolveWant(trailerWant(this.langSettings(s), [...ids, tmdbTitleId(kind, tmdbId)]), orig);
    if (!want || !orig) return want && want !== 'en' ? { want, ...(orig ? { original: orig } : {}) } : undefined;
    if (want === 'en' && orig === 'en') return undefined;
    return { want, original: orig };
  }
  /** what this profile's preview language for a title is decided by ('orig' or a language), for caches keyed per title */
  trailerLangTag(s: Session, id: string): string {
    return trailerWant(this.langSettings(s), [id]);
  }
  /** TMDB's videos in the wanted and original languages together with the English / untagged list (TMDB cuts long language lists:
   *  measured 14 Dec, past ~5 codes it drops the rest, so the extra languages are a second, short ask); cached a day per language set */
  private tmdbVideosIn(kind: 'movie' | 'tv', id: number, lang: TrailerLang): Promise<TrailerVideo[] | undefined> {
    const extra = [...new Set([lang.want, lang.original].filter((x): x is string => !!x && x !== 'en'))];
    if (!extra.length) return this.tmdbVideos(kind, id);
    const k = `${kind}:${id}|${extra.join(',')}`;
    const hit = this.videoLists.get(k);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.p;
    const p = Promise.all([this.tmdbVideos(kind, id), this.tmdbVideosFetch(kind, id, extra)]).then(([a, b]) => {
      if (!a && !b) return undefined;
      const seen = new Set<string>();
      return [...(b ?? []), ...(a ?? [])].filter((v) => !!v.key && (seen.has(v.key) ? false : (seen.add(v.key), true)));
    });
    if (this.videoLists.size >= 5000) this.videoLists.delete(this.videoLists.keys().next().value as string);
    const e = { at: Date.now(), ttl: 86_400_000, p };
    this.videoLists.set(k, e);
    void p.then((r) => { if (!r) e.ttl = 600_000; });
    return p;
  }
  /**
   * A page's titles with this profile's trailer language: page snapshots are shared by every profile and carry the plain pick, so a
   * title whose preview this profile wants in another language gets that pick when it is known, else none (the app then asks
   * GET /api/trailer on focus, which picks it). Hero titles without one are looked up in the background for the next read.
   */
  private localizeTrailers<T extends { hero: TitleSummary[]; rows: Row[] }>(s: Session, v: T): T {
    if (!this.cfg.tmdbReadToken) return v;
    const missing: TitleSummary[] = [];
    const fix = (t: TitleSummary): TitleSummary => {
      if (!t.trailer || t.trailer.kind !== 'youtube' || !t.tmdbId) return t;
      const kind = t.kind === 'show' ? 'tv' : 'movie';
      if (t.language) this.noteOriginal(kind, t.tmdbId, t.language);
      const tl = this.trailerLang(s, kind, t.tmdbId, [t.id, t.jellyfinId], t.language);
      if (!tl) return t;
      const e = this.trailers.get(langKey(kind, t.tmdbId, tl));
      const ref = e && Date.now() - e.at < (e.ref ? 7 * 86_400_000 : 3_600_000) ? e.ref ?? undefined : undefined;
      if (!ref) missing.push(t);
      const { trailer: _plain, ...rest } = t;
      return ref ? { ...t, trailer: ref } : rest;
    };
    const hero = v.hero.map(fix);
    const rows = v.rows.map((r) => ({ ...r, items: r.items.map((i) => ({ ...i, title: fix(i.title) })) }));
    const heroIds = new Set(v.hero.map((t) => t.id));
    for (const t of missing.filter((x) => heroIds.has(x.id)).slice(0, 8)) void this.trailer(s, t.kind, t.id).catch(() => null);
    return { ...v, hero, rows };
  }

  /** what is known without asking anyone (Home rows / hero): a local trailer first, else TMDB's */
  private knownTrailer(kind: 'movie' | 'tv', tmdbId: number, jellyfinId?: string): TrailerRef | undefined {
    if (jellyfinId && this.localTrailers.has(jellyfinId)) return { kind: 'local', name: 'Trailer' };
    const e = this.trailers.get(`${kind}:${tmdbId}`);
    return e && Date.now() - e.at < (e.ref ? 7 * 86_400_000 : 3_600_000) ? e.ref ?? undefined : undefined;
  }

  /**
   * GET /api/trailer/:kind/:id (on focus dwell): a Jellyfin local trailer when the title is on the NAS and has one,
   * else the TMDB (YouTube) trailer from Seerr's detail — cached 7 days, shared by every profile.
   */
  async trailer(s: Session, kind: string, id: string): Promise<{ trailer: TrailerRef | null }> {
    const pid = parseTitleId(baseTitleId(id));
    if (!pid) throw new HttpError(400, 'Bad title id');
    let tmdb: { kind: 'movie' | 'tv'; id: number } | undefined;
    let jfId: string | undefined;
    if (pid.src === 'jf') jfId = pid.itemId;
    else {
      tmdb = { kind: pid.kind, id: pid.tmdbId };
      jfId = (await this.tmdbIndex()).get(`${pid.kind}:${pid.tmdbId}`);
    }
    let ref: TrailerRef | null = null;
    let cert: string | undefined;
    if (jfId) {
      const it = await this.jf.itemCached(s.token, s.userId, jfId).catch(() => undefined);
      cert = it?.OfficialRating ?? undefined;
      if ((it?.LocalTrailerCount ?? 0) > 0) {
        this.localTrailers.add(jfId);
        ref = { kind: 'local', name: 'Trailer' };
      }
      const t = Number(it?.ProviderIds?.Tmdb);
      if (!tmdb && t) tmdb = { kind: it?.Type === BaseItemKind.Series || kind === 'show' || kind === 'tv' ? 'tv' : 'movie', id: t };
    }
    // this profile's trailer language (needs the title's original language: known from any earlier read, else from the detail below)
    const ids = [id, jfId];
    let tl = tmdb ? this.trailerLang(s, tmdb.kind, tmdb.id, ids) : undefined;
    if (!ref && tmdb && this.seerr && tl) {
      const e = this.trailers.get(langKey(tmdb.kind, tmdb.id, tl));
      if (e && Date.now() - e.at < (e.ref ? 7 * 86_400_000 : 3_600_000)) ref = e.ref;
      else {
        const { kind: k, id: n } = tmdb;
        const sr = this.cs ?? this.seerr!;
        const d = k === 'movie' ? await sr.movie(n) : await sr.tv(n);
        this.noteOriginal(k, n, d.originalLanguage);
        tl = this.trailerLang(s, k, n, ids) ?? tl;
        const title = ('title' in d && d.title) || ('name' in d && d.name) || undefined;
        const lv = await this.tmdbVideosIn(k, n, tl);
        ref = lv?.length ? this.noteTrailer(k, n, lv, title, 'tmdb', tl) : this.noteTrailer(k, n, d.relatedVideos ?? [], title, 'seerr', tl);
      }
    }
    if (!ref && tmdb && this.seerr && !tl && !this.originals.has(`${tmdb.kind}:${tmdb.id}`) && this.cfg.tmdbReadToken) {
      // original language not known yet: read the detail first, so an anime's first preview is already its Japanese one
      const sr = this.cs ?? this.seerr!;
      const d = tmdb.kind === 'movie' ? await sr.movie(tmdb.id).catch(() => undefined) : await sr.tv(tmdb.id).catch(() => undefined);
      this.noteOriginal(tmdb.kind, tmdb.id, d?.originalLanguage);
      const tl2 = this.trailerLang(s, tmdb.kind, tmdb.id, ids);
      if (tl2 && d) {
        const title = ('title' in d && d.title) || ('name' in d && d.name) || undefined;
        const lv = await this.tmdbVideosIn(tmdb.kind, tmdb.id, tl2);
        ref = lv?.length ? this.noteTrailer(tmdb.kind, tmdb.id, lv, title, 'tmdb', tl2) : this.noteTrailer(tmdb.kind, tmdb.id, d.relatedVideos ?? [], title, 'seerr', tl2);
        tl = tl2;
      }
    }
    if (!ref && tmdb && this.seerr && !tl) {
      const known = this.trailers.get(`${tmdb.kind}:${tmdb.id}`);
      // a pick from Seerr's thin list (a Home / detail read) is redone from TMDB's own list when there is a token to ask it
      if (known && Date.now() - known.at < (known.ref ? 7 * 86_400_000 : 3_600_000) && (known.src === 'tmdb' || !this.cfg.tmdbReadToken)) ref = known.ref;
      else {
        const { kind: k, id: n } = tmdb;
        // (noteTrailer keeps a found trailer 7 days and "none yet" only 1 hour: an unreleased film's trailer lands any day)
        // TMDB's own list first (it says which uploads are official, their language and date: the main trailer is picked from that);
        // Seerr's list (no such fields, one language) when there is no TMDB token or TMDB doesn't answer
        const [d, tv] = await Promise.all([k === 'movie' ? this.seerr!.movie(n) : this.seerr!.tv(n), this.tmdbVideos(k, n)]);
        const title = ('title' in d && d.title) || ('name' in d && d.name) || undefined;
        ref = tv?.length && pickTrailer(tv) ? this.noteTrailer(k, n, tv, title, 'tmdb') : this.noteTrailer(k, n, d.relatedVideos ?? tv ?? [], title);
      }
    }
    // a kid only gets trailers of titles their profile may see (known US certification within the ceiling)
    if (ref && s.profile.isKids) {
      if (!cert && tmdb && this.merged) cert = await this.merged.certification(tmdb.kind, tmdb.id).catch(() => '');
      if (!allowedForProfile({ cert }, s.profile)) return { trailer: null };
    }
    return { trailer: ref };
  }

  // ---------- round 9: warming ----------
  private warmTimer: ReturnType<typeof setInterval> | null = null;
  private warmLead: ReturnType<typeof setTimeout> | null = null;
  private persistTimer: ReturnType<typeof setInterval> | null = null;
  /** last catalog warm: when, how long, what it covered (healthz / tests) */
  lastWarm: { at: number; ms: number; pages: number; certs: number; error?: string } | null = null;
  private warming: Promise<void> | null = null;

  /**
   * Fill the shared caches every profile's pages read from, so nobody's first page waits on TMDB: the provider map,
   * Netflix's chart (TSV + title matches), Home for adults and for each kids ceiling, the Movies / Shows pages, every
   * service page, the library index and the kids certifications of everything those pages show. Phased so a person
   * opening Home meanwhile shares the first phase's requests instead of queueing behind service pages.
   */
  warmCatalog(): Promise<void> {
    if (this.warming) return this.warming;
    const t0 = Date.now();
    this.warming = (async () => {
      let pages = 0;
      let certs = 0;
      try {
        this.logos.prune(); // forget expired logo file names (cheap, in memory + one DELETE)
        void this.tmdbIndex().catch(() => undefined);
        if (!this.merged) return;
        const merged = this.merged;
        const providers = await merged.providers().catch(() => null);
        const users = await this.jf.listUsers().catch(() => []);
        const ceilings = [...new Set(users.map((u) => profileFrom(u, this.cfg.kidsMaxCert)).filter((p) => p.isKids).map((p) => p.maxCert ?? 'PG'))];
        const kidsKeys = new Map<string, { kind: 'movie' | 'tv'; tmdbId: number }>();
        const collect = (rows: PageRow<SeerrMedia>[]) => {
          pages++;
          for (const r of rows) for (const m of r.items) if (m.data) kidsKeys.set(`${m.data.mediaType}:${m.data.id}`, { kind: m.data.mediaType === 'tv' ? 'tv' : 'movie', tmdbId: m.data.id });
        };
        const plain = (rows: PageRow<SeerrMedia>[]) => void (pages++, rows);
        // phase 1: Home (adults, every kids ceiling)
        await Promise.all([merged.home({}).then(plain), ...ceilings.map((c) => merged.home({ kids: true, kidsMaxCert: c }).then(collect))].map((p) => p.catch(() => undefined)));
        // phase 2: Movies / Shows (adults + kids) and the kids certifications seen so far
        await Promise.all([
          ...(['movie', 'tv'] as const).map((k) => merged.home({ kind: k }).then(plain)),
          ...ceilings.flatMap((c) => (['movie', 'tv'] as const).map((k) => merged.home({ kids: true, kidsMaxCert: c, kind: k }).then(collect))),
        ].map((p) => p.catch(() => undefined)));
        // phase 3: service pages, two at a time
        const ids = Object.keys(providers ?? {}).filter((id) => (providers as Record<string, number[]>)[id]?.length) as ServiceId[];
        // each service page also for every kids ceiling: a children's service page shows only titles whose certification is known, so those titles' certifications are fetched below too
        for (let i = 0; i < ids.length; i += 2) await Promise.all(ids.slice(i, i + 2).flatMap((id) => [merged.service(id).then(plain), ...ceilings.map((c) => merged.service(id, { kids: true, kidsMaxCert: c }).then(collect))].map((p) => p.catch(() => undefined))));
        if (kidsKeys.size) certs = (await merged.certifications([...kidsKeys.values()], this.speed.warmCertBudgetMs)).size;
        // phase 4a: today's seasonal collections (the Home season tiles and lanes): a cold or just-rolled-over day built them on the first
        // visit, and a slow build hid a holiday tile from whoever came first
        pages += await this.warmSeasonal(ceilings).catch(() => 0);
        // phase 4: the seasonal rows a kids Home shows (December's holiday films...) come from theme searches whose
        // titles need certifications too; without this the first kids Home of the season looked up ~25 of them
        // every profile's Home season rows are kept per profile and day: build them now, so nobody's first Home of the day shows none
        if (this.cfg.jellyfinApiKey) {
          const kidsUsers = new Map<string, UserDto>();
          for (const u of users.slice(0, 30)) kidsUsers.set(u.Id ?? '', u);
          await Promise.all([...kidsUsers.values()].map((u) => this.seasonalRows({ id: `warm-${u.Id}`, token: this.cfg.jellyfinApiKey!, userId: u.Id ?? '', username: u.Name ?? '', profile: profileFrom(u, this.cfg.kidsMaxCert) }).then(() => void pages++).catch(() => undefined)));
        }
      } catch (e) {
        this.lastWarm = { at: t0, ms: Date.now() - t0, pages, certs, error: (e as Error).message };
        return;
      }
      this.lastWarm = { at: t0, ms: Date.now() - t0, pages, certs };
      void this.persistCaches().catch(() => undefined);
    })().finally(() => (this.warming = null));
    return this.warming;
  }

  /** warm now (after the listener is up) and every CATALOG_WARM_MIN; persist the caches every 10 min */
  /**
   * Build every brand page's collections (limit 100, the size the page asks for) so the first visit after a restart is a
   * cache hit: a cold NEON / Disney+ / studio page used to answer "no titles" until the lookups behind it finished.
   * Two at a time; a failure leaves that collection to be built on demand. Then each tile's film series, one tile at a time: working
   * those out reads hundreds of films, and the first person to open Crunchyroll after a restart waited 25 s for it (24 Dec 2026).
   */
  brandsWarmedAt: number | null = null;
  /** one run at a time: the half-hour tick must not start a second one beside a long first (25 Dec 2026) */
  warmBrands(): Promise<void> {
    return (this.warmingBrands ??= this.readBrands().finally(() => (this.warmingBrands = null)));
  }
  private warmingBrands: Promise<void> | null = null;
  private async readBrands(): Promise<void> {
    const svc = this.collections;
    if (!svc) return;
    const ids = [...new Set(BRANDS.flatMap((b) => b.collections))];
    for (let i = 0; i < ids.length; i += 2) await Promise.all(ids.slice(i, i + 2).map((id) => svc.row(id, { limit: 100 }).catch(() => null)));
    if (this.cfg.jellyfinApiKey) {
      const s: Session = { id: 'warm-tiles', token: this.cfg.jellyfinApiKey, userId: '', username: '', profile: { id: '', name: '', isKids: false } as Session['profile'] };
      for (const b of [...BRANDS].sort((x, y) => Number(!!y.major) - Number(!!x.major))) await this.tileSeries(s, b.id, { gentle: true }).catch(() => null);
    }
    this.brandsWarmedAt = Date.now();
  }

  startWarming(): void {
    if (this.speed.warmEveryMin <= 0) return;
    void this.restoreCaches()
      .catch(() => 0)
      .then(() => this.warmCatalog())
      .then(() => this.warmBrands())
      .catch(() => undefined);
    // on the clock (every CATALOG_WARM_MIN from midnight UTC, a few seconds past): the new window's shared lists are read as the window
    // opens, the same moment on every install, so nobody's first page of the hour waits on TMDB
    const every = this.speed.warmEveryMin * 60_000;
    const first = every - (Date.now() % every) + 5_000;
    const tick = () => void this.warmCatalog().then(() => this.warmBrands()).catch(() => undefined);
    const lead = setTimeout(() => {
      tick();
      this.warmTimer = setInterval(tick, every);
      this.warmTimer.unref?.();
    }, first);
    lead.unref?.();
    this.warmLead = lead;
    this.persistTimer = setInterval(() => void this.persistCaches().catch(() => undefined), 10 * 60_000);
    this.persistTimer.unref?.();
  }

  async stopWarming(): Promise<void> {
    if (this.truthTimer) clearInterval(this.truthTimer);
    this.truthTimer = null;
    if (this.warmLead) clearTimeout(this.warmLead);
    this.warmLead = null;
    if (this.warmTimer) clearInterval(this.warmTimer);
    if (this.persistTimer) clearInterval(this.persistTimer);
    this.warmTimer = this.persistTimer = null;
    this.keepAlive.stop();
    this.researcher.stop();
    this.homeSnaps.stop();
    this.pageSnaps.stop();
    if (this.speed.warmEveryMin > 0) await this.persistCaches().catch(() => undefined);
  }

  /** the shared catalog caches (discover lists, trending, Netflix title matches, people) as of now, for a restart */
  private static PERSIST = ['cat:', 'seerr:discover', 'seerr:trending', 'seerr:recommendations', 'seerr:person', 'seerr:combinedCredits', 'seerr:upcomingMovies', 'seerr:collection', 'picks:'];
  private get persistFile(): string {
    return join(this.cfg.cacheDir, 'catalog-cache.json');
  }
  private get rowStore(): RowStore {
    const st = this.state;
    return { load: () => st.kvAll(ROW_SNAPSHOT_NS), save: (k, v, at) => st.kvPut(ROW_SNAPSHOT_NS, k, v, at), prune: (before) => st.kvPrune(ROW_SNAPSHOT_NS, before), stamps: () => st.kvStamps(ROW_SNAPSHOT_NS), remove: (k) => st.kvDelete(ROW_SNAPSHOT_NS, k) };
  }
  /** fingerprint of the last catalog-cache.json written: an unchanged cache is not rewritten (it is ~20 MB, every 10 min) */
  private persistedSig = '';
  async persistCaches(): Promise<number> {
    try { this.collections?.persistRows(this.rowStore); } catch { /* best effort */ }
    const entries = [...this.cache.entries(LiveCatalog.PERSIST), ...this.tileCache.entries(['tile-series:'])];
    if (!entries.length) return 0;
    const nf = this.merged?.netflixSnapshot() ?? null;
    const sig = createHash('sha1').update(entries.map((e) => `${e.key}\u0000${e.at}`).join('\u0001')).update(`|${nf?.refreshAt ?? ''}|${nf ? 1 : 0}|${this.filmSeries.size}`).digest('hex');
    if (sig === this.persistedSig) return 0;
    await mkdir(this.cfg.cacheDir, { recursive: true });
    const tmp = `${this.persistFile}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ v: 1, at: Date.now(), entries, netflix: nf, films: [...this.filmSeries].map(([id, f]) => [id, f.col, f.at]) }));
    await rename(tmp, this.persistFile);
    this.persistedSig = sig;
    return entries.length;
  }

  /** load the persisted caches (as stale entries: served at once, refreshed in the background) */
  async restoreCaches(): Promise<number> {
    try { this.collections?.restoreRows(this.rowStore); } catch { /* best effort */ }
    const raw = await readFile(this.persistFile, 'utf8').catch(() => null);
    if (!raw) return 0;
    const j = JSON.parse(raw) as { v: number; entries: { key: string; value: unknown; at: number }[]; netflix?: unknown; films?: [number, number | null, number][] };
    if (j.v !== 1) return 0;
    const maxAge = 7 * 86_400_000;
    let n = 0;
    for (const [id, col, at] of j.films ?? []) if (!this.filmSeries.has(id)) this.filmSeries.set(id, { col, at });
    for (const e of j.entries) if (e.key.startsWith('tile-series:')) {
      if (Date.now() - e.at < maxAge) this.tileCache.seed(e.key, e.value, e.at), n++;
    } else if (Date.now() - e.at < maxAge && LiveCatalog.PERSIST.some((p) => e.key.startsWith(p))) {
      this.cache.seed(e.key, e.value, e.at);
      n++;
    }
    if (j.netflix) this.merged?.restoreNetflix(j.netflix);
    return n;
  }

  /** counters for /healthz and the bench */
  speedStats() {
    return {
      home: { hits: this.homeSnaps.hits, stale: this.homeSnaps.stale, built: this.homeSnaps.misses },
      pages: { hits: this.pageSnaps.hits, stale: this.pageSnaps.stale, built: this.pageSnaps.misses },
      swr: { hits: this.cache.hits, stale: this.cache.stale, misses: this.cache.misses, entries: this.cache.size },
      seerr: this.seerr?.breaker.snapshot() ?? null,
      certLookups: this.merged?.certLookups ?? 0,
      jellyfinShared: this.jf.inflight.shared,
      lastWarm: this.lastWarm,
    };
  }

  /** a player-reported fault: the proven-sources store classifies it (file fault vs slow / network) and, repeated and confirmed, demotes the source */
  async playFault(s: Session, b: FaultBody): Promise<{ ok: true; class?: string }> {
    if (!this.proven || !b || typeof b.playSessionId !== 'string' || typeof b.kind !== 'string') return { ok: true };
    const cls = await this.proven.fault(b.playSessionId, s.userId, { kind: b.kind.slice(0, 32), status: typeof b.status === 'number' ? b.status : undefined, detail: typeof b.detail === 'string' ? b.detail.slice(0, 200) : undefined }).catch(() => undefined);
    return { ok: true, class: cls };
  }

  /** a person started playing this file (Jellyfin MediaSource.Path); test plays (PlayOptions.probe) don't call it. app.ts uses it
   *  to start the integrity check of titles someone actually watches */
  onWatched?: (jellyfinPath: string) => void;

  /** is anybody streaming right now (a play that reported or pulled bytes in the last 90 s) */
  anyStreaming(): boolean {
    const t = Date.now();
    for (const m of this.activeStreams.values()) for (const at of m.values()) if (t - at < 90_000) return true;
    return false;
  }

  /** what the server holds for one film / episode of this profile (Settings > About: "saved position / source / age") */
  async positionInfo(s: Session, itemId: string): Promise<PositionInfo> {
    const it = await this.jf.itemCached(s.token, s.userId, itemId).catch(() => undefined);
    const meta = it && (it.Type === BaseItemKind.Movie || it.Type === BaseItemKind.Episode) ? await this.metaForItem(s, it).catch(() => null) : null;
    const ledger = meta ? this.progress.positionOf(s.userId, meta.keys) : undefined;
    // Jellyfin's copy is read fresh (the cached item can be minutes old)
    const ud = it ? await this.jf.userData(s.token, s.userId, itemId).catch(() => it.UserData) : undefined;
    const lastPlayed = Date.parse(ud?.LastPlayedDate ?? '') || 0;
    return {
      serverNow: Date.now(),
      title: meta ? [meta.title, meta.kind === 'episode' ? `S${meta.season}E${meta.episode}` : undefined].filter(Boolean).join(' ') : undefined,
      ledger: ledger && { positionSec: ledger.positionSec, durationSec: ledger.durationSec, played: ledger.played, updatedAt: ledger.updatedAt, source: ledger.source },
      jellyfin: ud ? { positionSec: (ud.PlaybackPositionTicks ?? 0) / 10_000_000, played: !!ud.Played, ...(lastPlayed ? { lastPlayedAt: lastPlayed } : {}) } : undefined,
    };
  }

  async report(s: Session, b: ReportBody): Promise<void> {
    this.lastPlaybackReport = Date.now();
    // a report without a usable position (null / NaN / negative from a player that lost its element) must never reach Jellyfin as one:
    // a stop with no PositionTicks is "played to completion" there. Progress without a position says nothing; a stop still closes the play,
    // as a 0 that the ledger refuses (it then carries the ledger's own position, below)
    if (typeof b.positionSec !== 'number' || !Number.isFinite(b.positionSec) || b.positionSec < 0) {
      if (b.event !== 'stop') return;
      b = { ...b, positionSec: 0 };
    }
    // another profile's play (a report that device held while that profile was signed in): never filed here, never sent to Jellyfin as this user
    if (this.progress.ownedByOther(b.playSessionId, s.userId)) return;
    // the TV app's own copy of a report: only when the page that should have sent it has gone quiet (22 Dec: a Zidoo build whose page heard nothing lost every place)
    if (b.backup && (this.endedPlays.has(b.playSessionId) || !this.progress.backupNeeded(b.playSessionId, b.event))) return;
    if (!b.backup) this.progress.heard(b.playSessionId);
    const untracked = !!b.untracked || this.untrackedPlays.has(b.playSessionId);
    if (b.event === 'stop') {
      this.endedPlays.add(b.playSessionId);
      if (this.endedPlays.size > 5000) this.endedPlays.delete(this.endedPlays.values().next().value as string);
    }
    const out: ReportOutcome = untracked ? { row: null, accepted: false, position: b.positionSec } : this.progress.reportChecked(s.userId, b.playSessionId, b.positionSec, b.event, { at: b.at, sentAt: b.sentAt, creditsAtSec: b.creditsAtSec });
    let outcome: ReportOutcome | undefined = out.row ? out : undefined;
    if (!out.row && !untracked && b.itemId && !this.previewPlays.has(b.playSessionId) && (b.queued || b.event !== 'start')) {
      // no live play session (the server restarted, or the report was held on the device and arrives late): the item says what it is
      try {
        const it = await this.jf.itemCached(s.token, s.userId, b.itemId);
        const meta = it && (it.Type === BaseItemKind.Movie || it.Type === BaseItemKind.Episode) ? await this.metaForItem(s, it) : null;
        if (meta) outcome = this.progress.reportLateChecked(s.userId, meta, b.itemId, b.positionSec, b.at, { creditsAtSec: b.creditsAtSec, durationSec: b.durationSec, sentAt: b.sentAt, event: b.event });
      } catch { /* the position is best effort: Jellyfin still gets the report below */ }
    }
    // a film seen in any version has been seen; a place someone still has in the film's own version is never touched
    const seen = outcome?.accepted && outcome.row?.played ? parseCutKey(outcome.row.key) : null;
    if (seen) {
      const film = this.state.ledger.get(s.userId, movieKey(seen.tmdb));
      if (!film?.played && !(film && film.positionSec > 0)) this.progress.mark(s.userId, { key: movieKey(seen.tmdb), keys: [movieKey(seen.tmdb)], kind: 'movie', tmdb: seen.tmdb }, true);
    }
    // The ledger is the truth for the resume point. A report it refused (a 0 from a player that had not got going, a late report older than
    // the stored one, a stale stop) must not reach Jellyfin either: Jellyfin would store it with a NEWER date and the next Play would
    // adopt it as "the other client's latest position". A refused stop still closes the stream, carrying the ledger's position.
    const refused = !!outcome && !outcome.accepted;
    const jfReport: ReportBody = outcome && (outcome.accepted || b.event === 'stop') ? { ...b, positionSec: outcome.position } : b;
    if (this.proven && !this.previewPlays.has(b.playSessionId)) void this.proven.report(b.playSessionId, b.positionSec, b.event).catch(() => undefined);
    if (b.event === 'pause') this.jf.invalidateUser(s.userId);
    const plays = this.activeStreams.get(s.userId);
    const preview = this.previewPlays.has(b.playSessionId);
    if (b.event === 'stop') this.previewPlays.delete(b.playSessionId);
    if (b.event === 'stop') this.keepAlive.drop(b.playSessionId);
    // Jellyfin ends the conversion of the session the report names: a lower quality of it has its own
    if (b.event === 'stop') for (const id of this.ladder.end(b.playSessionId)) if (id !== b.playSessionId) void this.jf.stopEncoding(s.token, id).catch(() => undefined);
    if (b.event === 'stop') {
      const rp = this.resumePinPlays.get(b.playSessionId);
      this.resumePinPlays.delete(b.playSessionId);
      if (rp && this.resumePinner) {
        const positionSec = outcome?.position ?? b.positionSec;
        void this.resumePinner.pin({ ...rp, positionSec }).then((r) => {
          if (r) this.state.audit.add({ actor: 'system', action: 'cache.resume-pin', target: rp.path, ok: r.pinned > 0, detail: { positionSec: Math.round(positionSec), ...r } });
        }).catch(() => undefined);
      }
    }
    else this.keepAlive.touch(b.playSessionId);
    if (plays) {
      if (b.event === 'stop') {
        plays.delete(b.playSessionId);
        this.stoppedAt.set(b.playSessionId, Date.now());
        if (this.stoppedAt.size > 5000) this.stoppedAt.delete(this.stoppedAt.keys().next().value as string);
      } else if (!preview) plays.set(b.playSessionId, Date.now());
    }
    const live = this.liveStreams.get(b.playSessionId);
    if (live && b.event === 'stop') {
      this.liveStreams.delete(b.playSessionId);
      await this.jf.closeLiveStream(s.token, live).catch(() => undefined);
    }
    if (this.warmOwners.get(b.playSessionId) === s.id) {
      if (b.event === 'stop') {
        this.warmer.stop(b.playSessionId);
        this.warmOwners.delete(b.playSessionId);
      } else this.warmer.position(b.playSessionId, b.positionSec);
    }
    try {
      // Jellyfin would file an untracked play's position (or its absence) as the profile's: only its transcode is ended
      if (untracked) {
        if (b.event === 'stop') await this.jf.stopEncoding(s.token, b.playSessionId).catch(() => undefined);
      } else if (!(refused && b.event !== 'stop')) await this.jf.report(s.token, b.event, jfReport);
    } finally {
      // a play that stopped moved Up Next: rebuild this profile's Home now (after Jellyfin has the stop), so going back
      // to Home shows the new place
      if (b.event === 'stop') this.touchHome(s.userId, true);
    }
  }
}

export interface SpeedConfig {
  /** a cold Home / page answers after this long with what has arrived (the rest fills in on the next read) */
  homeBudgetMs: number;
  /** how long a title page waits for TMDB's full episode list before showing only what is on the NAS (it keeps loading and is cached for the next view) */
  titleEpisodesBudgetMs: number;
  /** a Home snapshot younger than this is served without a rebuild */
  homeFreshMs: number;
  /** Movies / Shows / service page snapshots */
  pageFreshMs: number;
  /** older snapshots are rebuilt inline (younger stale ones are served and rebuilt in the background) */
  homeMaxStaleMs: number;
  /** discover calls in flight per page plan */
  planConcurrency: number;
  /** sign-in waits at most this long for the Seerr user id */
  loginSeerrMs: number;
  /** build a profile's Home right after sign-in (HOME_PRECOMPUTE=off: on first read) */
  precompute: boolean;
  /** catalog warm every … min (0 = off: no startup warm either) */
  warmEveryMin: number;
  warmCertBudgetMs: number;
}

function speedConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SpeedConfig {
  return {
    homeBudgetMs: envNum(env, 'HOME_BUDGET_MS', 1500),
    titleEpisodesBudgetMs: envNum(env, 'TITLE_EPISODES_BUDGET_MS', 6000),
    homeFreshMs: envNum(env, 'HOME_FRESH_SEC', 20) * 1000,
    pageFreshMs: envNum(env, 'PAGE_FRESH_SEC', 120) * 1000,
    homeMaxStaleMs: envNum(env, 'HOME_MAX_STALE_MIN', 30) * 60_000,
    planConcurrency: envNum(env, 'PLAN_CONCURRENCY', 10),
    loginSeerrMs: envNum(env, 'LOGIN_SEERR_MS', 500),
    // tests count upstream calls per request; they opt in (HOME_PRECOMPUTE=on)
    precompute: env.HOME_PRECOMPUTE ? env.HOME_PRECOMPUTE !== 'off' : env.NODE_ENV !== 'test',
    warmEveryMin: envNum(env, 'CATALOG_WARM_MIN', env.NODE_ENV === 'test' ? 0 : 30),
    warmCertBudgetMs: envNum(env, 'WARM_CERT_BUDGET_MS', 60_000),
  };
}

/** Round 19: Home, brand, service, collection and genre rows list only titles that can be had — on the NAS or found by an indexer (STREAM_AVAILABLE_ONLY=0 turns it off) */
/** the TMDB keyword / company whose name is the query: exact, else starts with it, else (companies) contains it as whole words */
export function pickNamed(list: { id: number; name: string }[] | undefined, q: string, loose = false): number | undefined {
  const n = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const w = n(q);
  if (!list?.length || !w) return undefined;
  // the name exactly as written first: TMDB holds near-twins that only punctuation tells apart ("mecha!" with 2 titles, listed before "mecha" with 300)
  const lit = q.trim().toLowerCase();
  const exact = list.find((k) => k.name.trim().toLowerCase() === lit) ?? list.find((k) => n(k.name) === w);
  if (exact) return exact.id;
  if (!loose) return undefined;
  // a whole-word hit; the shortest name wins ("Studio Ghibli" over "Ghibli Museum Shop Ltd")
  const words = list.filter((k) => ` ${n(k.name)} `.includes(` ${w} `)).sort((x, y) => n(x.name).length - n(y.name).length);
  if (words[0]) return words[0].id;
  return list.find((k) => n(k.name).startsWith(w))?.id;
}

export const onlyAvailable = (): boolean => process.env.STREAM_AVAILABLE_ONLY !== '0';

/** an episode's availability from Sonarr's state (undefined: keep what it was) */
const hasSpecials = (seasons?: { seasonNumber: number; episodeCount?: number }[]): boolean => !!seasons?.some((x) => x.seasonNumber === 0 && x.episodeCount !== 0);

function episodeAvailability(st: EpisodeState | undefined, fallback: import('../../../shared/types').Availability): import('../../../shared/types').Availability {
  if (st === 'importing') return { state: 'preparing', progress: 0.95, note: 'Adding to library' };
  if (st === 'searching') return { state: 'preparing', progress: 0.1, note: 'Searching' };
  if (st === 'get') return { state: 'ondemand' };
  return fallback;
}

/** an episode's availability when only the SERIES matched (no Jellyfin item): never Ready/partial, those need the episode's own file */
export function seriesOnlyEpisodeAvailability(a: import('../../../shared/types').Availability): import('../../../shared/types').Availability {
  return a.state === 'ready' || a.state === 'partial' ? { state: 'ondemand' } : a;
}

export type { Episode };

/** Cached facade over SeerrClient reads (TTL per source). Keys include the acting user (mediaInfo/requests differ). */
function cachedSeerr(seerr: SeerrClient, cache: SwrCache): SeerrClient {
  const ttl: Partial<Record<keyof SeerrClient, number>> = {
    trending: TTL.seerrTrending,
    discoverMovies: TTL.seerrDiscover,
    discoverTv: TTL.seerrDiscover,
    upcomingMovies: TTL.seerrDiscover,
    recommendations: TTL.seerrDiscover,
    similar: TTL.seerrDiscover,
    person: TTL.seerrPerson,
    // a collection gains parts when a sequel is announced: re-read often (the library index is checked per request)
    collection: 10 * 60_000,
    combinedCredits: TTL.seerrPerson,
    // round 9: ≤ 30 s, so a request Seerr declined / deleted stops showing as Preparing on the next read
    movie: 30_000,
    tv: 30_000,
    season: TTL.seerrDetails,
    search: 10 * 60_000,
    searchKeyword: 60 * 60_000,
    searchCompany: 60 * 60_000,
  };
  return new Proxy(seerr, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      const t = ttl[prop as keyof SeerrClient];
      if (typeof v !== 'function' || !t) return typeof v === 'function' ? v.bind(target) : v;
      return (...args: unknown[]) => cache.get(`seerr:${String(prop)}:${JSON.stringify(args)}`, t, () => (v as (...a: unknown[]) => Promise<unknown>).apply(target, args));
    },
  });
}

function groupFrom(g: { GroupId?: string; GroupName?: string; State?: string; Participants?: string[] }): WatchGroup {
  return { id: g.GroupId ?? '', name: g.GroupName ?? 'Watch together', participants: g.Participants ?? [], state: (g.State as WatchGroup['state']) ?? 'Idle' };
}

/** The sound track a player takes from a file played as it is: the one marked default, else the first. Which of the two an
 *  LG's own player takes is not documented, so there only a file whose first track is also its default counts (undefined: not direct). */
export function playedOf(auds: { Index?: number; IsDefault?: boolean }[], caps: Pick<MediaCaps, 'tvEngine'>): number | undefined {
  const def = auds.find((x) => x.IsDefault) ?? auds[0];
  return caps.tvEngine && def !== auds[0] ? undefined : def?.Index;
}

/** a stable key for a device's capabilities (PlaybackInfo cache) */
function capsKey(c: MediaCaps): string {
  const s = JSON.stringify(c);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** set one query parameter of a (relative) URL, replacing every existing copy */
export function withParam(url: string, key: string, value: string | number): string {
  const [path, qs = ''] = url.split('?');
  const rest = qs.split('&').filter((kv) => kv && kv.split('=')[0].toLowerCase() !== key.toLowerCase());
  return `${path}?${[...rest, `${key}=${value}`].join('&')}`;
}

/** a track's language for the title menu: its dialect / variant code when the tag or title names one ('zh-yue'), else the plain 2-letter code */
function streamLang(x: { Language?: string | null; Title?: string | null; DisplayTitle?: string | null }, kind: 'audio' | 'sub'): string {
  return trackVariant(x.Language, [x.Title, x.DisplayTitle].filter(Boolean).join(' '), kind) ?? lang2(x.Language ?? undefined);
}

/** Seerr's state per title ("movie:603" -> its media record with its requests), read in full: every pending / processing record, the
 *  blocklist and the latest 200 requests (Seerr pages; at most 10 pages of each, a page is 100 records) */
export async function readSeerrStates(seerr: Pick<SeerrClient, 'media' | 'requests' | 'blocklist'>): Promise<Map<string, SeerrMediaInfo>> {
  const m = new Map<string, SeerrMediaInfo>();
  const key = (x: { mediaType?: string; tmdbId?: number }) => (x.tmdbId && x.mediaType ? `${x.mediaType}:${x.tmdbId}` : null);
  const all = async <T,>(read: (skip: number) => Promise<{ pageInfo?: { pages?: number }; results: T[] }>): Promise<T[]> => {
    const out: T[] = [];
    for (let pg = 0; pg < 10; pg++) {
      const r = await read(pg * 100);
      out.push(...(r.results ?? []));
      if ((r.results ?? []).length < 100 || (r.pageInfo?.pages ?? 0) <= pg + 1) break;
    }
    return out;
  };
  const [reqs, pending, processing, blocked] = await Promise.all([
    seerr.requests({ take: 200, filter: 'all', sort: 'modified' }).then((r) => r.results ?? []),
    all((skip) => seerr.media({ take: 100, skip, filter: 'pending', sort: 'modified' })),
    all((skip) => seerr.media({ take: 100, skip, filter: 'processing', sort: 'modified' })),
    // an older Seerr without a blocklist simply has none
    all((skip) => seerr.blocklist({ take: 100, skip })).catch(() => [] as { tmdbId?: number; mediaType?: 'movie' | 'tv' }[]),
  ]);
  for (const q of reqs) {
    const k = q.media ? key(q.media) : null;
    if (!k || !q.media) continue;
    const had = m.get(k) ?? { ...q.media, requests: [] };
    had.requests = [...(had.requests ?? []), { status: q.status, createdAt: q.createdAt }];
    m.set(k, had);
  }
  for (const x of [...pending, ...processing]) {
    const k = key(x);
    if (k) m.set(k, { ...(m.get(k) ?? {}), ...x, requests: m.get(k)?.requests ?? x.requests ?? [] });
  }
  for (const b of blocked) {
    const k = key(b);
    if (k) m.set(k, { ...(m.get(k) ?? { tmdbId: b.tmdbId, mediaType: b.mediaType }), status: 6 });
  }
  return m;
}

/** how a film is looked for: by its ids and its names */
function movieQuery(tmdbId: number, d: SeerrMovieDetails): HedgeQuery {
  const x = d as { externalIds?: { imdbId?: string }; imdbId?: string; originalTitle?: string };
  const year = Number(String(d.releaseDate ?? '').slice(0, 4));
  return { kind: 'movie', tmdbId, imdbId: x.externalIds?.imdbId ?? x.imdbId, title: d.title, ...(year ? { year } : {}), ...(x.originalTitle ? { alt: [x.originalTitle] } : {}) };
}

/** the companion job for a film or episode on the server: lined up against its English track (else the default, else the first) */
export function companionTarget(it: BaseItemDto): CompanionTarget | undefined {
  const pad = (x: number | null | undefined) => String(x ?? 0).padStart(2, '0');
  const streams = it.MediaStreams ?? [];
  const audio = streams.filter((x) => x.Type === 'Audio' && !x.IsExternal);
  const ref = audio.find((x) => (x.Language ?? '').toLowerCase().startsWith('en')) ?? audio.find((x) => x.IsDefault) ?? audio[0];
  const stream = ref && typeof ref.Index === 'number' ? fileAudioSpec(streams, ref.Index) : undefined;
  if (!it.Id || !it.Path || !stream || !it.RunTimeTicks) return undefined;
  const query = it.Type === BaseItemKind.Episode ? `${it.SeriesName ?? ''} S${pad(it.ParentIndexNumber)}E${pad(it.IndexNumber)}` : `${it.Name ?? ''} ${it.ProductionYear ?? ''}`.trim();
  return { itemId: it.Id, query, kind: it.Type === BaseItemKind.Episode ? 'tv' : 'movie', file: it.Path, stream, durationSec: it.RunTimeTicks / 10_000_000, has: audio.map((x) => x.Language ?? 'und'), ...(it.ProductionYear ? { year: it.ProductionYear } : {}) };
}

/**
 * The channel's now / next for the play answer, without making the picture wait for it: the guide behind it is one programme query for every
 * channel (~10 s and 16 MB in Jellyfin when a new half-hour window starts), and a play used to wait for all of it (14 Dec 2026: 8 of ~350 plays
 * took 9-11 s). After LIVE_INFO_WAIT_MS the play answers with the channel alone; the query goes on and the next play has it. A failed guide
 * also answers with the channel, never with nothing (the player tells live from on-demand by this field).
 */
export async function liveInfoSoon(p: Promise<LiveInfo | undefined> | undefined, base: LiveInfo, waitMs = Number(process.env.LIVE_INFO_WAIT_MS ?? 700)): Promise<LiveInfo> {
  if (!p) return base;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((ok) => { timer = setTimeout(() => ok(undefined), waitMs); });
  const got = await Promise.race([p.catch(() => undefined), late]);
  if (timer) clearTimeout(timer);
  return got ?? base;
}
