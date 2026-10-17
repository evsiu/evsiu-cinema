// Fakes for the services without a published OpenAPI document (validated against specs/derived/*.json):
// Sportarr, qBittorrent, NzbDav, Maintainerr, Bazarr, Cleanuparr, and the evsiu BFF's /healthz.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { FakeServer, HttpStatus, id, type FakeReq } from './server.js';
import type { SpecValidator } from '../contract/validator.js';
import { qbitVerify } from '../../src/seed.js';

export function sportarrFake(spec: SpecValidator, apiKey: string) {
  const s = new FakeServer('sportarr', spec);
  const state = { roots: [] as any[], clients: [] as any[], notifications: [] as any[] };
  s.auth = (r) => r.headers['x-api-key'] === apiKey;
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
    settings: { general: { use_radarr: false, use_sonarr: false, serie_default_enabled: false, serie_default_profile: '', movie_default_enabled: false, movie_default_profile: '', enabled_providers: [] as string[] }, radarr: { ip: '127.0.0.1', port: 7878, base_url: '/', ssl: false, apikey: '' }, sonarr: { ip: '127.0.0.1', port: 8989, base_url: '/', ssl: false, apikey: '' } } as Record<string, Record<string, unknown>>,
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
  s.on('GET', '/healthz', () => ({ json: { ok: true, mode: 'live' } }));
  return { server: s };
}
