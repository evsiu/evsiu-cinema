// Settings > Setup (admin only, under /api/admin so the guest entrance refuses it too): enter and test the keys the
// server needs, and switch automatic updates on or off. Values are write-only: the page gets "set", where the value
// comes from, and for a secret at most its last 4 characters. Values never go to the log or the audit detail.
import { serverBuild } from '../buildinfo';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { LiveCatalog, Session } from '../catalog/catalog';
import type { Config } from '../config';
import { HttpError } from '../errors';
import { cleanValue, hint, SETUP_FIELDS, SETUP_GROUPS } from '../../../shared/setup-fields';
import type { JobProgress } from '../../../shared/progress';
import { isNewer, parseResult, type UpdateResult } from '../../../shared/software-update';
import { readJob } from '../setup/jobs';
import { addIndexer, indexerWant, prowlarrIndexers } from '../setup/indexer';
import { addProvider, altmountProviders, cleanProviderAdd, providerSummary, type ProviderLine } from '../setup/providers';
import { serverValue, setupBootProblem, type SetupStore } from '../setup/store';
import { guardUrl, runSetupTest } from '../setup/tests';
import { ServiceHealth } from '../setup/health';
import { measureLine, queueStorage, storageView, type StorageDeps } from '../setup/storage';

export const SETUP_API = {
  setup: '/api/admin/setup',
  test: '/api/admin/setup/test',
  restart: '/api/admin/setup/restart',
  updates: '/api/admin/setup/updates',
  health: '/api/admin/setup/health',
  updateNow: '/api/admin/setup/update-now',
  githubKey: '/api/admin/setup/github-key',
  storage: '/api/admin/setup/storage',
  storageMeasure: '/api/admin/setup/storage/measure',
  addIndexer: '/api/admin/setup/indexer',
  addProvider: '/api/admin/setup/provider',
} as const;

const RELEASE_REPO = /^[\w.-]+\/[\w.-]+$/.test(process.env.GITHUB_RELEASE_REPO ?? '') ? process.env.GITHUB_RELEASE_REPO! : 'evsiu/evsiu-cinema';

/** what GitHub says about a key for updates: it must see the repository and (classic keys) read its app image */
export async function testGithubKey(key: string, f: typeof fetch = fetch, repo = RELEASE_REPO): Promise<{ ok: boolean; detail: string }> {
  if (!/^[A-Za-z0-9_]{20,255}$/.test(key)) return { ok: false, detail: "That doesn't look like a GitHub key: copy the whole key (it starts with ghp_)" };
  let r: Response;
  try {
    r = await f(`https://api.github.com/repos/${repo}`, { headers: { authorization: `token ${key}`, accept: 'application/vnd.github+json', 'user-agent': 'evsiu-setup' }, signal: AbortSignal.timeout(10_000) });
  } catch {
    return { ok: false, detail: "GitHub can't be reached from the server right now: try again in a minute" };
  }
  if (r.status === 401) return { ok: false, detail: 'GitHub refused this key: make a new one' };
  if (r.status === 404) return { ok: false, detail: "This key can't see the repository: accept the GitHub invite, and tick 'repo' when you make the key" };
  if (r.status === 403 || r.status === 429) return { ok: false, detail: 'GitHub is limiting requests right now: try again in a few minutes' };
  if (!r.ok) return { ok: false, detail: `GitHub answered ${r.status}: try again in a minute` };
  // classic keys list their boxes; fine-grained ones (github_pat_) don't, and are checked when the image downloads
  const scopes = r.headers.get('x-oauth-scopes');
  if (scopes !== null && !/(^|[ ,])(read|write):packages\b/.test(scopes)) return { ok: false, detail: "Tick 'read:packages' too when you make the key" };
  return { ok: true, detail: 'Key works: updates use it from the next check' };
}

export interface SetupDeps {
  adminSession: (req: FastifyRequest, following?: boolean) => Session;
  ip: (req: FastifyRequest) => string;
  limit: (cls: string, who: string) => void;
  store: SetupStore;
  /** the updater's shared folder (deploy/updater): it writes status.json, reads auto */
  updaterDir: string;
  fetchImpl?: typeof fetch;
  /** the services' real state, shared with System health (its own when left out) */
  services?: ServiceHealth;
  /** restarts the server (the container's restart policy brings it back); undefined = can't here */
  restart?: () => void;
  /** the disk the caches share (the app's own cache folder sits beside them) */
  cacheDir?: string;
}

export interface UpdateStatus {
  auto: boolean;
  /** the updater has reported at least once (it runs as its own container) */
  present: boolean;
  /** this install is meant to have one (the home stack sets EVSIU_UPDATER=home): a missing one is a problem. Elsewhere
   * (the owner's own server, updated by its deploys) there is none by design and Settings says so calmly */
  expected?: boolean;
  current?: string;
  latest?: string;
  checkedAt?: number;
  last?: { at: number; ok: boolean; from?: string; to?: string; detail?: string };
  /** "Update now" was pressed and the updater hasn't picked it up yet (it looks every minute) */
  requested?: boolean;
  /** a GitHub key is saved (typed here, or GITHUB_TOKEN from the installer) */
  key?: boolean;
  /** the request has waited over 3 minutes: the updater isn't looking (an older updater that needs one restart) */
  stuck?: boolean;
  /** an update (or the services being connected after one) running right now: the bar on Settings > Setup */
  progress?: JobProgress;
  /** how the last update that was asked for (or installed by itself) ended */
  result?: UpdateResult;
}

/** the newer release this server can move to */
export const updateAvailable = (u: UpdateStatus): string | undefined => (u.present && isNewer(u.latest, u.current) ? u.latest : undefined);

/** the end of the updater's own log, for Settings › Software update › Details; never a key */
export function readUpdateLog(dir: string, lines = 40): string[] {
  try {
    return readFileSync(join(dir, 'update.log'), 'utf8').trimEnd().split('\n').slice(-lines)
      .map((l) => l.replace(/\b(gh[a-z]_|github_pat_)\w+/g, '••••').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, 240));
  } catch {
    return [];
  }
}

const VERSION = /^v?\d+\.\d+\.\d+$/;

const withProgress = (dir: string): Pick<UpdateStatus, 'progress' | 'result'> => {
  // the bar before the result: the updater writes the result first, so a page never sees an update that is over without its end
  const p = readJob(dir, 'update') ?? readJob(dir, 'finish');
  if (p) return { progress: p };
  try {
    return { result: parseResult(JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'))) };
  } catch {
    return {};
  }
};

function request(dir: string): Pick<UpdateStatus, 'requested' | 'stuck' | 'key'> {
  const key = existsSync(join(dir, 'github-key')) || !!process.env.GITHUB_RELEASE_TOKEN || undefined;
  try {
    const age = Date.now() - statSync(join(dir, 'now')).mtimeMs;
    return { key, requested: true, stuck: age > 180_000 || undefined };
  } catch {
    return { key };
  }
}

/** the version actually running (this server's own build), when it is a release number */
const runningVersion = (): string | undefined => (/^\d+\.\d+\.\d+$/.test(serverBuild.version) ? `v${serverBuild.version}` : undefined);

export function readUpdateStatus(dir: string): UpdateStatus {
  const u = readUpdateFile(dir);
  // the updater's note of "current" is only as fresh as its last look at GitHub: what runs is what this server is
  const running = runningVersion();
  return running ? { ...u, current: running } : u;
}

function readUpdateFile(dir: string): UpdateStatus {
  const auto = (() => {
    try {
      return readFileSync(join(dir, 'auto'), 'utf8').trim() !== 'off';
    } catch {
      return true;
    }
  })();
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'status.json'), 'utf8')) as Record<string, unknown>;
    const v = (x: unknown) => (typeof x === 'string' && VERSION.test(x) ? x : undefined);
    const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
    const l = raw.last as Record<string, unknown> | undefined;
    return {
      auto,
      present: true,
      expected: true,
      current: v(raw.current),
      latest: v(raw.latest),
      checkedAt: n(raw.checkedAt),
      last: l && n(l.at) ? { at: n(l.at)!, ok: l.ok === true, from: v(l.from), to: v(l.to), detail: typeof l.detail === 'string' ? l.detail.slice(0, 120) : undefined } : undefined,
      ...request(dir),
      ...withProgress(dir),
    };
  } catch {
    return { auto, present: false, expected: process.env.EVSIU_UPDATER === 'home', ...request(dir) };
  }
}

// The Usenet provider lives in AltMount too (the streams use AltMount's copy). Settings > Setup hands a change to the
// updater (provider.env in its status folder, mode 600, picked up within a minute): it writes the USENET_* lines into
// deploy/home/.env, so updates and installer re-runs keep it, and runs the setup tool for AltMount, which signs in with
// the admin account the installer made. The result comes back as provider-result.json.
const PROVIDER_ENV: Record<string, string> = { NNTP_HOST: 'USENET_HOST', NNTP_PORT: 'USENET_PORT', NNTP_USER: 'USENET_USER', NNTP_PASS: 'USENET_PASS', USENET_CONNECTIONS: 'USENET_CONNECTIONS' };

export function queueProviderChange(dir: string, changes: Record<string, string | null>, oldHost: string | undefined): boolean {
  const lines = Object.entries(changes).filter(([k, v]) => PROVIDER_ENV[k] && v).map(([k, v]) => `${PROVIDER_ENV[k]}=${v}`);
  if (!lines.length) return false;
  if (changes.NNTP_HOST && oldHost && oldHost !== changes.NNTP_HOST) lines.push(`USENET_REPLACED_HOST=${oldHost}`);
  const file = join(dir, 'provider.env');
  // a change saved before the updater picked up the last one: the newest value of each line wins
  let prev: string[] = [];
  try {
    prev = readFileSync(file, 'utf8').split('\n').filter((l) => l && !lines.some((n) => n.split('=')[0] === l.split('=')[0]));
  } catch {
    /* none pending */
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${[...prev, ...lines].join('\n')}\n`, { mode: 0o600 });
  rmSync(join(dir, 'provider-result.json'), { force: true });
  return true;
}

export function readProviderApply(dir: string): { pending: boolean; stuck?: boolean; ok?: boolean; detail?: string; progress?: JobProgress } | undefined {
  // the updater took it and is bringing AltMount in line now (provider.env is gone by then)
  const running = readJob(dir, 'provider');
  if (running) return { pending: true, progress: running };
  try {
    const age = Date.now() - statSync(join(dir, 'provider.env')).mtimeMs;
    return { pending: true, stuck: age > 180_000 || undefined };
  } catch {
    /* nothing waiting */
  }
  try {
    const r = JSON.parse(readFileSync(join(dir, 'provider-result.json'), 'utf8')) as { ok?: unknown; detail?: unknown };
    return { pending: false, ok: r.ok === true, detail: typeof r.detail === 'string' ? r.detail.slice(0, 160) : undefined };
  } catch {
    return undefined;
  }
}

/** away.json, written by `install.sh --tailscale`: the private address that works from anywhere (Tailscale) */
export function readAway(dir: string): { url?: string; ip?: string } | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'away.json'), 'utf8')) as Record<string, unknown>;
    const url = typeof raw.url === 'string' && /^https?:\/\/[^\s"<>]{1,200}$/.test(raw.url) ? raw.url : undefined;
    const ip = typeof raw.ip === 'string' && /^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(raw.ip) ? raw.ip : undefined;
    return url || ip ? { url, ip } : undefined;
  } catch {
    return undefined;
  }
}

export function registerSetupRoutes(app: FastifyInstance, _cfg: Config, catalog: LiveCatalog, d: SetupDeps): void {
  let restartPending = false;
  const services = d.services ?? new ServiceHealth((n) => d.store.get(n) ?? serverValue(n), d.fetchImpl);
  // what Prowlarr has switched on, for the Usenet indexer row (asked at most once a minute, and again after a Save)
  let indexers: { at: number; run: Promise<string[] | undefined> } | undefined;
  const liveIndexers = (): Promise<string[] | undefined> => {
    const get = (n: string) => d.store.get(n) ?? serverValue(n);
    const url = get('PROWLARR_URL');
    const key = get('PROWLARR_API_KEY');
    if (!url || !key) return Promise.resolve(undefined);
    if (!indexers || Date.now() - indexers.at > 60_000) {
      const run = guardUrl(url).then(() => prowlarrIndexers(d.fetchImpl ?? fetch, { url, key }), () => undefined);
      indexers = { at: Date.now(), run };
    }
    return indexers.run;
  };
  // the Usenet providers AltMount streams from (an evsiu AltMount build lists them by API key; an older one can't say)
  let providers: { at: number; run: Promise<ProviderLine[] | undefined> } | undefined;
  const altmount = () => {
    const get = (n: string) => d.store.get(n) ?? serverValue(n);
    const url = get('ALTMOUNT_URL');
    const key = get('ALTMOUNT_API_KEY');
    return url && key ? { url, key } : undefined;
  };
  const liveProviders = (): Promise<ProviderLine[] | undefined> => {
    const a = altmount();
    if (!a) return Promise.resolve(undefined);
    if (!providers || Date.now() - providers.at > 60_000) {
      const run = guardUrl(a.url).then(() => altmountProviders(d.fetchImpl ?? fetch, a), () => undefined);
      providers = { at: Date.now(), run };
    }
    return providers.run;
  };
  const providerNames = (list: ProviderLine[] | undefined) => list?.filter((p) => p.enabled).map((p) => `${p.host}${p.backup ? ' (backup)' : ''}`);
  const live = async (id: string): Promise<{ set: boolean; detail: string } | undefined> => {
    if (id === 'usenet') {
      const list = await liveProviders();
      // none listed yet: the typed fields decide (a fresh install fills AltMount from them)
      return list?.some((p) => p.enabled) ? { set: true, detail: providerSummary(list) } : undefined;
    }
    if (id !== 'indexer') return undefined;
    const names = await liveIndexers();
    if (!names) return undefined;
    return names.length ? { set: true, detail: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} in Prowlarr` } : { set: false, detail: 'None in Prowlarr yet' };
  };
  const view = async () => ({
    // Sportarr is part of the main stack only: a home install (no SPORTARR_URL anywhere) doesn't list a service it lacks
    groups: await Promise.all(SETUP_GROUPS.filter((g) => g.id !== 'sportarr' || g.fields.some((f) => d.store.get(f.env) ?? serverValue(f.env))).map(async (g) => ({
      id: g.id,
      label: g.label,
      about: g.about,
      help: g.help,
      required: !!g.required,
      testable: g.testable,
      steps: g.steps,
      fields: g.fields.map((f) => {
        const saved = d.store.get(f.env);
        const server = serverValue(f.env);
        const value = saved ?? server;
        return { env: f.env, label: f.label, kind: f.kind, placeholder: f.placeholder, optional: !!f.optional, set: !!value, source: saved ? 'saved' : server ? 'server' : null, hint: hint(f, value) };
      }),
      // where the real state lives elsewhere (the indexers are in Prowlarr), what that service says
      live: await live(g.id),
      ...(g.id === 'indexer' ? { names: await liveIndexers() } : g.id === 'usenet' ? { names: providerNames(await liveProviders()) } : {}),
    }))),
    restartPending,
    canRestart: !!d.restart,
    bootProblem: setupBootProblem(),
    updates: readUpdateStatus(d.updaterDir),
    away: readAway(d.updaterDir),
    provider: readProviderApply(d.updaterDir),
  });

  app.get(SETUP_API.setup, async (req, reply) => {
    d.adminSession(req);
    void reply.header('Cache-Control', 'no-store');
    return view();
  });

  app.put<{ Body: { values?: Record<string, unknown> } }>(SETUP_API.setup, async (req, reply) => {
    const s = d.adminSession(req);
    const values = req.body?.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, 'Nothing to save');
    const changes: Record<string, string | null> = {};
    for (const [name, raw] of Object.entries(values)) {
      const f = SETUP_FIELDS.get(name);
      if (!f) throw new HttpError(400, 'Unknown setting');
      if (raw === null) {
        // a required service with nothing behind it (no value from the server's own settings) would stop the app starting
        const g = SETUP_GROUPS.find((x) => x.fields.includes(f));
        if (g?.required && !serverValue(name)) throw new HttpError(400, `${g.label} needs this. Change it instead of clearing it.`);
        changes[name] = null;
      } else {
        try {
          changes[name] = cleanValue(f, raw);
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
    }
    if (!Object.keys(changes).length) throw new HttpError(400, 'Nothing to save');
    // the indexer lives in Prowlarr: add it there first, and keep nothing here that Prowlarr refused
    if (changes.USENET_INDEXER_NAME || changes.USENET_INDEXER_API_KEY || changes.PROWLARR_URL || changes.PROWLARR_API_KEY) indexers = undefined;
    if ('NNTP_HOST' in changes || 'ALTMOUNT_URL' in changes || 'ALTMOUNT_API_KEY' in changes) providers = undefined;
    if (changes.USENET_INDEXER_NAME || changes.USENET_INDEXER_API_KEY) {
      const get = (n: string) => (n in changes ? (changes[n] ?? undefined) : (d.store.get(n) ?? serverValue(n)));
      const r = await runSetupTest('indexer', get, d.fetchImpl, true);
      if (!r.ok) throw new HttpError(400, r.detail);
    }
    const oldHost = d.store.get('NNTP_HOST') ?? serverValue('NNTP_HOST');
    d.store.update(changes);
    // only where an updater runs (a home install): it carries the provider into AltMount
    if (readUpdateStatus(d.updaterDir).present) queueProviderChange(d.updaterDir, changes, oldHost);
    restartPending = true;
    services.clear();
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.save', target: 'server', ip: d.ip(req), ok: true, detail: { fields: Object.keys(changes) } });
    void reply.header('Cache-Control', 'no-store');
    return view();
  });

  app.post<{ Body: { group?: string; values?: Record<string, unknown> } }>(SETUP_API.test, async (req) => {
    const s = d.adminSession(req);
    d.limit('setup-test', s.userId);
    const g = SETUP_GROUPS.find((x) => x.id === req.body?.group);
    if (!g || !g.testable) throw new HttpError(400, 'Nothing to test');
    // values typed but not saved yet are tested as typed; the rest come from what is saved / the server's own
    const typed: Record<string, string> = {};
    for (const [name, raw] of Object.entries(req.body?.values ?? {})) {
      const f = g.fields.find((x) => x.env === name);
      if (!f || raw === '' || raw == null) continue;
      try {
        typed[name] = cleanValue(f, raw);
      } catch (e) {
        return { ok: false, detail: (e as Error).message };
      }
    }
    return runSetupTest(g.id, (n) => typed[n] ?? d.store.get(n) ?? serverValue(n), d.fetchImpl);
  });

  // "Add" on the Usenet indexer row: one more indexer into Prowlarr (or a new key on one already there), as many as the
  // owner likes. Nothing is kept here: Prowlarr holds it and passes it to Radarr, Sonarr and Sportarr. Settings › Can't get
  // looks at its list again at once (a new indexer re-checks every title nobody could supply).
  app.post<{ Body: { name?: unknown; key?: unknown } }>(SETUP_API.addIndexer, async (req, reply) => {
    const s = d.adminSession(req);
    d.limit('admin', s.userId);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!name || name.length > 200 || /[\x00-\x1f]/.test(name)) throw new HttpError(400, "Type the indexer's name (NZBgeek, NZBFinder…) or its web address");
    if (!key || key.length > 200 || /[\x00-\x1f\s]/.test(key)) throw new HttpError(400, 'Paste the API key from your account page on the indexer');
    const get = (n: string) => d.store.get(n) ?? serverValue(n);
    const url = get('PROWLARR_URL');
    const pkey = get('PROWLARR_API_KEY');
    if (!url || !pkey) throw new HttpError(409, 'Set up the Prowlarr row first');
    try {
      await guardUrl(url);
    } catch {
      throw new HttpError(400, 'Prowlarr address isn’t allowed');
    }
    const r = await addIndexer(d.fetchImpl ?? fetch, { url, key: pkey }, indexerWant(name, key));
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.indexer-add', target: 'prowlarr', ip: d.ip(req), ok: r.ok, detail: { name: name.slice(0, 60) } });
    if (!r.ok) throw new HttpError(400, r.detail);
    indexers = undefined;
    services.clear();
    void catalog.gaps?.refreshSources(true).catch(() => undefined);
    void reply.header('Cache-Control', 'no-store');
    return { ok: true, detail: r.detail, view: await view() };
  });

  // "Add another" on the Usenet provider row: one more provider straight into AltMount (a second backbone or a block
  // account, usually as a backup that only fills pieces the others lost). AltMount tests the login first; nothing is kept
  // here. Settings › Can't get looks again at once: a new provider can supply titles the old one lost.
  app.post<{ Body: Record<string, unknown> }>(SETUP_API.addProvider, async (req, reply) => {
    const s = d.adminSession(req);
    let want;
    try {
      want = cleanProviderAdd(req.body ?? undefined);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    // only a well-formed add costs a try
    d.limit('admin', s.userId);
    const a = altmount();
    if (!a) throw new HttpError(409, 'Set up the AltMount row first');
    try {
      await guardUrl(a.url);
    } catch {
      throw new HttpError(400, 'AltMount address isn’t allowed');
    }
    const have = await altmountProviders(d.fetchImpl ?? fetch, a);
    if (!have) throw new HttpError(409, 'This AltMount is too old to add providers here: update first');
    const r = await addProvider(d.fetchImpl ?? fetch, a, want, have);
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.provider-add', target: 'altmount', ip: d.ip(req), ok: r.ok, detail: { host: want.host, backup: want.backup } });
    if (!r.ok) throw new HttpError(400, r.detail);
    providers = undefined;
    services.clear();
    void catalog.gaps?.refreshSources(true).catch(() => undefined);
    void reply.header('Cache-Control', 'no-store');
    return { ok: true, detail: r.detail, view: await view() };
  });

  // the state of every service (server/src/setup/health.ts): the lights on Settings › Setup, and what needs the admin's
  // attention for the Settings row, from the same answers. Only while an admin has Settings open, and each service at most
  // once every 2 min (20 s while something is wrong, so the light turns green soon after it is fixed)
  app.get(SETUP_API.health, async (req, reply) => {
    d.adminSession(req);
    void reply.header('Cache-Control', 'no-store');
    const list = await services.all();
    // the Prowlarr row already says it when every indexer is paused or missing: name it once
    const prowlarrBad = list.some((x) => x.id === 'prowlarr' && x.state === 'bad');
    const attention = list.filter((x) => x.state === 'bad' && !(x.id === 'indexer' && prowlarrBad)).map(({ id, label, detail }) => ({ id, label, detail }));
    // an update that failed (rolled back, signature, GitHub key refused) is shown until the next one works
    const u = readUpdateStatus(d.updaterDir);
    if (u.auto && u.last && !u.last.ok) attention.push({ id: 'updates', label: 'Updates', detail: u.last.detail || 'The last update was rolled back' });
    return { problem: setupBootProblem() ? 'A saved value stopped the server starting' : undefined, attention, services: list, update: updateAvailable(u), current: u.current || undefined, updating: !!u.progress || (!!u.requested && !u.stuck) || undefined, managed: u.present || u.expected ? 'updater' : 'deploys' };
  });

  // Storage and speed: the playback storage plan for this machine, its estimates, and Save (handed to the updater)
  const storage: StorageDeps = {
    updaterDir: d.updaterDir,
    cacheDir: d.cacheDir ?? d.updaterDir,
    canApply: () => readUpdateStatus(d.updaterDir).present,
    connections: () => Number(d.store.get('USENET_CONNECTIONS') ?? serverValue('USENET_CONNECTIONS') ?? 20) || 20,
  };
  app.get(SETUP_API.storage, async (req, reply) => {
    d.adminSession(req);
    void reply.header('Cache-Control', 'no-store');
    return storageView(storage);
  });
  app.put<{ Body: { plan?: unknown } }>(SETUP_API.storage, async (req, reply) => {
    const s = d.adminSession(req);
    if (!storage.canApply()) throw new HttpError(409, 'This server was set up by hand: change these values in its own settings');
    const plan = queueStorage(storage, req.body?.plan);
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.storage', target: 'server', ip: d.ip(req), ok: true, detail: { ...plan } });
    void reply.header('Cache-Control', 'no-store');
    return storageView(storage);
  });
  app.post(SETUP_API.storageMeasure, async (req, reply) => {
    const s = d.adminSession(req);
    d.limit('admin', s.userId);
    const mbps = await measureLine(storage, d.fetchImpl ?? fetch);
    if (!mbps) throw new HttpError(502, "Couldn't measure the line (no internet?)");
    void reply.header('Cache-Control', 'no-store');
    return storageView(storage);
  });

  app.post(SETUP_API.restart, async (req) => {
    const s = d.adminSession(req);
    if (!d.restart) throw new HttpError(409, 'Restart the server yourself to use the new settings');
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.restart', target: 'server', ip: d.ip(req), ok: true });
    setTimeout(d.restart, 300).unref?.();
    return { ok: true };
  });

  // Settings › Software update follows an update with this one: small, no service is asked anything
  app.get(SETUP_API.updates, async (req, reply) => {
    d.adminSession(req, true);
    void reply.header('Cache-Control', 'no-store');
    return { ...readUpdateStatus(d.updaterDir), log: readUpdateLog(d.updaterDir) };
  });

  app.put<{ Body: { auto?: unknown } }>(SETUP_API.updates, async (req) => {
    const s = d.adminSession(req);
    if (typeof req.body?.auto !== 'boolean') throw new HttpError(400, 'auto: true or false');
    mkdirSync(d.updaterDir, { recursive: true });
    writeFileSync(join(d.updaterDir, 'auto'), req.body.auto ? 'on\n' : 'off\n', { mode: 0o644 });
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.updates', target: 'server', ip: d.ip(req), ok: true, detail: { auto: req.body.auto } });
    return readUpdateStatus(d.updaterDir);
  });

  // "Update now": a request file the updater picks up within a minute (it installs the newest release whatever the hour,
  // even with automatic updates off: the owner asked). The updater writes status.json as it goes.
  app.post(SETUP_API.updateNow, async (req) => {
    const s = d.adminSession(req);
    d.limit('admin', s.userId);
    const u = readUpdateStatus(d.updaterDir);
    if (!u.present) throw new HttpError(409, 'The updater is not running: run the installer again (SELF-HOSTING.md)');
    mkdirSync(d.updaterDir, { recursive: true });
    writeFileSync(join(d.updaterDir, 'now'), `${Date.now()}\n`, { mode: 0o644 });
    services.clear();
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.update-now', target: 'server', ip: d.ip(req), ok: true });
    return readUpdateStatus(d.updaterDir);
  });

  // the GitHub key for updates, typed here instead of editing files: tested first, then left for the updater, which
  // reads it before every check (no restart). Only the admin; never sent back.
  app.put<{ Body: { key?: unknown } }>(SETUP_API.githubKey, async (req) => {
    const s = d.adminSession(req);
    d.limit('admin', s.userId);
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) {
      rmSync(join(d.updaterDir, 'github-key'), { force: true });
      catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.github-key', target: 'server', ip: d.ip(req), ok: true, detail: { removed: true } });
      return { ok: true, detail: 'Key removed', updates: readUpdateStatus(d.updaterDir) };
    }
    const t = await testGithubKey(key, d.fetchImpl ?? fetch);
    if (t.ok) {
      mkdirSync(d.updaterDir, { recursive: true });
      writeFileSync(join(d.updaterDir, 'github-key'), `${key}\n`, { mode: 0o600 });
      services.clear();
    }
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.github-key', target: 'server', ip: d.ip(req), ok: t.ok });
    return { ...t, updates: readUpdateStatus(d.updaterDir) };
  });
}

/** in a container (or told so), exiting is a restart: the restart policy starts it again with the saved values */
export const canSelfRestart = (env: NodeJS.ProcessEnv = process.env): boolean => env.EVSIU_SELF_RESTART === 'on' || (env.EVSIU_SELF_RESTART !== 'off' && existsSync('/.dockerenv'));
