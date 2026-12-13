// AltMount (USENET_BACKEND=altmount) — the maintained alternative to NzbDav. Validated against AltMount's PUBLISHED
// OpenAPI document for /api/* (docs/static/openapi.yaml at javi11/altmount v0.3.2 → specs/published/altmount-openapi.yaml)
// plus a schema derived from source for the two routes outside it (GET /live, GET /sabnzbd/api —
// specs/derived/altmount-compat.json).
//
// How it plugs in (same contract the bundle relied on with NzbDav):
//   - the *arrs and Sportarr add it as a SABnzbd download client: host altmount, port 8080, urlBase /sabnzbd, API key =
//     api.key_override (ALTMOUNT_API_KEY, exactly 32 chars — internal/api/parsers.go ignores any other length);
//   - rclone mounts its WebDAV (http://altmount:8080/webdav/, webdav.user/password) at /mnt/remote/altmount;
//   - import strategy SYMLINK: completed jobs become symlinks under import_dir (on tank/media, visible to the *arrs at
//     the same path) that point into mount_path (the rclone mount) — the same shape as NzbDav's completed-symlinks.
// seed writes /config/config.yaml once (with the secrets: provider password, WebDAV password, key_override);
// plan/apply then keeps the non-secret settings in line through the REST API (JWT cookie from /api/auth/login).
import { type Ctx, type Change, type Service, change, note, envOrThrow } from '../framework.js';
import { subsetDiff } from '../diff.js';
import { type EnvFile, get } from '../env.js';
import type { Desired } from '../desired.js';
import { HttpError } from '../http.js';

const CATEGORY_TYPE: Record<string, string> = { movies: 'radarr', 'movies-4k': 'radarr', tv: 'sonarr', 'tv-4k': 'sonarr', sports: '' };

export interface AltmountCategory {
  name: string;
  order: number;
  priority: number;
  dir: string;
  type: string;
}

export function altmountCategories(d: Desired): AltmountCategory[] {
  // "Default" is AltMount's system category (name cannot be changed, config.sample.yaml); ours follow in NzbDav's order
  return [{ name: 'Default', order: 0, priority: 0, dir: 'complete', type: '' }, ...d.nzbdav.categories.map((name, i) => ({ name, order: i + 1, priority: 0, dir: name, type: CATEGORY_TYPE[name] ?? '' }))];
}

function arrInstances(d: Desired, env: EnvFile, kind: 'radarr' | 'sonarr') {
  return d.arr.filter((a) => a.kind === kind).map((a) => ({ name: a.key, url: a.url, api_key: get(env, a.apiKeyEnv), category: a.category, enabled: true }));
}

/** the non-secret settings plan/apply owns, keyed by the PATCH /api/config/{section} section name */
/** the segment cache from the storage plan (ALTMOUNT_SEGCACHE_GB, written by install.sh / Settings > Setup >
 * Storage and speed; shared/storage-plan.ts). Pins (first 800 MB + last 16 MB + the resume point of opened titles) only
 * on an AltMount build that has them (an evsiu image). No plan in .env: the section is left as it is. */
export function altmountSegmentCache(env: EnvFile): Record<string, unknown> | undefined {
  const gb = Number(get(env, 'ALTMOUNT_SEGCACHE_GB'));
  if (!get(env, 'ALTMOUNT_SEGCACHE_GB') || !Number.isFinite(gb)) return undefined;
  const pins = get(env, 'ALTMOUNT_PINS') === 'on' || /evsiu/.test(`${get(env, 'ALTMOUNT_IMAGE')}:${get(env, 'ALTMOUNT_TAG')}`);
  const days = Number(get(env, 'STORAGE_KEEP_DAYS', '30'));
  return {
    enabled: gb > 0,
    cache_path: '/config/cache',
    max_size_gb: Math.max(1, Math.round(gb)),
    expiry_hours: 48,
    ...(pins ? { pin_gb: Math.max(0, Math.round(Number(get(env, 'ALTMOUNT_PIN_GB', '0')) || 0)), pin_expiry_hours: Math.max(1, Math.round(days || 30)) * 24 } : {}),
  };
}

export function altmountDesiredSections(d: Desired, env: EnvFile): Record<string, Record<string, unknown>> {
  const seg = altmountSegmentCache(env);
  return {
    sabnzbd: { sabnzbd: { enabled: true, complete_dir: '/', categories: altmountCategories(d) } },
    // a finished fetch is picked up within a second (the 5 s default added up to 4 s to every new title, 12 Dec 2026)
    import: { import: { import_strategy: 'SYMLINK', import_dir: d.altmount.importDir, queue_processing_interval_seconds: 1 } },
    ...(seg ? { segment_cache: { segment_cache: seg } } : {}),
    mount_path: { mount_path: d.altmount.mountDir, mount_type: 'none' },
    health: { health: { enabled: true, library_dir: d.altmount.libraryDir } },
    webdav: { webdav: { user: get(env, 'ALTMOUNT_WEBDAV_USER', 'rclone') } },
    auth: { auth: { login_required: true } },
    arrs: { arrs: { enabled: true, queue_cleanup_enabled: true, radarr_instances: arrInstances(d, env, 'radarr'), sonarr_instances: arrInstances(d, env, 'sonarr') } },
  };
}

/** the whole first-run config.yaml (secrets included), written by seed only when the file does not exist */
export function altmountConfig(d: Desired, env: EnvFile): Record<string, unknown> {
  const s = altmountDesiredSections(d, env);
  return {
    webdav: { port: 8080, user: get(env, 'ALTMOUNT_WEBDAV_USER', 'rclone'), password: get(env, 'ALTMOUNT_WEBDAV_PASSWORD') },
    // allowed_origins must be set: AltMount (v0.3.2 and v0.4.0) otherwise pairs CORS origin "*" with credentials and
    // fiber panics at start, so the container never gets healthy. Its own web UI is same-origin and needs no entry.
    api: { prefix: '/api', key_override: get(env, 'ALTMOUNT_API_KEY'), allowed_origins: ['http://localhost:3000'] },
    auth: { login_required: true },
    database: { path: '/config/altmount.db' },
    metadata: { root_path: '/config/metadata' },
    log: { level: 'info' },
    mount_type: 'none', // rclone runs in its own container (compose service "rclone"); AltMount's own mount stays off
    mount_path: d.altmount.mountDir,
    import: { ...(s.import!.import as object), max_processor_workers: 2 },
    ...(s.segment_cache ? { segment_cache: s.segment_cache.segment_cache } : {}),
    health: s.health!.health,
    sabnzbd: s.sabnzbd!.sabnzbd,
    arrs: s.arrs!.arrs,
    providers: get(env, 'USENET_HOST')
      ? [{ id: 'primary', name: 'primary', host: get(env, 'USENET_HOST'), port: Number(get(env, 'USENET_PORT', '563')), username: get(env, 'USENET_USER'), password: get(env, 'USENET_PASS'), max_connections: Number(get(env, 'USENET_CONNECTIONS', String(d.altmount.connections))), tls: get(env, 'USENET_SSL', 'true') !== 'false', enabled: true }]
      : [],
  };
}

// YAML 1.2 is a superset of JSON: every scalar is written as a JSON string/number/bool, so no escaping rules of our own
export function toYaml(v: unknown, indent = 0): string {
  const pad = ' '.repeat(indent);
  const scalar = (x: unknown) => (x === null || x === undefined ? 'null' : typeof x === 'string' ? JSON.stringify(x) : String(x));
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    return v
      .map((item) => {
        if (item && typeof item === 'object') {
          const body = toYaml(item, indent + 2).replace(/^\s+/, '');
          return `${pad}- ${body}`;
        }
        return `${pad}- ${scalar(item)}`;
      })
      .join('\n');
  }
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
    if (!entries.length) return '{}';
    return entries
      .map(([k, x]) => {
        if (x && typeof x === 'object' && (Array.isArray(x) ? x.length : Object.keys(x).length)) return `${pad}${k}:\n${toYaml(x, indent + 2)}`;
        return `${pad}${k}: ${Array.isArray(x) ? '[]' : x && typeof x === 'object' ? '{}' : scalar(x)}`;
      })
      .join('\n');
  }
  return scalar(v);
}

interface Envelope<T> {
  success?: boolean;
  data?: T;
}

type Json = Record<string, unknown>;

const project = (cats: unknown) => (Array.isArray(cats) ? cats.map((c: Json) => ({ name: c.name, dir: c.dir, type: c.type ?? '' })) : cats);
const instKey = (list: unknown) => (Array.isArray(list) ? list.map((i: Json) => `${i.name}|${i.url}|${i.api_key_set || i.api_key ? 'key' : 'nokey'}`).sort() : []);

export const altmountService: Service = {
  name: 'altmount',
  async plan(ctx: Ctx): Promise<Change[]> {
    const d = ctx.desired.altmount;
    const c = ctx.clientFactory('altmount', d.url);
    const changes: Change[] = [];
    await c.get('/live');

    const user = envOrThrow(ctx, 'ALTMOUNT_ADMIN_USER');
    const password = envOrThrow(ctx, 'ALTMOUNT_ADMIN_PASSWORD');
    const reg = (await c.get<Envelope<{ registration_enabled?: boolean }>>('/api/auth/registration-status')).body;
    if (reg.data?.registration_enabled) {
      changes.push(change('altmount', 'admin account', 'create', [`username: ${user}`, 'password: ‹secret›'], async () => {
        await c.post('/api/auth/register', { json: { username: user, password } });
      }));
      note(ctx, 'altmount', 'info', 'the admin account does not exist yet: settings are compared after apply creates it');
      return changes;
    }
    try {
      await c.post('/api/auth/login', { json: { username: user, password } });
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) throw new Error('altmount: ALTMOUNT_ADMIN_USER / ALTMOUNT_ADMIN_PASSWORD do not match the AltMount account (reset it in the AltMount UI or with POST /api/auth/reset-admin-password)');
      throw e;
    }

    const cfg = ((await c.get<Envelope<Json>>('/api/config')).body.data ?? {}) as Json;
    for (const [section, body] of Object.entries(altmountDesiredSections(ctx.desired, ctx.env))) {
      const want = structuredClone(body) as Json;
      const cur = structuredClone(cfg) as Json;
      // compare what can be compared: categories by name/dir/type, *arr instances by name/url/key-present
      if (section === 'sabnzbd') {
        (want.sabnzbd as Json).categories = project((want.sabnzbd as Json).categories);
        if (cur.sabnzbd) (cur.sabnzbd as Json).categories = project((cur.sabnzbd as Json).categories);
      }
      if (section === 'arrs') {
        for (const k of ['radarr_instances', 'sonarr_instances']) {
          (want.arrs as Json)[k] = instKey((want.arrs as Json)[k]);
          if (cur.arrs) (cur.arrs as Json)[k] = instKey((cur.arrs as Json)[k]);
        }
      }
      const diffs = subsetDiff(cur, want, { forceSecrets: ctx.forceSecrets });
      if (!diffs.length) continue;
      changes.push(change('altmount', `config ${section}`, 'update', diffs, async () => {
        await c.patch(`/api/config/${section}`, { json: body });
      }));
    }
    // key_override is the SABnzbd API key the *arrs hold: it must be exactly ALTMOUNT_API_KEY
    const key = envOrThrow(ctx, 'ALTMOUNT_API_KEY');
    if (key.length !== 32) throw new Error('altmount: ALTMOUNT_API_KEY must be exactly 32 characters (AltMount ignores api.key_override otherwise)');
    const curKey = ((cfg.api as Json | undefined)?.key_override as string | undefined) ?? '';
    if (curKey !== key && (ctx.forceSecrets || !/^\*+$/.test(curKey))) {
      changes.push(change('altmount', 'config api', 'update', [`api.key_override: ${curKey ? '‹secret›' : '(unset)'} → ‹secret›`], async () => {
        await c.patch('/api/config/api', { json: { api: { prefix: '/api', key_override: key } } });
      }));
    }

    // the Usenet provider (its password is write-only: POST /api/providers, PUT /api/providers/{id})
    const host = envOrThrow(ctx, 'USENET_HOST');
    const wantProv = { host, port: Number(get(ctx.env, 'USENET_PORT', '563')), username: envOrThrow(ctx, 'USENET_USER'), max_connections: Number(get(ctx.env, 'USENET_CONNECTIONS', String(d.connections))), tls: get(ctx.env, 'USENET_SSL', 'true') !== 'false', enabled: true };
    const providers = (cfg.providers as Json[] | undefined) ?? [];
    const existing = providers.find((p) => p.host === host);
    if (!existing) {
      changes.push(change('altmount', `provider ${host}`, 'create', [`port: ${wantProv.port}`, `tls: ${wantProv.tls}`, `max_connections: ${wantProv.max_connections}`, 'username/password: ‹secret›'], async () => {
        await c.post('/api/providers', { json: { ...wantProv, password: envOrThrow(ctx, 'USENET_PASS') } });
      }));
    } else {
      const diffs = subsetDiff(existing, wantProv);
      if (diffs.length || ctx.forceSecrets || existing.password_set === false) {
        changes.push(change('altmount', `provider ${host}`, 'update', diffs.length ? diffs : ['password: ‹secret›'], async () => {
          await c.put(`/api/providers/${existing.id}`, { json: { ...wantProv, password: envOrThrow(ctx, 'USENET_PASS') } });
        }));
      }
    }

    // Settings > Setup moved to another provider (USENET_REPLACED_HOST, set by the updater): the old one stops being used.
    // Only that named host, so a second (backup) provider added by hand is never touched.
    const replaced = get(ctx.env, 'USENET_REPLACED_HOST').trim();
    const old = replaced && replaced !== host ? providers.find((p) => p.host === replaced && p.enabled !== false) : undefined;
    if (old) {
      changes.push(change('altmount', `provider ${replaced}`, 'update', [{ path: 'enabled', from: true, to: false, secret: false }], async () => {
        const { password: _pw, password_set: _ps, ...rest } = old;
        await c.put(`/api/providers/${old.id}`, { json: { ...rest, enabled: false } });
      }));
    }

    // the SABnzbd-compatible API the *arrs will call, with the key they will use
    if (!changes.length) {
      const sab = ctx.clientFactory('altmount', d.url);
      const v = (await sab.get<{ status?: boolean; version?: string }>('/sabnzbd/api', { query: { mode: 'version', output: 'json', apikey: key } })).body;
      if (!v || v.status === false || !v.version) note(ctx, 'altmount', 'warn', 'GET /sabnzbd/api?mode=version did not answer with a version: check sabnzbd.enabled and the API key');
    }
    note(ctx, 'altmount', 'info', `rclone mounts ${d.url}/webdav/ at ${d.mountDir}; the *arrs add it as SABnzbd ${new URL(d.url).hostname}:${new URL(d.url).port || 80} urlBase /sabnzbd`);
    return changes;
  },
};
