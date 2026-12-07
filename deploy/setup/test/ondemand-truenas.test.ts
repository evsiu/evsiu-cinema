// deploy/truenas/ondemand-install.sh (the "evsiu-ondemand" TrueNAS app + API configuration of the apps Edison already
// runs). Its embedded Python configurator runs against the contract fakes: every request is validated against the
// published OpenAPI documents (Radarr, Sonarr, Prowlarr, Jellyfin, AltMount) or the source-derived ones (Maintainerr,
// Cleanuparr, qBittorrent; the extra operations it uses are in test/ondemand/*.json). Then the whole bash script runs
// for real with stub `docker` / `midclt` / `ss` / `findmnt` on PATH, answering its prompts on stdin.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer as netServer, type Server as NetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpecValidator } from './contract/validator.js';
import { loadSpecs, SPECS } from './harness.js';
import { servarrFake } from './fakes/servarr.js';
import { altmountFake, maintainerrFake, cleanuparrFake } from './fakes/others.js';
import { FakeServer, HttpStatus, id, type CallRecord } from './fakes/server.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, '../../truenas/ondemand-install.sh');
const DIAG = resolve(HERE, '../../truenas/ondemand-diagnose.sh');
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const run = promisify(execFile);

const KEYS = { radarr: 'a'.repeat(32), sonarr: 'b'.repeat(32), prowlarr: 'c'.repeat(32), seerr: 'seerrkey000000000000000000000000', jellyfin: 'd'.repeat(32), sportarr: 'e'.repeat(32) };
const USENET = { user: 'usenet-user-77', pass: 'usenet-pass-8d0e1b77' };
const QBIT = { user: 'edison', pass: 'qbit-pass-41c9' };

/** the Python configurator exactly as the script writes it */
function extractPython(dir: string): string {
  const s = readFileSync(SCRIPT, 'utf8');
  const a = s.indexOf("<<'PY_EOF'\n") + "<<'PY_EOF'\n".length;
  const b = s.indexOf('\nPY_EOF\n', a);
  const p = join(dir, 'ondemand.py');
  writeFileSync(p, s.slice(a, b + 1));
  return p;
}

function extraSpec(name: string, file: string) {
  return SpecValidator.load(name, join(HERE, 'ondemand', file), 'derived');
}

/** qBittorrent 5.2.4 knows excluded_file_names(_enabled) (src/webui/api/appcontroller.cpp @release-5.2.4, lines
 * 213-214 / 670-672); the wiki page the derived spec comes from (5.0) predates them: add exactly those two */
function qbitSpec(dir: string) {
  const d = JSON.parse(readFileSync(join(SPECS, 'derived/qbittorrent.json'), 'utf8'));
  Object.assign(d.components.schemas.Preferences.properties, { excluded_file_names_enabled: { type: 'boolean' }, excluded_file_names: { type: 'string' } });
  const p = join(dir, 'qbittorrent-5.2.json');
  writeFileSync(p, JSON.stringify(d));
  return SpecValidator.load('qbittorrent', p, 'derived');
}

const field = (order: number, name: string, value: unknown, privacy = 'normal') => ({ order, name, label: name, value, type: 'textbox', advanced: false, privacy, isFloat: false });

async function boot(dir: string) {
  const specs = loadSpecs();
  const altmountCfg = join(dir, 'apps/appdata/evsiu-ondemand/altmount/config.yaml');
  mkdirSync(dirname(altmountCfg), { recursive: true });

  // Radarr / Sonarr: Prowlarr-synced torrent indexers + a qBittorrent client at priority 1 (as found on the NAS)
  const arrIndexers: Record<string, any[]> = { radarr: [], sonarr: [] };
  const queue: Record<string, any[]> = { radarr: [], sonarr: [{ id: 7, title: 'Some.Show.S01E01.1080p', status: 'completed', trackedDownloadState: 'importPending', protocol: 'torrent' }] };
  const arr: Record<string, ReturnType<typeof servarrFake>> = {};
  for (const kind of ['radarr', 'sonarr'] as const) {
    const f = servarrFake(kind, kind, kind === 'radarr' ? specs.radarr : specs.sonarr, KEYS[kind]);
    const cat = kind === 'radarr' ? 'movieCategory' : 'tvCategory';
    f.state.downloadclients.push({ id: id(), name: 'qBittorrent', implementation: 'QBittorrent', implementationName: 'qBittorrent', configContract: 'QBittorrentSettings', protocol: 'torrent', enable: true, priority: 1, removeCompletedDownloads: false, removeFailedDownloads: true, tags: [], fields: [field(0, 'host', '192.168.1.20'), field(1, 'port', 8095), field(5, 'username', 'edison', 'userName'), field(6, 'password', QBIT.pass, 'password'), field(7, cat, kind)] });
    arrIndexers[kind] = [{ id: id(), name: '1337x (Prowlarr)', protocol: 'torrent', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true, priority: 25, fields: [], tags: [] }];
    f.server
      .on('GET', '/api/v3/indexer', () => ({ json: arrIndexers[kind] }))
      .on('POST', '/api/v3/downloadclient/test', (r) => {
        if (r.json.implementation === 'Sabnzbd' && !(r.json.fields as any[]).some((x) => x.name === 'urlBase' && x.value === '/sabnzbd')) throw new HttpStatus(400, [{ propertyName: 'urlBase', errorMessage: 'Unable to connect to SABnzbd' }]);
        return { text: '' };
      })
      .on('GET', '/api/v3/remotepathmapping', () => ({ json: [] }))
      .on('POST', '/api/v3/remotepathmapping', (r) => ({ json: { ...r.json, id: id() } }))
      .on('GET', '/api/v3/queue', () => ({ json: { page: 1, pageSize: 100, totalRecords: queue[kind]!.length, records: queue[kind] } }))
      .on('GET', '/api/v3/health', () => ({ json: [] }));
    arr[kind] = f;
  }

  // Prowlarr: 8 torrent indexers in the real one; here 1337x (search off) behind a FlareSolverr proxy at a dead host
  const prowlarr = servarrFake('prowlarr', 'prowlarr', specs.prowlarr, KEYS.prowlarr);
  prowlarr.state.tags.push({ id: 1, label: 'flaresolverr' });
  prowlarr.state.indexerproxies.push({ id: id(), name: 'FlareSolverr', implementation: 'FlareSolverr', implementationName: 'FlareSolverr', configContract: 'FlareSolverrSettings', tags: [1], fields: [field(0, 'host', 'http://flaresolverr:8191/'), field(2, 'requestTimeout', 60)] });
  prowlarr.state.indexers.push({ id: id(), name: '1337x', protocol: 'torrent', enable: false, tags: [1], fields: [], priority: 25, appProfileId: 1 }, { id: id(), name: 'EZTV', protocol: 'torrent', enable: true, tags: [1], fields: [], priority: 25, appProfileId: 1 });
  let indexerReads = 0;
  let commands = 0;
  prowlarr.server
    .on('POST', '/api/v1/indexerproxy/test', (r) => {
      if (!(r.json.fields as any[]).some((x) => x.name === 'host' && String(x.value).includes(':8191'))) throw new HttpStatus(400, [{ errorMessage: 'proxy unreachable' }]);
      return { text: '' };
    })
    .on('POST', '/api/v1/indexer/test', () => ({ text: '' }))
    .on('PUT', '/api/v1/indexer/{id}', (r) => {
      const i = prowlarr.state.indexers.findIndex((x) => String(x.id) === r.params.id);
      prowlarr.state.indexers[i] = { ...r.json, id: prowlarr.state.indexers[i]!.id };
      return { json: prowlarr.state.indexers[i] };
    })
    .on('GET', '/api/v1/health', () => ({ json: [{ source: 'IndexerProxyStatusCheck', type: 'error', message: 'All indexer proxies are unavailable due to failures' }] }))
    .on('POST', '/api/v1/command', (r) => {
      commands++;
      if (r.json.name === 'ApplicationIndexerSync') for (const k of ['radarr', 'sonarr']) if (!arrIndexers[k]!.some((x) => x.protocol === 'usenet')) arrIndexers[k]!.push({ id: id(), name: 'NZBgeek (Prowlarr)', protocol: 'usenet', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true, priority: 25, fields: [], tags: [] });
      return { status: 201, json: { id: 99, name: r.json.name, commandName: 'Application Indexer Sync', status: 'started' } };
    })
    .on('GET', '/api/v1/command/{id}', () => ({ json: { id: 99, name: 'ApplicationIndexerSync', status: 'completed' } }));
  // the Usenet indexer "appears" once Edison has pressed Enter (the 3rd listing = the second `prowlarr` step)
  const listIndexers = prowlarr.server as any;
  const origRoutes: Map<string, any> = listIndexers.routes;
  origRoutes.set('GET /api/v1/indexer', () => {
    indexerReads++;
    if (indexerReads >= 3 && !prowlarr.state.indexers.some((x) => x.protocol === 'usenet')) prowlarr.state.indexers.push({ id: id(), name: 'NZBgeek', protocol: 'usenet', enable: true, tags: [], fields: [], priority: 25, appProfileId: 1 });
    return { json: prowlarr.state.indexers };
  });

  const altmount = altmountFake(specs.altmount, specs.altmountCompat, altmountCfg);
  altmount.server
    .on('POST', '/providers/test', (r) => ({ json: { success: true, data: r.json.password === USENET.pass ? { success: true, rtt_ms: 14 } : { success: false, error_message: 'auth failed' } } }))
    .on('GET', '/system/health', () => ({ json: { success: true, data: { status: 'healthy', timestamp: '2026-10-17T10:00:00Z', components: {} } } }))
    .on('GET', '/queue/stats', () => ({ json: { success: true, data: { total_queued: 0, total_processing: 0, total_completed: 3, total_failed: 0 } } }));

  const maintainerr = maintainerrFake(specs.maintainerr);
  maintainerr.server.specs.unshift(extraSpec('maintainerr', 'maintainerr-extra.json'));
  maintainerr.server
    .on('POST', '/api/rules/{id}/execute', (r) => {
      const g = maintainerr.state.rules.find((x) => String(x.id) === r.params.id);
      if (!g) throw new HttpStatus(404);
      g.collectionId = g.id + 1000;
      return { text: '' };
    })
    .on('GET', '/api/rules/execute/status', () => ({ json: { processingQueue: false, executingRuleGroupId: null, pendingRuleGroupIds: [], queue: [] } }))
    .on('GET', '/api/collections/media/', (r) => ({ json: Number(r.query.get('collectionId')) % 2 ? [{ id: 1, mediaServerId: 'x1' }, { id: 2, mediaServerId: 'x2' }] : [] }));

  const cleanuparr = cleanuparrFake(specs.cleanuparr);
  cleanuparr.server.specs.unshift(extraSpec('cleanuparr', 'cleanuparr-extra.json'));
  const bl = { enabled: false, blocklistType: 'Blacklist', blocklistPath: null };
  let mb: Record<string, any> = { enabled: false, cronExpression: '0/5 * * * * ?', useAdvancedScheduling: false, ignorePrivate: false, deletePrivate: false, processNoContentId: false, deleteIfAnyFileBlocked: false, sonarr: bl, radarr: bl, lidarr: bl, readarr: bl, whisparr: bl, sportarr: bl, lazyLibrarian: bl, ignoredDownloads: [] };
  const rules: Record<string, any[]> = { stall: [], slow: [] };
  cleanuparr.server
    .on('GET', '/api/configuration/malware_blocker', () => ({ json: mb }))
    .on('PUT', '/api/configuration/malware_blocker', (r) => ((mb = r.json), { json: { message: 'ok' } }));
  for (const kind of ['stall', 'slow']) {
    cleanuparr.server
      .on('GET', `/api/queue-rules/${kind}`, () => ({ json: rules[kind] }))
      .on('POST', `/api/queue-rules/${kind}`, (r) => {
        const x = { ...r.json, id: crypto.randomUUID() };
        rules[kind]!.push(x);
        return { status: 201, json: x };
      })
      .on('PUT', `/api/queue-rules/${kind}/{id}`, (r) => {
        const i = rules[kind]!.findIndex((x) => x.id === r.params.id);
        rules[kind]![i] = { ...r.json, id: r.params.id };
        return { json: rules[kind]![i] };
      });
  }

  const qbit = new FakeServer('qbittorrent', qbitSpec(dir));
  const sids = new Set<string>();
  const prefs: Record<string, unknown> = { excluded_file_names_enabled: false, excluded_file_names: '*.lnk', max_ratio_enabled: false, max_ratio: -1, max_seeding_time_enabled: false, max_seeding_time: -1, max_ratio_act: 0, bypass_auth_subnet_whitelist_enabled: false, bypass_auth_subnet_whitelist: '' };
  qbit.auth = (r) => sids.has(r.cookies.SID ?? '');
  qbit.public.add('POST /api/v2/auth/login');
  qbit
    .on('POST', '/api/v2/auth/login', (r) => {
      if (r.form.username !== QBIT.user || r.form.password !== QBIT.pass) return { text: 'Fails.' };
      const sid = `sid${id()}`;
      sids.add(sid);
      return { text: 'Ok.', headers: { 'set-cookie': `SID=${sid}; HttpOnly; path=/` } };
    })
    .on('GET', '/api/v2/app/preferences', () => ({ json: prefs }))
    .on('POST', '/api/v2/app/setPreferences', (r) => (Object.assign(prefs, JSON.parse(String(r.form.json))), { text: '' }));

  const jellyfin = new FakeServer('jellyfin', specs.jellyfin);
  jellyfin
    .on('GET', '/Users', () => ({ json: [{ Name: 'guest', Id: '11111111111111111111111111111111', Policy: { IsAdministrator: false } }, { Name: 'edison', Id: '22222222222222222222222222222222', Policy: { IsAdministrator: true } }] }))
    .on('GET', '/Library/VirtualFolders', () => ({
      json: [
        { Name: 'Movies', ItemId: 'f137a2dd21bbc1b99aa5c0f6bf02a805', CollectionType: 'movies', Locations: ['/media/movies'] },
        { Name: 'Shows', ItemId: 'a656b907eb3a73532e40e44b968d0225', CollectionType: 'tvshows', Locations: ['/media/tv'] },
        { Name: 'Sports', ItemId: 'b656b907eb3a73532e40e44b968d0226', CollectionType: 'tvshows', Locations: ['/media/sports'] },
      ],
    }));

  const fakes: Record<string, FakeServer> = { radarr: arr.radarr!.server, sonarr: arr.sonarr!.server, prowlarr: prowlarr.server, altmount: altmount.server, maintainerr: maintainerr.server, cleanuparr: cleanuparr.server, qbittorrent: qbit, jellyfin };
  const urls: Record<string, string> = {};
  for (const [k, f] of Object.entries(fakes)) urls[k] = await f.listen();
  return {
    urls, arr, arrIndexers, prowlarr, altmount, maintainerr, cleanuparr, prefs, rules, mb: () => mb, altmountCfg, commands: () => commands,
    calls: (): CallRecord[] => Object.values(fakes).flatMap((f) => f.calls),
    close: async () => { for (const f of Object.values(fakes)) await f.close(); },
  };
}

/** a minimal NNTP server: greeting 200, AUTHINFO USER → 381, AUTHINFO PASS → 281 or 481 */
async function nntpFake(): Promise<{ port: number; server: NetServer }> {
  const server = netServer((sock) => {
    sock.on('error', () => {});
    sock.write('200 news.example ready\r\n');
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (line.startsWith('AUTHINFO USER ')) sock.write(line.slice(14) === USENET.user ? '381 password required\r\n' : '481 no\r\n');
        else if (line.startsWith('AUTHINFO PASS ')) sock.write(line.slice(14) === USENET.pass ? '281 welcome\r\n' : '481 authentication failed\r\n');
        else if (line === 'QUIT') sock.end('205 bye\r\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { port: (server.address() as AddressInfo).port, server };
}

function envFor(b: Awaited<ReturnType<typeof boot>>, dir: string, extra: Record<string, string> = {}) {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    OD_STATE: join(dir, 'state.json'), OD_MOUNT: '/mnt/apps/appdata/evsiu-ondemand/mount', OD_LAN_HOST: '192.168.1.20',
    OD_RADARR_URL: b.urls.radarr!, OD_SONARR_URL: b.urls.sonarr!, OD_PROWLARR_URL: b.urls.prowlarr!, OD_ALTMOUNT_URL: b.urls.altmount!,
    OD_MAINTAINERR_URL: b.urls.maintainerr!, OD_CLEANUPARR_URL: b.urls.cleanuparr!, OD_QBIT_URL: b.urls.qbittorrent!, OD_JELLYFIN_URL: b.urls.jellyfin!,
    OD_ALTMOUNT_PORT: '3000', OD_FS_PORT: '8191', OD_RADARR_MEDIA_DEST: '/media', OD_SONARR_MEDIA_DEST: '/media',
    RADARR_API_KEY: KEYS.radarr, SONARR_API_KEY: KEYS.sonarr, PROWLARR_API_KEY: KEYS.prowlarr, SEERR_API_KEY: KEYS.seerr, JELLYFIN_API_KEY: KEYS.jellyfin,
    USENET_HOST: 'news.example-provider.com', USENET_PORT: '563', USENET_SSL: 'true', USENET_USER: USENET.user, USENET_PASS: USENET.pass, USENET_CONNECTIONS: '30',
    ALTMOUNT_API_KEY: 'f'.repeat(32), ALTMOUNT_ADMIN_USER: 'evsiu', ALTMOUNT_ADMIN_PASSWORD: 'altmount-admin-pw-77', ALTMOUNT_WEBDAV_USER: 'rclone', ALTMOUNT_WEBDAV_PASSWORD: 'webdav-pw-0000',
    CLEANUPARR_USER: 'evsiu', CLEANUPARR_PASSWORD: 'cleanuparr-pw-1234', QBIT_USER: QBIT.user, QBIT_PASSWORD: QBIT.pass,
    ...extra,
  };
}

async function py(lib: string, env: Record<string, string>, ...args: string[]): Promise<{ code: number; out: string }> {
  try {
    const r = await run('python3', [lib, ...args], { env, encoding: 'utf8' });
    return { code: 0, out: r.stdout + r.stderr };
  } catch (e: any) {
    return { code: e.code ?? 1, out: String(e.stdout ?? '') + String(e.stderr ?? '') };
  }
}

const invalid = (calls: CallRecord[]) => calls.filter((c) => c.requestErrors.length).map((c) => `${c.service} ${c.method} ${c.path}: ${c.requestErrors.join('; ')}`);

describe('ondemand-install.sh: embedded configurator against the contract fakes', () => {
  let b: Awaited<ReturnType<typeof boot>>;
  let dir: string;
  let lib: string;
  beforeAll(async () => {
    dir = tmp('evsiu-ondemand-');
    lib = extractPython(dir);
    b = await boot(dir);
  });
  afterAll(async () => b?.close());

  it('configures every service, every request valid, second run changes nothing', async () => {
    const env = envFor(b, dir);
    expect((await py(lib, env, 'altmount-config', b.altmountCfg)).code).toBe(0);
    // no Usenet indexer in Prowlarr yet: exit 3 = "ask Edison to add one" (the fake adds it before the next listing)
    const none = await py(lib, env, 'prowlarr');
    expect(none.code, none.out).toBe(3);
    expect(none.out).toContain('Prowlarr indexers: 2 torrent, 0 Usenet');
    const steps: string[][] = [['altmount'], ['prowlarr'], ['prowlarr-sync'], ['arr', 'radarr'], ['arr', 'sonarr'], ['qbit'], ['cleanuparr'], ['maintainerr']];
    const first: Record<string, string> = {};
    for (const s of steps) {
      const r = await py(lib, env, ...s);
      first[s.join(' ')] = r.out;
      expect(r.code, `${s.join(' ')}\n${r.out}`).toBe(0);
    }
    expect(invalid(b.calls())).toEqual([]);

    // AltMount: symlink imports into /media, mount path = the shared host path, provider + SABnzbd verified
    const am = b.altmount.state.config;
    expect(am.import).toMatchObject({ import_strategy: 'SYMLINK', import_dir: '/media/.altmount/completed' });
    expect(am).toMatchObject({ mount_path: '/mnt/apps/appdata/evsiu-ondemand/mount', mount_type: 'none' });
    expect(am.sabnzbd.enabled).toBe(true);
    expect(am.providers).toHaveLength(1);
    expect(first.altmount).toContain('provider login: OK');
    expect(first.altmount).toContain('SABnzbd API: OK');

    // Radarr / Sonarr: AltMount priority 1, qBittorrent priority 2, tags, Usenet-first delay (a Usenet indexer exists now)
    for (const kind of ['radarr', 'sonarr'] as const) {
      const st = b.arr[kind]!.state;
      const am1 = st.downloadclients.find((x) => x.name === 'AltMount')!;
      expect(am1).toMatchObject({ implementation: 'Sabnzbd', priority: 1, enable: true });
      expect(Object.fromEntries(am1.fields!.map((f) => [f.name, f.value]))).toMatchObject({ host: '192.168.1.20', port: 3000, urlBase: '/sabnzbd', apiKey: 'f'.repeat(32) });
      expect(st.downloadclients.find((x) => x.implementation === 'QBittorrent')).toMatchObject({ priority: 2, removeCompletedDownloads: true });
      expect(st.tags.map((t) => t.label).sort()).toEqual(['evsiu-keep', 'prewarm']);
      expect(st.delayprofiles[0]).toMatchObject({ preferredProtocol: 'usenet', torrentDelay: 10, usenetDelay: 0 });
      expect(first[`arr ${kind}`]).toContain('test "AltMount": OK');
    }
    // Prowlarr: proxy pointed at the new FlareSolverr, tested, 1337x back on, the sync ran
    const proxy = b.prowlarr.state.indexerproxies[0]!;
    expect(proxy.fields!.find((f) => f.name === 'host')!.value).toBe('http://192.168.1.20:8191/');
    expect(b.prowlarr.state.indexers.find((i) => i.name === '1337x')!.enable).toBe(true);
    expect(b.commands()).toBe(1);
    // qBittorrent: malware names blocked (existing pattern kept), seeding limits
    expect(String(b.prefs.excluded_file_names).split('\n')).toEqual(expect.arrayContaining(['*.lnk', '*.exe', '*.scr', '*.bat', '*.zipx']));
    expect(b.prefs).toMatchObject({ excluded_file_names_enabled: true, max_ratio: 1.0, max_seeding_time: 1440, max_ratio_enabled: true, max_seeding_time_enabled: true, max_ratio_act: 0, bypass_auth_subnet_whitelist_enabled: false });
    // Cleanuparr: instances, client, failed-import strikes in Exclude mode (Include + no patterns is refused by 2.10.11), rules, malware list
    expect(b.cleanuparr.state.arr.radarr).toHaveLength(1);
    expect(b.cleanuparr.state.clients[0]).toMatchObject({ typeName: 'qBittorrent', host: 'http://192.168.1.20:8095/' });
    expect(b.cleanuparr.state.qc.failedImport).toMatchObject({ maxStrikes: 3, patternMode: 'Exclude', patterns: [] });
    expect(b.rules.stall!.map((r) => r.name)).toEqual(['evsiu stalled']);
    expect(b.rules.slow![0]).toMatchObject({ name: 'evsiu slow', minSpeed: '100KB', maxStrikes: 5 });
    expect(b.mb()).toMatchObject({ enabled: true, deleteIfAnyFileBlocked: true, radarr: { enabled: true, blocklistType: 'Blacklist' }, sonarr: { enabled: true } });
    // Maintainerr: Jellyfin admin, *arr servers, 2 groups per on-demand library (not Sports), preview only
    expect(b.maintainerr.state.settings).toMatchObject({ media_server_type: 'jellyfin', jellyfin_url: 'http://192.168.1.20:8096', jellyfin_user_id: '22222222222222222222222222222222', seerr_url: 'http://192.168.1.20:5055' });
    expect(b.maintainerr.state.rules.map((g) => g.name).sort()).toEqual(['evsiu · Movies · on demand', 'evsiu · Movies · unwatched pre-warms', 'evsiu · Shows · on demand', 'evsiu · Shows · unwatched pre-warms']);
    expect(b.maintainerr.state.rules.every((g) => g.arrAction === 4)).toBe(true);
    expect(first.maintainerr).toMatch(/preview +evsiu · Movies · on demand +\d+ title\(s\) would be removed +\(not armed/);

    // idempotence: nothing changes on a second pass (provider password not re-sent unless --usenet changed it)
    for (const s of steps) {
      const r = await py(lib, env, ...s);
      expect(r.code, r.out).toBe(0);
      expect(r.out, `${s.join(' ')} changed something on the 2nd run`).not.toContain('changed:');
    }
    // arming switches only the action
    const armed = await py(lib, env, 'maintainerr-arm');
    expect(armed.out).toContain('armed: DELETE after 1 day');
    expect(b.maintainerr.state.rules.every((g) => g.arrAction === 0)).toBe(true);
    expect((await py(lib, env, 'maintainerr')).out).not.toContain('changed:'); // stays armed
    expect(invalid(b.calls())).toEqual([]);

    // sent but not listed in the document (accepted by it): kept visible for review
    const undoc = [...new Set(b.calls().flatMap((c) => c.undocumented.map((u) => `${c.service} ${c.operation}: ${u}`)))].sort();
    writeFileSync(join(tmpdir(), 'evsiu-ondemand-undocumented.json'), JSON.stringify({ requests: b.calls().length, operations: [...new Set(b.calls().map((c) => `${c.service}|${c.spec}|${c.operation}`))].sort(), undoc }, null, 2));
    const summary = await py(lib, env, 'summary');
    expect(summary.out).toMatch(/Radarr indexers +1 torrent, 1 Usenet/);
    expect(summary.out).toMatch(/Radarr Usenet-first delay +ACTIVE/);
    expect(summary.out).toMatch(/Sonarr stuck imports +1/);
    expect(summary.out).toMatch(/Prowlarr indexers +2 torrent, 1 Usenet/);
    const all = Object.values(first).join('\n') + summary.out;
    for (const secret of [USENET.pass, QBIT.pass, ...Object.values(KEYS), 'f'.repeat(32), 'altmount-admin-pw-77', 'cleanuparr-pw-1234']) expect(all).not.toContain(secret);
  });

  it('nntp-check: logs in over NNTP AUTHINFO, refuses a wrong password without printing it', async () => {
    const n = await nntpFake();
    try {
      const env = { PATH: process.env.PATH ?? '', USENET_HOST: '127.0.0.1', USENET_PORT: String(n.port), USENET_SSL: 'false', USENET_USER: USENET.user, USENET_PASS: USENET.pass };
      const ok = await py(lib, env, 'nntp-check');
      expect(ok.code, ok.out).toBe(0);
      expect(ok.out).toContain('NNTP login OK');
      const bad = await py(lib, { ...env, USENET_PASS: 'wrong-pass-123' }, 'nntp-check');
      expect(bad.code).toBe(2);
      expect(bad.out).toContain('login refused');
      expect(bad.out).not.toContain('wrong-pass-123');
      const tls = await py(lib, { ...env, USENET_SSL: 'true' }, 'nntp-check'); // TLS against a plain server: a clear error
      expect(tls.code).toBe(1);
      expect(tls.out).toMatch(/TLS handshake|connection to/);
    } finally {
      n.server.close();
    }
  });

  it('ondemand-diagnose.sh is read-only: only GETs, sign-ins and the apps\' own Test calls, all spec-valid, no secret printed', async () => {
    const root = tmp('evsiu-ondemand-diag-');
    const ad = join(root, 'apps/appdata');
    for (const k of ['radarr', 'sonarr', 'prowlarr'] as const) {
      mkdirSync(join(ad, k), { recursive: true });
      writeFileSync(join(ad, k, 'config.xml'), `<Config>\n  <ApiKey>${KEYS[k]}</ApiKey>\n</Config>\n`);
    }
    mkdirSync(join(ad, 'evsiu-ondemand'), { recursive: true });
    const e = envFor(b, dir);
    writeFileSync(join(ad, 'evsiu-ondemand/ondemand.env'), ['ALTMOUNT_API_KEY', 'ALTMOUNT_ADMIN_USER', 'ALTMOUNT_ADMIN_PASSWORD', 'QBIT_USER', 'QBIT_PASSWORD', 'CLEANUPARR_USER', 'CLEANUPARR_PASSWORD'].map((k) => `${k}=${(e as Record<string, string>)[k]}`).join('\n') + '\n');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'docker'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, 'docker'), 0o755);
    const before = new Set(b.calls());
    const r = await run('bash', [DIAG], { env: { ...e, PATH: `${bin}:${process.env.PATH}`, OD_APPS_ROOT: join(root, 'apps'), OD_TANK_ROOT: join(root, 'tank') }, encoding: 'utf8' }).catch((x) => x);
    const out = String(r.stdout ?? '') + String(r.stderr ?? '');
    const calls = b.calls().filter((c) => !before.has(c));
    expect(invalid(calls)).toEqual([]);
    const allowed = new Set(['POST /api/auth/login', 'POST /api/v2/auth/login', 'POST /api/v3/downloadclient/test', 'POST /api/v1/indexerproxy/test']);
    const writes = calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.filter((w) => !allowed.has(w))).toEqual([]);
    expect(out).toContain('AltMount system health: healthy');
    expect(out).toMatch(/radarr client "AltMount" \(usenet, priority 1\) test/);
    expect(out).toMatch(/radarr delay profile: prefer usenet, torrent delay 10 min -> Usenet-first ACTIVE/);
    expect(out).toMatch(/sonarr stuck: Some\.Show\.S01E01/);
    expect(out).toContain('qBittorrent excluded names');
    expect(out).toContain('Cleanuparr malware blocker: True');
    for (const secret of [USENET.pass, QBIT.pass, ...Object.values(KEYS), 'f'.repeat(32), 'altmount-admin-pw-77', 'cleanuparr-pw-1234']) expect(out).not.toContain(secret);
  });

  it('patch-compose adds the mount (read-only, rslave) to radarr/sonarr only and shows the diff', async () => {
    const src = join(dir, 'arr.json');
    writeFileSync(src, JSON.stringify({ services: { radarr: { image: 'lscr.io/linuxserver/radarr', volumes: ['/mnt/tank/media:/media', '/mnt/apps/appdata/radarr:/config'] }, sonarr: { image: 's', volumes: [{ type: 'bind', source: '/mnt/tank/media', target: '/media' }] }, lidarr: { image: 'l', volumes: [] } } }));
    const r = await py(lib, { PATH: process.env.PATH ?? '', OD_MOUNT: '/mnt/apps/appdata/evsiu-ondemand/mount' }, 'patch-compose', src, join(dir, 'arr.new.json'), 'radarr,sonarr');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/\+\s+"propagation": "rslave"/);
    expect(r.out).toContain('SERVICES=radarr,sonarr');
    const out = JSON.parse(readFileSync(join(dir, 'arr.new.json'), 'utf8'));
    expect(out.services.radarr.volumes).toHaveLength(3);
    expect(out.services.lidarr.volumes).toHaveLength(0);
    const again = await py(lib, { PATH: process.env.PATH ?? '', OD_MOUNT: '/mnt/apps/appdata/evsiu-ondemand/mount' }, 'patch-compose', join(dir, 'arr.new.json'), join(dir, 'arr.new2.json'), 'radarr,sonarr');
    expect(again.out).toContain('no change');
  });
});

describe('ondemand-install.sh: a full run with stub docker / midclt on PATH', () => {
  it('prompts, verifies, installs the app, patches ix-arr after y, waits for the Usenet indexer, never prints a secret', async () => {
    const dir = tmp('evsiu-ondemand-run-');
    const b = await boot(dir);
    const n = await nntpFake();
    try {
      const apps = join(dir, 'apps');
      const tank = join(dir, 'tank');
      const ad = join(apps, 'appdata');
      for (const d of ['radarr', 'sonarr', 'prowlarr', 'sportarr', 'seerr', 'evsiu-cinema']) mkdirSync(join(ad, d), { recursive: true });
      for (const d of ['movies', 'tv']) mkdirSync(join(tank, 'media', d), { recursive: true });
      for (const k of ['radarr', 'sonarr', 'prowlarr', 'sportarr'] as const) writeFileSync(join(ad, k, 'config.xml'), `<Config>\n  <Port>${k === 'sportarr' ? 1867 : 7878}</Port>\n  <ApiKey>${KEYS[k]}</ApiKey>\n</Config>\n`);
      writeFileSync(join(ad, 'seerr/settings.json'), JSON.stringify({ main: { apiKey: KEYS.seerr } }));
      writeFileSync(join(ad, 'evsiu-cinema/app.env'), `JELLYFIN_API_KEY=${KEYS.jellyfin}\nNAS_IP=192.168.1.20\n`, { mode: 0o600 }); // NAS_IP: written by install.sh
      const mount = join(ad, 'evsiu-ondemand/mount');
      // stubs: the NAS's docker / midclt / ss / findmnt, recording what the script asked for
      const bin = join(dir, 'bin');
      const st = join(dir, 'stub');
      mkdirSync(bin);
      mkdirSync(st);
      const stub = (name: string, body: string) => {
        writeFileSync(join(bin, name), `#!/usr/bin/env bash\nST=${st}\necho "$(basename "$0") $*" >> "$ST/calls.log"\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
      };
      stub('docker', `case "$1" in
  pull) case "$*" in *ghcr.io/kipsilabs/*) exit 1 ;; esac; exit 0 ;;
  run) cat > /dev/null; echo OBSCURED-PASS; exit 0 ;;
  ps) case "$*" in *service=radarr*) echo ix-arr-radarr-1 ;; *service=sonarr*) echo ix-arr-sonarr-1 ;; *service=jellyfin*) echo ix-jellyfin-jellyfin-1 ;; esac; exit 0 ;;
  inspect) f="$3"; n="$4"
    case "$f" in *compose.project*) case "$n" in *arr*) echo ix-arr ;; *) echo ix-jellyfin ;; esac ;;
      *compose.service*) n=\${n#ix-arr-}; n=\${n#ix-jellyfin-}; echo "\${n%-1}" ;;
      *Mounts*) echo /media ;; *) echo "" ;; esac; exit 0 ;;
  exec) case "$2" in *jellyfin*) exit 0 ;; esac; [ -f "$ST/arr-patched" ]; exit $? ;;
  logs) exit 0 ;;
esac
exit 0`);
      stub('midclt', `case "$*" in
  *app.query*) if [ -f "$ST/create.json" ]; then echo '[{"name": "evsiu-ondemand"}]'; else echo '[]'; fi ;;
  *app.create*) echo "$*" > "$ST/create.json" ;;
  *"app.update evsiu-ondemand "*) echo "$*" > "$ST/update.json" ;;
  *app.get_instance*) echo '{"name": "arr", "custom_app": true}' ;;
  *app.config*) echo '{"services": {"radarr": {"image": "r", "volumes": ["/mnt/tank/media:/media"]}, "sonarr": {"image": "s", "volumes": ["/mnt/tank/media:/media"]}, "lidarr": {"image": "l"}}}' ;;
  *"app.update arr "*) touch "$ST/arr-patched"; echo "$*" > "$ST/arr-update.json" ;;
  *initshutdownscript*) touch "$ST/initscript" ;;
esac
exit 0`);
      stub('ss', 'exit 0');
      stub('modprobe', 'exit 0');
      stub('findmnt', `case "$*" in *PROPAGATION*) echo shared ;; *fuse.rclone*) echo "\${@: -1}" ;; *TARGET*) echo /mnt/apps ;; esac; exit 0`);
      const answers = [
        '127.0.0.1', String(n.port), 'n', USENET.user, USENET.pass, '25', // provider (plain NNTP fake)
        'y', //                       apply the ix-arr compose change
        '', //                        Enter: the Usenet indexer "was added"
        QBIT.user, QBIT.pass, 'n', // qBittorrent login, no whitelist
        'n', //                       do not arm Maintainerr
      ].join('\n') + '\n';
      const env = {
        PATH: `${bin}:${process.env.PATH}`,
        OD_APPS_ROOT: apps, OD_TANK_ROOT: tank,
        OD_RADARR_URL: b.urls.radarr!, OD_SONARR_URL: b.urls.sonarr!, OD_PROWLARR_URL: b.urls.prowlarr!, OD_ALTMOUNT_URL: b.urls.altmount!,
        OD_MAINTAINERR_URL: b.urls.maintainerr!, OD_CLEANUPARR_URL: b.urls.cleanuparr!, OD_QBIT_URL: b.urls.qbittorrent!, OD_JELLYFIN_URL: b.urls.jellyfin!,
      };
      // the altmount fake reads its config.yaml where the script writes it
      b.altmount.state.config = undefined as any;
      const out = await new Promise<{ code: number; text: string }>((res) => {
        const p = spawn('bash', [SCRIPT], { env });
        let text = '';
        p.stdout.on('data', (d) => (text += d));
        p.stderr.on('data', (d) => (text += d));
        p.on('close', (code) => res({ code: code ?? 1, text }));
        p.stdin.end(answers);
      });
      writeFileSync(join(tmpdir(), 'evsiu-ondemand-last-run.log'), out.text);
      expect(out.code, out.text).toBe(0);
      const t = out.text;
      expect(t).toContain('NNTP login OK: 127.0.0.1');
      expect(t).toContain('ghcr.io/kipsilabs/altmount:v0.3.2 not found');
      expect(t).toContain('AltMount ghcr.io/javi11/altmount:v0.3.2');
      expect(t).toContain('app created');
      expect(t).toMatch(/\+\s+"propagation": "rslave"/); // the diff was shown before asking
      expect(t).toContain('Prowlarr has no Usenet indexer yet');
      expect(t).toMatch(/radarr now has 1 Usenet indexer/);
      expect(t).toMatch(/Radarr Usenet-first delay +ACTIVE/);
      expect(t).toContain('left in preview');
      expect(t).toContain(`RCLONE_MOUNT_ROOT=${mount}`);
      // the app compose sent to TrueNAS: pinned images, the shared mount, the round-1 rclone flags
      const create = readFileSync(join(st, 'create.json'), 'utf8');
      for (const s of ['ghcr.io/javi11/altmount:v0.3.2', 'rclone/rclone:1.75.2', 'ghcr.io/maintainerr/maintainerr:3.30.1', 'ghcr.io/cleanuparr/cleanuparr:2.10.11', 'ghcr.io/flaresolverr/flaresolverr:v3.5.2', 'propagation: rshared', '--vfs-cache-max-size 200G', '--dir-cache-time 10s', '--links --use-cookies']) expect(create).toContain(s);
      expect(create).not.toContain('OBSCURED-PASS'); // the obscured WebDAV password lives in rclone.env (0600) only
      // the ix-arr update: only radarr + sonarr got the volume; rollback written
      const upd = readFileSync(join(st, 'arr-update.json'), 'utf8');
      expect(upd).toContain('rslave');
      expect(readFileSync(join(ad, 'evsiu-ondemand/ROLLBACK.txt'), 'utf8')).toMatch(/midclt call -j app\.update arr/);
      expect(existsSync(join(st, 'initscript'))).toBe(false);
      // secrets: saved 0600, never printed
      const envf = readFileSync(join(ad, 'evsiu-ondemand/ondemand.env'), 'utf8');
      expect(envf).toContain(`USENET_PASS=${USENET.pass}`);
      expect(envf).toContain(`QBIT_PASSWORD=${QBIT.pass}`);
      expect(spawnSync('stat', ['-c', '%a', join(ad, 'evsiu-ondemand/ondemand.env')]).stdout.toString().trim()).toBe('600');
      expect(readFileSync(join(ad, 'evsiu-cinema/app.env'), 'utf8')).toContain(`SPORTARR_API_KEY=${KEYS.sportarr}`);
      const generated = envf.split('\n').filter((l) => /^(ALTMOUNT_(API_KEY|ADMIN_PASSWORD|WEBDAV_PASSWORD|JWT_SECRET)|CLEANUPARR_PASSWORD)=/.test(l)).map((l) => l.split('=')[1]!);
      expect(generated).toHaveLength(5);
      for (const secret of [USENET.pass, USENET.user, QBIT.pass, ...Object.values(KEYS), ...generated, 'OBSCURED-PASS']) expect(t).not.toContain(secret);
      expect(invalid(b.calls())).toEqual([]);

      // a re-run: nothing to type but the arming question, nothing changes, the app is updated in place
      const again = await new Promise<{ code: number; text: string }>((res) => {
        const p = spawn('bash', [SCRIPT], { env });
        let text = '';
        p.stdout.on('data', (d) => (text += d));
        p.stderr.on('data', (d) => (text += d));
        p.on('close', (code) => res({ code: code ?? 1, text }));
        p.stdin.end('n\n');
      });
      expect(again.code, again.text).toBe(0);
      expect(again.text).toContain('app updated');
      expect(again.text).toContain('(saved; --usenet to change)');
      expect(again.text).not.toContain('changed:');
      expect(again.text).not.toContain('proposed change');
      expect(again.text).not.toContain('Prowlarr has no Usenet indexer');
      for (const secret of [USENET.pass, QBIT.pass, ...Object.values(KEYS), ...generated]) expect(again.text).not.toContain(secret);
      expect(invalid(b.calls())).toEqual([]);
    } finally {
      n.server.close();
      await b.close();
    }
  }, 180_000);
});

describe('ondemand scripts: static checks', () => {
  it('bash -n and shellcheck are clean; the embedded compose resolves with docker compose', () => {
    for (const f of [SCRIPT, DIAG]) {
      expect(spawnSync('bash', ['-n', f]).status, f).toBe(0);
      const sc = spawnSync('shellcheck', ['-S', 'style', f], { encoding: 'utf8' });
      if (sc.error) continue; // shellcheck not installed
      expect(sc.stdout, f).toBe('');
    }
    const s = readFileSync(SCRIPT, 'utf8');
    const a = s.indexOf("<<'COMPOSE_EOF'\n") + "<<'COMPOSE_EOF'\n".length;
    let t = s.slice(a, s.indexOf('\nCOMPOSE_EOF\n', a));
    const dir = tmp('evsiu-ondemand-compose-');
    const base = join(dir, 'base');
    mkdirSync(base);
    writeFileSync(join(base, 'altmount.env'), 'JWT_SECRET=x\n');
    writeFileSync(join(base, 'rclone.env'), 'RCLONE_CONFIG_USENET_PASS=y\n');
    const subst: Record<string, string> = { __ALTMOUNT_IMAGE__: 'ghcr.io/javi11/altmount:v0.3.2', __RCLONE_IMAGE__: 'rclone/rclone:1.75.2', __FLARESOLVERR_IMAGE__: 'ghcr.io/flaresolverr/flaresolverr:v3.5.2', __MAINTAINERR_IMAGE__: 'ghcr.io/maintainerr/maintainerr:3.30.1', __CLEANUPARR_IMAGE__: 'ghcr.io/cleanuparr/cleanuparr:2.10.11', __BASE__: base, __MEDIA__: '/mnt/tank/media', __MOUNT__: join(base, 'mount'), __AM_PORT__: '3000', __FS_PORT__: '8191', __MT_PORT__: '6246', __CL_PORT__: '11011', __WEBDAV_USER__: 'rclone' };
    for (const [k, v] of Object.entries(subst)) t = t.split(k).join(v);
    expect(t).not.toMatch(/__[A-Z_]+__/);
    writeFileSync(join(dir, 'compose.yml'), t);
    const r = spawnSync('docker', ['compose', '-p', 'evsiu-ondemand', '-f', join(dir, 'compose.yml'), 'config', '--format', 'json'], { encoding: 'utf8' });
    if (r.error) return; // no docker compose here
    expect(r.status, r.stderr).toBe(0);
    const cfg = JSON.parse(r.stdout);
    expect(Object.keys(cfg.services).sort()).toEqual(['altmount', 'cleanuparr', 'flaresolverr', 'maintainerr', 'rclone']);
    expect(cfg.services.rclone.volumes[0].bind.propagation).toBe('rshared');
    expect(cfg.services.altmount.volumes.find((v: any) => v.target === join(base, 'mount')).bind.propagation).toBe('rslave');
  });
});
