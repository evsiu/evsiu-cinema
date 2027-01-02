// Fastify BFF: serves the built SPA and /api/*. Secrets (Jellyfin API key, Seerr API key, user tokens) never leave here.
import { ensureStereoDownmix } from './playback/downmix';
import { TestModes } from './testmode';
import { FEEL_MAX_BODY, FeelStore } from './feel';
import { fromPlayReport } from '../../shared/feel';
import { DiagStore, DIAG_MAX_BODY, parseDiag } from './diag';
import { parseTestCommand } from '../../shared/testmode';
import { registerPairing, TvPairing } from './party/pairing';
import { PartyGifs, registerGifs } from './party/gifs';
import { CHANNEL_DOWN_MESSAGE, favKey } from '../../shared/channel-health';
import { statusSig } from '../../shared/prepare-stage';
import { configureResume } from '../../shared/ledger';
import { registerBrandRoutes, registerCollectionRoutes } from './catalog/collections';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import fastifyCompress from '@fastify/compress';
import { Readable } from 'node:stream';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { API, SESSION_HEADER, VIEWER_LANG_HEADER, type ConfigResponse, type LoginRequest, type MyListRequest, type FaultBody, type ReportBody, type RequestBody } from '../../shared/api';
import type { SearchState } from '../../shared/search-state';
import type { BrowseFilters, LiveChannel, Rating, SearchQuery, TitleKind } from '../../shared/types';
import { Companions, companionConfigFromEnv } from './pipeline/companions';
import { Cuts, cutsOn } from './pipeline/cuts';
import { Specials } from './pipeline/specials';
import { SubtitleRequests, subReqConfigFromEnv } from './pipeline/subrequests';
import { HttpError, LiveCatalog, type PlayOptions, type PlayToken, type Session } from './catalog/catalog';
import { LoginGuard, Signer, TokenStore, loadSecret, signImageUrls, viaTunnel } from './security/security';
import type { Config } from './config';
import { RecStills } from './live/recstills';
import { LiveThumbs, parseKind } from './live/livethumb';
import { gateMarket } from '../../shared/odds';
import { ATTRIBUTION, Weather } from './sports/weather';
import { OpenData } from './sports/open';
import { OpenCtx } from './sports/open/ctx';
import { NflverseStore } from './sports/sync/nflverse';
import { startNightlySync } from './sports/sync';
import { resolveVenue, wantsWeather } from './sports/venues';
import { Portraits, proxyHeadshots, registerPortraitRoute, soccerLike, wikiPortraitUrl } from './sports/portraits';
import { WikiPhotos } from './sports/wikiPhoto';
import { Logos, registerLogoRoute } from './sports/sports-logos';
import { Legends, registerLegendRoute } from './sports/legends';
import { annotateBlurhash, ImageCache, imageSelfTest, imageSrcs, pickFormat, type ImageSelfTest } from './images/images';
import { resolveClientClass, type ClientClass } from '../../shared/quality/caps';
import { ThroughputEstimator } from '../../shared/quality/smartstart';
import type { PrepareCancelBody, PrewarmBody, ResolveBody, StatusResponse } from '../../shared/api';
import { parseTitleId } from './catalog/map';
import type { RemoteCommand } from '../../shared/types';
import { JellyfinAdapter, knownPassword } from './upstream/jellyfin';
import { keepWal } from './wal-keeper';
import { Warmer, warmConfigFromEnv } from './playback/warm';
import { SeerrClient, seerrOptionsFromEnv } from './upstream/seerr';
import { clientIp, inAny, networkOf, RateLimiter } from './security/ratelimit';
import { ProfileAdmin, renderAvatarPng } from './catalog/profiles';
import { GUEST_HEADER, GuestKeys, isGuest, listenGuestPort, PartyTickets, safePlayPath } from './security/guest';
import { ChannelCheck } from './live/channelcheck';
import { IptvOrg, iptvConfigFromEnv, isRestream } from './live/iptvorg';
import { EspnSports } from './sports/espn';
import { F1Source } from './sports/f1';
import { AdTracker } from './ads/adtrack';
import { BreakDetector, enabledProfiles } from './ads/breakdetect';
import { BreakLog, breakLogEnabled, logConfigFromEnv } from './ads/breaklog';
import { registerBreakRoutes } from './ads/breakroutes';
import { AdLibrary } from './ads/library';
import { registerAdRoutes } from './ads/adroutes';
import { LEAGUES, leagueById } from '../../shared/sports';
import { SwrCache } from '../../shared/swr';
import { KeepTagSync } from './catalog/keeptag';
import { SecretBox } from './security/totp';
import { registerRound5 } from './routes/account';
import { canSelfRestart, registerSetupRoutes } from './routes/setup';
import { serverValue, SetupStore } from './setup/store';
import { ServiceHealth } from './setup/health';
import { altmountProviders } from './setup/providers';
import { registerDownloads } from './catalog/downloads';
import { registerRound8, type Round8 } from './routes/status-notify';
import { registerAlexa, type AlexaDeps } from './voice/alexa';
import { AltMountDetector, altMountConfigFromEnv } from './pipeline/degraded';
import { ArticleProbe } from './pipeline/article-probe';
import { CopySwap, requestFor } from './pipeline/copy-swap';
import { Healer, healerConfigFromEnv, type LibFile } from './pipeline/healer';
import { LabelCheck, labelCheckMode } from './pipeline/label-check';
import { keepTheatreFormat } from './arr/theatre-format';
import { sharedIndexerBudget } from './pipeline/indexer-budget';
import { RepostFeed, repostFeedConfigFromEnv, type WatchItem } from './pipeline/repost-feed';
import { MountGuard, mountRootsFromEnv } from './pipeline/mount-guard';
import { IndexerKeeper, keeperConfigFromEnv } from './pipeline/indexer-keeper';
import { ProwlarrKeeper } from './pipeline/prowlarr-keeper';
import { WantedSweeper, wantedConfigFromEnv } from './pipeline/wanted';
import { StuckImportWatchdog, stuckConfigFromEnv } from './pipeline/stuck-import';
import { BlocklistAuditor, blocklistRetryConfigFromEnv, kvHealNotes, kvRetryStore } from './pipeline/blocklist-audit';
import { NntpClient, nntpConfigFromEnv } from './usenet/nntp';
import { SPOTNET_INDEXER, SPOTNET_INDEXER_ID, SpotnetIndex, spotIdOfKey, spotnetConfigFromEnv } from './usenet/spotnet';
import { NntpArticleProber, probePolicyFromEnv } from './usenet/nntp-prober';
import { ReleaseTriage, triageConfigFromEnv, triageSig, type TriageCandidate } from './pipeline/release-triage';
import { HedgedSearch, hedgeConfigFromEnv, queryOf, type Hit } from './pipeline/hedged-search';
import type { PrefilterRequest } from './pipeline/release-prefilter';
import { GapBook, binsearchLookup, type GapRecord, type ProbeAnswer } from './catalog/gaps';
import { hookTokenOk } from './arr/arr-events';
import { forwardSab, sabProxyConfigFromEnv } from './pipeline/sab-proxy';
import { LocalNzb, localNzbConfigFromEnv, safeReleaseName } from './pipeline/local-nzb';
import { ResolveAhead, resolveConfigFromEnv } from './pipeline/resolve-ahead';
import { ReleaseRanker, rankConfigFromEnv, hardcodedSubs } from './pipeline/release-rank';
import { Canary, arrCanaryOps, canaryConfigFromEnv } from './pipeline/canary';
import { SearchLadder, ladderConfigFromEnv } from './pipeline/search-ladder';
import { Verifier, verifyConfigFromEnv } from './pipeline/verify';
import { ProvenStore, provenConfigFromEnv } from './pipeline/proven';
import { pipelineStats } from './pipeline/pipeline-stats';
import { prepareGate } from './pipeline/prepare-gate';
import { itemKeyOf } from './pipeline/release-ledger';
import { ReadyProbe, readyProbeConfigFromEnv } from './pipeline/ready-probe';
import { IntegrityVerifier, integrityConfigFromEnv } from './pipeline/integrity';
import { Janitor, janitorConfigFromEnv, registerJanitorRoutes, type ArrInstance } from './pipeline/janitor';
import { ReplayStore } from './sports/replay-store';
import { AutoRecorder, autoRecStore } from './sports/autorec';
import { parseRange } from './playback/headstore';
import { execFile } from 'node:child_process';
import { registerApkRoutes } from '../../clients/server/apk-routes';
import { registerPreviews, type PreviewService } from './playback/previews';
import { brotliCompressSync, constants as zc, gzipSync } from 'node:zlib';
import { directHosts, egressFetch, outsideViaVpn, reachable, restreamGuard, splitFetch, VpnCheck } from './live/egress';
import { PlutoSession, plutoFetch, plutoIdOf } from './live/pluto';
import { LiveHistory, PREVIEW_MAX_BW, PrimeCache, trimMasterToTile, startSegmentUrls, WarmLimiter, planRace, raceCandidates, resolveCandidate, type ResolveDeps, type Resolved } from './live/livestart';
import { capMaster, pruneDominated } from './live/streamrank';
import { sportsOnlyGuide } from '../../shared/sports-timeline';
import { linkLiveGame } from './live/livegame';
import { DiskCache, RateLimiter as SportsRateLimiter } from './sports/sports-infra';
import { HealthBook } from './sports/source-health';
import { registerSportsDataRoutes } from './sports/sports-routes';
import { rollSnap, withMovement, type RankSnap } from '../../shared/standings-move';
import { allowPlutoSelf, allowedUpstream, decodeUpstream, dropIncompleteTail, expectedLength, isPlaylistResponse, looksLikePlaylist, markAdSegments, mediaContentType, relayPath, rewritePlaylist, SegmentCache, segmentUrls } from './live/livehls';
import { joinedPlaylist, masterForSound, pickMaster, rewindConfigFromEnv, rewindRole, RewindStore, saveCap, stitchedPlaylist, stitchPlan, trackId, type RewindTrack } from './live/rewind';
import { GameKeeper, stillOnByScores } from './live/gamekeep';
import { alignToVideo, audioIdsOfInit, dropEdits, shiftTracks, stripAudioInit, stripAudioSegment, trackEdits } from './playback/fmp4';
import { streamPiece } from './playback/piecestream';
/** how long a play's first piece waits for the player's own init (the player cannot show the piece before its init anyway, so the wait costs nothing) before it takes the buffered path */
const PIECE_INIT_WAIT_MS = Number(process.env.PIECE_INIT_WAIT_MS ?? 15000);
/** A jump whose first piece gets no answer from Jellyfin this long is stuck behind its own play's earlier request (13 Dec,
 * Odyssey: Jellyfin held the piece 41 s while another request of the same play waited, under its per-play lock, for an ffmpeg
 * paused by throttling; only ending that job freed it). The player is told the stream is gone (410), which every player
 * answers with a fresh play at the same spot: a new play session, a new lock, and the old job ended. JUMP_STUCK_MS (ms, 0 = off).
 * OFF by default (13 Dec 23:01Z): a jump into a part not stored yet legitimately takes 14+ s for ffmpeg's first piece, and on
 * desktop the 410 left Edison's Spider-Man seek paused (the player asked again only 24 s later). Opt in with JUMP_STUCK_MS. */
const jumpStuckMs = (): number => Number(process.env.JUMP_STUCK_MS ?? 0);
/** pieces further than this from the last one asked for are a jump (Jellyfin restarts its ffmpeg for them: 24 s of pieces) */
const JUMP_PIECES = 8;
import { keepCopyVariants } from './playback/copyvariant';
import { sessionOf, withLadder } from './playback/ladder';
import { AudioSidecar, CODEC_STRING, SEG_SEC, audioPlaylist, segmentOf, withAudioRenditions } from './playback/audiohls';
import { SubWindows, vttOf, windowCues, type Cue } from './playback/subwindow';
import { SPEECH_BIN, SPEECH_MODEL, SpeechSubs } from './playback/speechsubs';
import { SOUND_INDEX } from '../../shared/subs/online';
import { parseSubtitleText, TranslatedSubs, translatorFromEnv, type CueSource } from './playback/subtranslate';
import { envNum } from './speed';
import { traced } from './trace';
import { AccessVerifier, accessConfigFromEnv, crossSiteWrite, hostAllowList, loggerOptions, securityHeaders, streamUpstreamUrl } from './security/hardening';
import { buildReport, serverBuild } from './buildinfo';

/** per app: compress an API body now into the ETag-keyed cache that the onSend hook answers from */
const precompress = new WeakMap<FastifyInstance, (body: string) => void>();

/** a route's own step timings (search), added to Server-Timing after app;dur */
const steps = new WeakMap<object, string>();

/**
 * Compressed API bodies by ETag (LRU): Home and page snapshots are identical for many requests, so brotli runs once
 * per snapshot instead of once per request. br (quality 5) where accepted, else gzip; small or non-JSON bodies pass.
 */
class CompressedCache {
  private m = new Map<string, Buffer>();
  hits = 0;
  constructor(private max = 64) {}
  encodingFor(accept: string | undefined, length: number, type: string): 'br' | 'gzip' | null {
    if (this.max <= 0 || length < 1024 || !/^application\/json/.test(type) || !accept) return null;
    if (/\bbr\b/.test(accept)) return 'br';
    if (/\bgzip\b/.test(accept)) return 'gzip';
    return null;
  }
  get(tag: string, enc: 'br' | 'gzip', payload: string): Buffer {
    const key = `${enc}:${tag}`;
    const hit = this.m.get(key);
    if (hit) {
      this.hits++;
      this.m.delete(key);
      this.m.set(key, hit);
      return hit;
    }
    const body = enc === 'br' ? brotliCompressSync(payload, { params: { [zc.BROTLI_PARAM_QUALITY]: 5, [zc.BROTLI_PARAM_MODE]: zc.BROTLI_MODE_TEXT, [zc.BROTLI_PARAM_SIZE_HINT]: payload.length } }) : gzipSync(payload, { level: 6 });
    if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value as string);
    this.m.set(key, body);
    return body;
  }
}

/**
 * Remembers a derived value for the few big strings (> 200 KB) the app keeps re-sending: JS strings hash once and compare
 * by pointer first, so a cached body found again costs a lookup, not a pass over megabytes. Small LRU.
 */
export class BigMemo<V> {
  private m = new Map<string, V>();
  constructor(private max = 8, private min = 200_000) {}
  get(k: string): V | undefined {
    if (k.length < this.min) return undefined;
    const v = this.m.get(k);
    if (v !== undefined) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): V {
    if (k.length >= this.min) {
      if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value as string);
      this.m.set(k, v);
    }
    return v;
  }
}

export interface AppDeps {
  fetchImpl?: typeof fetch;
  /** tests: is the VPN up, for the Jellyfin re-stream route /iptv/rs (default: the real VpnCheck; no gate when fetchImpl is injected) */
  vpnUp?: () => boolean;
  warmer?: Warmer;
  /** the janitor's Radarr / Sonarr (default: RADARR_* / SONARR_* and the optional 4K ones) — the live-fake stack injects its fakes */
  janitorArrs?: ArrInstance[];
  /** tests: replace the Alexa request-signature check (alexa-verify.ts); production never sets this */
  alexaVerify?: AlexaDeps['verify'];
}

/** open profiles: how long until the next Jellyfin password sweep (fast only while something is left or Jellyfin failed) */
export function openSweepDelay(s: { remaining: number | null; lastError?: string }): number {
  return s.remaining === 0 && !s.lastError ? 6 * 3_600_000 : 120_000;
}

/** this request comes from outside the home network (another network, or through the tunnel) */
const awayFromHome = (req: FastifyRequest, cfg: Config): boolean => viaTunnel(req.headers, cfg.tunnelHosts) || networkOf(clientIp(req.socket.remoteAddress ?? req.ip, req.headers, cfg.trustedProxies), cfg.lanCidrs) !== 'lan';

export async function buildApp(cfg: Config, deps: AppDeps = {}): Promise<{ app: FastifyInstance; catalog: LiveCatalog | null }> {
  // forwarding headers are believed only from the configured proxies (NPM / cloudflared on the Docker network)
  // security review 2026-10: the request log never carries play tokens, invite codes or session headers
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : loggerOptions(process.env.LOG_LEVEL ?? 'info'), trustProxy: (addr: string) => inAny(addr, cfg.trustedProxies), forceCloseConnections: true, maxParamLength: 1024 });
  const fetchImpl = deps.fetchImpl ?? fetch;
  // third-party streaming hosts are reached only through the VPN proxy (EGRESS_PROXY); unset = direct (dev / tests)
  const rawEgress = egressFetch(deps.fetchImpl ? undefined : process.env.EGRESS_PROXY, fetchImpl);
  // NZB downloads and the binsearch lookup: our own services directly, the indexer sites only through the VPN when there is one
  const indexerFetch = outsideViaVpn(rawEgress, fetchImpl, [process.env.PROWLARR_URL, process.env.ALTMOUNT_URL, process.env.SONARR_URL, process.env.RADARR_URL]);
  // Pluto TV channels sit in the lineup under our own address (server/src/live/pluto.ts); this fetch swaps it for Pluto's stitcher
  let pluto: { session: PlutoSession; selfHost: string } | undefined;
  // re-streams of paid channels (ESPN, the live CNN) are fetched only while a VPN is really up (server/src/live/egress.ts VpnCheck)
  const vpnCheck = new VpnCheck({ configured: !deps.fetchImpl && !!(process.env.EGRESS_PROXY ?? '').trim() && process.env.EGRESS_PROXY !== 'off', viaVpn: rawEgress, direct: fetchImpl, log: (m) => app.log.info(m) });
  // (tests inject their own fetch: no gate there)
  const egress = plutoFetch(deps.fetchImpl ? rawEgress : restreamGuard(rawEgress, isRestream, () => vpnCheck.up()), () => pluto);

  // ---------- security review 2026-10 (server/src/security/hardening.ts) ----------
  // DNS rebinding: the API answers only for host names we know (IP literals, PUBLIC_URL, TUNNEL_HOSTS, *.ts.net,
  // ALLOWED_HOSTS); a cross-site browser write (foreign Origin / Sec-Fetch-Site: cross-site) is refused
  const hostOk = hostAllowList({ publicUrl: cfg.publicUrl, tunnelHosts: cfg.tunnelHosts, corsOrigins: cfg.corsOrigins, extra: [...(process.env.ALLOWED_HOSTS ?? '').split(',').map((x) => x.trim()).filter(Boolean), ...(cfg.guestUrl ? [cfg.guestUrl] : [])] });
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    // the arrs call these from their containers, by the app's own container name, and each call carries a secret (the webhook token, or
    // AltMount's key, which AltMount checks): the host check does not apply to them
    if (/^\/api\/hooks\/sab\/api(\?|$)/.test(req.url)) return;
    if (process.env.ARR_WEBHOOK_TOKEN && (/^\/api\/hooks\/(arr|restart-guard|keep-set)(\?|$)/.test(req.url) || /^\/api\/hooks\/nzb(-fresh|-spot)?\/[^/?]+\.nzb(\?|$)/.test(req.url))) return;
    if (!hostOk(req.headers.host) || (req.headers['x-forwarded-host'] && !hostOk(String(req.headers['x-forwarded-host']).split(',')[0]))) return reply.code(421).send({ error: 'Unknown host name', code: 'bad_host' });
    if (crossSiteWrite(req.headers, req.method, cfg.corsOrigins) && !req.url.startsWith('/api/stream/')) return reply.code(403).send({ error: 'Cross-site request refused', code: 'cross_site' });
  });
  // security headers: CSP / frame-ancestors on the app shell, nosniff + referrer policy everywhere, HSTS behind HTTPS
  app.addHook('onSend', async (req, reply, payload) => {
    const type = String(reply.getHeader('content-type') ?? '');
    const h = securityHeaders({ https: req.protocol === 'https', html: /^text\/html/.test(type), api: req.url.startsWith('/api/') && !req.url.startsWith('/api/img') && !req.url.startsWith('/api/stream/') && !req.url.startsWith('/api/livehls/'), csp: process.env.CSP, connect: cfg.partyRelay ? partyConnect(cfg.partyRelay) : undefined });
    for (const [k, v] of Object.entries(h)) if (!reply.hasHeader(k)) reply.header(k, v);
    return payload;
  });

  if (cfg.corsOrigins.length) {
    app.addHook('onRequest', async (req, reply) => {
      const origin = req.headers.origin;
      if (!origin || !(cfg.corsOrigins.includes('*') || cfg.corsOrigins.includes(origin))) return;
      reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Headers', `content-type, ${SESSION_HEADER}, ${VIEWER_LANG_HEADER}, range`).header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      reply.header('Access-Control-Expose-Headers', 'content-range, accept-ranges, content-length, x-evsiu-partial, x-evsiu-snapshot, server-timing');
      if (req.method === 'OPTIONS') return reply.code(204).send();
    });
  }

  // round 9: Server-Timing on API answers (DevTools and scripts/live-timing.js show the BFF's own time per request)
  const started = new WeakMap<object, bigint>();
  app.addHook('onRequest', async (req) => void started.set(req.raw, process.hrtime.bigint()));
  // HTTP compression for JSON/HTML/JS (media and images are already compressed), and for HLS playlists: the piece list of a 2 h film is
  // 2-3 MB of near-identical lines, 3 s on a phone away from home before the first piece could even be asked for (23 Dec). It is sent
  // compressed only to a player that says it accepts that; a TV player that doesn't ask gets it as it is.
  await app.register(fastifyCompress, { global: true, threshold: 1024, encodings: ['br', 'gzip'], customTypes: /^(application\/json|text\/|application\/javascript|application\/(vnd\.apple\.|x-)mpegurl|audio\/(x-)?mpegurl)/i });
  app.get(API.config, async (req): Promise<ConfigResponse> => {
    const viaT = viaTunnel(req.headers, cfg.tunnelHosts);
    const away = awayFromHome(req, cfg);
    return { ...(away ? { away: true as const } : {}), mode: cfg.mode, serverName: cfg.serverName, version: cfg.version, build: buildReport(cfg.webDir), seerr: !!cfg.seerrUrl, via: viaT ? 'tunnel' : 'lan', streaming: !viaT || cfg.tunnelStreaming === 'allow', ...(cfg.partyRelay ? { partyRelay: cfg.partyRelay, ...(cfg.partyLink ? { partyLink: cfg.partyLink } : {}) } : {}), ...(cfg.partyRelay && cfg.klipyKey ? { partyGifs: true } : {}), ...(catalog?.offloads ? { rowOffload: true } : {}) };
  });
  // round 8: memory status (warm/pinned bytes, controller budget, PSI) when the head store runs
  // round 9: the image pipeline (sharp on the alpine image) is checked once at startup and reported here
  let images: ImageSelfTest | null = null;
  let imageCache: ImageCache | undefined;
  const imagesTest = imageSelfTest().then((r) => {
    images = r;
    if (!r.sharp || r.formats.length < 3) app.log.error({ images: r }, 'image proxy degraded: sharp is missing or cannot encode — artwork is served unresized from the source');
    return r;
  });
  let previews: PreviewService | null = null;
  let iptv: IptvOrg | null = null;
  // round 11: trailer previews (yt-dlp resolver, ffmpeg copy-mux, RAM clips) — counts and states, never keys or URLs
  app.get('/healthz', async () => ({ ok: true, mode: cfg.mode, version: serverBuild.sha, build: buildReport(cfg.webDir), ...(openStatus.attempts ? { openProfiles: openStatus } : {}), images: images ?? (await imagesTest), ...(imageCache ? { imageCache: { ...imageCache.stats, prewarm: imageCache.prewarmStats, disk: imageCache.diskUsage } } : {}), ...(catalog?.heads ? { memory: catalog.heads.health() } : {}), ...(catalog ? { speed: catalog.speedStats() } : {}), ...(previews ? { previews: previews.health() } : {}), ...(iptv ? { iptv: iptv.status() } : {}), ...((app as unknown as { rewindStatus?: () => unknown }).rewindStatus ? { rewind: (app as unknown as { rewindStatus: () => unknown }).rewindStatus() } : {}), ...(catalog?.merged ? { netflix: catalog.merged.netflixStatus() } : {}) }));

  let catalog: LiveCatalog | null = null;
  const openStatus: { attempts: number; cleared: number; remaining: number | null; lastError?: string } = { attempts: 0, cleared: 0, remaining: null };
  if (cfg.mode === 'live') {
    const jf = new JellyfinAdapter(cfg);
    // the stereo fold-down Jellyfin uses for stereo-only clients plays as loud as the app's own (playback/downmix.ts)
    if (cfg.jellyfinApiKey) {
      app.addHook('onReady', async () => {
        setTimeout(() => {
          ensureStereoDownmix(cfg.jellyfinUrl, jf.authHeader(cfg.jellyfinApiKey), fetchImpl as never)
            .then((r) => { if (r === 'fixed') app.log.info('jellyfin: stereo downmix set to Lo/Ro (AC-4), boost 1'); })
            .catch((e) => app.log.warn(`jellyfin: stereo downmix check failed: ${(e as Error).message}`));
        }, 15_000).unref();
      });
    }
    const seerr = cfg.seerrUrl && cfg.seerrApiKey ? new SeerrClient(cfg.seerrUrl, cfg.seerrApiKey, fetchImpl, seerrOptionsFromEnv()) : null;
    catalog = new LiveCatalog(cfg, jf, seerr, deps.warmer ?? new Warmer(warmConfigFromEnv()), fetchImpl);
    const cat = catalog;
    // nightly backup of the state file (ledger, profiles, invites, audit) to the backup dir (tank), then an optional hook
    const stopBackup = cat.state.scheduleNightly(cfg.backup.dir, cfg.backup.at, cfg.backup.keep, (path, err) => {
      cat.state.audit.add({ action: 'state.backup.nightly', target: path ?? undefined, ok: !err, detail: err ? { error: err.message } : undefined });
      cat.state.audit.prune(400);
      if (path && cfg.backup.cmd) execFile('/bin/sh', ['-c', cfg.backup.cmd], { env: { ...process.env, EVSIU_BACKUP: path }, timeout: 10 * 60_000 }, () => undefined);
    });
    // the database's checkpoints wait for the disk: done on a worker, so a slow disk never holds up a request (server/src/wal-keeper.ts)
    const stopWal = process.env.NODE_ENV === 'test' ? async () => undefined : keepWal(cat.state.db, cfg.stateFile, {
      onCheckpoint: (c) => { if (c.error || c.ms > 2000) app.log.warn(c, 'slow disk: a database checkpoint waited'); },
      onError: (e) => app.log.warn(`database checkpoints are back on the main thread: ${e.message}`),
    });
    // the RAM head store's candidates (Up Next of every active profile, …) every 5 minutes
    const headTick = setInterval(() => void cat.refreshHeads().catch(() => 0), 5 * 60_000);
    headTick.unref();
    // extra audio languages set ahead in Settings: a second copy's audio is fetched and lined up in the background (pipeline/companions.ts)
    // subtitles in any language from the title menu (pipeline/subrequests.ts): Bazarr searches the subtitle sites
    const subCfg = subReqConfigFromEnv();
    if (subCfg.bazarr && process.env.NODE_ENV !== 'test') {
      cat.subRequests = new SubtitleRequests(subCfg, {
        fetchImpl,
        refresh: async (id) => {
          await fetchImpl(`${cfg.jellyfinUrl}/Items/${encodeURIComponent(id)}/Refresh?MetadataRefreshMode=Default&ImageRefreshMode=None&ReplaceAllMetadata=false&ReplaceAllImages=false`, { method: 'POST', headers: { Authorization: `MediaBrowser Token="${cfg.jellyfinApiKey}"` }, signal: AbortSignal.timeout(20_000) });
        },
        log: (msg, d) => app.log.info({ ...d }, `[subtitles] ${msg}`),
      });
    }
    // subtitles made from the sound for a title nobody has any for (playback/speechsubs.ts); the model is fetched once, a while after the start
    if ((process.env.SUB_SPEECH ?? '').toLowerCase() !== 'off' && process.env.NODE_ENV !== 'test' && existsSync(SPEECH_BIN)) {
      const speech = new SpeechSubs({ dir: join(cfg.cacheDir, 'speech'), bin: SPEECH_BIN, model: SPEECH_MODEL, needFree: 1.5e9, ...(process.env.SUB_SPEECH_THREADS ? { threads: envNum(process.env, 'SUB_SPEECH_THREADS', 4) } : {}), log: (msg, d) => app.log.info({ ...d }, `[subtitles] ${msg}`) });
      cat.speech = speech;
      const get = () => void speech.prepare().catch((e: Error) => app.log.warn(`[subtitles] speech model: ${e.message}`));
      setTimeout(get, 120_000).unref();
      const speechTick = setInterval(get, 3_600_000);
      speechTick.unref();
      app.addHook('onClose', async () => { clearInterval(speechTick); speech.close(); });
    }
    const compCfg = companionConfigFromEnv();
    if (compCfg.enabled && process.env.NODE_ENV !== 'test') {
      cat.companions = new Companions(compCfg, {
        fetchImpl: indexerFetch,
        kvAll: () => cat.state.kvAll('companion'),
        kvPut: (k, v) => cat.state.kvPut('companion', k, v),
        log: (msg, d) => app.log.info({ ...d }, `[companion] ${msg}`),
      });
      const compTick = setInterval(() => void cat.companionSweep().catch(() => 0), 15 * 60_000);
      compTick.unref();
      app.addHook('onReady', async () => { setTimeout(() => void cat.companionSweep().catch(() => 0), 120_000).unref(); });
    }
    // a film's other versions, fetched when Play is pressed on one (pipeline/cuts.ts; CUTS=off)
    if (cutsOn(compCfg) && cfg.jellyfinApiKey && process.env.NODE_ENV !== 'test') {
      const table = (ns: string) => ({ all: () => cat.state.kvAll(ns), put: (k: string, v: string) => cat.state.kvPut(ns, k, v), remove: (k: string) => cat.state.kvDelete(ns, k) });
      cat.cuts = new Cuts({ ...compCfg, enabled: true }, {
        fetchImpl,
        known: table('cuts-known'),
        copies: table('cuts-copy'),
        listItem: (root, folder) => cat.jf.listVersion(root, folder),
        unlist: (o) => cat.jf.unlistVersions(o),
        playing: (id) => cat.jf.lastPlay(id),
        log: (msg, d) => app.log.info({ ...d }, `[versions] ${msg}`),
      });
    }
    // round 9: warm the shared catalog caches as soon as the server listens, then every CATALOG_WARM_MIN
    app.addHook('onReady', async () => {
      cat.startWarming();
      cat.startTruth();
      // profiles are open (no PINs, no passwords): clear any Jellyfin password so one tap signs in (retried every 2 min while any remain).
      // KEEP_PASSWORDS=1 opts out. The outcome is on /healthz (openProfiles) so a failure is visible without server logs.
      if (process.env.KEEP_PASSWORDS !== '1' && process.env.NODE_ENV !== 'test') {
        const sweep = async () => {
          openStatus.attempts++;
          try {
            let left = 0;
            for (const u of await jf.listUsers()) {
              if (!u.HasPassword || !u.Id) continue;
              if (u.Name && knownPassword(u.Name) !== undefined) continue; // signed in by the server (home admin): keep it
              try {
                try {
                  await jf.setPassword(u.Id, null);
                } catch (first) {
                  // the server API key can be refused; a signed-in administrator's own token does the reset
                  const admin = [...cat.sessions.values()].find((x) => x.profile.isAdmin && x.token);
                  if (!admin) throw first;
                  await jf.setPassword(u.Id, null, admin.token);
                }
                openStatus.cleared++;
                cat.state.audit.add({ action: 'password.cleared', target: u.Id, ok: true });
                app.log.info(`cleared the Jellyfin password of ${u.Name} (open profiles)`);
              } catch (e) {
                left++;
                openStatus.lastError = `${u.Name}: ${(e as Error).message}`.slice(0, 200);
                app.log.warn(`couldn't clear the Jellyfin password of ${u.Name}: ${(e as Error).message}`);
              }
            }
            openStatus.remaining = left;
            if (!left) openStatus.lastError = undefined;
          } catch (e) {
            openStatus.lastError = `list users: ${(e as Error).message}`.slice(0, 200);
          }
        };
        // every 2 min only while a password is left (or Jellyfin could not be asked); once none are left, every 6 h for a
        // profile added later. (Live zzn swept every 2 min for a month with nothing to clear: openProfiles.attempts 20,229.)
        let t: NodeJS.Timeout | undefined;
        const next = () => {
          t = setTimeout(() => void sweep().then(next), openSweepDelay(openStatus));
          t.unref();
        };
        void sweep().then(next);
        app.addHook('onClose', async () => clearTimeout(t));
      }
    });
    app.addHook('onClose', async () => {
      cat.warmer.stopAll();
      stopBackup();
      clearInterval(headTick);
      await cat.stopWarming();
      await stopWal();
      cat.state.close();
    });
    // free live TV from iptv-org (IPTV_ORG=on): one curated, probed M3U that Jellyfin reads as a tuner (server/src/live/iptvorg.ts).
    // Served outside /api (Jellyfin reaches it by the Docker service name) and guarded by a key derived from the server secret.
    const iptvCfg = iptvConfigFromEnv(process.env, cfg.port);
    if (iptvCfg.enabled) {
      const org = new IptvOrg(iptvCfg, join(cfg.cacheDir, 'iptv'), loadSecret(cfg.cacheDir), egress, undefined, (m) => app.log.info(m), fetchImpl);
      iptv = org;
      catalog.liveDirect = (name) => org.urlFor(name);
      catalog.liveTv.realName = (listed, number) => org.realName(listed, number);
      org.vpnUp = () => vpnCheck.up();
      catalog.liveVpn = { only: (name) => org.vpnOnly(name), up: () => vpnCheck.up(), ensure: (ms) => vpnCheck.ensure(ms), get version() { return vpnCheck.version; }, ...(vpnCheck.configured ? { check: async () => (await vpnCheck.ensure(60_000), vpnCheck.status()) } : {}) };
      app.addHook('onReady', async () => vpnCheck.start());
      app.addHook('onClose', async () => vpnCheck.stop());
      catalog.liveBad = (name) => org.markBad(name);
      catalog.liveAvc = (name, budgetMs) => org.avcUrlFor(name, budgetMs);
      catalog.liveUhd = (name, budgetMs) => org.uhdUrlFor(name, budgetMs);
      catalog.liveHevc = (name) => org.hevcUrlFor(name);
      catalog.livePlayable = { hevcOnly: (name) => org.hevcOnly(name), get version() { return org.playVersion; } };
      catalog.liveAlts = (name) => org.altsFor(name);
      catalog.liveStartSafe = (name) => org.history.startSafe(name);
      catalog.liveHeaders = (u) => org.headersFor(u);
      (app as unknown as { iptvOrg?: IptvOrg }).iptvOrg = org;
      app.get('/iptv/playlist.m3u', async (req, reply) => {
        if (!org.allows((req.query as { k?: string }).k)) return reply.code(404).send('not found');
        return reply.header('content-type', 'audio/x-mpegurl; charset=utf-8').header('cache-control', 'no-store').send(org.jellyfinPlaylist((u) => rsUrl(u)));
      });
      // Re-streams (ESPN, the live CNN, and every other one with IPTV_RESTREAMS=all) reach Jellyfin only through this route: its own plays and
      // RECORDINGS are fetched here through the VPN egress, and refused (503) while the VPN is down, so nothing ever reads them from the home
      // address. Every address in a playlist it answers comes back through here too.
      const rsBase = `${iptvCfg.selfUrl}/iptv/rs`;
      const rsUrl = (u: string, kind: 'm3u8' | 'seg' = 'm3u8'): string => {
        const plain = Buffer.from(u, 'utf8').toString('base64url');
        // the lineup's own entries must survive a restart (Jellyfin keeps its copy of the playlist): plain base64 when it fits the path limit
        const id = kind === 'm3u8' && plain.length <= 900 ? plain : relayPath('', '', u, kind).split('/').pop()!.replace(/\.[a-z0-9]{1,5}$/i, '');
        const ext = kind === 'm3u8' ? '.m3u8' : /\.(ts|m4s|mp4|aac|vtt|key)$/i.exec(new URL(u).pathname)?.[0] ?? '.ts';
        return `${rsBase}/${id}${ext}?k=${org.key()}`;
      };
      const rsVpnUp = async (): Promise<boolean> => (deps.vpnUp ? deps.vpnUp() : deps.fetchImpl ? true : vpnCheck.ensure(60_000));
      app.get('/iptv/rs/:file', async (req, reply) => {
        if (!org.allows((req.query as { k?: string }).k)) return reply.code(404).send('not found');
        const target = allowedUpstream(decodeUpstream((req.params as { file: string }).file.replace(/\.[a-z0-9]{1,5}$/i, '')));
        if (!target) return reply.code(404).send('not found');
        if (!(await rsVpnUp())) return reply.code(503).header('retry-after', '60').send('this channel plays only through a VPN, and none is up');
        let up: Response;
        try {
          up = await org.streamFetch()(target.toString(), { headers: { 'user-agent': 'Mozilla/5.0 (evsiu-cinema live relay)', accept: '*/*', ...org.headersFor(target.toString()), ...(typeof req.headers.range === 'string' && /^bytes=[\d,\s-]+$/.test(req.headers.range) ? { range: req.headers.range } : {}) }, redirect: 'follow', signal: AbortSignal.timeout(15_000) });
        } catch (e) {
          return (e as { code?: string }).code === 'vpn_required' ? reply.code(503).send('this channel plays only through a VPN, and none is up') : reply.code(504).send('the channel did not answer');
        }
        if (!up.ok && up.status !== 206) return reply.code(up.status === 404 || up.status === 410 ? 404 : 502).send(`the channel answered ${up.status}`);
        const ct = up.headers.get('content-type');
        if (isPlaylistResponse(target.pathname, ct)) {
          const raw = await up.text().catch(() => '');
          if (!looksLikePlaylist(ct, raw)) return reply.code(502).send('not a playlist');
          const out = rewritePlaylist(raw, up.url || target.toString(), (abs, isPl) => rsUrl(abs, isPl ? 'm3u8' : 'seg'));
          return reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'no-store').send(out);
        }
        reply.code(up.status);
        const encoded = !!up.headers.get('content-encoding');
        for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          const v = h === 'content-type' ? mediaContentType(target.pathname, ct) : up.headers.get(h);
          if (v && !(encoded && (h === 'content-length' || h === 'content-range' || h === 'accept-ranges'))) reply.header(h, v);
        }
        if (!up.body) return reply.send();
        return reply.send(Readable.fromWeb(up.body as import('node:stream/web').ReadableStream));
      });
      app.get('/iptv/guide.xml', async (req, reply) => {
        if (!org.allows((req.query as { k?: string }).k)) return reply.code(404).send('not found');
        return reply.header('content-type', 'application/xml; charset=utf-8').header('cache-control', 'no-store').send(org.guide() || '<tv/>');
      });
      if (iptvCfg.pluto) {
        // minted through the VPN like every stream request, so Pluto sees one address for the token and the streams
        pluto = { session: new PlutoSession(rawEgress, join(cfg.cacheDir, 'iptv', 'pluto-client.json')), selfHost: new URL(iptvCfg.selfUrl).host.toLowerCase() };
        allowPlutoSelf(pluto.selfHost);
        // Jellyfin (recordings, its own players) follows the lineup address here: a redirect to the stitcher with the current token
        app.get('/iptv/pluto/:file', async (req, reply) => {
          const id = plutoIdOf(`/iptv/pluto/${(req.params as { file: string }).file}`);
          if (!org.allows((req.query as { k?: string }).k) || !id || !pluto) return reply.code(404).send('not found');
          try { return reply.header('cache-control', 'no-store').redirect(await pluto.session.stitchUrl(id), 302); } catch { return reply.code(502).send('Pluto TV unavailable'); }
        });
      }
      app.get('/iptv/logo/:id', async (req, reply) => {
        if (!org.allows((req.query as { k?: string }).k)) return reply.code(404).send('not found');
        const l = await org.logo((req.params as { id: string }).id);
        if (!l) return reply.code(404).send('no logo');
        return reply.header('content-type', l.type).header('cache-control', 'public, max-age=604800').send(l.body);
      });
      app.addHook('onReady', async () => org.start(() => org.register(cfg.jellyfinUrl, jf.authHeader(cfg.jellyfinApiKey)).catch((e) => app.log.warn(`iptv-org: Jellyfin registration failed: ${(e as Error).message}`))));
      app.addHook('onClose', async () => org.stop());
      // starred channels: the lineup never drops one, and the channel check looks at them every few minutes
      let stars = { at: 0, keys: new Set<string>() };
      const liveCat = catalog;
      const starred = (name: string): boolean => {
        if (Date.now() - stars.at > 5_000) { try { stars = { at: Date.now(), keys: liveCat.state.liveFavKeys() }; } catch { /* closing */ } }
        return stars.keys.has(favKey(name));
      };
      org.starred = starred;
      // which free channels really show a picture (server/src/live/channelcheck.ts): blank / dead ones leave the guide, and come back when they play
      if (process.env.LIVE_CHECK !== 'off') {
        const online = reachable(rawEgress);
        const check = new ChannelCheck({ channels: () => org.channelStreams(), fetch: org.streamFetch(), file: join(cfg.cacheDir, 'iptv', 'channel-check.json'), starred, online, onOk: (name) => liveCat.channelHealth.ok(name), log: (m) => app.log.info(m) });
        catalog.liveHidden = check;
        org.badStream = (name, url) => check.isBadStream(name, url);
        catalog.liveDoubt = (name) => {
          void check.look(name).catch(() => undefined);
          // our own way out is down (VPN or internet): that is no fault of the channel
          void online().then((up) => { if (!up) liveCat.channelHealth.ok(name); });
        };
        org.preferUrl = (name) => check.workingUrl(name);
        org.retired = (name) => check.retired(name);
        org.checkSummary = () => check.summary();
        app.addHook('onReady', async () => check.start());
        app.addHook('onClose', async () => check.stop());
      }
    }
    imageCache = new ImageCache(cfg, fetchImpl, () => jf.authHeader(cfg.jellyfinApiKey), (line) => app.log.warn(line), new RecStills({ dir: join(cfg.cacheDir, 'recstills'), jellyfinUrl: cfg.jellyfinUrl, auth: () => jf.authHeader(cfg.jellyfinApiKey), log: (line) => app.log.warn(line) }));
    previews = registerLive(app, cfg, catalog, imageCache, fetchImpl, new Signer(loadSecret(cfg.cacheDir)), deps.janitorArrs, egress, deps.alexaVerify, indexerFetch);
  } else {
    // the TV pairing needs no media server: it works in mock mode too (one shared caller: there are no sessions)
    // (no sign-in here, so every screen is one owner, unless a test names its screens: a live server tells them apart by session)
    registerPairing(app, new TvPairing(), (req) => ({ owner: String(req.headers['x-mock-screen'] ?? 'mock'), guest: false }));
    // (KLIPY_BASE: a stand-in KLIPY for the e2e tests; mock mode only)
    if (cfg.klipyKey) registerGifs(app, new PartyGifs({ key: cfg.klipyKey, fetch: fetchImpl, base: process.env.KLIPY_BASE, customerId: 'mock' }), () => undefined);
    app.setErrorHandler((err: Error, _req, reply) => reply.code(err instanceof HttpError ? err.status : 500).send({ error: err instanceof HttpError ? err.message : 'Something went wrong' }));
    app.all('/api/*', async (_req, reply) => reply.code(404).send({ error: 'MODE=mock: the browser runs MockSource; no live API' }));
  }

  // ETags on API JSON (registered last so it hashes the final payload, after BlurHash annotation): unchanged home/title payloads cost a 304, not a re-download
  // round 9: the compressed body is cached by ETag, so a snapshot served to many requests is compressed once
  const packed = new CompressedCache(cfg.mode === 'live' ? 64 : 0);
  const tagOf = new BigMemo<string>();
  const etagOf = (payload: string) => tagOf.get(payload) ?? tagOf.set(payload, `W/"${createHash('sha1').update(payload).digest('base64url').slice(0, 27)}"`);
  // (the Live keep-warm compresses a rebuilt guide ahead of its first request: same ETag, same cache entries as the hook below)
  precompress.set(app, (body) => { const tag = etagOf(body); for (const enc of ['br', 'gzip'] as const) packed.get(tag, enc, body); });
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.method !== 'GET' || typeof payload !== 'string' || !req.url.startsWith('/api/') || reply.statusCode !== 200) return payload;
    // a route that said no-store (Settings > Setup) is neither tagged nor kept in the compressed cache
    if (String(reply.getHeader('cache-control') ?? '').includes('no-store')) return payload;
    const tag = etagOf(payload);
    reply.header('ETag', tag).header('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === tag) {
      reply.code(304);
      return '';
    }
    const enc = packed.encodingFor(req.headers['accept-encoding'], payload.length, String(reply.getHeader('content-type') ?? 'application/json'));
    if (!enc) return payload;
    const body = packed.get(tag, enc, payload);
    reply.header('Content-Encoding', enc).header('Vary', 'Accept-Encoding').header('Content-Length', String(body.length));
    return body;
  });

  // (Server-Timing last: it includes signing, BlurHash, ETag and compression)
  app.addHook('onSend', async (req, reply, payload) => {
    const t0 = started.get(req.raw);
    if (t0 !== undefined && req.url.startsWith('/api/') && !req.url.startsWith('/api/stream/') && !req.url.startsWith('/api/livehls/')) {
      const own = steps.get(reply.raw);
      reply.header('Server-Timing', `app;dur=${(Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1)}${own ? `, ${own}` : ''}`);
    }
    return payload;
  });

  // Android TV / Fire TV install links (/get/firetv, /get/android, /get/<apk>) — ANDROID_APK_DIR / _PATH / _URL
  registerApkRoutes(app);

  // SPA (built web app). Hashed assets are immutable; index.html is not cached.
  if (existsSync(cfg.webDir)) {
    await app.register(fastifyStatic, {
      root: cfg.webDir,
      wildcard: false,
      // batch 9: scripts/precompress.mjs writes <file>.br / .gz at build time (brotli q11); serve those as is instead of
      // compressing per request (the global compress plugin skips a response that already has a content-encoding)
      preCompressed: true,
      setHeaders: (res, path) => {
        if (/\/assets\//.test(path)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else res.header('Cache-Control', 'no-cache');
        // the Samsung app's own page (file://) loads its current version from here (scripts/build-tizen.mjs); its fonts need this
        if (/[\\/]tv[\\/]samsung[\\/]/.test(path)) res.header('Access-Control-Allow-Origin', '*');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      // a hashed chunk from an older build (the page was loaded before an update): a real 404, never index.html — the
      // app reloads itself into the new build (web/src/app/updateCheck.ts recoverFromStaleChunk)
      if (req.url.startsWith('/assets/')) return reply.code(404).header('Cache-Control', 'no-store').type('text/plain').send('Not found');
      return reply.type('text/html').header('Cache-Control', 'no-cache').sendFile('index.html');
    });
  }
  return { app, catalog };
}

function registerLive(app: FastifyInstance, cfg: Config, catalog: LiveCatalog, images: ImageCache, fetchImpl: typeof fetch, signer: Signer, janitorArrs?: ArrInstance[], egress: typeof fetch = fetchImpl, alexaVerify?: AlexaDeps['verify'], indexerFetch: typeof fetch = fetchImpl): PreviewService {
  const guard = new LoginGuard();
  const sseTokens = new TokenStore<string>(60_000);
  const limiter = new RateLimiter();
  /** the real client address (CF-Connecting-IP / X-Forwarded-For only from trusted proxies) */
  const ip = (req: FastifyRequest) => clientIp(req.socket.remoteAddress ?? req.ip, req.headers, cfg.trustedProxies);
  // ---- guests (security/guest.ts): the guest port lists only invited profiles this device redeemed, never the household ----
  const guestKeys = new GuestKeys(loadSecret(cfg.cacheDir));
  const parties = new PartyTickets(loadSecret(cfg.cacheDir));
  /** watch-party groups a session opened a link to (it may join them though they are outside its circle) */
  const partyGroups = new Map<string, Set<string>>();
  const guestReq = (req: FastifyRequest) => isGuest(req.raw, cfg.guestPort);
  /** an invited profile (made from an invite), as opposed to the household's */
  const invited = (userId: string) => !!catalog.state.meta(userId)?.inviteId;
  const guestVisible = (req: FastifyRequest, profileId: string) => invited(profileId) && guestKeys.profiles(req.headers[GUEST_HEADER]).includes(profileId);
  if (cfg.guestPort && process.env.NODE_ENV !== 'test') {
    let guestSrv: { close(): unknown } | null = null;
    app.addHook('onListen', async () => {
      guestSrv = await listenGuestPort(app.server, cfg.guestPort, cfg.host);
      app.log.info(`guest entrance on :${cfg.guestPort}${cfg.guestUrl ? ` (${cfg.guestUrl})` : ''}`);
    });
    app.addHook('onClose', async () => void guestSrv?.close());
  }
  app.addHook('onRequest', async (req, reply) => {
    if (!guestReq(req)) return;
    // no household management from the guest entrance, and none of the server-to-server doors: arr webhooks (they hand out
    // NZBs), the IPTV playlist, Alexa, app downloads. /healthz answers only that the server is up.
    if (/^\/(api\/(admin|2fa|ledger\/import|hooks|alexa|v3)|iptv|alexa|get)(\/|\?|$)/.test(req.url)) return reply.code(403).send({ error: 'Not available to guests', code: 'guest_only' });
    if (/^\/healthz(\?|$)/.test(req.url)) return reply.send({ ok: true });
  });
  // per-profile (else per-IP) budget for every API call
  app.addHook('onRequest', async (req, reply) => {
    // (media: stream proxy and preview clips — a <video> makes many Range requests per play)
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/hooks/sab/') || req.url.startsWith('/api/img') || req.url.startsWith('/api/avatar-art/') || req.url.startsWith('/api/stream/') || req.url.startsWith('/api/livehls/') || /^\/api\/preview\/[^/]+\/[^/?]+(\?|$)/.test(req.url)) return;
    const sid = req.headers[SESSION_HEADER] as string | undefined;
    const who = (sid && catalog.sessions.get(sid)?.userId) || `ip:${ip(req)}`;
    // (each device has its own allowance of page reads: a household shares one profile, and one busy screen must not stop the others' pages)
    const wait = limiter.take('api', `${who}|${ip(req)}`) || (req.method === 'POST' && req.url.startsWith(API.request) ? limiter.take('request', who) : 0) || (req.method === 'POST' && req.url.startsWith(API.prewarm) ? limiter.take('prewarm', who) : 0) || (req.method === 'POST' && req.url.startsWith('/api/play/') ? limiter.take('play', who) : 0);
    if (wait) return reply.code(429).header('Retry-After', String(wait)).send({ error: 'Too many requests — slow down a little.', code: 'rate_limited' });
  });
  const idleMs = cfg.sessionIdleDays * 86_400_000;
  const tunnel = (req: FastifyRequest) => viaTunnel(req.headers, cfg.tunnelHosts);
  // round 11: server-direct trailer previews; pages warm the URL resolution of what they show first
  // (`session` is defined below; it is only called per request)
  const previews = registerPreviews(app, cfg, catalog, { session: (req) => session(req), ip, tunnel });
  const warm = (s: Session, page: Parameters<PreviewService['warmPage']>[1]) => {
    try {
      previews.warmPage(s, page);
    } catch {
      /* never fails a page */
    }
  };

  /** API session: header only (never a URL), expires after `SESSION_IDLE_DAYS` without use. */
  const session = (req: FastifyRequest): Session => {
    const id = req.headers[SESSION_HEADER] as string | undefined;
    const s = id ? catalog.sessions.get(id) : undefined;
    // code `session_ended`: the client signs in again in place (silently for a profile without a PIN) — distinct
    // from `mfa_required`, which is also a 401
    if (!s) throw new HttpError(401, 'Not signed in', undefined, 'session_ended');
    const now = Date.now();
    if (now - (s.lastSeen ?? s.createdAt ?? now) > idleMs) {
      catalog.sessions.delete(s.id);
      catalog.playTokens.revokeSession(s.id);
      throw new HttpError(401, 'Session expired', undefined, 'session_ended');
    }
    // a household profile's session is never used through the guest entrance
    if (guestReq(req) && !invited(s.userId)) throw new HttpError(403, 'This profile isn’t available here', undefined, 'guest_only');
    s.lastSeen = now;
    catalog.sessions.touch(s);
    if (req.headers[VIEWER_LANG_HEADER]) catalog.noteViewerLang(s.userId, req.headers[VIEWER_LANG_HEADER]);
    s.ip = ip(req);
    s.remote = guestReq(req) || networkOf(s.ip, cfg.lanCidrs) !== 'lan';
    if (!lastLive && !liveWarmQueued) { liveWarmQueued = true; setTimeout(() => warmLive(s), 3_000).unref(); }   // first request after a restart (sessions survive it): warm Live too
    return s;
  };
  /**
   * Profile list and sign-in through the Cloudflare tunnel only behind Cloudflare Access. Security review 2026-10:
   * with CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD the signed Cf-Access-Jwt-Assertion is verified (a client can send an
   * email header itself when a hostname isn't actually behind Access); without them only the header's presence is
   * checked, as before (logged once at startup).
   */
  const access = new AccessVerifier(accessConfigFromEnv(), fetchImpl);
  if (cfg.requireAccessOnTunnel && !access.configured && process.env.NODE_ENV !== 'test')
    app.log.warn('REQUIRE_ACCESS_ON_TUNNEL: set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD so the Cloudflare Access assertion is verified, not just present');
  const gate = async (req: FastifyRequest) => {
    if (!cfg.requireAccessOnTunnel || !tunnel(req)) return;
    const ok = access.configured ? !!(await access.verify(req.headers['cf-access-jwt-assertion'] as string | undefined)) : !!req.headers['cf-access-authenticated-user-email'];
    if (!ok) throw new HttpError(403, 'Outside your home network evsiu Media is only reachable through Cloudflare Access (or Tailscale).');
  };

  app.setErrorHandler((err: Error, _req, reply) => {
    const status = err instanceof HttpError ? err.status : (err as { status?: number }).status ?? (err as { response?: { status?: number } }).response?.status ?? (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    if (err instanceof HttpError && err.retryAfter) reply.header('Retry-After', String(err.retryAfter));
    // security review 2026-10: an unexpected 5xx (upstream library error, TypeError, …) is logged, not echoed: its
    // message can carry upstream URLs or internals. Our own HttpErrors keep their (user-facing) message.
    const message = err instanceof HttpError || status < 500 ? err.message : 'Something went wrong on the server. Try again in a moment.';
    reply.code(status >= 400 && status < 600 ? status : 500).send({ error: message, ...(err instanceof HttpError && err.code ? { code: err.code } : {}), ...(err instanceof HttpError && err.extra ? err.extra : {}) });
  });

  app.get(API.profiles, async (req) => {
    await gate(req);
    const all = (await catalog.profiles()).map((p) => ({ ...p, pinKind: p.hasPin ? ('password' as const) : ('none' as const) }));
    return guestReq(req) ? all.filter((p) => guestVisible(req, p.id)) : all;
  });
  app.post<{ Body: LoginRequest }>(API.login, async (req) => {
    await gate(req);
    const wait = guard.checkIp(ip(req));
    if (wait) throw new HttpError(429, 'Too many sign-in attempts. Try again in a minute.', wait);
    if (!req.body || typeof req.body !== 'object' || typeof req.body.profileId !== 'string' || (req.body.pin !== undefined && req.body.pin !== null && typeof req.body.pin !== 'string')) throw new HttpError(400, 'Expected { profileId, pin }');
    // reserved before the first await: parallel guesses count against the lockout too (security review 2026-10)
    if (guestReq(req) && !guestVisible(req, req.body.profileId)) throw new HttpError(404, 'Unknown profile');
    const locked = guard.attempt(req.body.profileId);
    if (locked) throw new HttpError(429, `Too many wrong PINs. This profile is locked for ${Math.ceil(locked / 60)} min.`, locked);
    try {
      // profiles are open (no PIN): a profile whose Jellyfin account still has a password (the clean-up below couldn't clear it) takes it here
      const s = await catalog.login(req.body.profileId, req.body.pin ?? '');
      guard.success(req.body.profileId);
      s.createdAt = s.lastSeen = Date.now();
      s.ip = ip(req);
      s.remote = guestReq(req) || networkOf(s.ip, cfg.lanCidrs) !== 'lan';
      catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'login', ip: s.ip, ok: true, detail: { remote: s.remote, ...(guestReq(req) ? { guest: true } : {}) } });
      catalog.scheduleHeads();
      // build this profile's Home while the app switches screens (the Home request then shares it)
      catalog.precomputeHome(s);
      warmLive(s);
      return { session: s.id, profile: s.profile };
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) {
        guard.failure(req.body.profileId);
        catalog.state.audit.add({ action: 'login', target: req.body.profileId, ip: ip(req), ok: false, detail: { reason: 'wrong password' } });
      }
      throw e;
    } finally {
      guard.release(req.body.profileId);
    }
  });
  app.post(API.logout, async (req) => {
    const id = req.headers[SESSION_HEADER] as string | undefined;
    if (id) {
      catalog.sessions.delete(id);
      catalog.playTokens.revokeSession(id);
    }
    return { ok: true };
  });
  // round 8 (routes8.ts): Leaving Soon (Maintainerr), Sportarr fixtures, persisted ratings, Radarr/Sonarr prepare states
  let r8: Round8 | null = null;
  // the ephemeral-library janitor (janitor.ts), registered with the round-5 admin routes below
  let jan: Janitor | null = null;
  /**
   * Snapshot headers: `x-evsiu-snapshot: fresh|stale|built` and, when some upstream missed the page's deadline,
   * `x-evsiu-partial: 1` (the rest is being filled in: asking again in ~2 s returns the complete page).
   */
  const snapHeaders = (reply: FastifyReply, r: { partial?: boolean; from: string }) => {
    reply.header('x-evsiu-snapshot', r.from);
    if (r.partial) reply.header('x-evsiu-partial', '1');
  };
  app.get(API.home, async (req, reply) => {
    const s = session(req);
    const r = await catalog.homeWithMeta(s);
    snapHeaders(reply, r);
    warm(s, r.value);
    return r.value;
  });
  app.get<{ Params: { kind: string } }>('/api/home/:kind', async (req, reply) => {
    if (req.params.kind !== 'movie' && req.params.kind !== 'show') throw new HttpError(404, 'Unknown page');
    const s = session(req);
    const r = await catalog.pageWithMeta(s, `kind:${req.params.kind}`);
    snapHeaders(reply, r);
    warm(s, r.value);
    return r.value;
  });
  app.get<{ Params: { id: string } }>('/api/service/:id', async (req, reply) => {
    const s = session(req);
    const r = await catalog.servicePageWithMeta(s, req.params.id);
    snapHeaders(reply, r);
    warm(s, r.value);
    return r.value;
  });
  app.get<{ Querystring: Record<string, string> }>(API.browse, async (req) => {
    const q = req.query;
    const f: BrowseFilters = {
      kind: (q.kind as BrowseFilters['kind']) ?? 'all', genre: q.genre, decade: q.decade ? Number(q.decade) : undefined, minScore: q.minScore ? Number(q.minScore) : undefined,
      maxRuntime: q.maxRuntime ? Number(q.maxRuntime) : undefined, is4k: q.is4k === 'true' || q.is4k === '1' || undefined, language: q.language, where: (q.where as BrowseFilters['where']) ?? 'all', service: q.service || undefined,
      sort: (q.sort as BrowseFilters['sort']) ?? 'popular',
      page: q.page ? Math.max(1, Math.min(500, Number(q.page) || 1)) : undefined,
    };
    return catalog.browse(session(req), f);
  });
  app.get(API.genres, async (req) => (session(req), catalog.genres()));
  registerCollectionRoutes(app, catalog, session);
  registerBrandRoutes(app, catalog.logos, join(cfg.cacheDir, 'brand-art'), catalog.seerr ? catalog.tiles() : undefined);
  // tiles that change on their own (catalog/tile-keeper.ts): a daily check; Settings › Tiles lists what changed and can undo it
  if (catalog.seerr) {
    const keeper = catalog.tiles();
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => keeper.start());
    app.addHook('onClose', async () => keeper.stop());
  }
  const tilesAdmin = (req: Parameters<typeof session>[0]) => {
    if (!session(req).profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden');
    if (!catalog.seerr) throw new HttpError(503, 'Catalog not configured', undefined, 'unavailable');
    return catalog.tiles();
  };
  app.get('/api/admin/tiles', async (req) => tilesAdmin(req).state());
  app.post<{ Body: { id?: string } }>('/api/admin/tiles/undo', { bodyLimit: 1024 }, async (req) => {
    const k = tilesAdmin(req);
    const id = typeof req.body?.id === 'string' ? req.body.id.slice(0, 64) : '';
    if (!k.undo(id)) throw new HttpError(404, 'Nothing to undo for that tile', undefined, 'not-found');
    return k.state();
  });
  app.post('/api/admin/tiles/check', async (req) => {
    const k = tilesAdmin(req);
    await k.check();
    return k.state();
  });
  app.get<{ Params: { id: string } }>('/api/genre/:id', async (req) => catalog.genre(session(req), req.params.id));
  app.get<{ Params: { kind: TitleKind; id: string }; Querystring: { guess?: string } }>('/api/title/:kind/:id', async (req) => {
    const s = session(req);
    const t = await catalog.title(s, req.params.kind, req.params.id);
    // the title page previews after 1 s: resolve its trailer now (cheap when known; URL resolution only). A title the app only expects to be
    // opened (nav/intent.ts) waits behind the ones somebody is looking at
    if (t.trailer?.kind === 'youtube' && t.trailer.key && /^[A-Za-z0-9_-]{11}$/.test(t.trailer.key)) void previews.resolver.resolve(t.trailer.key, req.query.guess ? 'low' : 'high').catch(() => null);
    const t8 = r8 ? r8.title(s, t) : t;
    // ephemeral library: "Leaves the NAS in 3 days"
    return jan ? jan.annotate(t8) : t8;
  });
  // a film's versions, when its page came without them (pipeline/cuts.ts: one indexer search at most)
  app.get<{ Params: { id: string } }>('/api/title/movie/:id/cuts', async (req) => catalog.findCuts(session(req), req.params.id));
  // a show's videos with its seasons' own, when its page came without them
  app.get<{ Params: { id: string } }>('/api/title/show/:id/videos', async (req) => catalog.showVideos(session(req), req.params.id));
  // its specials that can be played; `find` looks for copies (pipeline/specials.ts: one indexer search at most)
  app.get<{ Params: { id: string }; Querystring: { find?: string } }>('/api/title/show/:id/specials', async (req) => catalog.showSpecials(session(req), req.params.id, req.query.find === '1'));
  // round 9: trailer for a focused card (Netflix / Apple TV-style previews), cached 7 days
  app.get<{ Params: { kind: string; id: string } }>('/api/trailer/:kind/:id', async (req) => catalog.trailer(session(req), req.params.kind, req.params.id));
  app.get<{ Params: { kind: TitleKind; id: string } }>('/api/title/:kind/:id/similar', async (req) => catalog.similar(session(req), req.params.kind, req.params.id));
  app.get<{ Params: { id: string } }>('/api/person/:id', async (req) => catalog.person(session(req), req.params.id));
  app.get<{ Params: { id: string } }>('/api/person/:id/collaborators', async (req) => catalog.personCollaborators(session(req), req.params.id));
  // search answers carry their own step timings in Server-Timing (trace.ts): where a slow word's time went, without a debugger
  const withTiming = async <T>(reply: FastifyReply, work: () => Promise<T>): Promise<T> => {
    const { value, timing } = await traced(work);
    if (timing) steps.set(reply.raw, timing);
    return value;
  };
  app.get<{ Querystring: { q?: string } }>(API.search, async (req, reply) => withTiming(reply, () => catalog.search(session(req), (req.query.q ?? '').slice(0, 200))));
  // search v2: every match, a page at a time (library first, then what can be got), themes and holidays; GET /api/themes lists the taxonomy
  const searchQuery = (qs: Record<string, string | undefined>, theme?: string): SearchQuery => {
    const num = (v: string | undefined, lo: number, hi: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Math.floor(Number(v)))) : undefined);
    const pick = <T extends string>(v: string | undefined, ok: readonly T[]): T | undefined => (ok as readonly string[]).includes(v ?? '') ? (v as T) : undefined;
    return {
      q: (qs.q ?? '').slice(0, 200), theme,
      kind: pick(qs.kind, ['all', 'movie', 'show'] as const), where: pick(qs.where, ['all', 'nas', 'ondemand'] as const), genre: qs.genre ? qs.genre.slice(0, 40) : undefined,
      decade: num(qs.decade, 1900, 2030), minScore: num(qs.minScore, 0, 10), sort: pick(qs.sort, ['relevance', 'popular', 'newest', 'score', 'az', 'added'] as const),
      page: num(qs.page, 1, 500), pageSize: num(qs.pageSize, 10, 120), ...(qs.exact === '1' || qs.exact === 'true' ? { exact: true } : {}),
    };
  };
  app.get<{ Querystring: Record<string, string> }>(API.searchPage, async (req, reply) => withTiming(reply, () => catalog.searchPage(session(req), searchQuery(req.query))));
  app.get(API.themes, async (req) => catalog.themeList(session(req)));
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>('/api/themes/:id', async (req) => catalog.searchPage(session(req), searchQuery(req.query, req.params.id)));
  // admin: per-rail coverage (returned / eligible / dropped and why) and the library counts vs what Jellyfin reports
  app.get(API.coverage, async (req) => catalog.coverage(session(req)));
  // Settings > Stats (every profile): cached counts, never waits on an indexer
  app.get(API.stats, async (req) => catalog.stats(session(req)));
  app.get(API.cantGet, async (req) => {
    const s = session(req);
    if (s.profile.isKids) throw new HttpError(403, 'Not available on a kids profile');
    return catalog.gaps?.view() ?? null;
  });
  app.get(API.sports, async (req) => {
    const s = session(req);
    const ev = await catalog.sports(s);
    return r8 ? r8.sports(s, ev) : ev;
  });
  // Sports hub: scoreboards, standings and headlines (server/src/sports/espn.ts, in-memory cache only); kids profiles get nothing
  // batch 1: a request budget for ESPN (about 2 req/s), a gzip disk cache for the heavy feeds, and the health book of every outside source (state ok / stale / hidden, kept in kv across restarts)
  // a burst of 30: opening a league asks for ~25 things at once (15 days of games, table, leaders, news). At 2 a second that took 11 s (22 Dec);
  // ESPN answers 8 at once in 0.3 s, and the average stays at 2 a second
  const sportsLimiter = new SportsRateLimiter(2, 8, undefined, undefined, 30);
  const sportsDisk = new DiskCache(join(cfg.cacheDir, 'sports'));
  const savedHealth = (() => { try { const raw = catalog.state.kvAll('srchealth').find((x) => x.key === 'book')?.value; return raw ? JSON.parse(raw) : undefined; } catch { return undefined; } })();
  // sports data goes through the VPN like every outside call, except the hosts that refuse VPN exits (ESPN: server/src/live/egress.ts)
  const sportsFetch = splitFetch(egress, fetchImpl, directHosts(process.env.EGRESS_DIRECT_HOSTS));
  const sportsHealth = new HealthBook(Date.now, (e) => app.log.warn(e, 'sports source state changed'), (snap) => { try { catalog.state.kvPut('srchealth', 'book', JSON.stringify(snap)); } catch { /* a health note is not worth a failure */ } }, savedHealth);
  const weather = new Weather(new SwrCache(), sportsFetch, sportsHealth, sportsLimiter);
  const espn = new EspnSports(new SwrCache(), sportsFetch, Date.now, { disk: sportsDisk, health: sportsHealth, limiter: sportsLimiter });
  const sportsOk = (req: FastifyRequest) => !session(req).profile.isKids;
  // athlete portraits: the browser never calls a photo CDN. Sports responses carry signed /api/img/portrait URLs (adult profiles only: a kids profile
  // gets no sports data and so no portrait URL); the route validates, resizes, caches and answers a miss with a 404 the page turns into its silhouette.
  // SPORTS_PORTRAITS=off keeps the old behaviour (the feed's own URLs) and makes the route answer 404.
  const portraitsOn = () => process.env.SPORTS_PORTRAITS !== 'off';
  // soccer players ESPN has no photo for: the Wikimedia Commons photo Wikidata lists, strict match + credit (server/src/sports/wikiPhoto.ts)
  const wikiPhotos = new WikiPhotos(sportsFetch);
  const wikiFor = async (sport: string, id: string) => { const p = await espn.player(sport, id); return wikiPhotos.find(p.name, p.team?.name); };
  const portraits = new Portraits({ dir: join(cfg.cacheDir, 'portraits'), fetchImpl: sportsFetch, log: (l) => app.log.warn(l), wiki: async (sport, id) => soccerLike(sport) ? (await wikiFor(sport, id))?.thumb : undefined });
  registerPortraitRoute(app, portraits, signer, portraitsOn);
  // league / team logos: same idea, a closed list of ESPN logo folders (shared/sports-art.ts), WebP with alpha, immutable + ETag
  registerLogoRoute(app, new Logos({ dir: join(cfg.cacheDir, 'logos'), fetchImpl: sportsFetch, log: (l) => app.log.warn(l) }), portraitsOn);
  // Sports v2: one free-licensed photo per sport behind the league rows (closed list in shared/sports-legends.ts; fetched once, resized, cached)
  registerLegendRoute(app, new Legends({ dir: join(cfg.cacheDir, 'legends'), fetchImpl: sportsFetch, log: (l) => app.log.warn(l) }));
  const px = <T,>(league: string, data: T): T => (portraitsOn() ? proxyHeadshots(data, league, signer) : data);
  // Sports v2 › Recording: record the picked teams' games and the picked leagues' playoff games off the guide, and let those recordings go
  // after the days kept (server/src/sports/autorec.ts). Nobody needs the app open: it acts with the API key as the first administrator.
  {
    const cat = catalog;
    const autoRec = new AutoRecorder({
      store: autoRecStore(cat.state),
      session: async () => {
        const a = await cat.auditSession('admin');
        return a ? { token: a.token, userId: a.userId, isKids: false } : undefined;
      },
      live: {
        guide: (s, hours) => cat.liveTv.guide(s, hours),
        record: (s, programId) => cat.liveTv.record(s, programId),
        recordings: (s) => cat.liveTv.recordings(s),
        deleteRecording: (s, id) => cat.liveTv.deleteRecording(s, id),
      },
      scoreboard: (league, date) => espn.scoreboard(league, date),
      playingNow: () => cat.jf.playingItemIds(),
      audit: (action, target, ok, detail) => cat.state.audit.add({ actor: 'sports-autorec', actorName: 'Recording rules', action, target, ok, detail }),
      log: (m) => app.log.info(m),
    });
    app.get(API.sportsAutoRec, async (req) => {
      if (!sportsOk(req)) throw new HttpError(403, 'Not available on this profile');
      return autoRec.status();
    });
    app.put<{ Body: unknown }>(API.sportsAutoRec, async (req) => {
      const s = session(req);
      if (s.profile.isKids) throw new HttpError(403, 'Kids profiles can’t manage recordings');
      const r = autoRec.setRules(req.body);
      cat.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'sports.autorec.rules', target: `${r.teams.length} teams · playoffs ${r.playoffs.join(',') || 'none'} · ${r.keepDays || 'no'} day limit`, ip: ip(req), ok: true });
      // a fresh pass with the new rules (capped: the page shows the outcome, or what was scheduled so far)
      await Promise.race([autoRec.run(true), new Promise((res) => setTimeout(res, 8000).unref())]);
      return autoRec.status();
    });
    if (process.env.NODE_ENV !== 'test') {
      autoRec.start();
      app.addHook('onClose', async () => autoRec.stop());
    }
  }
  // which live game the playing channel is airing (play-location overlay): strict, unique matches only (shared/venue-link.ts)
  catalog.liveGameLink = (info) => linkLiveGame({ id: info.channelId, name: info.name, programs: [info.now].filter((p): p is NonNullable<typeof p> => !!p), now: info.now }, (l) => espn.scoreboard(l));
  app.get<{ Querystring: { league?: string; date?: string } }>(API.sportsScoreboard, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l)) throw new HttpError(400, 'Unknown league');
    return sportsOk(req) ? espn.scoreboard(l, req.query.date).then((d) => px(l, d)).catch(() => { throw new HttpError(502, 'Scores are unavailable right now'); }) : { league: l, date: req.query.date ?? '', games: [] };
  });
  app.get<{ Querystring: { league?: string } }>(API.sportsStandings, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l)) throw new HttpError(400, 'Unknown league');
    if (!sportsOk(req)) return { league: l, columns: [], groups: [] };
    const st = await espn.standings(l).catch(() => { throw new HttpError(502, 'Standings are unavailable right now'); });
    try {
      // movement since the previous day: one table per league is kept per day (kv 'stmove'), the one before it is what today's is compared with
      const raw = catalog.state.kvAll('stmove').find((x) => x.key === l)?.value;
      const before: RankSnap | undefined = raw ? (JSON.parse(raw) as RankSnap) : undefined;
      const snap = rollSnap(before, st, new Date().toISOString().slice(0, 10));
      if (snap !== before) catalog.state.kvPut('stmove', l, JSON.stringify(snap));
      return withMovement(st, snap.prev);
    } catch { /* movement is a nicety */ }
    return st;
  });
  app.get<{ Querystring: { league?: string; id?: string; odds?: string; prob?: string } }>(API.sportsGame, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l) || !/^[A-Za-z0-9-]{3,24}$/.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown game');
    if (!sportsOk(req)) throw new HttpError(403, 'Not available on this profile');
    const id = String(req.query.id);
    const want = { odds: req.query.odds === '1', prob: req.query.prob === '1' };
    const d = await espn.game(l, id).then((g) => gateMarket(px(l, g), want)).catch(() => { throw new HttpError(502, 'This game is unavailable right now'); });
    // model estimates: adult profile + the win-probability switch only (the pregame line is an input only when Odds is on too). Never fatal.
    if (want.prob) { const m = await espn.models(l, id, { useLine: want.odds }).catch(() => undefined); if (m) d.models = m; }
    // weather: open-air venues only, never fatal, source off / hidden -> nothing
    try {
      const raw = await espn.venueOf(l, id);
      const rec = raw ? resolveVenue(l, raw) : undefined;
      if (raw && d.game.state !== 'post' && wantsWeather(rec, raw.indoor)) { // current conditions mean nothing for a finished game
        const wx = await weather.at(rec.lat, rec.lon);
        d.venue = { ...(d.venue ?? { name: raw.name }), roof: rec.roof, ...(wx ? { weather: wx, weatherAttribution: wx.attribution ?? ATTRIBUTION } : {}) };
      } else if (rec && d.venue) d.venue = { ...d.venue, roof: rec.roof };
    } catch { /* weather is a nicety */ }
    return d;
  });
  app.get<{ Querystring: { league?: string; id?: string } }>(API.sportsTeam, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l) || !/^[a-z0-9-]{1,12}$/i.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown team');
    if (!sportsOk(req)) throw new HttpError(403, 'Not available on this profile');
    return espn.team(l, String(req.query.id)).then((d) => px(l, d)).catch(() => { throw new HttpError(502, 'This team is unavailable right now'); });
  });
  app.get<{ Querystring: { league?: string; id?: string } }>(API.sportsPlayer, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l) || !/^\d{1,12}$/.test(String(req.query.id ?? ''))) throw new HttpError(400, 'Unknown player');
    if (!sportsOk(req)) throw new HttpError(403, 'Not available on this profile');
    const id = String(req.query.id);
    const d = await espn.player(l, id).then((x) => px(l, x)).catch(() => { throw new HttpError(502, 'This player is unavailable right now'); });
    // soccer: ESPN has no photo for most players; use the Wikimedia one when it is certainly this player, with its credit. Never fatal.
    if (portraitsOn() && soccerLike(l)) {
      try {
        if (!(await portraits.has(l, id))) {
          const w = await wikiPhotos.find(d.name, d.team?.name);
          if (w) { d.headshot = wikiPortraitUrl(l, id, signer); d.photoCredit = w.credit; }
        }
      } catch { /* a photo is a nicety */ }
    }
    return d;
  });
  // your own ads: the ads folder (default <cache>/ads): files dropped in by hand and the videos imported from Settings > Ads (server/src/ads/library.ts)
  const adLib = new AdLibrary(process.env.ADS_DIR || join(cfg.cacheDir, 'ads'), { ffmpeg: process.env.FFMPEG || 'ffmpeg', ffprobe: process.env.FFPROBE === 'off' ? null : process.env.FFPROBE || 'ffprobe', log: app.log });
  registerAdRoutes(app, adLib, { admin: (req) => { if (!session(req).profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden'); } });
  // free open-data modules (MLB / Savant, NHL / MoneyPuck, F1, Cricsheet, StatsBomb) and the nflverse table synced nightly into SQLite
  const openCtx = new OpenCtx({ f: sportsFetch, disk: sportsDisk, health: sportsHealth, limiter: sportsLimiter });
  const nflStore = new NflverseStore(join(cfg.cacheDir, 'open', 'nflverse.sqlite'));
  app.addHook('onClose', async () => { try { nflStore.close(); } catch { /* already closed */ } });
  if (process.env.NODE_ENV !== 'test') startNightlySync({ ctx: openCtx, nfl: nflStore, health: sportsHealth, log: app.log });
  registerSportsDataRoutes(app, { espn, sportsOk, px, health: sportsHealth, limiter: sportsLimiter, fetchImpl: sportsFetch, open: new OpenData(openCtx, nflStore) });
  const f1 = new F1Source(new SwrCache(), sportsFetch);
  if (process.env.NODE_ENV !== 'test') {
    // the season fold is ~3 s cold (40 rounds of results): warm it at boot and keep it fresh, so the F1 page never pays it
    const warmF1 = () => void f1.season().catch(() => {});
    setTimeout(warmF1, 5_000).unref();
    const t = setInterval(warmF1, 9 * 60_000);
    t.unref();
    app.addHook('onClose', async () => clearInterval(t));
  }
  app.get(API.sportsF1, async (req) => {
    if (!sportsOk(req)) throw new HttpError(403, 'Not available on this profile');
    return f1.season().catch(() => { throw new HttpError(502, 'Formula 1 data is unavailable right now'); });
  });
  app.get<{ Querystring: { league?: string } }>(API.sportsLeaders, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l)) throw new HttpError(400, 'Unknown league');
    return sportsOk(req) ? espn.leaders(l).then((d) => px(l, d)).catch(() => ({ league: l, boards: [] })) : { league: l, boards: [] };
  });
  app.get<{ Querystring: { league?: string } }>(API.sportsNews, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l)) throw new HttpError(400, 'Unknown league');
    return sportsOk(req) ? espn.news(l).catch(() => { throw new HttpError(502, 'Headlines are unavailable right now'); }) : [];
  });
  app.get<{ Querystring: { league?: string; settled?: string } }>(API.sportsClips, async (req) => {
    const l = String(req.query.league ?? '');
    if (!leagueById(l)) throw new HttpError(400, 'Unknown league');
    return sportsOk(req) ? espn.clips(l, req.query.settled === '1').catch(() => []) : [];
  });
  // The guide is the heaviest payload (hundreds of channels x a day of programmes). Serialised once per assembled guide
  // (the livetv service hands back the same array while its caches are warm) and re-sent as the SAME string, so the
  // sign / BlurHash / ETag / brotli hooks below find it in their memo and a revalidation is a 304 that costs ~nothing.
  const liveBody = new Map<string, { ref: unknown; at: number; body: string }>();
  // The first guide after a quiet spell cost ~7 s (Jellyfin builds it from channels + programmes). While someone has used Live
  // in the last 3 hours the guide is rebuilt in the background just before its cache lapses, so opening Live is instant.
  let lastLive: { s: Session; hours: number; at: number } | null = null;
  let liveWarmQueued = false;
  /** build the guide in the background (sign-in, or the first request after a restart): opening Live is then instant instead of ~7 s */
  const warmLive = (s: Session): void => {
    if (cfg.mode !== 'live' || s.profile.isKids) return;
    lastLive = { s, hours: 36, at: Date.now() };
    void catalog.live(s, 36).catch(() => undefined);
  };
  const liveKeep = setInterval(() => {
    if (lastLive && Date.now() - lastLive.at < 3 * 3600_000) { const s = lastLive.s; void catalog.live(s, lastLive.hours).then(() => prewarmLiveBody(s)).catch(() => undefined); }
  }, 25_000);
  liveKeep.unref();
  // Jellyfin only notices library changes on its own schedule; a rescan every 30 min (first one 45 s after start) keeps the
  // library — and what the app shows as Ready — in step with the files on the NAS.
  if (process.env.NODE_ENV !== 'test' && cfg.mode === 'live') {
    const rescan = () => {
      for (const kind of ['movie', 'tv'] as const) void catalog.jf.refreshLibraries(kind).catch(() => undefined);
      setTimeout(() => void catalog.tmdbIndex(true).catch(() => undefined), 20_000).unref();
    };
    setTimeout(rescan, 45_000).unref();
    setInterval(rescan, 30 * 60_000).unref();
  }
  /** the serialised guide for one profile / length (see liveBody above); null when it was already built from this same guide */
  const liveBodyFor = (s: Session, hours: number, sportsOnly: boolean, g: LiveChannel[], fresh: boolean, tvApp = false): string => {
    const key = `${s.userId}:${hours}${sportsOnly ? ':sports' : ''}${tvApp ? ':tv' : ''}`;
    const hit = liveBody.get(key);
    if (hit && hit.ref === g && (!fresh || Date.now() - hit.at < 30_000)) return hit.body;
    const org = (app as unknown as { iptvOrg?: IptvOrg }).iptvOrg;
    const grouped = org ? g.map((c) => { const grp = org.groupOf(c.name); const lm = org.logoMetaFor(c.name); return grp || lm ? { ...c, ...(grp ? { group: grp } : {}), ...lm } : c; }) : g;
    const out = sportsOnly ? sportsOnlyGuide(grouped) : grouped;
    const body = JSON.stringify(out);
    if (liveBody.size >= 32) liveBody.delete(liveBody.keys().next().value as string);
    liveBody.set(key, { ref: g, at: Date.now(), body });
    return body;
  };
  /**
   * The keep-warm rebuilds the guide when its half-hour window moves; the first Live open after that then paid for the JSON text,
   * its ETag and its compression (13 Dec 2026, live: 24 h guide 4.4 MB, brotli ~180 ms on the NAS). Done here instead, once per new
   * guide, for the two lengths the Live page asks (6 h, then 24 h) in both encodings, so that open is answered from the caches.
   */
  const liveWarmed = new Map<string, unknown>();
  const prewarmLiveBody = async (s: Session): Promise<void> => {
    for (const h of [6, 24]) {
      const g = await catalog.live(s, h);
      const key = `${s.userId}:${h}`;
      // (a guide a request already serialised still gets compressed here once: the request path compresses only what it is asked for)
      if (liveWarmed.get(key) === g) continue;
      precompress.get(app)?.(liveBodyFor(s, h, false, g, false));
      liveWarmed.set(key, g);
      await new Promise((r) => setImmediate(r));
    }
  };
  app.get<{ Querystring: { hours?: string; sports?: string } }>(API.live, async (req, reply) => {
    const s = session(req);
    const hours = Math.min(48, Math.max(0, Number(req.query.hours ?? 24)));
    // the TV app (Media3) plays HEVC-only channels; every browser would show no picture, so they are left out there (shared/channel-health.ts)
    const tvApp = /\bevsiuCinemaTV\//.test(String(req.headers['user-agent'] ?? ''));
    const g = await catalog.live(s, hours, tvApp);
    lastLive = { s, hours: hours > 0 ? Math.max(hours, 36) : 36, at: Date.now() };   // 36 h is the shared upstream window every guide length is cut from
    return reply.type('application/json; charset=utf-8').send(liveBodyFor(s, hours, req.query.sports === '1', g, true, tvApp));
  });
  /** the starred channels' state: an open Live page keeps its tiles true with this instead of the whole guide */
  app.get(API.liveStatus, async (req) => catalog.liveStatus(session(req), /\bevsiuCinemaTV\//.test(String(req.headers['user-agent'] ?? ''))));
  /** one programme's synopsis, on demand (the guide omits them) */
  app.get<{ Params: { id: string } }>('/api/live/program/:id', async (req) => ({ overview: await catalog.liveOverview(session(req), req.params.id) }));
  app.get(API.myList, async (req) => catalog.myList(session(req)));
  app.post<{ Body: MyListRequest }>(API.myList, async (req) => ({ ok: true, via: await catalog.setMyList(session(req), req.body.titleId, !!req.body.on) }));
  app.post<{ Body: { titleId: string; rating: Rating | null } }>(API.rate, async (req) => {
    const s = session(req);
    const rating = req.body?.rating === 'up' || req.body?.rating === 'down' || req.body?.rating === 'love' ? req.body.rating : null;
    await (r8 ? r8.rate(s, req.body.titleId, rating) : catalog.rate(s, req.body.titleId, rating));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/continue/:id', async (req, reply) => {
    await catalog.clearContinue(session(req), req.params.id);
    return reply.code(204).send();
  });
  // "Clear Recently played": this profile's row starts empty (a cut-off time); watched marks, resume points and Up Next are not touched
  app.post(API.recentClear, async (req) => {
    const s = session(req);
    const prevClearedAt = catalog.state.ledger.recentClearedAt(s.userId);
    // one list for removal: what was in Recently played also leaves Up Next and Ready to play
    const shown = (await catalog.home(s).catch(() => undefined))?.rows.find((r) => r.id === 'recent')?.items.map((i) => i.title.id) ?? [];
    if (shown.length) await catalog.dismissFrom(s, 'recent', shown);
    catalog.progress.clearRecent(s.userId);
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'recent.clear', target: s.userId, ip: req.ip, ok: true });
    catalog.touchHome(s.userId, true);
    return { ok: true, prevClearedAt };
  });
  // zk-manage: list clean-up, per profile. None of these deletes media, watched marks or resume points; each is a marker that new watching overrides.
  const titleIdsOf = (b: unknown): string[] => {
    const a = (b as { titleIds?: unknown } | undefined)?.titleIds;
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 200).slice(0, 200) : [];
  };
  app.post<{ Body: { titleId?: string } }>(API.recentRemove, async (req) => {
    const s = session(req);
    const id = String(req.body?.titleId ?? '');
    if (!id) throw new HttpError(400, 'Pick a title');
    await catalog.dismissFrom(s, 'recent', [id]);
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'recent.remove', target: id, ip: req.ip, ok: true });
    return { ok: true };
  });
  app.post(API.recentRestore, async (req) => {
    const s = session(req);
    const b = (req.body ?? {}) as { clearedAt?: unknown };
    if (typeof b.clearedAt === 'number' && b.clearedAt >= 0 && b.clearedAt <= Date.now()) catalog.state.ledger.clearRecent(s.userId, b.clearedAt);
    await catalog.restoreTo(s, 'recent', titleIdsOf(req.body));
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'recent.restore', target: s.userId, ip: req.ip, ok: true });
    return { ok: true };
  });
  app.post(API.continueClear, async (req) => {
    const s = session(req);
    const home = await catalog.home(s);
    const ids = (home.rows.find((r) => r.id === 'upnext' || r.id === 'continue')?.items ?? []).map((i) => i.title.id);
    for (const id of ids) await catalog.clearContinue(s, id);
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'continue.clear', target: s.userId, ip: req.ip, ok: true, detail: { count: ids.length } });
    return { ok: true, titleIds: ids };
  });
  app.post(API.continueRestore, async (req) => {
    const s = session(req);
    await catalog.restoreTo(s, 'upnext', titleIdsOf(req.body));
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'continue.restore', target: s.userId, ip: req.ip, ok: true });
    return { ok: true };
  });
  app.post<{ Body: RequestBody }>(API.request, async (req) => {
    const lang = typeof req.body.audioLang === 'string' && /^[a-z]{2,3}$/i.test(req.body.audioLang) ? req.body.audioLang.toLowerCase() : undefined;
    // an older page asking for a film because it was open 5 s: Edison (11 Dec 2026) wants nothing fetched until Play, so nothing starts
    if (req.body.dwell === true) return { action: 'skipped', why: 'off' };
    r8?.trackStart(req.body.titleId, req.body.episodeId);
    return catalog.request(session(req), req.body.titleId, req.body.seasons, req.body.episodeId, lang);
  });
  app.get<{ Params: { id: string }; Querystring: { episode?: string; heal?: string; wait?: string; sig?: string } }>('/api/status/:id', async (req) => {
    const s = session(req);
    const read = (): Promise<StatusResponse> => {
      // round 9: one episode's state (Get → Searching → Adding to library → Ready)
      const heal = req.query.heal === '1';
      // a show asked for without an episode became one episode (no whole-show fetch): the Preparing screen's poll follows that episode
      const episode = req.query.episode ?? (heal ? catalog.showStartFor(s.userId, req.params.id) : undefined);
      if (episode) return r8 ? r8.episodeStatus(s, req.params.id, episode) : catalog.episodeStatus(s, req.params.id, episode);
      return r8 ? r8.status(s, req.params.id, heal) : catalog.status(s, req.params.id, heal);
    };
    // Long-poll (phase 2 item 4): ?wait=<seconds, ≤ 3>&sig=<what the client last saw>. When nothing changed since `sig`, the reply is held until
    // an arr event / AltMount completion / import wakes this item (or `wait` passes), so the client sees the change in milliseconds instead
    // of at its next fixed poll. A client that sends neither gets the plain answer as before (STATUS_WAIT=off does the same for all).
    const wait = Math.min(3, Math.max(0, Number(req.query.wait) || 0));
    if (!wait || !catalog.arrEventsCfg.statusWait) return read();
    const readAt = Date.now();
    const first = await read();
    const sigOf = (r: StatusResponse) => statusSig(r.event);
    if (first.event.step === 'ready' || first.event.step === 'failed' || sigOf(first) !== (req.query.sig ?? '')) return first;
    const pid = parseTitleId(req.params.id);
    if (!pid || pid.src !== 'tmdb') return first;
    await catalog.waiters.wait(`${pid.kind}:${pid.tmdbId}`, wait * 1000, readAt);
    return read();
  });
  app.post<{ Body: PrepareCancelBody }>(API.prepareCancel, async (req) => {
    const s = session(req);
    const b = req.body ?? ({} as PrepareCancelBody);
    if (typeof b.titleId !== 'string') throw new HttpError(400, 'Bad title id');
    const r = await catalog.cancelPrepare(s, b.titleId, typeof b.episodeId === 'string' ? b.episodeId : undefined, { season: Number.isInteger(b.season) && (b.season as number) >= 0 ? b.season : undefined });
    r8?.trackForget(s.userId, b.titleId, typeof b.episodeId === 'string' ? b.episodeId : undefined);
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'prepare.cancel', target: `${b.titleId} ${b.episodeId ?? ''}`.trim(), ip: req.ip, ok: true, detail: { ...(typeof b.season === 'number' ? { season: b.season } : {}), queueRemoved: r.queueRemoved, clientRemoved: r.clientRemoved ?? 0, filesDeleted: r.filesDeleted ?? (r.fileDeleted ? 1 : 0), kept: !!r.kept } });
    return r;
  });
  // resolve-ahead: search + verify, never a download (the per-profile rate limit lives in resolve-ahead.ts)
  app.post<{ Body: ResolveBody }>(API.resolve, async (req) => {
    const b = req.body ?? ({} as ResolveBody);
    if (typeof b.titleId !== 'string') throw new HttpError(400, 'Bad title id');
    return catalog.resolveAhead(session(req), b.titleId, b.reason, typeof b.episodeId === 'string' ? b.episodeId : undefined);
  });
  app.post<{ Body: PrewarmBody }>(API.prewarm, async (req) => ({ result: await catalog.prewarm(session(req), req.body.titleId, req.body.reason, req.body.season, req.body.episodeId) }));
  app.post<{ Body: { titleId: string; watched: boolean; episodeId?: string } }>(API.watched, async (req) => (await catalog.markWatched(session(req), req.body.titleId, !!req.body.watched, req.body.episodeId), { ok: true }));
  app.get<{ Params: { id: string } }>('/api/collection/:id', async (req) => catalog.collection(session(req), req.params.id));
  app.get(API.index, async (req) => catalog.typeaheadIndex(session(req)));
  app.get(API.remoteDevices, async (req) => catalog.remoteDevices(session(req)));
  app.post<{ Params: { id: string }; Body: { command: RemoteCommand; seekSec?: number } }>('/api/remote/:id/command', async (req) => (await catalog.remoteCommand(session(req), req.params.id, req.body.command, req.body.seekSec), { ok: true }));
  app.post<{ Params: { id: string }; Body: { titleId: string; episodeId?: string; startSec?: number } }>('/api/remote/:id/handoff', async (req) => (await catalog.handoff(session(req), req.params.id, req.body.titleId, req.body), { ok: true }));
  app.get(API.together, async (req) => catalog.syncList(session(req)));
  app.post<{ Body: { name: string } }>(API.together, async (req) => catalog.syncCreate(session(req), req.body.name || 'Watch together'));
  app.post<{ Params: { id: string } }>('/api/together/:id/join', async (req) => {
    const s = session(req);
    await catalog.syncJoin(s, req.params.id, !!partyGroups.get(s.id)?.has(req.params.id));
    return { ok: true };
  });
  // watch-party link: a member of a group hands out a signed link to it (6 h); whoever opens it may join that group
  app.post<{ Body: { groupId?: string; path?: string } }>(API.togetherLink, async (req) => {
    const s = session(req);
    const path = safePlayPath(req.body?.path);
    const groupId = typeof req.body?.groupId === 'string' ? req.body.groupId : '';
    if (!path || !groupId) throw new HttpError(400, 'Expected { groupId, path }');
    if (!(await catalog.syncMember(s, groupId))) throw new HttpError(404, 'Join the watch party first');
    const base = cfg.guestUrl || `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
    return { url: `${base}/party/${parties.issue(groupId, path)}` };
  });
  registerPairing(app, new TvPairing(), (req) => ({ owner: session(req).id, guest: guestReq(req) }));
  // party chat GIFs: KLIPY sees one steady id for this server (not a person), derived from its secret
  if (cfg.klipyKey) registerGifs(app, new PartyGifs({ key: cfg.klipyKey, fetch: fetchImpl, customerId: createHash('sha256').update(loadSecret(cfg.cacheDir)).update('klipy').digest('hex').slice(0, 24) }), (req) => session(req));
  app.post<{ Body: { ticket?: string } }>(API.togetherParty, async (req) => {
    const s = session(req);
    const t = parties.open(req.body?.ticket);
    if (!t) throw new HttpError(410, 'This watch-party link has expired. Ask for a new one.', undefined, 'party_ended');
    // the party may have ended since the link was made (everyone left: Jellyfin drops the group)
    if (!(await catalog.syncGroupExists(s, t.g))) throw new HttpError(410, 'That watch party has ended. Ask for a new link.', undefined, 'party_ended', { play: t.p });
    let set = partyGroups.get(s.id);
    if (!set) partyGroups.set(s.id, (set = new Set()));
    set.add(t.g);
    if (partyGroups.size > 2000) partyGroups.delete(partyGroups.keys().next().value!);
    return { groupId: t.g, path: t.p };
  });
  app.post<{ Body: { cmd: 'pause' | 'unpause' | 'seek' | 'leave' | 'queue' | 'ready' | 'buffering'; positionSec?: number; itemId?: string; isPlaying?: boolean; playlistItemId?: string } }>(API.togetherCommand, async (req) => {
    const cmd = req.body?.cmd;
    if (!['pause', 'unpause', 'seek', 'leave', 'queue', 'ready', 'buffering'].includes(cmd)) throw new HttpError(400, 'Unknown watch-together command');
    await catalog.syncCommand(session(req), cmd, req.body);
    return { ok: true };
  });
  // EventSource can't send headers: it gets a single-use 60 s token instead of the session id
  app.post(API.togetherToken, async (req) => ({ token: sseTokens.issue(session(req).id) }));
  // SyncPlay group updates/commands arrive on the user's Jellyfin WebSocket; relay them to the browser as SSE
  app.get<{ Querystring: { t?: string } }>(API.togetherEvents, async (req, reply) => {
    const sid = req.query.t ? sseTokens.take(req.query.t) : undefined;
    const s = sid ? catalog.sessions.get(sid) : undefined;
    if (!s) throw new HttpError(401, 'Not signed in');
    // we write the response ourselves: hijack so Fastify (and the compress hook) never try to send headers a second time
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(`${cfg.jellyfinUrl.replace(/^http/, 'ws')}/socket?deviceId=${encodeURIComponent(s.deviceId ?? cfg.deviceId)}`, { headers: { Authorization: catalog.jf.authHeader(s.token) } } as unknown as string[]);
      ws.onmessage = (m) => {
        try {
          const msg = JSON.parse(String(m.data)) as { MessageType?: string; Data?: unknown };
          if (msg.MessageType === 'SyncPlayGroupUpdate' || msg.MessageType === 'SyncPlayCommand') reply.raw.write(`event: ${msg.MessageType}\ndata: ${JSON.stringify(msg.Data)}\n\n`);
          if (msg.MessageType === 'ForceKeepAlive' || msg.MessageType === 'KeepAlive') ws?.send(JSON.stringify({ MessageType: 'KeepAlive' }));
        } catch {
          /* ignore non-JSON */
        }
      };
    } catch {
      reply.raw.write('event: error\ndata: "socket unavailable"\n\n');
    }
    const ping = setInterval(() => { try { reply.raw.write(': ping\n\n'); } catch { /* socket gone */ } }, 25_000);
    req.raw.on('close', () => {
      clearInterval(ping);
      ws?.close();
    });
    return reply;
  });
  // Small on-demand client-link probe (≤ 1 s / 4 MB). The client samples passively from real traffic first and only
  // probes when it has no estimate and a big file is about to play.
  app.get<{ Querystring: { ms?: string } }>(API.probe, async (req, reply) => {
    session(req);
    const ms = Math.min(1000, Math.max(200, Number(req.query.ms ?? 1000)));
    const maxBytes = 4 * 1024 * 1024;
    const chunk = randomBytes(256 * 1024);
    const until = Date.now() + ms;
    let sent = 0;
    const body = new Readable({
      read() {
        if (Date.now() >= until || sent >= maxBytes) this.push(null);
        else {
          sent += chunk.length;
          this.push(chunk);
        }
      },
    });
    return reply.header('content-type', 'application/octet-stream').header('cache-control', 'no-store').header('content-encoding', 'identity').send(body);
  });
  app.get(API.throughput, async (req) => ({ mbps: session(req).throughput?.mbps ?? null, samples: session(req).throughput?.count ?? 0 }));
  app.post<{ Params: { id: string }; Body: PlayOptions }>('/api/play/:id', async (req) => {
    const s = session(req);
    if (tunnel(req) && cfg.tunnelStreaming === 'block')
      throw new HttpError(403, 'Video doesn’t stream through the Cloudflare tunnel (it would ride your home upload and breaks Cloudflare’s terms). Use home Wi-Fi/Ethernet or Tailscale.');
    // the web client sends caps (with cls), not clientClass: derive the class so audio / multi-audio decisions and the [play-audio] log know it
    const body = req.body ?? {};
    const clientClass = resolveClientClass(body as { caps?: { cls?: ClientClass }; clientClass?: ClientClass }, req.headers['user-agent']);
    const nativeTv = /\bevsiuCinemaTV\//.test(String(req.headers['user-agent'] ?? ''));
    return catalog.play(s, req.params.id, { ...(clientClass && !body.clientClass ? { ...body, clientClass } : body), nativeTv });
  });
  app.get<{ Params: { id: string }; Querystring: { rClient?: string } }>('/api/warm/:id', async (req) => catalog.warmStatus(session(req), req.params.id, req.query.rClient ? Number(req.query.rClient) : undefined));
  const feel = new FeelStore(join(cfg.cacheDir, 'feel'));
  const feelFrom = (req: FastifyRequest) => {
    const n = networkOf(ip(req), cfg.lanCidrs);
    return { ua: String(req.headers['user-agent'] ?? ''), net: tunnel(req) ? 'tunnel' : n === 'lan' ? 'home' : n === 'tailscale' ? n : 'away' };
  };
  // a player that gave up tells the server why (device, address it used, the recovery steps): phones can't show a console
  // breadcrumbs from the player: no sign-in needed (the player's own fetch carries no token, so this answered 401 and
  // nothing was ever logged), tiny and truncated, written to the log only
  app.post<{ Body: Record<string, unknown> }>(API.clientLog, { bodyLimit: 8 * 1024 }, async (req) => {
    const b = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body as string) as Record<string, unknown>; } catch { return {}; } })() : (req.body ?? {});
    // the client's recent-event ring (route/focus/playback state): logged as its own compact field so a long `rec` can't truncate it
    const { crumbs, ...rest } = b;
    const trail = Array.isArray(crumbs)
      ? crumbs.slice(-20).map((c) => { const e = (c ?? {}) as { t?: unknown; k?: unknown; d?: unknown }; return `${String(e.t ?? '').slice(0, 8)} ${String(e.k ?? '').slice(0, 24)}${e.d ? ' ' + String(e.d).slice(0, 64) : ''}`; }).join(' | ').slice(0, 1600)
      : undefined;
    // the TV player times its own starts and skips and says so when it closes: kept with the other devices' timings (feel.ts)
    if (rest.what === 'play-report' && Array.isArray(rest.skips)) void feel.keep(fromPlayReport(rest), { form: 'tv' }, feelFrom(req));
    req.log.warn({ clientLog: JSON.stringify(rest).slice(0, 3000), ...(trail ? { trail } : {}), ua: String(req.headers['user-agent'] ?? '').slice(0, 200), via: tunnel(req) ? 'tunnel' : 'lan', host: req.headers.host }, 'player breadcrumb');
    return { ok: true };
  });
  // How fast each device really was, timed by the device itself (feel.ts): it only sends, an admin reads
  app.post(API.feel, { bodyLimit: FEEL_MAX_BODY }, async (req) => {
    session(req);
    return { kept: await feel.add(req.body, feelFrom(req)) };
  });
  app.get<{ Querystring: { days?: string; device?: string; net?: string; kind?: string; raw?: string } }>(API.feel, async (req) => {
    if (!session(req).profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden');
    const q = { days: Number(req.query.days) || undefined, device: req.query.device, net: req.query.net, kind: req.query.kind };
    return req.query.raw ? { rows: (await feel.read(q)).slice(-2000) } : feel.summary(q);
  });
  // Device diagnostics (diag.ts): the TV apps' own logs, crash / freeze reports and what each play really used; admins read them back
  const diag = new DiagStore(join(cfg.cacheDir, 'diag'));
  app.post<{ Body: Record<string, unknown> }>('/api/diag', { bodyLimit: DIAG_MAX_BODY + 4096 }, async (req) => {
    const s = session(req);
    const r = parseDiag(req.body, s.profile.id, Date.now());
    if (!r) throw new HttpError(400, 'bad report');
    const kept = await diag.add(r);
    req.log.info({ diag: r.kind, device: r.device, app: r.app, version: r.version, bytes: JSON.stringify(r.body ?? null).length, kept }, 'device diagnostics');
    return { ok: true };
  });
  app.get<{ Querystring: { device?: string; kind?: string; app?: string; since?: string; limit?: string } }>('/api/diag', async (req) => {
    if (!session(req).profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden');
    const q = req.query;
    return {
      devices: diag.devices(),
      reports: diag.list({ device: q.device, kind: q.kind, app: q.app, since: q.since ? Number(q.since) : undefined, limit: q.limit ? Number(q.limit) : undefined }),
    };
  });
  // Test mode (shared/testmode.ts): a device the viewer switched on (max 1 h) takes "open this screen" / "play this title"
  // from an admin, nothing else. The device polls; commands for a device not in test mode are refused.
  const testModes = new TestModes();
  const deviceId = (v: unknown) => { const d = String(v ?? ''); if (!/^[A-Za-z0-9_-]{8,64}$/.test(d)) throw new HttpError(400, 'bad device'); return d; };
  app.post<{ Body: { device?: string; name?: string; minutes?: number } }>('/api/testmode/arm', { bodyLimit: 1024 }, async (req) => {
    const s = session(req);
    const d = testModes.arm(deviceId(req.body?.device), String(req.body?.name ?? 'device'), s.profile.id, Number(req.body?.minutes ?? 0) || 0);
    req.log.info({ device: req.body?.device, name: req.body?.name, until: d?.until ?? null }, d ? 'test mode on' : 'test mode off');
    return { until: d?.until ?? null };
  });
  app.get<{ Querystring: { device?: string } }>('/api/testmode/next', async (req) => {
    session(req);
    return testModes.next(deviceId(req.query.device)) ?? { until: null };
  });
  app.get('/api/testmode/devices', async (req) => {
    if (!session(req).profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden');
    return { devices: testModes.list() };
  });
  app.post<{ Body: { device?: string; cmd?: unknown } }>('/api/testmode/send', { bodyLimit: 4096 }, async (req) => {
    const s = session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden');
    const cmd = parseTestCommand(req.body?.cmd);
    if (!cmd) throw new HttpError(400, 'Only "open" (a screen of this app), "play" (a title), "key" (a remote key), "shell" (a command on the TV app) or "bench" (the page measures its own frames)');
    if (!testModes.send(deviceId(req.body?.device), cmd)) throw new HttpError(409, 'That device is not in test mode');
    req.log.info({ device: req.body?.device, cmd, by: s.profile.id }, 'test mode command');
    return { ok: true, ...(cmd.kind === 'shell' ? { id: cmd.id } : {}) };
  });
  // "..." menu > a language the file doesn't have: get its audio from another copy, lined up with ours (pipeline/companions.ts)
  let copySwap: CopySwap | undefined;
  const audioLang = (l: unknown) => {
    const v = String(l ?? '').trim().toLowerCase();
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,4})?$/.test(v)) throw new HttpError(400, 'bad language');
    return v;
  };
  app.post<{ Params: { id: string }; Body: { lang?: string } }>('/api/audio-request/:id', async (req) => {
    session(req);
    return catalog.requestAudio(req.params.id, audioLang(req.body?.lang));
  });
  app.get<{ Params: { id: string }; Querystring: { lang?: string } }>('/api/audio-request/:id', async (req) => {
    session(req);
    return catalog.companions?.status(req.params.id, audioLang(req.query.lang)) ?? { status: 'none' };
  });
  // "..." menu > Get another copy: this one has nothing in the viewer's language (pipeline/copy-swap.ts)
  app.post<{ Params: { id: string } }>('/api/other-copy/:id', async (req) => {
    const s = session(req);
    if (!copySwap) throw new HttpError(503, 'Radarr or Sonarr is not set up on this server');
    return copySwap.start(req.params.id, catalog.viewerLangs(s.userId));
  });
  app.get<{ Params: { id: string } }>('/api/other-copy/:id', async (req) => {
    session(req);
    return copySwap?.status(req.params.id) ?? { status: 'none' };
  });
  // "..." menu > subtitles in a language the file doesn't have: a real track from the subtitle sites (pipeline/subrequests.ts)
  app.post<{ Params: { id: string }; Body: { lang?: string } }>('/api/subtitle-request/:id', async (req) => {
    session(req);
    return catalog.requestSubtitle(req.params.id, audioLang(req.body?.lang).split('-')[0]!);
  });
  app.get<{ Params: { id: string }; Querystring: { lang?: string } }>('/api/subtitle-request/:id', async (req) => {
    session(req);
    return catalog.subtitleRequestState(req.params.id, audioLang(req.query.lang).split('-')[0]!);
  });
  // "..." menu > More languages: what copies / subtitle sites of this title really carry (an indexer search + Bazarr, cached a day)
  app.get<{ Querystring: { q?: string; kind?: string; year?: string; item?: string; part?: string } }>('/api/languages-found', async (req) => {
    session(req);
    const query = String(req.query.q ?? '').trim().slice(0, 200);
    if (!query) throw new HttpError(400, 'q required');
    const year = Number(req.query.year);
    return catalog.languagesFound({ query, kind: req.query.kind === 'tv' ? 'tv' : 'movie', ...(year > 1800 && year < 3000 ? { year } : {}), ...(req.query.item ? { itemId: String(req.query.item).slice(0, 64) } : {}), ...(req.query.part === 'audio' || req.query.part === 'subtitles' ? { part: req.query.part } : {}) });
  });
  app.get<{ Params: { id: string } }>('/api/playback/position/:id', async (req) => catalog.positionInfo(session(req), req.params.id));
  app.post<{ Body: ReportBody }>(API.report, async (req) => {
    const body = typeof req.body === 'string' ? (JSON.parse(req.body) as ReportBody) : req.body;
    req.log.info({ ev: body.event, pos: Math.round(body.positionSec), at: body.at, queued: body.queued, ...(body.backup ? { backup: true } : {}) }, 'playback report'); // positionSec + event: what the device really sent (Fire TV bunching)
    await catalog.report(session(req), body);
    return { ok: true };
  });

  // retention reads this: what must not be removed (an episode in progress, the episode queued after the last finished one), per profile
  app.get(API.keep, async (req) => {
    const s = session(req);
    if (!s.profile.isAdmin) throw new HttpError(403, 'Admin only', undefined, 'forbidden');
    return { keep: catalog.progress.keepSet() };
  });

  app.post<{ Body: FaultBody }>(API.fault, { bodyLimit: 4 * 1024 }, async (req) => {
    const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body as string) as FaultBody; } catch { return {} as FaultBody; } })() : req.body;
    // what the player gave up on, in the log (a play/pause restart loop was invisible here: only the request line showed)
    req.log.info({ fault: String(body?.kind ?? '').slice(0, 32), status: body?.status, detail: typeof body?.detail === 'string' ? body.detail.slice(0, 160) : undefined, pos: typeof (body as { positionSec?: unknown })?.positionSec === 'number' ? Math.round((body as { positionSec: number }).positionSec) : undefined }, 'playback fault');
    return catalog.playFault(session(req), body ?? ({} as FaultBody));
  });

  // avatars are fun default icons drawn from shared/avatar-icons.ts (no pictures to fetch); the Jellyfin user image is rendered from the same glyph
  // round 5: ledger, hints, Live TV, profiles & invites, keep-while-watching, audit, 2FA
  { const f = Number(process.env.RESUME_FINISH_PCT); if (f) configureResume({ maxPct: f > 1 ? f / 100 : f }); } // where a title counts as finished when no credits marker is known (default 90 %)
  const secret = loadSecret(cfg.cacheDir);
  const r5 = registerRound5(app, cfg, catalog, {
    session: (req) => session(req),
    ip,
    admin: new ProfileAdmin(cfg, catalog.jf, catalog.seerr, catalog.state, (id) => renderAvatarPng(id), undefined, (msg, detail) => app.log.warn(detail ?? {}, msg)),
    keep: new KeepTagSync(cfg.keepTag, fetchImpl),
    limiter,
    box: new SecretBox(secret),
    gate,
    guest: { is: guestReq, keys: guestKeys },
  });
  // Settings > Setup (admin): enter / test keys, stored sealed next to the state database; automatic updates on/off
  const setupStore = new SetupStore(dirname(cfg.stateFile), secret);
  // one check of every service for Settings › Setup and System health alike
  const services = new ServiceHealth((n) => setupStore.get(n) ?? serverValue(n), fetchImpl, undefined, () => catalog.liveVpn?.check?.());
  registerSetupRoutes(app, cfg, catalog, {
    adminSession: r5.adminSession,
    ip,
    limit: r5.limit,
    store: setupStore,
    services,
    updaterDir: join(dirname(cfg.stateFile), 'updater'),
    cacheDir: process.env.CACHE_DIR,
    fetchImpl,
    restart: canSelfRestart() ? () => process.kill(process.pid, 'SIGTERM') : undefined,
  });
  r8 = registerRound8(app, cfg, catalog, { session: (req) => session(req), fetchImpl, services });
  let onSearchBack: (() => Promise<void>) | undefined;
  const prowlarrKeeper = new ProwlarrKeeper({
    endpoint: () => {
      const url = setupStore.get('PROWLARR_URL') ?? serverValue('PROWLARR_URL');
      const key = setupStore.get('PROWLARR_API_KEY') ?? serverValue('PROWLARR_API_KEY');
      return url && key ? { url, key } : undefined;
    },
    fetchImpl,
    onBack: () => onSearchBack?.(),
    log: (msg, detail) => app.log.info(detail ?? {}, msg),
  });
  if (process.env.NODE_ENV !== 'test' && keeperConfigFromEnv().enabled) app.addHook('onReady', async () => prowlarrKeeper.start());
  app.addHook('onClose', async () => prowlarrKeeper.stop());
  app.get(API.searchState, async (req): Promise<SearchState> => {
    session(req);
    const down = prowlarrKeeper.down();
    return down ? { downSince: down.since } : {};
  });
  // Alexa voice control (docs/alexa.md): the /alexa/* endpoints exist only with ALEXA_ENABLED=1 and the skill secrets; /api/voice/* and /api/alexa/status are always there
  registerAlexa(app, cfg, catalog, { session: (req) => session(req), ip, fetchImpl, verify: alexaVerify });
  // downloads & offline licences: the device keeps the bytes, this keeps who has what and when it ends
  registerDownloads(app, catalog, {
    session: (req) => session(req),
    tunnelBlocked: (req) => tunnel(req) && cfg.tunnelStreaming === 'block',
    limit: (cls, who) => {
      const wait = limiter.take(cls, who);
      if (wait) throw new HttpError(429, 'Too many requests — slow down a little.', wait, 'rate_limited');
    },
    audit: (s, action, target, req) => catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action, target, ip: ip(req), ok: true }),
  });
  // ephemeral library: streamed titles leave the NAS once they've done their job (JANITOR=on|dry|off)
  {
    const arrs: ArrInstance[] = janitorArrs ?? [
      ...(cfg.keepTag.radarr ? [{ name: 'radarr', kind: 'radarr' as const, e: cfg.keepTag.radarr }] : []),
      ...(cfg.keepTag.sonarr ? [{ name: 'sonarr', kind: 'sonarr' as const, e: cfg.keepTag.sonarr }] : []),
    ];
    const cat = catalog;
    jan = new Janitor(janitorConfigFromEnv(), {
      instances: arrs,
      seerr: cat.seerr,
      ledgerRows: () => cat.state.ledger.all(),
      // in progress / queued-next from the ledger, plus anything being played or downloaded right now (no position reported yet, or a device download)
      keepEntries: (sinceDays, now) => [...cat.progress.keepSet(sinceDays, now), ...cat.inUseKeepEntries()],
      playingNow: () => cat.inUseKeepEntries(120_000),
      // zk-manage: read-only size of the app's own cache folders (shown in Manage storage; pictures are never deleted from there)
      cacheSizes: async () => {
        const { readdir, stat } = await import('node:fs/promises');
        const out: { label: string; bytes: number; note: string }[] = [];
        let seen = 0;
        const size = async (dir: string, depth: number): Promise<number> => {
          let n = 0;
          for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
            if (++seen > 20_000) return n;
            const p = `${dir}/${e.name}`;
            if (e.isDirectory()) n += depth < 4 ? await size(p, depth + 1) : 0;
            else n += (await stat(p).catch(() => null))?.size ?? 0;
          }
          return n;
        };
        for (const e of await readdir(cfg.cacheDir, { withFileTypes: true }).catch(() => [])) {
          if (e.isDirectory()) out.push({ label: e.name, bytes: await size(`${cfg.cacheDir}/${e.name}`, 0), note: 'cache: pictures and lookups; rebuilt when needed, not deleted here' });
        }
        return out.sort((a, b) => b.bytes - a.bytes).slice(0, 8);
      },
      // Played / positions from Jellyfin's own apps (Swiftfin, Infuse, TV apps) count too: imported for every profile
      syncJellyfin: cfg.jellyfinApiKey
        ? async () => {
            const users = await cat.jf.listUsers();
            for (const u of users) if (u.Id) await cat.progress.importFromJellyfin(u.Id, cfg.jellyfinApiKey!, true);
          }
        : undefined,
      removeJellyfinItems: async (r) => {
        // the index still lists the item (that is the problem being fixed); every copy of a title that left completely
        const ids = (await cat.tmdbIndex()).all(`${r.kind}:${r.tmdbId}`).map((x) => x.id);
        if (r.whole) {
          for (const id of ids) await cat.jf.deleteItem(id);
          return ids;
        }
        const out: string[] = [];
        const user = (await cat.jf.listUsers()).find((u) => u.Policy?.IsAdministrator)?.Id;
        for (const seriesId of user ? ids : []) {
          const eps = await cat.jf.episodes(cfg.jellyfinApiKey ?? '', user!, seriesId);
          for (const e of eps) if (e.Id && r.episodes?.some((x) => x.season === (e.ParentIndexNumber ?? 1) && x.episode === e.IndexNumber)) {
            await cat.jf.deleteItem(e.Id);
            out.push(e.Id);
          }
        }
        return out;
      },
      myListHolders: (g) => cat.myListHolders(g.kind, g.tmdbId),
      restoreMyList: (g, ids) => cat.restoreMyList(g.kind, g.tmdbId, g.title, ids),
      refreshLibrary: (kind) => cat.jf.refreshLibraries(kind),
      afterRemoval: (keys) => cat.afterLibraryRemoval(keys),
      audit: cat.state.audit,
      // sports replays (Watch replay) leave on the same rules and show in Manage storage; absent without SPORTARR_URL / SPORTARR_API_KEY
      replays: ReplayStore.fromEnv(process.env, {
        fetchImpl,
        jf: {
          sportsFiles: () => cat.jf.sportsReplayFiles(),
          playingNow: () => cat.jf.playingItemIds(),
          deleteItem: (id) => cat.jf.deleteItem(id),
          refreshSportsFolder: (path) => cat.jf.refreshSportsFolder(path),
        },
        // the app's own reports count as plays too (a row keyed to the Jellyfin item)
        lastPlayedInApp: (ids) => Math.max(0, ...cat.state.ledger.all().filter((r) => r.itemId && ids.includes(r.itemId) && (r.positionSec > 0 || r.played)).map((r) => r.updatedAt)) || null,
      }) ?? undefined,
      versions: cat.cuts,
      fetchImpl,
      log: (msg, detail) => app.log.info(detail ?? {}, msg),
    });
    registerJanitorRoutes(app, jan, { adminSession: r5.adminSession, ip, limit: r5.limit });
    { const jj = jan; cat.offloader = (kind, tmdbId, actor, forProfile) => jj.removeTitle(kind, tmdbId, actor, { forProfile, action: 'row.offload' }); cat.removalOf = (kind, tmdbId) => jj.removalOf(kind, tmdbId); }
    app.decorate('janitor', jan);
    const j = jan;
    // watched state / resume points are copied from Jellyfin into the ledger every 20 min for every profile (not only at login):
    // whatever is removed from the NAS afterwards (Maintainerr, the janitor, a wipe) has already been saved, and is written back on re-import
    if (process.env.NODE_ENV !== 'test' && cfg.jellyfinApiKey) {
      const key = cfg.jellyfinApiKey;
      const syncAll = async () => {
        try {
          for (const u of await cat.jf.listUsers()) if (u.Id) await cat.progress.importFromJellyfin(u.Id, key, true);
        } catch (e) { app.log.warn(`ledger sync from Jellyfin failed: ${(e as Error).message}`); }
      };
      let syncTimer: NodeJS.Timeout | undefined;
      app.addHook('onReady', async () => { setTimeout(() => void syncAll(), 45_000).unref(); syncTimer = setInterval(() => void syncAll(), 20 * 60_000); syncTimer.unref(); });
      app.addHook('onClose', async () => { if (syncTimer) clearInterval(syncTimer); });
    }
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => j.start());
    app.addHook('onClose', async () => j.stop());
    // one rolling-24h indexer budget for every spender (indexer-budget.ts), persisted in the state DB
    sharedIndexerBudget().attach({ load: () => cat.state.kvAll('indexer-budget'), save: (k, v, at) => cat.state.kvPut('indexer-budget', k, v, at), prune: (before) => void cat.state.kvPrune('indexer-budget', before) });
    // mount sentinel: nothing is healed, demoted or blocklisted while the rclone mount is stale or gone (mount-guard.ts)
    const mountGuard = new MountGuard({
      roots: mountRootsFromEnv(),
      persist: {
        load: () => {
          try {
            const r = cat.state.kvAll('mount-guard').find((x) => x.key === 'good');
            return r ? (JSON.parse(r.value) as string[]) : [];
          } catch {
            return [];
          }
        },
        save: (paths) => cat.state.kvPut('mount-guard', 'good', JSON.stringify(paths)),
      },
      log: (msg, detail) => app.log.warn(detail ?? {}, msg),
    });
    const mountOk = async () => (await mountGuard.check()).ok;
    const healNotes = kvHealNotes({ all: () => (cat.state.kvPrune('heal-notes', Date.now() - 90 * 86_400_000), cat.state.kvAll('heal-notes')), put: (k, v, at) => cat.state.kvPut('heal-notes', k, v, at) });
    // a fetched film's real details against its label (label-check.ts, LABEL_CHECK=on|dry|off)
    cat.state.kvPrune('label-check', Date.now() - 90 * 86_400_000);
    const labels = new LabelCheck(labelCheckMode(), {
      instances: arrs,
      fetchImpl,
      hasSpare: (name, id) => !!cat.prefilter?.hasSpare(name, 'radarr', id),
      isProven: (f) => !!cat.proven?.isProvenFile(f),
      store: { get: (k) => cat.state.kvAll('label-check').find((r) => r.key === k)?.value, put: (k, v) => cat.state.kvPut('label-check', k, v) },
      audit: cat.state.audit,
    });
    // Radarr's own searches refuse cinema recordings too (theatre-format.ts)
    if ((process.env.THEATRE_FORMAT ?? 'on').toLowerCase() !== 'off' && process.env.NODE_ENV !== 'test') {
      const radarrs = arrs.filter((a) => a.kind === 'radarr').map((a) => ({ name: a.name, e: a.e }));
      const url4k = process.env.RADARR_4K_URL?.replace(/\/$/, '');
      if (url4k && process.env.RADARR_4K_API_KEY) radarrs.push({ name: 'radarr-4k', e: { url: url4k, apiKey: process.env.RADARR_4K_API_KEY } });
      let keeper: ReturnType<typeof keepTheatreFormat> | undefined;
      app.addHook('onReady', async () => { keeper = keepTheatreFormat(radarrs, fetchImpl, (msg, detail) => app.log.info(detail, msg)); });
      app.addHook('onClose', async () => keeper?.stop());
    }
    // library healer: finds files Usenet took down after import, blocklists the release, removes the dead file, searches again
    const healer = new Healer(healerConfigFromEnv(), {
      instances: arrs,
      fetchImpl,
      // files AltMount imported with missing segments (ALTMOUNT_URL / ALTMOUNT_API_KEY; unset = disabled)
      degraded: new AltMountDetector(altMountConfigFromEnv(), fetchImpl, Date.now, undefined, (msg, detail) => app.log.info(detail ?? {}, msg)),
      label: (f) => labels.refuse(f),
      refreshLibrary: (kind) => cat.jf.refreshLibraries(kind),
      notes: healNotes,
      busy: () => prepareGate().busy(),
      streaming: () => cat.anyStreaming(),
      mount: mountGuard,
      afterHeal: (keys) => cat.afterLibraryRemoval(keys),
      // the re-search after a heal goes through the pre-grab triage (the next verified release from the earlier search, no new search); HEAL_VIA_PREFILTER=off = the arr's own search command
      replace: (process.env.HEAL_VIA_PREFILTER ?? 'on').toLowerCase() === 'off' ? undefined : (inst, ctx) => cat.prefilter.replaceNext({ kind: inst.kind, app: inst.name, e: inst.e, itemId: ctx.itemId, seriesId: ctx.seriesId, label: ctx.label, season: ctx.season, episode: ctx.episode, consumer: 'heal' }).then((r) => r.handled),
      audit: cat.state.audit,
      log: (msg, detail) => app.log.info(detail ?? {}, msg),
    });
    app.decorate('healer', healer);
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => healer.start());
    app.addHook('onClose', async () => healer.stop());
    // retry-before-blocklist (blocklist-audit.ts): AltMount's fast-fail false negatives get exactly one more grab
    const st = cat.state;
    // NNTP_HOST set → blocklist entries are verified against the provider's articles (nntp-prober.ts, docs/blocklist-policy.md)
    const nntpCfg = nntpConfigFromEnv();
    const nntp = nntpCfg ? new NntpClient(nntpCfg, { log: (msg, detail) => app.log.info(detail ?? {}, msg) }) : null;
    if (nntp) app.addHook('onClose', async () => nntp.close());
    // Spotnet listings read from Usenet (spotnet.ts, SPOTNET=off): its own small pool (XOVER of 20,000 spots takes ~7 s)
    const spotCfg = spotnetConfigFromEnv();
    let spot: SpotnetIndex | undefined;
    if (nntpCfg && spotCfg.enabled) {
      const spotNntp = new NntpClient({ ...nntpCfg, host: spotCfg.host ?? nntpCfg.host, maxConns: spotCfg.parallel, cmdTimeoutMs: 30_000, retries: 1, retryBaseMs: 500 }, { log: (msg, detail) => app.log.info(detail ?? {}, msg) });
      spot = new SpotnetIndex(spotCfg, { src: spotNntp, log: (msg, detail) => app.log.info(detail ?? {}, msg) });
      const sp = spot;
      app.addHook('onReady', async () => sp.start());
      app.addHook('onClose', async () => { sp.stop(); await spotNntp.close(); });
      app.decorate('spotnet', spot);
    }
    // pre-grab triage (release-triage.ts, RELEASE_TRIAGE=off|dry|on): its own small pool with short command timeouts, so a hung provider
    // cannot hold the prober's or AltMount's connections. Fails open everywhere.
    const triCfg = triageConfigFromEnv();
    if (nntpCfg && triCfg.mode !== 'off') {
      const triNntp = new NntpClient({ ...nntpCfg, maxConns: Math.max(1, Math.min(12, Number(process.env.NNTP_TRIAGE_CONNS ?? 4))), cmdTimeoutMs: 4_000, connectTimeoutMs: 5_000, retries: 1, retryBaseMs: 200 }, { log: (msg, detail) => app.log.info(detail ?? {}, msg) });
      app.addHook('onClose', async () => triNntp.close());
      const triage = new ReleaseTriage(triCfg, {
        src: triNntp,
        fetchImpl: indexerFetch,
        prowlarr: process.env.PROWLARR_URL && process.env.PROWLARR_API_KEY ? { url: process.env.PROWLARR_URL.replace(/\/$/, ''), apiKey: process.env.PROWLARR_API_KEY } : undefined,
        store: { load: () => (cat.state.kvPrune('triage-verdicts', Date.now() - triCfg.ttlDeadMs), cat.state.kvAll('triage-verdicts')), save: (k, v, at) => cat.state.kvPut('triage-verdicts', k, v, at), remove: (k) => void cat.state.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run('triage-verdicts', k) },
        audit: cat.state.audit,
        log: (msg, detail) => app.log.info(detail ?? {}, msg),
        ...(spot ? { spot } : {}),
      });
      cat.prefilter.attach({ triage });
      app.decorate('triage', triage);
    }
    // hedged per-indexer search (hedged-search.ts, HEDGED_SEARCH=off): needs Prowlarr
    const hedgeCfg = hedgeConfigFromEnv();
    if (process.env.PROWLARR_URL && process.env.PROWLARR_API_KEY && hedgeCfg.mode === 'on') {
      const hedge = new HedgedSearch(hedgeCfg, { prowlarr: { url: process.env.PROWLARR_URL.replace(/\/$/, ''), apiKey: process.env.PROWLARR_API_KEY }, fetchImpl, audit: cat.state.audit });
      if (spot) { const sp = spot; hedge.addSource({ name: SPOTNET_INDEXER, id: SPOTNET_INDEXER_ID, search: (q) => sp.search(q) }); }
      cat.prefilter.attach({ search: hedge.hook() });
      // re-post watch at Spotnet's pace: a new listing whose title matches a taken-down title starts the vetted search now instead of at the
      // next 6-hourly watch round (no indexer request unless a listing matched)
      if (spot && (process.env.TAKEDOWN_WATCH ?? 'on').toLowerCase() !== 'off') {
        const sp = spot;
        sp.onNew((rows) => {
          for (const r of cat.notFound.watched()) {
            if (!r.rungs.includes('taken-down') && !r.rungs.includes('copies-broken')) continue;
            const req = cat.prefilter.requestFull(r.key);
            const q = req ? queryOf(req) : undefined;
            const hit = q ? sp.matches(q, rows) : [];
            if (!req || !hit.length || !cat.prefilter.retry(r.key)) continue;
            void cat.follower.follow({ key: r.key, kind: req.kind, e: req.e, itemId: req.itemId, label: req.label }, Date.now() - 5_000);
            cat.state.audit.add({ actor: 'spotnet', actorName: 'Spotnet', action: 'request.takedown-watch.spotnet', target: r.key, ok: true, detail: { listings: hit.slice(0, 3).map((x) => x.title.slice(0, 100)) } });
          }
        });
      }
      // re-post watch from the indexers' newest-releases feeds (repost-feed.ts, REPOST_FEED=off): a new listing that matches a taken-down title
      // starts the vetted search for it now instead of at the next 6-hourly round; nothing is read while no title is watched
      const feedCfg = repostFeedConfigFromEnv();
      if (feedCfg.enabled && (process.env.TAKEDOWN_WATCH ?? 'on').toLowerCase() !== 'off') {
        const feed = new RepostFeed(feedCfg, {
          prowlarr: { url: process.env.PROWLARR_URL.replace(/\/$/, ''), apiKey: process.env.PROWLARR_API_KEY },
          fetchImpl,
          indexers: () => hedge.indexers(),
          take: () => sharedIndexerBudget().take('repost').ok,
          watched: () => {
            const out: WatchItem[] = [];
            for (const r of cat.notFound.watched()) {
              if (!r.rungs.includes('taken-down') && !r.rungs.includes('copies-broken')) continue;
              const req = cat.prefilter.requestFull(r.key);
              const q = req ? queryOf(req) : undefined;
              if (q) out.push({ key: r.key, kind: q.kind === 'tv' ? 'tv' : 'movie', q, since: r.lastTry });
            }
            return out;
          },
          onMatch: (w, rows) => {
            const req = cat.prefilter.requestFull(w.key);
            if (!req || !cat.prefilter.retry(w.key)) return;
            void cat.follower.follow({ key: w.key, kind: req.kind, e: req.e, itemId: req.itemId, label: req.label }, Date.now() - 5_000);
            cat.state.audit.add({ actor: 'repost-feed', actorName: 'Re-post watch', action: 'request.takedown-watch.feed', target: w.key, ok: true, detail: { listings: rows.slice(0, 3).map((x) => `${x.indexer}: ${x.title.slice(0, 100)}`) } });
          },
          log: (m, d) => app.log.info(d ?? {}, m),
        });
        app.addHook('onReady', async () => feed.start());
        app.addHook('onClose', async () => feed.stop());
        app.decorate('repostFeed', feed);
      }
      app.decorate('hedge', hedge);
    }
    // every indexer down = "could not ask", not "not found" (9 Dec 2026, Wildwood): the not-found status words it that way
    {
      const hedge = (app as unknown as { hedge?: HedgedSearch }).hedge;
      if (hedge) cat.prefilter.attach({ indexersDown: () => hedge.indexersDown(), indexersPaused: () => hedge.indexersPaused() });
    }
    // local NZBs (local-nzb.ts, LOCAL_NZB=off): a release AltMount imported once goes back to the arr from its stored NZB, no indexer asked
    {
      const local = new LocalNzb(localNzbConfigFromEnv());
      if (local.enabled) {
        cat.prefilter.attach({ localNzb: local });
        app.get<{ Params: { file: string }; Querystring: { token?: string } }>('/api/hooks/nzb/:file', async (req, reply) => {
          if (!hookTokenOk(req.headers['x-evsiu-hook'] ?? req.query.token, local.cfg.token)) return reply.code(401).send({ error: 'bad token' });
          const file = req.params.file;
          if (!file.endsWith('.nzb')) return reply.code(404).send({ error: 'not found' });
          const release = file.slice(0, -4);
          if (!safeReleaseName(release)) return reply.code(400).send({ error: 'bad name' });
          const xml = await local.xml(release);
          if (!xml) return reply.code(404).send({ error: 'not found' });
          cat.state.audit.add({ actor: 'local-nzb', actorName: 'Local NZB', action: 'local-nzb.serve', target: release.slice(0, 140), ok: true });
          return reply.header('content-type', 'application/x-nzb; charset=utf-8').header('content-disposition', `attachment; filename="${release.replace(/[^\w.\-+()[\] ]/g, '_')}.nzb"`).send(xml);
        });
        // a Spotnet listing's NZB (spotnet.ts), decoded from Usenet on request: the link a Spotnet hit hands the arr
        if (spot) {
          const sp = spot;
          app.get<{ Params: { file: string }; Querystring: { token?: string } }>('/api/hooks/nzb-spot/:file', async (req, reply) => {
            if (!hookTokenOk(req.headers['x-evsiu-hook'] ?? req.query.token, local.cfg.token)) return reply.code(401).send({ error: 'bad token' });
            const m = /^([A-Za-z0-9_-]+)\.nzb$/.exec(req.params.file);
            const id = m ? spotIdOfKey(m[1]!) : null;
            if (!id) return reply.code(400).send({ error: 'bad id' });
            const xml = await sp.nzb(id);
            if (!xml) return reply.code(404).send({ error: 'not found' });
            cat.state.audit.add({ actor: 'spotnet', actorName: 'Spotnet', action: 'spotnet.serve', target: id.slice(0, 80), ok: true });
            return reply.header('content-type', 'application/x-nzb; charset=utf-8').header('content-disposition', `attachment; filename="spot-${m![1]!.slice(0, 40)}.nzb"`).send(xml);
          });
        }
        // the NZB the triage downloaded moments ago (release-triage.ts freshNzb): the grab hands it over instead of the arr fetching it again
        app.get<{ Params: { file: string }; Querystring: { token?: string } }>('/api/hooks/nzb-fresh/:file', async (req, reply) => {
          if (!hookTokenOk(req.headers['x-evsiu-hook'] ?? req.query.token, local.cfg.token)) return reply.code(401).send({ error: 'bad token' });
          const m = /^([0-9a-f]{8,64})\.nzb$/.exec(req.params.file);
          const xml = m ? cat.prefilter.triage?.freshNzb(m[1]!) : undefined;
          if (!xml) return reply.code(404).send({ error: 'not found' });
          cat.state.audit.add({ actor: 'local-nzb', actorName: 'Local NZB', action: 'local-nzb.serve-fresh', target: m![1]!, ok: true });
          return reply.header('content-type', 'application/x-nzb; charset=utf-8').header('content-disposition', `attachment; filename="${m![1]}.nzb"`).send(xml);
        });
      }
    }
    // NZB repair for every arr grab (sab-proxy.ts): the arrs' SABnzbd download client points here (URL base /api/hooks/sab) instead of at
    // AltMount; each call is forwarded as it came and AltMount checks its own key. An uploaded NZB with a misnamed first RAR volume is
    // repaired on the way (13 Dec 2026: Radarr's own grabs of The Terror's KaKa copy kept failing)
    {
      const sab = sabProxyConfigFromEnv();
      if (sab.enabled) {
        void app.register(async (a) => {
          a.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 }, (_req, body, done) => done(null, body));
          a.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'buffer', bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, body));
          a.route({
            method: ['GET', 'POST'],
            url: '/api/hooks/sab/api',
            handler: async (req, reply) => {
              const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
              try {
                const r = await forwardSab(sab, fetchImpl, { method: req.method, query: q, contentType: req.headers['content-type'], body: Buffer.isBuffer(req.body) ? req.body : undefined });
                if (r.renamed?.length) cat.state.audit.add({ actor: 'sab-proxy', actorName: 'NZB repair', action: 'sab-proxy.repaired', target: r.renamed[0]!.slice(0, 140), ok: true, detail: { renamed: r.renamed } });
                return reply.code(r.status).header('content-type', r.contentType).send(r.body);
              } catch (e) {
                app.log.warn({ err: String(e).slice(0, 200) }, 'sab proxy: AltMount unreachable');
                return reply.code(502).send({ status: false, error: 'download client unreachable' });
              }
            },
          });
        });
      }
    }
    // fallback ladder (search-ladder.ts, SEARCH_LADDER=off): alternate titles, year +/-1, soft-rejected, season pack, anime; honest not-found at ~30 s
    const ladder = new SearchLadder(ladderConfigFromEnv(), { hedge: (app as unknown as { hedge?: HedgedSearch }).hedge });
    cat.prefilter.attach({ ladder });
    app.decorate('ladder', ladder);
    // release ranking (release-rank.ts, RELEASE_RANK=off): Prowlarr hits in the arr's own order (4K first, HDR / audio / tiers by the profile),
    // and more audio languages first when picture and sound are equal or better
    const ranker = new ReleaseRanker(rankConfigFromEnv(), { fetchImpl, arrs: () => ({ radarr: arrs.find((a) => a.name === 'radarr')?.e, sonarr: arrs.find((a) => a.name === 'sonarr')?.e }), log: (msg, detail) => app.log.info(detail ?? {}, msg) });
    cat.prefilter.attach({ ranker });
    cat.companions?.setLowQuality((kind, title) => ranker.lowQuality(kind === 'movie' ? 'radarr' : 'sonarr', title));
    app.decorate('ranker', ranker);
    // resolve-ahead (resolve-ahead.ts, RESOLVE_AHEAD=off|dry|on): search + triage only, for what a person is about to play; Play then grabs the verified release at once
    {
      const resolver = new ResolveAhead(resolveConfigFromEnv(), { hedge: (app as unknown as { hedge?: HedgedSearch }).hedge, triage: cat.prefilter.triage, audit: cat.state.audit, ranker, onHits: (tmdb, hits, best) => cat.cuts?.hear(tmdb, hits, best) });
      cat.cuts?.attach({ hedge: (app as unknown as { hedge?: HedgedSearch }).hedge, ranker, triage: () => cat.prefilter.triage });
      cat.attachResolver(resolver);
      cat.specials = new Specials({ hedge: (app as unknown as { hedge?: HedgedSearch }).hedge, store: { all: () => cat.state.kvAll('specials'), put: (k, v) => cat.state.kvPut('specials', k, v), remove: (k) => cat.state.kvDelete('specials', k) }, log: (msg, d) => app.log.info({ ...d }, `[specials] ${msg}`) });
    }
    // Settings > Can't get (catalog/gaps.ts, CANT_GET=off): titles nobody could supply, why, re-checked when an indexer / provider changes
    if ((process.env.CANT_GET ?? 'on').toLowerCase() !== 'off') {
      const hedge = (app as unknown as { hedge?: HedgedSearch }).hedge;
      const triage = cat.prefilter.triage;
      const prowlarr = process.env.PROWLARR_URL && process.env.PROWLARR_API_KEY ? { url: process.env.PROWLARR_URL.replace(/\/$/, ''), apiKey: process.env.PROWLARR_API_KEY } : undefined;
      const probe = async (r: GapRecord): Promise<ProbeAnswer | undefined> => {
        if (!hedge?.enabled || !triage?.enabled) return undefined;
        const res = await hedge.search(r.q, 'gaps');
        let hits: Hit[] = res.hits;
        if (!res.complete) hits = [...hits, ...(await Promise.race([res.late.catch(() => [] as Hit[]), new Promise<Hit[]>((ok) => setTimeout(() => ok([]), 25_000).unref())]))];
        if (!hits.length) {
          // nothing listed is only an answer when the indexers were really asked
          if (!res.perIndexer.some((x) => x.id > 0 && x.status === 'ok')) return undefined;
          return { result: 'indexer', detail: 'No indexer lists a copy' };
        }
        hits = hits.filter((h) => !hardcodedSubs(h.title)).slice(0, 30);
        const kind = r.q.kind === 'tv' ? 'sonarr' : 'radarr';
        const lq = await Promise.all(hits.map((h) => ranker.lowQuality(kind, h.title ?? '').catch(() => undefined)));
        const good = hits.filter((_, i) => lq[i] !== true);
        const lqN = hits.length - good.length;
        if (!good.length) return lqN ? { result: 'lq-only', detail: `Only low-quality copies are listed (${lqN})` } : { result: 'indexer', detail: 'No indexer lists a usable copy' };
        const ranked = ranker.enabled && good.length > 1 ? (await ranker.rank(kind, good).catch(() => undefined))?.list ?? good : good;
        const cands: TriageCandidate[] = ranked.slice(0, 12).map((h, rank) => ({ sig: triageSig(h), guid: h.guid, indexerId: h.indexerId, title: (h.title ?? '').trim(), size: h.size, downloadUrl: h.downloadUrl, rank, source: 'prowlarr', publishDate: h.publishDate, indexer: h.indexer ?? undefined }));
        // a copy found live here is remembered for the title, so the next Play gets it even if the arr's search can't see it (Clayface, 14 Dec 2026)
        const sel = await triage.select(cands, { itemKey: `cant-get ${r.title}`, consumer: 'gaps', deep: true, ...(r.kind === 'movie' && r.tmdbId ? { shelfKey: `movie:${r.tmdbId}` } : {}) });
        if (sel.pick) return { result: 'available', detail: sel.pick.title.slice(0, 120) };
        if (sel.allDead) return lqN ? { result: 'lq-only', detail: 'Every good copy was taken down; only low-quality copies are left' } : { result: 'provider', detail: `${sel.deadCount} ${sel.deadCount === 1 ? 'copy' : 'copies'} listed, all taken down` };
        return undefined; // provider trouble or budget: no verdict
      };
      const gaps = new GapBook({
        probe,
        elsewhere: (process.env.CANT_GET_ELSEWHERE ?? 'on').toLowerCase() === 'off' ? undefined : (r) => binsearchLookup(r, indexerFetch),
        sources: async () => {
          if (!prowlarr) return undefined;
          const res = await fetchImpl(`${prowlarr.url}/api/v1/indexer`, { headers: { 'X-Api-Key': prowlarr.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
          if (!res.ok) return undefined;
          const list = (await res.json()) as { name?: string; enable?: boolean; protocol?: string }[];
          if (!Array.isArray(list)) return undefined;
          // the fetch path is Usenet: torrent indexers (all off today) only count once one is turned on
          const indexers = list.filter((i) => i.enable !== false && i.name).map((i) => i.name!);
          if (spot?.ready) indexers.push(SPOTNET_INDEXER);
          // plus every provider AltMount streams from (evsiu AltMount 0.4.0-evsiu.13+; an older one adds nothing)
          const amUrl = (process.env.ALTMOUNT_URL ?? '').trim();
          const amKey = (process.env.ALTMOUNT_API_KEY ?? '').trim();
          const inAltmount = amUrl && amKey ? ((await altmountProviders(fetchImpl, { url: amUrl, key: amKey })) ?? []).filter((p) => p.enabled).map((p) => p.host) : [];
          const providers = [...new Set([nntpCfg?.host, ...(process.env.NNTP_EXTRA_PROVIDERS ?? '').split(','), ...inAltmount].map((x) => (x ?? '').trim().toLowerCase()).filter(Boolean))];
          return { indexers, providers };
        },
        store: { load: () => st.kvAll('cant-get'), save: (k, v, at) => st.kvPut('cant-get', k, v, at), remove: (k) => void st.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run('cant-get', k) },
        log: (m, d) => app.log.info(d ?? {}, m),
      });
      cat.attachGaps(gaps);
      const keyOf = (req: PrefilterRequest): { key: string; kind: 'movie' | 'episode'; title: string } | null => {
        const i = req.ids ?? {};
        const name = i.title ?? req.label.replace(/\s*\(\d{4}\)\s*$/, '').replace(/\s+S\d+E\d+.*$/i, '');
        if (req.kind === 'radarr') return i.tmdbId ? { key: `movie:${i.tmdbId}`, kind: 'movie', title: name } : null;
        if (req.season === undefined || req.episode === undefined) return null;
        const tag = `S${String(req.season).padStart(2, '0')}E${String(req.episode).padStart(2, '0')}`;
        return { key: `ep:${i.tvdbId ?? `s${req.seriesId}`}:${req.season}:${req.episode}`, kind: 'episode', title: `${name} ${tag}` };
      };
      cat.prefilter.attach({
        gaps: {
          notFound: (req, why) => {
            const k = keyOf(req);
            if (!k) return;
            const i = req.ids ?? {};
            gaps.note({
              key: k.key,
              kind: k.kind,
              title: k.title,
              year: i.year,
              tmdbId: k.kind === 'movie' ? i.tmdbId : undefined,
              origin: 'tried',
              ...(why.cause ? { cause: why.cause, detail: why.detail } : {}),
              q: k.kind === 'movie'
                ? { kind: 'movie', tmdbId: i.tmdbId, imdbId: i.imdbId, title: i.title, year: i.year, alt: i.alt }
                : { kind: 'tv', tvdbId: i.tvdbId, season: req.season, episode: req.episode, ...(i.title ? { names: [i.title, ...(i.alt ?? [])] } : {}) },
            });
          },
          found: (req) => {
            const k = keyOf(req);
            if (k) gaps.found(k.key);
          },
        },
      });
      if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
        let timer: NodeJS.Timeout | undefined;
        const tick = (): void => {
          void gaps.step().catch(() => undefined).finally(() => { timer = setTimeout(tick, gaps.nextDelayMs()); timer.unref(); });
        };
        timer = setTimeout(tick, 3 * 60_000);
        timer.unref();
        app.addHook('onClose', async () => clearTimeout(timer));
      }
    }
    // pipeline canary (canary.ts): CANARY=off by default; dry reports only; on needs CANARY_DELETE=on to remove what it added (its own tag + ledger)
    {
      const ccfg = canaryConfigFromEnv();
      const canary = new Canary(ccfg, {
        ops: ccfg.mode === 'off' ? undefined : arrCanaryOps({ sonarr: arrs.find((a) => a.name === 'sonarr')?.e, radarr: arrs.find((a) => a.name === 'radarr')?.e, cfg: ccfg, fetchImpl }),
        store: { load: () => st.kvAll('canary').map((r) => r.key), save: (ids) => { for (const r of st.kvAll('canary')) if (!ids.includes(r.key)) st.db.prepare('DELETE FROM kv_cache WHERE ns = ? AND key = ?').run('canary', r.key); for (const id of ids) st.kvPut('canary', id, '1', Date.now()); } },
        audit: st.audit,
        busy: () => prepareGate().busy(),
      });
      cat.canary = canary;
      if (canary.enabled && process.env.NODE_ENV !== 'test') {
        let last = '';
        const tick = setInterval(() => {
          const n = new Date();
          const day = n.toISOString().slice(0, 10);
          if (n.getHours() === ccfg.hour && last !== day) { last = day; void canary.runAll().catch(() => undefined); }
        }, 5 * 60_000);
        tick.unref();
        app.addHook('onClose', async () => clearInterval(tick));
      }
    }
    const nntpProber = nntp
      ? new NntpArticleProber({ src: nntp, fetchImpl: indexerFetch, prowlarr: process.env.PROWLARR_URL && process.env.PROWLARR_API_KEY ? { url: process.env.PROWLARR_URL.replace(/\/$/, ''), apiKey: process.env.PROWLARR_API_KEY } : undefined, policy: probePolicyFromEnv(), log: (msg, detail) => app.log.info(detail ?? {}, msg) })
      : undefined;
    const auditor = new BlocklistAuditor(blocklistRetryConfigFromEnv(), {
      instances: arrs,
      fetchImpl,
      notes: healNotes,
      prober: nntpProber,
      busy: () => prepareGate().busy(),
      holdRetry: (a, e) => cat.prefilter.holdsRetry(a.name, a.kind, e),
      store: kvRetryStore({ all: () => (st.kvPrune('blocklist-retry', Date.now() - 30 * 86_400_000), st.kvAll('blocklist-retry')), put: (k, v, at) => st.kvPut('blocklist-retry', k, v, at) }),
      research: { movie: (id) => cat.researcher.movie(id), episodes: (sid, ids) => cat.researcher.episodes(sid, ids) },
      audit: st.audit,
      log: (msg, detail) => app.log.info(detail ?? {}, msg),
    });
    app.decorate('blocklistAuditor', auditor);
    // indexer keeper (indexer-keeper.ts): resets Sonarr / Radarr's indexer back-off so a search never runs with "0 active indexers"
    const keeper = new IndexerKeeper(keeperConfigFromEnv(), { instances: arrs, fetchImpl, log: (msg, detail) => app.log.info(detail ?? {}, msg) });
    app.decorate('indexerKeeper', keeper);
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => keeper.start());
    app.addHook('onClose', async () => keeper.stop());
    // Prowlarr's own pause (prowlarr-keeper.ts): ended as soon as the indexers can be reached again, then everything behind it starts at once
    onSearchBack = async () => {
      services.clear();
      (app as unknown as { hedge?: HedgedSearch }).hedge?.unpark();
      await keeper.wake().catch(() => undefined);
      r8?.searchAgain();
    };
    // wanted sweeper (wanted.ts): once a day, searches the titles that were pressed Play on before release once they can exist (RSS sync is 0 here); WANTED_SWEEP=off disables
    const wantedSweeper = new WantedSweeper(wantedConfigFromEnv(), {
      list: cat.wanted,
      radarr: arrs.find((a) => a.name === 'radarr'),
      sonarr: arrs.find((a) => a.name === 'sonarr'),
      fetchImpl,
      last: { get: () => Number(st.kvAll('wanted').find((r) => r.key === '~last')?.value ?? 0), set: (at) => st.kvPut('wanted', '~last', String(at), at) },
      log: (msg, detail) => app.log.info(detail ?? {}, msg),
    });
    app.decorate('wantedSweeper', wantedSweeper);
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => wantedSweeper.start());
    app.addHook('onClose', async () => wantedSweeper.stop());
    // stuck-import watchdog (stuck-import.ts): removes + blocklists a usenet queue item with no progress for STUCK_IMPORT_SEC (AltMount's 10-minute RAR deadline)
    const stuck = new StuckImportWatchdog(stuckConfigFromEnv(), { instances: arrs, fetchImpl, audit: st.audit, notes: healNotes, log: (msg, detail) => app.log.info(detail ?? {}, msg) });
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => stuck.start());
    app.addHook('onClose', async () => stuck.stop());
    cat.onNoRelease = () => {
      auditor.nudge();
      void keeper.ensure().catch(() => undefined);
    };
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => auditor.start());
    app.addHook('onClose', async () => auditor.stop());
    // post-import verification gate (verify.ts): signature, ffprobe and sampled decode of new files; VERIFY_MODE=off|dry|on (default dry)
    const vcfg = verifyConfigFromEnv();
    // proven sources (proven.ts) are built right after the verifier; the verifier reports its verdicts to them
    let proven: ProvenStore | undefined;
    // the release ledger learns which release produced each confirmed (or failed) file: imported + verified = good, failed = bad
    const noteLedger = async (f: Parameters<Healer['heal']>[0], ok: boolean, src: 'verify' | 'proven'): Promise<void> => {
      try {
        if (!f.tmdbId || !cat.releaseLedger.enabled) return;
        const g = await healer.grabbedEntry(f);
        if (!g?.sourceTitle) return;
        const scope = `tmdb:${f.tmdbId}`;
        const items = f.kind === 'radarr' ? ['movie'] : (f.episodes ?? []).map((e) => itemKeyOf(e.season, e.episode));
        for (const item of items) {
          if (ok) cat.releaseLedger.markGood(f.app, scope, item, g.sourceTitle, { verified: true, src });
          else cat.releaseLedger.markBad(f.app, scope, item, g.sourceTitle, 'verify');
        }
      } catch { /* best effort */ }
    };
    const verifier = new Verifier(vcfg, {
      busy: () => prepareGate().busy(),
      onResult: (f, r) => {
        proven?.onVerified(f, r);
        if (r.status === 'pass' && !(r.warnings ?? []).some((w) => /unverified after|timed out/.test(w))) void noteLedger(f, true, 'verify');
        else if (r.status === 'fail' || r.status === 'malware') void noteLedger(f, false, 'verify');
      },
      isProven: (f) => !!proven?.isProvenFile(f as Parameters<ProvenStore['isProvenFile']>[0]),
      listFiles: () => healer.files(),
      mountOk,
      heal: async (f, reason) => {
        await healer.heal(f, reason);
        void cat.jf.refreshLibraries(f.kind === 'radarr' ? 'movie' : 'tv').catch(() => undefined);
        if (f.tmdbId) cat.afterLibraryRemoval([`${f.kind === 'radarr' ? 'movie' : 'tv'}:${f.tmdbId}`]);
        app.log.info({ file: f.label, reason }, 'verify: healed');
      },
      store: { load: () => (st.kvPrune('verify', Date.now() - 30 * 86_400_000), st.kvAll('verify')), save: (k, v, at) => st.kvPut('verify', k, v, at) },
      onChange: (keys) => cat.afterLibraryRemoval(keys),
      audit: st.audit,
      log: (msg, detail) => app.log.info(detail ?? {}, msg),
    });
    app.decorate('verifier', verifier);
    copySwap = new CopySwap({
      lacking: (id, yours) => cat.copiesLacking(id, yours),
      fileFor: async (p) => proven?.fileFor(p),
      releaseOf: async (f) => (await healer.grabbedEntry(f))?.sourceTitle,
      grab: async (f, from, yours, beforeGrab) => {
        const o = await swapSearch(f, yours, { from, beforeGrab });
        return o?.action === 'grabbed';
      },
      drop: (f) => healer.dropFile(f),
      refill: (f, yours) => swapSearch(f, yours),
      audit: (target, ok, detail) => cat.state.audit.add({ actor: 'copy-swap', actorName: 'Get another copy', action: 'copy.swap', target, ok, detail }),
    });
    const swapSearch = async (f: LibFile, yours: string[], swap?: { from: string; beforeGrab: () => Promise<boolean> }) => {
      const inst = arrs.find((a) => a.name === f.app);
      return inst && cat.prefilter.searchAndGrab({ ...(await requestFor(fetchImpl, inst, f, yours)), ...(swap ? { swap } : {}) });
    };
    const healFile = async (f: Parameters<Healer['heal']>[0], reason: string) => {
      await healer.heal(f, reason);
      void cat.jf.refreshLibraries(f.kind === 'radarr' ? 'movie' : 'tv').catch(() => undefined);
      if (f.tmdbId) cat.afterLibraryRemoval([`${f.kind === 'radarr' ? 'movie' : 'tv'}:${f.tmdbId}`]);
      app.log.info({ file: f.label, reason }, 'proven: demoted');
    };
    proven = new ProvenStore(provenConfigFromEnv(), {
      kv: { load: () => (st.kvPrune('proven', Date.now() - 365 * 86_400_000), st.kvAll('proven')), save: (k, v, at) => st.kvPut('proven', k, v, at) },
      listFiles: () => healer.files(),
      decodeCheck: async (f) => {
        if (!(await mountOk())) return 'unknown'; // a dead mount proves nothing about the file
        const r = await verifier.verifyFile(f);
        if (r.status === 'fail' || r.status === 'malware') return 'bad';
        // a pass that only failed open (timeouts, unreadable) confirms nothing
        return r.status === 'pass' && !(r.warnings ?? []).some((w) => /unverified after|timed out/.test(w)) ? 'ok' : 'unknown';
      },
      nntpVerdict: nntpProber
        ? async (f) => {
            if (!(await mountOk())) return 'unknown';
            const g = await healer.grabbedEntry(f);
            const inst = arrs.find((a) => a.name === f.app);
            if (!g || !inst) return 'unknown';
            return (await nntpProber.probe(g, inst))?.verdict ?? 'unknown';
          }
        : undefined,
      demote: healFile,
      streaming: () => cat.anyStreaming(),
      onProven: (f) => void noteLedger(f, true, 'proven'),
      busy: () => prepareGate().busy(),
      onChange: (keys) => cat.afterLibraryRemoval(keys),
      audit: st.audit,
      log: (msg, detail) => app.log.info(detail ?? {}, msg),
    });
    // Ready is only said about a file that passes a short read check (ready-probe.ts); a failing file is healed (next release), not announced
    // byte-level check of each Ready file against its release's PAR2, in the background (integrity.ts): a damaged release is healed,
    // a corrupt cache layer is reported. Its own small NNTP pool, so it never holds the prober's or AltMount's connections.
    const intNntp = nntpCfg ? new NntpClient({ ...nntpCfg, maxConns: Math.max(1, Math.min(4, Number(process.env.NNTP_INTEGRITY_CONNS ?? 2))) }, { log: (msg, detail) => app.log.info(detail ?? {}, msg) }) : null;
    if (intNntp) app.addHook('onClose', async () => intNntp.close());
    const integrity = new IntegrityVerifier(integrityConfigFromEnv(), {
      nntp: intNntp,
      resolve: (p) => healer.localPath(p),
      heal: healFile,
      busy: () => prepareGate().busy(),
      streaming: () => cat.anyStreaming(),
      store: st,
      audit: st.audit,
      log: (msg, detail) => app.log.info(detail ?? {}, msg),
    });
    app.addHook('onClose', async () => integrity.stop());
    app.decorate('integrity', integrity);
    // a file's integrity check waits for its first real play (INTEGRITY_WHEN, integrity.ts)
    cat.onWatched = (jfPath) => void cat.warmer.localPath(jfPath).then((real) => real && integrity.watched(real)).catch(() => undefined);
    // the healer's sweep asks the provider about sampled articles (article-probe.ts) instead of reading through rclone, whose 32 MB+
    // chunk downloads per probed spot starved a play on 9 Dec 2026. Its own 2-connection pool; HEAL_ARTICLES=off = mount reads as before.
    const healNzbDir = (process.env.INTEGRITY_NZB_DIR ?? '/altmount-nzbs').trim();
    if (nntpCfg && healNzbDir && (process.env.HEAL_ARTICLES ?? 'on').toLowerCase() !== 'off') {
      const healNntp = new NntpClient({ ...nntpCfg, maxConns: Math.max(1, Math.min(4, Number(process.env.NNTP_HEAL_CONNS ?? 2))), cmdTimeoutMs: 8_000, connectTimeoutMs: 8_000, retries: 1, retryBaseMs: 300 }, { log: (msg, detail) => app.log.info(detail ?? {}, msg) });
      app.addHook('onClose', async () => healNntp.close());
      const articles = new ArticleProbe({ nzbDir: healNzbDir, src: healNntp });
      healer.attachArticles((local, points) => articles.probe(local, points));
    }
    r8?.setReadyProbe(new ReadyProbe(readyProbeConfigFromEnv(), { instances: arrs, fetchImpl, probe: (p, n, t) => healer.probe(p, n, t), heal: healFile, label: (f) => labels.refuse(f), audit: st.audit, log: (msg, detail) => app.log.info(detail ?? {}, msg), afterOk: (f) => integrity.schedule(f) }));
    cat.proven = proven;
    app.decorate('proven', proven);
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => proven!.start());
    app.addHook('onClose', async () => proven!.stop());
    if (vcfg.mode === 'on') cat.availabilityGate = verifier;
    if (process.env.NODE_ENV !== 'test') app.addHook('onReady', async () => verifier.start());
    app.addHook('onClose', async () => verifier.stop());
    app.decorate('pipelineStats', () => pipelineStats({ instances: arrs, fetchImpl, audit: st.audit, verifier, blocklist: auditor, proven, stuck }));
  }
  // tests and ops scripts reach the watcher etc. as app.round8
  app.decorate('round8', r8);
  app.addHook('onClose', async () => r8?.stop());

  // Images: strictly-parsed sources, signed URLs only (not an open proxy), whitelisted widths, never raw SVG
  app.get<{ Querystring: { src?: string; w?: string; sig?: string; f?: string } }>(API.image, async (req, reply) => {
    const src = req.query.src;
    if (!src || !signer.verify(src, req.query.sig)) return reply.code(403).send({ error: 'unsigned image URL' });
    const forced = req.query.f === 'webp' || req.query.f === 'jpeg' || req.query.f === 'avif' ? req.query.f : undefined;
    const want = { w: req.query.w ? Number(req.query.w) : undefined, format: forced ?? pickFormat(req.headers.accept), webpOk: forced ? forced !== 'avif' || /image\/webp/.test(req.headers.accept ?? '') : /image\/webp/.test(req.headers.accept ?? ''), away: awayFromHome(req, cfg) };
    images.noteRequest(src, want.w, want.format, want.webpOk);
    const img = await images.get(src, want).catch(() => ({ failed: 'upstream-error' as const }));
    // round 9: a failure answers at once (negative-cached server-side) and says why; the client retries once, then
    // draws its procedural art for this title — never a hung <img>
    if ('failed' in img) return reply.code(img.failed === 'missing' || img.failed === 'unsupported' ? 404 : 502).header('Cache-Control', 'no-store').header('x-evsiu-fallback', img.failed).send({ error: `image ${img.failed}`, fallback: 'proc' });
    // a cold miss sends the upstream original (already sized ≥ the asked width) while the AVIF / WebP is made:
    // cached briefly, so the browser picks up the optimized copy on a later visit
    if (img.passthrough) reply.header('x-evsiu-image', 'original');
    // URLs are content-addressed (TMDB path / Jellyfin image tag + width), so they never change
    // poster-smooth: a strong validator per finished variant (source + width + type + size; no body hashing). A browser that lost the picture from its
    // cache (a low-RAM TV drops decoded art and may evict the HTTP entry) revalidates with a 304 of a few hundred bytes instead of the picture again.
    const etag = img.passthrough ? undefined : `"${createHash('sha1').update(`${src}|${req.query.w ?? ''}|${img.contentType}|${img.body.length}`).digest('base64url').slice(0, 22)}"`;
    if (etag && req.headers['if-none-match'] === etag) return reply.code(304).header('ETag', etag).header('Cache-Control', 'public, max-age=31536000, immutable').header('Vary', 'Accept').send();
    if (etag) reply.header('ETag', etag);
    return reply
      .header('Cache-Control', img.passthrough ? 'public, max-age=600' : 'public, max-age=31536000, immutable')
      .header('Vary', 'Accept')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "sandbox; default-src 'none'")
      .type(img.contentType)
      .send(img.body);
  });
  // Sign proxied image URLs in API JSON, then attach BlurHash placeholders once known
  // (big payloads, e.g. the Live guide, come back as the very same string while cached: remember what they signed to, so the
  // regex pass over several MB runs once per snapshot, not once per request)
  const signedBig = new BigMemo<string>();
  const homeArt = new WeakMap<object, string>();
  app.addHook('onSend', async (req, _reply, payload) => {
    if (typeof payload !== 'string' || !req.url.startsWith('/api/') || !payload.includes('/api/img?src=')) return payload;
    const done = signedBig.get(payload);
    if (done !== undefined) return done;
    return signedBig.set(payload, annotateBlurhash(signImageUrls(payload, signer), (src) => images.blurhash(src)));
  });
  // batch 9: once a Home / Movies / Shows answer is on its way, warm the art it shows (hero and first rows first) at the shapes clients asked for lately
  app.addHook('onResponse', async (req, reply) => {
    if (req.method !== 'GET' || reply.statusCode !== 200 || !/^\/api\/home(\/(movie|show))?(\?|$)/.test(req.url)) return;
    const body = homeArt.get(req.raw);
    if (!body) return;
    homeArt.delete(req.raw);
    images.prewarm(imageSrcs(body, 48));
  });
  app.addHook('onSend', async (req, _reply, payload) => {
    if (typeof payload === 'string' && req.method === 'GET' && /^\/api\/home(\/(movie|show))?(\?|$)/.test(req.url)) homeArt.set(req.raw, payload);
    return payload;
  });

  // Media: /api/stream/<play token>/Videos/<item>/... → Jellyfin with the user's token in the Authorization header.
  // The play token is opaque, expires (8 h sliding) and is bound to one item; no session id or Jellyfin token in URLs.
  // security review 2026-10: responses still flowing when their session is revoked (logout, profile deleted, PIN
  // changed, expiry) are cut at once — a direct play is often one long range request
  const flowing = new Map<string, Set<() => void>>();
  catalog.playTokens.onRevokeSession = (sid) => {
    for (const end of flowing.get(sid) ?? []) end();
    flowing.delete(sid);
  };
  const subWindows = new SubWindows({ maxJobs: envNum(process.env, 'SUB_WINDOW_JOBS', 4) });
  const translator = translatorFromEnv(process.env, fetchImpl);
  const translated = translator ? new TranslatedSubs({ translator, maxJobs: envNum(process.env, 'SUB_TRANSLATE_JOBS', 3) }) : null;
  /** a found subtitle file's cues, read once; null when it can't be read (or holds none) */
  const onlineFiles = new Map<string, Promise<Cue[] | null>>();
  const onlineCues = (path: string): Promise<Cue[] | null> => {
    const had = onlineFiles.get(path);
    if (had) return had;
    const p = import('node:fs/promises').then((fs) => fs.readFile(path, 'utf8')).then((t) => parseSubtitleText(t), () => []).then((c) => (c.length ? c : null));
    onlineFiles.set(path, p);
    while (onlineFiles.size > 50) onlineFiles.delete(onlineFiles.keys().next().value as string);
    void p.then((c) => c === null && onlineFiles.delete(path));
    return p;
  };
  /** window `win` in the language being heard: from the subtitle sites when they have it (waited for once a play, a few seconds), else from the
   *  sound, which is listened to meanwhile. The first lines made from the sound say so, on every device. null: not there yet */
  const heardCues = async (pt: PlayToken, win: number, ms: number): Promise<{ cues: Cue[] } | null> => {
    const { file, spec, code, lang } = pt.sound!;
    const sr = catalog?.subRequests;
    const listening = catalog?.speech?.window(file, spec, lang, win, ms) ?? Promise.resolve(null);
    if (sr?.enabled) {
      if (sr.status(pt.itemId, code).status !== 'ready') await catalog!.requestSubtitle(pt.itemId, code).catch((e: Error) => app.log.warn({ lang: code, why: e.message }, 'subtitle search not started'));
      if (!pt.soundWaited) await sr.settled(pt.itemId, code, 8000);
      pt.soundWaited = true;
      const path = sr.pathOf(pt.itemId, code);
      const found = path ? await onlineCues(path) : null;
      if (found) return { cues: windowCues(found, win) };
    }
    const cues = await listening;
    if (!cues?.length || pt.soundSaid) return cues && { cues };
    pt.soundSaid = true;
    return { cues: cues.map((c, i) => (i ? c : { ...c, text: `${c.text}\n(made from the sound, may be wrong)` })) };
  };
  const audioSidecar = new AudioSidecar({ cacheDir: cfg.cacheDir, maxJobs: envNum(process.env, 'AUDIO_SIDECAR_JOBS', 4), readRate: envNum(process.env, 'AUDIO_SIDECAR_READRATE', 4) });
  app.addHook('onClose', async () => audioSidecar.close());
  // a Play's picked language starts at its position with the Play (audiohls.ts prestart); the player's own requests then join that job
  catalog.audioPrestart = (tok, rend, m, startSec) => {
    if (!rend.map) return;
    const key = `${tok}-${rend.index}`;
    audioSidecar.layout(key, rend.out ?? m.channels ?? 2, { srcChannels: rend.channels, codec: m.codec, timeMap: rend.timeMap, copy: rend.copy, bits: rend.bits });
    audioSidecar.prestart(key, rend.file ?? m.file, rend.map, segmentOf(startSec));
  };
  const HLS_TYPE = 'application/vnd.apple.mpegurl';
  // the player says that it can change quality by itself (web/src/player/ladder.ts); one that doesn't keeps the single one it had
  const ladderMbps = (pt: PlayToken) => (typeof pt.ladder === 'number' ? pt.ladder : undefined);
  const wantsLadder = (req: FastifyRequest, pt: PlayToken) => !!pt.ladder && (req.query as Record<string, string> | undefined)?.ladder === '1';
  // the picture's presentation delay (its init's edit list), which the sidecar's sound is placed on. Players load the video's
  // init first; if an audio segment is asked for before it, it is fetched here (or waited for, up to 4 s). MPEG-TS video
  // (Safari's H.264 path) has no edit lists: 0 at once.
  const videoShiftOf = async (pt: NonNullable<ReturnType<typeof catalog.playTokens.get>>, s: NonNullable<ReturnType<typeof catalog.sessions.get>>): Promise<number> => {
    for (let i = 0; i < 40 && !pt.av?.edits && pt.av?.kind !== 'ts'; i++) {
      if (pt.av?.initUrl) {
        const ir = await fetchImpl(pt.av.initUrl, { headers: { Authorization: catalog.jf.authHeader(s.token) }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
        if (ir?.ok) pt.av.edits = trackEdits(Buffer.from(await ir.arrayBuffer())) ?? undefined;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return pt.av?.edits?.find((e) => e.handler === 'vide')?.shiftSec ?? 0;
  };
  const evsiuAudio = async (req: FastifyRequest<{ Params: { tok: string; '*': string } }>, reply: FastifyReply, pt: NonNullable<ReturnType<typeof catalog.playTokens.get>>, s: NonNullable<ReturnType<typeof catalog.sessions.get>>, rest: string) => {
    const m = pt.multi;
    if (!m) return reply.code(410).send({ error: 'Stream link expired' });
    catalog.streamActive(s, pt.playSessionId);
    const tok = req.params.tok;
    const base = `${API.stream}/${tok}`;
    if (rest === 'evsiu/master.m3u8') {
      let up: Response;
      try {
        up = await fetchImpl(`${cfg.jellyfinUrl}${m.jfPath}?${m.jfQuery}`, { headers: { Authorization: catalog.jf.authHeader(s.token) }, signal: AbortSignal.timeout(45_000) });
      } catch {
        return reply.code(504).send({ error: 'The server didn’t answer for this part of the video', code: 'upstream_timeout' });
      }
      if (!up.ok) return reply.code(up.status).send({ error: 'Jellyfin refused the stream' });
      const dir = m.jfPath.slice(0, m.jfPath.lastIndexOf('/') + 1);
      const list = await up.text();
      const text = withAudioRenditions(wantsLadder(req, pt) ? withLadder(keepCopyVariants(list), ladderMbps(pt)) : list, m.renditions, m.selected, (rel) => `${base}${dir}${rel}`, (i) => `${base}/evsiu/a/${i}.m3u8`, CODEC_STRING[m.codec ?? 'aac'], m.channels ?? 2);
      if (!text) return reply.code(502).send({ error: 'Unexpected stream playlist' });
      return reply.header('content-type', HLS_TYPE).header('cache-control', 'no-store').send(text);
    }
    const pl = /^evsiu\/a\/(\d+)\.m3u8$/.exec(rest);
    const sg = /^evsiu\/a\/(\d+)\/(init\.mp4|(\d+)\.m4s)$/.exec(rest);
    const idx = Number((pl ?? sg)?.[1]);
    if (!(pl ?? sg) || !m.renditions.some((r) => r.index === idx)) return reply.code(404).send({ error: 'No such audio track' });
    if (pl) return reply.header('content-type', HLS_TYPE).header('cache-control', 'no-store').send(audioPlaylist(m.durationSec, `${base}/evsiu/a/${idx}`));
    const seg = sg![2] === 'init.mp4' ? 'init' : Number(sg![3]);
    // ?ahead=1: the Audio panel is open and the player fetches the next pieces of a warmed language into its memory, so a pick
    // plays from there with no network wait (shared/audio-warm.ts). Not the playhead, and never a job of its own.
    const ahead = seg !== 'init' && (req.query as Record<string, string> | undefined)?.ahead === '1';
    if (seg !== 'init' && !ahead) catalog.warmer.requestAt(pt.playSessionId, seg * SEG_SEC);
    if (seg !== 'init' && seg >= Math.ceil(m.durationSec / SEG_SEC)) return reply.code(404).send({ error: 'Past the end' });
    const rend = m.renditions.find((r) => r.index === idx);
    // only a track found inside the file can be made here: Jellyfin's own number would name another stream (external files shift it)
    if (!rend?.map) return reply.code(404).send({ error: 'No such audio track' });
    audioSidecar.layout(`${tok}-${idx}`, rend.out ?? m.channels ?? 2, { srcChannels: rend.channels, codec: m.codec, timeMap: rend.timeMap, copy: rend.copy, bits: rend.bits });
    // ?warm=1: start this language at the playhead ahead of a possible switch (the Fire TV's Audio panel); answers at once
    if (seg !== 'init' && (req.query as Record<string, string> | undefined)?.warm === '1') {
      const started = await audioSidecar.warm(`${tok}-${idx}`, rend.file ?? m.file, rend.map, seg).catch(() => false);
      return reply.code(204).header('x-evsiu-warm', started ? 'started' : 'skipped').send();
    }
    // the file's own stream ('a:N'), never Jellyfin's Index (external subtitle files shift it)
    // the player dropped this request (a seek, a track switch): stop waiting for it, so it never holds or restarts the new position's job
    const gone = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableEnded) gone.abort();
    });
    // the picture's delay is looked up beside the segment's job, never before it starts (it waits for the picture's first piece)
    const buf = await audioSidecar.read(`${tok}-${idx}`, rend.file ?? m.file, rend.map, seg, seg === 'init' ? 0 : videoShiftOf(pt, s).catch(() => 0), gone.signal, ahead);
    if (gone.signal.aborted) return reply;
    if (!buf && ahead) return reply.code(204).send();
    if (!buf) return reply.code(504).send({ error: 'The audio track isn’t ready', code: 'audio_timeout' });
    return reply.header('content-type', 'audio/mp4').header('cache-control', 'private, max-age=300').header('content-length', String(buf.length)).send(buf);
  };
  const proxy = async (req: FastifyRequest<{ Params: { tok: string; '*': string } }>, reply: FastifyReply) => {
    const pt = catalog.playTokens.get(req.params.tok, true);
    const s = pt ? catalog.sessions.get(pt.sid) : undefined;
    if (!pt || !s) return reply.code(401).send({ error: 'Stream link expired' });
    if (tunnel(req) && cfg.tunnelStreaming === 'block') return reply.code(403).send({ error: 'No video through the Cloudflare tunnel' });
    const rest = req.params['*'];
    // (the player's word to us, playback/ladder.ts: nothing Jellyfin should copy into its lists)
    const qs = (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '').replace(/([?&])ladder=1(&|$)/, (_m, a: string, b: string) => (b ? a : ''));
    // the bar rests on a spot, the skip hasn't happened yet: the film is read there ahead of it (shared/seek-aim.ts); answered at once
    if (rest === 'evsiu/aim') {
      const sec = Number((req.query as Record<string, string> | undefined)?.sec);
      if (!Number.isFinite(sec) || sec < 0) return reply.code(400).send({ error: 'Bad position' });
      void catalog.warmer.aim(pt.playSessionId, sec);
      return reply.code(204).header('cache-control', 'no-store').send();
    }
    // fast text subtitles (server/src/playback/subwindow.ts): one window of cues read from the file at the playback position
    const sw = /^evsiu\/s\/(\d+)\/(\d+)\.(vtt|sup)$/.exec(rest);
    if (sw) {
      const spec = pt.subs?.map[Number(sw[1])];
      if (!pt.subs || !spec) return reply.code(404).send({ error: 'No such subtitle track' });
      catalog.streamActive(s, pt.playSessionId);
      // the player jumped away and dropped the request: the read stops too
      const gone = new AbortController();
      reply.raw.once('close', () => {
        if (!reply.raw.writableEnded) gone.abort();
      });
      if (sw[3] === 'sup') {
        const sup = await subWindows.readSup(pt.subs.file, spec, Number(sw[2]), gone.signal);
        if (gone.signal.aborted) return reply;
        if (sup === null) return reply.code(504).send({ error: 'The subtitles aren’t ready', code: 'subs_timeout' });
        return reply.header('content-type', 'application/octet-stream').header('cache-control', 'private, max-age=600').send(sup);
      }
      const vtt = await subWindows.read(pt.subs.file, spec, Number(sw[2]), gone.signal);
      if (gone.signal.aborted) return reply;
      if (vtt === null) return reply.code(504).send({ error: 'The subtitles aren’t ready', code: 'subs_timeout' });
      return reply.header('content-type', 'text/vtt; charset=utf-8').header('cache-control', 'private, max-age=600').send(vtt);
    }
    // translated subtitles (server/src/playback/subtranslate.ts): a window at the playback position, or the whole track (native players)
    const tw = /^evsiu\/t\/(\d+)(?:\/(\d+))?\.vtt$/.exec(rest);
    if (tw) {
      const tr = pt.trans;
      const to = tr?.lang[Number(tw[1])];
      if (!tr || !to || !translated) return reply.code(404).send({ error: 'No such subtitle track' });
      catalog.streamActive(s, pt.playSessionId);
      const key = `${pt.itemId}|${tr.from}`;
      const subs = pt.subs;
      // the track's own URL is the BFF's stream proxy path: the whole track is read from Jellyfin directly
      const urlSrc: CueSource | null = tr.url
        ? {
            kind: 'url',
            fetchText: async () => {
              const path = tr.url!.slice(tr.url!.indexOf(req.params.tok) + req.params.tok.length + 1);
              const q = path.indexOf('?');
              // the same guard as the proxy: only this play's item, no smuggled segments
              const up = streamUpstreamUrl(cfg.jellyfinUrl, q < 0 ? path : path.slice(0, q), q < 0 ? '' : path.slice(q), pt.itemId);
              if (!up) return null;
              const r = await fetchImpl(up, { headers: { Authorization: catalog.jf.authHeader(s.token) }, signal: AbortSignal.timeout(300_000) }).catch(() => null);
              return r?.ok ? r.text() : null;
            },
          }
        : null;
      const fileSrc: CueSource | null = tr.path ? { kind: 'file', path: tr.path } : null;
      // windows: read at the playback position (an embedded track) or cut from the whole file; a whole track (native players): the file or Jellyfin's track
      const src: CueSource | null = tr.from === SOUND_INDEX ? (pt.sound ? { kind: 'window', read: async (w) => { const h = await heardCues(pt, w, 18_000); return h && vttOf(h.cues); } } : null) : tr.spec && subs ? { kind: 'window', read: (w) => subWindows.read(subs.file, tr.spec!, w) } : (fileSrc ?? urlSrc);
      const wholeSrc = fileSrc ?? urlSrc;
      if (!src) return reply.code(404).send({ error: 'No such subtitle track' });
      const win = tw[2] === undefined ? null : Number(tw[2]);
      let vtt: string | null;
      try {
        vtt = win === null ? (wholeSrc ? await translated.track(key, wholeSrc, to, tr.fromLang) : null) : await translated.window(key, src, to, win, tr.fromLang);
      } catch (e) {
        // the translator is down or gave the text back as it was: said as it is, the old language is never shown under this one's name
        req.log.warn({ from: tr.fromLang, to, why: (e as Error).message }, 'subtitle translation failed');
        return reply.code(502).send({ error: 'These subtitles couldn’t be translated', code: 'subs_translate_failed' });
      }
      if (win !== null && vtt !== null) translated.ahead(key, src, to, win, 2, tr.fromLang);
      if (vtt === null) return reply.code(504).send({ error: 'The subtitles aren’t ready', code: 'subs_timeout' });
      return reply.header('content-type', 'text/vtt; charset=utf-8').header('cache-control', 'private, max-age=600').send(vtt);
    }
    // subtitles looked for while the title plays (shared/subs/online.ts): the first lines wait for the search, then come from the found file
    const fw = /^evsiu\/f\/([a-z]{2})\/(\d+)\.vtt$/.exec(rest);
    if (fw) {
      const lang = fw[1]!;
      if (pt.sound?.code === lang) {
        catalog.streamActive(s, pt.playSessionId);
        const h = await heardCues(pt, Number(fw[2]), 18_000);
        if (h) return reply.header('content-type', 'text/vtt; charset=utf-8').header('cache-control', 'private, max-age=600').send(vttOf(h.cues));
        if (!catalog.speech?.usable && catalog.subRequests?.status(pt.itemId, lang).status !== 'working') return reply.code(404).send({ error: 'No subtitle site has these', code: 'subs_none' });
        return reply.code(504).send({ error: 'The subtitles aren’t ready', code: 'subs_timeout' });
      }
      const sr = catalog.subRequests;
      if (!sr?.enabled) return reply.code(404).send({ error: 'No such subtitle track' });
      catalog.streamActive(s, pt.playSessionId);
      if (sr.status(pt.itemId, lang).status !== 'ready') await catalog.requestSubtitle(pt.itemId, lang).catch((e: Error) => req.log.warn({ lang, why: e.message }, 'subtitle search not started'));
      const st = await sr.settled(pt.itemId, lang, 20_000);
      const path = sr.pathOf(pt.itemId, lang) ?? (await catalog.subtitleFileOf(pt.itemId, lang).catch(() => undefined));
      const cues = path ? await onlineCues(path) : null;
      if (cues) return reply.header('content-type', 'text/vtt; charset=utf-8').header('cache-control', 'private, max-age=600').send(vttOf(windowCues(cues, Number(fw[2]))));
      if (st.status === 'failed' && !st.down) return reply.code(404).send({ error: 'No subtitle site has these', code: 'subs_none' });
      return reply.code(504).send({ error: 'The subtitles aren’t ready', code: 'subs_timeout' });
    }
    // gapless audio languages (server/src/playback/audiohls.ts): the master playlist and the per-language audio renditions
    if (rest.startsWith('evsiu/')) return evsiuAudio(req, reply, pt, s, rest);
    // security review 2026-10: no encoded dot segments / backslashes / query smuggled into the path — the normalized
    // upstream URL must stay under /Videos/<this token's item>/ (else any Jellyfin GET with the viewer's token)
    const url = streamUpstreamUrl(cfg.jellyfinUrl, rest, qs, pt.itemId);
    if (!url) return reply.code(400).send({ error: 'path not allowed' });
    // the client has reached the media itself: a transcode prestart (init segment + segment 0) stands down
    catalog.prestart.noteClient(pt.playSessionId, rest);
    // a resume: the init segment waits until the prestart has asked for the resume segment (ffmpeg starts there, not at 0:00)
    await catalog.prestart.holdInit(pt.playSessionId, rest);
    // a stream that is pulling bytes counts as a screen, whether or not its player sends progress reports
    catalog.streamActive(s, pt.playSessionId);
    const end = () => reply.raw.destroy();
    const set = flowing.get(pt.sid) ?? new Set<() => void>();
    set.add(end);
    flowing.set(pt.sid, set);
    reply.raw.on('close', () => {
      set.delete(end);
      if (!set.size && flowing.get(pt.sid) === set) flowing.delete(pt.sid);
    });
    let touched = Date.now();
    const keepActive = () => {
      if (Date.now() - touched < 30_000) return;
      touched = Date.now();
      catalog.streamActive(s, pt.playSessionId);
    };
    // a direct play is often ONE request for the whole film, logged once at its start: the check before a deploy looks for stream lines of the
    // last two minutes, so an open one (paused too) says so every minute. Reports alone don't tell: the Zidoo sent none on 22 Dec
    if (req.method === 'GET' && /\/stream(\?|$)/.test(rest + qs)) {
      const open = setInterval(() => req.log.info('still open: /api/stream/'), 60_000);
      open.unref();
      reply.raw.once('close', () => clearInterval(open));
    }
    // direct play: where in the file the player's read is, for the read-ahead (Warmer.took). Only a response that has carried 16 MB counts:
    // the short reads of a file's index (its end) are not where the picture is
    let tookAt = 0;
    const took = (from: number, bytes: number) => {
      if (bytes < 16 * 1024 * 1024 || Date.now() - tookAt < 2000) return;
      tookAt = Date.now();
      catalog.warmer.took(pt.playSessionId, from + bytes);
    };
    // RAM head store: a direct-play range starting in the head (or the tail) is answered from tmpfs, the rest spliced
    // from Jellyfin in the same response
    const he = pt.head && req.method === 'GET' && /\/stream(\?|$)/.test(rest + qs) ? catalog.heads?.byId(pt.head) : undefined;
    if (he) {
      const r = parseRange(req.headers.range, he.sizeBytes);
      const up = async (from: number, to: number) => {
        const res = await fetchImpl(url, { headers: { Authorization: catalog.jf.authHeader(s.token), Range: `bytes=${from}-${to}` } });
        return res.ok && res.body ? Readable.fromWeb(res.body as import('node:stream/web').ReadableStream) : null;
      };
      const served = r ? catalog.heads!.serve(he, r, up) : null;
      if (served) {
        const started = Date.now();
        let bytes = 0;
        let counted = false;
        const count = () => {
          if (counted) return;
          counted = true;
          pt.est.add(bytes, Date.now() - started);
          (s.throughput ??= new ThroughputEstimator()).add(bytes, Date.now() - started);
        };
        served.body.on('data', (c: Buffer) => {
          bytes += c.length;
          keepActive();
          took(served.start, bytes);
        });
        served.body.on('end', count);
        reply.raw.on('close', () => {
          count();
          if (!served.body.destroyed) served.body.destroy();
        });
        return reply
          .code(206)
          .header('content-type', he.contentType)
          .header('accept-ranges', 'bytes')
          .header('content-range', `bytes ${served.start}-${served.end}/${he.sizeBytes}`)
          .header('content-length', String(served.end - served.start + 1))
          .header('x-evsiu-head', `ram;${served.fromRam}`)
          .send(served.body);
      }
    }
    const headers: Record<string, string> = { Authorization: catalog.jf.authHeader(s.token) };
    if (typeof req.headers.range === 'string' && /^bytes=[\d,\s-]+$/.test(req.headers.range)) headers.Range = req.headers.range;
    // Small first, then large: a cold direct play opens with `Range: bytes=0-`. Asking Jellyfin (→ rclone → NzbDav)
    // for the whole file makes the mount start a whole-file read; asking for the first 2 MB first gets the container
    // header and first frames back after one small chunk. The rest is requested once half of that has arrived, so it
    // is already flowing when the first part ends. The browser still sees one 206 for the whole file.
    const N = cfg.firstRangeBytes;
    const split = N > 0 && req.method === 'GET' && /^bytes=0-$/.test(req.headers.range ?? '') && /\/stream(\?|$)/.test(rest + qs);
    // HLS playlists / segments: Jellyfin answers within seconds or its transcode is dead (a removed file, FFmpeg 254).
    // Give up after 45 s with a 504 instead of holding the player's request for undici's 5-minute header timeout.
    const isHls = /\/(hls1?|master|main)[/.]|\.m3u8|\.(mp4|ts|m4s)$/.test(rest) && !/\/stream(\.\w+)?$/.test(rest);
    // a far-away video piece is a jump: the warmer hears it before Jellyfin starts on it, not when the player reports later
    // (Jellyfin puts the piece's start time in runtimeTicks)
    if (req.method === 'GET' && /\/hls1\/main\/\d+\.mp4$/.test(rest)) {
      const ticks = Number(/[?&]runtimeTicks=(\d+)/i.exec(qs)?.[1]);
      if (Number.isFinite(ticks) && ticks > 0) catalog.warmer.requestAt(pt.playSessionId, ticks / 1e7, true);
    }
    // a jump within this play (not its first piece): see jumpStuckMs
    const pieceNo = req.method === 'GET' ? Number(/\/hls1\/main\/(\d+)\.mp4$/.exec(rest)?.[1] ?? NaN) : NaN;
    let jumpStuck: AbortController | undefined;
    if (Number.isFinite(pieceNo)) {
      const av = (pt.av ??= {});
      const last = av.lastPiece;
      av.lastPiece = pieceNo;
      if (jumpStuckMs() > 0 && last !== undefined && (pieceNo < last || pieceNo - last > JUMP_PIECES)) jumpStuck = new AbortController();
    }
    // a converted film in several qualities, each a conversion of its own (playback/ladder.ts)
    if (pt.ladder && req.method === 'GET') {
      if (Number.isFinite(pieceNo)) await catalog.ladder.piece(pt.playSessionId, sessionOf(qs), s.token);
      else if (/\/hls1\/main\/-1\.mp4$/.test(rest)) await catalog.ladder.opening(pt.playSessionId, sessionOf(qs));
    }
    const started0 = Date.now();
    // The player left (a jump aborts the piece it was loading, a stop ends the file): stop asking Jellyfin at once. Before,
    // a piece the player dropped while Jellyfin was still making it stayed open until the 45 s timeout (its 'close'
    // listener was added too late to fire), and Jellyfin kept serving it into a socket nobody read (14 Dec 01:01Z,
    // Spider-Man jump to 6300: piece 941 "finished serving" 42 s after the player dropped it; the jump's piece waited 40 s).
    const gone = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) gone.abort();
    });
    let upstream: Response;
    const stuckTimer = jumpStuck ? setTimeout(() => jumpStuck!.abort(), jumpStuckMs()) : undefined;
    try {
      const timeout = AbortSignal.timeout(45_000);
      const signal = isHls ? AbortSignal.any(jumpStuck ? [timeout, jumpStuck.signal, gone.signal] : [timeout, gone.signal]) : gone.signal;
      upstream = await fetchImpl(url, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers: split ? { ...headers, Range: `bytes=0-${N - 1}` } : headers, signal });
    } catch (e) {
      // the player left before Jellyfin answered: nothing to send, and nothing is wrong upstream
      if (gone.signal.aborted) return reply.code(499).send();
      if (jumpStuck?.signal.aborted) {
        req.log.warn({ piece: pieceNo, waitedMs: Date.now() - started0 }, 'jump stuck in Jellyfin: the player starts a fresh play here');
        return reply.code(410).send({ error: 'This part of the video is stuck; starting it again', code: 'jump_stuck' });
      }
      req.log.warn({ err: (e as Error).name }, 'stream upstream unreachable');
      // a stalled playlist/segment usually means a file whose Usenet copy has holes: have the healer look right away
      if (isHls) (app as unknown as { healer?: Healer }).healer?.kick();
      return reply.code(504).send({ error: 'The server didn’t answer for this part of the video', code: 'upstream_timeout' });
    } finally {
      clearTimeout(stuckTimer);
    }
    if (req.method === 'GET' && /\/hls1\/main\/-?\d+\.ts$/.test(rest)) (pt.av ??= {}).kind = 'ts';
    // Jellyfin's fMP4 HLS pieces. A/V sync: every track's edit list (video B-frame delay, AAC priming) is baked into the
    // fragment times and dropped, so MSE (which ignores edit lists) and AVPlayer / Media3 (which apply them) all present sound
    // and picture together (fmp4.ts). Gapless audio: the picture goes out alone (its audio is cut; the BFF serves the languages).
    const piece = upstream.ok && req.method === 'GET' ? /\/hls1\/main\/(-?\d+)\.mp4$/.exec(rest) : null;
    if (piece) {
      try {
        const av = (pt.av ??= {});
        av.kind = 'fmp4';
        const initUrl = url.replace(/\/hls1\/main\/-?\d+\.mp4/, '/hls1/main/-1.mp4');
        av.initUrl = initUrl;
        const known = () => !!av.edits && (!pt.multi || !!pt.multi.audioIds);
        const learn = (init: Buffer) => {
          av.edits = trackEdits(init) ?? undefined;
          if (pt.multi) pt.multi.audioIds = audioIdsOfInit(init) ?? undefined;
          if (known()) for (const f of av.onLearn?.splice(0) ?? []) f();
        };
        let out: Buffer | null = null;
        let raw0: Buffer | null = null;
        if (piece[1] !== '-1') {
          // The first piece of a play arrives beside the player's own init request. Never ask Jellyfin for the init a second
          // time while that one is still being made: on a cold title the two -1 requests plus the piece raced in Jellyfin and
          // the player's init never came back (13 Dec 04:24Z, Wildwood: stalled 17 s, fine on the retry). Wait a moment for the
          // player's init to teach us the layout; if it doesn't, take the buffered path, which asks for the init only after
          // the whole piece is here (the order that always worked).
          if (!known()) await new Promise<void>((res) => {
            const t = setTimeout(res, PIECE_INIT_WAIT_MS);
            (av.onLearn ??= []).push(() => (clearTimeout(t), res()));
          });
          // Send the piece as it arrives (fmp4.ts FragmentRewriter): a 4K piece is 20-60 MB and the player can start on its
          // first frames long before the last byte is here. Anything not understood before the first byte goes out takes the
          // buffered path below; a piece that turns odd half-way is cut, and this play's later pieces go buffered.
          const opts = pt.multi ? (pt.multi.audioIds ? { audioIds: pt.multi.audioIds } : null) : { shift: av.edits ? alignToVideo(av.edits) : new Map<number, number>() };
          if (known() && opts && !av.noStream && upstream.body && process.env.STREAM_PIECES !== 'off') {
            const streamed = await streamPiece(upstream, opts);
            if (streamed.body) {
              const body = streamed.body;
              let done = false;
              const finish = (err?: Error & { code?: string }) => {
                if (done) return;
                done = true;
                if (!err) pt.est.add(streamed.rw.out, Math.max(1, Date.now() - started0));
                else if (err.code === 'PIECE_LAYOUT') {
                  av.noStream = true;
                  req.log.warn({ piece: piece[1], sent: streamed.rw.out }, 'piece stream: layout changed half-way, later pieces buffered');
                } else req.log.warn({ piece: piece[1], sent: streamed.rw.out, err: err.message }, 'piece stream cut');
              };
              body.on('end', () => finish());
              body.on('error', finish);
              reply.raw.on('close', () => {
                if (!body.destroyed) body.destroy();
              });
              return reply.code(200).header('content-type', 'video/mp4').header('cache-control', upstream.headers.get('cache-control') ?? 'private, max-age=300').send(body);
            }
            raw0 = streamed.raw ?? null;
          }
        }
        const raw = raw0 ?? Buffer.from(await upstream.arrayBuffer());
        if (piece[1] === '-1') {
          learn(raw);
          const base = pt.multi ? stripAudioInit(raw) : raw;
          out = base && (av.edits ? dropEdits(base) : base);
        } else {
          if (!known()) {
            const ir = await fetchImpl(initUrl, { headers }).catch(() => null);
            if (ir?.ok) learn(Buffer.from(await ir.arrayBuffer()));
          }
          if (pt.multi) out = pt.multi.audioIds ? stripAudioSegment(raw, pt.multi.audioIds) : null;
          else {
            const shifts = av.edits ? alignToVideo(av.edits) : new Map<number, number>();
            out = shifts.size ? shiftTracks(raw, shifts) : raw;
            if (!out) {
              req.log.warn({ piece: piece[1] }, 'a/v sync: fragment times not understood, served as is');
              out = raw;
            }
          }
        }
        if (!out) return reply.code(502).send({ error: 'Unexpected video segment layout', code: 'segment_layout' });
        pt.est.add(out.length, Math.max(1, Date.now() - started0));
        return reply.code(200).header('content-type', 'video/mp4').header('cache-control', upstream.headers.get('cache-control') ?? 'private, max-age=300').header('content-length', String(out.length)).send(out);
      } catch (e) {
        // the player dropped the piece while it was still arriving (a jump): stop, nothing is wrong upstream
        if (gone.signal.aborted) return reply.code(499).send();
        throw e;
      }
    }
    // Jellyfin's own master (a single-audio title): never offer a re-encode next to the copied picture (playback/copyvariant.ts)
    if (upstream.ok && req.method === 'GET' && /(^|\/)master\.m3u8$/i.test(rest)) {
      const one = keepCopyVariants(await upstream.text());
      const text = wantsLadder(req, pt) ? withLadder(one, ladderMbps(pt)) : one;
      return reply.code(200).header('content-type', upstream.headers.get('content-type') ?? HLS_TYPE).header('cache-control', 'no-store').send(text);
    }
    const total = split && upstream.status === 206 ? Number((upstream.headers.get('content-range') ?? '').split('/')[1]) : NaN;
    // (a file no larger than the first range, or an unknown size: the first answer is the whole answer)
    reply.code(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified']) {
      const v = upstream.headers.get(h);
      if (v) reply.header(h, v);
    }
    if (!upstream.body || req.method === 'HEAD') return reply.send();
    let source: Readable = Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream);
    if (split && upstream.status === 206 && Number.isFinite(total) && total > N) {
      reply.header('content-range', `bytes 0-${total - 1}/${total}`).header('content-length', String(total)).header('x-evsiu-first-range', String(N));
      const first = source;
      let second: Promise<Response> | null = null;
      const startSecond = () => (second ??= fetchImpl(url, { headers: { ...headers, Range: `bytes=${N}-` } }));
      source = Readable.from(
        (async function* () {
          let got = 0;
          let r2: Response | undefined;
          try {
            for await (const c of first) {
              got += (c as Buffer).length;
              if (got >= N / 2) void startSecond();
              yield c as Buffer;
            }
            r2 = await startSecond();
            if (r2.status !== 206 || !r2.body || !(r2.headers.get('content-range') ?? '').startsWith(`bytes ${N}-`)) throw new Error(`upstream refused the second range (${r2.status})`);
            yield* Readable.fromWeb(r2.body as import('node:stream/web').ReadableStream);
          } finally {
            // the player went away (seek / stop) before or while the second range flowed: stop pulling it from Jellyfin
            const pending = second as Promise<Response> | null;
            if (pending && !r2?.body?.locked) void pending.then((r) => r.body?.cancel().catch(() => {})).catch(() => {});
          }
        })(),
        { objectMode: false },
      );
    }
    // client-link throughput for this play: bytes delivered per wall-clock second, counted for completed AND
    // aborted transfers (a seek cancels a range request half-way; those bytes still measure the link)
    const started = Date.now();
    let bytes = 0;
    let counted = false;
    const count = () => {
      if (counted || isList) return;
      counted = true;
      pt.est.add(bytes, Date.now() - started);
      (s.throughput ??= new ThroughputEstimator()).add(bytes, Date.now() - started);
    };
    const body = source;
    // a playlist is compressed on its way out: its size here says nothing about the link
    const isList = /mpegurl/i.test(upstream.headers.get('content-type') ?? '');
    const from = /\/stream(\?|$)/.test(rest + qs) ? Number(/^bytes (\d+)-/.exec(upstream.headers.get('content-range') ?? 'bytes 0-')?.[1] ?? NaN) : NaN;
    body.on('data', (c: Buffer) => {
      bytes += c.length;
      keepActive();
      if (Number.isFinite(from)) took(from, bytes);
    });
    body.on('end', count);
    body.on('close', count);
    // the player abandoned the range (seek / stop): count what arrived and stop pulling from Jellyfin
    reply.raw.on('close', () => {
      count();
      if (!body.destroyed) body.destroy();
    });
    return reply.send(body);
  };
  // Google Cast receivers load HLS with XHR from Google's receiver origin: answer CORS for /api/stream/* to those origins
  // (the play token in the path is the only credential; no cookies). CAST_CORS=off disables, CAST_CORS_ORIGINS adds.
  const castOrigins = (process.env.CAST_CORS_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const castCors = process.env.CAST_CORS !== 'off';
  app.addHook('onRequest', async (req, reply) => {
    const o = req.headers.origin;
    if (!castCors || !o || !req.url.startsWith('/api/stream/') || !(castReceiverOrigin(o) || castOrigins.includes(o))) return;
    reply.header('Access-Control-Allow-Origin', o).header('Vary', 'Origin').header('Access-Control-Allow-Headers', 'range, content-type').header('Access-Control-Expose-Headers', 'content-range, accept-ranges, content-length');
    if (req.method === 'OPTIONS') return reply.code(204).header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS').send();
  });
  // live TV direct path (server/src/live/livehls.ts): the channel's own HLS, relayed and rewritten, no Jellyfin transcode
  const segCache = new SegmentCache(async (u) => {
    const tu = allowedUpstream(u);
    if (!tu) return null;
    const r = await egress(tu, { headers: { 'user-agent': 'Mozilla/5.0 (evsiu-cinema live relay)', accept: '*/*', ...catalog.liveHeaders?.(tu.toString()) }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    const want = expectedLength(r.headers);
    if (want > 0 && buf.length !== want) return null; // a truncated body must never be cached or served
    return { buf, type: mediaContentType(tu.pathname, r.headers.get('content-type')) ?? 'video/mp2t' };
  });
  // the last good rewritten playlist per (play token, playlist URL): a channel's origin now and then answers a poll with nothing, a 5xx or a
  // timeout; the player is handed the previous playlist (up to 90 s old) instead of an error, so a blip costs it nothing it has not already buffered
  const lastGood = new Map<string, { text: string; at: number }>();
  const serveStale = (reply: FastifyReply, key: string): boolean => {
    const g = lastGood.get(key);
    if (!g || Date.now() - g.at > 90_000) return false;
    void reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'no-store').header('x-evsiu-stale', '1').send(g.text);
    return true;
  };
  // cable-style feeds: SCTE-35 inside the TS segments (read only for plays whose client asked for ad covering: `?ads=1` on the playlist link)
  const adTrack = new AdTracker((u) => segCache.get(u).then((h) => (h ? new Uint8Array(h.buf) : null)));
  // feeds that carry no signalling at all (CNN: ads stitched upstream): the break is read from the picture, conservatively (server/src/ads/breakdetect.ts; BREAK_DETECT=off disables)
  // every declared span is logged with three pictures for review, and labelled false positives switch a feed off (server/src/ads/breaklog.ts; BREAK_LOG=off keeps only the detector)
  const breakProfiles = enabledProfiles();
  const breakLog = breakLogEnabled() && breakProfiles.length ? new BreakLog(logConfigFromEnv(dirname(cfg.stateFile)), undefined, Date.now, (m) => app.log.warn(m)) : undefined;
  const breakDetect = new BreakDetector((u) => segCache.get(u).then((h) => (h ? new Uint8Array(h.buf) : null)), undefined, breakProfiles, Date.now, breakLog);
  if (breakLog) {
    registerBreakRoutes(app, breakLog, { adminSession: r5.adminSession, feeds: () => breakProfiles.map((p) => p.id) });
    app.decorate('breakLog', breakLog);
  }
  const adsWanted = new Set<string>();
  const liveUpgrade = new Map<string, { ok: number; at: number; busy: boolean }>();
  // ---- live start-up (server/src/live/livestart.ts): a channel is resolved server-side in one pass (playlist -> start rendition -> first segment, which
  //      lands in the segment cache), candidates race with fail-fast, the stream that delivered last time starts first, and a prewarm can
  //      resolve a channel before the press. The player still gets every rendition: nothing here lowers the picture.
  const ownHistory = new LiveHistory();
  const iptvOrgNow = () => (app as unknown as { iptvOrg?: IptvOrg }).iptvOrg;
  const history = () => iptvOrgNow()?.history ?? ownHistory;
  const primes = new PrimeCache();
  /** channels resolved ahead for tile previews (start rendition capped at PREVIEW_MAX_BW): kept apart so a full-screen play never takes a 720p-class prime */
  const previewPrimes = new PrimeCache(Date.now, 30_000);
  const racedTokens = new Set<string>();
  /** play token -> until when every stream of its channel is known to be down: the player's own retries get the answer at once; a new play races afresh */
  const liveDown = new Map<string, number>();
  /** plays whose first segment has arrived (channel health: a later 404 is the window rolling, not a dead channel) */
  const segOk = new Set<string>();
  const startPrefetched = new Set<string>();
  /** the last time the relay served anything to a player: prewarm stays out of the way while a channel is playing */
  let lastLiveServe = 0;
  const warmLimit = new WarmLimiter({ minGapMs: 1500, perMinute: 10, maxConcurrent: 1, cooldownMs: 8_000 });
  const liveFetchText = async (u: string, ms: number, signal: AbortSignal): Promise<{ text: string; url: string } | null> => {
    const tu = allowedUpstream(u);
    if (!tu) return null;
    // the master playlist the codec check just fetched (or is fetching) for this very URL: one origin round trip instead of two
    const shared = iptvOrgNow()?.sharedMaster?.(u);
    if (shared) {
      const m = await Promise.race([shared, new Promise<null>((res) => { const t = setTimeout(() => res(null), ms); t.unref?.(); signal.addEventListener('abort', () => res(null), { once: true }); })]);
      if (m) return m;
      if (signal.aborted) return null;
    }
    try {
      const r = await egress(tu, { headers: { 'user-agent': 'Mozilla/5.0 (evsiu-cinema live relay)', accept: '*/*', ...catalog.liveHeaders?.(tu.toString()) }, redirect: 'follow', signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) });
      if (!r.ok) return null;
      return { text: await r.text(), url: r.url || tu.toString() };
    } catch {
      return null;
    }
  };
  const liveResolveDeps: ResolveDeps = {
    fetchText: liveFetchText,
    fetchSegment: async (u, ms, signal) => {
      segCache.prefetch(u);
      const hit = segCache.get(u);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = new Promise<null>((res) => { timer = setTimeout(() => res(null), ms); signal.addEventListener('abort', () => res(null), { once: true }); });
      try { return !!(await Promise.race([hit, stop])); } finally { clearTimeout(timer); }
    },
    now: () => Date.now(),
  };
  // ---- live rewind (server/src/live/rewind.ts): the rendition a home play watches is kept on disk, so the bar can go back far past the channel's
  //      own window (median 60 s). LIVE_REWIND=off turns it off; plays with your own ads over live keep the channel's playlist (their break
  //      reading works on it).
  const rewindCfg = rewindConfigFromEnv(cfg.cacheDir);
  const rewind = rewindCfg
    ? new RewindStore(rewindCfg, {
        fetchText: async (u) => {
          const got = await liveFetchText(u, 10_000, AbortSignal.timeout(10_000));
          // never the newest entry while the origin is still writing it; the channel's own ad markers ride along as tags
          return got ? { text: markAdSegments(dropIncompleteTail(got.text), got.url), url: got.url } : null;
        },
        fetchBytes: async (u) => {
          segCache.prefetch(u);
          const h = await segCache.get(u);
          return h?.buf ?? null;
        },
        log: (m) => app.log.info(m),
      })
    : null;
  if (rewind) app.addHook('onClose', async () => { await rewind.close(); });
  // whole games on starred channels (Edison, 15 Dec 2026; server/src/live/gamekeep.ts): kept from just before kickoff, nobody watching needed
  // Settings > Sports > Saved games quality: the copy kept with nobody watching may be smaller (role 's'); a watch still plays the full
  // quality live (role 'v') and the saved copy is stitched in front of it (stitchedPlaylist)
  const keepChannel = async (name: string, maxHeight?: number, hold?: { from: number; until: number }): Promise<boolean | string> => {
    if (!rewind) return 'rewind off';
    const url = (await catalog.liveAvc?.(name, 3000).catch(() => undefined)) ?? catalog.liveDirect?.(name);
    if (!url) return 'no stream address for this channel name';
    if (!allowedUpstream(url)) return `stream address not allowed (${new URL(url).host})`;
    const got = await liveFetchText(url, 10_000, AbortSignal.timeout(10_000));
    if (!got) return `playlist fetch failed (${new URL(url).host}${isRestream(url) ? `, re-stream` : ''})`;
    if (!looksLikePlaylist(null, got.text)) return 'answer is not a playlist';
    if (got.text.includes('#EXT-X-STREAM-INF')) {
      const pruned = pruneDominated(got.text, got.url);
      const best = pickMaster(pruned, got.url, (r) => r);
      if (!best) return 'no playable rendition';
      const pick = maxHeight ? (pickMaster(pruned, got.url, (r) => r, false, maxHeight) ?? best) : best;
      const v = rewind.track(name, pick.video === best.video ? 'v' : 's', pick.video);
      const audio = pick.audio.map((a, i) => rewind.track(name, `a${i}`, a.uri));
      if (hold) for (const t of [v, ...audio]) t.hold(hold.from, hold.until);
      return v.unusable ? 'track unusable' : true;
    }
    const t = rewind.track(name, 'v', got.url, { text: markAdSegments(dropIncompleteTail(got.text), got.url), url: got.url });
    if (hold) t.hold(hold.from, hold.until);
    return t.unusable ? 'track unusable' : true;
  };
  let keeperUsers: { at: number; ids: string[] } | undefined;
  if (rewind && catalog.state && cfg.jellyfinApiKey && (process.env.LIVE_KEEP ?? 'on') !== 'off' && process.env.NODE_ENV !== 'test') {
    const keeper = new GameKeeper(
      {
        // stars stored here OR only in Jellyfin's favourites (the guide counts both): every profile is asked, the list read at most every 10 min
        profiles: async () => {
          if (!keeperUsers || Date.now() - keeperUsers.at > 10 * 60_000) {
            const ids = await catalog.profiles().then((ps) => ps.map((x) => x.id)).catch(() => keeperUsers?.ids ?? []);
            keeperUsers = { at: Date.now(), ids };
          }
          return [...new Set([...catalog.state.liveFavProfiles(), ...keeperUsers.ids])];
        },
        guide: (profile) => catalog.liveTv.guide({ token: cfg.jellyfinApiKey!, userId: profile }, 6),
        keep: keepChannel,
        // the Sports tab's own ESPN scoreboards (cached 20 s), read only for a kept game near or past its listed end
        stillLive: async (name, start, end) => {
          // the board of the game's own day (ESPN days run on US Eastern): a game that started at 10:30 PM is still on that board after midnight
          const day = new Date(start - 5 * 3_600_000).toISOString().slice(0, 10);
          const boards = await Promise.all(LEAGUES.map((l) => espn.scoreboard(l.id, day).catch(() => undefined)));
          return stillOnByScores(name, start, end, boards.flatMap((b) => b?.games ?? []));
        },
        cap: (profile) => {
          const r = catalog.state.getSettings(profile);
          try { return r ? saveCap((JSON.parse(r.json) as { liveSaveQuality?: unknown }).liveSaveQuality) : undefined; } catch { return undefined; }
        },
        log: (m) => app.log.info(m),
      },
      Math.max(1, Number(process.env.LIVE_KEEP_MAX ?? 3) || 3),
    );
    app.addHook('onReady', async () => keeper.start());
    app.addHook('onClose', async () => keeper.stop());
    (app as unknown as { gameKeeper?: GameKeeper }).gameKeeper = keeper;
    (app as unknown as { rewindStatus?: () => unknown }).rewindStatus = () => ({ ...rewind.stats(), games: Object.fromEntries(keeper.kept), ...(keeper.last ? { keeper: keeper.last } : {}) });
  } else if (rewind) (app as unknown as { rewindStatus?: () => unknown }).rewindStatus = () => rewind.stats();
  /** the rewind tracks of a play, by role ('v', 'a0', ...) */
  const rewindRoles = new Map<string, Map<string, RewindTrack>>();
  const rwLink = (tok: string, channel: string, role: string) => `${API.liveHls}/${tok}/rw/${trackId(`${channel.toLowerCase()}|${role}`)}/index.m3u8`;
  /**
   * A play's kept rendition after a restart (deploy, a friend's auto-update): the rewind store starts empty, but the player still polls the
   * /rw/<track>/ links of the master it was handed. The track id is the channel and role (not the URL), so the play's main playlist is read
   * again and the same roles are kept afresh; the player carries on from the channel's current window (a starred game picks up its saved
   * copy: RewindStore restored). One rebuild per play at a time; a play whose main playlist is down gets the usual 404 (its player re-sessions).
   */
  const rewindRebuilds = new Map<string, Promise<void>>();
  const rebuildRewind = (tok: string, pt: PlayToken): Promise<void> => {
    const running = rewindRebuilds.get(tok);
    if (running) return running;
    const job = (async () => {
      if (!rewind || !pt.liveUrl || !pt.liveRewind || pt.livePreview) return;
      await rewind.loaded;
      const ch = pt.liveName || pt.liveUrl;
      const got = await liveFetchText(catalog.liveChosen.get(tok) ?? pt.liveUrl, 8_000, AbortSignal.timeout(8_000));
      if (!got || !looksLikePlaylist(null, got.text)) return;
      if (got.text.includes('#EXT-X-STREAM-INF')) {
        const clean = pruneDominated(got.text, got.url);
        const text = dropIncompleteTail(pt.liveCap ? capMaster(clean, got.url, pt.liveCap.maxHeight, pt.liveCap.maxBw) : clean);
        const heard = masterForSound(text, pt.liveSound);
        const rr = (role: string) => rewindRole(role, pt.liveCap?.maxHeight, heard.role);
        const pick = pickMaster(heard.text, got.url, (role) => rwLink(tok, ch, rr(role)), !!pt.liveHevcOk);
        if (!pick) return;
        const roles = new Map<string, RewindTrack>([['v', rewind.track(ch, rr('v'), pick.video)]]);
        pick.audio.forEach((a, i) => roles.set(`a${i}`, rewind.track(ch, rr(`a${i}`), a.uri)));
        rewindRoles.set(tok, roles);
      } else {
        const t = rewind.track(ch, rewindRole('v', pt.liveCap?.maxHeight), got.url, { text: markAdSegments(dropIncompleteTail(got.text), got.url), url: got.url });
        rewindRoles.set(tok, new Map([['v', t]]));
      }
      if (rewindRoles.size > 500) rewindRoles.delete(rewindRoles.keys().next().value as string);
    })().catch(() => undefined).finally(() => rewindRebuilds.delete(tok));
    rewindRebuilds.set(tok, job);
    return job;
  };

  /**
   * Resolve a channel's candidate streams (quality order in `order`) to the first complete answer. `deep` also fetches the start rendition
   * and the first segment. Used by the first playlist request of a play and by prewarm.
   */
  const startChannel = (name: string, order: string[], deep: boolean, deadlineMs: number, maxBw?: number, take?: number) => {
    const h = history();
    const w = name ? h.winner(name) : undefined;
    const plan = planRace(order.filter((c) => !!allowedUpstream(c)), { winner: w?.url, winnerMs: w?.ms, failedRecently: h.failedRecently, timeouts: deep ? [8_000, 10_000, 12_000] : undefined });
    return raceCandidates<Resolved>(
      plan,
      async (p, signal, partial) => {
        const t0 = Date.now();
        const r = await resolveCandidate(p.url, liveResolveDeps, { deep, maxBw, take, playlistMs: p.timeoutMs, signal, onPlaylist: (x) => partial(x), hint: deep ? h.hint(p.url, maxBw) : undefined });
        if (deep && r?.variant) h.noteVariant(p.url, r.variant.url, maxBw);
        return r ? { value: r, full: r.full, ms: Date.now() - t0 } : null;
      },
      {
        deadlineMs,
        onFail: (u) => { if (deep) h.noteFail(u); },
        // a stream that had not delivered its first segment after 2 s while another one did is treated as hung: it goes last for the next few minutes (and is not waited for)
        onAbandon: (u, ms) => { if (deep && ms >= 2000) h.noteFail(u); },
      },
    ).then((win) => {
      if (win && deep && win.full) { if (name) h.noteWin(name, win.url, win.ms, win.value.ms.segment); iptvOrgNow()?.noteHealthy(win.url); }
      return win;
    });
  };
  /**
   * The press starts the resolve, not the player's first request: /api/play hands the play token to this hook, which starts the channel's
   * one-pass resolve (playlist -> start rendition -> first segment) at once, so it runs while the response travels to the browser and while
   * the player loads hls.js. The relay's first playlist request of that play then joins this promise. A fresh prewarm is used first.
   */
  const begun = new Map<string, Promise<{ url: string; value: Resolved; full: boolean; ms: number } | undefined>>();
  catalog.liveBegin = (tok, name, first, preview, capBw) => {
    if (!first) return;
    const order = [first, ...(catalog.liveAlts?.(name) ?? [])].filter((u, i, a) => a.indexOf(u) === i);
    const store = preview ? previewPrimes : primes;
    const p = (async () => {
      for (const c of order) {
        const pr = store.takeMain(c);
        if (pr) return { url: c, value: pr, full: true, ms: 0 };
      }
      return startChannel(name, order, true, 12_000, preview ? PREVIEW_MAX_BW : capBw ? Math.min(19_000_000, capBw) : undefined);
    })().catch(() => undefined);
    begun.set(tok, p);
    if (begun.size > 200) begun.delete(begun.keys().next().value as string);
    setTimeout(() => begun.delete(tok), 30_000).unref();
  };
  const liveRelay = async (req: FastifyRequest<{ Params: { tok: string; u: string } }>, reply: FastifyReply) => {
    const pt = catalog.playTokens.get(req.params.tok, true);
    const s = pt ? catalog.sessions.get(pt.sid) : undefined;
    if (!pt?.liveUrl || !s) return reply.code(401).send({ error: 'Stream link expired' });
    if (tunnel(req) && cfg.tunnelStreaming === 'block') return reply.code(403).send({ error: 'No video through the Cloudflare tunnel' });
    const target = allowedUpstream(decodeUpstream(req.params.u.replace(/\.[a-z0-9]{1,5}$/i, '')));
    if (!target) return reply.code(400).send({ error: 'link not allowed' });
    catalog.streamActive(s, pt.playSessionId);
    if (target.toString() !== pt.liveUrl && !/\.m3u8?$/i.test(target.pathname)) {
      const hit = await segCache.get(target.toString());
      if (hit) {
        const range = typeof req.headers.range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range) : null;
        reply.header('content-type', hit.type).header('accept-ranges', 'bytes').header('cache-control', 'public, max-age=60');
        if (range && (range[1] || range[2])) {
          const start = range[1] ? Number(range[1]) : Math.max(0, hit.buf.length - Number(range[2]));
          const end = range[1] && range[2] ? Math.min(Number(range[2]), hit.buf.length - 1) : hit.buf.length - 1;
          if (start <= end && start < hit.buf.length) return reply.code(206).header('content-range', `bytes ${start}-${end}/${hit.buf.length}`).send(hit.buf.subarray(start, end + 1));
        }
        return reply.send(hit.buf);
      }
    }
    const get = (u: URL, ms: number): Promise<Response> => egress(u, { headers: { 'user-agent': 'Mozilla/5.0 (evsiu-cinema live relay)', accept: '*/*', ...catalog.liveHeaders?.(u.toString()), ...(typeof req.headers.range === 'string' && /^bytes=[\d,\s-]+$/.test(req.headers.range) ? { range: req.headers.range } : {}) }, redirect: 'follow', signal: AbortSignal.timeout(ms) });
    // the channel's main playlist: if its stream is slow or dead, the next stream of the same channel takes over and is
    // remembered for this play (segments and later polls follow the playlist that answered)
    const isMain = target.toString() === pt.liveUrl;
    if (isMain && (req.query as { ads?: string })?.ads === '1') { adsWanted.add(req.params.tok); if (adsWanted.size > 2000) adsWanted.delete(adsWanted.values().next().value as string); }
    let up: Response | undefined;
    /** the final URL of a playlist the relay resolved itself (a Response built from text carries none) */
    let upUrl = '';
    // (a tile preview does not count as 'playing': the prewarm of the neighbouring tiles must still run while one tile streams)
    if (!pt.livePreview) lastLiveServe = Date.now();
    const pc = pt.livePreview ? previewPrimes : primes;
    if (isMain) {
      // a stream that failed over to a lower one keeps trying to get back to the best: every 20 s the best is asked for its playlist
      // in the background; after 3 good answers in a row (about a minute of a steady origin) the play moves back to it
      const chosen = catalog.liveChosen.get(req.params.tok);
      if (chosen && chosen !== pt.liveUrl) {
        const pr = liveUpgrade.get(req.params.tok) ?? { ok: 0, at: 0, busy: false };
        if (!pr.busy && Date.now() - pr.at >= 20_000) {
          pr.busy = true;
          pr.at = Date.now();
          liveUpgrade.set(req.params.tok, pr);
          const best = allowedUpstream(pt.liveUrl);
          void (best ? get(best, 3_500) : Promise.reject(new Error('not allowed')))
            .then(async (r) => {
              const ok = r.ok && looksLikePlaylist(r.headers.get('content-type'), await r.text().catch(() => ''));
              pr.ok = ok ? pr.ok + 1 : 0;
              if (pr.ok >= 3) { catalog.liveChosen.delete(req.params.tok); liveUpgrade.delete(req.params.tok); }
            })
            .catch(() => { pr.ok = 0; })
            .finally(() => { pr.busy = false; });
          if (liveUpgrade.size > 500) liveUpgrade.delete(liveUpgrade.keys().next().value as string);
        }
      }
      const order = [catalog.liveChosen.get(req.params.tok) ?? pt.liveUrl, ...(catalog.liveAlts?.(pt.liveName ?? '') ?? [])].filter((u, i, a) => a.indexOf(u) === i);
      // The FIRST playlist request of a play resolves the channel in one pass on the server (playlist -> start rendition -> first segment in RAM),
      // so the player's next two requests are answered from memory and a stream whose segments never come is not chosen. Candidates race
      // (livestart.ts): the stream that delivered last time starts at once, the best-ranked one is never left out, a dead stream costs its
      // failure time and not a fixed stagger. Later polls of the same play only re-fetch the playlist (chosen stream first).
      const firstOfPlay = !racedTokens.has(req.params.tok);
      if ((liveDown.get(req.params.tok) ?? 0) > Date.now()) return reply.code(503).header('retry-after', '30').send({ error: 'This channel isn’t on air right now', code: 'channel_unavailable' });
      let got: Resolved | undefined;
      if (firstOfPlay) {
        for (const c of order) { const pr = pc.takeMain(c); if (pr) { got = pr; catalog.liveChosen.set(req.params.tok, c); break; } }
        const early = got ? undefined : begun.get(req.params.tok);
        if (early) {
          begun.delete(req.params.tok);
          const win = await early;
          if (win) { got = win.value; catalog.liveChosen.set(req.params.tok, win.url); }
        }
        if (!got && !early) {
          const win = await startChannel(pt.liveName ?? '', order, true, 12_000, pt.livePreview ? PREVIEW_MAX_BW : pt.liveCap ? Math.min(19_000_000, pt.liveCap.maxBw) : undefined);
          if (win) { got = win.value; catalog.liveChosen.set(req.params.tok, win.url); }
        }
        if (got) racedTokens.add(req.params.tok);
        if (racedTokens.size > 2000) racedTokens.delete(racedTokens.values().next().value as string);
      } else {
        const win = await startChannel('', order, false, 20_000);
        if (win) { got = win.value; catalog.liveChosen.set(req.params.tok, win.url); }
      }
      if (got) {
        up = new Response(got.raw, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
        upUrl = got.finalUrl;
        if (got.variant) pc.putVariant(got);
      }
      if (catalog.liveChosen.size > 500) catalog.liveChosen.delete(catalog.liveChosen.keys().next().value as string);
      if (!up) {
        catalog.liveBad?.(pt.liveName ?? '');
        catalog.channelHealth.fail(pt.liveName ?? '', 'all-down');
        catalog.liveDoubt?.(pt.liveName ?? '');
        // every stream of the channel failed: say so plainly (the player shows "not on air" instead of retrying for minutes) and answer the
        // player's own retries at once for a few seconds, so they cost it nothing
        liveDown.set(req.params.tok, Date.now() + 12_000);
        if (liveDown.size > 500) liveDown.delete(liveDown.keys().next().value as string);
        return reply.code(503).header('retry-after', '30').send({ error: 'This channel isn’t on air right now', code: 'channel_unavailable' });
      }
    } else {
      try {
        const pv = /\.m3u8?$/i.test(target.pathname) ? pc.takeVariant(target.toString()) : undefined;
        if (pv) { up = new Response(pv.raw, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } }); upUrl = pv.finalUrl; }
        else {
          up = await get(target, 15_000);
          // the FIRST segment of a play that is gone (404/410) is retried once shortly after (an origin that rolled its window); a second miss
          // counts against the channel's health, a segment that arrives clears it (shared/channel-health.ts)
          const isSeg = !/\.m3u8?$/i.test(target.pathname);
          if (isSeg && !segOk.has(req.params.tok)) {
            if (up.status === 404 || up.status === 410) {
              await new Promise((r) => setTimeout(r, Number(process.env.LIVE_SEG_RETRY_MS ?? 250)));
              up = await get(target, 15_000);
            }
            if (up.ok || up.status === 206) {
              segOk.add(req.params.tok);
              if (segOk.size > 2000) segOk.delete(segOk.values().next().value as string);
              catalog.channelHealth.ok(pt.liveName ?? '');
            } else if (up.status === 404 || up.status === 410) {
              // retried once already: the channel is down for a short while, and the player is told so (503 channel_unavailable) instead of
              // retrying a segment that is not there
              catalog.channelHealth.down(pt.liveName ?? '', 'segment-404');
              catalog.liveDoubt?.(pt.liveName ?? '');
              catalog.liveBad?.(pt.liveName ?? '');
              return reply.code(503).header('retry-after', '30').send({ error: CHANNEL_DOWN_MESSAGE, code: 'channel_unavailable' });
            }
          }
        }
      } catch {
        if (/\.m3u8?$/i.test(target.pathname) && serveStale(reply, `${req.params.tok}|${target}`)) return;
        return reply.code(504).send({ error: 'The channel didn’t answer', code: 'upstream_timeout' });
      }
    }
    if (!up.ok && up.status !== 206) {
      if (/\.m3u8?$/i.test(target.pathname) && up.status >= 500 && serveStale(reply, `${req.params.tok}|${target}`)) return;
      return reply.code(up.status === 404 || up.status === 410 ? 404 : 502).send({ error: `The channel answered ${up.status}` });
    }
    const ct = up.headers.get('content-type');
    const isPl = isPlaylistResponse(target.pathname, ct);
    if (isPl) {
      const raw = await up.text().catch(() => '');
      const staleKey = `${req.params.tok}|${target}`;
      if (!looksLikePlaylist(ct, raw)) {
        if (serveStale(reply, staleKey)) return;
        return reply.code(502).send({ error: 'Not a playlist' });
      }
      const finalUrl = upUrl || up.url || target.toString();
      // a tile preview's master is cut to the one tile rendition: a native-HLS player (Safari, Tizen, webOS) cannot cap its own level
      // a rung that is smaller than another yet claims more bandwidth goes first: every player ranks by bandwidth and would take it as the best
      const clean = pruneDominated(raw, finalUrl);
      // Settings → Streaming quality at a fixed step: only the renditions within it (live/streamrank.ts capMaster)
      const text = dropIncompleteTail(pt.livePreview ? trimMasterToTile(clean, finalUrl) : pt.liveCap ? capMaster(clean, finalUrl, pt.liveCap.maxHeight, pt.liveCap.maxBw) : clean);
      let tagged = markAdSegments(text, finalUrl);
      if (tagged === text && adsWanted.has(req.params.tok)) tagged = await adTrack.mark(finalUrl.replace(/[?#].*$/, ''), text, finalUrl).catch(() => text);
      if (tagged === text && adsWanted.has(req.params.tok)) tagged = breakDetect.mark(finalUrl.replace(/[?#].*$/, ''), text, finalUrl);
      // never the newest entry: origins list it while it is still being written
      for (const su of segmentUrls(text, finalUrl).slice(-4, -1)) segCache.prefetch(su);
      // hls.js starts liveSyncDurationCount (5) segments behind the live edge, which the "newest three" above do not cover: have the start segments too
      const startKey = `${req.params.tok}|${target}`;
      if (!startPrefetched.has(startKey)) {
        startPrefetched.add(startKey);
        if (startPrefetched.size > 4000) startPrefetched.delete(startPrefetched.values().next().value as string);
        for (const su of startSegmentUrls(text, finalUrl, 5, 2)) segCache.prefetch(su);
      }
      let out = rewritePlaylist(tagged, finalUrl, (abs, isPlaylist) => relayPath(API.liveHls, req.params.tok, abs, isPlaylist ? 'm3u8' : 'seg'));
      // live rewind: the main playlist of a home play points at the kept rendition (and its audio) instead of the channel's own ladder
      if (rewind && isMain && pt.liveRewind && !pt.livePreview && !adsWanted.has(req.params.tok)) {
        const ch = pt.liveName || pt.liveUrl;
        const tok = req.params.tok;
        // one kept copy per Streaming quality step (live/rewind.ts rewindRole): a 480p viewer never shares the full-quality copy
        // ...and a device without Dolby gets the channel's AAC version, kept apart from the Dolby one
        const heard = masterForSound(text, pt.liveSound);
        const rr = (role: string) => rewindRole(role, pt.liveCap?.maxHeight, heard.role);
        if (text.includes('#EXT-X-STREAM-INF')) {
          const pick = pickMaster(heard.text, finalUrl, (role) => rwLink(tok, ch, rr(role)), !!pt.liveHevcOk);
          if (pick) {
            const roles = new Map<string, RewindTrack>();
            const seed = pc.takeVariant(pick.video);
            roles.set('v', rewind.track(ch, rr('v'), pick.video, seed ? { text: markAdSegments(dropIncompleteTail(seed.raw), seed.finalUrl), url: seed.finalUrl } : undefined));
            pick.audio.forEach((a, i) => roles.set(`a${i}`, rewind.track(ch, rr(`a${i}`), a.uri)));
            rewindRoles.set(tok, roles);
            if (rewindRoles.size > 500) rewindRoles.delete(rewindRoles.keys().next().value as string);
            out = pick.text;
          }
        } else {
          // the channel's main playlist is itself the one rendition: the kept one is served in its place (seeded with this very answer)
          const t = rewind.track(ch, rr('v'), finalUrl, { text: tagged, url: finalUrl });
          await t.ready();
          if (!t.unusable && t.count) {
            rewindRoles.set(tok, new Map([['v', t]]));
            out = t.playlist((name) => `${API.liveHls}/${tok}/rw/${t.id}/${name}`);
          }
        }
      }
      lastGood.set(staleKey, { text: out, at: Date.now() });
      if (lastGood.size > 400) lastGood.delete(lastGood.keys().next().value as string);
      return reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'no-store').send(out);
    }
    reply.code(up.status);
    // fetch() decoded a gzip / br body (Pluto TV's CDN gzips its keys): its content-length is the ENCODED size, so it is not passed on
    const encoded = !!up.headers.get('content-encoding');
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = h === 'content-type' ? mediaContentType(target.pathname, ct) : up.headers.get(h);
      if (v && !(encoded && (h === 'content-length' || h === 'content-range' || h === 'accept-ranges'))) reply.header(h, v);
    }
    reply.header('cache-control', 'public, max-age=60');
    if (!up.body) return reply.send();
    return reply.send(Readable.fromWeb(up.body as import('node:stream/web').ReadableStream));
  };
  app.get('/api/livehls/:tok/:u', liveRelay);
  // live rewind: a kept rendition's playlist and files (server/src/live/rewind.ts)
  app.get('/api/livehls/:tok/rw/:track/:file', async (req: FastifyRequest<{ Params: { tok: string; track: string; file: string } }>, reply: FastifyReply) => {
    const pt = catalog.playTokens.get(req.params.tok, true);
    const s = pt ? catalog.sessions.get(pt.sid) : undefined;
    if (!pt?.liveUrl || !s) return reply.code(401).send({ error: 'Stream link expired' });
    if (tunnel(req) && cfg.tunnelStreaming === 'block') return reply.code(403).send({ error: 'No video through the Cloudflare tunnel' });
    catalog.streamActive(s, pt.playSessionId);
    lastLiveServe = Date.now();
    const find = () => rewind?.byId(req.params.track) ?? [...(rewindRoles.get(req.params.tok)?.values() ?? [])].find((x) => x.id === req.params.track);
    let t = find();
    // not kept (yet): the server restarted under this play, or the copy was let go while nobody watched; keep this play's roles again
    // (a piece asked for first, mid-download when the restart came: the same numbering is listed again, so it is fetched afresh)
    if (!t) {
      await rebuildRewind(req.params.tok, pt);
      t = find();
      if (t && req.params.file !== 'index.m3u8') await t.ready();
    }
    if (!t) return reply.code(404).send({ error: 'Not kept' });
    t.touch();
    if (req.params.file === 'index.m3u8') {
      await t.ready();
      if (t.unusable || !t.count) {
        // this rendition can't be kept (or its first answer failed): hand over the channel's own playlist for it, through the relay as usual
        const got = await liveFetchText(t.src, 10_000, AbortSignal.timeout(10_000));
        if (!got || !looksLikePlaylist(null, got.text)) return reply.code(503).header('retry-after', '5').send({ error: CHANNEL_DOWN_MESSAGE, code: 'channel_unavailable' });
        const raw = markAdSegments(dropIncompleteTail(got.text), got.url);
        return reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'no-store').send(rewritePlaylist(raw, got.url, (abs, isPl) => relayPath(API.liveHls, req.params.tok, abs, isPl ? 'm3u8' : 'seg')));
      }
      const link = (x: RewindTrack) => (name: string) => `${API.liveHls}/${req.params.tok}/rw/${x.id}/${name}`;
      // a starred game kept in a smaller saved quality: its saved part goes in front of this full-quality watch
      // (its audio playlists get the same discontinuity at the same moment: players line audio up with video by that count)
      const ch = t.key.slice(0, t.key.lastIndexOf('|'));
      const role = t.key.slice(t.key.lastIndexOf('|') + 1);
      const saved = role === 'v' || /^a\d+$/.test(role) ? rewind?.peek(ch, 's') : undefined;
      const watched = role === 'v' ? t : saved ? rewind?.peek(ch, 'v') : undefined;
      if (saved && watched && !saved.unusable && saved.count) {
        saved.touch();
        if (watched !== t) await watched.ready();
        const out = role === 'v' ? stitchedPlaylist(saved, link(saved), t, link(t)) : joinedPlaylist(t, link(t), watched.count ? stitchPlan(saved, watched) : null);
        return reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'no-store').send(out);
      }
      return reply.header('content-type', 'application/vnd.apple.mpegurl').header('cache-control', 'no-store').send(t.playlist(link(t)));
    }
    const f = await t.file(req.params.file);
    if (!f) return reply.code(404).send({ error: 'This moment is no longer kept' });
    reply.header('content-type', f.type).header('accept-ranges', 'bytes').header('cache-control', 'private, max-age=3600');
    const range = typeof req.headers.range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range) : null;
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, f.buf.length - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), f.buf.length - 1) : f.buf.length - 1;
      if (start <= end && start < f.buf.length) return reply.code(206).header('content-range', `bytes ${start}-${end}/${f.buf.length}`).send(f.buf.subarray(start, end + 1));
    }
    return reply.send(f.buf);
  });
  // Prewarm: the guide asks for a channel the viewer has rested on, so its playlist, start rendition and first segment are in RAM when the
  // press comes. Strictly capped (livestart.ts WarmLimiter: one at a time, 1.5 s apart, 10 a minute, a channel once per 8 s) and silent while
  // anything is playing: it must never compete with a picture on screen. Answers at once; the work goes on in the background.
  // `ahead` = the channel BESIDE the one that is playing (a channel-up / down press is the likeliest next tune-in): allowed while something plays,
  // but with a budget of its own (one at a time, 3 s apart, 4 a minute, a channel once per 15 s), one start segment and a longer-lived result.
  const aheadLimit = new WarmLimiter({ minGapMs: 3_000, perMinute: 4, maxConcurrent: 1, cooldownMs: 15_000 });
  app.post<{ Body: { name?: string; preview?: boolean; ahead?: boolean } }>(API.liveWarm, async (req, reply) => {
    session(req);
    const name = typeof req.body?.name === 'string' ? req.body.name.slice(0, 120) : '';
    const org = iptvOrgNow();
    if (!name || !org) return reply.code(202).send({ warmed: false, reason: org ? 'name' : 'off' });
    const ahead = req.body?.ahead === true && req.body?.preview !== true;
    if (!ahead && Date.now() - lastLiveServe < 5_000) return reply.code(202).send({ warmed: false, reason: 'playing' });
    const first = await org.avcUrlFor(name, 1500).catch(() => undefined);
    if (!first) return reply.code(202).send({ warmed: false, reason: 'unknown' });
    const order = [first, ...org.altsFor(name)].filter((u, i, a) => a.indexOf(u) === i);
    const forPreview = req.body?.preview === true;
    const store = forPreview ? previewPrimes : primes;
    if (order.some((c) => store.hasMain(c))) return reply.code(202).send({ warmed: true, reason: 'fresh' });
    const lim = ahead ? aheadLimit : warmLimit;
    const slot = lim.tryAcquire(name);
    if (slot !== 'ok') return reply.code(202).send({ warmed: false, reason: slot });
    void startChannel(name, order, true, 9_000, forPreview ? PREVIEW_MAX_BW : undefined, ahead ? 1 : 2)
      .then((win) => { if (win?.full) store.put(win.value, ahead ? 30_000 : undefined); })
      .catch(() => undefined)
      .finally(() => lim.release());
    return reply.code(202).send({ warmed: true, reason: 'started' });
  });
  // Live thumbnails (server/src/live/livethumb.ts) for tiles on devices that cannot run a live decoder: a cached still / short animated WebP cut by
  // ffmpeg from one segment the relay itself fetched. 204 (the tile keeps its logo) when the channel is offline, unknown or ffmpeg is absent.
  const liveThumbs = new LiveThumbs({
    isOffline: (name) => {
      const org = iptvOrgNow();
      if (!org) return true;
      const urls = [org.urlFor(name), ...org.altsFor(name)].filter((u): u is string => !!u);
      return urls.length === 0 || urls.every((u) => history().failedRecently(u));
    },
    fetchChunk: async (name) => {
      const org = iptvOrgNow();
      const first = await org?.avcUrlFor(name, 1500).catch(() => undefined);
      if (!org || !first) return undefined;
      const order = [first, ...org.altsFor(name)].filter((u, i, a) => a.indexOf(u) === i);
      const win = await startChannel(name, order, true, 9_000, PREVIEW_MAX_BW).catch(() => null);
      const seg = win?.full && win.value.segUrl ? await segCache.get(win.value.segUrl).catch(() => null) : null;
      return seg ? Buffer.from(seg.buf) : undefined;
    },
  });
  app.get<{ Querystring: { name?: string; kind?: string } }>(API.liveThumb, async (req, reply) => {
    session(req);
    const name = typeof req.query.name === 'string' ? req.query.name.slice(0, 120) : '';
    const t = name ? await liveThumbs.get(name, parseKind(req.query.kind)) : null;
    if (!t) return reply.code(204).header('cache-control', 'private, max-age=20').send();
    return reply.header('content-type', t.type).header('cache-control', 'private, max-age=30').send(t.buf);
  });
  app.get('/api/stream/:tok/*', proxy);
  return previews;
}

/** origins Google Cast receiver apps run on (the Default Media Receiver and CAF receivers are served from Google) */
function castReceiverOrigin(origin: string): boolean {
  return /^https:\/\/([a-z0-9-]+\.)*(gstatic\.com|googleusercontent\.com|google\.com|googleapis\.com)$/i.test(origin);
}

/** the relay origins pages may reach: its WebSocket (the party) and its https side (short party links) */
export function partyConnect(relay: string): string[] {
  const u = new URL(relay);
  return [`${u.protocol === 'ws:' ? 'ws:' : 'wss:'}//${u.host}`, `${u.protocol === 'ws:' ? 'http:' : 'https:'}//${u.host}`];
}
