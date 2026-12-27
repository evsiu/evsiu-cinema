// End to end: seed → plan → apply → plan (must be empty) against in-process fakes of all 13 services, with every
// request validated against the service's OpenAPI document. Also: no secret ever reaches stdout.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStack, setEnvLine, SECRETS, summarise, type Stack } from './harness.js';
import { GOOD_INDEXER_KEY } from './fakes/servarr.js';
import { main } from '../src/cli.js';
import { setSink } from '../src/log.js';
import { parseEnv } from '../src/env.js';
import type { CallRecord } from './fakes/server.js';

const HERE = dirname(fileURLToPath(import.meta.url));

async function cli(stack: Stack, ...args: string[]): Promise<{ code: number; out: string; json: any }> {
  const lines: string[] = [];
  setSink({ write: (l) => lines.push(l) });
  try {
    const code = await main([...args, '--env', stack.envPath, '--config', stack.desiredPath, '--appdata', stack.appdata, '--json']);
    const out = lines.join('\n');
    const start = out.lastIndexOf('\n{\n  "reports"');
    const json = start >= 0 ? JSON.parse(out.slice(start + 1)) : null;
    return { code, out, json };
  } finally {
    setSink({ write: (l) => process.stdout.write(l + '\n') });
  }
}

function secretValues(stack: Stack): string[] {
  const env = parseEnv(readFileSync(stack.envPath, 'utf8'));
  const secretKeys = [...env.keys()].filter((k) => /(KEY|PASS|PASSWORD|SECRET|TOKEN|OBSCURED)/.test(k));
  return [...secretKeys.map((k) => env.get(k)!).filter((v) => v && v.length >= 6), SECRETS.USENET_PASS, SECRETS.JELLYFIN_ADMIN_PASSWORD, SECRETS.SPORTARR_KEY_IN_CONFIG, SECRETS.BAZARR_KEY_IN_CONFIG];
}

describe('evsiu-setup end to end against spec-validated fakes', () => {
  let stack: Stack;
  const outputs: string[] = [];
  let first: Awaited<ReturnType<typeof cli>>;
  let applied: Awaited<ReturnType<typeof cli>>;
  let second: Awaited<ReturnType<typeof cli>>;
  let afterRestart: Awaited<ReturnType<typeof cli>>;
  let planCalls: CallRecord[] = [];

  beforeAll(async () => {
    stack = await startStack();
    outputs.push(...stack.seedOutput);
    first = await cli(stack, 'plan');
    planCalls = stack.calls().slice();
    outputs.push(first.out);
    applied = await cli(stack, 'apply');
    outputs.push(applied.out);
    second = await cli(stack, 'plan');
    outputs.push(second.out);
    stack.jellyfin.restart(); // Edison restarts Jellyfin after the plugin install, as the note says
    afterRestart = await cli(stack, 'plan', '--detailed-exitcode');
    outputs.push(afterRestart.out);
  }, 120_000);

  afterAll(async () => {
    await stack?.close();
    const calls = stack.calls();
    const summary = summarise(calls);
    mkdirSync(resolve(HERE, '../test-results'), { recursive: true });
    writeFileSync(resolve(HERE, '../test-results/contract-report.json'), JSON.stringify(summary, null, 2));
  });

  it('first plan shows work for every service and does not write anything', () => {
    expect(first.code).toBe(0);
    const changed = first.json.reports.filter((r: any) => r.changes.length).map((r: any) => r.service);
    // nzbdav, qbittorrent, jellyfin (wizard first), the four arrs, sportarr, prowlarr, bazarr, cleanuparr, seerr, maintainerr, evsiu
    for (const s of ['nzbdav', 'qbittorrent', 'jellyfin', 'radarr', 'radarr-4k', 'sonarr', 'sonarr-4k', 'sportarr', 'prowlarr', 'bazarr', 'cleanuparr', 'seerr', 'maintainerr', 'evsiu-cinema']) expect(changed).toContain(s);
    // read-only: the only non-GET requests a plan makes are sign-ins and NzbDav's POST-shaped reads
    const allowed = new Set(['POST /Users/AuthenticateByName', 'POST /auth/jellyfin', 'POST /api/v2/auth/login', 'POST /api/auth/login', 'POST /api/is-onboarding', 'POST /api/get-config']);
    const writes = planCalls.filter((c) => c.method !== 'GET' && !allowed.has(c.operation ?? ''));
    expect(writes.map((c) => `${c.service} ${c.operation}`)).toEqual([]);
  });

  it('apply converges every service', () => {
    expect(applied.code, applied.out).toBe(0);
    for (const r of applied.json.reports) expect([r.service, r.outcome, r.error ?? '']).toEqual([r.service, expect.stringMatching(/ok|changed/), '']);
  });

  it('second plan is empty (idempotent) apart from the pending Jellyfin restart note', () => {
    expect(second.code).toBe(0);
    const left = second.json.reports.filter((r: any) => r.changes.length);
    expect(left).toEqual([]);
    expect(second.out).toContain('restart Jellyfin');
  });

  it('after the Jellyfin restart a --detailed-exitcode plan exits 0 (nothing to do)', () => {
    expect(afterRestart.code, afterRestart.out).toBe(0);
    expect(afterRestart.json.reports.every((r: any) => r.changes.length === 0)).toBe(true);
  });

  it('every request matched a documented operation and validated against its spec', () => {
    const calls = stack.calls();
    const bad = calls.filter((c) => !c.operation || c.requestErrors.length);
    expect(bad.map((c) => `${c.service} ${c.method} ${c.path}: ${c.requestErrors.join("; ")}`).join("\n")).toBe("");
    expect(calls.length).toBeGreaterThan(150);
  });

  it('the fakes answer with spec-valid responses (so the fakes are faithful to the specs)', () => {
    const bad = stack.calls().filter((c) => c.responseErrors.length);
    expect([...new Set(bad.map((c) => `${c.service} ${c.operation}: ${c.responseErrors.join("; ")}`))].join("\n")).toBe("");
  });

  it('never prints a secret (seed, plan, apply, --json output included)', () => {
    const all = outputs.join('\n');
    for (const s of secretValues(stack)) expect(all.includes(s), `secret leaked: ${s.slice(0, 3)}…`).toBe(false);
    expect(all).toContain('‹secret›');
  });

  it('the resulting configuration is the one SETTINGS.md describes', () => {
    const r = stack.arr.radarr.state;
    expect(r.downloadclients.map((d) => [d.name, d.priority, d.implementation])).toEqual([['NzbDav', 1, 'Sabnzbd'], ['qBittorrent (Mullvad)', 2, 'QBittorrent']]);
    expect(r.delayprofiles[0]).toMatchObject({ preferredProtocol: 'usenet', usenetDelay: 0, torrentDelay: 10 });
    expect(stack.arr['radarr-4k'].state.delayprofiles[0]).toMatchObject({ torrentDelay: 60 });
    expect(r.notifications[0]).toMatchObject({ implementation: 'MediaBrowser', onDownload: true, onUpgrade: true });
    expect(r.tags.map((t) => t.label).sort()).toEqual(['evsiu-keep', 'prewarm']);
    const j = stack.jellyfin.state;
    expect(j.encoding).toMatchObject({ HardwareAccelerationType: 'qsv', EnableIntelLowPowerHevcHwEncoder: true, EnableVppTonemapping: true, TranscodingTempPath: '/transcode', AllowAv1Encoding: false });
    const movies = j.folders.find((f) => f.Name === 'Movies')!;
    const kept = j.folders.find((f) => f.Name === 'Kept movies')!;
    expect(movies.LibraryOptions).toMatchObject({ EnableTrickplayImageExtraction: false, EnableChapterImageExtraction: false, EnableRealtimeMonitor: false, EnableLUFSScan: false });
    expect(kept.LibraryOptions).toMatchObject({ EnableTrickplayImageExtraction: true });
    expect(j.keys.map((k) => k.AppName).sort()).toEqual(['arr-connect', 'evsiu-cinema', 'maintainerr', 'seerr']);
    const sr = stack.seerr.state;
    expect(sr.initialized).toBe(true);
    expect(sr.radarr.map((x) => [x.name, x.is4k, x.isDefault, x.activeProfileName])).toEqual([['Radarr', false, true, 'Best available (4K first)'], ['Radarr 4K', true, true, 'Best quality (Remux 2160p)']]);
    expect(sr.jellyfin.libraries.every((l: any) => l.enabled)).toBe(true);
    const guest = sr.users.find((u) => u.jellyfinUsername === 'Guest')!;
    expect(guest.permissions).toBe(32 | 2097152 | 4194304);
    const env = parseEnv(readFileSync(stack.envPath, 'utf8'));
    for (const k of ['JELLYFIN_API_KEY', 'JELLYFIN_API_KEY_SEERR', 'JELLYFIN_API_KEY_MAINTAINERR', 'JELLYFIN_API_KEY_ARR', 'SEERR_API_KEY', 'SPORTARR_API_KEY', 'BAZARR_API_KEY', 'PREWARM_TAG_RADARR', 'PREWARM_TAG_SONARR']) expect(env.get(k), k).toBeTruthy();
  });
});

describe('drift: settings changed by hand in the UIs are put back, through the update endpoints', () => {
  it('plan lists the drift, apply repairs it with spec-valid PUT/POST updates, the next plan is clean', async () => {
    const stack = await startStack();
    try {
      expect((await cli(stack, 'apply')).code).toBe(0);
      const before = new Set(stack.calls());
      // someone clicks around: priorities, paths, toggles, rules, credentials pointing elsewhere
      const r = stack.arr.radarr.state;
      r.downloadclients[0]!.priority = 5;
      r.downloadclients[0]!.fields!.find((f) => f.name === 'host')!.value = 'old-sabnzbd';
      r.notifications[0]!.onUpgrade = false;
      stack.arr['sonarr-4k'].state.naming.seasonFolderFormat = 'S{season}';
      stack.arr.sonarr.state.mm.copyUsingHardlinks = false;
      stack.arr.radarr.state.dcc.autoRedownloadFailed = false;
      const p = stack.others.prowlarr.state;
      p.applications[0]!.fields!.find((f) => f.name === 'baseUrl')!.value = 'http://old:7878';
      p.indexerproxies[0]!.tags = [];
      const sr = stack.seerr.state;
      sr.radarr[0]!.activeDirectory = '/old';
      sr.jellyfin.libraries[0].enabled = false;
      sr.main.defaultPermissions = 32;
      stack.others.maintainerr.state.rules[0].rules = [];
      stack.others.maintainerr.state.servers.radarr[0].url = 'http://old:7878';
      stack.others.cleanuparr.state.arr.radarr![0].url = 'http://old:7878';
      stack.others.cleanuparr.state.clients[0].username = 'someone-else';
      stack.others.sportarr.state.clients[0].priority = 9;
      stack.others.sportarr.state.notifications[0].configJson = JSON.stringify({ host: 'http://old:8096', onDownload: false });
      stack.others.qbittorrent.state.categories.tv!.savePath = '/old/tv';
      stack.others.qbittorrent.state.prefs.current_network_interface = '';
      stack.others.nzbdav.state.config.set('usenet.max-download-connections', '5');
      stack.others.bazarr.state.settings.radarr!.ip = 'old-radarr';
      const j = stack.jellyfin.state;
      j.folders.find((f) => f.Name === 'Movies')!.LibraryOptions.EnableTrickplayImageExtraction = true;
      j.folders.find((f) => f.Name === 'Kept movies')!.Locations = [];
      j.users.find((u) => u.Name === 'Guest')!.Policy.RemoteClientBitrateLimit = 40_000_000;
      j.encoding.EnableVppTonemapping = false;
      // Live TV inputs added to .env
      writeFileSync(stack.envPath, readFileSync(stack.envPath, 'utf8') + '\nHDHOMERUN_URL=http://192.168.1.60\nFAST_M3U_URL=http://fastchannels:5523/evsiu.m3u\nXMLTV_URL=http://fastchannels:5523/evsiu.xml\nSCHEDULES_DIRECT_USER=edison\nSCHEDULES_DIRECT_PASSWORD=sd-pass-1234\nSCHEDULES_DIRECT_LINEUP=USA-OTA-10001\n');

      const plan = await cli(stack, 'plan');
      const changed = Object.fromEntries(plan.json.reports.map((x: any) => [x.service, x.changes.map((c: any) => `${c.action} ${c.resource}`)]));
      expect(changed.radarr).toEqual(expect.arrayContaining(['update download client NzbDav', 'update connect Jellyfin', 'update completed download handling']));
      expect(changed['sonarr-4k']).toContain('update naming');
      expect(changed.prowlarr).toEqual(expect.arrayContaining(['update app Radarr', 'update indexer proxy FlareSolverr']));
      expect(changed.seerr).toEqual(expect.arrayContaining(['update radarr server Radarr', 'update libraries', 'update main settings']));
      expect(changed.jellyfin).toEqual(expect.arrayContaining(['update library "Movies" options', 'update library "Kept movies" path', 'update user Guest policy', 'create tuner HDHomeRun', 'create tuner M3U (FAST channels)', 'create guide XMLTV', 'create guide Schedules Direct']));
      for (const svc of ['maintainerr', 'cleanuparr', 'sportarr', 'qbittorrent', 'nzbdav', 'bazarr']) expect(changed[svc]!.length, svc).toBeGreaterThan(0);

      const fix = await cli(stack, 'apply');
      expect(fix.code, fix.out).toBe(0);
      const clean = await cli(stack, 'plan');
      expect(clean.json.reports.filter((x: any) => x.changes.length)).toEqual([]);
      expect(r.downloadclients[0]!.priority).toBe(1);
      expect(stack.others.qbittorrent.state.prefs.current_network_interface).toBe('tun0');
      const later = stack.calls().filter((c) => !before.has(c));
      const bad = later.filter((c) => !c.operation || c.requestErrors.length || c.responseErrors.length);
      expect(bad.map((c) => `${c.service} ${c.operation}: ${c.requestErrors.join('; ')} ${c.responseErrors.join('; ')}`).join('\n')).toBe('');
      const ops = new Set(later.map((c) => `${c.service} ${c.operation}`));
      const opList = [...ops];
      for (const o of ['radarr PUT /api/v3/downloadclient/{id}', 'radarr PUT /api/v3/notification/{id}', 'radarr PUT /api/v3/config/downloadclient/{id}', 'prowlarr PUT /api/v1/applications/{id}', 'prowlarr PUT /api/v1/indexerproxy/{id}', 'seerr PUT /settings/radarr/{radarrId}', 'seerr PUT /settings/jellyfin/library/{libraryId}', 'jellyfin POST /Library/VirtualFolders/LibraryOptions', 'jellyfin POST /Library/VirtualFolders/Paths', 'jellyfin POST /LiveTv/TunerHosts', 'jellyfin POST /LiveTv/ListingProviders', 'jellyfin GET /Users/{userId}', 'maintainerr PUT /api/rules', 'maintainerr PUT /api/settings/{kind}/{id}', 'cleanuparr PUT /api/configuration/{kind}/instances/{id}', 'cleanuparr PUT /api/configuration/download_client/{id}', 'sportarr PUT /api/downloadclient/{id}', 'sportarr PUT /api/notification/{id}', 'qbittorrent POST /api/v2/torrents/editCategory']) expect(opList, o).toContain(o);
      mkdirSync(resolve(HERE, '../test-results'), { recursive: true });
      writeFileSync(resolve(HERE, '../test-results/contract-report-drift.json'), JSON.stringify(summarise(stack.calls()), null, 2));
    } finally {
      await stack.close();
    }
  }, 120_000);
});

describe('ordering guards', () => {
  it('Seerr waits (blocked note, no server created) until Recyclarr has created the quality profiles', async () => {
    const stack = await startStack({ recyclarrRan: false });
    try {
      const r = await cli(stack, 'apply');
      expect(r.out).toContain('quality profile "Best available (4K first)" missing');
      expect(stack.seerr.state.radarr).toEqual([]);
      const bad = stack.calls().filter((c) => !c.operation || c.requestErrors.length);
      expect(bad).toEqual([]);
    } finally {
      await stack.close();
    }
  }, 120_000);
});

describe('titles added before the quality profiles existed', () => {
  // 26 Dec 2026: a friend's Sonarr still used its stock HD-1080p, which took a French TV rip of a Japanese show
  it('move from a stock profile to Best available (anime to its own); one the owner made stays; nothing is searched', async () => {
    const stack = await startStack();
    try {
      const { sonarr, radarr } = stack.arr;
      for (const a of [sonarr, radarr]) a.state.qualityprofiles.push({ id: 6, name: 'HD-1080p' }, { id: 77, name: 'My own' });
      sonarr.state.titles.push({ id: 1, seriesType: 'anime', qualityProfileId: 6 }, { id: 2, seriesType: 'standard', qualityProfileId: 6 }, { id: 3, seriesType: 'anime', qualityProfileId: 77 });
      radarr.state.titles.push({ id: 4, qualityProfileId: 1 }, { id: 5, qualityProfileId: 77 });
      expect((await cli(stack, 'apply')).code).toBe(0);
      const on = (a: typeof sonarr) => a.state.titles.map((t) => a.state.qualityprofiles.find((p) => p.id === t.qualityProfileId)!.name);
      expect(on(sonarr)).toEqual(['Best available (anime)', 'Best available (4K first)', 'My own']);
      expect(on(radarr)).toEqual(['Best available (4K first)', 'My own']);
      expect(stack.seerr.state.sonarr[0]).toMatchObject({ activeProfileName: 'Best available (4K first)', activeAnimeProfileName: 'Best available (anime)' });
      expect(stack.calls().filter((c) => c.path.includes('/command'))).toEqual([]);
      expect(stack.calls().filter((c) => !c.operation || c.requestErrors.length)).toEqual([]);
      expect((await cli(stack, 'plan')).out).not.toContain('titles on');
    } finally {
      await stack.close();
    }
  }, 120_000);
});

describe('torrent indexer minimum seeders', () => {
  it('raises a low or unset floor, leaves a higher one and Usenet indexers alone, then settles', async () => {
    const stack = await startStack();
    try {
      const seeders = (v: unknown) => ({ name: 'torrentBaseSettings.appMinimumSeeders', value: v }) as any;
      const ix = stack.others.prowlarr.state.indexers;
      ix.push(
        { id: 11, name: 'LowTorrent', fields: [{ name: 'baseUrl', value: 'https://a.example' } as any, seeders(1)] },
        { id: 12, name: 'UnsetTorrent', fields: [seeders(null)] },
        { id: 13, name: 'PickyTorrent', fields: [seeders(10)] },
        { id: 14, name: 'UsenetOne', fields: [{ name: 'apiKey', value: 'x' } as any] },
      );
      await cli(stack, 'apply');
      const val = (id: number) => ix.find((i) => i.id === id)!.fields!.find((f) => f.name === 'torrentBaseSettings.appMinimumSeeders')?.value;
      expect(val(11)).toBe(3);
      expect(val(12)).toBe(3);
      expect(val(13)).toBe(10);
      expect(ix.find((i) => i.id === 14)!.fields!.some((f) => f.name === 'torrentBaseSettings.appMinimumSeeders')).toBe(false);
      const again = await cli(stack, 'plan');
      expect(again.json.reports.find((r: any) => r.service === 'prowlarr').changes).toEqual([]);
    } finally {
      await stack.close();
    }
  }, 120_000);
});

describe('Usenet indexer from the installer', () => {
  it('adds the indexer the owner typed, from Prowlarr’s own definition, then settles', async () => {
    const stack = await startStack();
    try {
      setEnvLine(stack.envPath, 'USENET_INDEXER_NAME', 'nzb geek');
      setEnvLine(stack.envPath, 'USENET_INDEXER_API_KEY', GOOD_INDEXER_KEY);
      setEnvLine(stack.envPath, 'USENET_INDEXER2_NAME', 'https://indexer.example.org/');
      setEnvLine(stack.envPath, 'USENET_INDEXER2_API_KEY', GOOD_INDEXER_KEY);
      const r = await cli(stack, 'apply');
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain(GOOD_INDEXER_KEY);
      expect(r.out).not.toContain('no indexers yet');
      const ix = stack.others.prowlarr.state.indexers;
      const geek = ix.find((i) => i.name === 'NZBgeek')!;
      expect(geek.fields!.find((f) => f.name === 'baseUrl')!.value).toBe('https://api.nzbgeek.info');
      expect(geek.fields!.find((f) => f.name === 'apiKey')!.value).toBe(GOOD_INDEXER_KEY);
      expect(geek).toMatchObject({ enable: true, appProfileId: 1, protocol: 'usenet', implementation: 'Newznab' });
      const other = ix.find((i) => i.name === 'indexer.example.org')!;
      expect(other.fields!.find((f) => f.name === 'baseUrl')!.value).toBe('https://indexer.example.org');
      const again = await cli(stack, 'plan');
      expect(again.json.reports.find((x: any) => x.service === 'prowlarr').changes).toEqual([]);
      const bad = stack.calls().filter((c) => c.service === 'prowlarr' && (!c.operation || c.requestErrors.length));
      expect(bad).toEqual([]);
    } finally {
      await stack.close();
    }
  }, 120_000);

  it('a wrong key fails with a plain reason; one added by hand under another name is not added twice', async () => {
    const stack = await startStack();
    try {
      setEnvLine(stack.envPath, 'USENET_INDEXER_NAME', 'NZBgeek');
      setEnvLine(stack.envPath, 'USENET_INDEXER_API_KEY', 'wrongkey');
      const r = await cli(stack, 'apply');
      expect(r.code).toBe(1);
      expect(r.out).toContain('indexer NZBgeek: the indexer refused the API key');
      expect(r.out).toContain('Unable to connect to indexer');
      expect(r.out).not.toContain('wrongkey');
      // the apps were still connected before the indexer step
      expect(stack.others.prowlarr.state.applications.length).toBeGreaterThan(0);

      stack.others.prowlarr.state.indexers.push({ id: 77, name: 'my geek', protocol: 'usenet', enable: false, appProfileId: 1, fields: [{ name: 'baseUrl', value: 'https://api.nzbgeek.info' } as any, { name: 'apiKey', value: 'old', privacy: 'apiKey' } as any] });
      setEnvLine(stack.envPath, 'USENET_INDEXER_API_KEY', GOOD_INDEXER_KEY);
      const fix = await cli(stack, 'apply');
      expect(fix.code, fix.out).toBe(0);
      const ix = stack.others.prowlarr.state.indexers.filter((i) => i.protocol === 'usenet');
      expect(ix.length).toBe(1);
      expect(ix[0]!.enable).toBe(true);
      expect(ix[0]!.fields!.find((f) => f.name === 'apiKey')!.value).toBe(GOOD_INDEXER_KEY);

      setEnvLine(stack.envPath, 'USENET_INDEXER2_NAME', 'NoSuchIndexer');
      setEnvLine(stack.envPath, 'USENET_INDEXER2_API_KEY', GOOD_INDEXER_KEY);
      const unknown = await cli(stack, 'apply');
      expect(unknown.code).toBe(0);
      expect(unknown.out).toContain('Prowlarr has no Usenet indexer called "NoSuchIndexer"');
      expect(unknown.out).toContain('DrunkenSlug, NZBFinder, NZBgeek');
    } finally {
      await stack.close();
    }
  }, 120_000);
});
