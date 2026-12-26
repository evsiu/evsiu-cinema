// The desired state: every non-secret choice, with the defaults from deploy/SETTINGS.md. config/desired.json
// (optional) is deep-merged over these defaults; arrays replace. Secrets are never here — only env var names.
import { readFileSync, existsSync } from 'node:fs';
/** what Radarr and Sonarr ship with, and our own first profile. None of them reads the language or the release group, so a
 * French TV rip of a Japanese show counted as good (26 Dec 2026, Naruto on a friend's server). */
export const OLD_PROFILES = ['Any', 'SD', 'HD-720p', 'HD-1080p', 'Ultra-HD', 'HD - 720p/1080p', 'Play now (WEB 2160p)'];
export const DEFAULTS = {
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
function isObj(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
export function deepMerge(base, over) {
    if (!isObj(base) || !isObj(over))
        return (over === undefined ? base : over);
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) {
        if (k.startsWith('$') || k.startsWith('//'))
            continue; // comments / $schema
        out[k] = k in out ? deepMerge(out[k], v) : v;
    }
    return out;
}
export function loadDesired(path) {
    if (!path || !existsSync(path))
        return structuredClone(DEFAULTS);
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return deepMerge(structuredClone(DEFAULTS), raw);
}
