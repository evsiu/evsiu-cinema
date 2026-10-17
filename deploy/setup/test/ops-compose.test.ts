// Round 8 (ops): `docker compose config` with a FILLED .env (the .env.example a person fills in, then `seed`) for both
// Usenet backends: the rclone remote, the app's APK folder + GHCR image, and the ops services resolve as documented.
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';
import { setSink } from '../src/log.js';
import { parseEnv } from '../src/env.js';
import { rcloneReveal } from '../src/seed.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEPLOY = resolve(HERE, '../..');
const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0;

async function filledEnv(backend: 'nzbdav' | 'altmount'): Promise<{ envPath: string; appdata: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-compose-'));
  const appdata = join(dir, 'appdata');
  mkdirSync(appdata);
  const fill: Record<string, string> = {
    USENET_HOST: 'news.example.com', USENET_USER: 'u', USENET_PASS: 'usenet-pass-xyz', MULLVAD_WG_PRIVATE_KEY: 'wg-private-key-abc=', MULLVAD_WG_ADDRESSES: '10.64.0.2/32',
    GITHUB_RELEASE_TOKEN: 'github_pat_test', NTFY_TOPIC: 'evsiu-topic-test', USENET_BACKEND: backend, COMPOSE_PROFILES: backend === 'altmount' ? 'altmount,fast' : 'usenet-direct,fast',
  };
  const text = readFileSync(join(DEPLOY, '.env.example'), 'utf8').split('\n').map((l) => {
    const m = /^([A-Z0-9_]+)=/.exec(l);
    return m && fill[m[1]!] !== undefined ? `${m[1]}=${fill[m[1]!]}` : l;
  }).join('\n');
  const envPath = join(dir, '.env');
  writeFileSync(envPath, text, { mode: 0o600 });
  setSink({ write: () => undefined });
  try {
    expect(await main(['seed', '--env', envPath, '--appdata', appdata])).toBe(0);
  } finally {
    setSink({ write: (l) => process.stdout.write(l + '\n') });
  }
  return { envPath, appdata };
}

function config(envPath: string, profiles: string[] = []): any {
  const args = ['compose', '--project-directory', DEPLOY, '-f', join(DEPLOY, 'compose.yml'), '--env-file', envPath];
  for (const p of profiles) args.push('--profile', p); // --profile replaces COMPOSE_PROFILES from the env file
  return JSON.parse(execFileSync('docker', [...args, 'config', '--format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
}

describe.runIf(hasCompose)('compose.yml with a filled + seeded .env', () => {
  it('NzbDav backend: rclone mounts usenet: from NzbDav at /mnt/remote/nzbdav; the app gets /apk and the GHCR image', async () => {
    const { envPath } = await filledEnv('nzbdav');
    const env = parseEnv(readFileSync(envPath, 'utf8'));
    const m = config(envPath);
    expect(Object.keys(m.services).sort()).toEqual(['apk-fetch', 'bazarr', 'cleanuparr', 'diun', 'evsiu-cinema', 'fastchannels', 'flaresolverr', 'gluetun', 'jellyfin', 'maintainerr', 'nzbdav', 'prowlarr', 'qbittorrent', 'radarr', 'radarr-4k', 'rclone', 'recyclarr', 'seerr', 'sonarr', 'sonarr-4k', 'sportarr', 'watchdog']);
    const rc = m.services.rclone;
    expect(rc.environment).toMatchObject({ RCLONE_CONFIG_USENET_TYPE: 'webdav', RCLONE_CONFIG_USENET_URL: 'http://nzbdav:3000/', RCLONE_CONFIG_USENET_USER: 'rclone' });
    expect(rcloneReveal(rc.environment.RCLONE_CONFIG_USENET_PASS)).toBe(env.get('NZBDAV_WEBDAV_PASSWORD'));
    expect(rc.command.join(' ')).toContain('exec rclone mount usenet: /mnt/remote/nzbdav');
    expect(rc.healthcheck.test.join(' ')).toContain("' /mnt/remote/nzbdav fuse.rclone '");
    const app = m.services['evsiu-cinema'];
    expect(app.image).toBe('ghcr.io/evsiu/evsiu-cinema:main');
    expect(app.environment).toMatchObject({ ANDROID_APK_DIR: '/apk', ANDROID_APK_PATH: '', ANDROID_APK_URL: '', RCLONE_MOUNT_ROOT: '/mnt/remote/nzbdav', STATE_BACKUP_KEEP: '30', STATE_BACKUP_DIR: '/backups' });
    expect(app.volumes.find((v: any) => v.target === '/apk')).toMatchObject({ source: '/srv/appdata/evsiu-cinema/apk', read_only: true });
    expect(app.volumes.find((v: any) => v.target === '/rclone-meta').source).toBe('/srv/cache/rclone/vfsMeta/usenet');
    const af = m.services['apk-fetch'];
    expect(af.environment).toMatchObject({ GITHUB_RELEASE_TOKEN: 'github_pat_test', APK_RELEASE_TAGS: 'android-latest,tv-latest', APK_DIR: '/apk' });
    expect(af.volumes.find((v: any) => v.target === '/apk').source).toBe('/srv/appdata/evsiu-cinema/apk');
    expect(af.user).toBe('568:568');
    const wd = m.services.watchdog;
    expect(wd.image).toBe('docker:29.9.1-cli');
    expect(wd.volumes.find((v: any) => v.target === '/var/run/docker.sock').read_only).toBe(true);
    expect(wd.environment).toMatchObject({ NTFY_TOPIC: 'evsiu-topic-test', DISK_ALERT_PCT: '90', BACKUP_DIR: '/watch/backups/evsiu-cinema' });
    expect(m.services.diun.environment).toMatchObject({ DIUN_NOTIF_NTFY_TOPIC: 'evsiu-topic-test', DIUN_PROVIDERS_DOCKER: 'true', DIUN_DEFAULTS_EXCLUDETAGS: '^(latest|dev|develop|nightly|edge|alpha|beta|main)$$' }); // `config` re-escapes $; the container sees one $
    expect(m.services.nzbdav.image).toBe('nzbdav/nzbdav:0.6.4');
    expect(JSON.stringify(m)).not.toMatch(/\$\{/);
  });

  it('AltMount backend: the altmount service replaces nzbdav; rclone mounts its /webdav/ at /mnt/remote/altmount', async () => {
    const { envPath, appdata } = await filledEnv('altmount');
    const env = parseEnv(readFileSync(envPath, 'utf8'));
    const m = config(envPath, ['altmount', 'fast', 'setup']);
    expect(m.services.nzbdav).toBeUndefined();
    const am = m.services.altmount;
    expect(am.image).toBe('ghcr.io/javi11/altmount:v0.3.2');
    expect(am.environment).toMatchObject({ PORT: '8080', PUID: '568', JWT_SECRET: env.get('ALTMOUNT_JWT_SECRET') });
    expect(am.ports[0]).toMatchObject({ published: '3000', target: 8080 });
    expect(am.healthcheck.test.join(' ')).toContain('http://127.0.0.1:8080/live');
    expect(m.services.rclone.environment.RCLONE_CONFIG_USENET_URL).toBe('http://altmount:8080/webdav/');
    expect(rcloneReveal(m.services.rclone.environment.RCLONE_CONFIG_USENET_PASS)).toBe(env.get('ALTMOUNT_WEBDAV_PASSWORD'));
    expect(m.services.rclone.command.join(' ')).toContain('exec rclone mount usenet: /mnt/remote/altmount');
    expect(m.services.rclone.depends_on.altmount).toMatchObject({ condition: 'service_healthy', required: false });
    expect(m.services['evsiu-cinema'].environment.RCLONE_MOUNT_ROOT).toBe('/mnt/remote/altmount');
    expect(m.services.setup.volumes.find((v: any) => v.target === '/backups')).toMatchObject({ source: '/mnt/backups/evsiu-cinema', read_only: true });
    expect(readFileSync(join(appdata, 'altmount/config.yaml'), 'utf8')).toContain('key_override: "' + env.get('ALTMOUNT_API_KEY') + '"');
  });
});
