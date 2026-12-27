// Jellyfin 12.x, the newest release (requests validated against the OpenAPI document that ships with @jellyfin/sdk 1.0.1;
// that file is labelled 12.2.0, and the API the CLI uses is the same in later 12.x releases).
import { readFileSync } from 'node:fs';
import { change, note, envOrThrow } from '../framework.js';
import { subsetDiff, deepEqual } from '../diff.js';
import { get, setAndPersist } from '../env.js';
import { settle } from '../choices.js';
const AUTH_BASE = 'MediaBrowser Client="evsiu-setup", Device="evsiu-setup", DeviceId="evsiu-setup-cli", Version="1.0.0"';
/**
 * What this computer's graphics can do for Jellyfin. HWACCEL=auto (the home stack): Intel → Quick Sync, AMD → VAAPI, and
 * anything else, or none handed to Jellyfin (gpu.yml not in COMPOSE_FILE), → the processor. With Quick Sync set on a computer
 * without it, every conversion fails: nothing a browser or phone can't play as it is would start. Anywhere else: Quick Sync,
 * what Edison's own server has.
 */
export function hwAccel(composeFiles, mode = process.env.HWACCEL, vendorFile = '/sys/class/drm/renderD128/device/vendor') {
    if (mode === 'qsv' || mode === 'vaapi' || mode === 'none')
        return mode;
    if (mode !== 'auto')
        return 'qsv';
    if (!composeFiles.includes('gpu.yml'))
        return 'none';
    let vendor = '';
    try {
        vendor = readFileSync(vendorFile, 'utf8').trim();
    }
    catch {
        /* no graphics card the kernel names */
    }
    return vendor === '0x8086' ? 'qsv' : vendor === '0x1002' ? 'vaapi' : 'none';
}
export function encodingOptions(accel = 'qsv', transcodePath = '/transcode') {
    return {
        HardwareAccelerationType: accel,
        QsvDevice: '/dev/dri/renderD128',
        VaapiDevice: '/dev/dri/renderD128',
        HardwareDecodingCodecs: ['h264', 'hevc', 'mpeg2video', 'vc1', 'vp8', 'vp9', 'av1'],
        EnableDecodingColorDepth10Hevc: true,
        EnableDecodingColorDepth10Vp9: true,
        EnableDecodingColorDepth10HevcRext: true,
        EnableDecodingColorDepth12HevcRext: false,
        PreferSystemNativeHwDecoder: true, // Jellyfin docs (Intel): required for Dolby Vision tone mapping
        EnableHardwareEncoding: accel !== 'none',
        EnableIntelLowPowerH264HwEncoder: accel === 'qsv',
        EnableIntelLowPowerHevcHwEncoder: accel === 'qsv',
        AllowHevcEncoding: accel !== 'none',
        AllowAv1Encoding: false,
        EnableVppTonemapping: accel === 'qsv',
        EnableTonemapping: true,
        TonemappingAlgorithm: 'bt2390',
        TonemappingMode: 'auto',
        TonemappingRange: 'auto',
        TranscodingTempPath: transcodePath,
        EnableThrottling: true,
        ThrottleDelaySeconds: 180,
        EnableSegmentDeletion: true,
        SegmentKeepSeconds: 720,
        EncoderPreset: 'auto',
        H264Crf: 23,
        H265Crf: 28,
        MaxMuxingQueueSize: 2048,
        DeinterlaceMethod: 'bwdif',
        DeinterlaceDoubleRate: true,
        EnableSubtitleExtraction: true,
        DownMixAudioBoost: 1,
        DownMixStereoAlgorithm: 'Ac4',
        EncodingThreadCount: -1,
    };
}
/** what this computer's graphics decide: not a choice kept from the owner (HWACCEL in .env is) */
const FROM_HARDWARE = ['HardwareAccelerationType', 'QsvDevice', 'VaapiDevice', 'EnableHardwareEncoding', 'EnableIntelLowPowerH264HwEncoder', 'EnableIntelLowPowerHevcHwEncoder', 'AllowHevcEncoding', 'EnableVppTonemapping'];
/** each of these reads every title from start to end, through Usenet for the ones that are streamed: never left on by accident */
const READS_WHOLE_FILES = ['EnableLUFSScan', 'EnableTrickplayImageExtraction', 'ExtractTrickplayImagesDuringLibraryScan', 'EnableChapterImageExtraction', 'ExtractChapterImagesDuringLibraryScan', 'DisabledMediaSegmentProviders'];
export function serverConfiguration(ctx) {
    const j = ctx.desired.jellyfin;
    return {
        ServerName: j.serverName,
        PreferredMetadataLanguage: j.metadataLanguage,
        MetadataCountryCode: j.metadataCountry,
        MinResumePct: 5,
        MaxResumePct: 90,
        MinResumeDurationSeconds: 300,
        RemoteClientBitrateLimit: j.remoteBitrateMbps * 1_000_000,
        QuickConnectAvailable: true,
        EnableMetrics: false,
        EnableSlowResponseWarning: true,
        SlowResponseThresholdMs: 500,
        ActivityLogRetentionDays: 30,
        LogFileRetentionDays: 7,
        ParallelImageEncodingLimit: 2,
        TrickplayOptions: {
            EnableHwAcceleration: true,
            EnableHwEncoding: true,
            EnableKeyFrameOnlyExtraction: true,
            ScanBehavior: 'NonBlocking',
            ProcessPriority: 'BelowNormal',
            Interval: 10000,
            WidthResolutions: [320],
            TileWidth: 10,
            TileHeight: 10,
            Qscale: 4,
            JpegQuality: 90,
            ProcessThreads: 1,
        },
    };
}
/** a local-only library: no metadata or image fetchers for the show/season/episode types (Jellyfin reads names and NFOs from the files) */
export const LOCAL_TYPES = ['Series', 'Season', 'Episode'];
export function localTypeOptions() {
    return LOCAL_TYPES.map((Type) => ({ Type, MetadataFetchers: [], MetadataFetcherOrder: [], ImageFetchers: [], ImageFetcherOrder: [] }));
}
/** which local-only types still have an internet fetcher switched on */
export function localTypesWithFetchers(current) {
    const types = (current?.TypeOptions ?? []);
    return LOCAL_TYPES.filter((t) => {
        const o = types.find((x) => x.Type === t);
        return !o || (o.MetadataFetchers?.length ?? 0) > 0 || (o.ImageFetchers?.length ?? 0) > 0;
    });
}
export function libraryOptions(ctx, profile, localOnly = false) {
    const j = ctx.desired.jellyfin;
    const keep = profile === 'keep';
    return {
        Enabled: true,
        // On-demand libraries live on Usenet behind the rclone mount: anything that reads whole files would download
        // them (trickplay, chapter images, LUFS loudness scan, intro fingerprinting). Real-time monitoring does not work on
        // NFS/FUSE anyway; Radarr/Sonarr/Sportarr "Connect → Jellyfin" refreshes after each import instead.
        EnableRealtimeMonitor: j.realtimeMonitor && !keep,
        EnableLUFSScan: false,
        EnableTrickplayImageExtraction: keep,
        ExtractTrickplayImagesDuringLibraryScan: keep,
        EnableChapterImageExtraction: keep,
        ExtractChapterImagesDuringLibraryScan: false,
        SaveTrickplayWithMedia: false,
        SaveLocalMetadata: false,
        EnableInternetProviders: !localOnly,
        EnableEmbeddedTitles: false,
        EnableEmbeddedExtrasTitles: false,
        EnableEmbeddedEpisodeInfos: false,
        AutomaticRefreshIntervalDays: 0,
        PreferredMetadataLanguage: j.metadataLanguage,
        MetadataCountryCode: j.metadataCountry,
        SkipSubtitlesIfEmbeddedSubtitlesPresent: true,
        SkipSubtitlesIfAudioTrackMatches: true,
        SaveSubtitlesWithMedia: true,
        AllowEmbeddedSubtitles: 'AllowAll',
        DisabledMediaSegmentProviders: keep ? [] : ['Intro Skipper'],
    };
}
/** VirtualFolderInfo.ItemId comes back in .NET "N" form (32 hex); the DTO declares format uuid — send the dashed form */
export function dashedGuid(id) {
    return /^[0-9a-f]{32}$/i.test(id) ? `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}` : id;
}
async function authenticate(ctx, c) {
    const r = await c.post('/Users/AuthenticateByName', {
        json: { Username: envOrThrow(ctx, 'JELLYFIN_ADMIN_USER'), Pw: envOrThrow(ctx, 'JELLYFIN_ADMIN_PASSWORD') },
    });
    return { token: r.body.AccessToken, userId: r.body.User.Id };
}
export const jellyfinService = {
    name: 'jellyfin',
    async plan(ctx) {
        const j = ctx.desired.jellyfin;
        const c = ctx.clientFactory('jellyfin', j.url, { Authorization: AUTH_BASE });
        const changes = [];
        const info = (await c.get('/System/Info/Public')).body;
        if (!info.StartupWizardCompleted) {
            const user = envOrThrow(ctx, 'JELLYFIN_ADMIN_USER');
            envOrThrow(ctx, 'JELLYFIN_ADMIN_PASSWORD');
            changes.push(change('jellyfin', 'startup wizard', 'call', [`server name: ${j.serverName}`, `admin user: ${user}`, 'remote access: on (LAN + Tailscale; NPM in front)', 'then: API keys, encoding, libraries, Live TV, plugins'], async () => {
                await c.post('/Startup/Configuration', { json: { ServerName: j.serverName, UICulture: j.uiCulture, MetadataCountryCode: j.metadataCountry, PreferredMetadataLanguage: j.metadataLanguage } });
                await c.get('/Startup/User');
                await c.post('/Startup/User', { json: { Name: user, Password: envOrThrow(ctx, 'JELLYFIN_ADMIN_PASSWORD') } });
                await c.post('/Startup/RemoteAccess', { json: { EnableRemoteAccess: true } });
                await c.post('/Startup/Complete');
            }));
            return changes; // the rest needs an authenticated session; apply re-plans after the wizard
        }
        const auth = await authenticate(ctx, c);
        c.headers.Authorization = `${AUTH_BASE}, Token="${auth.token}"`;
        ctx.state.jellyfin.adminUserId = auth.userId;
        ctx.state.jellyfin.ready = true;
        // API keys, one per consumer, written back to .env (never printed)
        const keys = (await c.get('/Auth/Keys')).body.Items ?? [];
        for (const k of j.apiKeys) {
            const have = get(ctx.env, k.env);
            if (have && keys.some((x) => x.AccessToken === have))
                continue;
            const existing = keys.find((x) => x.AppName === k.app);
            if (existing) {
                changes.push(change('jellyfin', `API key ${k.app}`, 'write-env', [`${k.env} ← existing key "${k.app}"`], async () => {
                    setAndPersist(ctx.env, k.env, existing.AccessToken);
                }));
            }
            else {
                changes.push(change('jellyfin', `API key ${k.app}`, 'create', [`app: ${k.app}`, `stored in .env as ${k.env}`], async () => {
                    await c.post('/Auth/Keys', { query: { app: k.app } });
                    const after = (await c.get('/Auth/Keys')).body.Items ?? [];
                    const created = after.filter((x) => x.AppName === k.app).pop();
                    if (!created)
                        throw new Error(`jellyfin: API key ${k.app} not found after creating it`);
                    setAndPersist(ctx.env, k.env, created.AccessToken);
                }));
            }
        }
        const configured = keys.some((k) => k.AccessToken === get(ctx.env, 'JELLYFIN_API_KEY'));
        // server configuration
        const sc = (await c.get('/System/Configuration')).body;
        const wantSc = serverConfiguration(ctx);
        const { want: setSc, diffs: scDiff } = settle(ctx, 'jellyfin', 'server configuration', sc, wantSc, { configured, was: { RemoteClientBitrateLimit: [16_000_000] } });
        if (scDiff.length)
            changes.push(change('jellyfin', 'server configuration', 'update', scDiff, async () => {
                const merged = { ...sc, ...setSc, TrickplayOptions: { ...(sc.TrickplayOptions ?? {}), ...(setSc.TrickplayOptions ?? {}) } };
                await c.post('/System/Configuration', { json: merged });
            }));
        // transcoding (the graphics this computer has: QSV, low-power encoders, VPP tone mapping, tmpfs /transcode)
        const enc = (await c.get('/System/Configuration/encoding')).body;
        const wantEnc = encodingOptions(hwAccel(get(ctx.env, 'COMPOSE_FILE')), j.transcodePath);
        const { want: setEnc, diffs: encDiff } = settle(ctx, 'jellyfin', 'transcoding', enc, wantEnc, { unorderedArrays: true, configured, was: { TranscodingTempPath: ['/transcode'] }, always: FROM_HARDWARE });
        if (encDiff.length)
            changes.push(change('jellyfin', 'transcoding (encoding options)', 'update', encDiff, async () => {
                await c.post('/System/Configuration/encoding', { json: { ...enc, ...setEnc } });
            }));
        // libraries
        const folders = (await c.get('/Library/VirtualFolders')).body;
        ctx.state.jellyfin.libraries = [];
        for (const lib of j.libraries) {
            const want = libraryOptions(ctx, lib.profile, lib.localOnly);
            const f = folders.find((x) => x.Name === lib.name);
            if (!f) {
                changes.push(change('jellyfin', `library "${lib.name}"`, 'create', [`type: ${lib.type}`, `paths: ${lib.paths.join(', ')}`, `profile: ${lib.profile}`], async () => {
                    await c.post('/Library/VirtualFolders', {
                        query: { name: lib.name, collectionType: lib.type, paths: lib.paths, refreshLibrary: false },
                        json: { LibraryOptions: { ...want, ...(lib.localOnly ? { TypeOptions: localTypeOptions() } : {}), PathInfos: lib.paths.map((p) => ({ Path: p })) } },
                    });
                }));
                continue;
            }
            ctx.state.jellyfin.libraries.push({ name: lib.name, id: f.ItemId, paths: f.Locations, type: lib.type, profile: lib.profile });
            const missing = lib.paths.filter((p) => !f.Locations.includes(p));
            for (const p of missing) {
                changes.push(change('jellyfin', `library "${lib.name}" path`, 'update', [`add path ${p}`], async () => {
                    await c.post('/Library/VirtualFolders/Paths', { query: { refreshLibrary: false }, json: { Name: lib.name, PathInfo: { Path: p } } });
                }));
            }
            const { want: setOpt, diffs: optDiff } = settle(ctx, 'jellyfin', `library "${lib.name}"`, f.LibraryOptions ?? {}, want, { unorderedArrays: true, configured, was: { EnableRealtimeMonitor: [false] }, always: READS_WHOLE_FILES });
            const fetching = lib.localOnly ? localTypesWithFetchers(f.LibraryOptions) : [];
            const typeNote = fetching.length ? [{ path: 'TypeOptions', from: `internet lookups on for ${fetching.join(', ')}`, to: 'off (names from the files)', secret: false }] : [];
            if (optDiff.length || fetching.length)
                changes.push(change('jellyfin', `library "${lib.name}" options`, 'update', [...optDiff, ...typeNote], async () => {
                    const cur = (f.LibraryOptions ?? {});
                    const typeOptions = fetching.length ? [...(cur.TypeOptions ?? []).filter((o) => !LOCAL_TYPES.includes(o.Type)), ...localTypeOptions()] : cur.TypeOptions;
                    await c.post('/Library/VirtualFolders/LibraryOptions', { json: { Id: dashedGuid(f.ItemId), LibraryOptions: { ...cur, ...setOpt, ...(typeOptions ? { TypeOptions: typeOptions } : {}) } } });
                }));
        }
        // Live TV: recording path + padding; tuners and guide only when configured in .env (placeholders otherwise)
        const ltv = (await c.get('/System/Configuration/livetv')).body;
        const wantLtv = { RecordingPath: j.liveTv.recordingPath, PrePaddingSeconds: j.liveTv.prePaddingSeconds, PostPaddingSeconds: j.liveTv.postPaddingSeconds, SaveRecordingNFO: true, SaveRecordingImages: true, GuideDays: j.liveTv.guideDays };
        const { want: setLtv, diffs: ltvDiff } = settle(ctx, 'jellyfin', 'Live TV options', ltv, wantLtv, { configured, always: ['RecordingPath'] });
        if (ltvDiff.length)
            changes.push(change('jellyfin', 'Live TV / DVR options', 'update', ltvDiff, async () => {
                const fresh = (await c.get('/System/Configuration/livetv')).body;
                await c.post('/System/Configuration/livetv', { json: { ...fresh, ...setLtv } });
            }));
        const tuners = ltv.TunerHosts ?? [];
        const hdhr = get(ctx.env, 'HDHOMERUN_URL');
        if (hdhr && !tuners.some((t) => t.Url === hdhr)) {
            changes.push(change('jellyfin', 'tuner HDHomeRun', 'create', [`url: ${hdhr}`, 'hardware transcoding: on'], async () => {
                await c.post('/LiveTv/TunerHosts', { json: { Type: 'hdhomerun', Url: hdhr, ImportFavoritesOnly: false, AllowHWTranscoding: true, AllowStreamSharing: true, AllowFmp4TranscodingContainer: false, TunerCount: 0 } });
            }));
        }
        else if (!hdhr)
            note(ctx, 'jellyfin', 'manual', 'Live TV: set HDHOMERUN_URL=http://<tuner-ip> in .env (Docker bridge networking cannot auto-discover an HDHomeRun by broadcast)');
        const m3u = get(ctx.env, 'FAST_M3U_URL');
        if (m3u && !tuners.some((t) => t.Url === m3u)) {
            changes.push(change('jellyfin', 'tuner M3U (FAST channels)', 'create', [`url: ${m3u}`], async () => {
                await c.post('/LiveTv/TunerHosts', { json: { Type: 'm3u', Url: m3u, ImportFavoritesOnly: false, AllowHWTranscoding: true, AllowStreamSharing: true, TunerCount: Number(get(ctx.env, 'FAST_M3U_TUNERS', '4')) } });
            }));
        }
        const providers = ltv.ListingProviders ?? [];
        const xmltv = get(ctx.env, 'XMLTV_URL');
        if (xmltv && !providers.some((p) => p.Type === 'xmltv' && p.Path === xmltv)) {
            changes.push(change('jellyfin', 'guide XMLTV', 'create', [`path: ${xmltv}`], async () => {
                await c.post('/LiveTv/ListingProviders', { json: { Type: 'xmltv', Path: xmltv, EnableAllTuners: true } });
            }));
        }
        const sdUser = get(ctx.env, 'SCHEDULES_DIRECT_USER');
        const sdLineup = get(ctx.env, 'SCHEDULES_DIRECT_LINEUP');
        if (sdUser && sdLineup && !providers.some((p) => p.Type === 'SchedulesDirect')) {
            changes.push(change('jellyfin', 'guide Schedules Direct', 'create', [`user: ${sdUser}`, `lineup: ${sdLineup}`], async () => {
                await c.post('/LiveTv/ListingProviders', {
                    query: { pw: envOrThrow(ctx, 'SCHEDULES_DIRECT_PASSWORD'), validateListings: true, validateLogin: true },
                    json: { Type: 'SchedulesDirect', Username: sdUser, ListingsId: sdLineup, ZipCode: get(ctx.env, 'SCHEDULES_DIRECT_ZIP', ''), Country: 'USA', EnableAllTuners: true },
                });
            }));
        }
        else if (!xmltv && !sdUser)
            note(ctx, 'jellyfin', 'manual', 'Live TV guide: set SCHEDULES_DIRECT_USER/PASSWORD/LINEUP (paid, best for OTA) or XMLTV_URL (FastChannels exports one) in .env');
        // plugins: repository + package (needs a Jellyfin restart to load)
        const repos = (await c.get('/Repositories')).body;
        const plugins = (await c.get('/Plugins')).body;
        const sysInfo = (await c.get('/System/Info')).body;
        for (const p of j.plugins) {
            if (!repos.some((r) => r.Url === p.repositoryUrl)) {
                changes.push(change('jellyfin', `plugin repository ${p.repositoryName}`, 'create', [`url: ${p.repositoryUrl}`], async () => {
                    const fresh = (await c.get('/Repositories')).body;
                    await c.post('/Repositories', { json: [...fresh, { Name: p.repositoryName, Url: p.repositoryUrl, Enabled: true }] });
                }));
            }
            if (plugins.some((x) => x.Name === p.name))
                continue;
            if (sysInfo.HasPendingRestart) {
                note(ctx, 'jellyfin', 'manual', `restart Jellyfin to load pending plugin installs (${p.name}): docker compose restart jellyfin`);
                continue;
            }
            changes.push(change('jellyfin', `plugin ${p.name}`, 'create', ['install from repository; restart Jellyfin afterwards'], async () => {
                const pkgs = (await c.get('/Packages')).body;
                const pkg = pkgs.find((x) => x.name === p.name);
                if (!pkg) {
                    note(ctx, 'jellyfin', 'warn', `package "${p.name}" not offered by the configured repositories (Jellyfin 12 build not published yet?) — install it later from Dashboard → Plugins → Catalog`);
                    return;
                }
                await c.post(`/Packages/Installed/${encodeURIComponent(p.name)}`, { query: { assemblyGuid: pkg.guid, repositoryUrl: p.repositoryUrl } });
                note(ctx, 'jellyfin', 'manual', `restart Jellyfin to load ${p.name}: docker compose restart jellyfin`);
            }));
        }
        // extra profiles (passwords from .env); evsiu Media's own "Add profile" flow is the usual way
        const users = (await c.get('/Users')).body;
        ctx.state.jellyfin.users = users.map((u) => ({ id: u.Id, name: u.Name }));
        for (const u of j.users) {
            const wantPolicy = {
                IsAdministrator: false,
                EnableContentDeletion: false,
                EnableLiveTvAccess: u.liveTv ?? true,
                EnableLiveTvManagement: false,
                EnableRemoteAccess: true,
                RemoteClientBitrateLimit: (u.remoteMbps ?? 8) * 1_000_000,
                MaxActiveSessions: u.maxSessions ?? 2,
                ...(u.maxParentalRating !== undefined ? { MaxParentalRating: u.maxParentalRating } : {}),
            };
            const existing = users.find((x) => x.Name === u.name);
            if (!existing) {
                if (!get(ctx.env, u.passwordEnv)) {
                    note(ctx, 'jellyfin', 'warn', `user ${u.name} skipped: ${u.passwordEnv} not set`);
                    continue;
                }
                changes.push(change('jellyfin', `user ${u.name}`, 'create', Object.entries(wantPolicy).map(([k, v]) => `policy.${k}: ${JSON.stringify(v)}`), async () => {
                    const created = (await c.post('/Users/New', { json: { Name: u.name, Password: envOrThrow(ctx, u.passwordEnv) } })).body;
                    await c.post(`/Users/${created.Id}/Policy`, { json: { ...created.Policy, ...wantPolicy } });
                }));
            }
            else {
                const d = subsetDiff(existing.Policy ?? {}, wantPolicy);
                if (d.length)
                    changes.push(change('jellyfin', `user ${u.name} policy`, 'update', d, async () => {
                        const fresh = (await c.get(`/Users/${existing.Id}`)).body;
                        await c.post(`/Users/${existing.Id}/Policy`, { json: { ...fresh.Policy, ...wantPolicy } });
                    }));
            }
        }
        if (!deepEqual(info.Version?.split('.')[0], '12'))
            note(ctx, 'jellyfin', 'warn', `server reports ${info.Version}; this bundle expects Jellyfin 12.x (deploy/.env.example JELLYFIN_TAG)`);
        return changes;
    },
};
