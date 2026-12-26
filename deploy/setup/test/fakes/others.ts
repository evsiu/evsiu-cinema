// Fakes for the services without a published OpenAPI document (validated against specs/derived/*.json):
// Sportarr, qBittorrent, NzbDav, Maintainerr, Bazarr, Cleanuparr, and the evsiu BFF's /healthz — plus AltMount
// (published /api spec + derived /live and /sabnzbd/api).
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { FakeServer, HttpStatus, id, type FakeReq } from './server.js';
import type { SpecValidator } from '../contract/validator.js';
import { qbitVerify } from '../../src/seed.js';
import YAML from 'yaml';

export function sportarrFake(spec: SpecValidator, apiKey: string) {
  const s = new FakeServer('sportarr', spec);
  const state = {
    roots: [] as any[],
    clients: [] as any[],
    notifications: [] as any[],
    // 4.1.x sends mediaManagementSettings as JSON text
    settings: { mediaManagementSettings: JSON.stringify({ renameEvents: false, standardFileFormat: '{Series} - {Season}{Episode}{Part} - {Event Title} - {Quality Full}' }), downloadMonitorPollSeconds: 30 } as Record<string, unknown>,
    metadata: [{ id: 1, name: 'Kodi (XBMC) / Emby', enabled: false }] as any[],
  };
  s.auth = (r) => r.headers['x-api-key'] === apiKey;
  s.on('GET', '/api/settings', () => ({ json: state.settings }));
  s.on('PUT', '/api/settings', (r) => {
    state.settings = r.json as Record<string, unknown>;
    return { json: state.settings };
  });
  s.on('GET', '/api/metadata', () => ({ json: state.metadata }));
  s.on('PUT', '/api/metadata/{id}', (r) => {
    const i = state.metadata.findIndex((x) => String(x.id) === r.params.id);
    if (i < 0) throw new HttpStatus(404);
    state.metadata[i] = { ...r.json, id: state.metadata[i].id };
    return { json: state.metadata[i] };
  });
  s.on('GET', '/api/system/status', () => ({ json: { appName: 'Sportarr', version: '4.1.10.1120', isDocker: true } }));
  s.on('GET', '/api/rootfolder', () => ({ json: state.roots }));
  s.on('POST', '/api/rootfolder', (r) => {
    const x = { ...r.json, id: id(), accessible: true, freeSpace: 0, totalSpace: 0 };
    state.roots.push(x);
    return { status: 201, json: x };
  });
  for (const [path, list] of [['/api/downloadclient', state.clients], ['/api/notification', state.notifications]] as const) {
    s.on('GET', path, () => ({ json: list }));
    s.on('POST', path, (r) => {
      const x = { ...r.json, id: id() };
      (list as any[]).push(x);
      return { status: 201, json: x };
    });
    s.on('PUT', `${path}/{id}`, (r) => {
      const i = (list as any[]).findIndex((x) => String(x.id) === r.params.id);
      if (i < 0) throw new HttpStatus(404);
      (list as any[])[i] = { ...r.json, id: (list as any[])[i].id };
      return { json: (list as any[])[i] };
    });
    if (path === '/api/downloadclient') {
      s.on('DELETE', `${path}/{id}`, (r) => {
        const i = (list as any[]).findIndex((x) => String(x.id) === r.params.id);
        if (i < 0) throw new HttpStatus(404);
        (list as any[]).splice(i, 1);
        return { status: 204, text: '' };
      });
    }
  }
  return { server: s, state };
}

export function qbitFake(spec: SpecValidator, confPath: string) {
  const s = new FakeServer('qbittorrent', spec);
  // defaults from the wiki's example preferences response
  const state = {
    sids: new Set<string>(),
    prefs: { current_network_interface: '', save_path: '/downloads/', temp_path_enabled: false, auto_tmm_enabled: false, torrent_changed_tmm_enabled: true, category_changed_tmm_enabled: false, save_path_changed_tmm_enabled: false, preallocate_all: false, incomplete_files_ext: false, queueing_enabled: true, max_active_downloads: 3, max_active_torrents: 5, max_active_uploads: 3, dont_count_slow_torrents: false, max_connec: 500, max_ratio_enabled: false, max_ratio: -1, max_seeding_time_enabled: false, max_seeding_time: -1, max_ratio_act: 0, upnp: true, random_port: false, web_ui_upnp: false, encryption: 0, dht: true, pex: true, lsd: true, bypass_local_auth: false, bypass_auth_subnet_whitelist_enabled: false, resolve_peer_countries: true } as Record<string, unknown>,
    categories: {} as Record<string, { name: string; savePath: string }>,
  };
  s.auth = (r) => state.sids.has(r.cookies.SID ?? '');
  s.public.add('POST /api/v2/auth/login');
  s.on('POST', '/api/v2/auth/login', (r) => {
    if (!existsSync(confPath)) return { text: 'Fails.' };
    const m = /WebUI\\Username=(.*)\n[\s\S]*WebUI\\Password_PBKDF2="@ByteArray\(([^)]+)\)"/.exec(readFileSync(confPath, 'utf8'));
    if (!m || m[1] !== r.form.username || !qbitVerify(String(r.form.password), m[2]!)) return { text: 'Fails.' };
    const sid = randomBytes(12).toString('hex');
    state.sids.add(sid);
    return { text: 'Ok.', headers: { 'set-cookie': `SID=${sid}; HttpOnly; path=/` } };
  });
  s.on('GET', '/api/v2/app/preferences', () => ({ json: state.prefs }));
  s.on('POST', '/api/v2/app/setPreferences', (r) => {
    Object.assign(state.prefs, JSON.parse(String(r.form.json)));
    return { text: '' };
  });
  s.on('GET', '/api/v2/torrents/categories', () => ({ json: state.categories }));
  s.on('POST', '/api/v2/torrents/createCategory', (r) => {
    const c = String(r.form.category);
    if (state.categories[c]) throw new HttpStatus(409, 'exists');
    state.categories[c] = { name: c, savePath: String(r.form.savePath ?? '') };
    return { text: '' };
  });
  s.on('POST', '/api/v2/torrents/editCategory', (r) => {
    const c = String(r.form.category);
    if (!state.categories[c]) throw new HttpStatus(409, 'no such category');
    state.categories[c]!.savePath = String(r.form.savePath);
    return { text: '' };
  });
  return { server: s, state };
}

export function nzbdavFake(spec: SpecValidator, backendKey: string) {
  const s = new FakeServer('nzbdav', spec);
  const state = { accounts: [] as { username: string; type: string }[], config: new Map<string, string>() };
  s.auth = (r) => r.headers['x-api-key'] === backendKey;
  s.on('POST', '/api/is-onboarding', () => ({ json: { status: true, isOnboarding: !state.accounts.some((a) => a.type.toLowerCase() === 'admin') } }));
  s.on('POST', '/api/create-account', (r) => {
    state.accounts.push({ username: String(r.form.username).toLowerCase(), type: String(r.form.type) });
    return { json: { status: true } };
  });
  s.on('POST', '/api/get-config', (r) => {
    const keys = ([] as string[]).concat(r.form['config-keys'] ?? []);
    return { json: { status: true, configItems: keys.filter((k) => state.config.has(k)).map((k) => ({ configName: k, configValue: state.config.get(k)! })) } };
  });
  s.on('POST', '/api/update-config', (r) => {
    for (const [k, v] of Object.entries(r.form)) state.config.set(k, k === 'webdav.pass' ? createHash('sha256').update(String(v)).digest('hex') : String(v));
    return { json: { status: true } };
  });
  return { server: s, state };
}

export function maintainerrFake(spec: SpecValidator) {
  const s = new FakeServer('maintainerr', spec);
  const state = { settings: { id: 1, applicationTitle: 'Maintainerr', media_server_type: null, jellyfin_url: '', jellyfin_api_key: '', jellyfin_user_id: '', seerr_url: '', seerr_api_key: '' } as Record<string, unknown>, servers: { radarr: [] as any[], sonarr: [] as any[], sportarr: [] as any[] }, rules: [] as any[] };
  s.on('GET', '/api/settings', () => ({ json: state.settings }));
  s.on('PATCH', '/api/settings', (r) => ((state.settings = { ...state.settings, ...r.json }), { json: { status: 'OK', code: 1 } }));
  s.on('POST', '/api/settings/jellyfin', (r) => ((state.settings = { ...state.settings, ...r.json }), { status: 201, json: { status: 'OK', code: 1 } }));
  s.on('POST', '/api/settings/seerr', (r) => ((state.settings = { ...state.settings, seerr_url: r.json.url, seerr_api_key: r.json.api_key }), { status: 201, json: { status: 'OK', code: 1 } }));
  s.on('GET', '/api/settings/{kind}', (r) => ({ json: state.servers[r.params.kind as 'radarr'] }));
  s.on('POST', '/api/settings/{kind}', (r) => {
    const x = { ...r.json, id: id() };
    state.servers[r.params.kind as 'radarr'].push(x);
    return { status: 201, json: { status: 'OK', code: 1, data: x } };
  });
  s.on('PUT', '/api/settings/{kind}/{id}', (r) => {
    const list = state.servers[r.params.kind as 'radarr'];
    const i = list.findIndex((x) => String(x.id) === r.params.id);
    list[i] = { ...r.json, id: list[i].id };
    return { json: { status: 'OK', code: 1 } };
  });
  const store = (g: any) => ({ ...g, rules: (g.rules as any[]).map((rule) => ({ id: id(), ruleJson: JSON.stringify(rule), section: rule.section, ruleGroupId: g.id, isActive: true })) });
  s.on('GET', '/api/rules', () => ({ json: state.rules }));
  s.on('POST', '/api/rules', (r) => {
    const g = store({ ...r.json, id: id() });
    state.rules.push(g);
    return { status: 201, json: { code: 1, result: 'Success' } };
  });
  s.on('PUT', '/api/rules', (r) => {
    const i = state.rules.findIndex((x) => x.id === r.json.id);
    if (i < 0) throw new HttpStatus(404);
    state.rules[i] = store(r.json);
    return { json: { code: 1, result: 'Success' } };
  });
  return { server: s, state };
}

export function bazarrFake(spec: SpecValidator, apiKey: string) {
  const s = new FakeServer('bazarr', spec);
  const state = {
    settings: { general: { use_radarr: false, use_sonarr: false, serie_default_enabled: false, serie_default_profile: '', movie_default_enabled: false, movie_default_profile: '', enabled_providers: [] as string[], adaptive_searching: true }, radarr: { ip: '127.0.0.1', port: 7878, base_url: '/', ssl: false, apikey: '' }, sonarr: { ip: '127.0.0.1', port: 8989, base_url: '/', ssl: false, apikey: '' } } as Record<string, Record<string, unknown>>,
    profiles: [] as any[],
    enabled: [] as string[],
  };
  s.auth = (r) => r.headers['x-api-key'] === apiKey;
  s.on('GET', '/api/system/settings', () => ({ json: state.settings }));
  const listKeys = new Set(['enabled_providers']);
  s.on('POST', '/api/system/settings', (r) => {
    for (const [k, raw] of Object.entries(r.form)) {
      if (k === 'languages-enabled') state.enabled = ([] as string[]).concat(raw);
      else if (k === 'languages-profiles') state.profiles = JSON.parse(String(raw));
      else if (k.startsWith('settings-')) {
        const [, section, key] = k.split('-') as [string, string, string];
        let v: unknown = listKeys.has(key) ? ([] as string[]).concat(raw) : Array.isArray(raw) ? raw[0] : raw;
        if (v === 'true') v = true;
        else if (v === 'false') v = false;
        else if (typeof v === 'string' && /^-?\d+$/.test(v)) v = Number(v);
        (state.settings[section] ??= {})[key] = v;
      }
    }
    // The real one (1.6.2, sonarr/info.py) rewrites "/" as "" as soon as it calls Radarr/Sonarr.
    for (const a of ['radarr', 'sonarr']) if (state.settings[a]!.apikey && state.settings[a]!.base_url === '/') state.settings[a]!.base_url = '';
    return { status: 204 };
  });
  s.on('GET', '/api/system/languages/profiles', () => ({ json: state.profiles }));
  return { server: s, state };
}

export function cleanuparrFake(spec: SpecValidator) {
  const s = new FakeServer('cleanuparr', spec);
  const state = {
    account: null as null | { username: string; password: string; setupCompleted: boolean },
    tokens: new Set<string>(),
    arr: { radarr: [] as any[], sonarr: [] as any[], sportarr: [] as any[] } as Record<string, any[]>,
    clients: [] as any[],
    qc: { id: randomUUID(), enabled: false, cronExpression: '0 0/5 * * * ?', useAdvancedScheduling: false, failedImport: { maxStrikes: 0, ignorePrivate: false, deletePrivate: false, skipIfNotFoundInClient: true, patterns: [], patternMode: 'Include', changeCategory: false, forceImport: false, forceImportMaxTries: 3 }, downloadingMetadataMaxStrikes: 0, errored: { maxStrikes: 0, ignorePrivate: false, deletePrivate: false, changeCategory: false }, processNoContentId: false, ignoredDownloads: [] } as Record<string, any>,
  };
  s.auth = (r: FakeReq) => state.tokens.has(String(r.headers.authorization ?? '').replace(/^Bearer /, ''));
  ['GET /api/auth/status', 'POST /api/auth/setup/account', 'POST /api/auth/setup/complete', 'POST /api/auth/login'].forEach((k) => s.public.add(k));
  s.on('GET', '/api/auth/status', () => ({ json: { setupCompleted: !!state.account?.setupCompleted, plexLinked: false, authBypassActive: false, oidcEnabled: false } }));
  s.on('POST', '/api/auth/setup/account', (r) => {
    if (state.account) throw new HttpStatus(409, { title: 'Account already exists' });
    state.account = { username: r.json.username, password: r.json.password, setupCompleted: false };
    return { status: 201, json: { userId: randomUUID() } };
  });
  s.on('POST', '/api/auth/setup/complete', () => {
    if (!state.account) throw new HttpStatus(400);
    state.account.setupCompleted = true;
    return { json: { message: 'Setup complete' } };
  });
  s.on('POST', '/api/auth/login', (r) => {
    const a = state.account;
    if (!a?.setupCompleted || a.username.toLowerCase() !== String(r.json.username).toLowerCase() || a.password !== r.json.password) throw new HttpStatus(401, { title: 'Invalid credentials' });
    const t = randomBytes(24).toString('base64url');
    state.tokens.add(t);
    return { json: { requiresTwoFactor: false, tokens: { accessToken: t, refreshToken: 'r', expiresIn: 900 } } };
  });
  const maskKey = (x: any) => ({ ...x, apiKey: '••••••••' });
  s.on('GET', '/api/configuration/{kind}', (r) => ({ json: { id: randomUUID(), type: r.params.kind, failedImportMaxStrikes: -1, instances: (state.arr[r.params.kind!] ?? []).map(maskKey) } }));
  s.on('POST', '/api/configuration/{kind}/instances', (r) => {
    const x = { ...r.json, id: randomUUID() };
    state.arr[r.params.kind!]!.push(x);
    return { status: 201, json: maskKey(x) };
  });
  s.on('PUT', '/api/configuration/{kind}/instances/{id}', (r) => {
    const list = state.arr[r.params.kind!]!;
    const i = list.findIndex((x) => x.id === r.params.id);
    if (i < 0) throw new HttpStatus(404);
    list[i] = { ...r.json, id: list[i].id };
    return { json: maskKey(list[i]) };
  });
  const maskClient = (x: any) => ({ ...x, password: x.password ? '••••••••' : x.password, type: 'Torrent' });
  s.on('GET', '/api/configuration/download_client', () => ({ json: { clients: state.clients.map(maskClient) } }));
  s.on('POST', '/api/configuration/download_client', (r) => {
    const x = { ...r.json, host: r.json.host.endsWith('/') ? r.json.host : `${r.json.host}/`, id: randomUUID() };
    state.clients.push(x);
    return { status: 201, json: maskClient(x) };
  });
  s.on('PUT', '/api/configuration/download_client/{id}', (r) => {
    const i = state.clients.findIndex((x) => x.id === r.params.id);
    state.clients[i] = { ...r.json, id: state.clients[i].id };
    return { json: maskClient(state.clients[i]) };
  });
  s.on('GET', '/api/configuration/queue_cleaner', () => ({ json: state.qc }));
  s.on('PUT', '/api/configuration/queue_cleaner', (r) => ((state.qc = { ...r.json, id: state.qc.id }), { json: state.qc }));
  return { server: s, state };
}

export function evsiuFake(spec: SpecValidator) {
  const s = new FakeServer('evsiu-cinema', spec);
  /** running: false = not started yet; token: the ARR_WEBHOOK_TOKEN it was started with */
  const state = { running: true, token: undefined as string | undefined };
  s.on('GET', '/healthz', () => ({ json: { ok: true, mode: 'live' } }));
  s.on('GET', '/api/hooks/sab/api', () => (state.running ? { json: { version: '4.5.0' } } : { status: 502, json: {} }));
  s.on('POST', '/api/hooks/arr', (r) => (state.running && (state.token === undefined || r.headers['x-evsiu-hook'] === state.token) ? { json: { ok: true, test: true } } : { status: 401, json: { error: 'bad token' } }));
  return { server: s, state };
}

// AltMount v0.3.2: /api/* against its published OpenAPI document, /live + /sabnzbd/api against the derived one.
// Like the real server it starts from /config/config.yaml (written by `seed`) when that file exists.
export function altmountFake(spec: SpecValidator, compat: SpecValidator, configPath: string) {
  const s = new FakeServer('altmount', spec, [compat]);
  // DefaultConfig() (internal/config/manager.go) for the parts the CLI touches, then the file over it
  const defaults: Record<string, any> = {
    webdav: { port: 8080, user: 'usenet', password: 'usenet', host: '' },
    api: { prefix: '/api', key_override: '' },
    auth: { login_required: true },
    mount_path: '',
    mount_type: 'none',
    import: { import_strategy: 'NONE', max_processor_workers: 2, queue_processing_interval_seconds: 5, segment_sample_percentage: 1 },
    health: { enabled: false, library_dir: '' },
    sabnzbd: { enabled: false, complete_dir: '/', categories: [{ name: 'Default', order: 0, priority: 0, dir: 'complete' }, { name: 'movies', order: 1, priority: 0, dir: 'movies' }, { name: 'tv', order: 2, priority: 0, dir: 'tv' }] },
    arrs: { enabled: false, radarr_instances: [], sonarr_instances: [] },
    providers: [],
  };
  const merge = (a: any, b: any): any => {
    if (!b || typeof b !== 'object' || Array.isArray(b) || !a || typeof a !== 'object' || Array.isArray(a)) return b === undefined ? a : b;
    const out = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = merge(a[k], v);
    return out;
  };
  // the file is read when the "container starts" = the first request (seed may run after the fake was created)
  let cfg: Record<string, any> | null = null;
  const state = {
    users: [] as { username: string; password: string }[],
    tokens: new Set<string>(),
    patches: [] as string[],
    get config(): Record<string, any> {
      cfg ??= merge(defaults, existsSync(configPath) ? YAML.parse(readFileSync(configPath, 'utf8')) : {});
      return cfg!;
    },
    set config(v: Record<string, any>) {
      cfg = v;
    },
  };
  const providerApi = (p: any) => ({ id: String(p.id), host: p.host, port: p.port, username: p.username, max_connections: p.max_connections, tls: !!p.tls, insecure_tls: !!p.insecure_tls, enabled: p.enabled !== false, password_set: !!p.password });
  const configApi = () => {
    const c = structuredClone(state.config);
    return { ...c, webdav: { ...c.webdav, password: c.webdav.password ? '********' : '' }, providers: c.providers.map(providerApi), api_key: 'user-api-key-from-db' };
  };
  s.auth = (r) => state.tokens.has(r.cookies.JWT ?? '');
  for (const k of ['GET /live', 'GET /auth/registration-status', 'POST /auth/register', 'POST /auth/login', 'GET /sabnzbd/api']) s.public.add(k);
  s.on('GET', '/live', () => ({ text: 'OK' }));
  s.on('GET', '/auth/registration-status', () => ({ json: { success: true, data: { registration_enabled: state.users.length === 0, user_count: state.users.length } } }));
  s.on('POST', '/auth/register', (r) => {
    if (state.users.length) throw new HttpStatus(403, { success: false, error: { message: 'User registration is disabled' } });
    if (String(r.json.password ?? '').length < 12) throw new HttpStatus(400, { success: false, error: { message: 'Password must be at least 12 characters' } });
    state.users.push({ username: r.json.username, password: r.json.password });
    return { json: { success: true, data: { message: 'Registration successful. API key generated automatically.', user: { id: '1', name: r.json.username, is_admin: true } } } };
  });
  s.on('POST', '/auth/login', (r) => {
    const u = state.users.find((x) => x.username === r.json.username && x.password === r.json.password);
    if (!u) throw new HttpStatus(401, { success: false, error: { message: 'Invalid credentials' } });
    const t = randomBytes(16).toString('hex');
    state.tokens.add(t);
    return { json: { success: true, data: { message: 'Login successful', user: { id: '1', name: u.username, is_admin: true } } }, headers: { 'set-cookie': `JWT=${t}; HttpOnly; Path=/` } };
  });
  s.on('GET', '/config', () => ({ json: { success: true, data: configApi() } }));
  s.on('PATCH', '/config/{section}', (r) => {
    state.patches.push(r.params.section!);
    const body = structuredClone(r.json);
    if (body.webdav && body.webdav.password === '') delete body.webdav.password; // "empty = keep" (handlePatchConfigSection)
    state.config = merge(state.config, body);
    return { json: { success: true, data: configApi() } };
  });
  s.on('POST', '/providers', (r) => {
    const p = { ...r.json, id: randomUUID() };
    state.config.providers.push(p);
    return { status: 201, json: { success: true, data: providerApi(p) } };
  });
  s.on('PUT', '/providers/{id}', (r) => {
    const i = state.config.providers.findIndex((p: any) => String(p.id) === r.params.id);
    if (i < 0) throw new HttpStatus(404, { success: false });
    state.config.providers[i] = { ...state.config.providers[i], ...r.json, password: r.json.password || state.config.providers[i].password };
    return { json: { success: true, data: providerApi(state.config.providers[i]) } };
  });
  s.on('GET', '/sabnzbd/api', (r) => {
    if (!state.config.sabnzbd.enabled) throw new HttpStatus(404, 'Not Found');
    const key = String(state.config.api.key_override ?? '');
    if (key.length !== 32 || r.query.get('apikey') !== key) return { json: { status: false, error: 'Invalid API key' } };
    return { json: { status: true, version: '4.5.0' } };
  });
  return { server: s, state };
}
