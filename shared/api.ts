// The BFF HTTP contract between LiveSource (browser) and server/ (Node). All paths are under /api.
import type { Availability, PrepareEvent, PrepareStep, Profile } from './types';

export const API = {
  config: '/api/config',
  profiles: '/api/profiles',
  login: '/api/login',
  logout: '/api/logout',
  home: '/api/home',
  kindHome: (kind: 'movie' | 'show') => `/api/home/${kind}`,
  service: (id: string) => `/api/service/${encodeURIComponent(id)}`,
  browse: '/api/browse',
  genres: '/api/genres',
  genre: (id: string) => `/api/genre/${encodeURIComponent(id)}`,
  title: (kind: string, id: string) => `/api/title/${kind}/${encodeURIComponent(id)}`,
  similar: (kind: string, id: string) => `/api/title/${kind}/${encodeURIComponent(id)}/similar`,
  showVideos: (id: string) => `/api/title/show/${encodeURIComponent(id)}/videos`,
  specials: (id: string, find?: boolean) => `/api/title/show/${encodeURIComponent(id)}/specials${find ? '?find=1' : ''}`,
  cuts: (id: string) => `/api/title/movie/${encodeURIComponent(id)}/cuts`,
  person: (id: string) => `/api/person/${encodeURIComponent(id)}`,
  personCollaborators: (id: string) => `/api/person/${encodeURIComponent(id)}/collaborators`,
  search: '/api/search',
  /** paged search (library + obtainable): ?q=&kind=&where=&genre=&decade=&minScore=&sort=&page=&pageSize= */
  searchPage: '/api/search/page',
  themes: '/api/themes',
  theme: (id: string) => `/api/themes/${encodeURIComponent(id)}`,
  /** admin: per-rail coverage and library counts vs what Jellyfin reports */
  coverage: '/api/diag/catalog-coverage',
  /** Settings > Stats: library counts, on-demand reach estimate, this profile's watching */
  stats: '/api/stats',
  cantGet: '/api/cant-get',
  sports: '/api/sports',
  sportsScoreboard: '/api/sports/scoreboard',
  sportsStandings: '/api/sports/standings',
  sportsNews: '/api/sports/news',
  sportsClips: '/api/sports/clips',
  sportsLeaders: '/api/sports/leaders',
  sportsGame: '/api/sports/game',
  sportsTeam: '/api/sports/team',
  sportsPlayer: '/api/sports/player',
  sportsF1: '/api/sports/f1',
  /** career by year / splits / game log (any season, postseason included) of one player: ?league=&id=[&season=] */
  sportsPlayerCareer: '/api/sports/player/career',
  sportsPlayerSplits: '/api/sports/player/splits',
  sportsPlayerGameLog: '/api/sports/player/gamelog',
  /** depth chart / injuries of one team: ?league=&id= */
  sportsTeamDepth: '/api/sports/team/depth',
  sportsTeamInjuries: '/api/sports/team/injuries',
  /** the whole league's team statistics with ranks in one call: ?league= */
  sportsLeagueTeamStats: '/api/sports/league/team-stats',
  /** Elo ratings (rank / rating, "est.") of a league: ?league= */
  sportsRatings: '/api/sports/ratings',
  /** state of every outside sports source (ok / stale / hidden), last success and age */
  sportsSourceHealth: '/api/sports/source-health',
  /** open-data modules (free sources, nightly sync): MLB Statcast, NHL xG, NFL plays, F1 sessions, cricket, StatsBomb */
  sportsOpen: '/api/sports/open',
  /** Watch replay: GET ?league=&id= → ReplayState; POST ReplayRequest starts fetching a finished game (shared/replay.ts) */
  sportsReplay: '/api/sports/replay',
  searchState: '/api/search/state',
  /** Sports v2 › Recording: the household's recording rules (teams, playoffs, days kept) and what they scheduled */
  sportsAutoRec: '/api/sports/autorec',
  ads: '/api/ads',
  adFile: '/api/ads/file/:id',
  live: '/api/live',
  /** the starred channels and whether each can play now (small: an open Live page asks every minute) */
  liveStatus: '/api/live/status',
  /** a guide programme's synopsis (the guide ships without them) */
  liveWarm: '/api/live/warm',
  /** a cached still / short animated WebP of a live channel for tiles on devices with no live decoder (204 = none: keep the logo) */
  liveThumb: '/api/live/thumb',
  liveProgram: (id: string) => `/api/live/program/${encodeURIComponent(id)}`,
  myList: '/api/mylist',
  rate: '/api/rate',
  continueItem: (titleId: string) => `/api/continue/${encodeURIComponent(titleId)}`,
  request: '/api/request',
  status: (titleId: string) => `/api/status/${encodeURIComponent(titleId)}`,
  play: (titleId: string) => `/api/play/${encodeURIComponent(titleId)}`,
  report: '/api/playback/report',
  /** what the server holds for an item of this profile: the ledger's position + Jellyfin's (Settings > About diagnostics) */
  position: (itemId: string) => `/api/playback/position/${encodeURIComponent(itemId)}`,
  /** what retention must keep per profile (in-progress + queued next): admin profile only */
  keep: '/api/progress/keep',
  /** the player tells the server what went wrong (proven sources: server/src/pipeline/proven.ts classifies it) */
  fault: '/api/playback/fault',
  clientLog: '/api/client-log',
  /** the timings a device takes of itself (shared/feel.ts) */
  feel: '/api/feel',
  image: '/api/img',
  stream: '/api/stream',
  liveHls: '/api/livehls',
  prewarm: '/api/prewarm',
  resolve: '/api/resolve',
  /** "Cancel" on the Preparing screen: stop the fetch, drop the queue row, un-monitor, delete what was imported for it */
  prepareCancel: '/api/prepare/cancel',
  /** per-stage seconds from this server's finished preparations (shared/prepare-progress.ts weightsFromTimings) */
  prepareWeights: '/api/prepare/weights',
  watched: '/api/watched',
  collection: (id: string) => `/api/collection/${encodeURIComponent(id)}`,
  index: '/api/index',
  probe: '/api/probe',
  throughput: '/api/throughput',
  remoteDevices: '/api/remote/devices',
  remoteCommand: (id: string) => `/api/remote/${encodeURIComponent(id)}/command`,
  handoff: (id: string) => `/api/remote/${encodeURIComponent(id)}/handoff`,
  together: '/api/together',
  togetherJoin: (id: string) => `/api/together/${encodeURIComponent(id)}/join`,
  togetherCommand: '/api/together/command',
  togetherEvents: '/api/together/events',
  togetherToken: '/api/together/token',
  /** a signed watch-party link to the caller's group (guests included) */
  togetherLink: '/api/together/link',
  /** open a watch-party link: the session may join that group; answers { groupId, path } */
  togetherParty: '/api/together/party',
  /** watch party → TV: a TV's 6-letter code (POST: new code; GET /:code: poll; POST /:code: a phone sends the party link) */
  partyTv: '/api/party/tv',
  /** TVs waiting for a party link (GET) */
  partyTvs: '/api/party/tvs',
  /** watch-party GIF search (KLIPY through this server): ?q=&page= → { gifs, more }; no q = trending */
  partyGifs: '/api/party/gifs',
  /** one watch-party GIF file through this server: ?u=<KLIPY file URL> */
  partyGif: '/api/party/gif',
  warm: (id: string) => `/api/warm/${encodeURIComponent(id)}`,
  // ---------- round 5 ----------
  hint: '/api/hint',
  ledgerExport: '/api/ledger/export',
  ledgerImport: '/api/ledger/import',
  liveFavorite: '/api/live/favorite',
  settings: '/api/settings',
  liveRecord: '/api/live/record',
  liveRecording: (id: string) => `/api/live/recording/${encodeURIComponent(id)}`,
  liveTimer: (id: string) => `/api/live/timer/${encodeURIComponent(id)}`,
  liveRecordings: '/api/live/recordings',
  downloads: '/api/downloads',
  downloadPolicy: '/api/downloads/policy',
  download: (id: string) => `/api/downloads/${encodeURIComponent(id)}`,
  adminProfiles: '/api/admin/profiles',
  adminProfile: (id: string) => `/api/admin/profiles/${encodeURIComponent(id)}`,
  profileImage: (id: string) => `/api/profiles/${encodeURIComponent(id)}/image`,
  /** round 11: self-service name / avatar (`me` or your own id; the admin may name another profile) */
  profile: (id: string) => `/api/profiles/${encodeURIComponent(id)}`,
  /** round 11: the signed-in profile (polled with notifications: picture changes made on other devices) */
  me: '/api/me',
  adminInvites: '/api/admin/invites',
  adminInvite: (id: string) => `/api/admin/invites/${encodeURIComponent(id)}`,
  invite: (code: string) => `/api/invite/${encodeURIComponent(code)}`,
  inviteRedeem: (code: string) => `/api/invite/${encodeURIComponent(code)}/redeem`,
  adminProtected: '/api/admin/protected',
  adminProtectedSync: '/api/admin/protected/sync',
  adminAudit: '/api/admin/audit',
  /** every refused film: the sources read, the date each gave and the rule that stopped it */
  adminReleaseChecks: '/api/admin/release-checks',
  adminHeadStore: '/api/admin/headstore',
  adminBackup: '/api/admin/backup',
  /** ephemeral library (server/src/pipeline/janitor.ts): what is on the NAS, when it leaves, and a manual clean-up */
  adminJanitor: '/api/admin/janitor',
  adminJanitorRun: '/api/admin/janitor/run',
  /** remove one title from the NAS now: body { titleId } */
  adminJanitorRemove: '/api/admin/janitor/remove',
  /** "Clear all downloaded media" (admin, two-step): body { dryRun?, confirm?, includeWatching? } -> ClearMediaView (a dry run returns the counts and a confirm token) */
  adminClearMedia: '/api/admin/clear-media',
  /** "Clear Recently played" for the signed-in profile (the row only: watched, resume and Up Next are untouched) */
  recentClear: '/api/recent/clear',
  /** zk-manage: per-profile list clean-up. Remove one title from Recently played: body { titleId }; undo (restore) the cut-offs */
  recentRemove: '/api/recent/remove',
  recentRestore: '/api/recent/restore',
  /** clear every item of the signed-in profile's Up Next (the list only; media is never deleted) / bring dismissed titles back */
  continueClear: '/api/continue/clear',
  continueRestore: '/api/continue/restore',
  /** zk-manage: "Manage storage" (admin): GET the list, POST preview/delete (two steps, one-time token) */
  adminManage: '/api/admin/manage',
  adminManageDelete: '/api/admin/manage/delete',
  /** break-detector audit trail (server/src/ads/breakroutes.ts): spans with their pictures, labels, per-feed switch */
  adminBreaks: '/api/admin/breaks',
  adminBreaksSummary: '/api/admin/breaks/summary',
  adminBreakLabel: (id: string) => `/api/admin/breaks/${encodeURIComponent(id)}/label`,
  adminBreakShot: (id: string, kind: string) => `/api/admin/breaks/${encodeURIComponent(id)}/shot/${kind}`,
  adminBreakFeed: (feed: string) => `/api/admin/breaks/feed/${encodeURIComponent(feed)}`,
  twoFactor: '/api/2fa',
  twoFactorSetup: '/api/2fa/setup',
  twoFactorConfirm: '/api/2fa/confirm',
  twoFactorVerify: '/api/2fa/verify',
  twoFactorDisable: '/api/2fa/disable',
} as const;

/** error codes in `{ error, code }` bodies the client acts on */
export type ApiErrorCode = 'mfa_required' | 'mfa_enrol' | 'stream_limit' | 'rate_limited';

export const SESSION_HEADER = 'x-evsiu-session';
/** the language the signed-in profile watches in, on requests that change or start something (a copy is picked for it) */
export const VIEWER_LANG_HEADER = 'x-evsiu-lang';
/** the guest device key (server/src/security/guest.ts): which invited profiles this browser may see at the guest entrance */
export const GUEST_HEADER = 'x-evsiu-guest';

/** one build: package version, short commit ('unknown' when built without one) and the ISO time it was made */
export interface BuildInfo { version: string; sha: string; time: string }
/** the running server's build and the web bundle it serves (null: an older bundle without build.json) */
export interface BuildReport { server: BuildInfo; web: BuildInfo | null }

export interface ConfigResponse {
  mode: 'mock' | 'live';
  serverName: string;
  version: string;
  /** which build runs on the server and which web bundle it serves (Settings > About, the "update available" check) */
  build?: BuildReport;
  seerr: boolean;
  /** how this request reached the BFF: home network / Tailscale, or the Cloudflare tunnel */
  via?: 'lan' | 'tunnel';
  /** false when video may not stream over this path (tunnel) */
  streaming?: boolean;
  /** this device is not on a network the server counts as home, so its plays get the away-from-home bitrate limit (shared/quality/away.ts) */
  away?: true;
  /** the watch-party relay for parties across homes (shared/party.ts), e.g. wss://party.evsiu.com; absent = off */
  partyRelay?: string;
  /** where short party links point (PARTY_LINK_URL, e.g. https://party.example.com); default: the relay's own address */
  partyLink?: string;
  /** GIF search in the party chat is set up (KLIPY_API_KEY) */
  partyGifs?: boolean;
  /** taking a title off Continue Watching / Recently played / Ready to play also takes its file off the server */
  rowOffload?: boolean;
}

export interface LoginRequest {
  profileId: string;
  /** Jellyfin password (or PIN for passwordless users configured with an app PIN) */
  pin?: string;
}

export interface LoginResponse {
  session: string;
  profile: Profile;
}

export interface MyListRequest {
  titleId: string;
  on: boolean;
}

export interface RequestBody {
  titleId: string;
  seasons?: number[];
  /** round 9: "Get" one episode (tmdbep-<tmdb>-<season>-<episode>): Sonarr monitors and searches that episode only */
  episodeId?: string;
  /**
   * the audio language picked for this title (ISO 639-1/2), when it is not the title's own: releases that carry it go first. Unset = the
   * original language, which the arrs already require ("Language: Not Original"); subtitles in the profile's language come from Bazarr.
   */
  audioLang?: string;
  /**
   * Sent by clients from 10 Dec 2026 (a film page open 5 s asked for the film). Edison (11 Dec 2026): visiting a page never fetches
   * anything, so the server answers such a call with { action: 'skipped' } and starts nothing. Only Play / Get fetches.
   */
  dwell?: boolean;
}

/** resolve-ahead: search + verify only, nothing is fetched (POST /api/resolve) */
export interface ResolveBody {
  titleId: string;
  reason: 'title-open' | 'play-focus' | 'next-episode' | 'continue-watching' | 'my-list';
  episodeId?: string;
}

export interface PrewarmBody {
  titleId: string;
  reason: 'title-open' | 'play-focus' | 'next-episode' | 'continue-watching';
  season?: number;
  episodeId?: string;
}

export interface StatusResponse {
  titleId: string;
  availability: Availability;
  event: PrepareEvent;
  jellyfinId?: string;
  /**
   * Optional, backwards compatible. Present while a source that was (or was about to be) Ready is being replaced: its file failed the
   * Ready check or AltMount's health check removed it. `since` is epoch ms; the item is NOT Ready until the replacement imports.
   */
  replacing?: { since: number; reason: string };
  /**
   * Optional, backwards compatible. The search (every indexer, alternate titles, year +/-1, season pack ...) found nothing usable within ~30 s.
   * The item stays monitored and is searched again on a schedule; `step` is 'failed' with an honest message and the client may offer "notify me".
   */
  notFound?: { since: number; tried: number; message: string; /** nothing was looked for: search itself is down */ searchDown?: boolean };
}

export interface FaultBody {
  playSessionId: string;
  /** shared/player-recovery.ts FaultKind */
  kind: string;
  status?: number;
  detail?: string;
  positionSec?: number;
}

export interface PrepareCancelBody {
  titleId: string;
  /** one episode; leave out (a film, or a show / season) to cancel everything this request created */
  episodeId?: string;
  /** a show: only this season (default: every season) */
  season?: number;
}
export interface PrepareCancelResult {
  ok: boolean;
  /** the title is already in the library: nothing was cancelled or deleted */
  kept?: boolean;
  queueRemoved: number;
  fileDeleted: boolean;
  unmonitored: boolean;
  /** a show / season: how many episodes were stopped, how many imported files were removed, how many episodes already in the library were left alone */
  episodes?: number;
  filesDeleted?: number;
  keptInLibrary?: number;
  /** searches that were still running and were stopped */
  searchesStopped?: number;
  /** Seerr requests of this profile that were withdrawn */
  requestsWithdrawn?: number;
  /** items removed directly from the download client's (AltMount's) own queue, beyond what the arr's removeFromClient already did */
  clientRemoved?: number;
}

/** GET API.position: the saved resume point as the server sees it */
export interface PositionInfo {
  serverNow: number;
  title?: string;
  ledger?: { positionSec: number; durationSec?: number; played: boolean; updatedAt: number; source: string };
  jellyfin?: { positionSec: number; played: boolean; lastPlayedAt?: number };
}

export interface ReportBody {
  itemId: string;
  mediaSourceId: string;
  playSessionId: string;
  positionSec: number;
  event: 'start' | 'progress' | 'pause' | 'stop';
  audioIndex?: number;
  subtitleIndex?: number;
  /** when the position was read on the device (ms epoch): a queued / retried report keeps its own time, so a late one cannot overwrite a newer one */
  at?: number;
  /** the device's clock when this report left (ms epoch): the server derives the clock skew from it, so `at` is put on the server's clock (shared/resume-guard.ts serverStamp) */
  sentAt?: number;
  /** where the credits start (the Outro marker), if the player has one: reaching it counts as finished */
  creditsAtSec?: number;
  /** this report was held on the device (offline / app killed) and is being delivered late: the server may not have the play session any more */
  queued?: boolean;
  durationSec?: number;
  /** the TV app's own copy of the page's report (clients/android-tv SpotKeeper.kt): used only when the page has gone quiet, so a page fault never loses the place */
  backup?: boolean;
  /** a play nobody is watching (PlaybackSession.untracked): the place is not saved, whatever the server still knows about the play */
  untracked?: boolean;
}

/**
 * Derive a pipeline step from what Seerr + Jellyfin tell us while polling.
 * NzbDav "downloads" complete almost instantly (the release is mounted, not downloaded), so a PROCESSING item whose
 * download is already at 100% is reported as `mounted`.
 */
export function prepareEventFrom(av: Availability, hasDownload: boolean): PrepareEvent {
  const pct = Math.round((av.progress ?? 0) * 100);
  let step: PrepareStep;
  let message: string;
  let progress: number;
  switch (av.state) {
    case 'ready':
    case 'partial':
      return { step: 'ready', progress: 1, message: 'Ready' };
    case 'requested':
      return { step: 'requested', progress: 0.05, message: 'Requested · waiting for approval' };
    case 'unavailable':
      return { step: 'failed', progress: 0, message: av.note ?? 'Unavailable' };
    case 'ondemand':
      return { step: av.note ? 'failed' : 'requested', progress: 0.02, message: av.note ?? 'Requesting…' };
    case 'preparing':
    default:
      if (av.note === 'Adding to library') {
        step = 'library';
        message = 'Adding to your library';
        progress = 0.92;
      } else if (!hasDownload) {
        step = 'searching';
        message = 'Finding a source';
        progress = 0.18;
      } else if ((av.progress ?? 0) >= 0.99) {
        step = 'mounted';
        message = 'Connected · ready to stream';
        progress = 0.75;
      } else {
        step = 'found';
        message = `Source found · ${pct}%`;
        progress = 0.3 + (av.progress ?? 0) * 0.55;
      }
      return { step, progress, message, etaSec: av.etaSec };
  }
}
