// The home stack (EVSIU_STACK=home, deploy/home): what a friend's server gets on a new install and when an older one updates,
// and that a setting the owner changed is left alone (src/choices.ts).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startStack, setEnvLine, type Stack } from './harness.js';
import { main } from '../src/cli.js';
import { setSink } from '../src/log.js';
import { parseEnv } from '../src/env.js';
import { HOME_LANGUAGES, HOME_SUBTITLE_PROVIDERS } from '../src/home.js';

const SKIP = ['--skip', 'qbittorrent,cleanuparr,maintainerr'];

async function cli(stack: Stack, cmd: 'plan' | 'apply', home = true): Promise<{ code: number; out: string; changes: string[] }> {
  const lines: string[] = [];
  setSink({ write: (l) => lines.push(l) });
  if (home) process.env.EVSIU_STACK = 'home';
  else delete process.env.EVSIU_STACK;
  try {
    const code = await main([cmd, ...SKIP, '--env', stack.envPath, '--config', stack.desiredPath, '--appdata', stack.appdata, '--json']);
    const out = lines.join('\n');
    const json = JSON.parse(out.slice(out.lastIndexOf('\n{\n  "reports"') + 1));
    return { code, out, changes: json.reports.flatMap((r: any) => r.changes.map((c: any) => `${r.service}: ${c.resource}`)) };
  } finally {
    delete process.env.EVSIU_STACK;
    setSink({ write: (l) => process.stdout.write(l + '\n') });
  }
}

const token = (s: Stack) => parseEnv(readFileSync(s.envPath, 'utf8')).get('ARR_WEBHOOK_TOKEN') ?? '';
const fields = (r: any) => Object.fromEntries(r.fields.map((f: any) => [f.name, f.value]));
/** what install.sh and updater.sh write once setup has finished */
const finished = (s: Stack) => {
  mkdirSync(join(s.appdata, 'evsiu/updater'), { recursive: true });
  writeFileSync(join(s.appdata, 'evsiu/updater/setup-done'), 'v0.18.9\n');
};

function expectHome(stack: Stack): void {
  for (const a of ['radarr', 'radarr-4k', 'sonarr', 'sonarr-4k'] as const) {
    const st = stack.arr[a].state;
    expect(fields(st.downloadclients[0])).toMatchObject({ host: '127.0.0.1', urlBase: '/api/hooks/sab', useSsl: false });
    expect(st.downloadclients).toHaveLength(1);
    expect(st.dcc).toMatchObject({ enableCompletedDownloadHandling: true, autoRedownloadFailed: false, autoRedownloadFailedFromInteractiveSearch: false });
    expect(st.mm).toMatchObject({ enableMediaInfo: false, importExtraFiles: false });
    expect(st.ix.rssSyncInterval).toBe(0);
    // the app reads the main pair only: a 4K one's ids would name other titles
    expect(st.notifications.map((n) => n.name)).toEqual(a.endsWith('4k') ? ['Jellyfin'] : ['Jellyfin', 'evsiu-media']);
  }
  const hook = stack.arr.radarr.state.notifications[1]!;
  expect(hook).toMatchObject({ implementation: 'Webhook', onGrab: true, onDownload: true, onMovieFileDelete: true, onMovieDelete: false });
  expect(fields(hook)).toMatchObject({ method: 1, url: expect.stringMatching(/\/api\/hooks\/arr$/), headers: [{ key: 'X-Evsiu-Hook', value: token(stack) }] });
  const s = stack.seerr.state;
  expect(s.main).toMatchObject({ applicationTitle: 'Requests', applicationUrl: '', discoverRegion: '', defaultQuotas: { movie: { quotaLimit: 0 }, tv: { quotaLimit: 0 } } });
  expect(s.radarr.map((x) => [x.name, x.preventSearch, x.syncEnabled])).toEqual([['Radarr', true, false], ['Radarr 4K', false, false]]);
  expect(s.sonarr.map((x) => x.preventSearch)).toEqual([false, false]);
  const j = stack.jellyfin.state;
  expect(j.config.RemoteClientBitrateLimit).toBe(0);
  expect(j.encoding.TranscodingTempPath).toBe('/cache/transcodes');
  expect(j.folders.find((f) => f.Name === 'Movies')!.LibraryOptions).toMatchObject({ EnableRealtimeMonitor: true, EnableLUFSScan: false });
  const b = stack.others.bazarr.state;
  expect(b.settings.general).toMatchObject({ movie_default_profile: 2, serie_default_profile: 2, adaptive_searching: false, enabled_providers: HOME_SUBTITLE_PROVIDERS });
  expect(b.profiles.map((p: any) => [p.profileId, p.name])).toEqual([[1, 'EN'], [2, 'Everything']]);
  expect(b.profiles[1].items.map((i: any) => i.language)).toEqual(HOME_LANGUAGES);
  expect(b.settings.subf2m!.user_agent).toMatch(/^Mozilla/);
}

function expectSpecClean(stack: Stack): void {
  const bad = stack.calls().filter((c) => !c.operation || c.requestErrors.length);
  expect(bad.map((c) => `${c.service} ${c.method} ${c.path}: ${c.requestErrors.join('; ')}`).join('\n')).toBe('');
}

describe('a friend\'s server', () => {
  let stack: Stack;
  beforeEach(async () => {
    stack = await startStack({ backend: 'altmount' });
  });
  afterEach(async () => {
    await stack.close();
  });

  it('a new install gets what Edison\'s server has, and a second run changes nothing', async () => {
    const r = await cli(stack, 'apply');
    expect(r.code, r.out).toBe(0);
    expect(token(stack)).toMatch(/^[0-9a-f]{48}$/);
    expectHome(stack);
    expect(r.out).not.toContain(token(stack));
    expect((await cli(stack, 'plan')).changes).toEqual([]);
    expectSpecClean(stack);
  });

  it('an install from before this version gets it at its next update, except what its owner changed', async () => {
    // set up the way every release up to v0.18.9 did
    expect((await cli(stack, 'apply', false)).code).toBe(0);
    finished(stack);
    expect(stack.arr.radarr.state.dcc.autoRedownloadFailed).toBe(true);
    // the owner's own choices since then
    stack.arr.sonarr.state.dcc.autoRedownloadFailedFromInteractiveSearch = false;
    stack.arr.radarr.state.naming.movieFolderFormat = '{Movie Title}';
    stack.arr.radarr.state.mm.recycleBin = '/mnt/media/bin';
    stack.arr.sonarr.state.ix.rssSyncInterval = 45;
    stack.seerr.state.main.applicationTitle = 'Movie night';
    stack.seerr.state.main.defaultQuotas = { movie: { quotaLimit: 3, quotaDays: 7 }, tv: { quotaLimit: 1, quotaDays: 7 } };
    stack.jellyfin.state.encoding.H264Crf = 20;
    Object.assign(stack.seerr.state.sonarr[0]!, { activeProfileId: 99, activeProfileName: 'My own', enableSeasonFolders: false });
    stack.others.bazarr.state.settings.general!.enabled_providers = ['gestdown', 'wizdom'];

    const r = await cli(stack, 'apply');
    expect(r.code, r.out).toBe(0);
    expect(stack.arr.radarr.state.naming.movieFolderFormat).toBe('{Movie Title}');
    expect(stack.arr.radarr.state.mm.recycleBin).toBe('/mnt/media/bin');
    expect(stack.arr.sonarr.state.ix.rssSyncInterval).toBe(45);
    expect(stack.seerr.state.main).toMatchObject({ applicationTitle: 'Movie night', defaultQuotas: { movie: { quotaLimit: 3 } }, applicationUrl: '' });
    expect(stack.jellyfin.state.encoding.H264Crf).toBe(20);
    expect(stack.seerr.state.sonarr[0]).toMatchObject({ activeProfileId: 99, activeProfileName: 'My own', enableSeasonFolders: false, activeAnimeProfileName: 'Best available (anime)', syncEnabled: false });
    expect(stack.others.bazarr.state.settings.general!.enabled_providers).toEqual(['gestdown', 'wizdom']);
    expect(r.out).toContain('kept your own movieFolderFormat');

    // everything else is the same as on a new install
    stack.arr.sonarr.state.ix.rssSyncInterval = 0;
    Object.assign(stack.seerr.state.main, { applicationTitle: 'Requests', defaultQuotas: { movie: { quotaLimit: 0 }, tv: { quotaLimit: 0 } } });
    stack.others.bazarr.state.settings.general!.enabled_providers = [...HOME_SUBTITLE_PROVIDERS];
    expectHome(stack);
    expectSpecClean(stack);
  });

  it('after that, a changed setting stays changed, and a broken connection is still repaired', async () => {
    expect((await cli(stack, 'apply')).code).toBe(0);
    finished(stack);
    const dcc = stack.arr.radarr.state.dcc;
    dcc.autoRedownloadFailed = true; // the very value older releases shipped, now chosen by the owner
    stack.jellyfin.state.config.ServerName = 'Our cinema';
    const bz = stack.others.bazarr.state;
    bz.profiles = bz.profiles.filter((p: any) => p.name !== 'Everything');
    bz.settings.general!.movie_default_profile = 1;
    bz.settings.general!.serie_default_profile = 1;
    stack.arr.radarr.state.downloadclients[0]!.fields!.find((f) => f.name === 'host')!.value = 'somewhere-else';
    stack.jellyfin.state.folders.find((f) => f.Name === 'Movies')!.LibraryOptions.EnableLUFSScan = true;

    const r = await cli(stack, 'apply');
    expect(r.code, r.out).toBe(0);
    expect(dcc.autoRedownloadFailed || stack.arr.radarr.state.dcc.autoRedownloadFailed).toBe(true);
    expect(stack.arr.radarr.state.dcc.autoRedownloadFailed).toBe(true);
    expect(stack.jellyfin.state.config.ServerName).toBe('Our cinema');
    expect(bz.profiles.map((p: any) => p.name)).toEqual(['EN']);
    expect(fields(stack.arr.radarr.state.downloadclients[0])).toMatchObject({ host: '127.0.0.1' });
    expect(stack.jellyfin.state.folders.find((f) => f.Name === 'Movies')!.LibraryOptions.EnableLUFSScan).toBe(false);
    expect((await cli(stack, 'plan')).changes).toEqual([]);
  });

  it('a service set up from scratch again gets every setting, not its factory ones', async () => {
    expect((await cli(stack, 'apply')).code).toBe(0);
    finished(stack);
    const st = stack.arr.radarr.state;
    st.downloadclients.length = 0;
    st.notifications.length = 0;
    Object.assign(st.dcc, { autoRedownloadFailed: true });
    st.ix.rssSyncInterval = 30;
    const r = await cli(stack, 'apply');
    expect(r.code, r.out).toBe(0);
    expectHome(stack);
  });

  it('the app does not run yet on a new install: downloads work without it, and are moved over once it runs', async () => {
    const waits = join(stack.appdata, 'evsiu/updater/app-waits');
    stack.app.state.running = false;
    const first = await cli(stack, 'apply');
    expect(first.code, first.out).toBe(0);
    expect(fields(stack.arr.radarr.state.downloadclients[0]).urlBase).toBe('/sabnzbd');
    expect(stack.arr.radarr.state.notifications.map((n) => n.name)).toEqual(['Jellyfin']);
    expect(readFileSync(waits, 'utf8').trim().split('\n')).toHaveLength(6);

    // running, but started before the webhook token was made (an update)
    stack.app.state.running = true;
    stack.app.state.token = 'an older one';
    expect((await cli(stack, 'apply')).code).toBe(0);
    expect(fields(stack.arr.radarr.state.downloadclients[0]).urlBase).toBe('/api/hooks/sab');
    expect(existsSync(waits)).toBe(true);

    // a run that fails leaves the rest waiting
    stack.app.state.token = token(stack);
    const { auth } = stack.arr.sonarr.server;
    stack.arr.sonarr.server.auth = () => false;
    expect((await cli(stack, 'apply')).code).toBe(1);
    expect(existsSync(waits)).toBe(true);
    stack.arr.sonarr.server.auth = auth;

    expect((await cli(stack, 'apply')).code).toBe(0);
    expect(existsSync(waits)).toBe(false);
    expectHome(stack);

    // it being down for a moment later changes nothing back
    stack.app.state.running = false;
    expect((await cli(stack, 'plan')).changes).toEqual([]);
  });

  it('a program a release drops: its entry in Prowlarr goes at the next update, one the owner made for a program of their own stays', async () => {
    // releases up to v0.18.10 brought FlareSolverr and set it up in Prowlarr
    expect((await cli(stack, 'apply', false)).code).toBe(0);
    finished(stack);
    const st = stack.others.prowlarr.state;
    expect(st.indexerproxies.map((p) => fields(p).host)).toEqual(['http://flaresolverr:8191/']);
    const mine = structuredClone(st.indexerproxies[0]!);
    Object.assign(mine, { id: 9001, name: 'My solver' });
    mine.fields!.find((f) => f.name === 'host')!.value = 'http://solver.home:8191/';
    st.indexerproxies.push(mine);
    st.indexers.push({ id: 9002, name: 'Tagged site', enable: true, tags: [...(st.indexerproxies[0]!.tags as number[])], fields: [] });

    const r = await cli(stack, 'apply');
    expect(r.code, r.out).toBe(0);
    expect(st.indexerproxies.map((p) => p.name)).toEqual(['My solver']);
    expect(r.out).toContain('Tagged site connects directly now');
    expect(st.indexers.some((i) => i.name === 'Tagged site')).toBe(true);
    expect((await cli(stack, 'plan')).changes).toEqual([]);
    expectSpecClean(stack);
  });

  it('an owner who lets Seerr search again (MOVIE_SEARCH_OWNER=seerr) gets that in Seerr too', async () => {
    setEnvLine(stack.envPath, 'MOVIE_SEARCH_OWNER', 'seerr');
    expect((await cli(stack, 'apply')).code).toBe(0);
    expect(stack.seerr.state.radarr[0]!.preventSearch).toBe(false);
  });
});
