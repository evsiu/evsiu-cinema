// What a friend's own copy can run into, and what it then says: the Settings › Setup "needs attention" row, a paused
// Usenet indexer, and a saved value that would stop the server starting (it starts with its own values instead).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerSetupRoutes, SETUP_API, testGithubKey } from '../../server/src/routes/setup';
import { loadConfigWithSetup } from '../../server/src/setup/boot';
import { SetupStore, setupBootProblem } from '../../server/src/setup/store';
import { ServiceHealth } from '../../server/src/setup/health';
import { runSetupTest } from '../../server/src/setup/tests';
import { loadSecret } from '../../server/src/security/security';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Prowlarr test: the Usenet indexer', () => {
  const get = (n: string) => ({ PROWLARR_URL: 'http://127.0.0.1:9696', PROWLARR_API_KEY: 'k' } as Record<string, string>)[n];
  it('no indexer: says to add one, in plain words', async () => {
    const r = await runSetupTest('prowlarr', get, (async () => json([])) as typeof fetch);
    expect(r).toEqual({ ok: false, detail: 'No Usenet indexer yet: add it in Setup › Usenet indexer' });
  });
  it('every indexer paused by Prowlarr (wrong key, daily limit): says which', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const f = (async (u: string | URL) => (String(u).endsWith('/indexerstatus') ? json([{ indexerId: 1, disabledTill: until }]) : json([{ id: 1, name: 'NZBgeek', enable: true }]))) as typeof fetch;
    expect(await runSetupTest('prowlarr', get, f)).toEqual({ ok: false, detail: 'NZBgeek paused by Prowlarr after errors (its connection, API key or daily limit)' });
  });
  it('one of two paused: still works, and says so', async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const f = (async (u: string | URL) => (String(u).endsWith('/indexerstatus') ? json([{ indexerId: 2, disabledTill: until }, { indexerId: 1, disabledTill: '2000-01-01T00:00:00Z' }]) : json([{ id: 1, name: 'A' }, { id: 2, name: 'B' }]))) as typeof fetch;
    expect(await runSetupTest('prowlarr', get, f)).toEqual({ ok: true, detail: '1 indexer on (1 paused)', warn: true });
  });
});

describe('Settings › Setup row: needs attention', () => {
  const build = async (fetchImpl: typeof fetch) => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-health-'));
    const store = new SetupStore(dir, Buffer.alloc(32, 7));
    store.update({ JELLYFIN_URL: 'http://127.0.0.1:8096', JELLYFIN_API_KEY: 'jf', SEERR_URL: 'http://127.0.0.1:5055', SEERR_API_KEY: 's', RADARR_URL: 'http://127.0.0.1:7878', RADARR_API_KEY: 'r', SONARR_URL: 'http://127.0.0.1:8989', SONARR_API_KEY: 's', NNTP_HOST: '127.0.0.1', NNTP_USER: 'u', NNTP_PASS: 'p' });
    const app = Fastify();
    const audit = { add: () => undefined };
    registerSetupRoutes(app, {} as never, { state: { audit } } as never, { adminSession: () => ({ userId: 'a', profile: { name: 'A' } }) as never, ip: () => '', limit: () => undefined, store, updaterDir: join(dir, 'updater'), fetchImpl });
    await app.ready();
    return { app, store, dir };
  };
  it('lists what is wrong (missing TMDB, wrong Radarr key, a Usenet provider that does not answer), and asks each service once for several looks', async () => {
    const urls: string[] = [];
    const f = (async (u: string | URL, init?: RequestInit) => {
      const s = String(u);
      urls.push(s);
      const h = (init?.headers ?? {}) as Record<string, string>;
      return new Response('{}', { status: s.includes(':7878') && h['X-Api-Key'] === 'r' ? 401 : 200 });
    }) as typeof fetch;
    const { app } = await build(f);
    const r = await app.inject({ method: 'GET', url: SETUP_API.health });
    const body = r.json() as { attention: Array<{ id: string; detail: string }> };
    expect(r.headers['cache-control']).toBe('no-store');
    expect(body.attention).toEqual(expect.arrayContaining([{ id: 'tmdb', label: 'TMDB', detail: 'Add the token' }, { id: 'radarr', label: 'Radarr', detail: 'Wrong key' }]));
    expect(body.attention.map((a) => a.id)).not.toContain('jellyfin');
    expect(body.attention.map((a) => a.id)).toContain('usenet');
    // optional services with nothing set are not nagged about
    expect(body.attention.map((a) => a.id)).not.toContain('sportarr');
    const n = urls.length;
    await app.inject({ method: 'GET', url: SETUP_API.health });
    expect(urls.length).toBe(n);
    await app.close();
  });
  it('a failed update (rolled back, or a private copy\'s GitHub key refused) shows until the next one works', async () => {
    const { app, dir } = await build((async () => new Response('{}')) as typeof fetch);
    mkdirSync(join(dir, 'updater'), { recursive: true });
    writeFileSync(join(dir, 'updater', 'status.json'), JSON.stringify({ current: 'v1.0.0', latest: '', checkedAt: 1, last: { at: 1, ok: false, detail: 'GitHub key refused: make a new one (SELF-HOSTING.md)' } }));
    const body = (await app.inject({ method: 'GET', url: SETUP_API.health })).json() as { attention: Array<{ id: string; detail: string }> };
    expect(body.attention).toContainEqual({ id: 'updates', label: 'Updates', detail: 'GitHub key refused: make a new one (SELF-HOSTING.md)' });
    await app.close();
  });
  it('says which version runs and whether a newer release is out (the row reads "Version 1.0.0 · Up to date" or "Update available")', async () => {
    const { app, dir } = await build((async () => new Response('{}')) as typeof fetch);
    mkdirSync(join(dir, 'updater'), { recursive: true });
    writeFileSync(join(dir, 'updater', 'status.json'), JSON.stringify({ current: 'v1.0.0', latest: 'v1.0.0', checkedAt: 1, last: null }));
    const same = (await app.inject({ method: 'GET', url: SETUP_API.health })).json() as { current?: string; update?: string };
    expect(same).toMatchObject({ current: 'v1.0.0' });
    expect(same.update).toBeUndefined();
    await app.close();
    const b = await build((async () => new Response('{}')) as typeof fetch);
    mkdirSync(join(b.dir, 'updater'), { recursive: true });
    writeFileSync(join(b.dir, 'updater', 'status.json'), JSON.stringify({ current: 'v1.0.0', latest: 'v1.1.0', checkedAt: 1, last: null }));
    expect((await b.app.inject({ method: 'GET', url: SETUP_API.health })).json()).toMatchObject({ current: 'v1.0.0', update: 'v1.1.0' });
    await b.app.close();
  });
});

describe('the lights: what each service really does', () => {
  const env: Record<string, string> = { JELLYFIN_URL: 'http://127.0.0.1:8096', JELLYFIN_API_KEY: 'j', SEERR_URL: 'http://127.0.0.1:5055', SEERR_API_KEY: 's', TMDB_READ_TOKEN: 't', RADARR_URL: 'http://127.0.0.1:7878', RADARR_API_KEY: 'r', SONARR_URL: 'http://127.0.0.1:8989', SONARR_API_KEY: 's', PROWLARR_URL: 'http://127.0.0.1:9696', PROWLARR_API_KEY: 'p', PUBLIC_URL: 'http://127.0.0.1:1' };
  const soon = () => new Date(Date.now() + 3_600_000).toISOString();
  /** a stack where everything works, except what `over` answers differently */
  const stack = (over: (u: string) => Response | undefined) => {
    const seen: string[] = [];
    const f = (async (u: string | URL) => {
      const s = String(u);
      seen.push(s);
      return over(s) ?? (s.endsWith('/api/v1/indexer') ? json([{ id: 1, name: 'NZBgeek' }, { id: 2, name: 'Crawler' }, { id: 3, name: 'Torrents', protocol: 'torrent', enable: false }]) : s.endsWith('/indexerstatus') || s.endsWith('/health') ? json([]) : json({}));
    }) as typeof fetch;
    const h = new ServiceHealth((n) => env[n], f, 1);
    return { h, seen, get: async (id: string) => (await h.all()).find((x) => x.id === id) };
  };
  it('all well: every light green, nothing set is left out', async () => {
    const all = await stack(() => undefined).h.all();
    expect(all.map((x) => `${x.id} ${x.state}`)).toEqual(['jellyfin ok', 'seerr ok', 'tmdb ok', 'radarr ok', 'sonarr ok', 'prowlarr ok', 'indexer ok', 'remote ok']);
  });
  it('every indexer paused (23 Dec: the VPN was down, the light stayed green): Prowlarr and the indexers are red', async () => {
    const s = stack((u) => (u.endsWith('/indexerstatus') ? json([{ indexerId: 1, disabledTill: soon() }, { indexerId: 2, disabledTill: soon() }]) : undefined));
    expect(await s.get('prowlarr')).toMatchObject({ state: 'bad', detail: expect.stringContaining('NZBgeek, Crawler paused by Prowlarr') });
    expect(await s.get('indexer')).toMatchObject({ state: 'bad', paused: ['NZBgeek', 'Crawler'] });
  });
  it('the VPN has a light only on a server that uses one', async () => {
    const at = (vpn?: () => Promise<{ up: boolean; why: string }> | undefined) => new ServiceHealth(() => undefined, (async () => json({})) as typeof fetch, 1, vpn).all().then((l) => l.find((x) => x.id === 'vpn'));
    expect(await at()).toBeUndefined();
    expect(await at(() => undefined)).toBeUndefined();
    expect(await at(async () => ({ up: true, why: 'ok' }))).toMatchObject({ state: 'ok' });
    expect(await at(async () => ({ up: false, why: 'no answer' }))).toMatchObject({ state: 'bad', label: 'VPN' });
  });
  it('one of two paused: yellow, and says which', async () => {
    const s = stack((u) => (u.endsWith('/indexerstatus') ? json([{ indexerId: 2, disabledTill: soon() }]) : undefined));
    expect((await s.get('prowlarr'))?.state).toBe('warn');
    expect(await s.get('indexer')).toMatchObject({ state: 'warn', detail: 'NZBgeek on, Crawler paused by Prowlarr for now', paused: ['Crawler'] });
  });
  it('a service that answers but reports an error of its own is red; a warning or an old note about indexers is not', async () => {
    const s = stack((u) => (u.includes(':7878') && u.endsWith('/health') ? json([{ type: 'error', source: 'RootFolderCheck', message: 'Missing root folder: /media/movies' }]) : u.includes(':8989') && u.endsWith('/health') ? json([{ type: 'warning', message: 'New update' }]) : u.includes(':9696') && u.endsWith('/health') ? json([{ type: 'error', source: 'IndexerProxyStatusCheck', message: 'proxies' }]) : undefined));
    expect(await s.get('radarr')).toMatchObject({ state: 'bad', detail: 'Missing root folder: /media/movies' });
    expect((await s.get('sonarr'))?.state).toBe('ok');
    expect((await s.get('prowlarr'))?.state).toBe('ok');
  });
  it('one failed answer is asked again before the light turns red; a wrong key is not', async () => {
    let n = 0;
    const s = stack((u) => (u.includes(':5055') && n++ === 0 ? json({}, 503) : u.includes(':8096') ? json({}, 401) : undefined));
    expect((await s.get('seerr'))?.state).toBe('ok');
    expect(await s.get('jellyfin')).toMatchObject({ state: 'bad', detail: 'Wrong key' });
    expect(s.seen.filter((u) => u.includes(':8096'))).toHaveLength(1);
  });
  it('a red light is asked again after 20 s, a green one after 2 min', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let down = true;
      const s = stack((u) => (u.includes(':5055') && down ? json({}, 401) : undefined));
      expect((await s.get('seerr'))?.state).toBe('bad');
      down = false;
      expect((await s.get('seerr'))?.state).toBe('bad');
      const jf = s.seen.filter((u) => u.includes(':8096')).length;
      vi.setSystemTime(Date.now() + 21_000);
      expect((await s.get('seerr'))?.state).toBe('ok');
      expect(s.seen.filter((u) => u.includes(':8096'))).toHaveLength(jf);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a web address the server itself cannot open is a yellow note, never "needs attention"', async () => {
    const s = stack((u) => { if (u.includes('127.0.0.1:1/')) throw new Error('refused'); return undefined; });
    expect((await s.get('remote'))?.state).toBe('warn');
  });
});

describe('a saved value that would stop the server starting', () => {
  it('starts with the server values instead, and remembers why', () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-boot-'));
    const env: NodeJS.ProcessEnv = { MODE: 'live', JELLYFIN_URL: 'http://jellyfin:8096', JELLYFIN_API_KEY: 'server-key', CACHE_DIR: dir, STATE_FILE: join(dir, 'state.db'), HEADSTORE: 'off' };
    // Seerr address saved without its key: loadConfig refuses that pair
    new SetupStore(dir, loadSecret(dir, env)).update({ SEERR_URL: 'http://seerr:5055' });
    expect(SetupStore.fromEnv(env).get('SEERR_URL')).toBe('http://seerr:5055');
    const out = loadConfigWithSetup(env);
    expect(out.fallback).toMatch(/SEERR_API_KEY/);
    expect(out.cfg.seerrUrl).toBeUndefined();
    expect(out.cfg.jellyfinApiKey).toBe('server-key');
    expect(setupBootProblem()).toMatch(/SEERR_API_KEY/);
  });
});

// fresh installs (10 Dec friend test): new Jellyfin refuses X-Emby-Token; upstream AltMount takes its key only on /sabnzbd/api
describe('setup tests talk to fresh Jellyfin / upstream AltMount', () => {
  it('Jellyfin: Authorization header', async () => {
    const { runSetupTest } = await import('../../server/src/setup/tests');
    let auth: string | null = null;
    const f = (async (u: URL | string, init?: RequestInit) => {
      auth = new Headers(init?.headers).get('authorization');
      return new Response('{}', { status: auth === 'MediaBrowser Token="k"' ? 200 : 401 });
    }) as typeof fetch;
    const get = (n: string) => ({ JELLYFIN_URL: 'http://10.0.0.2:8096', JELLYFIN_API_KEY: 'k' })[n as 'JELLYFIN_URL'];
    expect(await runSetupTest('jellyfin', get, f)).toEqual({ ok: true, detail: 'Connected' });
  });
  it('AltMount: SABnzbd queue with the key; a wrong key says so', async () => {
    const { runSetupTest } = await import('../../server/src/setup/tests');
    const f = (async (u: URL | string) => {
      const url = new URL(String(u));
      expect(url.pathname).toBe('/sabnzbd/api');
      return new Response(JSON.stringify(url.searchParams.get('apikey') === 'good' ? { status: true, queue: {} } : { status: false, error: 'Invalid API key' }));
    }) as typeof fetch;
    const get = (key: string) => (n: string) => ({ ALTMOUNT_URL: 'http://10.0.0.2:8080', ALTMOUNT_API_KEY: key })[n as 'ALTMOUNT_URL'];
    expect(await runSetupTest('altmount', get('good'), f)).toEqual({ ok: true, detail: 'Connected' });
    expect(await runSetupTest('altmount', get('bad'), f)).toEqual({ ok: false, detail: 'Wrong key' });
  });
});

describe('Settings › Setup: GitHub key for updates', () => {
  const KEY = 'ghp_' + 'a'.repeat(36);
  const gh = (status: number, scopes: string | null = 'repo, read:packages') => (async () => new Response('{}', { status, headers: scopes === null ? {} : { 'x-oauth-scopes': scopes } })) as typeof fetch;
  it('says what is wrong with a key in plain words', async () => {
    expect((await testGithubKey('nope', gh(200))).ok).toBe(false);
    expect(await testGithubKey(KEY, gh(401))).toEqual({ ok: false, detail: 'GitHub refused this key: make a new one' });
    expect((await testGithubKey(KEY, gh(404))).detail).toMatch(/accept the GitHub invite/);
    expect((await testGithubKey(KEY, gh(200, 'repo'))).detail).toMatch(/read:packages/);
    expect((await testGithubKey(KEY, gh(403))).detail).toMatch(/limiting/);
    expect((await testGithubKey(KEY, (async () => { throw new Error('offline'); }) as typeof fetch)).detail).toMatch(/can't be reached/);
    expect((await testGithubKey(KEY, gh(200))).ok).toBe(true);
    // fine-grained keys list no scopes: accepted here, checked when the image downloads
    expect((await testGithubKey('github_pat_' + 'b'.repeat(40), gh(200, null))).ok).toBe(true);
  });
  it('a working key is kept for the updater (owner-only file), a refused one is not, an empty one removes it', async () => {
    const mk = async (f: typeof fetch) => {
      const dir = mkdtempSync(join(tmpdir(), 'evsiu-key-'));
      const app = Fastify();
      registerSetupRoutes(app, {} as never, { state: { audit: { add: () => undefined } } } as never, { adminSession: () => ({ userId: 'a', profile: { name: 'A' } }) as never, ip: () => '', limit: () => undefined, store: new SetupStore(dir, Buffer.alloc(32, 7)), updaterDir: join(dir, 'updater'), fetchImpl: f });
      await app.ready();
      return { app, file: join(dir, 'updater', 'github-key') };
    };
    const bad = await mk(gh(401));
    const r1 = await bad.app.inject({ method: 'PUT', url: SETUP_API.githubKey, payload: { key: KEY } });
    expect(r1.json()).toMatchObject({ ok: false });
    expect(existsSync(bad.file)).toBe(false);
    const good = await mk(gh(200));
    const r2 = await good.app.inject({ method: 'PUT', url: SETUP_API.githubKey, payload: { key: ` ${KEY} ` } });
    expect(r2.json()).toMatchObject({ ok: true, updates: { key: true } });
    expect(r2.body).not.toContain(KEY);
    expect(readFileSync(good.file, 'utf8').trim()).toBe(KEY);
    expect(statSync(good.file).mode & 0o077).toBe(0);
    await good.app.inject({ method: 'PUT', url: SETUP_API.githubKey, payload: { key: '' } });
    expect(existsSync(good.file)).toBe(false);
  });
});
