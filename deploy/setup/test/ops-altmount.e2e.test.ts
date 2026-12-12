// Round 8 (ops): the AltMount Usenet backend (USENET_BACKEND=altmount) end to end against spec-validated fakes —
// AltMount's published /api OpenAPI document + the derived /live and /sabnzbd/api schema — and the switch from NzbDav.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { startStack, setEnvLine, summarise, SECRETS, type Stack } from './harness.js';
import { main } from '../src/cli.js';
import { setSink } from '../src/log.js';
import { parseEnv } from '../src/env.js';
import { rcloneReveal } from '../src/seed.js';
import { toYaml } from '../src/services/altmount.js';

const HERE = dirname(fileURLToPath(import.meta.url));

async function cli(stack: Stack, ...args: string[]): Promise<{ code: number; out: string; json: any }> {
  const lines: string[] = [];
  setSink({ write: (l) => lines.push(l) });
  try {
    const code = await main([...args, '--env', stack.envPath, '--config', stack.desiredPath, '--appdata', stack.appdata, ...(args[0] === 'seed' ? [] : ['--json'])]);
    const out = lines.join('\n');
    const start = out.lastIndexOf('\n{\n  "reports"');
    return { code, out, json: start >= 0 ? JSON.parse(out.slice(start + 1)) : null };
  } finally {
    setSink({ write: (l) => process.stdout.write(l + '\n') });
  }
}

const env = (s: Stack) => parseEnv(readFileSync(s.envPath, 'utf8'));

function secrets(stack: Stack): string[] {
  const e = env(stack);
  return [...[...e.keys()].filter((k) => /(KEY|PASS|PASSWORD|SECRET|TOKEN|OBSCURED)/.test(k)).map((k) => e.get(k)!).filter((v) => v && v.length >= 6), SECRETS.USENET_PASS];
}

describe('AltMount backend: seed → plan → apply → plan', () => {
  let stack: Stack;
  const outputs: string[] = [];
  let first: Awaited<ReturnType<typeof cli>>;
  let applied: Awaited<ReturnType<typeof cli>>;
  let second: Awaited<ReturnType<typeof cli>>;

  beforeAll(async () => {
    stack = await startStack({ backend: 'altmount' });
    outputs.push(...stack.seedOutput);
    first = await cli(stack, 'plan');
    outputs.push(first.out);
    applied = await cli(stack, 'apply');
    outputs.push(applied.out);
    second = await cli(stack, 'plan', '--detailed-exitcode');
    outputs.push(second.out);
  }, 120_000);

  afterAll(async () => {
    await stack?.close();
    mkdirSync(resolve(HERE, '../test-results'), { recursive: true });
    writeFileSync(resolve(HERE, '../test-results/contract-report-altmount.json'), JSON.stringify(summarise(stack.calls()), null, 2));
  });

  it('seed points the rclone remote at AltMount and writes its first-run config.yaml (secrets included, 32-char key)', () => {
    const e = env(stack);
    // seed runs with the shipped defaults, exactly as on the NAS (the compose service name)
    expect(e.get('USENET_DAV_URL')).toBe('http://altmount:8080/webdav/');
    expect(e.get('USENET_MOUNT')).toBe('/mnt/remote/altmount');
    expect(e.get('USENET_DAV_USER')).toBe('rclone');
    expect(rcloneReveal(e.get('USENET_DAV_PASS_OBSCURED')!)).toBe(e.get('ALTMOUNT_WEBDAV_PASSWORD'));
    expect(e.get('ALTMOUNT_API_KEY')).toMatch(/^[0-9a-f]{32}$/);
    expect(e.get('ALTMOUNT_ADMIN_PASSWORD')!.length).toBeGreaterThanOrEqual(12);
    const file = join(stack.appdata, 'altmount/config.yaml');
    expect(existsSync(file)).toBe(true);
    const cfg = YAML.parse(readFileSync(file, 'utf8'));
    expect(cfg).toMatchObject({
      api: { key_override: e.get('ALTMOUNT_API_KEY') },
      webdav: { port: 8080, user: 'rclone', password: e.get('ALTMOUNT_WEBDAV_PASSWORD') },
      mount_type: 'none',
      mount_path: '/mnt/remote/altmount',
      import: { import_strategy: 'SYMLINK', import_dir: '/mnt/media/.altmount/completed' },
      sabnzbd: { enabled: true, complete_dir: '/' },
      providers: [{ host: SECRETS.USENET_HOST, username: SECRETS.USENET_USER, password: SECRETS.USENET_PASS, tls: true, port: 563, max_connections: 20 }],
    });
    expect(cfg.sabnzbd.categories.map((c: any) => `${c.name}:${c.type}`)).toEqual(['Default:', 'movies:radarr', 'movies-4k:radarr', 'tv:sonarr', 'tv-4k:sonarr', 'sports:']);
    expect(cfg.arrs.radarr_instances.map((i: any) => i.name)).toEqual(['radarr', 'radarr-4k']);
    expect(stack.seedOutput.join('\n')).not.toContain('COMPOSE_PROFILES');
  });

  it('first plan wants only the AltMount admin account (config.yaml already carries the rest) and the arr clients', () => {
    expect(first.code, first.out).toBe(0);
    const alt = first.json.reports.find((r: any) => r.service === 'altmount');
    expect(alt.changes.map((c: any) => `${c.action} ${c.resource}`)).toEqual(['create admin account']);
    expect(first.json.reports.some((r: any) => r.service === 'nzbdav')).toBe(false);
  });

  it('apply converges; the next plan is empty (exit 0 with --detailed-exitcode)', () => {
    expect(applied.code, applied.out).toBe(0);
    for (const r of applied.json.reports) expect([r.service, r.outcome, r.error ?? '']).toEqual([r.service, expect.stringMatching(/ok|changed/), '']);
    expect(second.code, second.out).toBe(0);
    expect(second.json.reports.filter((r: any) => r.changes.length)).toEqual([]);
  });

  it('Radarr/Sonarr/Sportarr send NZBs to AltMount through its SABnzbd API (urlBase /sabnzbd, key = api.key_override)', () => {
    const key = env(stack).get('ALTMOUNT_API_KEY');
    for (const a of ['radarr', 'radarr-4k', 'sonarr', 'sonarr-4k'] as const) {
      const dc = stack.arr[a].state.downloadclients;
      expect(dc.map((d) => [d.name, d.priority, d.implementation])).toEqual([['AltMount', 1, 'Sabnzbd'], ['qBittorrent (Mullvad)', 2, 'QBittorrent']]);
      const f = Object.fromEntries(dc[0]!.fields!.map((x) => [x.name, x.value]));
      expect(f).toMatchObject({ host: '127.0.0.1', urlBase: '/sabnzbd', useSsl: false });
      expect(f.apiKey === key || f.apiKey === '********').toBe(true);
    }
    const sp = stack.others.sportarr.state.clients;
    expect(sp.map((c: any) => [c.name, c.type, c.urlBase, c.priority])).toEqual([['AltMount', 5, '/sabnzbd', 1], ['qBittorrent (Mullvad)', 0, '', 2]]);
    expect(sp[0].apiKey).toBe(key);
    // and the CLI checked that key against the SABnzbd-compatible endpoint itself
    expect(stack.calls().some((c) => c.service === 'altmount-compat' && c.operation === 'GET /sabnzbd/api' && c.status === 200)).toBe(true);
    expect(stack.others.nzbdav.server.calls).toEqual([]);
  });

  it('every request matched a documented operation (published /api spec or the derived compat spec); responses valid', () => {
    const calls = stack.calls().filter((c) => c.service.startsWith('altmount'));
    expect(calls.length).toBeGreaterThan(8);
    const bad = calls.filter((c) => !c.operation || c.requestErrors.length || c.responseErrors.length);
    expect(bad.map((c) => `${c.service} ${c.method} ${c.path}: ${c.requestErrors.join('; ')} ${c.responseErrors.join('; ')}`).join('\n')).toBe('');
    expect(calls.filter((c) => c.spec === 'published').map((c) => c.operation)).toEqual(expect.arrayContaining(['GET /auth/registration-status', 'POST /auth/register', 'POST /auth/login', 'GET /config']));
    const all = stack.calls().filter((c) => !c.operation || c.requestErrors.length);
    expect(all.map((c) => `${c.service} ${c.method} ${c.path}: ${c.requestErrors.join('; ')}`).join('\n')).toBe('');
  });

  it('drift in AltMount (strategy, category, provider connections) is shown and repaired through PATCH/PUT', async () => {
    const st = stack.others.altmount.state;
    st.config.import.import_strategy = 'NONE';
    st.config.sabnzbd.categories = st.config.sabnzbd.categories.filter((c: any) => c.name !== 'tv-4k');
    st.config.providers[0].max_connections = 8;
    const plan = await cli(stack, 'plan');
    const alt = plan.json.reports.find((r: any) => r.service === 'altmount');
    expect(alt.changes.map((c: any) => `${c.action} ${c.resource}`)).toEqual(['update config sabnzbd', 'update config import', `update provider ${SECRETS.USENET_HOST}`]);
    const fix = await cli(stack, 'apply', '--only', 'altmount');
    expect(fix.code, fix.out).toBe(0);
    expect(st.config.import.import_strategy).toBe('SYMLINK');
    expect(st.config.providers[0].max_connections).toBe(20);
    expect(st.config.providers[0].password).toBe(SECRETS.USENET_PASS);
    const clean = await cli(stack, 'plan', '--only', 'altmount');
    expect(clean.json.reports[0].changes).toEqual([]);
    // provider removed in the UI → created again through POST /api/providers (password is write-only)
    st.config.providers = [];
    const re = await cli(stack, 'apply', '--only', 'altmount');
    expect(re.code, re.out).toBe(0);
    expect(st.config.providers.map((p: any) => [p.host, p.password, p.max_connections])).toEqual([[SECRETS.USENET_HOST, SECRETS.USENET_PASS, 20]]);
    outputs.push(plan.out, fix.out, clean.out, re.out);
  }, 60_000);

  it('a provider changed on Settings > Setup: the new one is added, the replaced one (only that host) turned off', async () => {
    const st = stack.others.altmount.state;
    st.config.providers.push({ id: 99, host: 'backup.example', port: 563, username: 'b', password: 'b-pass', tls: true, max_connections: 5, enabled: true });
    const before = readFileSync(stack.envPath, 'utf8');
    writeFileSync(stack.envPath, `${before.replace(/^USENET_HOST=.*$/m, 'USENET_HOST=news.other.example')}\nUSENET_REPLACED_HOST=${SECRETS.USENET_HOST}\n`);
    try {
      const r = await cli(stack, 'apply', '--only', 'altmount');
      expect(r.code, r.out).toBe(0);
      const by = (h: string) => st.config.providers.find((p: any) => p.host === h);
      expect(by('news.other.example')).toMatchObject({ enabled: true, password: SECRETS.USENET_PASS });
      expect(by(SECRETS.USENET_HOST)).toMatchObject({ enabled: false, password: SECRETS.USENET_PASS });
      expect(by('backup.example')).toMatchObject({ enabled: true });
      outputs.push(r.out);
    } finally {
      writeFileSync(stack.envPath, before);
    }
  }, 60_000);

  it('never prints a secret', () => {
    const all = outputs.join('\n');
    for (const s of secrets(stack)) expect(all.includes(s), `secret leaked: ${s.slice(0, 3)}…`).toBe(false);
  });
});

describe('switching USENET_BACKEND from nzbdav to altmount', () => {
  it('seed re-points rclone, apply swaps the download clients everywhere, the next plan is clean', async () => {
    const stack = await startStack();
    try {
      expect((await cli(stack, 'apply')).code).toBe(0);
      expect(env(stack).get('USENET_DAV_URL')).toMatch(/^http:\/\/127\.0\.0\.1:3000\/$/);
      expect(env(stack).get('USENET_MOUNT')).toBe('/mnt/remote/nzbdav');
      // the profile check: altmount backend with the NzbDav profile still on is reported
      setEnvLine(stack.envPath, 'USENET_BACKEND', 'altmount');
      const warn = await cli(stack, 'seed');
      expect(warn.out).toContain('COMPOSE_PROFILES runs usenet-direct but USENET_BACKEND=altmount');
      setEnvLine(stack.envPath, 'COMPOSE_PROFILES', 'altmount,fast');
      const reseed = await cli(stack, 'seed');
      expect(reseed.code).toBe(0);
      expect(env(stack).get('USENET_MOUNT')).toBe('/mnt/remote/altmount');
      expect(existsSync(join(stack.appdata, 'altmount/config.yaml'))).toBe(true);
      const plan = await cli(stack, 'plan');
      const changed = Object.fromEntries(plan.json.reports.map((x: any) => [x.service, x.changes.map((c: any) => `${c.action} ${c.resource}`)]));
      for (const a of ['radarr', 'radarr-4k', 'sonarr', 'sonarr-4k']) expect(changed[a]).toEqual(expect.arrayContaining(['delete download client NzbDav', 'create download client AltMount']));
      expect(changed.sportarr).toEqual(expect.arrayContaining(['delete download client NzbDav', 'create download client AltMount']));
      const applied = await cli(stack, 'apply');
      expect(applied.code, applied.out).toBe(0);
      const again = await cli(stack, 'apply');
      expect(again.code, again.out).toBe(0);
      const clean = await cli(stack, 'plan');
      expect(clean.json.reports.filter((x: any) => x.changes.length)).toEqual([]);
      expect(stack.arr.radarr.state.downloadclients.map((d) => d.name)).toEqual(['qBittorrent (Mullvad)', 'AltMount']);
      expect(stack.others.sportarr.state.clients.map((c: any) => c.name).sort()).toEqual(['AltMount', 'qBittorrent (Mullvad)']);
      const bad = stack.calls().filter((c) => !c.operation || c.requestErrors.length || c.responseErrors.length);
      expect(bad.map((c) => `${c.service} ${c.method} ${c.path}: ${c.requestErrors.join('; ')} ${c.responseErrors.join('; ')}`).join('\n')).toBe('');
      expect(stack.calls().map((c) => `${c.service} ${c.operation}`)).toEqual(expect.arrayContaining(['radarr DELETE /api/v3/downloadclient/{id}', 'sportarr DELETE /api/downloadclient/{id}']));
    } finally {
      await stack.close();
    }
  }, 120_000);
});

describe('toYaml (AltMount config.yaml writer)', () => {
  it('round-trips through a YAML parser, including awkward strings', () => {
    const v = { a: 'x: y # not a comment', b: ['- dash', "quote ' \" \\ back"], c: { d: 1, e: true, f: [], g: {}, h: [{ i: 'j', k: [1, 2] }] }, n: null };
    expect(YAML.parse(toYaml(v))).toEqual(v);
  });
});
