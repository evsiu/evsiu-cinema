// Settings > Setup (admin only, under /api/admin so the guest entrance refuses it too): enter and test the keys the
// server needs, and switch automatic updates on or off. Values are write-only: the page gets "set", where the value
// comes from, and for a secret at most its last 4 characters. Values never go to the log or the audit detail.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { LiveCatalog, Session } from '../catalog/catalog';
import type { Config } from '../config';
import { HttpError } from '../errors';
import { cleanValue, hint, SETUP_FIELDS, SETUP_GROUPS } from '../../../shared/setup-fields';
import { serverValue, setupBootProblem, type SetupStore } from '../setup/store';
import { runSetupTest } from '../setup/tests';

export const SETUP_API = {
  setup: '/api/admin/setup',
  test: '/api/admin/setup/test',
  restart: '/api/admin/setup/restart',
  updates: '/api/admin/setup/updates',
  health: '/api/admin/setup/health',
} as const;

export interface SetupDeps {
  adminSession: (req: FastifyRequest) => Session;
  ip: (req: FastifyRequest) => string;
  limit: (cls: string, who: string) => void;
  store: SetupStore;
  /** the updater's shared folder (deploy/updater): it writes status.json, reads auto */
  updaterDir: string;
  fetchImpl?: typeof fetch;
  /** restarts the server (the container's restart policy brings it back); undefined = can't here */
  restart?: () => void;
}

export interface UpdateStatus {
  auto: boolean;
  /** the updater has reported at least once (it runs as its own container) */
  present: boolean;
  current?: string;
  latest?: string;
  checkedAt?: number;
  last?: { at: number; ok: boolean; from?: string; to?: string; detail?: string };
}

const VERSION = /^v?\d+\.\d+\.\d+$/;

export function readUpdateStatus(dir: string): UpdateStatus {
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
      current: v(raw.current),
      latest: v(raw.latest),
      checkedAt: n(raw.checkedAt),
      last: l && n(l.at) ? { at: n(l.at)!, ok: l.ok === true, from: v(l.from), to: v(l.to), detail: typeof l.detail === 'string' ? l.detail.slice(0, 120) : undefined } : undefined,
    };
  } catch {
    return { auto, present: false };
  }
}

export function registerSetupRoutes(app: FastifyInstance, _cfg: Config, catalog: LiveCatalog, d: SetupDeps): void {
  let restartPending = false;
  let health: { at: number; run: Promise<{ problem?: string; attention: Array<{ id: string; label: string; detail: string }> }> } | undefined;
  const view = () => ({
    // Sportarr is part of the main stack only: a home install (no SPORTARR_URL anywhere) doesn't list a service it lacks
    groups: SETUP_GROUPS.filter((g) => g.id !== 'sportarr' || g.fields.some((f) => d.store.get(f.env) ?? serverValue(f.env))).map((g) => ({
      id: g.id,
      label: g.label,
      about: g.about,
      help: g.help,
      required: !!g.required,
      testable: g.testable,
      fields: g.fields.map((f) => {
        const saved = d.store.get(f.env);
        const server = serverValue(f.env);
        const value = saved ?? server;
        return { env: f.env, label: f.label, kind: f.kind, placeholder: f.placeholder, set: !!value, source: saved ? 'saved' : server ? 'server' : null, hint: hint(f, value) };
      }),
    })),
    restartPending,
    canRestart: !!d.restart,
    bootProblem: setupBootProblem(),
    updates: readUpdateStatus(d.updaterDir),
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
    d.store.update(changes);
    restartPending = true;
    health = undefined;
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

  // what needs the admin's attention, for the Settings row: every required service, plus any optional one that has a value.
  // Only when an admin opens Settings, at most once per 10 min, and never the Usenet provider (a test uses one of its
  // connections, which playback needs)
  const HEALTH_MS = 10 * 60_000;
  app.get(SETUP_API.health, async (req, reply) => {
    d.adminSession(req);
    void reply.header('Cache-Control', 'no-store');
    const now = Date.now();
    if (!health || now - health.at > HEALTH_MS) {
      const at = now;
      const run = (async () => {
        const get = (n: string) => d.store.get(n) ?? serverValue(n);
        const groups = SETUP_GROUPS.filter((g) => g.testable && g.id !== 'usenet' && (g.required || g.fields.some((f) => get(f.env))));
        const results = await Promise.all(groups.map(async (g) => ({ g, r: await runSetupTest(g.id, get, d.fetchImpl).catch(() => ({ ok: false, detail: 'Not reachable' })) })));
        const attention = results.filter((x) => !x.r.ok).map((x) => ({ id: x.g.id, label: x.g.label, detail: x.r.detail }));
        // an update that failed (rolled back, signature, GitHub key refused) is shown until the next one works
        const u = readUpdateStatus(d.updaterDir);
        if (u.auto && u.last && !u.last.ok) attention.push({ id: 'updates', label: 'Updates', detail: u.last.detail || 'The last update was rolled back' });
        return { problem: setupBootProblem() ? 'A saved value stopped the server starting' : undefined, attention };
      })();
      health = { at, run };
      run.catch(() => { if (health?.run === run) health = undefined; });
    }
    return health.run;
  });

  app.post(SETUP_API.restart, async (req) => {
    const s = d.adminSession(req);
    if (!d.restart) throw new HttpError(409, 'Restart the server yourself to use the new settings');
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.restart', target: 'server', ip: d.ip(req), ok: true });
    setTimeout(d.restart, 300).unref?.();
    return { ok: true };
  });

  app.put<{ Body: { auto?: unknown } }>(SETUP_API.updates, async (req) => {
    const s = d.adminSession(req);
    if (typeof req.body?.auto !== 'boolean') throw new HttpError(400, 'auto: true or false');
    mkdirSync(d.updaterDir, { recursive: true });
    writeFileSync(join(d.updaterDir, 'auto'), req.body.auto ? 'on\n' : 'off\n', { mode: 0o644 });
    catalog.state.audit.add({ actor: s.userId, actorName: s.profile.name, action: 'setup.updates', target: 'server', ip: d.ip(req), ok: true, detail: { auto: req.body.auto } });
    return readUpdateStatus(d.updaterDir);
  });
}

/** in a container (or told so), exiting is a restart: the restart policy starts it again with the saved values */
export const canSelfRestart = (env: NodeJS.ProcessEnv = process.env): boolean => env.EVSIU_SELF_RESTART === 'on' || (env.EVSIU_SELF_RESTART !== 'off' && existsSync('/.dockerenv'));
