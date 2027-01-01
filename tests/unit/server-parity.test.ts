// A friend's server (deploy/home) and Edison's must not drift apart: deploy/parity.json says what Edison's has and which differences are on
// purpose (deploy/PARITY.md). A failure here means a friend's value changed, or a new choice isn't on the list: give friends the same, or add
// the reason. What changes on Edison's server by hand is found by deploy/truenas/settings-dump.py --check, tested at the end.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../deploy/setup/src/desired';
import { HOME, homeDesired } from '../../deploy/setup/src/home';
import { loadConfig } from '../../server/src/config';
import { nntpConfigFromEnv } from '../../server/src/usenet/nntp';

const at = (p: string) => resolve(__dirname, '../..', p);
const read = (p: string) => readFileSync(at(p), 'utf8');
interface Entry { live?: string[][]; edison?: unknown; unset?: unknown; why?: string }
const parity = JSON.parse(read('deploy/parity.json')) as {
  settings: Record<string, Entry>;
  services: Record<string, { edison?: string; why?: string }>;
  profiles: { edison: Record<'radarr' | 'sonarr', string[]> };
  appEnv: Record<string, Entry>;
  appDefaults: Record<string, string>;
  onlyEdison: Record<string, string>;
};
const compose = read('deploy/home/compose.yml');
const service = (name: string) => new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\s*\\n)*)`, 'm').exec(compose)![1]!;
/** what compose gives the app with nothing in .env: ${X:-d} -> d */
const appEnv = Object.fromEntries([...service('app').matchAll(/^ {6}([A-Z][A-Z0-9_]+): (.*)$/gm)].map((m) => [m[1]!, m[2]!.replace(/^"(.*)"$/, '$1').replace(/\$\{[A-Z0-9_]+(?::[-?]([^}]*))?\}/g, '$1')]));

const friendServices = [.../^services:\n([\s\S]*?)^\S/m.exec(`${compose}\nend`)![1]!.matchAll(/^ {2}([a-z0-9-]+):$/gm)].map((m) => m[1]!);
const retired = read('deploy/home/retired.txt').split('\n').filter((l) => l && !l.startsWith('#'));

const leaves = (v: unknown, path = ''): string[] =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v).flatMap(([k, x]) => leaves(x, path ? `${path}.${k}` : k)) : [path];
const pick = (v: unknown, path: string) => path.split('.').reduce((o, k) => (o as Record<string, unknown>)[k], v);

describe("a friend's server has what Edison's has", () => {
  const friend = homeDesired(DEFAULTS);

  it('every choice made for friends is on the list', () => {
    const missing = leaves(HOME).filter((p) => !p.endsWith('.days') && !parity.settings[p]);
    expect(missing).toEqual([]);
  });

  it('each listed setting is the same, or the list says why not', () => {
    for (const [path, e] of Object.entries(parity.settings)) {
      if (path === 'bazarr.languages' || e.why) continue;
      expect(pick(friend, path), path).toEqual(e.edison);
    }
  });

  it("Bazarr looks for the same languages in the same free sources", () => {
    const theirs = read('deploy/truenas/bazarr-languages.py');
    const extra = /EXTRA_LANGS = "([^"]+)"/.exec(theirs)![1]!.split(' ');
    const free = [.../FREE_PROVIDERS = \(([^)]*)\)/.exec(theirs)![1]!.matchAll(/[a-z0-9]+/g)].map((m) => m[0]);
    expect(friend.bazarr.languages).toEqual(expect.arrayContaining(extra));
    expect(friend.bazarr.languages).toHaveLength(Number(/\((\d+) in all\)/.exec(theirs)![1]));
    expect(friend.bazarr.providers).toEqual(expect.arrayContaining(free));
  });

  it('films, shows and anime use the same quality profiles, and Recyclarr makes them', () => {
    const recyclarr = read('config/recyclarr.yml');
    const main = (kind: string) => friend.arr.find((a) => a.kind === kind && !a.is4k)!;
    expect([main('radarr').qualityProfile]).toEqual(parity.profiles.edison.radarr);
    expect([main('sonarr').qualityProfile, main('sonarr').animeQualityProfile]).toEqual(parity.profiles.edison.sonarr);
    for (const n of [...parity.profiles.edison.radarr, ...parity.profiles.edison.sonarr]) expect(recyclarr).toContain(n);
  });

  it("the app's own switches are the same, or the list says why not", () => {
    for (const [k, e] of Object.entries(parity.appEnv)) {
      expect(appEnv, `${k} is not passed to the app in deploy/home/compose.yml`).toHaveProperty(k);
      if (!e.why) expect(appEnv[k], k).toBe(e.edison);
    }
  });

  it('nothing is listed as Edison only while friends have it, and every such line has a reason', () => {
    for (const [k, why] of Object.entries(parity.onlyEdison)) {
      expect(appEnv, k).not.toHaveProperty(k);
      expect(why.length, k).toBeGreaterThan(10);
    }
  });

  it("what is listed as the app's own default is what the app does with nothing set", () => {
    const nntp = { NNTP_HOST: 'news.example' };
    expect({ ...loadConfig({ ...parity.appDefaults }) }).toEqual({ ...loadConfig({}) });
    expect(nntpConfigFromEnv({ ...nntp, ...parity.appDefaults })).toEqual(nntpConfigFromEnv(nntp));
    for (const [k, v] of Object.entries(parity.appDefaults)) {
      expect(appEnv, k).not.toHaveProperty(k);
      const other = { [k]: k === 'NNTP_TLS' ? 'off' : /^\d+$/.test(v) ? String(Number(v) + 1) : `${v}1` };
      const moved = JSON.stringify([loadConfig(other), nntpConfigFromEnv({ ...nntp, ...other })]) !== JSON.stringify([loadConfig({}), nntpConfigFromEnv(nntp)]);
      expect(moved, `${k} is not read by the app`).toBe(true);
    }
  });

  it("the app reaches what those switches read: AltMount's NZBs, the cache notes, and itself by name", () => {
    const app = service('app');
    const targets = [...app.matchAll(/^ {6}- \$\{EVSIU_DATA\}\S*:(\/[\w/-]+)(?::ro)?$/gm)].map((m) => m[1]!);
    for (const k of ['INTEGRITY_NZB_DIR', 'RCLONE_VFS_META_DIR']) expect(targets.some((t) => appEnv[k]!.startsWith(`${t}/`)), k).toBe(true);
    expect(app).toMatch(/config\/altmount:\/altmount:ro/);
    expect(app).toMatch(/cache\/rclone:\/rclone-cache:ro/);
    expect(new URL(appEnv.LOCAL_NZB_URL!).hostname).toBe(/container_name: (\S+)/.exec(app)![1]);
    expect(service('rclone')).toContain('chmod -R a+rX /cache/vfsMeta');
  });

  it("setup knows it is a friend's server, on the install's first run and on every update", () => {
    expect(service('setup')).toMatch(/^ {6}EVSIU_STACK: home$/m);
    expect(read('deploy/home/install.sh')).toContain('-e EVSIU_STACK=home');
  });

  it('every program friends get is on the list, and every program on the list is one friends get', () => {
    // fails when one is taken out of deploy/home/compose.yml: follow "Taking something away" in deploy/PARITY.md
    expect(friendServices.sort()).toEqual(Object.keys(parity.services).sort());
    for (const [name, e] of Object.entries(parity.services)) expect(e.edison ?? e.why ?? '', name).not.toBe('');
  });

  it('what was taken away is gone everywhere: the stack, the settings of the other programs, and the installer', () => {
    expect(retired.length).toBeGreaterThan(0);
    const home = [compose, read('deploy/home/install.sh'), read('deploy/home/install.ps1')].join('\n');
    for (const line of retired) {
      const [name, image, ...why] = line.split(' ');
      expect(friendServices, name).not.toContain(name);
      expect(image, name).toMatch(/^[a-z0-9./_-]+$/); // no tag: every version of it goes
      expect(why.length, `${name}: say why it went`).toBeGreaterThan(2);
      expect(home, name).not.toContain(image);
      // a setting that sends another program to it would fail from the update on
      expect(JSON.stringify(friend), name).not.toMatch(new RegExp(`//${name}[:/"]`));
    }
  });

  it('no address, key or mail in the public list', () => {
    expect(read('deploy/parity.json')).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|@|[0-9a-f]{20,}/);
  });
});

describe("settings-dump.py --check on Edison's server", () => {
  const run = (change: (o: any) => void): string[] => {
    const set = (o: any, path: string[], v: unknown) => path.reduce((x, k, i) => (x[k] = i === path.length - 1 ? v : x[k] ?? {}), o);
    const o: any = { containers: { 'evsiu-cinema': { env: { PATH: '/bin', ...appEnv, ...Object.fromEntries(Object.entries(parity.appEnv).flatMap(([k, e]) => (e.edison === undefined ? [] : [[k, e.edison]]))), EGRESS_PROXY: '***' } } } };
    for (const e of Object.values(parity.services)) if (e.edison) o.containers[e.edison === 'jellyfin' ? 'ix-jellyfin-jellyfin-1' : e.edison] ??= {};
    for (const e of Object.values(parity.settings)) for (const p of e.live ?? []) set(o, p, e.edison);
    for (const [app, names] of Object.entries(parity.profiles.edison)) (o[app] ??= {}).qualityprofile = names.map((name) => ({ name }));
    change(o);
    const f = join(mkdtempSync(join(tmpdir(), 'parity-')), 'dump.json');
    writeFileSync(f, JSON.stringify(o));
    const py = `import importlib.util, json, sys
s = importlib.util.spec_from_file_location("d", sys.argv[1]); d = importlib.util.module_from_spec(s); s.loader.exec_module(d)
print(json.dumps(d.check(json.load(open(sys.argv[2])), json.load(open(sys.argv[3])), open(sys.argv[4]).read())))`;
    return JSON.parse(execFileSync('python3', ['-c', py, at('deploy/truenas/settings-dump.py'), f, at('deploy/parity.json'), at('deploy/home/compose.yml')], { encoding: 'utf8' }));
  };
  it('is quiet when nothing changed', () => expect(run(() => {})).toEqual([]));
  it("takes a setting Jellyfin or Seerr leaves out as their default, never a service that did not answer", () => {
    const left = Object.entries(parity.settings).filter(([, e]) => 'unset' in e);
    expect(left).toHaveLength(3);
    for (const [name, e] of left) expect(e.unset, name).toEqual(e.edison);
    const gone = (o: any) => { delete o.jellyfin.encoding.TranscodingTempPath; o.jellyfin.encoding.EnableThrottling = true; o.seerr.main.defaultQuotas = { movie: {}, tv: {} }; };
    expect(run(gone)).toEqual([]);
    expect(run((o) => { o.jellyfin.encoding = null; delete o.seerr; }).filter((x) => x.includes('was not read')).length).toBeGreaterThanOrEqual(3);
  });
  it("is quiet about the app's own default, and names it once it is changed", () => {
    const env = (o: any) => o.containers['evsiu-cinema'].env;
    expect(run((o) => Object.assign(env(o), parity.appDefaults))).toEqual([]);
    expect(run((o) => { env(o).DEFAULT_REMOTE_MBPS = '20'; })).toEqual([expect.stringMatching(/^DEFAULT_REMOTE_MBPS: no longer the app's default/)]);
  });
  it('names a program and a switch that were taken off his server while friends still have them', () => {
    const found = run((o) => {
      delete o.containers.bazarr;
      delete o.containers['ix-jellyfin-jellyfin-1'];
      o.containers['ix-jellystat-jellystat-1'] = {};
      delete o.containers['evsiu-cinema'].env.IPTV_ORG;
    });
    expect(found).toEqual([expect.stringMatching(/^IPTV_ORG: no longer set here/), expect.stringMatching(/^jellyfin: not running here/), expect.stringMatching(/^bazarr: not running here/)]);
  });
  it('names a switch friends lack, a changed value and a missing profile, and shows no value', () => {
    const found = run((o) => {
      o.containers['evsiu-cinema'].env.NEW_SWITCH = 'private-value';
      o.radarr['config/indexer'].rssSyncInterval = 15;
      o.sonarr.qualityprofile = [];
    });
    expect(found).toHaveLength(4);
    expect(found.join('\n')).toMatch(/NEW_SWITCH[\s\S]*rssSyncMinutes[\s\S]*Best available \(anime\)/);
    expect(found.join('\n')).not.toContain('private-value');
  });
});
