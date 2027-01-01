// Domain model shared by the SPA (MockSource / LiveSource) and the BFF.
// Everything the UI renders is expressed in these types; the BFF maps Jellyfin + Seerr DTOs into them.

import type { MediaCaps, StreamingQuality } from './quality/caps';
import type { QualityPath, SourceInfo } from './quality/path';
import type { LineProfile } from './quality/smartstart';
import type { PrewarmReason, PrewarmResult } from './prewarm';
import type { IndexEntry } from './search/local-index';

export type TitleKind = 'movie' | 'show';
export interface RemoteDevice {
  id: string;
  name: string;
  client: string;
  /** this browser/TV */
  isSelf?: boolean;
  /** can bitstream TrueHD/DTS-HD (e.g. NVIDIA Shield with the Jellyfin Android TV app) */
  lossless?: boolean;
  nowPlaying?: string;
  supportsRemoteControl: boolean;
}

export type RemoteCommand = 'PlayPause' | 'Pause' | 'Unpause' | 'Stop' | 'NextTrack' | 'PreviousTrack' | 'Seek' | 'Rewind' | 'FastForward';

export interface WatchGroup {
  id: string;
  name: string;
  participants: string[];
  state: 'Idle' | 'Waiting' | 'Paused' | 'Playing';
}

export interface WatchTogether {
  list(): Promise<WatchGroup[]>;
  create(name: string): Promise<WatchGroup>;
  join(groupId: string): Promise<WatchGroup>;
  leave(): Promise<void>;
  /** queue the current item for the group */
  setQueue(itemId: string, startSec: number): Promise<void>;
  pause(): Promise<void>;
  unpause(): Promise<void>;
  seek(positionSec: number): Promise<void>;
  /** SyncPlay readiness (live): buffered enough after a seek / join / stall, or stalled — the group waits on it */
  ready?(positionSec: number, isPlaying: boolean): Promise<void>;
  buffering?(positionSec: number, isPlaying: boolean): Promise<void>;
  /** the group this device is in (shared across players: the next episode keeps it) */
  current?(): WatchGroup | null;
  /** a watch-party link to `groupId` that opens `path` (a /play/… page); guests outside the household can join through it */
  partyLink?(groupId: string, path: string): Promise<string>;
  /** open a watch-party link (its ticket): the group to join and the play page to open */
  openParty?(ticket: string): Promise<{ groupId: string; path: string }>;
  /** watch party → TV (server/src/party/pairing.ts): the TV's 6-letter code, its poll, the TVs waiting, and a phone sending a party to one */
  /** one call for all four (pages/PartyTv.tsx builds the paths): GET when body is absent, else POST with that JSON body */
  tv?<T>(path: string, body?: object): Promise<T>;
  /** group state changes + commands from other members */
  subscribe(cb: (e: TogetherEvent) => void): () => void;
}

export interface TogetherEvent {
  type: 'pause' | 'unpause' | 'seek' | 'group';
  positionSec?: number;
  /** type 'group': the group now (null = this device is no longer in one) */
  group?: WatchGroup | null;
  /** who did it, when known (a member joining / leaving; the demo's commands) */
  from?: string;
  change?: 'joined' | 'left' | 'ended';
  /** our own command coming back from the server (applied, not announced) */
  echo?: boolean;
}

/** Where a title stands relative to the NAS. Always rendered as mark + word, never color alone. */
export type AvailabilityState =
  | 'ready' // on the NAS (Jellyfin has it)
  | 'partial' // show with some seasons/episodes on the NAS
  | 'ondemand' // in TMDB, not on NAS, can be requested
  | 'requested' // request exists, awaiting approval / not yet grabbed
  | 'preparing' // being set up (NzbDav mount, nothing is stored)
  | 'unavailable'; // blocklisted / declined / failed

export interface Availability {
  state: AvailabilityState;
  /** 0..1 progress while preparing */
  progress?: number;
  /** estimated seconds until playable */
  etaSec?: number;
  /** optional extra wording, e.g. "Declined" */
  note?: string;
}

export type ImageRef =
  | { kind: 'proc'; seed: string; label: string; variant: 'poster' | 'cover' | 'backdrop' | 'person' | 'still' | 'logo' }
  /** focal: where the subject sits (0..1 from the left / top) when the source knows it; the art is cropped around it. Neither Jellyfin nor TMDB supplies one today (art-fit.css defaults to the upper middle) */
  | { kind: 'url'; url: string; blurhash?: string; focal?: { x: number; y: number } };

export interface UserState {
  /** 0..1 */
  progress?: number;
  positionSec?: number;
  played?: boolean;
  inMyList?: boolean;
  rating?: Rating;
  /** live: a "Notify me when it's ready" watch is pending for this profile (title page offers Cancel) */
  notify?: boolean;
}

export type Rating = 'down' | 'up' | 'love';

/** a title / episode that cannot be downloaded or played yet (shared/release-gate.ts): the UI greys Play / Get and says why */
export interface Unreleased {
  /** the day it can exist (ISO YYYY-MM-DD), when known; the UI stops honouring it once that day has come (stale cached pages) */
  until?: string;
  /** "Not released yet — Nov 20, 2026" / "Not released yet" */
  label: string;
}

export interface TitleSummary {
  /** set while the title is not out: Play / Get are disabled with this label (absent = no restriction) */
  unreleased?: Unreleased;
  /** the listed day (YYYY-MM-DD) of something whose date can't be trusted: it plays as usual and the page mentions the day */
  listed?: string;
  /** a show this profile is caught up on: the episode it waits for, not out yet (the banner's button says its day and opens the show page) */
  nextOut?: { season: number; number: number; unreleased: Unreleased };
  /** ISO date the title comes out, set only while it is still in the future (cards read "Coming Nov 7") */
  releaseDate?: string;
  /** ISO date it came out (or comes out), when known: lets 'available' tell "just released" from "nobody has it" */
  released?: string;
  /** stable id inside evsiu Media: `tmdb-<n>` for TMDB-backed titles, `jf-<guid>` for library-only items, mock ids otherwise */
  id: string;
  kind: TitleKind;
  /** the version of the film this profile is part-way through, when it is not the page's own (shared/cuts.ts) */
  cut?: string;
  tmdbId?: number;
  jellyfinId?: string;
  title: string;
  year: number;
  genres: string[];
  /** certification, e.g. PG-13, TV-MA */
  cert?: string;
  runtimeMin?: number;
  /** 0..10 */
  score?: number;
  popularity?: number;
  /** how many TMDB votes the score rests on (how widely seen: a category search lists the best-known first) */
  votes?: number;
  overview: string;
  poster: ImageRef;
  backdrop: ImageRef;
  availability: Availability;
  /** 4K, HDR10+, Dolby Vision, Atmos, CC, AD */
  badges?: string[];
  user?: UserState;
  /** ISO date Maintainerr will evict this title */
  leavingOn?: string;
  addedOn?: string;
  language?: string;
  /** the title in its own language when it differs ("La casa de papel" for Money Heist): search finds it by either */
  originalTitle?: string;
  collection?: string;
  studio?: string;
  /** title logo art (TMDB logos); the UI falls back to the title in Jost Light */
  logo?: ImageRef;
  /** services where it is popular / available (service ids, best first) — "Popular on Max · Hulu" */
  providers?: string[];
  /** official chart positions, e.g. { netflix: 3 } — "#3 on Netflix" */
  official?: Record<string, number>;
  /** a local preview / trailer the hero may fade in, muted, after 3 s of focus (never a YouTube embed) */
  preview?: string;
  /**
   * round 9: the title's trailer for Netflix / Apple TV-style previews. `local` = a Jellyfin local trailer (play it
   * with POST /api/play/:id { extra: 'trailer' }); `youtube` = TMDB's (via Seerr) YouTube video `key`. Present on the
   * title page; on Home rows only when already known (the UI asks GET /api/trailer/:kind/:id on focus dwell).
   */
  trailer?: TrailerRef;
}

export interface TrailerRef {
  kind: 'local' | 'youtube';
  key?: string;
  name?: string;
  /** other YouTube clips of the title, best first: tried when the key can't be opened */
  alts?: string[];
  /** the title's other videos of the key's own type (other Trailers): the preview may use the sharpest of them (a 4K upload) */
  peers?: string[];
}

/** GET /api/yt/:key/status — a whole YouTube video (a Clips/Teasers shelf item or the Trailer button) served by the BFF as one MP4 */
export interface YouTubeVideoStatus {
  ready: boolean;
  state?: 'ready' | 'pending' | 'failed' | 'idle';
  height?: number;
  codec?: 'avc1' | 'vp09';
  durationSec?: number;
  /** the video URL (carries a short-lived token: a <video> can't send the session header) */
  url?: string;
}
/**
 * Round 11: GET /api/preview/:kind/:id/status — the server-direct preview of a title's YouTube trailer (the BFF resolves
 * it with yt-dlp and copy-muxes a 60 s fragmented MP4: a plain <video>, no YouTube UI, works on every TV).
 */
export interface PreviewStatus {
  ready: boolean;
  /** youtube: a TMDB YouTube trailer (direct clip when ready, else the IFrame fallback); local: a NAS trailer; none */
  kind: 'youtube' | 'local' | 'none';
  state?: 'ready' | 'pending' | 'failed' | 'idle';
  height?: number;
  /** the clip's video codec: avc1 (H.264) or vp09 (VP9, only when the app said this device decodes it smoothly) */
  codec?: 'avc1' | 'vp09';
  /** the trailer's black bars (fractions of the frame), measured on the server: the app zooms to the picture without reading a frame */
  bars?: { top: number; bottom: number; left: number; right: number };
  /** where in the trailer the clip starts (s) — past the studio logos */
  startSec?: number;
  durationSec?: number;
  /** the clip's own length (s): ≤ 60, shorter for a short trailer (a streamed fMP4 doesn't say until it ends) */
  clipSec?: number;
  /** where the clip's picture ends (s from its start): before the trailer's closing black / title card, measured on the server once a
   *  clip is complete. The app leaves the preview (back to the artwork) before it. */
  endSec?: number;
  /** the clip URL (carries a short-lived preview token: a <video> can't send the session header) */
  url?: string;
  /** a complete clip is in the server's RAM (instant, seekable) */
  cached?: boolean;
}

export interface Credit {
  personId: string;
  name: string;
  role: string; // character or job
  department: 'Acting' | 'Directing' | 'Writing' | 'Production' | 'Other';
  photo: ImageRef;
}

export type { PrewarmReason, PrewarmResult, IndexEntry, MediaCaps, QualityPath, SourceInfo };

export interface Episode {
  id: string;
  showId: string;
  season: number;
  number: number;
  title: string;
  overview: string;
  runtimeMin: number;
  still: ImageRef;
  availability: Availability;
  user?: UserState;
  airDate?: string;
  jellyfinId?: string;
  /** set while the episode has not aired (and is not on the NAS) */
  unreleased?: Unreleased;
  /** the listed day (YYYY-MM-DD) of something whose date can't be trusted: it plays as usual and the page mentions the day */
  listed?: string;
}

export interface Season {
  number: number;
  name: string;
  episodes: Episode[];
  availability: Availability;
}

/** a show's specials (deleted scenes, webisodes ...): only those that can be played. `pending`: nobody has looked for the rest yet */
export interface TitleSpecials {
  season?: Season;
  pending?: boolean;
}

/** TMDB facts for the title page (shared/facts.ts) */
export interface TitleFacts {
  status?: string;
  originalTitle?: string;
  originalLanguage?: string;
  /** TMDB original_language as a code ('ja'); originalLanguage is its English name for display */
  originalLang?: string;
  countries: string[];
  spokenLanguages: string[];
  budget?: number;
  revenue?: number;
  companies: { id: number; name: string }[];
  networks: { id: number; name: string }[];
  keywords: string[];
  /** TMDB's own average, 0..10, and how many votes it rests on */
  score?: number;
  votes?: number;
  imdbId?: string;
  homepage?: string;
  /** a movie's US theatrical / digital / physical release dates (ISO) */
  releases?: { theatrical?: string; digital?: string; physical?: string };
  /** a show's next episode to air (ISO date) — shown with a countdown */
  nextEpisode?: { season: number; number: number; airDate: string; title?: string };
  lastAired?: string;
  seasonCount?: number;
  episodeCount?: number;
  showType?: string;
}

/** a YouTube video that isn't the main trailer */
export interface TitleVideo {
  key: string;
  name: string;
  type: 'Trailer' | 'Teaser' | 'Clip' | 'Deleted Scene' | 'Featurette' | 'Behind the Scenes' | 'Bloopers' | 'Opening Credits';
  /** the season it belongs to (0 = specials), when TMDB files it there */
  season?: number;
}

/** one version of a film: the theatrical cut, an extended cut, a director's cut */
export interface TitleCut {
  id: string;
  label: string;
  /** what Play opens: the film's own id for the version its page stands for, "<id>-<cut>" for the others (shared/cuts.ts) */
  titleId: string;
  /** known once a copy of it is on the server */
  runtimeMin?: number;
  /** the others' own state; the first version has the page's */
  availability?: Availability;
  /** this profile's place in this version */
  user?: Pick<UserState, 'progress' | 'positionSec' | 'played'>;
}

export interface TitleExtra {
  id: string;
  title: string;
  kind: 'Trailer' | 'Clip' | 'Deleted scene' | 'Featurette' | 'Behind the scenes' | 'Interview' | 'Version';
  runtimeMin: number;
  play?: string;
  still?: ImageRef;
}

export interface TitleDetail extends TitleSummary {
  /** the film's versions, only when there is more than one to choose from */
  cuts?: TitleCut[];
  /** nobody has looked for other versions yet: GET /api/title/movie/:id/cuts does (one indexer search at most) */
  cutsPending?: boolean;
  /** TMDB facts (status, studios, keywords, release dates, next episode …) — absent for library-only items */
  facts?: TitleFacts;
  /** teasers, clips, deleted scenes, featurettes, behind-the-scenes (YouTube keys) */
  videos?: TitleVideo[];
  /** a show whose seasons' own videos are not read yet: GET /api/title/show/:id/videos has the whole list */
  videosPending?: boolean;
  /** the show has specials: they are asked for after the page is drawn (titleSpecials) */
  specialsPending?: boolean;
  /** season 0, kept apart from `seasons`: never the next episode, never part of "the whole show" */
  specials?: Season;
  tagline?: string;
  cast: Credit[];
  crew: Credit[];
  seasons?: Season[];
  audioLanguages: string[];
  subtitleLanguages: string[];
  /** 2-letter codes of the audio / subtitle tracks the library file really carries (absent when unknown, e.g. a show) */
  audioLangCodes?: string[];
  /** the server can add an audio language this copy lacks ("..." menu > More; AUDIO_REQUESTS=on) */
  canAddAudio?: boolean;
  subtitleLangCodes?: string[];
  source?: { container: string; video: string; audio: string; sizeGb?: number; bitrateMbps?: number; path?: string };
  /** videos that came with the library's copy; `play` = what /play/:id?extra= takes */
  extras: TitleExtra[];
  /** the episode Play/Resume would start for a show */
  nextEpisodeId?: string;
  /** ephemeral library: when this title's files leave the NAS (ISO) and why — "Leaves the NAS in 3 days" */
  nasLeaves?: { at: string; why: string; episode?: string };
  collectionId?: string;
}

export interface PersonCredit {
  title: TitleSummary;
  /** the character (cast) or the job (crew) */
  role: string;
  department: Credit['department'];
  /** round zk: TMDB's facts and the classifier's verdict (shared/people.ts); absent on older servers, the page classifies then */
  side?: 'cast' | 'crew';
  /** TV cast: episodes this person is in */
  episodeCount?: number;
  /** TMDB department of a crew credit (Sound, Camera ...) */
  tmdbDepartment?: string;
  cls?: import('./people').CreditClass;
  /** the year of this person's credit (TV: their first episode, not the year the show began); absent on older servers */
  year?: number;
  /** not out yet: a future date, or announced with no date */
  upcoming?: boolean;
}

/** someone who keeps turning up next to this person in titles on the NAS */
export interface PersonCollaborator {
  personId: string;
  name: string;
  photo: ImageRef;
  /** what they are mostly there as: 'Director', 'Actor' ... */
  role: string;
  /** titles on the NAS they share */
  together: number;
  titles: string[];
}

export interface Person {
  id: string;
  tmdbId?: number;
  name: string;
  knownFor: string;
  bio: string;
  born?: string;
  /** ISO dates, place, other names and links from TMDB (the page prints "Born …, age 54" / "Died …") */
  birthday?: string;
  deathday?: string;
  placeOfBirth?: string;
  alsoKnownAs?: string[];
  imdbId?: string;
  homepage?: string;
  photo: ImageRef;
  credits: PersonCredit[];
  /** round zk: role labels (search cards, the People filter) and the titles they are known for */
  roles?: string[];
  knownForTitles?: string[];
  /** TMDB's popularity of the person (search: a famous name beats an unknown namesake) */
  popularity?: number;
}

export interface Profile {
  id: string;
  name: string;
  avatarSeed: string;
  /** an avatar id from shared/avatar-catalog.json (a TMDB title poster); falls back to one derived from the name */
  avatar?: string;
  /** an uploaded picture (stored as the Jellyfin user image) */
  image?: ImageRef;
  /** round 11: bumped on every picture change; signed-in devices refresh the picture when it moves */
  avatarVersion?: number;
  /** the profile's picture exactly as Jellyfin keeps it (the rendered avatar tile, or the uploaded photo): for apps that
   *  can't draw the avatar themselves, e.g. evsiu Home's Who's watching on the TV box */
  tile?: ImageRef;
  isAdmin: boolean;
  isKids: boolean;
  /** highest allowed certification, e.g. 'PG' */
  maxCert?: string;
  hasPin: boolean;
  /** how this profile unlocks: an app PIN (4–8 digits, kept by evsiu Media), the Jellyfin password, or nothing */
  pinKind?: 'pin' | 'password' | 'none';
  /** an app PIN's length when known (4–8): the PIN pad submits by itself at that length; otherwise OK submits */
  pinLength?: number;
}

// ---------- round 5: profiles & sharing ----------
export interface ProfileLimits {
  /** simultaneous streams (Jellyfin MaxActiveSessions; also enforced by the BFF) */
  maxStreams?: number;
  /** cap for streams outside the home network (Tailscale / remote), Mbps — the home upload is 18 Mbps in total */
  remoteMbps?: number;
  /** Seerr request quotas: requests per `quotaDays` */
  movieQuota?: number;
  tvQuota?: number;
  quotaDays?: number;
}

export interface AdminProfile extends Profile {
  limits: ProfileLimits;
  createdAt?: string;
  createdBy?: string;
  /** created by redeeming this invite */
  inviteId?: string;
  seerrUserId?: number;
  /** has 2FA enrolled (admins) */
  twoFactor?: boolean;
  /** round 11: the change was saved but Jellyfin didn't take the picture (its own apps show the old one) */
  warning?: string;
}

export interface NewProfileInput {
  name: string;
  /** 4–8 digits; empty = no PIN */
  pin?: string;
  avatar?: string;
  /** a kids profile: highest certification allowed (G, PG, PG-13, TV-Y, TV-Y7, TV-G, TV-PG, TV-14) */
  kidsMax?: string | null;
  limits?: ProfileLimits;
}

export interface ProfilePatch {
  name?: string;
  /** a new PIN; null removes it */
  pin?: string | null;
  avatar?: string;
  kidsMax?: string | null;
  limits?: ProfileLimits;
}

export interface Invite {
  id: string;
  label?: string;
  createdAt: string;
  expiresAt: string;
  maxUses: number;
  uses: number;
  revoked: boolean;
  kidsMax?: string;
  limits?: ProfileLimits;
  /** active = can still be redeemed */
  active: boolean;
}

export interface CreatedInvite {
  invite: Invite;
  /** shown once: XXXX-XXXX-XXXX */
  code: string;
  url: string;
  /** QR code of the link (server-rendered SVG), absent in the demo */
  qrSvg?: string;
}

/** what an invitee sees before redeeming (no secrets) */
export interface InvitePublic {
  valid: boolean;
  reason?: string;
  label?: string;
  serverName: string;
  expiresAt?: string;
  kids?: boolean;
}

export interface RedeemInput {
  name: string;
  pin?: string;
  avatar?: string;
}

export interface AuditEntry {
  id: number;
  at: string;
  actor?: string;
  actorName?: string;
  action: string;
  target?: string;
  ip?: string;
  ok: boolean;
  detail?: Record<string, unknown>;
}

export interface TwoFactorStatus {
  /** an authenticator app is set up */
  enrolled: boolean;
  /** this session passed a code recently (admin actions are allowed) */
  verified: boolean;
  /** admin actions need 2FA (enrolled, or REQUIRE_ADMIN_2FA) */
  required: boolean;
}

export interface TwoFactorSetup {
  secret: string;
  uri: string;
  /** QR code of `uri` as an SVG string (server-rendered), absent in the demo */
  qrSvg?: string;
}

export interface ProtectedTitleView {
  titleId?: string;
  title: string;
  kind: 'movie' | 'series';
  reason: string;
  viewers: { profile: string; name: string; state: 'watching' | 'finished' | 'abandoned'; lastActivity: string; place?: string }[];
  keepEpisodes: { season: number; episode: number; assumed?: boolean }[];
  protectedUntil: string;
}

/** one planned removal (GET /api/admin/janitor `plan`) */
export interface JanitorPlanView {
  titleId?: string;
  kind: 'movie' | 'episode' | 'series';
  title: string;
  sizeBytes: number;
  action: 'delete-movie' | 'delete-episode' | 'delete-series';
  reason: 'finished' | 'unstarted' | 'idle' | 'series-done' | 'never-arrived';
  why: string;
  /** when it is due (ISO) */
  at: string;
}

/** what is on the NAS now, and when it leaves */
export interface JanitorOnNasView {
  titleId?: string;
  kind: 'movie' | 'series';
  title: string;
  sizeBytes: number;
  /** ISO; null = not while someone needs it */
  leavesAt: string | null;
  why: string;
  reason: string;
}

export interface JanitorRunView {
  at: string;
  trigger: 'schedule' | 'manual';
  mode: 'on' | 'dry' | 'off';
  done: number;
  freedBytes: number;
  errors: string[];
  /** nothing was deleted because a safety check failed (Jellyfin unreachable, …) */
  held?: string;
  actions: { title: string; action: string; reason: string; ok: boolean; dry: boolean }[];
}

/** POST /api/admin/clear-media: "Clear all downloaded media" (dry-run counts, then the confirmed run) */
export interface ClearMediaView {
  /** nothing was deleted (a preview, or a gate was closed) */
  dryRun: boolean;
  movies: number;
  /** series that hold downloaded episodes (removed whole, files included) */
  series: number;
  /** downloaded episode files in those series */
  episodeFiles: number;
  totalBytes: number;
  /** titles that would go (or went) */
  items: { title: string; kind: 'movie' | 'series'; sizeBytes: number; files: number }[];
  /** left alone, with the reason (outside the allowed folders, still downloading, someone is watching) */
  skipped: { title: string; why: string }[];
  /** the keys the real run needs: JANITOR=on and FULL_CLEAR_DELETE=on */
  gates: { janitor: 'on' | 'dry' | 'off'; fullClearDelete: boolean; canDelete: boolean; missing: string[] };
  /** a preview hands back a one-time token (10 minutes, bound to this exact list) that the confirmed run must send */
  confirm?: string;
  /** the confirmed run: what was removed */
  done?: number;
  freedBytes?: number;
  errors?: string[];
  /** nothing was removed because a safety check failed (Jellyfin's watch state couldn't be saved first, …) */
  held?: string;
  /** what is never touched, for the screen */
  kept: string[];
}

/** zk-manage: one thing the media app manages on the NAS (a film, or a series with its downloaded episodes) */
export interface ManageItem {
  /** stable selection id: "<arr>:<kind>:<arrId>" */
  id: string;
  titleId?: string;
  /** 'replay': a sports replay (Watch replay) stored on the NAS */
  kind: 'movie' | 'series' | 'replay';
  title: string;
  /** replays: the league it belongs to */
  league?: string;
  app: string;
  sizeBytes: number;
  files: number;
  /** ISO of the (first) import; null = unknown */
  addedAt: string | null;
  /** ISO, any profile's last play of it; null = never played */
  lastWatchedAt: string | null;
  /** profiles part-way through it */
  watching: number;
  /** ISO; null = the janitor will not remove it while someone needs it */
  leavesAt: string | null;
  /** deletable here? false = kept (someone is watching it, still downloading) */
  protectedWhy?: string;
}

/** GET /api/admin/manage */
export interface ManageView {
  enabled: boolean;
  mode: 'on' | 'dry' | 'off';
  items: ManageItem[];
  totalBytes: number;
  /** files outside the NAS media folders (personal media): never listed, never touched */
  outsideRoots: number;
  /** can a delete be undone from the arr's recycle bin? */
  recycle: { known: boolean; recoverable: boolean; days?: number; where: string[] };
  /** read-only: caches the app keeps (pictures are never deleted here) */
  caches: { label: string; bytes: number; note: string }[];
  /** the full-clear's keys, for the disabled "Clear all downloaded media" row */
  gates: ClearMediaView['gates'];
  /** most titles one delete request may carry */
  deleteMax: number;
  /** the days the arrs keep deleted files (0/unknown: permanent) */
  retentionNote: string;
}

/** POST /api/admin/manage/delete (preview first: dryRun or no confirm token) */
export interface ManageDeleteView {
  dryRun: boolean;
  items: { id: string; title: string; kind: 'movie' | 'series' | 'replay'; sizeBytes: number; files: number }[];
  skipped: { title: string; why: string }[];
  totalBytes: number;
  recycle: ManageView['recycle'];
  confirm?: string;
  done?: number;
  freedBytes?: number;
  errors?: string[];
  held?: string;
}

/** GET /api/admin/janitor */
export interface JanitorStatus {
  mode: 'on' | 'dry' | 'off';
  /** Radarr / Sonarr configured */
  enabled: boolean;
  nextRunAt: string | null;
  lastRun: JanitorRunView | null;
  plan: JanitorPlanView[];
  onNas: JanitorOnNasView[];
  totalBytes: number;
  rules: { finishedGraceH: number; unstartedDays: number; idleDays: number; everyMin: number; roots: string[] };
  /** files outside the allowed folders, never touched */
  skipped: number;
}

export type RowLayout = 'landscape' | 'poster' | 'top10' | 'episode' | 'genre' | 'event';

export interface RowItem {
  title: TitleSummary;
  /** for Next Up / episode rows */
  episode?: Episode;
  caption?: string;
  /** Top 10 rows from an official chart: the published position (else the row position is the rank) */
  rank?: number;
  /** this item can be removed from its row (an in-progress title in Up Next: DELETE /api/continue/:id) */
  removable?: boolean;
}

export interface Row {
  id: string;
  title: string;
  layout: RowLayout;
  items: RowItem[];
  /** optional: genre tiles */
  genres?: Genre[];
  /** removable rows (Continue Watching) allow per-item removal */
  removable?: boolean;
  seeAll?: string;
  /** small line under the row title (e.g. "Official · US · week of 2026-10-04") */
  note?: string;
  /** the service a row speaks for */
  service?: string;
  /** a season row: the calendar days (YYYY-MM-DD) it is in season; the app shows it only when its viewer's own day is one of them */
  seasonDays?: string[];
}

export interface HomeData {
  hero: TitleSummary[];
  rows: Row[];
  /** data-source attribution lines shown at the foot of the page (TMDB / JustWatch / Netflix) */
  attribution?: string[];
}

/** GET /api/brands: signed proxy images for the brand shelf (shared/catalog/brands.ts holds the registry) */
export interface BrandArt {
  logos: Record<string, ImageRef>;
  /** a tile's own studio art (a file dropped into the BFF's brand-art folder), by brand id: a same-origin URL; absent = the drawn placeholder scene */
  backgrounds?: Record<string, string>;
  /** brand ids whose studio / network mark is still being looked up, or whose page could not be checked yet: the client asks again in a few seconds instead of keeping the lettering for the session */
  pending?: string[];
  /** tiles that retired on their own (a service that is gone or no longer big, a studio with nothing to show): left off the shelf and out of "Inside …" */
  retired?: string[];
  /** tiles the server added on its own (new big streaming services, confirmed over several days): shown like any other tile */
  added?: import('./catalog/tile-scout').AddedTile[];
}

export interface ServicePage extends HomeData {
  service: { id: string; label: string };
  /** the service could not be resolved / has no data source here (demo without TMDB) */
  unavailable?: string;
}

export interface Genre {
  id: string;
  name: string;
  tmdbMovieId?: number;
  tmdbTvId?: number;
  seed: string;
}

export interface BrowseFilters {
  kind?: TitleKind | 'all';
  genre?: string;
  decade?: number; // 1990
  minScore?: number;
  maxRuntime?: number;
  minRuntime?: number;
  is4k?: boolean;
  language?: string;
  where?: 'all' | 'nas' | 'ondemand';
  /** only what this streaming service carries in the household's region (a service page's "See all"); an id from shared/catalog/services */
  service?: string;
  sort?: 'popular' | 'newest' | 'oldest' | 'az' | 'score' | 'added';
  page?: number;
}

/** One page of Browse results; `hasMore` → ask for `page + 1` (Seerr discover pages through the whole catalog). */
export interface BrowseResult {
  items: TitleSummary[];
  /** total matching titles upstream (approximate for discover: TMDB's count before local filters) */
  total: number;
  page?: number;
  hasMore?: boolean;
}

export interface SearchResults {
  query: string;
  interpretation?: string; // "90s · Sci-Fi"
  corrected?: string; // typo correction actually used
  top?: SearchHit;
  people: Person[];
  movies: TitleSummary[];
  shows: TitleSummary[];
  genres: Genre[];
  /** brands, services and collections whose name matches ("ghibli" → the Studio Ghibli page) */
  places?: SearchPlace[];
  /** every match there is (the lists above carry at most one answer's worth; the paged search has the rest) */
  totals?: { movies: number; shows: number; library: number; available: number };
}

/** a theme / holiday / mood chip (shared/search/themes.json) */
export interface ThemeChip {
  id: string;
  label: string;
  group: 'holidays' | 'moods' | 'occasions' | 'plots' | 'real' | 'styles';
  blurb?: string;
  /** inside its seasonal window right now */
  inSeason?: boolean;
}

export interface SearchQuery {
  q: string;
  /** a theme landing page: the theme's id instead of (or beside) a query */
  theme?: string;
  kind?: TitleKind | 'all';
  where?: 'all' | 'nas' | 'ondemand';
  /** genre id (shared/genres.ts) */
  genre?: string;
  decade?: number;
  minScore?: number;
  sort?: 'relevance' | 'popular' | 'newest' | 'score' | 'az' | 'added';
  page?: number;
  pageSize?: number;
  /** search the words as typed (no spelling correction): "Search instead for ..." */
  exact?: boolean;
  /**
   * server-internal (the routes never set it): a SHARED row's search (Home's season rows), the same on every install: the TMDB lists alone in
   * their own order, nothing from this server's library or indexers, TMDB itself for the text search when the token is set
   */
  shared?: boolean;
}

/**
 * One page of search results, nothing silently cut: `total` is every match (library + obtainable), `counts` the facet numbers for the chips,
 * `items` the page (in-library titles first, then the ones that can be got). Page 1 also carries people, categories, themes and suggestions.
 */
export interface SearchPage {
  query: string;
  theme?: ThemeChip;
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  counts: { all: number; movies: number; shows: number; library: number; available: number };
  items: TitleSummary[];
  /** a shared search (SearchQuery.shared) whose lists did not all answer: not the full answer, ask again */
  incomplete?: boolean;
  /** item id → the fields that matched ("title", "overview", "tags", "keywords", "cast" ...) */
  why?: Record<string, string[]>;
  top?: SearchHit;
  people?: Person[];
  genres?: Genre[];
  places?: SearchPlace[];
  /** themes the query matched (shown as chips above the results) */
  themes?: ThemeChip[];
  /** related themes to try next (also offered when little was found) */
  related?: ThemeChip[];
  didYouMean?: string;
  corrected?: string;
  interpretation?: string;
  sources: { library: number; obtainable: number; /** every obtainable match was read (false: more exist upstream, "Load more" fetches them) */ complete: boolean; /** what TMDB itself lists for a service / studio search (movies + shows): the real size of the catalogue, shown while only part is read */ upstreamTotal?: number; upstreamMovies?: number; upstreamShows?: number; /** of the titles read, how many an indexer was already asked about and has */ confirmed?: number; /** TMDB lists more than it will serve (10,000 per type): the size is a floor, the list shows the most popular 10,000 */ upstreamCapped?: boolean };
}

export interface ThemeList {
  groups: { id: ThemeChip['group']; title: string; themes: ThemeChip[] }[];
  /** in season today (Home highlights these), most specific first */
  inSeason: ThemeChip[];
}

/** one "how many can be watched" figure: titles with a copy an indexer can supply, estimated from a random sample of TMDB's released titles */
export interface ReachEstimate {
  /** best estimate (never below what is on the NAS) */
  estimate: number;
  /** 95 % range */
  low: number;
  high: number;
  /** random titles asked about so far (the sample) */
  checked: number;
  /** false until every popularity tier has enough answers to say anything */
  ready: boolean;
  /** the 95 % range is within ±10 % of the estimate: shown alone; until then the range is shown with it (absent from older servers) */
  precise?: boolean;
}

/** GET /api/stats: the Settings > Stats numbers (cached on the server; the page never waits on an indexer) */
export interface AppStats {
  at: string;
  /** on the NAS right now (the library index: Jellyfin minus ghosts and missing files) */
  library: { movies: number; shows: number; episodes: number };
  /** what can be played on demand; null when the server has no TMDB token or no indexer to ask */
  reach: { movie: ReachEstimate; show: ReachEstimate } | null;
  /** this profile's watching (the progress ledger) */
  you: { movies: number; episodes: number; hours: number };
}

/** why a title can't be got (Settings > Can't get, server/src/catalog/gaps.ts) */
export type CantGetCause = 'indexer' | 'provider' | 'lq-only';

export interface CantGetEntry {
  key: string;
  kind: 'movie' | 'show' | 'episode';
  title: string;
  year?: number;
  tmdbId?: number;
  /** a person tried it, or the Stats sample asked about it */
  origin: 'tried' | 'sampled';
  /** indexer: no indexer we use lists it · provider: listed, every good copy taken down · lq-only: only low-quality groups have it ·
   * checking: not classified yet · available: a re-check found a usable copy */
  status: CantGetCause | 'checking' | 'available';
  detail?: string;
  since: string;
  checkedAt?: string;
  availableAt?: string;
  /** a public Usenet search engine's answer (indexer gaps): posts of this title and how many are complete there */
  elsewhere?: { posts: number; complete: number; source: string; sample?: string };
}

/** GET /api/cant-get */
export interface CantGet {
  at: string;
  counts: { indexer: number; provider: number; lqOnly: number; checking: number; availableNow: number };
  /** indexer gaps with a complete post on a public Usenet search engine (an indexer would fill these) */
  postedElsewhere: number;
  recommendation: { pick: 'indexer' | 'provider' | 'none'; text: string };
  /** what the list was checked against: enabled indexers and Usenet provider(s) */
  sources: { indexers: string[]; providers: string[] } | null;
  /** the last time an indexer or provider was added / changed (every entry was re-checked after it) */
  sourcesChangedAt?: string;
  entries: CantGetEntry[];
}

/** GET /api/diag/catalog-coverage (admin): what each rail returned, what was eligible and why items were dropped */
export interface CatalogCoverage {
  at: string;
  library: {
    jellyfinReports: { movies: number; series: number; total: number };
    searchable: { movies: number; series: number; total: number };
    dropped: { reason: string; count: number; examples: string[] }[];
    indexedAt: string | null;
    indexMs: number | null;
    /** items per field the search can match (so a library with no overviews / tags is visible) */
    fieldCoverage: { overview: number; tags: number; genres: number; people: number; studios: number; tagline: number; originalTitle: number; tmdbId: number };
  };
  rails: { page: string; id: string; title: string; returned: number; eligible: number; dropped: { reason: string; count: number }[]; seeAll: string | null; capped: boolean; sample: string[] }[];
  themes: { total: number; inSeason: string[]; keywordsResolved: number; keywordsUnresolved: string[] };
  notes: string[];
}

export interface SearchPlace {
  kind: 'brand' | 'service' | 'collection';
  id: string;
  title: string;
  subtitle?: string;
}

export type SearchHit = { type: 'title'; title: TitleSummary } | { type: 'person'; person: Person } | { type: 'genre'; genre: Genre };

import type { GameDetail, TeamPage, PlayerPage, F1Season, Scoreboard, SportNewsItem, SportClip, Standings, LeagueLeaders } from './sports';
import type { ExtraQuery, SportsExtra } from './sports-data';

export interface SportsEvent {
  id: string;
  league: string;
  title: string;
  startsAt: string;
  status: 'live' | 'upcoming' | 'replay';
  /** airing on a live channel (Sportarr event matched to the guide) */
  channel?: { id: string; number: number | string; name: string; live: boolean; programId?: string };
  /** final or current score; hidden while spoiler-free is on */
  score?: string;
  art: ImageRef;
  availability: Availability;
  titleId?: string;
}

export interface LiveProgram {
  id: string;
  title: string;
  start: string;
  end: string;
  genre?: string;
  /** "S3 · E12 · The Long Night" */
  episode?: string;
  overview?: string;
  isSports?: boolean;
  isNews?: boolean;
  isKids?: boolean;
  isMovie?: boolean;
  /** first airing (not a rerun) */
  isNew?: boolean;
  /** the guide marks it a rerun / a premiere (live sports keeping: a rerun is never kept as a game) */
  isRepeat?: boolean;
  isPremiere?: boolean;
  /** from the guide's genres: 'event' = listed under "Sports" (a game, race, match), 'talk' = a sports talk show, documentary or
   *  classic replay. Unset when the guide gives no sports genre. */
  sportKind?: 'event' | 'talk';
  /** recurring series (series recordings) */
  seriesId?: string;
  /** a recording is scheduled / running for this airing */
  timerId?: string;
  seriesTimerId?: string;
}

export interface LiveChannel {
  id: string;
  /** "7.1" for antenna sub-channels, "1004" for streaming (M3U) channels */
  number: number | string;
  name: string;
  logoSeed: string;
  logo?: ImageRef;
  /** the logo's real pixel size and the tile ground chosen for it (shared/logo.ts); absent until the logo has been cached and measured */
  logoW?: number;
  logoH?: number;
  logoBg?: string;
  logoBg2?: string;
  /** share of the (trimmed) logo's box its ink covers, 0..1: a solid plate is heavier than thin lettering, so it is shown a little smaller */
  logoFill?: number;
  /** where it comes from: an antenna through the HDHomeRun, or a free streaming (FAST) playlist */
  source?: 'antenna' | 'streaming' | 'iptv';
  favorite?: boolean;
  /** ids of the same channel listed again by another tuner / playlist (merged into this one; playback resolves by name, so their streams stay failover candidates) */
  altIds?: string[];
  /** the BFF found the channel off air (playback failed twice in a row, or every stream was down): the guide greys it and puts it last; it lapses by itself */
  dead?: boolean;
  hd?: boolean;
  /** a category (News, Sports, Movies …): from the iptv-org playlist's group, when the channel comes from it */
  group?: string;
  /** a re-stream of a paid channel that plays only through a VPN: 'on' = the VPN is up, 'off' = none, so it won't play (Settings › Setup) */
  vpn?: 'on' | 'off';
  programs: LiveProgram[];
}

export interface Recording {
  /** a playable title id */
  id: string;
  title: string;
  episode?: string;
  channelId: string;
  channelName: string;
  start: string;
  end: string;
  status: 'recording' | 'completed' | 'failed';
  programId?: string;
  seriesTimerId?: string;
  /** Jellyfin's own picture, else the series art */
  image?: ImageRef;
  /** the channel's logo (the designed fallback tile shows it on a neutral ground) */
  channelLogo?: ImageRef;
  /** a real frame cut from the finished recording (preferred over `image`) */
  still?: ImageRef;
  /** seconds watched / total */
  progress?: number;
}

export interface Timer {
  id: string;
  programId: string;
  channelId: string;
  channelName: string;
  title: string;
  start: string;
  end: string;
  status: 'scheduled' | 'recording' | 'conflict';
  seriesTimerId?: string;
}

export interface SeriesTimer {
  id: string;
  title: string;
  channelId?: string;
  channelName?: string;
  /** record only new airings */
  newOnly: boolean;
  anyChannel: boolean;
}

export interface RecordingsData {
  recordings: Recording[];
  scheduled: Timer[];
  series: SeriesTimer[];
}

/** what a live-channel play session knows about the channel (overlay, channel up/down, Start over, Record) */
export interface LiveInfo {
  channelId: string;
  number: number | string;
  name: string;
  /** the channel's real logo, when it has one (the overlay shows it instead of the printed name) */
  logo?: ImageRef;
  now?: LiveProgram;
  next?: LiveProgram;
  /** a recording of the current programme exists: Start over plays it from the beginning */
  startOverId?: string;
  /** the channel is one of the viewer's favourites (the play bar's star) */
  favorite?: boolean;
  /** the live game this channel is airing right now, when exactly one known game matches (shared/venue-link.ts); drives the play-location overlay */
  game?: { league: string; id: string; until: string };
}

export interface MediaSegment {
  type: 'Intro' | 'Outro' | 'Recap' | 'Preview' | 'Commercial';
  startSec: number;
  endSec: number;
}

export interface Track {
  index: number;
  label: string;
  language: string;
  codec?: string;
  isDefault?: boolean;
  url?: string; // external subtitle url (vtt / ass / sup)
  /** subtitles only: the cues around a position, window by window (`${cues}/<window>.vtt`, WIN_SEC each, file timestamps), read
   *  straight from the file (a PGS track: `<window>.sup`, its bitmaps; an ASS track: its plain text): shows at once where `url` (the whole track) first waits for the whole film to be read */
  cues?: string;
  /** how the player renders it: WebVTT track, libass (ASS/SSA), canvas (PGS); 'burn-in' = only by re-encoding video */
  format?: 'vtt' | 'ass' | 'pgs' | 'burn-in';
  /** the dialect / regional variant the track's tag or title names ('zh-yue' Cantonese, 'zh-hant', 'es-419', 'pt-br'...; shared/langvariant.ts).
   *  Absent when the file doesn't say: the label then stays the plain language */
  variant?: string;
  /** subtitles only: made by translating real track `from` into this language (server/src/playback/subtranslate.ts). Labelled
   *  "Translated"; chosen automatically only when no real track in the language exists */
  translated?: { from: number };
  /** subtitles only: not in the copy; looked for on the subtitle sites while the title plays (shared/subs/online.ts) */
  online?: boolean;
  /** made from the film's sound when no subtitle site has any (shared/subs/speech.ts) */
  sound?: boolean;
  /** subtitles only: another track of the same language and kind (plain / Forced / SDH / Commentary) is the one to offer.
   *  Kept in the list so native players can still map indexes to the file's embedded tracks; menus leave it out. */
  dup?: boolean;
}

export interface Trickplay {
  url: (index: number) => string;
  /** serialisable template, `{index}` replaced */
  urlTemplate: string;
  width: number;
  height: number;
  tileCols: number;
  tileRows: number;
  intervalSec: number;
  count: number;
}

export interface AdInfo {
  id: string; name: string; url: string;
  /** length in seconds, when the server could read it (the countdown and the sports chrome use it before the video's own metadata) */ durSec?: number;
  /** MIME type and RFC 6381 codecs: a player leaves out an ad its browser says it cannot play */ type?: string; codecs?: string;
}
/** an ad as Settings > Ads lists it (server/src/ads/library.ts) */
export interface AdItem extends AdInfo { bytes: number; /** a small still */ thumb: string; /** when the file was added or last changed (ms) */ at: number; width?: number; height?: number }
/** an import on its way: uploading (bytes so far), converting, or failed (with the reason) */
export interface AdJob { id: string; name: string; state: 'uploading' | 'preparing' | 'failed'; received: number; total: number; at: number; error?: string }
export interface AdLibraryState { ads: AdItem[]; jobs: AdJob[]; /** the server can convert imports (ffmpeg present) */ canImport: boolean }
/** Settings > Ads > Your ads: managing the ads folder (admin profiles) */
export interface AdLibraryApi {
  state(): Promise<AdLibraryState>;
  /** upload one video in parts; `onProgress` gets 0..1; resolves once the server has every byte (it converts afterwards) */
  importFile(file: Blob, name: string, onProgress?: (frac: number) => void, signal?: AbortSignal): Promise<AdJob>;
  rename(id: string, name: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** cancel an upload or dismiss a failed one */
  dismiss(jobId: string): Promise<void>;
}

export interface PlaybackSession {
  /** the title's original language (TMDB original_language, ISO 639-1), when the BFF knows it: the client remembers it so the
   *  original-language rule's subtitles and the title sheet know it without the title page */
  originalLanguage?: string;
  /** live channel whose best rendition delivered its first segment slowly last time: the player starts on the lowest rendition and steps up (instead of starting on the best) */
  liveSafeStart?: boolean;
  /** a live play from outside the home network: the most Mbit/s this session may carry (the profile's remote cap); the player starts on a rendition that fits it */
  liveLinkCapMbps?: number;
  itemId: string;
  titleId: string;
  playSessionId: string;
  mediaSourceId: string;
  url: string;
  protocol: 'hls' | 'direct';
  startSec: number;
  durationSec: number;
  title: string;
  subtitle?: string;
  segments: MediaSegment[];
  chapters: { name: string; startSec: number }[];
  /** the video's frames per second (the TV app switches the display to it before the first frame) */
  frameRate?: number;
  audioTracks: Track[];
  subtitleTracks: Track[];
  trickplay?: Omit<Trickplay, 'url'>;
  next?: { titleId: string; episodeId: string; label: string; still: ImageRef };
  /** the episode before this one (Previous episode in the player) */
  prev?: { titleId: string; episodeId: string; label: string; still: ImageRef };
  quality: string;
  /** trailers, extras, live channels: no resume point is written (the stop is still reported) */
  ephemeral?: boolean;
  /** a test or measurement play: nothing it does moves the profile's saved places, here or in Jellyfin */
  untracked?: boolean;
  /** a trailer / preview play: never counted against the profile's screen limit; reports only its stop */
  preview?: boolean;
  /** what reaches the screen and speakers, in words, plus why */
  qualityPath?: QualityPath;
  /** the audio track this session plays, chosen by the BFF or asked for by the person: what the audio menu shows as on */
  audioIndex?: number;
  /** the audio track the BFF chose (sent to Jellyfin as AudioStreamIndex) and why */
  audioChoice?: { index: number; reason: string; mode: 'bitstream' | 'decode' | 'convert' };
  source?: SourceInfo;
  audioOut?: { codec: string; channels: number; passthrough: boolean };
  bitrateMbps?: number;
  /** the server converts the picture: the most it sends (Mbps); `fixed` = Original was picked, so it is never lowered without asking */
  convert?: { mbps: number; fixed?: boolean };
  peakMbps?: number;
  /** "Who's on screen" */
  cast?: Credit[];
  /** server-side pre-buffer (BFF warming the rclone cache); local = the file is on the NAS's own disks */
  warm?: { id: string; local: boolean };
  /** subtitles burned into the picture (explicit choice; the video is re-encoded) */
  burnedInSubtitles?: boolean;
  /** live channel playback */
  live?: LiveInfo;
  /** the start of the file was served from the NAS's RAM head store */
  headCached?: boolean;
  /** a download: the size of the file it is cut from */
  fileBytes?: number;
}

/** Status of a server-side warm-up (GET /api/warm/:id). */
export interface WarmInfo {
  state: 'local' | 'queued' | 'warming' | 'done' | 'error' | 'cancelled';
  warmedBytes: number;
  ingestMbps: number | null;
  plan: { mode: 'now' | 'prebuffer' | 'choice'; waitSec: number; headBytes: number; R: number; bottleneck: 'ingest' | 'client' | 'none'; probedShare: number; fallbackMbps: number; label: string; reason?: string } | null;
  etaSec: number | null;
  ready: boolean;
}

export type PrepareStep = 'requested' | 'searching' | 'found' | 'mounted' | 'library' | 'ready' | 'failed';

export interface PrepareEvent {
  step: PrepareStep;
  /** 0..1 */
  progress: number;
  message: string;
  etaSec?: number;
  /** round 8: what Radarr/Sonarr report right now (shared/prepare-stage.ts) */
  stage?: PrepareStage;
  /** round 8: nothing is moving and waiting alone won't fix it (no releases, indexers or download client down) */
  stalled?: boolean;
  /** real download numbers from Radarr / Sonarr's queue (only while a release is actually loading): total size and what is left */
  sizeBytes?: number;
  leftBytes?: number;
  /** the server's memory of this preparation (server/src/pipeline/prepare-track.ts): survives leaving and coming back, only moves forward */
  elapsedMs?: number;
  reachedMs?: Partial<Record<PrepareStep, number>>;
  /** what this usually takes here, in seconds (median of finished ones, else a default) */
  typicalSec?: number;
  typicalFrom?: 'history' | 'default';
  // ---- docs/notes/pipeline-assessment-2026-11-05.md: honest-progress payload. Every field below is optional and additive (old clients ignore them) ----
  /** the stage the pipeline is in right now (not clamped forward like `step`: a retry reports 'searching' again; use `retries`) */
  stageId?: PrepareStageId;
  /** real sub-progress inside the current stage, only when something measures it (the arr queue's size / sizeleft, AltMount's queue) */
  sub?: PrepareSub;
  /** where the chosen release waits in AltMount's queue (imports are serial): `ahead` = releases in front of it, `total` = queue length */
  queue?: { ahead: number; total: number };
  /** copies of this item that failed (taken down, import refused) since the search began; the pipeline tried or is trying another */
  retries?: number;
  /** the release being fetched: indexer name, size, release group, protocol (never a URL, guid or key) */
  source?: PrepareSource;
  /** how many indexers the running search covers */
  indexers?: number;
  /** a season / whole show: how many episodes are queued / imported / failed in this request so far */
  items?: { queued: number; imported: number; failed: number };
  /** ms since anything visible last changed (stage, sub-progress, retries, queue position) by the server's clock: survives a re-opened screen */
  idleMs?: number;
  /**
   * Radarr / Sonarr (or AltMount's queue) did not answer on the last poll(s): everything else in this event is the LAST GOOD state held (never reset,
   * never a failure by itself). `failsInSec` = how long until the server gives up and says so (arr only). Cleared by the next good read.
   */
  degraded?: PrepareDegraded;
  /** the event is the last good state held while `degraded` (convenience: a client that ignores `degraded` can still grey the numbers) */
  stale?: boolean;
}

export interface PrepareDegraded {
  /** which service is not answering */
  source: 'arr' | 'altmount';
  /** ms epoch of the first failed read of this run of failures */
  since: number;
  /** a short plain-language reason ("Sonarr answered 503", "timed out") */
  reason: string;
  /** seconds until a held state turns into a failure with a reason (arr only; absent for the AltMount queue, which is a bonus signal) */
  failsInSec?: number;
}

/** the pipeline's stages in order (shared/prepare-progress.ts holds their weights) */
export type PrepareStageId = 'request' | 'adding' | 'searching' | 'chosen' | 'fetching' | 'importing' | 'library' | 'verifying' | 'ready';

export interface PrepareSub {
  kind: 'bytes' | 'items';
  done: number;
  total: number;
}

export interface PrepareSource {
  indexer?: string;
  sizeBytes?: number;
  group?: string;
  protocol?: string;
}

/** the honest state of a request inside Radarr/Sonarr (queue + history + search command + health) */
export type PrepareStage =
  | 'searching' | 'grabbed' | 'queued' | 'delayed' | 'downloading' | 'importing' | 'import-blocked'
  | 'failed-download' | 'no-releases' | 'no-release' | 'not-released' | 'indexers-down' | 'downloader-down'
  /** the file is in the library and the Ready probe is checking it plays (never a Ready, never a 100 %) */
  | 'verifying';

/** one title's own choices (Round 16); anything missing follows the profile's Settings */
export interface TitlePrefs {
  audioLang?: string;
  subtitleLang?: string;
  quality?: StreamingQuality;
}

export interface Settings {
  quality: StreamingQuality;
  autoplayNext: boolean;
  /** ask "Resume or start over?" before a started title plays; off = it just carries on from where you were */
  askResume: boolean;
  autoplayPreviews: boolean;
  /** previews play with sound (after a user activation on the web; ramped in, muted again when focus moves on) */
  previewSound: boolean;
  /** preview volume 0–100 (web / desktop slider next to the sound toggle) */
  previewVolume: number;
  /** the preview level is per device (shared/previewVolume.ts); this copy is only the start value for a computer that never chose one.
   *  'match' (default): previews play at the volume the player is set to; 'custom': previewVolume (never above the player's) */
  previewVolumeMode: 'match' | 'custom';
  /** player volume 0–100 and mute (web / desktop; also kept in localStorage for the next session) */
  playerVolume: number;
  playerMuted: boolean;
  stillWatchingAfter: number; // episodes
  subtitleSize: 'small' | 'medium' | 'large';
  subtitleStyle: 'plain' | 'shadow' | 'box';
  theme: 'night' | 'day' | 'system';
  /** when subtitles show by themselves: only when the audio isn't in your language, on every title, or never. Missing (saved before 24 Dec 2026):
   *  worked out from originalLanguage + defaultSubtitleLang (shared/title-prefs.ts subtitleMode) */
  subtitleMode?: 'needed' | 'always' | 'off';
  /** per profile: the language of subtitles that are always on; 'off' = your language */
  defaultSubtitleLang: string;
  /** per profile: a language code (English by default) or 'orig' = the file's own audio */
  defaultAudioLang: string;
  /** "Play in original language" (shared/title-prefs.ts, default On): every title in its original audio, with subtitles in your
   *  language (defaultAudioLang) only when that audio isn't in it. Off = defaultAudioLang + defaultSubtitleLang for every title */
  originalLanguage?: boolean;
  /** retired 9 Dec 2026 (the original-language rule covers anime and foreign titles); old saved settings may still carry them */
  animeAudioLang?: string;
  animeSubtitleLang?: string;
  /** Settings › Extra audio language: 'off' or a language code. New titles whose file lacks it get that language's audio from a second
   *  copy, fetched and lined up in the background (server/src/pipeline/companions.ts) so it is in the audio menu before you press play */
  extraAudioLang?: string;
  /** foreign-language films and shows: 'original' = the file's own audio with subtitles in your language */
  foreignFilms?: 'original' | 'default';
  /** per-title overrides of audio / subtitle language and quality, keyed by title id (shared/title-prefs.ts) */
  titlePrefs?: Record<string, TitlePrefs>;
  /**
   * Download On-demand titles in the background. Round 9: Off by default, and nothing in browsing triggers it any more
   * (opening / focusing a title never requests anything); kept for the Continue Watching next-episode case below.
   */
  prewarm: boolean;
  /** round 9: while you watch a show, get the next single episode at 50 % (the only automatic fetch). Default on. */
  prepareNext?: boolean;
  /** Liquid Glass with live blur, or the pre-blurred "lite" version for TVs/low-end devices */
  glass: 'auto' | 'full' | 'lite';
  spoilerFree: boolean;
  /** Hold-Select speed in ms (350 / 450 / 600), kept per profile on the server; missing = 450 (shared/hold.ts) */
  holdMs?: number;
  /** Sports: show betting lines and the market-implied chance on a game page. Off by default; never on a kids profile; hidden while scores are hidden. Informational only. */
  sportsOdds?: boolean;
  /** Sports: show win probability (the pre-game predictor and the live win-probability line). A separate switch from the odds. Off by default; same rules. */
  sportsWinProb?: boolean;
  /**
   * Sports views, remembered per profile: the 2D event view laid over a live stream (never shrinking it), which stat groups are hidden,
   * and odds. `perSport` overrides `liveOverlay` for one league ("nba" → "events"). Hide-by-exclusion: a stat group added later shows by default.
   */
  sportsView?: SportsViewPrefs;
  /** Sports v2 (Settings › Sports › Use Sports v2): the Sports tab is only the league list with live counts, no Home / Watch / Leagues switch. Off by default. */
  sportsV2?: boolean;
  /** Sports › Leagues: the profile's own order of the league rows (league ids; a league missing from it goes after, in the default order) */
  sportsLeagueOrder?: string[];
  /** Sports v2 › Edit: leagues the profile removed from its list (league ids); missing = all shown */
  sportsLeaguesHidden?: string[];
  /** Settings › Downloads: a saved copy expires this many days after it is saved (7 / 14 / 30; unwatched ones renew when online) */
  downloadKeepDays?: number;
  /** … or this many hours after you first press Play (48 / 168), whichever comes first */
  downloadAfterPlayHours?: number;
  /** MockSource only: simulated connection */
  mockLine: LineProfile;
  /** seasonal row ornaments, accents and the faint ambient backdrop (Halloween, Christmas …); default on */
  seasonalDecor?: boolean;
  /** your own ads (mp4s in the server's ads folder): off by default */
  ads?: boolean;
  /** live TV: cover the channel's own ad breaks (CUE-OUT / SCTE-35 markers) with your ads, back to back, for exactly as long as the real break lasts */
  adsOverLive?: boolean;
  /** Settings › Sports › Saved games quality: the copy of a starred channel's game kept for Start from beginning (server/src/live/rewind.ts
   *  saveCap). Unset = best available. Watching live always plays full quality; only the part from before you tuned in uses this. */
  liveSaveQuality?: 'best' | '1080' | '720' | '540' | '360';
  /** 1 = one ad before a film or episode (never on a live channel); 0 = none. (Older profiles may hold 2 or 3: read as 1) */
  adsPre?: number;
  /** a film or episode: one ad at a planned seam every N minutes (0 = never, -1 = automatic by running time). Not used on live TV */
  adsEvery?: number;
  /** a film or episode: how many of your ads each break (before playing, at a seam) plays back to back, 1-3. Not used on live TV */
  adsPerBreak?: number;
  /** Sports hub: followed teams ("nba:30"), shown first; and the league last viewed */
  favoriteTeams?: string[];
  lastLeague?: string;
}

export interface AppNotification {
  id: string;
  titleId: string;
  /** the title's kind, so the link opens /title/<kind>/<id> without guessing from the id */
  kind?: TitleKind;
  message: string;
  at: string;
  read: boolean;
}

/** The single data interface the UI talks to. MockSource runs in the browser; LiveSource talks to the BFF. */
export interface CinemaSource {
  readonly mode: 'mock' | 'live';
  listProfiles(): Promise<Profile[]>;
  login(profileId: string, pin?: string): Promise<Profile>;
  currentProfile(): Profile | null;
  logout(): void;
  /**
   * Scoped admin elevation (Add profile / Manage profiles from Who's watching): sign the admin profile in on a
   * separate, in-memory admin session used only for admin calls — the device's viewer (if any) stays signed in.
   */
  elevateAdmin?(profileId: string, secret?: string): Promise<Profile>;
  /** end the scoped admin session (leaving the manage screens) */
  endAdmin?(): void;
  /** the admin profile of the current scoped elevation, if any */
  elevatedAdmin?(): Profile | null;

  getHome(): Promise<HomeData>;
  /** Movies / TV Shows pages: the merged catalog filtered by media type */
  getKindHome(kind: TitleKind): Promise<HomeData>;
  /** a service page (sidebar → Services): its Top 10, what's new and its categories */
  getService(id: string): Promise<ServicePage>;
  browse(filters: BrowseFilters): Promise<BrowseResult>;
  getGenres(): Promise<Genre[]>;
  getGenre(id: string): Promise<{ genre: Genre; rows: Row[] }>;
  /** `guess`: read ahead for a title nobody has pressed yet; everything else goes first */
  getTitle(kind: TitleKind, id: string, guess?: boolean): Promise<TitleDetail>;
  getMoreLikeThis(kind: TitleKind, id: string): Promise<TitleSummary[]>;
  /** a film page that came with `cutsPending`: its versions (one search at most) */
  findCuts?(id: string): Promise<Pick<TitleDetail, 'cuts' | 'cut'>>;
  /** a show's page that came with `videosPending`: its videos with every season's */
  titleVideos?(id: string): Promise<TitleVideo[]>;
  /** a show's specials that can be played; `find`: look for copies of the rest first */
  titleSpecials?(id: string, find?: boolean): Promise<TitleSpecials>;
  /** "..." menu > a language the copy doesn't have: get its audio from another copy, lined up with ours (POST /api/audio-request/:id) */
  requestAudio?(itemId: string, lang: string): Promise<AudioRequestState>;
  /** where that request stands (GET /api/audio-request/:id?lang=) */
  audioRequest?(itemId: string, lang: string): Promise<AudioRequestState>;
  /** "..." menu > Get another copy: this one has nothing in the viewer's language (POST /api/other-copy/:id) */
  requestOtherCopy?(itemId: string): Promise<OtherCopyState>;
  /** where that stands (GET /api/other-copy/:id) */
  otherCopy?(itemId: string): Promise<OtherCopyState>;
  /** "..." menu > subtitles in a language the file doesn't have: a real track from the subtitle sites (POST /api/subtitle-request/:id) */
  requestSubtitle?(itemId: string, lang: string): Promise<AudioRequestState>;
  /** where that request stands (GET /api/subtitle-request/:id?lang=) */
  subtitleRequest?(itemId: string, lang: string): Promise<AudioRequestState>;
  /** "..." menu > More languages: the audio / subtitle languages copies of the title really carry (GET /api/languages-found) */
  languagesFound?(q: { query: string; kind: 'movie' | 'tv'; year?: number; itemId?: string; part?: 'audio' | 'subtitles' }): Promise<LanguagesFound>;
  /** round 9 (UI): the title's trailer for previews (GET /api/trailer/:kind/:id); optional — absent = none */
  getTrailer?(kind: TitleKind, id: string): Promise<TrailerRef | null>;
  /** round 11 (UI): is the server-direct preview clip ready? (GET /api/preview/:kind/:id/status; asking kicks its resolution) */
  /** need / vp9: the device-pixel height the picture covers and the tallest VP9 the device decodes well (the server picks the rung) */
  getPreviewStatus?(kind: TitleKind, id: string, opts?: { prebuffer?: boolean; need?: number; vp9?: number; native?: boolean }): Promise<PreviewStatus | null>;
  /** a whole YouTube video played by the app's own <video> (null: not served, use the embed) */
  getVideoStatus?(ytKey: string, opts?: { need?: number; vp9?: number }): Promise<YouTubeVideoStatus | null>;
  getPerson(id: string): Promise<Person>;
  /** who they work with most among the titles on the NAS (lazy: the page asks after it has painted) */
  getPersonCollaborators(id: string): Promise<PersonCollaborator[]>;
  search(query: string): Promise<SearchResults>;
  /** paged search over the library AND what can be got: every match with a total, library first (see SearchPage) */
  searchPage(q: SearchQuery, signal?: AbortSignal): Promise<SearchPage>;
  /** the theme / holiday / mood taxonomy for the Search shelves and Home */
  getThemes(): Promise<ThemeList>;
  /** a theme landing page: everything in the library plus obtainable titles, filterable and pageable */
  getTheme(q: SearchQuery, signal?: AbortSignal): Promise<SearchPage>;
  /** admin only: the catalog coverage readout (Settings > About) */
  getCoverage(): Promise<CatalogCoverage>;
  /** Settings > Stats: library counts, what can be watched on demand, this profile's watching */
  getStats(): Promise<AppStats>;
  /** Settings › Tiles (admin): what the tile keeper changed on its own, and owner changes it only flags */
  getTiles?(): Promise<import('./catalog/tile-scout').TileState>;
  undoTile?(id: string): Promise<import('./catalog/tile-scout').TileState>;
  /** Settings > Can't get (null = not available on this server) */
  getCantGet?(): Promise<CantGet | null>;
  getSports(): Promise<SportsEvent[]>;
  /** Sports hub (round 21): a league's games / race / card on a day (YYYY-MM-DD, default today), its table, its headlines */
  getScoreboard(league: string, date?: string): Promise<Scoreboard>;
  getStandings(league: string): Promise<Standings>;
  getSportsNews(league: string): Promise<SportNewsItem[]>;
  /** silent footage clips for the Leagues rows (newest first; `settled` = only clips at least a day old, for hidden scores) */
  getSportsClips(league: string, settled: boolean): Promise<SportClip[]>;
  getSportsLeaders(league: string): Promise<LeagueLeaders>;
  /** `market`: what the profile turned on (Settings → Sports → Odds / Win probability). Nothing market-related is returned unless asked for, and never for a kids profile. */
  getGameDetail(league: string, id: string, market?: { odds?: boolean; prob?: boolean }): Promise<GameDetail>;
  /** Watch replay of a finished game (shared/replay.ts): the current state, and the ask that starts fetching it */
  getReplay(league: string, id: string): Promise<import('./replay').ReplayState>;
  requestReplay(r: import('./replay').ReplayRequest): Promise<import('./replay').ReplayState>;
  getTeamPage(league: string, id: string): Promise<TeamPage>;
  getPlayerPage(league: string, id: string): Promise<PlayerPage>;
  /** batch 4: ESPN career-by-year, splits and a whole season's game log of one player; depth chart, injuries and the league's team statistics of a team. Each can fail (the page then simply leaves the panel out). */
  sx<K extends keyof SportsExtra>(kind: K, q: ExtraQuery): Promise<SportsExtra[K]>;
  getF1Season(): Promise<F1Season>;
  /** your own ad videos (the server's ads folder); empty when there are none */
  getAds(): Promise<AdInfo[]>;
  /** managing the ads folder from Settings (MockSource; the live source's comes from web/src/data/live/adLibraryApi.ts adLibraryFor) */
  adLibrary?(): Promise<AdLibraryApi>;
  /** channels with their guide (default: from 30 min ago, 24 h) */
  /** `sports`: only the channels and airings that look like sport (the sports pages, game page and recorder), a fraction of the full guide */
  getLiveGuide(opts?: { hours?: number; sports?: boolean }): Promise<LiveChannel[]>;
  /** the starred channels and whether each is off air right now */
  getLiveStatus?(): Promise<{ id: string; dead: boolean }[]>;
  /** a guide programme's synopsis: the guide payload omits them (fetched for the focused / opened programme) */
  getProgramOverview(programId: string): Promise<string>;
  setChannelFavorite(channelId: string, on: boolean): Promise<void>;
  /** the focus rested on this live channel (or, with `ahead`, it is the neighbour of the one playing): the server may resolve its stream ahead of the press (fire and forget; capped on both sides) */
  warmChannel?(name: string, preview?: boolean, ahead?: boolean): void;
  /** a still / short animation of a live channel for tiles on devices with no live decoder: an object URL, or null (offline, no ffmpeg on the server: keep the logo) */
  liveThumb?(name: string, kind?: 'still' | 'anim'): Promise<string | null>;
  /** record one airing, or every airing of its series */
  record(programId: string, series?: boolean): Promise<Timer | SeriesTimer>;
  cancelRecording(timerId: string, series?: boolean): Promise<void>;
  /** delete a finished recording (and its file) */
  deleteRecording(recordingId: string): Promise<void>;
  getRecordings(): Promise<RecordingsData>;
  /** Sports v2 › Recording: the household's recording rules and what they scheduled (shared/sports-autorec.ts) */
  getAutoRec?(): Promise<import('./sports-autorec').AutoRecStatus>;
  setAutoRec?(rules: import('./sports-autorec').AutoRecRules): Promise<import('./sports-autorec').AutoRecStatus>;

  // ---------- round 5: profiles, sharing, progress, security ----------
  adminProfiles(): Promise<AdminProfile[]>;
  createProfile(p: NewProfileInput): Promise<AdminProfile>;
  updateProfile(id: string, patch: ProfilePatch): Promise<AdminProfile>;
  /** round 11: change your own name / picture (any profile; the admin may also change others' this way) */
  updateMyProfile?(patch: Pick<ProfilePatch, 'name' | 'avatar'>): Promise<Profile & { warning?: string }>;
  /** round 11: the signed-in profile as the server has it now (other devices' picture changes); null = unchanged / unknown */
  refreshProfile?(): Promise<Profile | null>;
  /** deletes the profile; returns its progress ledger (offered as a download first) */
  deleteProfile(id: string): Promise<LedgerExportFile>;
  /** a cropped squircle PNG (data URL) as the profile picture; null removes it */
  setProfileImage(id: string, pngDataUrl: string | null): Promise<Profile>;
  createInvite(o: { label?: string; hours: number; maxUses: number; kidsMax?: string | null; limits?: ProfileLimits }): Promise<CreatedInvite>;
  listInvites(): Promise<Invite[]>;
  revokeInvite(id: string): Promise<void>;
  inviteInfo(code: string): Promise<InvitePublic>;
  redeemInvite(code: string, input: RedeemInput): Promise<Profile>;
  exportProgress(): Promise<LedgerExportFile>;
  importProgress(data: unknown): Promise<{ applied: number }>;
  protectedTitles(): Promise<ProtectedTitleView[]>;
  /** ephemeral library (admin): what is on the NAS and when it leaves; run a clean-up now */
  janitor?(): Promise<JanitorStatus>;
  runJanitor?(): Promise<JanitorRunView>;
  /** remove one title (all copies, files included) from the NAS now */
  clearAllMedia?(o: { dryRun?: boolean; confirm?: string; includeWatching?: boolean }): Promise<ClearMediaView>;
  /** "Clear Recently played" for this profile: only the row; watched, resume and Up Next stay */
  clearRecentlyPlayed?(): Promise<{ prevClearedAt?: number } | void>;
  /** zk-manage: remove one title from this profile's Recently played; clear the whole Up Next list; undo either (media is never touched) */
  removeFromRecent?(titleId: string): Promise<void>;
  clearUpNext?(): Promise<{ titleIds: string[] }>;
  restoreUpNext?(titleIds: string[]): Promise<void>;
  /** does a removal from these rows also take the file off the server? (never for a Kids profile) */
  removalDeletesFile?(): Promise<boolean>;
  restoreRecent?(o: { titleIds?: string[]; clearedAt?: number }): Promise<void>;
  /** zk-manage: admin "Manage storage" */
  manageList?(): Promise<ManageView>;
  manageDelete?(o: { ids: string[]; dryRun?: boolean; confirm?: string; includeWatching?: boolean }): Promise<ManageDeleteView>;
  removeFromNas?(titleId: string): Promise<{ title: string; removed: number; freedBytes: number; errors: string[] }>;
  /** break-detector audit trail (admin, live BFF only): spans with their pictures, good / false-positive labels, per-feed switch */
  breakSpans?(o?: { label?: 'unlabelled' | 'good' | 'fp'; limit?: number }): Promise<BreakSpanView[]>;
  breakSummary?(): Promise<BreakSummaryView>;
  breakLabel?(id: string, label: 'good' | 'fp' | null): Promise<{ span: BreakSpanView; disabledNow: boolean; summary: BreakSummaryView }>;
  breakFeed?(feed: string, enabled: boolean): Promise<BreakSummaryView>;
  /** the picture as an object URL (the endpoint needs the session header, so an <img src> cannot fetch it) */
  breakShot?(id: string, kind: 'start' | 'mid' | 'end'): Promise<string>;
  auditLog(): Promise<AuditEntry[]>;
  twoFactorStatus(): Promise<TwoFactorStatus>;
  startTwoFactor(): Promise<TwoFactorSetup>;
  confirmTwoFactor(code: string): Promise<TwoFactorStatus>;
  verifyTwoFactor(code: string): Promise<TwoFactorStatus>;
  disableTwoFactor(code: string): Promise<TwoFactorStatus>;
  /** 300 ms dwell on a title: warm its head/tail in the NAS's RAM and its PlaybackInfo (live mode) */
  hintPlay?(titleId: string, episodeId?: string): void;
  /** the reads made in here are for a page about to open: each answer is kept for a moment and given to the page's own identical read */
  ahead?(reads: () => void): void;
  /** resolve-ahead: the BFF searches and verifies a release for what is about to be played; nothing is fetched (live mode; the demo records it) */
  resolveAhead?(titleId: string, reason: 'title-open' | 'play-focus' | 'next-episode' | 'continue-watching' | 'my-list', episodeId?: string): void;
  /** the BFF's origin when it differs from the page's (packaged TV app): the player preconnects to it on the Play dwell */
  readonly streamOrigin?: string;

  getMyList(): Promise<TitleSummary[]>;
  setMyList(title: TitleSummary, on: boolean): Promise<void>;
  rate(title: TitleSummary, rating: Rating | null): Promise<void>;
  removeFromContinue(titleId: string): Promise<void>;

  /** Request (if needed) and resolve when playable. Emits pipeline steps. Returns a cancel function. */
  /** `background`: the player preparing the next episode — one episode only, never a season or a whole show */
  prepare(title: TitleSummary, onEvent: (e: PrepareEvent) => void, opts?: { episodeId?: string; season?: number; background?: boolean }): () => void;

  startPlayback(titleId: string, opts?: { episodeId?: string; startSec?: number; audioIndex?: number; subtitleIndex?: number; burnInSubtitles?: boolean; extra?: string; maxBitrateMbps?: number; rClientMbps?: number; preview?: boolean; avc?: boolean; noDirect?: boolean; webEngine?: boolean }): Promise<PlaybackSession>;
  reportPlayback(session: PlaybackSession, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop'): Promise<void>;
  /** what the server holds as the resume point of an item (Settings > About diagnostics); absent in sources without a server */
  savedPosition?(itemId: string): Promise<import('./api').PositionInfo | undefined>;
  /** the player hit a fault (best effort; the server classifies it: only file faults ever count against a source) */
  reportFault?(session: PlaybackSession, fault: { kind: string; status?: number; detail?: string }, positionSec?: number): Promise<void>;

  /** downloads & offline: the licence API (absent in sources without a server) */
  downloadApi?(): import('../web/src/downloads/engine').DownloadApi;

  recentSearches(): string[];
  addRecentSearch(q: string): void;
  clearRecentSearches(): void;

  getSettings(): Settings;
  saveSettings(s: Settings): void;

  /** what this device can decode / pass through (detected once at startup) */
  caps(): MediaCaps;
  /** client link estimate in Mbps (passive sampling of real traffic; a small probe only if `probe` and nothing is known) */
  clientLinkMbps(opts?: { probe?: boolean; force?: boolean; /** only a real transfer of the last two minutes, never a guess */ measured?: boolean }): Promise<number | null>;
  /** measure this device's line ahead of a play (≤ 1 s, ≤ 4 MB), unless it is known */
  measureLine?(): Promise<void>;
  /** server-side pre-buffer status for a play session (bytes warmed into the NAS cache, ingest rate, plan) */
  warmStatus(warmId: string, rClientMbps?: number): Promise<WarmInfo>;
  /** background Play-now request for an On-demand title (deduped + rate-limited) */
  prewarm(title: TitleSummary, reason: PrewarmReason, opts?: { episodeId?: string; season?: number }): PrewarmResult;
  /** instant typeahead entries (library + people + recent TMDB results) */
  typeaheadEntries(): Promise<IndexEntry[]>;
  markWatched(title: TitleSummary, watched: boolean, episodeId?: string): Promise<void>;
  getCollection(id: string): Promise<{ id: string; name: string; overview: string; backdrop: ImageRef; items: TitleSummary[] }>;
  /** a curated collection's row (shared/catalog/collections.ts) — Home / Movies / Shows load these lazily; `date` = ?date= override */
  /** the brand shelf's artwork (logos, season film frames); absent in sources that have none → wordmarks / procedural art */
  getBrandArt?(): Promise<BrandArt>;
  /** test mode (shared/testmode.ts): switch this device on/off (minutes 0), and ask for its next command; live only */
  testModeArm?(device: string, name: string, minutes: number): Promise<{ until: number | null }>;
  testModeNext?(device: string): Promise<{ cmd?: import('./testmode').TestCommand; until: number | null }>;
  /** the in-season collections that actually have titles for this profile right now (absent: the client cannot tell and shows them all) */
  /** `pending`: in-season collections the server could not read yet (kept in ids; ask again shortly) */
  getSeasonalFilled?(o?: { date?: string }): Promise<{ ids: string[]; pending: string[] }>;
  /** a tile page's film-series rows (TMDB collections of its films, each in release order): GET /api/tiles/:id/series */
  getTileSeries?(id: string): Promise<{ rows: Row[] }>;
  getCuratedCollection?(id: string, o?: { kind?: TitleKind; date?: string; limit?: number }): Promise<{ id: string; row: Row | null; partial?: boolean; hasMore?: boolean }>;
  remoteDevices(): Promise<RemoteDevice[]>;
  remoteCommand(deviceId: string, command: RemoteCommand, seekSec?: number): Promise<void>;
  /** hand playback over to another device (phone → TV, TV → Shield) */
  handoff(deviceId: string, titleId: string, opts?: { episodeId?: string; startSec?: number }): Promise<void>;
  watchTogether(): WatchTogether;


  /** live: "Notify me when it's ready" (a BFF watch; in-app and Web Push) and its cancel (DELETE /api/notify/:id) */
  /** stop a pending fetch and keep nothing (Preparing screen "Cancel"); resolves with what was undone */
  cancelPrepare?(title: TitleSummary, opts?: { episodeId?: string; season?: number }): Promise<{ kept: boolean; fileDeleted: boolean; keptInLibrary?: number }>;
  notifyWhenReady?(title: TitleSummary, opts?: { season?: number; episodeId?: string }): Promise<'push' | 'in-app'>;
  cancelNotify?(titleId: string): Promise<void>;

  notifications(): AppNotification[];
  markNotificationsRead(): void;
}

/** a progress-ledger export (shared/ledger.ts LedgerExport) */
export interface LedgerExportFile {
  format: 'evsiu-ledger';
  version: 1;
  profile: string;
  profileName?: string;
  exportedAt: string;
  rows: unknown[];
}

export type LiveOverlayMode = 'off' | 'events' | 'pinned';
export interface SportsViewPrefs {
  /** off · events (appears for ~6 s when a shot / goal / pitch happens, then fades) · pinned (stays up) */
  liveOverlay: LiveOverlayMode;
  corner: 'tl' | 'tr' | 'bl' | 'br';
  size: 's' | 'm' | 'l';
  perSport?: Record<string, LiveOverlayMode>;
  /** stat-group keys `{sport}.{page}.{group}` the profile hid */
  hidden: string[];
  odds: boolean;
}
export const DEFAULT_SPORTS_VIEW: SportsViewPrefs = { liveOverlay: 'events', corner: 'tr', size: 'm', hidden: [], odds: true };

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto',
  autoplayNext: true,
  askResume: false,
  autoplayPreviews: true,
  previewSound: true,
  previewVolume: 60,
  previewVolumeMode: 'match',
  playerVolume: 100,
  playerMuted: false,
  stillWatchingAfter: 3,
  subtitleSize: 'medium',
  subtitleStyle: 'shadow',
  theme: 'night',
  defaultSubtitleLang: 'off',
  defaultAudioLang: 'en',
  originalLanguage: true,
  extraAudioLang: 'off',
  prewarm: false,
  prepareNext: true,
  glass: 'auto',
  spoilerFree: true,
  holdMs: 450,
  sportsOdds: false,
  sportsWinProb: false,
  // (a default, so the first press of Settings › Use Sports v2 turns it on: an unset value read as "not an option" and the press set Off)
  sportsV2: false,
  sportsView: DEFAULT_SPORTS_VIEW,
  mockLine: 'median',
  seasonalDecor: true,
  downloadKeepDays: 14,
  downloadAfterPlayHours: 48,
  ads: false,
  adsOverLive: true,
  adsPre: 1,
  adsEvery: 0,
  // (adsPerBreak: unset = 1, see player/ads.ts adsPerBreak; left out here to keep the first-load bundle in budget)
};

/** server/src/ads/breaklog.ts: one declared ad-break span of the picture-based detector */
export interface BreakSpanView {
  id: string;
  feed: string;
  declaredAt: number;
  startedAt: number;
  endedAt?: number;
  dur?: number;
  confirmedAfter: number;
  reason?: string;
  shots: ('start' | 'mid' | 'end')[];
  label?: 'good' | 'fp';
}
export interface BreakFeedSummaryView {
  feed: string;
  declared: number;
  open: number;
  coveredSec: number;
  good: number;
  falsePositive: number;
  unlabelled: number;
  fpRate: number | null;
  disabled: { at: number; by: 'auto' | 'admin'; why: string } | null;
}
export interface BreakSummaryView {
  total: BreakFeedSummaryView;
  feeds: BreakFeedSummaryView[];
  autoDisable: { n: number; windowH: number };
}

/** a request for an audio language the copy doesn't have (server/src/pipeline/companions.ts) */
/** the languages copies / subtitle sites of a title really carry (2-letter codes, most copies first) */
export interface LanguagesFound {
  audio: string[];
  subtitles: string[];
}

/** "Get another copy" (server/src/pipeline/copy-swap.ts): copies replaced so far, of how many that lack the viewer's language */
export interface OtherCopyState {
  status: 'none' | 'working' | 'ready' | 'failed';
  done?: number;
  total?: number;
}

export interface AudioRequestState {
  status: 'queued' | 'working' | 'ready' | 'failed' | 'none';
  why?: string;
  canRetry?: boolean;
  /** failed because a service did not answer, not because nothing was found */
  down?: boolean;
  /** the copy already had it */
  has?: boolean;
}
