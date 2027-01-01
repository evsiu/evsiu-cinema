// The one list of service versions (deploy/.env.example *_TAG): every tag line is either tracked by Renovate or says
// why it is held; the NAS follower (deploy/truenas/svc-update.py) plans the right changes; the friends' updater
// (deploy/home/updater.sh) moves service versions with a release and puts them back on rollback.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEPLOY = resolve(HERE, '../..');
const REPO = resolve(DEPLOY, '..');
const example = readFileSync(join(DEPLOY, '.env.example'), 'utf8');

describe('deploy/.env.example: the version list', () => {
  const lines = example.split('\n');
  const tagLines = lines.map((l, i) => [l, i] as const).filter(([l]) => /^[A-Z0-9_]+_TAG=/.test(l));

  it('every *_TAG line has a "# renovate:" line right above it, or a "held" reason', () => {
    expect(tagLines.length).toBeGreaterThan(15);
    for (const [l, i] of tagLines) {
      const above = lines.slice(Math.max(0, i - 4), i).join('\n');
      const tracked = /^# renovate: datasource=docker depName=\S+( versioning=\S+)?$/.test(lines[i - 1] ?? '');
      expect(tracked || /held/.test(above), `${l.split('=')[0]} is neither tracked nor held`).toBe(true);
    }
  });

  it('no version numbers in trailing comments (they went stale before)', () => {
    for (const [l] of tagLines) expect(l, l).toMatch(/^[A-Z0-9_]+_TAG=[^\s#]+$/);
  });

  it("renovate.json's regex matches every tracked line", () => {
    const cfg = JSON.parse(readFileSync(join(REPO, 'renovate.json'), 'utf8'));
    const re = new RegExp(cfg.customManagers[0].matchStrings[0], 'g');
    const found = [...example.matchAll(re)].map((m) => m.groups!.depName);
    const tracked = lines.filter((l) => l.startsWith('# renovate:')).length;
    expect(found.length).toBe(tracked);
    expect(found).toContain('jellyfin/jellyfin');
    // every linuxserver regex versioning compiles and matches its current tag
    for (const m of example.matchAll(re)) {
      if (!m.groups!.versioning?.startsWith('regex:')) continue;
      expect(new RegExp(m.groups!.versioning.slice(6)).test(m.groups!.currentValue ?? ''), m.groups!.depName).toBe(true);
    }
  });
});

const py = (code: string) => spawnSync('python3', ['-I', '-c', code], { encoding: 'utf8', cwd: join(DEPLOY, 'truenas') });
describe.runIf(spawnSync('python3', ['--version']).status === 0)('deploy/truenas/svc-update.py: the NAS follows the list', () => {
  it('plans tag changes for listed services only, skips evsiu builds, held keys and the app', () => {
    const r = py(`
import importlib.util, json
spec = importlib.util.spec_from_file_location('s', 'svc-update.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
t = m.parse_list(open('../.env.example').read())
cfg = {'arr': {'services': {'radarr': {'image': 'lscr.io/linuxserver/radarr:latest'}, 'gluetun': {'image': 'qmcgaw/gluetun:latest'},
                            'sonarr': {'image': 'lscr.io/linuxserver/sonarr:' + t['SONARR_TAG']}}},
       'evsiu-ondemand': {'services': {'altmount': {'image': 'evsiu/altmount:v0.4.0-evsiu.10'}, 'rclone': {'image': 'rclone/rclone:1.0.0'},
                                       'cleanuparr': {'image': 'ghcr.io/cleanuparr/cleanuparr:2.0.0'}}},
       'evsiu-cinema': {'services': {'app': {'image': 'evsiu-cinema:local'}}}}
print(json.dumps([list(c) + [t[c[4]]] for c in m.plan_custom(cfg, t, {'GLUETUN_TAG'})]))
`);
    expect(r.stderr).toBe('');
    const plan = JSON.parse(r.stdout) as string[][];
    expect(plan.map((c) => `${c[0]}/${c[1]}`)).toEqual(['arr/radarr', 'evsiu-ondemand/cleanuparr', 'evsiu-ondemand/rclone']); // rclone last
    for (const c of plan) expect(c[3]!.endsWith(':' + c[5])).toBe(true);
    expect(plan[0]![3]).toMatch(/^lscr\.io\/linuxserver\/radarr:/);
  });

  it('reads image names the way Docker writes them', () => {
    const r = py(`
import importlib.util
spec = importlib.util.spec_from_file_location('s', 'svc-update.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
for i in ['ghcr.io/jellyfin/jellyfin:12.4@sha256:ab', 'docker.io/library/node:22', 'rclone/rclone', 'localhost:5000/a/b:1']: print(m.split_image(i), m.with_tag(i, 'X'))
`);
    expect(r.stdout.trim().split('\n')).toEqual([
      "('jellyfin/jellyfin', '12.4') ghcr.io/jellyfin/jellyfin:X",
      "('node', '22') docker.io/library/node:X",
      "('rclone/rclone', 'latest') rclone/rclone:X",
      "('a/b', '1') localhost:5000/a/b:X",
    ]);
  });
});

describe.runIf(spawnSync('python3', ['--version']).status === 0)("svc-update.py and evsiu's own rclone", () => {
  it('leaves its version alone and still knows it as the one that holds the mount', () => {
    const r = py(`
import importlib.util, json
spec = importlib.util.spec_from_file_location('s', 'svc-update.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
img = 'ghcr.io/evsiu/evsiu-cinema-rclone:1.76.1-evsiu.1'
print(m.plan_custom({'evsiu-ondemand': {'services': {'rclone': {'image': img}}}}, {'RCLONE_TAG': '9.9.9', 'EVSIU_RCLONE_TAG': '9.9.9-evsiu.1'}, set()))
c = {'mnt': {'Config': {'Image': img}, 'Mounts': [{'Source': '/r', 'Destination': '/r', 'Propagation': 'rshared'}]},
     'sonarr': {'Config': {'Image': 'x/sonarr:1'}, 'Mounts': [{'Source': '/r/tv', 'Destination': '/tv'}]}}
m.sh = lambda *a, **k: (0, ' '.join(c)) if a[1] == 'ps' else (0, json.dumps([c[a[2]]]))
print(m.mount_dependents())
`);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim().split('\n')).toEqual(['[]', "[('sonarr', '/tv')]"]);
  });
});

describe('deploy/home/updater.sh: service versions move with a release', () => {
  it('sync_tags writes the release list into .env, keeps KEEP_TAGS, and the saved list puts it back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-upd-'));
    mkdirSync(join(dir, 'status'));
    writeFileSync(join(dir, '.env'), 'EVSIU_IMAGE=ghcr.io/x@sha256:1\nRADARR_TAG=1.0.0-ls1\nRCLONE_TAG=1.0.0\nSEERR_TAG=v1\nOTHER=keep\n');
    writeFileSync(join(dir, 'release.env'), 'EVSIU_IMAGE=never\nRADARR_TAG=2.0.0-ls9   # comment\nRCLONE_TAG=2.0.0\nSEERR_TAG=v2\nJELLYFIN_TAG=12.9\n');
    // load updater.sh's functions without running its loop
    const lib = join(dir, 'lib.sh');
    writeFileSync(lib, readFileSync(join(DEPLOY, 'home/updater.sh'), 'utf8').replace(/\ncase \$\{1:-loop\} in[\s\S]*$/, '\n'));
    chmodSync(lib, 0o755);
    const run = (body: string, env: Record<string, string> = {}) =>
      spawnSync('sh', ['-c', `. ${lib}; ${body}`], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH!, STATUS_DIR: join(dir, 'status'), ...env } });
    let r = run(`tag_lines .env > status/previous-tags; sync_tags release.env`, { KEEP_TAGS: 'SEERR_TAG' });
    expect(r.status, r.stderr).toBe(0);
    let env = readFileSync(join(dir, '.env'), 'utf8');
    expect(env).toContain('RADARR_TAG=2.0.0-ls9\n');
    expect(env).toContain('RCLONE_TAG=2.0.0\n');
    expect(env).toContain('JELLYFIN_TAG=12.9\n');
    expect(env).toContain('SEERR_TAG=v1\n'); // the owner's own value
    expect(env).toContain('EVSIU_IMAGE=ghcr.io/x@sha256:1\n'); // the app image is the updater's own business
    expect(env).toContain('OTHER=keep\n');
    r = run(`sync_tags status/previous-tags`);
    expect(r.status, r.stderr).toBe(0);
    env = readFileSync(join(dir, '.env'), 'utf8');
    expect(env).toContain('RADARR_TAG=1.0.0-ls1\n');
    expect(env).toContain('RCLONE_TAG=1.0.0\n');
  });
});
