import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memConfigFromEnv, type MemConfig } from './playback/memctl';
import { mergedConfigFromEnv } from './catalog/merged';

// Runtime configuration from the environment. Secrets stay on the server; the browser never sees them.
export interface Config {
  mode: 'mock' | 'live';
  port: number;
  host: string;
  jellyfinUrl: string;
  /** server API key: lists users, builds the TMDB→Jellyfin index. Users still log in with their own credentials. */
  jellyfinApiKey?: string;
  /** optional fallback single-user login when no API key is configured */
  jellyfinUser?: string;
  jellyfinPassword?: string;
  seerrUrl?: string;
  seerrApiKey?: string;
  /** optional explicit Jellyfin username → Seerr user id map, "Edison:1,Kids:3" */
  seerrUserMap: Record<string, number>;
  tmdbReadToken?: string;
  tmdbImageBase: string;
  /** TMDB v3 API root (title logos); only tests change it */
  tmdbApiBase: string;
  cacheDir: string;
  webDir: string;
  kidsMaxCert: string;
  deviceId: string;
  version: string;
  serverName: string;
  /** origins allowed to call the API cross-origin (packaged Tizen app = "null" / file://) */
  corsOrigins: string[];
  /** video through a Cloudflare Tunnel: blocked by default (Cloudflare ToS, and it would ride the home upload) */
  tunnelStreaming: 'block' | 'allow';
  /** profile list + login through the tunnel only behind Cloudflare Access (Cf-Access-Authenticated-User-Email) */
  requireAccessOnTunnel: boolean;
  /** hostnames that only exist on the tunnel (optional; cf-ray / cf-connecting-ip are detected anyway) */
  tunnelHosts: string[];
  sessionIdleDays: number;
  prewarmDailyBudget: number;
  /** Radarr/Sonarr tag ids put on pre-warm requests (Seerr passes `tags` through) so Maintainerr can evict them */
  prewarmTags: { movie: number[]; tv: number[] };
  imageCacheMaxMb: number;
  /** merged catalog: watch region, Netflix official Top 10 TSVs (on by default; NETFLIX_TOP10=off disables) */
  catalog: { region: string; netflix: { enabled: boolean; countriesUrl: string; globalUrl: string } };
  // ---------- round 5 ----------
  /** SQLite state (progress ledger, profile meta, invites, audit, 2FA) — on the NVMe config volume */
  stateFile: string;
  /** nightly copy of the state file (tank), time of day, how many to keep, optional command run afterwards */
  backup: { dir: string; at: string; keep: number; cmd?: string };
  /** proxies whose forwarding headers are believed (NPM / cloudflared on the Docker network) */
  trustedProxies: string[];
  /** the home network (limits treat everything else — Tailscale, tunnel — as remote) */
  lanCidrs: string[];
  /** public base URL used in invite links (e.g. https://media.evsiu.com) */
  publicUrl: string;
  /**
   * Guest entrance (9 Dec 2026): a second port of the same server for people outside the household (Tailscale node
   * share, the tailnet policy lets them reach only this port). On it only invited profiles bound to the device are
   * listed, household profiles and admin calls are refused, and every play counts as remote. 0 = off.
   */
  guestPort: number;
  /** base URL guests open (invite and watch-party links), e.g. https://nas.tailnet.ts.net:8443; empty = the host the link was made on */
  guestUrl: string;
  /** watch-party relay (wss://…) for parties across homes; also added to the CSP's connect-src. Empty = off. */
  partyRelay: string;
  /** where short party links point (https://party.example.com: the relay's landing page on a short name). Empty = the relay's own address */
  partyLink: string;
  /** KLIPY API key for GIF search in the party chat (server/src/party/gifs.ts). Empty = no GIFs. */
  klipyKey: string;
  /** default limits for new profiles */
  profileDefaults: { maxStreams: number; remoteMbps: number; movieQuota?: number; tvQuota?: number; quotaDays: number };
  /** admin 2FA: required for admin actions once enrolled; REQUIRE_ADMIN_2FA=true makes enrolment mandatory */
  requireAdmin2fa: boolean;
  /** keep-while-watching tag synced to Radarr/Sonarr for Maintainerr (optional) */
  keepTag: { label: string; radarr?: { url: string; apiKey: string }; sonarr?: { url: string; apiKey: string }; everyMin: number };
  /**
   * Head store v2 (page-cache-first): head/tail files on the NVMe cache volume (dir, disk budget maxGb), warmed into the
   * page cache as far as the memory controller allows, plus a small pinned tmpfs tier for now-playing + next.
   */
  headStore: { dir: string; maxGb: number; headSec: number; tailMb: number; enabled: boolean; pinnedDir?: string; pinnedGb: number; concurrency: number; playingDelaySec: number; advisor: string; rewarmMin: number };
  /** elastic memory controller (server/src/playback/memctl.ts): MemAvailable + PSI → warm budget, prefetch on/off */
  mem: MemConfig;
  /** a cold direct play's opening `bytes=0-` is fetched upstream as a small range first, then the rest (0 = off) */
  firstRangeBytes: number;
}

const list = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);
const ids = (v?: string) => (v ?? '').split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = env.MODE === 'live' ? 'live' : 'mock';
  const map: Record<string, number> = {};
  for (const pair of (env.SEERR_USER_MAP ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [name, id] = pair.split(':');
    if (name && id && !Number.isNaN(Number(id))) map[name.toLowerCase()] = Number(id);
  }
  const cfg: Config = {
    mode,
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    jellyfinUrl: (env.JELLYFIN_URL ?? 'http://jellyfin:8096').replace(/\/$/, ''),
    jellyfinApiKey: env.JELLYFIN_API_KEY || undefined,
    jellyfinUser: env.JELLYFIN_USER || undefined,
    jellyfinPassword: env.JELLYFIN_PASSWORD || undefined,
    seerrUrl: env.SEERR_URL ? env.SEERR_URL.replace(/\/$/, '') : undefined,
    seerrApiKey: env.SEERR_API_KEY || undefined,
    seerrUserMap: map,
    /** optional free TMDB read-access token: title logos (wordmark art) instead of the typed name */
    tmdbReadToken: env.TMDB_READ_TOKEN || undefined,
    tmdbApiBase: (env.TMDB_API_BASE ?? 'https://api.themoviedb.org/3').replace(/\/$/, ''),
    tmdbImageBase: (env.TMDB_IMAGE_BASE ?? 'https://image.tmdb.org/t/p').replace(/\/$/, ''),
    cacheDir: env.CACHE_DIR ?? '/tmp/evsiu-cinema-cache',
    // bundled file lives at server/dist/index.js → repo/dist/web
    webDir: resolve(env.WEB_DIR ?? fileURLToPath(new URL('../../dist/web', import.meta.url))),
    kidsMaxCert: env.KIDS_MAX_CERT ?? 'PG',
    deviceId: env.DEVICE_ID ?? 'evsiu-cinema-bff',
    version: env.APP_VERSION ?? '0.1.0',
    serverName: env.SERVER_NAME ?? 'evsiu',
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    tunnelStreaming: env.TUNNEL_STREAMING === 'allow' ? 'allow' : 'block',
    requireAccessOnTunnel: env.REQUIRE_ACCESS_ON_TUNNEL !== 'false',
    tunnelHosts: (env.TUNNEL_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    sessionIdleDays: Number(env.SESSION_IDLE_DAYS ?? 30),
    prewarmDailyBudget: Number(env.PREWARM_DAILY_BUDGET ?? 20),
    prewarmTags: { movie: ids(env.PREWARM_TAG_RADARR), tv: ids(env.PREWARM_TAG_SONARR) },
    imageCacheMaxMb: Number(env.IMAGE_CACHE_MAX_MB ?? 2048),
    catalog: mergedConfigFromEnv(env),
    stateFile: env.STATE_FILE ?? join(env.STATE_DIR ?? env.CACHE_DIR ?? '/tmp/evsiu-cinema-cache', 'evsiu-state.db'),
    backup: { dir: env.STATE_BACKUP_DIR ?? join(env.STATE_DIR ?? env.CACHE_DIR ?? '/tmp/evsiu-cinema-cache', 'backups'), at: env.STATE_BACKUP_AT ?? '03:30', keep: Number(env.STATE_BACKUP_KEEP ?? 14), cmd: env.STATE_BACKUP_CMD || undefined },
    trustedProxies: list(env.TRUSTED_PROXIES ?? '127.0.0.0/8,::1/128,172.16.0.0/12'),
    lanCidrs: list(env.LAN_CIDRS ?? '192.168.0.0/16,10.0.0.0/8'),
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/$/, ''),
    guestPort: Number(env.GUEST_PORT ?? 0) || 0,
    guestUrl: (env.GUEST_URL ?? '').replace(/\/$/, ''),
    partyRelay: /^wss?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~/-]*)?$/.test(env.PARTY_RELAY_URL ?? '') ? env.PARTY_RELAY_URL!.replace(/\/$/, '') : '',
    partyLink: /^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/?$/.test(env.PARTY_LINK_URL ?? '') ? env.PARTY_LINK_URL!.replace(/\/$/, '') : '',
    klipyKey: /^[A-Za-z0-9_-]{8,128}$/.test(env.KLIPY_API_KEY ?? '') ? env.KLIPY_API_KEY! : '',
    profileDefaults: { maxStreams: Number(env.DEFAULT_MAX_STREAMS ?? 2), remoteMbps: Number(env.DEFAULT_REMOTE_MBPS ?? 8), movieQuota: env.DEFAULT_MOVIE_QUOTA ? Number(env.DEFAULT_MOVIE_QUOTA) : undefined, tvQuota: env.DEFAULT_TV_QUOTA ? Number(env.DEFAULT_TV_QUOTA) : undefined, quotaDays: Number(env.DEFAULT_QUOTA_DAYS ?? 7) },
    requireAdmin2fa: env.REQUIRE_ADMIN_2FA === 'true',
    keepTag: {
      label: env.KEEP_TAG ?? 'evsiu-keep',
      radarr: env.RADARR_URL && env.RADARR_API_KEY ? { url: env.RADARR_URL.replace(/\/$/, ''), apiKey: env.RADARR_API_KEY } : undefined,
      sonarr: env.SONARR_URL && env.SONARR_API_KEY ? { url: env.SONARR_URL.replace(/\/$/, ''), apiKey: env.SONARR_API_KEY } : undefined,
      everyMin: Number(env.KEEP_TAG_EVERY_MIN ?? 60),
    },
    firstRangeBytes: Math.max(0, Math.round(Number(env.FIRST_RANGE_MB ?? 2) * 1024 * 1024)),
    headStore: {
      // a directory on disk (the NVMe cache volume), never /dev/shm: page cache is reclaimable, tmpfs is not
      dir: env.HEADSTORE_DIR ?? join(env.CACHE_DIR ?? '/tmp/evsiu-cinema-cache', 'heads'),
      maxGb: Number(env.HEADSTORE_GB ?? 64),
      headSec: Number(env.HEADSTORE_HEAD_SEC ?? 45),
      tailMb: Number(env.HEADSTORE_TAIL_MB ?? 32),
      enabled: env.HEADSTORE !== 'off',
      pinnedDir: env.HEADSTORE_PINNED_DIR || undefined,
      pinnedGb: Number(env.HEADSTORE_PINNED_GB ?? 2),
      concurrency: Number(env.HEADSTORE_FILLS ?? 2),
      playingDelaySec: Number(env.HEADSTORE_PLAYING_DELAY_SEC ?? 20),
      advisor: env.HEADSTORE_ADVISOR ?? 'auto',
      rewarmMin: Number(env.HEADSTORE_REWARM_MIN ?? 10),
    },
    mem: memConfigFromEnv(env, Number(env.HEADSTORE_GB ?? 64) * 1e9),
  };
  if (mode === 'live') {
    if (!cfg.jellyfinApiKey && !cfg.jellyfinUser) throw new Error('MODE=live needs JELLYFIN_API_KEY (recommended) or JELLYFIN_USER/JELLYFIN_PASSWORD');
    if (cfg.seerrUrl && !cfg.seerrApiKey) throw new Error('SEERR_URL is set but SEERR_API_KEY is missing');
  }
  return cfg;
}
