// The desired state: every non-secret choice, with the defaults from deploy/SETTINGS.md. config/desired.json
// (optional) is deep-merged over these defaults; arrays replace. Secrets are never here — only env var names.
import { readFileSync, existsSync } from 'node:fs';

export type LibraryProfile = 'ondemand' | 'keep';

export interface Library {
  name: string;
  type: 'movies' | 'tvshows';
  paths: string[];
  profile: LibraryProfile;
  /** names come from the files only (Sportarr writes the names and NFOs): internet lookups renamed "Formula 1" to "Formula 1: Drive to Survive" */
  localOnly?: boolean;
}

export interface JellyfinUser {
  name: string;
  passwordEnv: string;
  maxParentalRating?: number;
  remoteMbps?: number;
  maxSessions?: number;
  liveTv?: boolean;
}

export interface ArrInstance {
  /** service key, also the compose service name */
  key: 'radarr' | 'radarr-4k' | 'sonarr' | 'sonarr-4k';
  kind: 'radarr' | 'sonarr';
  url: string;
  apiKeyEnv: string;
  rootFolder: string;
  /** Recyclarr profile name Seerr uses for this instance */
  qualityProfile: string;
  /** the one for anime (Sonarr): 1080p and 4K count the same there; unset = qualityProfile */
  animeQualityProfile?: string;
  /** titles still on one of these move to the profiles above; a profile the owner made is left alone */
  replaceProfiles?: string[];
  category: string;
  is4k: boolean;
}

/** what Radarr and Sonarr ship with, and our own first profile. None of them reads the language or the release group, so a
 * French TV rip of a Japanese show counted as good (26 Dec 2026, Naruto on a friend's server). */
export const OLD_PROFILES = ['Any', 'SD', 'HD-720p', 'HD-1080p', 'Ultra-HD', 'HD - 720p/1080p', 'Play now (WEB 2160p)'];

export type SeerrRole = 'admin' | 'family' | 'kids' | 'guest';

export interface Desired {
  jellyfin: {
    url: string;
    serverName: string;
    uiCulture: string;
    metadataCountry: string;
    metadataLanguage: string;
    remoteBitrateMbps: number;
    transcodePath: string;
    realtimeMonitor: boolean;
    libraries: Library[];
    users: JellyfinUser[];
    apiKeys: { app: string; env: string }[];
    plugins: { name: string; repositoryName: string; repositoryUrl: string }[];
    liveTv: {
      recordingPath: string;
      prePaddingSeconds: number;
      postPaddingSeconds: number;
      guideDays: number;
    };
  };
  arr: ArrInstance[];
  arrTuning: {
    /** NZBs go through the app, which repairs a misnamed first volume on the way to AltMount (server/src/pipeline/sab-proxy.ts),
     *  and the arrs tell the app about every grab and import */
    viaApp: boolean;
    /** the arr looks for another copy by itself when a download fails; the app does that too, with its own checks */
    redownloadFailed: boolean;
    /** read each new file's tracks before importing it (through Usenet: seconds a title) */
    mediaInfo: boolean;
    extraFiles: boolean;
    /** null: as the arr has it. 0: off (what the feeds offer is only fetched when someone asks for it) */
    rssSyncMinutes: number | null;
  };
  sportarr: { url: string; rootFolder: string; category: string };
  /** minSeeders: floor Radarr/Sonarr apply to every torrent indexer (a release with fewer seeders is skipped, so a dead swarm never stalls Play) */
  prowlarr: { url: string; flaresolverrUrl: string; sportarrSyncCategories: number[]; minSeeders: number };
  nzbdav: { port: number; mountDir: string; libraryDir: string; categories: string[]; connections: number; streamingPriority: number };
  /** AltMount (USENET_BACKEND=altmount): SABnzbd API at url + /sabnzbd, WebDAV at url + /webdav/ */
  altmount: { url: string; mountDir: string; importDir: string; libraryDir: string; connections: number };
  qbittorrent: {
    url: string;
    interface: string;
    savePath: string;
    categories: Record<string, string>;
    maxActiveDownloads: number;
    maxActiveTorrents: number;
    maxActiveUploads: number;
    maxConnections: number;
    maxRatio: number;
    maxSeedingMinutes: number;
  };
  seerr: {
    url: string;
    applicationTitle: string;
    applicationUrl: string;
    defaultRole: SeerrRole;
    roles: Record<string, SeerrRole>;
    quotas: { movie: { limit: number; days: number }; tv: { limit: number; days: number } };
    region: string;
    /** Seerr's own scan of Radarr and Sonarr */
    syncEnabled: boolean;
  };
  maintainerr: { url: string; onDemandDeleteAfterDays: number; prewarmUnwatchedDays: number };
  /** everyLanguage: a second profile with all of `languages`, used for every title (profile 1 stays as it was) */
  bazarr: { url: string; languages: string[]; providers: string[]; everyLanguage: boolean };
  cleanuparr: { url: string; maxStrikes: number };
  evsiu: { url: string };
}

export const DEFAULTS: Desired = {
  jellyfin: {
    url: 'http://jellyfin:8096',
    serverName: 'evsiu',
    uiCulture: 'en-US',
    metadataCountry: 'US',
    metadataLanguage: 'en',
    remoteBitrateMbps: 16,
    transcodePath: '/transcode',
    realtimeMonitor: false,
    libraries: [
      { name: 'Movies', type: 'movies', paths: ['/mnt/media/movies'], profile: 'ondemand' },
      { name: 'Shows', type: 'tvshows', paths: ['/mnt/media/tv'], profile: 'ondemand' },
      { name: 'Movies · Best quality', type: 'movies', paths: ['/mnt/media/movies-4k'], profile: 'ondemand' },
      { name: 'Shows · Best quality', type: 'tvshows', paths: ['/mnt/media/tv-4k'], profile: 'ondemand' },
      { name: 'Sports', type: 'tvshows', paths: ['/mnt/media/sports'], profile: 'ondemand', localOnly: true },
      { name: 'Kept movies', type: 'movies', paths: ['/mnt/media/keep/movies'], profile: 'keep' },
      { name: 'Kept shows', type: 'tvshows', paths: ['/mnt/media/keep/tv'], profile: 'keep' },
      { name: 'Recordings', type: 'tvshows', paths: ['/mnt/media/recordings'], profile: 'keep' },
    ],
    users: [],
    apiKeys: [
      { app: 'evsiu-cinema', env: 'JELLYFIN_API_KEY' },
      { app: 'seerr', env: 'JELLYFIN_API_KEY_SEERR' },
      { app: 'maintainerr', env: 'JELLYFIN_API_KEY_MAINTAINERR' },
      { app: 'arr-connect', env: 'JELLYFIN_API_KEY_ARR' },
    ],
    plugins: [{ name: 'Intro Skipper', repositoryName: 'Intro Skipper', repositoryUrl: 'https://intro-skipper.org/manifest.json' }],
    liveTv: { recordingPath: '/mnt/media/recordings', prePaddingSeconds: 60, postPaddingSeconds: 300, guideDays: 14 },
  },
  arr: [
    { key: 'radarr', kind: 'radarr', url: 'http://radarr:7878', apiKeyEnv: 'RADARR_API_KEY', rootFolder: '/mnt/media/movies', qualityProfile: 'Best available (4K first)', replaceProfiles: OLD_PROFILES, category: 'movies', is4k: false },
    { key: 'radarr-4k', kind: 'radarr', url: 'http://radarr-4k:7878', apiKeyEnv: 'RADARR_4K_API_KEY', rootFolder: '/mnt/media/movies-4k', qualityProfile: 'Best quality (Remux 2160p)', category: 'movies-4k', is4k: true },
    { key: 'sonarr', kind: 'sonarr', url: 'http://sonarr:8989', apiKeyEnv: 'SONARR_API_KEY', rootFolder: '/mnt/media/tv', qualityProfile: 'Best available (4K first)', animeQualityProfile: 'Best available (anime)', replaceProfiles: OLD_PROFILES, category: 'tv', is4k: false },
    { key: 'sonarr-4k', kind: 'sonarr', url: 'http://sonarr-4k:8989', apiKeyEnv: 'SONARR_4K_API_KEY', rootFolder: '/mnt/media/tv-4k', qualityProfile: 'Best quality (Remux 2160p)', category: 'tv-4k', is4k: true },
  ],
  arrTuning: { viaApp: false, redownloadFailed: true, mediaInfo: true, extraFiles: true, rssSyncMinutes: null },
  sportarr: { url: 'http://sportarr:1867', rootFolder: '/mnt/media/sports', category: 'sports' },
  prowlarr: { url: 'http://prowlarr:9696', flaresolverrUrl: 'http://flaresolverr:8191/', sportarrSyncCategories: [5000, 5040, 5045, 5060], minSeeders: 3 },
  nzbdav: { port: 3000, mountDir: '/mnt/remote/nzbdav', libraryDir: '/mnt/media', categories: ['movies', 'movies-4k', 'tv', 'tv-4k', 'sports'], connections: 20, streamingPriority: 80 },
  altmount: { url: 'http://altmount:8080', mountDir: '/mnt/remote/altmount', importDir: '/mnt/media/.altmount/completed', libraryDir: '/mnt/media', connections: 20 },
  qbittorrent: {
    url: 'http://gluetun:8080',
    interface: 'tun0',
    savePath: '/mnt/media/downloads/torrents',
    categories: {
      movies: '/mnt/media/downloads/torrents/movies',
      'movies-4k': '/mnt/media/downloads/torrents/movies-4k',
      tv: '/mnt/media/downloads/torrents/tv',
      'tv-4k': '/mnt/media/downloads/torrents/tv-4k',
      sports: '/mnt/media/downloads/torrents/sports',
    },
    maxActiveDownloads: 3,
    maxActiveTorrents: 8,
    maxActiveUploads: 5,
    maxConnections: 400,
    maxRatio: 1.0,
    maxSeedingMinutes: 1440,
  },
  seerr: {
    url: 'http://seerr:5055',
    applicationTitle: 'evsiu requests',
    applicationUrl: 'https://requests.evsiu.com',
    defaultRole: 'family',
    roles: {},
    quotas: { movie: { limit: 10, days: 7 }, tv: { limit: 4, days: 7 } },
    region: 'US',
    syncEnabled: true,
  },
  maintainerr: { url: 'http://maintainerr:6246', onDemandDeleteAfterDays: 30, prewarmUnwatchedDays: 2 },
  bazarr: { url: 'http://bazarr:6767', languages: ['en'], providers: ['gestdown', 'yifysubtitles'], everyLanguage: false },
  cleanuparr: { url: 'http://cleanuparr:11011', maxStrikes: 3 },
  evsiu: { url: 'http://evsiu-cinema:8080' },
};

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : (over as T));
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k.startsWith('$') || k.startsWith('//')) continue; // comments / $schema
    out[k] = k in out ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

export function loadDesired(path: string | null): Desired {
  if (!path || !existsSync(path)) return structuredClone(DEFAULTS);
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  return deepMerge(structuredClone(DEFAULTS), raw);
}
