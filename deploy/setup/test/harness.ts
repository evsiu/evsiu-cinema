// Boots every fake on 127.0.0.1, writes a throw-away .env + desired.json + appdata, and collects the call records.
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpecValidator } from './contract/validator.js';
import { servarrFake } from './fakes/servarr.js';
import { jellyfinFake } from './fakes/jellyfin.js';
import { seerrFake } from './fakes/seerr.js';
import { sportarrFake, qbitFake, nzbdavFake, maintainerrFake, bazarrFake, cleanuparrFake, evsiuFake, altmountFake } from './fakes/others.js';
import type { FakeServer, CallRecord } from './fakes/server.js';
import { main } from '../src/cli.js';
import { OLD_PROFILES } from '../src/desired.js';
import { setSink } from '../src/log.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SPECS = resolve(HERE, '../specs');

export function loadSpecs() {
  const p = (n: string) => join(SPECS, 'published', n);
  const d = (n: string) => join(SPECS, 'derived', n);
  return {
    radarr: SpecValidator.load('radarr', p('radarr-openapi.json'), 'published'),
    sonarr: SpecValidator.load('sonarr', p('sonarr-openapi.json'), 'published'),
    prowlarr: SpecValidator.load('prowlarr', p('prowlarr-openapi.json'), 'published'),
    jellyfin: SpecValidator.load('jellyfin', p('jellyfin-openapi.json'), 'published'),
    seerr: SpecValidator.load('seerr', p('seerr-api.yml'), 'published'),
    sportarr: SpecValidator.load('sportarr', d('sportarr.json'), 'derived'),
    qbittorrent: SpecValidator.load('qbittorrent', d('qbittorrent.json'), 'derived'),
    nzbdav: SpecValidator.load('nzbdav', d('nzbdav.json'), 'derived'),
    altmount: SpecValidator.load('altmount', p('altmount-openapi.yaml'), 'published'),
    altmountCompat: SpecValidator.load('altmount-compat', d('altmount-compat.json'), 'derived'),
    maintainerr: SpecValidator.load('maintainerr', d('maintainerr.json'), 'derived'),
    bazarr: SpecValidator.load('bazarr', d('bazarr.json'), 'derived'),
    cleanuparr: SpecValidator.load('cleanuparr', d('cleanuparr.json'), 'derived'),
    evsiu: SpecValidator.load('evsiu', d('evsiu.json'), 'derived'),
  };
}

export const SECRETS = {
  JELLYFIN_ADMIN_USER: 'edison',
  JELLYFIN_ADMIN_PASSWORD: 'jf-admin-pw-3c1f9a',
  USENET_HOST: 'news.example-provider.com',
  USENET_USER: 'usenet-user-77',
  USENET_PASS: 'usenet-pass-8d0e1b77',
  NZBDAV_ADMIN_USER: 'edison',
  CLEANUPARR_USER: 'edison',
  SPORTARR_KEY_IN_CONFIG: 'sportarr0000key0000aaaa1111bbbb',
  BAZARR_KEY_IN_CONFIG: 'bazarr0000key0000cccc2222dddd33',
};

export const RECYCLARR_PROFILES = ['Play now (WEB 2160p)', 'Best available (4K first)', 'Best available (anime)', 'Best quality (Remux 2160p)', '8K (optional)'];

export interface Stack {
  seedOutput: string[];
  dir: string;
  envPath: string;
  desiredPath: string;
  appdata: string;
  fakes: Record<string, FakeServer>;
  jellyfin: ReturnType<typeof jellyfinFake>;
  arr: Record<'radarr' | 'radarr-4k' | 'sonarr' | 'sonarr-4k', ReturnType<typeof servarrFake>>;
  seerr: ReturnType<typeof seerrFake>;
  others: {
    prowlarr: ReturnType<typeof servarrFake>;
    sportarr: ReturnType<typeof sportarrFake>;
    qbittorrent: ReturnType<typeof qbitFake>;
    nzbdav: ReturnType<typeof nzbdavFake>;
    altmount: ReturnType<typeof altmountFake>;
    maintainerr: ReturnType<typeof maintainerrFake>;
    bazarr: ReturnType<typeof bazarrFake>;
    cleanuparr: ReturnType<typeof cleanuparrFake>;
  };
  app: ReturnType<typeof evsiuFake>;
  calls(): CallRecord[];
  close(): Promise<void>;
  env(): string;
}

/** start fakes; seeded .env (generated secrets) must already be written by `seed`, so arr fakes read keys lazily */
export async function startStack(opts: { recyclarrRan?: boolean; backend?: 'nzbdav' | 'altmount' } = {}): Promise<Stack> {
  const specs = loadSpecs();
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-setup-'));
  const appdata = join(dir, 'appdata');
  mkdirSync(join(appdata, 'sportarr'), { recursive: true });
  mkdirSync(join(appdata, 'bazarr/config'), { recursive: true });
  writeFileSync(join(appdata, 'sportarr/config.xml'), `<Config>\n  <Port>1867</Port>\n  <ApiKey>${SECRETS.SPORTARR_KEY_IN_CONFIG}</ApiKey>\n</Config>\n`);
  writeFileSync(join(appdata, 'bazarr/config/config.yaml'), `analytics:\n  enabled: false\nauth:\n  apikey: ${SECRETS.BAZARR_KEY_IN_CONFIG}\n  type: null\ngeneral:\n  port: 6767\n`);

  // .env from .env.example with the human-supplied secrets filled in; generated ones are left empty for `seed`
  const example = readFileSync(resolve(HERE, '../../.env.example'), 'utf8');
  const fill: Record<string, string> = { ...SECRETS };
  const envText = example
    .split('\n')
    .map((l) => {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(l);
      if (m && fill[m[1]!] !== undefined) return `${m[1]}=${fill[m[1]!]}`;
      return l;
    })
    .join('\n');
  const envPath = join(dir, '.env');
  let text = setLine(setLine(envText, 'NZBDAV_HOST', '127.0.0.1'), 'JELLYFIN_GUEST_PASSWORD', 'guest-pw-5521');
  if (opts.backend === 'altmount') text = setLine(setLine(text, 'USENET_BACKEND', 'altmount'), 'COMPOSE_PROFILES', 'altmount,fast');
  writeFileSync(envPath, text, { mode: 0o600 });
  // `seed` first, exactly as on the NAS: generated keys, rclone obscured password, qBittorrent.conf
  const lines: string[] = [];
  setSink({ write: (l) => lines.push(l) });
  const seedCode = await main(['seed', '--env', envPath, '--appdata', appdata]);
  setSink({ write: (l) => process.stdout.write(l + '\n') });
  if (seedCode !== 0) throw new Error(`seed failed: ${lines.join('\n')}`);
  return {
    seedOutput: lines,
    dir,
    envPath,
    desiredPath: join(dir, 'desired.json'),
    appdata,
    env: () => readFileSync(envPath, 'utf8'),
    ...(await bootFakes(specs, envPath, appdata, dir, opts)),
  };
}

function setLine(text: string, key: string, value: string): string {
  const re = new RegExp(`^${key}=.*$`, 'm');
  return re.test(text) ? text.replace(re, `${key}=${value}`) : `${text}\n${key}=${value}\n`;
}

function envValue(envPath: string, key: string): string {
  const m = new RegExp(`^${key}=(.*)$`, 'm').exec(readFileSync(envPath, 'utf8'));
  return m ? m[1]!.replace(/^"|"$/g, '') : '';
}

export function setEnvLine(envPath: string, key: string, value: string): void {
  writeFileSync(envPath, setLine(readFileSync(envPath, 'utf8'), key, value), { mode: 0o600 });
}

async function bootFakes(specs: ReturnType<typeof loadSpecs>, envPath: string, appdata: string, dir: string, opts: { recyclarrRan?: boolean }) {
  // the arr fakes need the API keys `seed` generates: read them from the .env at boot time (seed runs first)
  const key = (k: string) => envValue(envPath, k);
  const profiles = opts.recyclarrRan === false ? [] : RECYCLARR_PROFILES;
  const jellyfin = jellyfinFake(specs.jellyfin, { user: SECRETS.JELLYFIN_ADMIN_USER, password: SECRETS.JELLYFIN_ADMIN_PASSWORD });
  const arr = {
    radarr: servarrFake('radarr', 'radarr', specs.radarr, key('RADARR_API_KEY'), { qualityProfiles: profiles }),
    'radarr-4k': servarrFake('radarr', 'radarr-4k', specs.radarr, key('RADARR_4K_API_KEY'), { qualityProfiles: profiles }),
    sonarr: servarrFake('sonarr', 'sonarr', specs.sonarr, key('SONARR_API_KEY'), { qualityProfiles: profiles }),
    'sonarr-4k': servarrFake('sonarr', 'sonarr-4k', specs.sonarr, key('SONARR_4K_API_KEY'), { qualityProfiles: profiles }),
  };
  const prowlarr = servarrFake('prowlarr', 'prowlarr', specs.prowlarr, key('PROWLARR_API_KEY'));
  const seerr = seerrFake(specs.seerr, { user: SECRETS.JELLYFIN_ADMIN_USER, password: SECRETS.JELLYFIN_ADMIN_PASSWORD }, {
    libraries: () => jellyfin.state.folders.map((f) => ({ id: f.ItemId, name: f.Name })),
    users: () => jellyfin.state.users.map((u) => ({ id: u.Id, name: u.Name })),
  });
  const others = {
    prowlarr,
    sportarr: sportarrFake(specs.sportarr, SECRETS.SPORTARR_KEY_IN_CONFIG),
    qbittorrent: qbitFake(specs.qbittorrent, join(appdata, 'qbittorrent/qBittorrent/qBittorrent.conf')),
    nzbdav: nzbdavFake(specs.nzbdav, key('NZBDAV_BACKEND_API_KEY')),
    altmount: altmountFake(specs.altmount, specs.altmountCompat, join(appdata, 'altmount/config.yaml')),
    maintainerr: maintainerrFake(specs.maintainerr),
    bazarr: bazarrFake(specs.bazarr, SECRETS.BAZARR_KEY_IN_CONFIG),
    cleanuparr: cleanuparrFake(specs.cleanuparr),
  };
  const app = evsiuFake(specs.evsiu);
  const fakes: Record<string, FakeServer> = {
    jellyfin: jellyfin.server,
    ...Object.fromEntries(Object.entries(arr).map(([k, v]) => [k, v.server])),
    seerr: seerr.server,
    ...Object.fromEntries(Object.entries(others).map(([k, v]) => [k, v.server])),
    evsiu: app.server,
  };
  const urls: Record<string, string> = {};
  for (const [k, f] of Object.entries(fakes)) urls[k] = await f.listen();
  const port = (u: string) => Number(new URL(u).port);
  const desired = {
    jellyfin: { url: urls.jellyfin, users: [{ name: 'Guest', passwordEnv: 'JELLYFIN_GUEST_PASSWORD', remoteMbps: 8 }] },
    arr: [
      { key: 'radarr', kind: 'radarr', url: urls.radarr, apiKeyEnv: 'RADARR_API_KEY', rootFolder: '/mnt/media/movies', qualityProfile: 'Best available (4K first)', replaceProfiles: OLD_PROFILES, category: 'movies', is4k: false },
      { key: 'radarr-4k', kind: 'radarr', url: urls['radarr-4k'], apiKeyEnv: 'RADARR_4K_API_KEY', rootFolder: '/mnt/media/movies-4k', qualityProfile: 'Best quality (Remux 2160p)', category: 'movies-4k', is4k: true },
      { key: 'sonarr', kind: 'sonarr', url: urls.sonarr, apiKeyEnv: 'SONARR_API_KEY', rootFolder: '/mnt/media/tv', qualityProfile: 'Best available (4K first)', animeQualityProfile: 'Best available (anime)', replaceProfiles: OLD_PROFILES, category: 'tv', is4k: false },
      { key: 'sonarr-4k', kind: 'sonarr', url: urls['sonarr-4k'], apiKeyEnv: 'SONARR_4K_API_KEY', rootFolder: '/mnt/media/tv-4k', qualityProfile: 'Best quality (Remux 2160p)', category: 'tv-4k', is4k: true },
    ],
    sportarr: { url: urls.sportarr },
    prowlarr: { url: urls.prowlarr },
    nzbdav: { port: port(urls.nzbdav!) },
    altmount: { url: urls.altmount },
    qbittorrent: { url: urls.qbittorrent },
    seerr: { url: urls.seerr, roles: { Guest: 'guest' } },
    maintainerr: { url: urls.maintainerr },
    bazarr: { url: urls.bazarr },
    cleanuparr: { url: urls.cleanuparr },
    evsiu: { url: urls.evsiu },
  };
  writeFileSync(join(dir, 'desired.json'), JSON.stringify(desired, null, 2));
  return {
    fakes,
    jellyfin,
    arr,
    seerr,
    others,
    app,
    calls: () => Object.values(fakes).flatMap((f) => f.calls),
    close: async () => {
      for (const f of Object.values(fakes)) await f.close();
    },
  };
}

/** per-service summary of the recorded calls (test-results/contract-report*.json → CONTRACTS.md) */
export function summarise(calls: CallRecord[]) {
  const byService: Record<string, { spec: string; requests: number; operations: string[]; invalid: number; undocumented: string[] }> = {};
  for (const c of calls) {
    const s = (byService[c.service] ??= { spec: c.spec, requests: 0, operations: [], invalid: 0, undocumented: [] });
    s.requests++;
    if (c.operation && !s.operations.includes(c.operation)) s.operations.push(c.operation);
    if (c.requestErrors.length) s.invalid++;
    for (const u of c.undocumented) {
      const tag = `${c.operation}: ${u}`;
      if (!s.undocumented.includes(tag)) s.undocumented.push(tag);
    }
  }
  for (const s of Object.values(byService)) s.operations.sort();
  return { generatedAt: new Date().toISOString(), totals: { requests: calls.length, operations: Object.values(byService).reduce((n, s) => n + s.operations.length, 0), invalid: calls.filter((c) => c.requestErrors.length).length }, byService };
}
