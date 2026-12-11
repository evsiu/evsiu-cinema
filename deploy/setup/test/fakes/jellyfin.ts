// Jellyfin 12.x fake (from the 12.2.0-labelled API document): startup wizard state machine, MediaBrowser Authorization header with Token, API keys,
// configuration sections, virtual folders, Live TV, repositories/packages (install → pending restart), users.
import { randomUUID, randomBytes } from 'node:crypto';
import { FakeServer, HttpStatus, type FakeReq } from './server.js';
import type { SpecValidator } from '../contract/validator.js';

export function jellyfinFake(spec: SpecValidator, admin: { user: string; password: string }) {
  const s = new FakeServer('jellyfin', spec);
  const serverId = randomUUID().replace(/-/g, '');
  const state = {
    wizard: false,
    tokens: new Set<string>(),
    keys: [] as { AppName: string; AccessToken: string; DateCreated: string; Id: number }[],
    users: [] as { Id: string; Name: string; Password: string; Policy: Record<string, unknown> }[],
    startup: { ServerName: '', UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' },
    config: {
      IsStartupWizardCompleted: false, ServerName: '', PreferredMetadataLanguage: 'en', MetadataCountryCode: 'US', MinResumePct: 5, MaxResumePct: 90, MinResumeDurationSeconds: 300,
      RemoteClientBitrateLimit: 0, QuickConnectAvailable: true, EnableMetrics: false, EnableSlowResponseWarning: true, SlowResponseThresholdMs: 500, ActivityLogRetentionDays: 30, LogFileRetentionDays: 3,
      ParallelImageEncodingLimit: 0, PluginRepositories: [] as unknown[],
      TrickplayOptions: { EnableHwAcceleration: false, EnableHwEncoding: false, EnableKeyFrameOnlyExtraction: false, ScanBehavior: 'NonBlocking', ProcessPriority: 'BelowNormal', Interval: 10000, WidthResolutions: [320], TileWidth: 10, TileHeight: 10, Qscale: 4, JpegQuality: 90, ProcessThreads: 1 },
    } as Record<string, unknown>,
    encoding: {
      EncodingThreadCount: -1, TranscodingTempPath: '', EnableFallbackFont: false, DownMixAudioBoost: 2, DownMixStereoAlgorithm: 'None', MaxMuxingQueueSize: 2048, EnableThrottling: false, ThrottleDelaySeconds: 180,
      EnableSegmentDeletion: false, SegmentKeepSeconds: 720, HardwareAccelerationType: 'none', VaapiDevice: '/dev/dri/renderD128', QsvDevice: '', EnableTonemapping: false, EnableVppTonemapping: false,
      TonemappingAlgorithm: 'bt2390', TonemappingMode: 'auto', TonemappingRange: 'auto', H264Crf: 23, H265Crf: 28, EncoderPreset: 'auto', DeinterlaceDoubleRate: false, DeinterlaceMethod: 'yadif',
      EnableDecodingColorDepth10Hevc: true, EnableDecodingColorDepth10Vp9: true, EnableDecodingColorDepth10HevcRext: false, EnableDecodingColorDepth12HevcRext: false, PreferSystemNativeHwDecoder: true,
      EnableIntelLowPowerH264HwEncoder: false, EnableIntelLowPowerHevcHwEncoder: false, EnableHardwareEncoding: true, AllowHevcEncoding: false, AllowAv1Encoding: false, EnableSubtitleExtraction: true,
      HardwareDecodingCodecs: ['h264', 'vc1'],
    } as Record<string, unknown>,
    livetv: { GuideDays: 0, RecordingPath: '', PrePaddingSeconds: 0, PostPaddingSeconds: 0, SaveRecordingNFO: true, SaveRecordingImages: true, TunerHosts: [] as Record<string, unknown>[], ListingProviders: [] as Record<string, unknown>[] } as Record<string, any>,
    folders: [] as { Name: string; Locations: string[]; CollectionType: string; LibraryOptions: Record<string, unknown>; ItemId: string }[],
    repositories: [{ Name: 'Jellyfin Stable', Url: 'https://repo.jellyfin.org/files/plugin/manifest.json', Enabled: true }],
    plugins: [] as { Name: string; Version: string; Id: string; CanUninstall: boolean; HasImage: boolean; Status: string }[],
    packages: [{ name: 'Intro Skipper', guid: 'c83d86bb-a1e0-4c35-a113-e2101cf4ee6b', description: 'intros', overview: '', owner: 'intro-skipper', category: 'General', versions: [], imageUrl: '' }],
    pendingRestart: false,
  };
  const tokenOf = (r: FakeReq) => /Token="([^"]+)"/.exec(String(r.headers.authorization ?? ''))?.[1];
  s.auth = (r) => {
    const t = tokenOf(r);
    return !!t && (state.tokens.has(t) || state.keys.some((k) => k.AccessToken === t));
  };
  const pub = (k: string) => s.public.add(k);
  ['GET /System/Info/Public', 'POST /Users/AuthenticateByName', 'GET /Startup/Configuration', 'POST /Startup/Configuration', 'GET /Startup/User', 'POST /Startup/User', 'POST /Startup/RemoteAccess', 'POST /Startup/Complete'].forEach(pub);
  const wizardOnly = () => {
    if (state.wizard) throw new HttpStatus(401, { error: 'wizard done' });
  };
  const userDto = (u: (typeof state.users)[number]) => ({ Name: u.Name, ServerId: serverId, Id: u.Id, HasPassword: true, HasConfiguredPassword: true, Policy: u.Policy });
  const defaultPolicy = (admin: boolean) => ({ IsAdministrator: admin, IsHidden: false, IsDisabled: false, EnableRemoteAccess: true, EnableLiveTvAccess: true, EnableLiveTvManagement: admin, EnableContentDeletion: false, RemoteClientBitrateLimit: 0, MaxActiveSessions: 0, AuthenticationProviderId: 'Jellyfin.Server.Implementations.Users.DefaultAuthenticationProvider', PasswordResetProviderId: 'Jellyfin.Server.Implementations.Users.DefaultPasswordResetProvider' });

  s.on('GET', '/System/Info/Public', () => ({ json: { LocalAddress: 'http://jellyfin:8096', ServerName: state.config.ServerName || 'jellyfin', Version: '12.2.0', ProductName: 'Jellyfin Server', OperatingSystem: '', Id: serverId, StartupWizardCompleted: state.wizard } }));
  s.on('GET', '/Startup/Configuration', () => (wizardOnly(), { json: state.startup }));
  s.on('POST', '/Startup/Configuration', (r) => {
    wizardOnly();
    Object.assign(state.startup, r.json);
    state.config.ServerName = r.json.ServerName;
    return {};
  });
  s.on('GET', '/Startup/User', () => {
    wizardOnly();
    if (!state.users.length) state.users.push({ Id: randomUUID(), Name: 'root', Password: '', Policy: defaultPolicy(true) });
    return { json: { Name: state.users[0]!.Name, Password: '' } };
  });
  s.on('POST', '/Startup/User', (r) => {
    wizardOnly();
    if (!state.users.length) throw new HttpStatus(400, { error: 'GET /Startup/User first' });
    state.users[0]!.Name = r.json.Name;
    state.users[0]!.Password = r.json.Password;
    return {};
  });
  s.on('POST', '/Startup/RemoteAccess', () => (wizardOnly(), {}));
  s.on('POST', '/Startup/Complete', () => {
    wizardOnly();
    state.wizard = true;
    state.config.IsStartupWizardCompleted = true;
    return {};
  });
  s.on('POST', '/Users/AuthenticateByName', (r) => {
    const u = state.users.find((x) => x.Name === r.json.Username && x.Password === r.json.Pw);
    if (!state.wizard || !u) throw new HttpStatus(401, { error: 'bad credentials' });
    const t = randomBytes(16).toString('hex');
    state.tokens.add(t);
    return { json: { User: userDto(u), AccessToken: t, ServerId: serverId } };
  });
  s.on('GET', '/Auth/Keys', () => ({ json: { Items: state.keys, TotalRecordCount: state.keys.length, StartIndex: 0 } }));
  s.on('POST', '/Auth/Keys', (r) => {
    state.keys.push({ AppName: r.query.get('app')!, AccessToken: randomBytes(16).toString('hex'), DateCreated: new Date().toISOString(), Id: state.keys.length + 1 });
    return {};
  });
  s.on('GET', '/System/Configuration', () => ({ json: state.config }));
  s.on('POST', '/System/Configuration', (r) => ((state.config = r.json), {}));
  s.on('GET', '/System/Configuration/{key}', (r) => {
    if (r.params.key === 'encoding') return { json: state.encoding };
    if (r.params.key === 'livetv') return { json: state.livetv };
    throw new HttpStatus(404);
  });
  s.on('POST', '/System/Configuration/{key}', (r) => {
    if (r.params.key === 'encoding') state.encoding = r.json;
    else if (r.params.key === 'livetv') state.livetv = r.json;
    else throw new HttpStatus(404);
    return {};
  });
  s.on('GET', '/Library/VirtualFolders', () => ({ json: state.folders }));
  s.on('POST', '/Library/VirtualFolders', (r) => {
    const name = r.query.get('name')!;
    if (state.folders.some((f) => f.Name === name)) throw new HttpStatus(400, { error: 'exists' });
    const opts = { ...(r.json?.LibraryOptions ?? {}) };
    delete opts.PathInfos;
    state.folders.push({ Name: name, Locations: r.query.getAll('paths'), CollectionType: r.query.get('collectionType') ?? 'mixed', LibraryOptions: opts, ItemId: randomUUID().replace(/-/g, '') });
    return {};
  });
  s.on('POST', '/Library/VirtualFolders/LibraryOptions', (r) => {
    const f = state.folders.find((x) => x.ItemId === String(r.json.Id).replace(/-/g, ''));
    if (!f) throw new HttpStatus(404);
    f.LibraryOptions = r.json.LibraryOptions;
    return {};
  });
  s.on('POST', '/Library/VirtualFolders/Paths', (r) => {
    const f = state.folders.find((x) => x.Name === r.json.Name);
    if (!f) throw new HttpStatus(404);
    f.Locations.push(r.json.PathInfo?.Path ?? r.json.Path);
    return {};
  });
  s.on('POST', '/LiveTv/TunerHosts', (r) => {
    const t = { ...r.json, Id: randomUUID().replace(/-/g, '') };
    state.livetv.TunerHosts.push(t);
    return { json: t };
  });
  s.on('POST', '/LiveTv/ListingProviders', (r) => {
    const p = { ...r.json, Id: randomUUID().replace(/-/g, '') };
    state.livetv.ListingProviders.push(p);
    return { json: p };
  });
  s.on('GET', '/Repositories', () => ({ json: state.repositories }));
  s.on('POST', '/Repositories', (r) => ((state.repositories = r.json), {}));
  s.on('GET', '/Plugins', () => ({ json: state.plugins }));
  s.on('GET', '/System/Info', () => ({ json: { ServerName: state.config.ServerName, Version: '12.2.0', Id: serverId, StartupWizardCompleted: state.wizard, HasPendingRestart: state.pendingRestart, IsShuttingDown: false, SupportsLibraryMonitor: true, CanSelfRestart: true, CanLaunchWebBrowser: false } }));
  s.on('GET', '/Packages', () => ({ json: state.repositories.some((r) => r.Url.includes('intro-skipper')) ? state.packages : [] }));
  s.on('POST', '/Packages/Installed/{name}', (r) => {
    if (!state.packages.some((p) => p.name === r.params.name)) throw new HttpStatus(404);
    state.pendingRestart = true;
    return {};
  });
  s.on('GET', '/Users', () => ({ json: state.users.map(userDto) }));
  s.on('GET', '/Users/{userId}', (r) => {
    const u = state.users.find((x) => x.Id === r.params.userId);
    if (!u) throw new HttpStatus(404);
    return { json: userDto(u) };
  });
  s.on('POST', '/Users/New', (r) => {
    const u = { Id: randomUUID(), Name: r.json.Name, Password: r.json.Password ?? '', Policy: defaultPolicy(false) };
    state.users.push(u);
    return { json: userDto(u) };
  });
  s.on('POST', '/Users/{userId}/Policy', (r) => {
    const u = state.users.find((x) => x.Id === r.params.userId);
    if (!u) throw new HttpStatus(404);
    u.Policy = r.json;
    return {};
  });
  /** simulate the restart Edison does after a plugin install */
  const restart = () => {
    if (state.pendingRestart) state.plugins.push({ Name: 'Intro Skipper', Version: '1.12.0.0', Id: 'c83d86bb-a1e0-4c35-a113-e2101cf4ee6b', CanUninstall: true, HasImage: true, Status: 'Active' });
    state.pendingRestart = false;
  };
  return { server: s, state, restart };
}
